const axios = require('axios');
const { wrapper } = require('axios-cookiejar-support');
const { CookieJar } = require('tough-cookie');
const cheerio = require('cheerio');

const BASE_URL = 'https://alumnos.uni.edu.pe';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// Nombres reales de los campos del form de login (sacados de DevTools el 2026-07-15).
// El sitio tiene reCAPTCHA v3 invisible. Hasta 2026-09 el backend no lo
// validaba y mandar el campo vacío bastaba; desde entonces sí lo valida, y
// login() cae a loginConNavegador() para conseguir un token real.
const FIELD_CODIGO = 'txt-codigo';
const FIELD_PASSWORD = 'txt-password';

// Distingue "INTRALU rechazó estas credenciales" (confirmado: redirigió de
// vuelta a /login tras el POST) de cualquier otro error — timeout, sitio
// caído, HTML cambiado — que check-all-users.js NO debe tratar como
// credenciales malas.
class CredentialError extends Error {}

// INTRALU rechazó el login por el reCAPTCHA, no por las credenciales. Desde
// fines de septiembre de 2026 el sitio contesta "Por favor complete el
// reCAPTCHA" cuando el campo g-recaptcha-response llega vacío (hasta
// entonces no lo validaba, ver FIELD_CODIGO). Va separado de CredentialError
// para que check-all-users.js no le cuente strikes al usuario: su
// contraseña no tiene nada que ver.
class CaptchaError extends Error {}

// INTRALU contestó 429 "Demasiados intentos": se pasó el límite de logins
// por IP (ver login()). Tampoco es culpa del usuario, así que no es
// CredentialError y no suma strikes.
class RateLimitError extends Error {
  constructor(retryAfterSeg) {
    super(`INTRALU bloqueó el login por demasiados intentos (reintentar en ${retryAfterSeg}s).`);
    this.retryAfterMs = retryAfterSeg * 1000;
  }
}

// Mirar el texto del error es frágil (la universidad lo cambia cuando
// quiere), pero acá el error solo puede ir en la dirección segura: si deja
// de matchear, el rechazo vuelve a contarse como credenciales malas, que es
// el comportamiento de antes.
//
// Desde el 2026-12-01 INTRALU contesta "La verificación de seguridad falló,
// intenta nuevamente." cuando rechaza el token de reCAPTCHA. Ese texto no
// dice "captcha" y se contaba como contraseña mala.
function esRechazoPorCaptcha(errorMsg) {
  return /recaptcha|captcha|verificaci[oó]n de seguridad/i.test(errorMsg || '');
}

// Distingue una falla de red/transporte (INTRALU inalcanzable, timeout, DNS)
// de cualquier otro error — ni credenciales malas (CredentialError) ni un
// cambio de HTML inesperado. check-all-users.js la usa para no tratar una
// caída del sitio como si fuera culpa del usuario.
function isNetworkError(err) {
  return (
    ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'ECONNRESET', 'EAI_AGAIN'].includes(err.code) ||
    (err.isAxiosError === true && !err.response) ||
    // Las mismas fallas vistas desde Chromium (loginConNavegador).
    /net::ERR_/.test(err.message || '')
  );
}

function newClient(jar = new CookieJar(), ua = UA) {
  return wrapper(axios.create({ jar, withCredentials: true, timeout: 20000, headers: { 'User-Agent': ua } }));
}

// La sesión (cookies) ya no sirve: INTRALU mandó a /login.
class SesionVencidaError extends Error {
  constructor() {
    super('La sesión de INTRALU venció (redirigió a /login).');
  }
}

// Sesión de INTRALU como texto (cookies + el User-Agent con que se creó),
// para guardarla cifrada en Supabase y reusarla en el próximo chequeo en
// vez de loguear cada 5 min. Cada login pasa por el reCAPTCHA y gasta uno
// de los 5 logins por IP; reusar la sesión los evita mientras dure.
function serializarSesion(client) {
  return JSON.stringify({ ua: client.defaults.headers['User-Agent'], jar: client.defaults.jar.serializeSync() });
}

function restaurarSesion(texto) {
  const { ua, jar } = JSON.parse(texto);
  return newClient(CookieJar.deserializeSync(jar), ua);
}

// true si la sesión sigue logueada: la home contesta 200 en vez de
// redirigir a /login. Cualquier otra cosa (incluido un error de red) cuenta
// como vencida: el que llama vuelve a loguear, y ese login es el que
// clasifica bien el error (red, reCAPTCHA, credenciales).
async function sesionViva(client, baseUrl = BASE_URL) {
  try {
    const res = await client.get(`${baseUrl}/`, { maxRedirects: 0, validateStatus: () => true });
    return res.status === 200;
  } catch {
    return false;
  }
}

// true si la respuesta terminó en /login después de seguir redirects
// (follow-redirects deja la URL final en res.request.res.responseUrl).
function terminoEnLogin(res) {
  const final = res.request?.res?.responseUrl || '';
  return /\/login\/?(\?|$)/.test(final);
}

function errorDeRechazo(errorMsg) {
  if (esRechazoPorCaptcha(errorMsg)) {
    return new CaptchaError(`Login bloqueado por reCAPTCHA: ${errorMsg}`);
  }
  return new CredentialError(`Login falló: ${errorMsg || 'motivo desconocido'}`);
}

// Primero prueba el login por HTTP puro, que es rápido y no necesita
// navegador. Si INTRALU lo rechaza por el reCAPTCHA, repite el login con
// Chromium para que la propia página genere el token. Así, si algún día el
// sitio vuelve a no validarlo, el navegador deja de usarse solo.
//
// INTRALU acepta 5 POST a /login por IP y, al pasarse, contesta 429
// "Demasiados intentos" durante ~90s (medido el 2026-09-29: x-ratelimit-limit
// 5, retry-after 90). Cuentan todos, sean del usuario que sean: el
// 2026-09-29 los 4 usuarios del watcher logueando en paralelo gastaban 8
// intentos de golpe (HTTP + navegador cada uno) y no entraba nadie. Por eso:
// - los logins de un mismo proceso van de a uno (lo demás sigue en paralelo);
// - visto el reCAPTCHA una vez, los siguientes van directo al navegador sin
//   gastar un intento en el POST por HTTP que ya se sabe que rebota;
// - tras un 429, los siguientes fallan al toque hasta que pase el
//   Retry-After, en vez de esperar 30s cada uno contra la puerta cerrada.
// ponytail: con esto entran ~4 usuarios por proceso (el 1ro gasta 2
// intentos). Los que no, quedan primeros en la cola de la corrida siguiente.
// Si hacen falta más por corrida: reusar la cookie de sesión (dura 2h) en
// vez de loguear en cada chequeo.
let colaLogin = Promise.resolve();
let captchaVisto = false;
let bloqueadoHasta = 0;

function login(codigo, password, baseUrl = BASE_URL) {
  const intento = colaLogin.then(() => loginDeAUno(codigo, password, baseUrl));
  colaLogin = intento.catch(() => {});
  return intento;
}

async function loginDeAUno(codigo, password, baseUrl) {
  if (Date.now() < bloqueadoHasta) {
    throw new RateLimitError(Math.ceil((bloqueadoHasta - Date.now()) / 1000));
  }
  try {
    if (!captchaVisto) {
      try {
        return await loginHttp(codigo, password, baseUrl);
      } catch (err) {
        if (!(err instanceof CaptchaError)) throw err;
        captchaVisto = true;
      }
    }
    return await loginConNavegador(codigo, password, baseUrl);
  } catch (err) {
    if (err instanceof RateLimitError) bloqueadoHasta = Date.now() + err.retryAfterMs;
    throw err;
  }
}

async function loginHttp(codigo, password, baseUrl = BASE_URL) {
  const client = newClient();

  const loginPage = await client.get(`${baseUrl}/login`);
  const $ = cheerio.load(loginPage.data);
  const token = $('input[name="_token"]').val();
  if (!token) {
    throw new Error('No se encontró el token CSRF en la página de login (¿cambió el HTML del sitio?).');
  }

  const params = new URLSearchParams();
  params.append('_token', token);
  params.append(FIELD_CODIGO, codigo);
  params.append(FIELD_PASSWORD, password);
  params.append('g-recaptcha-response', '');

  const res = await client.post(`${baseUrl}/login`, params, {
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: `${baseUrl}/login`,
    },
    maxRedirects: 0,
    validateStatus: () => true,
  });

  // Sin esto el 429 pasaba por login exitoso y fallaba después con un 401.
  if (res.status === 429) throw new RateLimitError(Number(res.headers['retry-after']) || 90);

  const redirectedToLogin = res.status === 302 && (res.headers.location || '').endsWith('/login');
  if (redirectedToLogin) {
    const failPage = await client.get(`${baseUrl}/login`);
    const $$ = cheerio.load(failPage.data);
    throw errorDeRechazo($$('.invalid-feedback, .alert, .swal2-html-container').text().trim());
  }

  return client;
}

// Login con Chromium headless: llena el form y lo envía como una persona,
// así el JS de la página ejecuta grecaptcha (v3, invisible: no hay casilla
// que marcar) y manda un token real. Después copia las cookies de sesión a
// un cliente axios normal, así que el resto del código no se entera.
//
// Usa el Google Chrome que ya viene instalado en los runners de GitHub
// (channel 'chrome'), sin descargar nada. CHROME_PATH permite apuntar a
// otro binario para correrlo local.
//
// Un navegador por login a propósito: con pocos usuarios activos no vale
// la pena compartirlo, y así no queda un proceso colgando que haya que
// cerrar desde cada script.
async function loginConNavegador(codigo, password, baseUrl = BASE_URL) {
  const { chromium } = require('playwright-core');
  const browser = await chromium.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
  );
  try {
    // El UA por defecto del headless dice "HeadlessChrome", y reCAPTCHA v3
    // le baja el puntaje. Mismo navegador, sin esa marca.
    const ua = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36`;
    const context = await browser.newContext({ userAgent: ua, locale: 'es-PE' });
    const page = await context.newPage();
    page.setDefaultTimeout(30000);

    await page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' });
    // reCAPTCHA v3 puntúa mejor si la página tuvo un momento de vida antes
    // del submit. Si el script no carga, igual se intenta: el backend dirá.
    await page.waitForFunction(() => window.grecaptcha && window.grecaptcha.execute, null, { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1500);

    await page.fill(`[name="${FIELD_CODIGO}"]`, codigo);
    await page.fill(`[name="${FIELD_PASSWORD}"]`, password);
    // Se escucha antes del Enter para no perderse la respuesta del POST.
    const envio = page
      .waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/login')
      .catch(() => null);
    // Enter dispara el submit implícito del form, que pasa por el mismo
    // click del botón que usaría una persona, sin depender de su selector.
    await page.press(`[name="${FIELD_PASSWORD}"]`, 'Enter');

    const salio = await page
      .waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 30000 })
      .then(() => true)
      .catch(() => false);
    if (!salio) {
      // La página del 429 no usa los selectores de error de abajo: sin
      // esto se leía como "no mostró ningún error".
      const respuesta = await envio;
      if (respuesta?.status() === 429) {
        throw new RateLimitError(Number(respuesta.headers()['retry-after']) || 90);
      }
      const errorMsg = (await page.locator('.invalid-feedback, .alert, .swal2-html-container').allInnerTexts())
        .join(' ')
        .trim();
      // Sin mensaje no hay rechazo confirmado (puede ser el sitio lento):
      // error genérico, que check-all-users.js no cuenta como strike.
      if (!errorMsg) throw new Error('El login con navegador no salió de /login y no mostró ningún error.');
      throw errorDeRechazo(errorMsg);
    }

    const jar = new CookieJar();
    for (const c of await context.cookies()) {
      // Playwright marca con punto inicial las cookies de dominio; las que
      // no lo tienen son host-only y van sin atributo Domain.
      const partes = [`${c.name}=${c.value}`, `Path=${c.path}`];
      if (c.domain.startsWith('.')) partes.push(`Domain=${c.domain}`);
      if (c.secure) partes.push('Secure');
      const origen = `${c.secure ? 'https' : 'http'}://${c.domain.replace(/^\./, '')}`;
      await jar.setCookie(partes.join('; '), origen);
    }
    return newClient(jar, ua);
  } finally {
    await browser.close();
  }
}

// Devuelve { codper, csrfToken, cursos: [{ codcur, seccion, nombre }],
// periodos } para un período dado (o el actual, el que aparece
// seleccionado por defecto en INTRALU, si no se pasa `codper`). `periodos`
// es la lista completa de códigos de período que ofrece el selector de
// INTRALU (ej. ["20261","20252",...]) — confirmado contra el sitio real
// que `?codper=X` sí devuelve los cursos de un período pasado (ver
// docs/GRADING-RULES.md).
async function fetchCursosMatriculados(client, codper) {
  const url = codper
    ? `${BASE_URL}/informacion-academica/cursos?codper=${codper}`
    : `${BASE_URL}/informacion-academica/cursos`;
  const res = await client.get(url);
  // Con una sesión vencida INTRALU redirige a /login, y esa página se
  // parsearía como "0 cursos": el usuario vería "no tienes notas" sin que
  // nada falle. Mejor que falle.
  if (terminoEnLogin(res)) throw new SesionVencidaError();
  return parsearCursos(res.data);
}

// INTRALU termina los nombres con un guion ("GESTION DE PROYECTOS-").
const limpiarNombre = (s) => (s || '').trim().replace(/-+$/, '').trim();

// Desde nov-2026 la columna "Nombre" de la tabla de cursos viene como "--"
// (en el período actual y en los pasados). El nombre sigue en el JSON que
// arma el horario en un <script>: `let horarios = [{codcur, nomcur, ...}]`.
// Un curso sin horario no aparece ahí; para ese caso parsearCursos cae a la
// columna y por último al código, así el aviso nunca sale sin curso.
function nombresDelHorario(html) {
  const m = String(html).match(/let horarios\s*=\s*(\[[\s\S]*?\]);/);
  if (!m) return {};
  try {
    return Object.fromEntries(JSON.parse(m[1]).map((h) => [h.codcur, limpiarNombre(h.nomcur)]));
  } catch {
    return {};
  }
}

function parsearCursos(html) {
  const $ = cheerio.load(html);
  const nombres = nombresDelHorario(html);

  const csrfToken = $('meta[name="csrf-token"]').attr('content');
  const codperActual = $('#cb-periodos option[selected]').attr('value');
  const periodos = $('#cb-periodos option')
    .map((_, o) => $(o).attr('value'))
    .get();

  const cursos = [];
  $('table tbody tr').each((_, row) => {
    const $row = $(row);
    const btn = $row.find('.btn-ver-curso');
    if (!btn.length) return;

    const codcur = btn.data('codcur');
    cursos.push({
      codcur,
      seccion: btn.data('seccion'),
      nombre: nombres[codcur] || limpiarNombre($row.find('td').eq(1).text()) || String(codcur),
    });
  });

  return { codper: codperActual, csrfToken, cursos, periodos };
}

// Nombre de variable que usa INTRALU para cada evaluación en sus fórmulas
// (ej. "(N1 + N2 + N3 + N4 - MIN(N1,N2,N3,N4))/3"). Mismo mapeo que usa el
// propio JS del sitio: camnot 13/14/15 son Parcial/Final/Sustitutorio, el
// resto son N1, N2, N3...
function nombreVariable(camnot) {
  if (camnot === 13) return 'EP';
  if (camnot === 14) return 'EF';
  if (camnot === 15) return 'ES';
  return `N${camnot}`;
}

// Devuelve las evaluaciones (Práctica 1, Examen Parcial, Examen Final, etc.)
// de un curso puntual, más las fórmulas y promedios que calcula el propio
// INTRALU para ese curso.
async function fetchEvaluaciones(client, csrfToken, { codper, codcur, seccion }) {
  const params = new URLSearchParams();
  params.append('codper', codper);
  params.append('codcur', codcur);
  params.append('seccion', seccion);

  const res = await client.post(`${BASE_URL}/informacion-academica/cursos/notas`, params, {
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-CSRF-TOKEN': csrfToken,
      'X-Requested-With': 'XMLHttpRequest',
    },
  });

  const evaluaciones = (res.data.data || []).map((ev) => ({
    camnot: ev.camnot,
    variable: nombreVariable(ev.camnot),
    descripcion: ev.descripcion,
    nota: ev.nota === null || ev.nota === undefined ? null : Number(ev.nota),
    anulada: Boolean(ev.flgnot),
    fecha: ev.fecha_registro_acta || null,
  }));

  return {
    evaluaciones,
    formulas: res.data.formulas || null,
    promedios: res.data.promedios || null,
  };
}

// "0A" si la anularon (copia/falta grave), "NSP" si ya tenía fecha de
// registro pero nunca le pusieron nota (no se presentó), o el número tal cual.
function formatearNota(ev) {
  if (ev.anulada) return '0A';
  if (ev.nota === null) return 'NSP';
  return String(ev.nota);
}

// Cada ficha de /informacion-academica/fichas es una tarjeta con su título
// en .card-title y un <a> a un PDF. Verificado contra el sitio el
// 2026-08-11: son links GET directos, sin CSRF ni POST (ver
// docs/superpowers/specs/2026-08-11-descarga-fichas-design.md).
//
// El filtro por `-pdf` en el href y por tener .card-title deja afuera el
// único otro PDF de la página, MARCO_LEGAL_ACADEMICO.pdf del pie, que no
// vive en una tarjeta.
//
// La lista NO es fija: el mismo día se vio la página con 7 tarjetas y con 6
// (Constancia de Ingreso desapareció). Por eso siempre se lee del HTML en
// vez de hardcodearla.
function parsearFichas(html) {
  const $ = cheerio.load(html);
  return $('a[href*="-pdf"]')
    .map((_, a) => ({
      nombre: $(a).closest('.card').find('.card-title').text().trim(),
      url: $(a).attr('href'),
    }))
    .get()
    .filter((f) => f.nombre);
}

async function fetchFichas(client) {
  const res = await client.get(`${BASE_URL}/informacion-academica/fichas`);
  return parsearFichas(res.data);
}

// Devuelve el PDF como Buffer, o null si INTRALU no lo entregó.
//
// Que una ficha falle es normal y transitorio: el 2026-08-11 a la mañana
// Constancia de Matrícula devolvía 404 con Content-Type: application/json y
// a la tarde devolvía el PDF sin problema. Por eso `validateStatus` no lanza
// y se chequea el status a mano. El chequeo extra de los primeros 4 bytes
// cubre el otro caso feo: una sesión vencida devuelve el HTML del login con
// status 200, que no es un PDF pero pasaría el chequeo de status.
//
// `responseType: 'arraybuffer'` es obligatorio: sin eso axios interpreta el
// PDF como texto UTF-8 y lo corrompe. El timeout va por request (60s) porque
// INTRALU genera estos PDFs al vuelo — el de newClient() son 20s y se han
// medido fichas de hasta 7.6s, poco margen si el sitio está degradado.
async function descargarFicha(client, url) {
  const res = await client.get(url, {
    responseType: 'arraybuffer',
    timeout: 60000,
    validateStatus: () => true,
  });
  const buffer = Buffer.from(res.data);
  if (res.status !== 200) return null;
  if (buffer.subarray(0, 4).toString() !== '%PDF') return null;
  return buffer;
}

// La home de INTRALU publica archivos en dos bloques con HTML distinto pero
// el mismo mecanismo de descarga (<a class="btn-file" data-codanu=...>):
//
//   1. "Anuncios": un timeline (li.timeline-item) con título, fecha en el
//      atributo title del <small>, texto y cero o más adjuntos. Acá el <a>
//      sí trae el nombre del archivo en un span.fw-medium.
//   2. "Reglamentos y Resoluciones": tres pestañas (Reglamentos,
//      Resoluciones, Manuales), cada una con li que llevan el título en
//      p.fw-medium y la fecha en un .badge. Acá el <a> es solo un ícono, así
//      que el nombre del archivo se arma con el título y data-extension.
//
// Las pestañas vacías traen un <li class="text-center">Sin publicaciones</li>
// que queda descartado porque no tiene título propio.
//
// Verificado contra el sitio el 2026-08-11 (ver
// docs/superpowers/specs/2026-08-11-descarga-fichas-design.md).
function parsearPublicaciones(html) {
  const $ = cheerio.load(html);
  const publicaciones = [];

  // Nombre del adjunto: el span del propio link si existe (bloque de
  // anuncios), o título + extensión (bloque de reglamentos).
  const adjuntosDe = ($item, titulo) =>
    $item
      .find('.btn-file')
      .map((_, a) => {
        const $a = $(a);
        const nombreSpan = $a.find('span.fw-medium').text().trim();
        const extension = $a.attr('data-extension') || 'pdf';
        return {
          codanu: String($a.attr('data-codanu')),
          nombre: nombreSpan || `${titulo}.${extension}`,
        };
      })
      .get();

  $('li.timeline-item').each((_, li) => {
    const $li = $(li);
    const titulo = $li.find('.timeline-header h6').text().trim();
    if (!titulo) return;
    publicaciones.push({
      tipo: 'Anuncio',
      titulo,
      fecha: $li.find('.timeline-header small').attr('title') || '',
      texto: $li.find('p').first().text().trim(),
      adjuntos: adjuntosDe($li, titulo),
    });
  });

  // Cada pestaña toma su nombre del botón que la abre (data-bs-target
  // apunta al id del panel) en vez de hardcodear los ids, que son del
  // template y no significan nada ("navs-justified-link-shipping").
  $('.tab-pane').each((_, pane) => {
    const $pane = $(pane);
    const id = $pane.attr('id');
    const tipo = $(`[data-bs-target="#${id}"]`).text().trim() || 'Publicación';

    $pane.find('li').each((_, li) => {
      const $li = $(li);
      const titulo = $li.find('p.fw-medium').text().trim();
      if (!titulo) return;
      publicaciones.push({
        tipo,
        titulo,
        fecha: $li.find('.badge').text().trim(),
        texto: '',
        adjuntos: adjuntosDe($li, titulo),
      });
    });
  });

  return publicaciones;
}

async function fetchPublicaciones(client) {
  const res = await client.get(`${BASE_URL}/`);
  return parsearPublicaciones(res.data);
}

// Baja un adjunto de la home por su codanu. El endpoint sale del JS del
// propio sitio (/build/assets/home-*.js): el click en .btn-file termina
// siempre en GET /anuncio/download/{codanu}.
//
// A diferencia de las fichas, acá el tipo de archivo es variable (pdf, docx
// y jpg vistos en el sitio), así que no se puede validar por magic bytes —
// se valida status y que no venga vacío. `responseType: 'arraybuffer'` es
// obligatorio para no corromper el binario.
async function descargarAdjunto(client, codanu) {
  const res = await client.get(`${BASE_URL}/anuncio/download/${codanu}`, {
    responseType: 'arraybuffer',
    timeout: 60000,
    validateStatus: () => true,
  });
  if (res.status !== 200) return null;
  const buffer = Buffer.from(res.data);
  return buffer.byteLength > 0 ? buffer : null;
}

module.exports = {
  login,
  fetchCursosMatriculados,
  parsearCursos,
  fetchEvaluaciones,
  formatearNota,
  nombreVariable,
  parsearFichas,
  fetchFichas,
  descargarFicha,
  parsearPublicaciones,
  fetchPublicaciones,
  descargarAdjunto,
  UA,
  BASE_URL,
  CredentialError,
  CaptchaError,
  SesionVencidaError,
  serializarSesion,
  restaurarSesion,
  sesionViva,
  terminoEnLogin,
  newClient,
  RateLimitError,
  esRechazoPorCaptcha,
  loginHttp,
  loginConNavegador,
  isNetworkError,
};
