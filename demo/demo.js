// Demo offline del watcher: corre el MISMO código de scraping, detección de
// notas nuevas y formato de avisos que usa check-all-users.js, pero contra
// los datos de ejemplo de sample-data/ en vez de INTRALU real. No necesita
// credenciales, Supabase ni Telegram.
//
//   pnpm run demo                 → simula dos chequeos y muestra los avisos
//   pnpm run demo -- --telegram   → además manda los avisos a Telegram
//                                   (requiere TELEGRAM_TOKEN y CHAT_ID en .env)
//
// Qué pasa en la demo:
//   1. Chequeo inicial con sample-data/notas-antes.json → snapshot de notas.
//   2. Chequeo siguiente con sample-data/notas-despues.json → solo avisa lo
//      que cambió (notas nuevas, nota anulada "0A", etc.).
//   3. Escribe un reporte CSV en demo/output/reporte-notas.csv.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { fetchCursosMatriculados, fetchEvaluaciones, formatearNota } = require('../lib/session');
const { agruparPorCurso, sendTelegram } = require('../lib/notificaciones');

const DATA_DIR = path.join(__dirname, '..', 'sample-data');
const OUT_DIR = path.join(__dirname, 'output');

// Cliente HTTP falso: responde lo mismo que respondería INTRALU, pero desde
// los archivos de ejemplo. fetchCursosMatriculados usa .get y
// fetchEvaluaciones usa .post, igual que con el cliente axios real.
function clienteFalso(notasPorCurso) {
  return {
    async get() {
      return { data: fs.readFileSync(path.join(DATA_DIR, 'cursos.html'), 'utf8'), request: { res: { responseUrl: '' } } };
    },
    async post(_url, params) {
      const clave = `${params.get('codcur')}-${params.get('seccion')}`;
      return { data: notasPorCurso[clave] || { data: [] } };
    },
  };
}

// Misma lógica que checkUser() en check-all-users.js: arma el mapa de
// evaluaciones con fecha de registro y la metadata de cada curso.
async function chequear(client) {
  const { codper, csrfToken, cursos } = await fetchCursosMatriculados(client);
  const currentMap = {};
  const cursosMeta = {};
  for (const curso of cursos) {
    const { evaluaciones, formulas, promedios } = await fetchEvaluaciones(client, csrfToken, { codper, ...curso });
    const cursoKey = `${curso.codcur}-${curso.seccion}`;
    cursosMeta[cursoKey] = { nombre: curso.nombre, formulas, promedios };
    for (const ev of evaluaciones) {
      if (!ev.fecha) continue;
      currentMap[`${codper}:${cursoKey}:${ev.camnot}`] = {
        cursoKey,
        curso: curso.nombre,
        descripcion: ev.descripcion,
        nota: ev.nota,
        anulada: ev.anulada,
        valor: formatearNota(ev),
        fecha: ev.fecha,
      };
    }
  }
  return { codper, cursos, currentMap, cursosMeta };
}

function diferencias(previousMap, currentMap) {
  return Object.values(
    Object.fromEntries(Object.entries(currentMap).filter(([k, ev]) => !previousMap[k] || previousMap[k].valor !== ev.valor)),
  );
}

// Los avisos usan HTML de Telegram (<b>); en la consola se ven sin etiquetas.
const sinHtml = (s) => s.replace(/<\/?b>/g, '');

function csv(currentMap, cursosMeta) {
  const filas = [['curso', 'evaluacion', 'nota', 'fecha_registro', 'promedio_curso']];
  for (const ev of Object.values(currentMap)) {
    filas.push([ev.curso, ev.descripcion, ev.valor, ev.fecha, cursosMeta[ev.cursoKey]?.promedios?.promedio_final ?? '']);
  }
  return filas.map((f) => f.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n') + '\n';
}

async function main() {
  const conTelegram = process.argv.includes('--telegram');
  const leer = (f) => JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8'));
  const enviar = async (texto) => {
    console.log(sinHtml(texto));
    if (conTelegram) await sendTelegram(process.env.TELEGRAM_TOKEN, process.env.CHAT_ID, texto);
  };
  if (conTelegram && !(process.env.TELEGRAM_TOKEN && process.env.CHAT_ID)) {
    throw new Error('--telegram necesita TELEGRAM_TOKEN y CHAT_ID en .env');
  }

  console.log('=== Chequeo 1: primer registro (snapshot) ===\n');
  const primero = await chequear(clienteFalso(leer('notas-antes.json')));
  await enviar(`📋 Estas son tus notas actuales en INTRALU:\n\n${agruparPorCurso(Object.values(primero.currentMap), primero.cursosMeta)}`);

  console.log('\n=== Chequeo 2: 5 minutos después ===\n');
  const segundo = await chequear(clienteFalso(leer('notas-despues.json')));
  const cambios = diferencias(primero.currentMap, segundo.currentMap);
  if (cambios.length > 0) {
    await enviar(`🎓 Nueva(s) nota(s) en INTRALU:\n\n${agruparPorCurso(cambios, segundo.cursosMeta)}`);
  } else {
    console.log('(sin cambios, no se manda aviso)');
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const salida = path.join(OUT_DIR, 'reporte-notas.csv');
  fs.writeFileSync(salida, csv(segundo.currentMap, segundo.cursosMeta));
  console.log(
    `\nResumen: período ${segundo.codper}, ${segundo.cursos.length} curso(s), ` +
      `${Object.keys(segundo.currentMap).length} evaluación(es) con nota, ${cambios.length} nueva(s).`,
  );
  console.log(`Reporte CSV: ${path.relative(process.cwd(), salida)}`);
}

main().catch((err) => {
  console.error('❌', err.message);
  process.exit(1);
});
