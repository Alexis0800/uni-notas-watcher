const { login, serializarSesion, restaurarSesion, sesionViva } = require('./session');
const { encrypt, decrypt } = require('./crypto');

// Abre una sesión de INTRALU para `usuario` reusando la que quedó guardada
// en usuarios.sesion_encrypted si sigue viva, y si no, logueando de nuevo
// y guardando la nueva.
//
// Por qué: cada login pasa por el reCAPTCHA de INTRALU y gasta uno de los 5
// logins por IP (ver login() en lib/session.js). Con un chequeo cada 5 min
// eran ~12 logins por hora por usuario; con la sesión reusada es uno cada
// vez que la sesión vence.
//
// Los errores de login (CredentialError, CaptchaError, red) salen tal cual:
// el que llama los clasifica igual que antes.
//
// Si la columna sesion_encrypted no existe todavía (falta correr la
// migración de supabase/schema.sql), `usuario.sesion_encrypted` llega
// undefined y el UPDATE falla: se loguea y se sigue como antes.
async function abrirSesion(supabase, usuario, encryptionKey) {
  if (usuario.sesion_encrypted) {
    try {
      // La sesión se guarda junto al código con que se abrió: si la persona
      // se volvió a registrar con otro código, la vieja no le sirve.
      const { codigo, sesion } = JSON.parse(await decrypt(usuario.sesion_encrypted, encryptionKey));
      if (codigo === usuario.codigo_uni) {
        const client = restaurarSesion(sesion);
        if (await sesionViva(client)) return { client, reusada: true };
      }
    } catch {
      // Sesión ilegible (p. ej. se rotó la clave): se loguea de nuevo.
    }
  }

  const password = await decrypt(usuario.password_encrypted, encryptionKey);
  const client = await login(usuario.codigo_uni, password);
  await guardarSesion(supabase, usuario, client, encryptionKey);
  return { client, reusada: false };
}

async function guardarSesion(supabase, usuario, client, encryptionKey) {
  const texto = JSON.stringify({ codigo: usuario.codigo_uni, sesion: serializarSesion(client) });
  const sesion = await encrypt(texto, encryptionKey);
  const { error } = await supabase.from('usuarios').update({ sesion_encrypted: sesion }).eq('id', usuario.id);
  if (error) console.error(`⚠️ No pude guardar la sesión (¿falta la columna sesion_encrypted?): ${error.message}`);
}

// Para cuando la sesión resultó vencida a mitad de camino: la próxima vez
// se loguea directo, sin probar la vieja.
async function olvidarSesion(supabase, id) {
  await supabase.from('usuarios').update({ sesion_encrypted: null }).eq('id', id);
}

module.exports = { abrirSesion, olvidarSesion };
