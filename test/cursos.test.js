const test = require('node:test');
const assert = require('node:assert');
const { parsearCursos } = require('../lib/session');

// Recorte del HTML real de /informacion-academica/cursos (2026-11-03): la
// columna "Nombre" viene como "--" y el nombre solo está en el JSON del
// horario (`nomcur`, con un guion al final). Docentes inventados.
const HTML_CURSOS = `
<meta name="csrf-token" content="tok123">
<select id="cb-periodos"><option value="20262" selected>2026-2</option><option value="20261">2026-1</option></select>
<table><thead><tr><th>Curso</th><th>Nombre</th></tr></thead><tbody>
<tr><td>SI036 -X </td><td>--</td><td><button class="btn-ver-curso" data-codper='20262' data-codcur='SI036' data-seccion='X'></button></td></tr>
<tr><td>SI055 -U </td><td>--</td><td><button class="btn-ver-curso" data-codper='20262' data-codcur='SI055' data-seccion='U'></button></td></tr>
<tr><td>SI999 -U </td><td>--</td><td><button class="btn-ver-curso" data-codper='20262' data-codcur='SI999' data-seccion='U'></button></td></tr>
<tr><td>SI888 -U </td><td>CURSO EN LA TABLA-</td><td><button class="btn-ver-curso" data-codper='20262' data-codcur='SI888' data-seccion='U'></button></td></tr>
</tbody></table>
<script>
        let horarios = [{"codcur":"SI036","seccion":"X","nomcur":"TALLER DE INVESTIGACION-","nomdoc":"DOCENTE UNO"},{"codcur":"SI055","seccion":"U","nomcur":"GESTION DE PROYECTOS-","nomdoc":"DOCENTE DOS"},{"codcur":"SI055","seccion":"U","nomcur":"GESTION DE PROYECTOS-","nomdoc":"DOCENTE DOS"}];
</script>
`;

test('parsearCursos toma el nombre del horario cuando la columna viene "--"', () => {
  const { codper, csrfToken, cursos, periodos } = parsearCursos(HTML_CURSOS);
  assert.strictEqual(codper, '20262');
  assert.strictEqual(csrfToken, 'tok123');
  assert.deepStrictEqual(periodos, ['20262', '20261']);
  assert.deepStrictEqual(cursos.slice(0, 2), [
    { codcur: 'SI036', seccion: 'X', nombre: 'TALLER DE INVESTIGACION' },
    { codcur: 'SI055', seccion: 'U', nombre: 'GESTION DE PROYECTOS' },
  ]);
});

test('parsearCursos nunca deja el nombre vacío: columna y después el código', () => {
  const { cursos } = parsearCursos(HTML_CURSOS);
  assert.strictEqual(cursos[2].nombre, 'SI999');
  assert.strictEqual(cursos[3].nombre, 'CURSO EN LA TABLA');
});

test('parsearCursos aguanta una página sin horario', () => {
  const { cursos } = parsearCursos(HTML_CURSOS.replace(/<script>[\s\S]*<\/script>/, ''));
  assert.deepStrictEqual(cursos.map((c) => c.nombre), ['SI036', 'SI055', 'SI999', 'CURSO EN LA TABLA']);
});
