// Offline demo of the watcher: runs the SAME scraping, new-grade detection
// and alert formatting code used by check-all-users.js, but against the
// sample data in sample-data/ instead of the real INTRALU site. It needs no
// credentials, no Supabase and no Telegram.
//
//   pnpm run demo                 → simulates two checks and prints the alerts
//   pnpm run demo -- --telegram   → also sends the alerts to Telegram
//                                   (needs TELEGRAM_TOKEN and CHAT_ID in .env)
//
// What the demo does:
//   1. First check with sample-data/grades-before.json → grade snapshot.
//   2. Next check with sample-data/grades-after.json → alerts only what
//      changed (new grades, an annulled "0A" grade, etc.).
//   3. Writes a CSV report to demo/output/grades-report.csv.
//
// The real bot talks to students in Spanish (lib/notificaciones.js). The
// console shows an English translation of each alert; with --telegram the
// original Spanish message is what gets sent.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { fetchCursosMatriculados, fetchEvaluaciones, formatearNota } = require('../lib/session');
const { agruparPorCurso, sendTelegram } = require('../lib/notificaciones');

const DATA_DIR = path.join(__dirname, '..', 'sample-data');
const OUT_DIR = path.join(__dirname, 'output');

// Fake HTTP client: answers what INTRALU would answer, but from the sample
// files. fetchCursosMatriculados calls .get and fetchEvaluaciones calls
// .post, just like with the real axios client.
function fakeClient(gradesByCourse) {
  return {
    async get() {
      return { data: fs.readFileSync(path.join(DATA_DIR, 'courses.html'), 'utf8'), request: { res: { responseUrl: '' } } };
    },
    async post(_url, params) {
      const key = `${params.get('codcur')}-${params.get('seccion')}`;
      return { data: gradesByCourse[key] || { data: [] } };
    },
  };
}

// Same logic as checkUser() in check-all-users.js: builds the map of
// assessments that have a registration date, plus each course's metadata.
async function check(client) {
  const { codper, csrfToken, cursos } = await fetchCursosMatriculados(client);
  const currentMap = {};
  const coursesMeta = {};
  for (const course of cursos) {
    const { evaluaciones, formulas, promedios } = await fetchEvaluaciones(client, csrfToken, { codper, ...course });
    const courseKey = `${course.codcur}-${course.seccion}`;
    coursesMeta[courseKey] = { nombre: course.nombre, formulas, promedios };
    for (const ev of evaluaciones) {
      if (!ev.fecha) continue;
      currentMap[`${codper}:${courseKey}:${ev.camnot}`] = {
        cursoKey: courseKey,
        curso: course.nombre,
        descripcion: ev.descripcion,
        nota: ev.nota,
        anulada: ev.anulada,
        valor: formatearNota(ev),
        fecha: ev.fecha,
      };
    }
  }
  return { codper, courses: cursos, currentMap, coursesMeta };
}

function changes(previousMap, currentMap) {
  return Object.entries(currentMap)
    .filter(([k, ev]) => !previousMap[k] || previousMap[k].valor !== ev.valor)
    .map(([, ev]) => ev);
}

// Alerts use Telegram HTML (<b>); the console shows them without tags and
// translated to English.
const TRANSLATIONS = [
  ['📋 Estas son tus notas actuales en INTRALU:', '📋 These are your current grades in INTRALU:'],
  ['🎓 Nueva(s) nota(s) en INTRALU:', '🎓 New grade(s) in INTRALU:'],
  ['PP (prácticas)', 'Quiz average'],
  ['Promedio del curso', 'Course average'],
];
const forConsole = (s) => TRANSLATIONS.reduce((t, [es, en]) => t.split(es).join(en), s.replace(/<\/?b>/g, ''));

function csv(currentMap, coursesMeta) {
  const rows = [['course', 'assessment', 'grade', 'registered_on', 'course_average']];
  for (const ev of Object.values(currentMap)) {
    rows.push([ev.curso, ev.descripcion, ev.valor, ev.fecha, coursesMeta[ev.cursoKey]?.promedios?.promedio_final ?? '']);
  }
  return rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n') + '\n';
}

async function main() {
  const withTelegram = process.argv.includes('--telegram');
  const load = (f) => JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8'));
  const send = async (text) => {
    console.log(forConsole(text));
    if (withTelegram) await sendTelegram(process.env.TELEGRAM_TOKEN, process.env.CHAT_ID, text);
  };
  if (withTelegram && !(process.env.TELEGRAM_TOKEN && process.env.CHAT_ID)) {
    throw new Error('--telegram needs TELEGRAM_TOKEN and CHAT_ID in .env');
  }

  console.log('=== Check 1: student just registered (snapshot) ===\n');
  const first = await check(fakeClient(load('grades-before.json')));
  await send(`📋 Estas son tus notas actuales en INTRALU:\n\n${agruparPorCurso(Object.values(first.currentMap), first.coursesMeta)}`);

  console.log('\n=== Check 2: 5 minutes later ===\n');
  const second = await check(fakeClient(load('grades-after.json')));
  const diff = changes(first.currentMap, second.currentMap);
  if (diff.length > 0) {
    await send(`🎓 Nueva(s) nota(s) en INTRALU:\n\n${agruparPorCurso(diff, second.coursesMeta)}`);
  } else {
    console.log('(no changes, no alert sent)');
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outFile = path.join(OUT_DIR, 'grades-report.csv');
  fs.writeFileSync(outFile, csv(second.currentMap, second.coursesMeta));
  console.log(
    `\nSummary: term ${second.codper}, ${second.courses.length} course(s), ` +
      `${Object.keys(second.currentMap).length} graded assessment(s), ${diff.length} new.`,
  );
  console.log(`CSV report: ${path.relative(process.cwd(), outFile)}`);
}

main().catch((err) => {
  console.error('❌', err.message);
  process.exit(1);
});
