const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { newClient, serializarSesion, restaurarSesion, sesionViva, fetchCursosMatriculados, SesionVencidaError, terminoEnLogin } = require('../lib/session');

// Servidor falso: "/" da 200 solo con la cookie de sesión, si no redirige a
// /login como INTRALU.
function servidor() {
  const srv = http.createServer((req, res) => {
    const logueado = (req.headers.cookie || '').includes('sesion=ok');
    if (req.url === '/entrar') {
      res.writeHead(302, { 'Set-Cookie': 'sesion=ok; Path=/', Location: '/' });
      return res.end();
    }
    if (req.url === '/login') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<meta name="csrf-token" content="x"><form></form>');
    }
    if (!logueado) {
      res.writeHead(302, { Location: '/login' });
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<p>home</p>');
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv)));
}

test('una sesión serializada se restaura con sus cookies y sigue viva', async () => {
  const srv = await servidor();
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const client = newClient();
    await client.get(`${base}/entrar`);
    assert.strictEqual(await sesionViva(client, base), true);

    const restaurado = restaurarSesion(serializarSesion(client));
    assert.strictEqual(restaurado.defaults.headers['User-Agent'], client.defaults.headers['User-Agent']);
    assert.strictEqual(await sesionViva(restaurado, base), true);

    assert.strictEqual(await sesionViva(newClient(), base), false);
  } finally {
    srv.close();
  }
});

test('terminoEnLogin detecta la redirección a /login', async () => {
  const srv = await servidor();
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const res = await newClient().get(`${base}/informacion-academica/cursos`);
    assert.strictEqual(terminoEnLogin(res), true);
    const client = newClient();
    await client.get(`${base}/entrar`);
    assert.strictEqual(terminoEnLogin(await client.get(`${base}/`)), false);
  } finally {
    srv.close();
  }
});

test('SesionVencidaError existe y tiene mensaje', () => {
  assert.match(new SesionVencidaError().message, /venció/);
  assert.strictEqual(typeof fetchCursosMatriculados, 'function');
});
