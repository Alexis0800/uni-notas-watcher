// Edge Function que recibe los mensajes del bot de Telegram (webhook).
// Solo hace CRUD sobre la tabla `usuarios` + cifra la contraseña antes de
// guardarla. El login real contra INTRALU y el chequeo de notas viven en
// check-all-users.js (Node, corrido por GitHub Actions) — así la lógica de
// scraping existe en un solo lugar, ya probada contra el sitio real. El
// cálculo de fórmulas para /simular vive en docs/simulador.html (Mini App).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { encrypt } from './crypto.ts';

const TELEGRAM_TOKEN = Deno.env.get('TELEGRAM_BOT_TOKEN')!;
const WEBHOOK_SECRET = Deno.env.get('TELEGRAM_WEBHOOK_SECRET')!;
const ENCRYPTION_KEY = Deno.env.get('CREDENTIALS_ENCRYPTION_KEY')!;
// SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY los inyecta Supabase automáticamente
// en toda Edge Function, no hace falta configurarlos a mano.
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
// Páginas estáticas en GitHub Pages (Supabase Edge Functions no puede
// servir HTML en el plan gratis).
const PAGES_BASE = 'https://alexis0800.github.io/uni-notas-watcher';
const REGISTRO_WEBAPP_URL = `${PAGES_BASE}/registro.html`;
const SIMULADOR_URL = `${PAGES_BASE}/simulador.html`;
const NOTA_APROBATORIA = 10;

const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

// deno-lint-ignore no-explicit-any
async function sendMessage(chatId: number, text: string, replyMarkup?: any) {
  await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    }),
  });
}

// Reemplaza texto y quita los botones de un mensaje ya enviado — se usa en
// /ciclos para dejar constancia visible de qué se tocó, en vez de un aviso
// que desaparece solo (toast) y sin dejar los botones tocables de nuevo.
async function editMessageText(chatId: number, messageId: number, text: string) {
  try {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/editMessageText`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        message_id: messageId,
        text,
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [] },
      }),
    });
  } catch {
    // best-effort: si el mensaje ya no se puede editar, no pasa nada grave.
  }
}

async function deleteMessage(chatId: number, messageId: number) {
  try {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/deleteMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, message_id: messageId }),
    });
  } catch {
    // Si no se puede borrar (mensaje muy viejo, etc.) no pasa nada grave.
  }
}

// Dispara check-new-registration.yml (workflow aparte de la cadena de 5
// min de check-grade.yml, con su propio concurrency group) para revisar
// ya mismo solo a los recién registrados — best-effort: si falla (falta
// el secret, GitHub no responde), el registro ya se guardó bien igual, y
// la cadena normal de check-grade.yml lo recoge de todas formas más tarde
// (ver docs/SCALING.md).
// Dispara un workflow de GitHub Actions. Devuelve null si salió bien, o un
// motivo corto si falló, para que quien lo llame decida si avisarle al
// usuario o seguir de largo.
//
// Antes cada dispatcher se tragaba el error en silencio: si el token estaba
// vencido o faltaba, el usuario veía "🔎 Buscando..." y no llegaba nada
// nunca, sin ninguna pista de por qué. Los comandos que hacen esperar al
// usuario (/ciclos, /fichas) ahora sí le avisan.
async function dispararWorkflow(workflow: string, inputs: Record<string, string> = {}): Promise<string | null> {
  const token = Deno.env.get('GITHUB_DISPATCH_TOKEN');
  if (!token) return 'falta GITHUB_DISPATCH_TOKEN';
  try {
    const res = await fetch(
      `https://api.github.com/repos/Alexis0800/uni-notas-watcher/actions/workflows/${workflow}/dispatches`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ref: 'main', inputs }),
      },
    );
    if (res.ok) return null;
    const cuerpo = await res.text();
    console.error('dispararWorkflow:', workflow, res.status, cuerpo);
    return `GitHub respondió ${res.status}`;
  } catch (err) {
    console.error('dispararWorkflow:', workflow, err);
    return 'no pude contactar a GitHub';
  }
}

// Dispara check-new-registration.yml — best-effort de verdad: si falla, el
// registro ya se guardó bien igual y la cadena de check-grade.yml lo recoge
// más tarde, así que no hay nada que avisarle al usuario.
async function dispararChequeoInmediato() {
  await dispararWorkflow('check-new-registration.yml');
}

// AAAA + dígito de ciclo: 1 primer ciclo, 2 segundo ciclo, 3 verano
// (confirmado por un alumno real de la universidad). Un dígito desconocido
// cae a un formato genérico en vez de inventar un numeral que no existe.
const ROMANOS: Record<string, string> = { '1': 'I', '2': 'II', '3': 'III' };
function etiquetaPeriodo(codper: string): string {
  const anio = codper.slice(0, 4);
  const digito = codper.slice(4);
  return ROMANOS[digito] ? `${anio}-${ROMANOS[digito]}` : `${anio} (ciclo ${digito})`;
}

// Etiqueta compacta solo para los botones de /ciclos (año de 2 dígitos +
// dígito de ciclo, ej. "26-1") — el mensaje con las notas sigue usando
// etiquetaPeriodo() completo.
function etiquetaCorta(codper: string): string {
  return `${codper.slice(2, 4)}-${codper.slice(4)}`;
}

// Responde el toque de un botón para que deje de girar en el cliente de
// Telegram. Con texto muestra un aviso nativo (toast/alerta) sin mandar un
// mensaje aparte al chat — se usa cuando el ciclo no está en caché y hay que
// esperar a que fetch-historial.yml corra, para que no parezca colgado.
async function answerCallbackQuery(callbackQueryId: string, text?: string) {
  await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/answerCallbackQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(
      text ? { callback_query_id: callbackQueryId, text, show_alert: true } : { callback_query_id: callbackQueryId },
    ),
  });
}

// Dispara fetch-historial.yml (workflow aparte, revisa un solo período de
// un solo usuario) para consultar un ciclo pasado que todavía no está en
// `historial` — best-effort, mismo patrón que dispararChequeoInmediato.
function dispararFetchHistorial(chatId: number, codper: string) {
  return dispararWorkflow('fetch-historial.yml', { chat_id: String(chatId), codper });
}

// Mensaje para cuando el dispatch falla en un comando que dejó al usuario
// esperando. Sin esto se quedaba mirando un "🔎 Buscando..." eterno.
function avisoDispatchFallido(motivo: string) {
  return `❌ No pude arrancar la consulta (${motivo}).\n\nEsto es un problema del bot, no de tu cuenta ni de INTRALU. Avisale al admin e intenta de nuevo más tarde.`;
}

// Dispara descargar-fichas.yml (workflow aparte, baja una sola ficha) —
// best-effort, mismo patrón que dispararFetchHistorial.
function dispararDescargaFicha(chatId: number, fichaId: string) {
  return dispararWorkflow('descargar-fichas.yml', { chat_id: String(chatId), ficha_id: fichaId });
}

// Catálogo de fichas de /informacion-academica/fichas. El `id` es el último
// segmento de la URL del PDF, que es lo que viaja en el callback_data y lo
// que fetch-fichas.js usa para encontrarla en la página real.
//
// Está hardcodeado a propósito, aunque la lista real varíe: mostrar los
// botones al instante vale más que un scraping previo (que costaría un
// workflow + login, ~1 min, solo para ver la lista). Se listan TODAS,
// incluidas las que a veces fallan — el estado real de cada una se descubre
// al tocarla, y fetch-fichas.js responde con las disponibles si la que se
// pidió ya no está. Verificado el 2026-08-11: la página pasó de ofrecer 7 a
// ofrecer 6 en unas horas, y una que fallaba con 404 a la mañana descargaba
// bien a la tarde.
const FICHAS = [
  { id: 'ficha-datos-pdf', label: 'Ficha Datos Personales' },
  { id: 'ficha-academica-pdf', label: 'Ficha Académica' },
  { id: 'ficha-academica-depurada-pdf', label: 'Ficha Académica Depurada' },
  { id: 'avance-curricular-pdf', label: 'Avance Curricular' },
  { id: 'adeudo-academico-pdf', label: 'Adeudos' },
  { id: 'constancia-matricula-pdf', label: 'Constancia de Matrícula' },
  { id: 'constancia-ingreso-pdf', label: 'Constancia de Ingreso' },
];

// deno-lint-ignore no-explicit-any
async function manejarCallbackQuery(callbackQuery: any) {
  const data = callbackQuery.data as string | undefined;

  if (data?.startsWith('avisos:')) {
    const activar = data.slice('avisos:'.length) === 'on';
    const chatIdAvisos = callbackQuery.from.id;
    const messageIdAvisos = callbackQuery.message?.message_id as number | undefined;
    await answerCallbackQuery(callbackQuery.id);
    await supabase.from('usuarios').update({ avisos_activos: activar }).eq('chat_id', chatIdAvisos);

    const { texto, markup } = mensajeAvisos(activar);
    if (messageIdAvisos) {
      // Se edita el mensaje original en vez de mandar uno nuevo, así el chat
      // no se llena de estados viejos cada vez que se toca el botón. No se
      // usa editMessageText() porque esa borra los botones a propósito
      // (la usa /ciclos) y acá el botón tiene que quedar para poder volver.
      await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/editMessageText`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatIdAvisos,
          message_id: messageIdAvisos,
          text: texto,
          parse_mode: 'HTML',
          reply_markup: markup,
        }),
      });
    } else {
      await sendMessage(chatIdAvisos, texto, markup);
    }
    return;
  }

  if (data?.startsWith('ficha:')) {
    const fichaId = data.slice('ficha:'.length);
    const chatIdFicha = callbackQuery.from.id;
    const ficha = FICHAS.find((f) => f.id === fichaId);
    await answerCallbackQuery(callbackQuery.id);
    if (!ficha) return;

    // No se edita el mensaje de los botones: así la lista queda usable para
    // pedir otra ficha sin tener que escribir /fichas de nuevo.
    await sendMessage(
      chatIdFicha,
      `🔎 Buscando <b>${ficha.label}</b> en INTRALU, puede tardar un minuto...`,
    );
    const fallo = await dispararDescargaFicha(chatIdFicha, ficha.id);
    if (fallo) await sendMessage(chatIdFicha, avisoDispatchFallido(fallo));
    return;
  }

  if (!data || !data.startsWith('ciclo:')) {
    await answerCallbackQuery(callbackQuery.id);
    return;
  }

  const codper = data.slice('ciclo:'.length);
  const chatId = callbackQuery.from.id;
  const messageId = callbackQuery.message?.message_id as number | undefined;
  const etiqueta = etiquetaPeriodo(codper);

  await answerCallbackQuery(callbackQuery.id);

  const { data: usuario } = await supabase.from('usuarios').select('historial').eq('chat_id', chatId).maybeSingle();
  if (!usuario) return;

  const historial = (usuario.historial ?? {}) as Historial;
  const cursosDelPeriodo = historial[codper];

  if (cursosDelPeriodo) {
    if (messageId) await editMessageText(chatId, messageId, `📚 Ciclo ${etiqueta} seleccionado.`);
    const bloque = agruparPorCurso(cursosDelPeriodo);
    await sendMessage(
      chatId,
      bloque
        ? `📚 Tus notas del ciclo ${etiqueta}:\n\n${bloque}\n\n📌 Datos guardados de cuando se consultó este ciclo, no en vivo.`
        : `No encontré notas registradas en el ciclo ${etiqueta}.`,
    );
  } else {
    if (messageId) await editMessageText(chatId, messageId, `🔎 Buscando tus notas del ciclo ${etiqueta}, puede tardar unos minutos...`);
    const fallo = await dispararFetchHistorial(chatId, codper);
    if (fallo) await sendMessage(chatId, avisoDispatchFallido(fallo));
  }
}

// Estado de la suscripción a avisos, con el botón que lo invierte. Un solo
// switch para todo (anuncios, reglamentos, resoluciones, manuales): INTRALU
// publica poco y separar por tipo serían cuatro columnas y cuatro botones
// para nada. Apagarlo NO da de baja al usuario — las notas siguen llegando.
function mensajeAvisos(activos: boolean) {
  return {
    texto: activos
      ? '📢 Avisos de INTRALU: <b>ACTIVADOS</b>\n\nTe aviso cuando publiquen un anuncio, reglamento o resolución nuevo, con el archivo adjunto.\n\nEsto no afecta a tus notas: esas te siguen llegando igual.'
      : '🔕 Avisos de INTRALU: <b>DESACTIVADOS</b>\n\nNo te voy a avisar de anuncios nuevos.\n\nTus notas te siguen llegando igual.',
    markup: {
      inline_keyboard: [
        [
          activos
            ? { text: '🔕 Desactivar avisos', callback_data: 'avisos:off' }
            : { text: '🔔 Activar avisos', callback_data: 'avisos:on' },
        ],
      ],
    },
  };
}

function botonRegistrar() {
  return {
    inline_keyboard: [[{ text: '📝 Registrarme', web_app: { url: REGISTRO_WEBAPP_URL } }]],
  };
}

const AYUDA = `Notificador de notas UNI (INTRALU)

Comandos:
<b>/registrar</b> — registra o actualiza tu usuario de INTRALU (abre un formulario)
<b>/notas</b> — muestra todas tus notas registradas hasta ahora
<b>/ciclos</b> — consulta tus notas de un ciclo anterior
<b>/fichas</b> — descarga tus fichas y constancias de INTRALU como PDF
<b>/avisos</b> — activa o desactiva los avisos de anuncios de INTRALU
<b>/simular</b> — simula tu nota final de un curso con las evaluaciones que aún faltan
<b>/estado</b> — ve si estás activo y cuándo se revisó por última vez
<b>/baja</b> — borra tu registro y tu contraseña
<b>/ayuda</b> — este mensaje

🔒 Tu contraseña se guarda cifrada, nunca en texto plano. El formulario
de registro no la deja como mensaje de texto en este chat.`;

type EvaluacionCurso = {
  variable: string;
  descripcion: string;
  nota: number | null;
  anulada: boolean;
  valor: string | null;
  fecha: string | null;
};
// Ya calculado por INTRALU, nunca se recalcula acá — ver
// docs/GRADING-RULES.md#promedios-que-ya-calcula-intralu. Todo llega como
// texto (no número).
type Promedios = { promedio_final?: string; promedio_practicas?: string; nota_asistencia?: string };
type CursoMeta = {
  nombre: string;
  formulas: { practicas: string | null; teoria: string | null } | null;
  promedios: Promedios | null;
  evaluaciones: EvaluacionCurso[];
};
// Caché permanente de ciclos pasados ya consultados por /ciclos, clave
// codper — nunca lo toca el chequeo de 5 min (ver
// docs/superpowers/specs/2026-07-16-ciclos-pasados-design.md).
type Historial = Record<string, Record<string, CursoMeta>>;

// 🟢 si el valor es un número >= 10, 🔴 en cualquier otro caso (desaprobado,
// "0A" anulada, "NSP" no se presentó). Telegram no soporta color de texto en
// sus mensajes — esto es lo más parecido que se puede hacer.
function emoji(valor: string): string {
  const n = Number(valor);
  return !Number.isNaN(n) && n >= NOTA_APROBATORIA ? '🟢' : '🔴';
}

// Solo muestra evaluaciones ya calificadas (valor !== null — descarta las
// pendientes, mismo criterio que usa check-all-users.js para /notas y las
// notificaciones). Cierra cada curso con su PP y su promedio ya calculados
// por INTRALU (ver docs/GRADING-RULES.md#promedios-que-ya-calcula-intralu).
// El PP solo se muestra si el curso tiene fórmula de prácticas (algunos no).
function agruparPorCurso(cursos: Record<string, CursoMeta>): string {
  const bloques: string[] = [];
  for (const meta of Object.values(cursos)) {
    const evaluadas = meta.evaluaciones.filter((ev) => ev.valor !== null);
    if (evaluadas.length === 0) continue;
    const lineas = evaluadas.map((e) => `   ${emoji(e.valor!)} ${e.descripcion}: <b>${e.valor}</b>`);
    const pp = meta.formulas?.practicas ? meta.promedios?.promedio_practicas : undefined;
    const final = meta.promedios?.promedio_final;
    const lineaPP = pp != null ? `\n   📊 PP (prácticas): ${emoji(pp)} <b>${pp}</b>` : '';
    const lineaFinal = final != null ? `\n   📊 Promedio del curso: ${emoji(final)} <b>${final}</b>` : '';
    bloques.push(`📘 <b>${meta.nombre}</b>\n${lineas.join('\n')}${lineaPP}${lineaFinal}`);
  }
  return bloques.join('\n\n');
}

// El chequeo corre cada 5 min y solo toca updated_at cuando entra bien a
// INTRALU. Si updated_at es más viejo que esto, los últimos chequeos
// fallaron (el 2026-12-01 INTRALU rechazó todos los logins desde las 3 a. m.
// y /notas seguía mostrando la hora vieja como si nada). 30 min = varios
// chequeos seguidos fallidos, no un blip.
const DESACTUALIZADO_MS = 30 * 60 * 1000;

function avisoDesactualizado(data: { seeded: boolean; active: boolean; updated_at: string }): string {
  if (!data.seeded || !data.active) return '';
  if (Date.now() - new Date(data.updated_at).getTime() < DESACTUALIZADO_MS) return '';
  return `\n\n⚠️ No pude revisar INTRALU desde esa hora (está rechazando el inicio de sesión del bot), así que esto puede no estar al día. Sigo intentando cada 5 min y te aviso si aparece algo nuevo.`;
}

function formatearFecha(iso: string): string {
  try {
    return new Intl.DateTimeFormat('es-PE', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'America/Lima',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

// La fórmula es la fuente de verdad de qué variables hacen falta — no la
// lista de evaluaciones, porque a veces INTRALU todavía ni creó el
// registro de una práctica (la fórmula ya la menciona, el casillero
// todavía no existe). PP se calcula aparte, nunca se pide directamente.
function extraerVariables(formulas: CursoMeta['formulas']): string[] {
  const texto = `${formulas?.practicas ?? ''} ${formulas?.teoria ?? ''}`;
  const tokens = texto.match(/[A-Za-z][A-Za-z0-9]*/g) ?? [];
  const vistas = new Set<string>();
  for (const t of tokens) {
    const upper = t.toUpperCase();
    if (upper === 'MIN' || upper === 'PP') continue;
    vistas.add(upper);
  }
  return Array.from(vistas);
}

// Un curso es "simulable" si alguna variable que su fórmula necesita
// todavía no tiene fecha de registro (o ni existe como evaluación aún), o
// si el Examen Sustitutorio sigue disponible (no aparece en la fórmula,
// es una regla aparte: reemplaza tu peor nota entre Parcial y Final).
function tienePendientes(meta: CursoMeta): boolean {
  const evalPorVariable = new Map(meta.evaluaciones.map((ev) => [ev.variable.toUpperCase(), ev]));
  const faltaDeFormula = extraerVariables(meta.formulas).some((v) => {
    const ev = evalPorVariable.get(v);
    return !ev || !ev.fecha;
  });
  const es = evalPorVariable.get('ES');
  return faltaDeFormula || Boolean(es && !es.fecha);
}

function botonSimular(codcur: string) {
  return { inline_keyboard: [[{ text: '📐 Abrir simulador', web_app: { url: `${SIMULADOR_URL}?curso=${codcur}` } }]] };
}

function formatearDuracionDesde(iso: string): string {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 60) return `~${Math.max(mins, 1)} min`;
  return `~${Math.round(mins / 60)} h`;
}

// Si INTRALU lleva caído más del umbral mínimo de aviso (mismo que usa
// lib/service-status.js para avisarle al admin, 10 min — down_notified
// pasa a true recién ahí), arma una línea para agregar a la respuesta de
// quien preguntó y lo anota en service_status_interesados para que
// markIntraluUp() (check-all-users.js, corrida periódica) le avise por acá
// apenas se recupere — sin mandarle nada a quien no preguntó nada durante
// la caída (ver docs/superpowers/specs/2026-07-17-avisos-caida-intralu-design.md).
async function avisoIntraluCaido(chatId: number): Promise<string> {
  const { data } = await supabase
    .from('service_status')
    .select('is_down, since, down_notified')
    .eq('service', 'intralu')
    .maybeSingle();

  if (!data?.is_down || !data.down_notified || !data.since) return '';

  await supabase
    .from('service_status_interesados')
    .upsert({ service: 'intralu', chat_id: chatId }, { onConflict: 'service,chat_id' });

  return `\n\n⚠️ INTRALU lleva caído ${formatearDuracionDesde(data.since)} (no responde). Te aviso por acá en cuanto vuelva.`;
}

Deno.serve(async (req) => {
  const secretHeader = req.headers.get('x-telegram-bot-api-secret-token');
  if (secretHeader !== WEBHOOK_SECRET) {
    return new Response('unauthorized', { status: 401 });
  }

  const update = await req.json();

  if (update.callback_query) {
    await manejarCallbackQuery(update.callback_query);
    return new Response('ok');
  }

  const message = update.message;
  if (!message || typeof message.text !== 'string') {
    return new Response('ok');
  }

  const chatId = message.chat.id;
  const text = message.text.trim();

  if (text === '/start' || text === '/ayuda' || text === '/help') {
    await sendMessage(chatId, AYUDA, text === '/start' ? botonRegistrar() : undefined);
  } else if (text.startsWith('/registrar')) {
    const partes = text.split(/\s+/).filter(Boolean);
    const codigo = partes[1];
    const password = partes.slice(2).join(' ');

    if (!codigo || !password) {
      await sendMessage(
        chatId,
        'Toca el botón para registrarte con un formulario (recomendado), o escribe:\n/registrar CODIGO CONTRASEÑA',
        botonRegistrar(),
      );
    } else if (!/^[A-Za-z0-9]{6,12}$/.test(codigo)) {
      // INTRALU solo acepta letras y números (ej. 20182103J).
      await sendMessage(chatId, 'El código solo puede tener letras y números, ej. 20182103J.', botonRegistrar());
    } else {
      const passwordEncrypted = await encrypt(password, ENCRYPTION_KEY);
      const { error } = await supabase.from('usuarios').upsert(
        {
          chat_id: chatId,
          codigo_uni: codigo.toUpperCase(),
          password_encrypted: passwordEncrypted,
          active: true,
          consecutive_failures: 0,
          last_grades: {},
          cursos: {},
          seeded: false,
        },
        { onConflict: 'chat_id' },
      );

      await deleteMessage(chatId, message.message_id);

      if (error) {
        console.error(error);
        await sendMessage(chatId, '❌ No pude guardar tu registro, intenta de nuevo en un rato.');
      } else {
        await dispararChequeoInmediato();
        await sendMessage(
          chatId,
          `✅ Registrado con código <b>${codigo.toUpperCase()}</b>.\n\nYa estoy revisando tus notas — te mando tu estado actual por acá en cuanto termine.\nSi tu código o contraseña están mal, te aviso aquí también.`,
        );
      }
    }
  } else if (text === '/baja') {
    await supabase.from('usuarios').delete().eq('chat_id', chatId);
    await sendMessage(chatId, '🗑️ Listo, borré tu registro y tu contraseña.');
  } else if (text === '/estado') {
    const { data } = await supabase.from('usuarios').select('*').eq('chat_id', chatId).maybeSingle();
    if (!data) {
      await sendMessage(chatId, 'No estás registrado.', botonRegistrar());
    } else {
      const evaluaciones = Object.keys(data.last_grades ?? {}).length;
      const aviso = await avisoIntraluCaido(chatId);
      await sendMessage(
        chatId,
        [
          '📌 Estado de tu cuenta',
          '',
          `Código: <b>${data.codigo_uni}</b>`,
          `Activo: ${data.active ? '🟢 sí' : '🔴 no (tu contraseña parece estar mal)'}`,
          `Evaluaciones registradas: <b>${evaluaciones}</b>`,
          `Última actualización: ${formatearFecha(data.updated_at)}`,
        ].join('\n') + (aviso || avisoDesactualizado(data)),
        data.active ? undefined : botonRegistrar(),
      );
    }
  } else if (text === '/notas') {
    const { data } = await supabase.from('usuarios').select('*').eq('chat_id', chatId).maybeSingle();
    if (!data) {
      await sendMessage(chatId, 'No estás registrado.', botonRegistrar());
    } else {
      const cursos = (data.cursos ?? {}) as Record<string, CursoMeta>;
      const bloque = agruparPorCurso(cursos);
      // Solo mostrar la fecha si ya hubo al menos un chequeo exitoso
      // (seeded=true) — si no, updated_at todavía es la fecha de registro,
      // no de un chequeo real, y mostrarla sería engañoso (ej. durante una
      // caída larga de INTRALU antes del primer chequeo exitoso).
      const actualizado = data.seeded ? `\n\nÚltima actualización: ${formatearFecha(data.updated_at)}` : '';
      // Si INTRALU está caído ya lo dice avisoIntraluCaido; si no, puede que
      // igual los chequeos estén fallando (login rechazado).
      const aviso = (await avisoIntraluCaido(chatId)) || avisoDesactualizado(data);
      if (!bloque) {
        const mensaje = data.seeded
          ? `Todavía no tienes notas registradas.${actualizado}`
          : 'Todavía no pude revisar tus notas por primera vez — te aviso apenas termine.';
        await sendMessage(chatId, mensaje + aviso);
      } else {
        await sendMessage(chatId, `📋 Tus notas (ciclo actual):\n\n${bloque}${actualizado}${aviso}`);
      }
    }
  } else if (text === '/ciclos') {
    const { data } = await supabase.from('usuarios').select('*').eq('chat_id', chatId).maybeSingle();
    if (!data) {
      await sendMessage(chatId, 'No estás registrado.', botonRegistrar());
    } else {
      const periodos = (data.periodos_disponibles ?? []) as string[];
      if (periodos.length === 0) {
        await sendMessage(
          chatId,
          'Todavía no tengo la lista de tus ciclos — espera al próximo chequeo (cada 5 min) e intenta de nuevo.',
        );
      } else {
        const botones = periodos.map((codper) => ({ text: etiquetaCorta(codper), callback_data: `ciclo:${codper}` }));
        const filas = [];
        for (let i = 0; i < botones.length; i += 4) filas.push(botones.slice(i, i + 4));
        await sendMessage(chatId, '📚 Elige un ciclo para ver tus notas de ese período:', { inline_keyboard: filas });
      }
    }
  } else if (text === '/fichas') {
    const { data } = await supabase.from('usuarios').select('chat_id').eq('chat_id', chatId).maybeSingle();
    if (!data) {
      await sendMessage(chatId, 'No estás registrado.', botonRegistrar());
    } else {
      await sendMessage(chatId, '📄 Elige la ficha que quieres descargar:', {
        inline_keyboard: FICHAS.map((f) => [{ text: f.label, callback_data: `ficha:${f.id}` }]),
      });
    }
  } else if (text === '/avisos') {
    const { data } = await supabase.from('usuarios').select('avisos_activos').eq('chat_id', chatId).maybeSingle();
    if (!data) {
      await sendMessage(chatId, 'No estás registrado.', botonRegistrar());
    } else {
      const { texto, markup } = mensajeAvisos(data.avisos_activos !== false);
      await sendMessage(chatId, texto, markup);
    }
  } else if (text.startsWith('/simular')) {
    const partes = text.split(/\s+/).filter(Boolean);
    const codcurArg = partes[1]?.toUpperCase();

    const { data } = await supabase.from('usuarios').select('*').eq('chat_id', chatId).maybeSingle();
    if (!data) {
      await sendMessage(chatId, 'No estás registrado.', botonRegistrar());
    } else {
      const cursos = (data.cursos ?? {}) as Record<string, CursoMeta>;
      const simulables = Object.entries(cursos).filter(([, meta]) => tienePendientes(meta));

      if (codcurArg) {
        const encontrado = simulables.find(([key]) => key.startsWith(`${codcurArg}-`));
        if (!encontrado) {
          await sendMessage(
            chatId,
            `No encontré "${codcurArg}" con notas pendientes para simular. Escribe /simular sin argumentos para ver la lista.`,
          );
        } else {
          const [, meta] = encontrado;
          await sendMessage(chatId, `📐 ${meta.nombre}`, botonSimular(codcurArg));
        }
      } else if (simulables.length === 0) {
        await sendMessage(chatId, 'No tengo cursos con notas pendientes para simular todavía.');
      } else {
        const botones = simulables.map(([key, meta]) => [
          { text: meta.nombre, web_app: { url: `${SIMULADOR_URL}?curso=${key.split('-')[0]}` } },
        ]);
        await sendMessage(chatId, '📐 Elige un curso para simular:', { inline_keyboard: botones });
      }
    }
  } else {
    await sendMessage(chatId, 'No entendí ese comando. Usa /ayuda para ver la lista.');
  }

  return new Response('ok');
});
