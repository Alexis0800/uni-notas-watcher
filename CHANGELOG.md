# Changelog

Todos los cambios notables de este proyecto se documentan en este archivo.

El formato está basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/),
y este proyecto sigue [Versionado Semántico](https://semver.org/lang/es/).

## [Unreleased]

### Added

- **Modo demo sin credenciales (`pnpm run demo`).** Corre el mismo código de
  scraping, detección de notas nuevas y avisos contra datos de ejemplo
  inventados en `sample-data/`, y escribe un reporte CSV. Más la
  presentación del proyecto final en `presentation/` y `requirements.txt`.
- **Los chequeos reusan la sesión de INTRALU.** La sesión (cookies) se
  guarda cifrada en `usuarios.sesion_encrypted` y se reusa mientras siga
  viva, en vez de loguear cada 5 min. Cada login pasa por el reCAPTCHA y
  gasta uno de los 5 logins por IP; ahora solo se loguea cuando la sesión
  vence. Requiere correr el `alter table` nuevo de `supabase/schema.sql`
  (sin la columna todo sigue funcionando como antes).
- **El log de cada chequeo dice cuántos cursos y notas vio**
  (`período 20262, 6 curso(s), 14 evaluación(es) con nota`) y avisa si un
  usuario que tenía notas de pronto tiene 0.
- **`/notas` y `/estado` avisan cuando los datos no están al día:** si el
  último chequeo exitoso tiene más de 30 min, dicen que no se pudo revisar
  INTRALU desde esa hora.

- **Login con navegador cuando INTRALU exige el reCAPTCHA.** El reCAPTCHA
  del login es v3 (invisible, no hay casilla): la página genera el token
  sola al enviar el form. Si el login por HTTP es rechazado por reCAPTCHA,
  `login()` lo repite con Chrome headless (`playwright-core`, usando el
  Chrome que ya trae el runner de GitHub) y copia las cookies de sesión al
  cliente axios de siempre.

### Fixed

- **"La verificación de seguridad falló" ya no cuenta como contraseña
  mala.** Desde el 2026-12-01 INTRALU contesta eso cuando rechaza el token
  de reCAPTCHA; como no decía "captcha", sumaba strikes al usuario.
- **Una sesión vencida ya no se lee como "0 cursos".** Si la página de
  cursos redirige a `/login`, `fetchCursosMatriculados` falla con
  `SesionVencidaError` en vez de devolver una lista vacía.

- **Los avisos de notas vuelven a traer el nombre del curso.** INTRALU
  dejó de mostrarlo en la columna "Nombre" de la tabla de cursos (viene
  "--", en el período actual y en los pasados) y los avisos salían con
  "📘" solo. El nombre sigue en el JSON del horario de la misma página
  (`let horarios = [...]`, campo `nomcur`); `parsearCursos` lo toma de ahí
  y, si un curso no tiene horario, cae a la columna y por último al código
  del curso, así nunca sale vacío.
- **Los chequeos ya no se bloquean entre sí por el límite de logins de
  INTRALU.** El sitio acepta 5 intentos de login por IP y después contesta
  429 "Demasiados intentos" por ~90s. El 2026-09-29, con 4 usuarios
  activos, cada corrida gastaba 8 intentos de golpe (HTTP + navegador por
  usuario, todos en paralelo) y no entraba nadie. Ahora `login()` va de a
  uno, salta el intento por HTTP una vez visto el reCAPTCHA y, tras un 429
  (`RateLimitError`, no suma strikes), no sigue intentando hasta que pase
  el `Retry-After`. Además un 429 en el login por HTTP ya no se toma por
  login exitoso.
- **Un login bloqueado por reCAPTCHA ya no cuenta como contraseña mala.**
  Desde el 2026-09-28 INTRALU contesta "Por favor complete el reCAPTCHA" a
  todos los logins del watcher. Antes eso se trataba como credenciales
  rechazadas (strikes y, a las 48h, desactivación). Ahora es un
  `CaptchaError` aparte: no suma strikes, y al recién registrado se le avisa
  una vez en vez de dejarlo esperando un snapshot que nunca llega.
  `/ciclos` y `/fichas` también le explican el motivo real.
- **El registro valida el código de alumno** (solo letras y números), en el
  formulario y en `/registrar`, en vez de guardarlo y fallar recién en el
  primer chequeo.
- Workflows pasan a `actions/checkout@v5` y `actions/setup-node@v5` (Node 24).

## [1.4.1] - 2026-08-17

### Fixed

- **Un rechazo de login de INTRALU ya no desactiva usuarios por sí solo.** El
  2026-08-17 el sitio le contestó "Acercarse a admisión para actualizar sus
  datos" a todo el mundo (un flag que debía apuntar solo a ingresantes) y el
  watcher desactivó a los 3 usuarios activos en 3 minutos: el ciclo corto de
  60s, que se activa cuando INTRALU está caído, acumuló los 3 rechazos a toda
  velocidad. Ahora desactivar pide además que haga más de 48h que no se logra
  entrar (`MIN_FAILURE_WINDOW_MS`), y no se desactiva a nadie en una corrida
  donde INTRALU rechazó a todos y no dejó entrar a nadie
  (`esRechazoSistemico`). Ninguna de las dos señales mira el texto del
  mensaje de error, que la universidad puede cambiar cuando quiera. La ventana
  de 48h no necesitó columna nueva: `updated_at` ya es la fecha del último
  chequeo que entró bien.
- **Un rechazo de login ahora marca INTRALU como en pie.** El sitio contestó,
  así que está respondiendo aunque no deje entrar. Sin esto, una tanda entera
  de rechazos dejaba `is_down=true` colgado y `check-grade.yml` se quedaba
  encadenando corridas cada 60s indefinidamente — que es justo lo que pasó
  cuando los 3 usuarios quedaron desactivados y no quedó nadie que pudiera
  loguearse para limpiar el estado.

## [1.4.0] - 2026-08-11

### Added

- **`/fichas`**: lista las fichas y constancias de
  `/informacion-academica/fichas` como botones y descarga la que se elija,
  mandándola al chat como PDF adjunto. Cada botón dispara
  `descargar-fichas.yml`, que corre `fetch-fichas.js` para esa ficha puntual.
  Nada se persiste: los bytes viven en el runner y se van con el job. Se
  listan todas, incluidas las que a veces fallan — el estado real de cada una
  se descubre al tocarla, y si la ficha ya no está en la página el bot
  responde con las que sí hay (la lista cambia: el mismo día se vio la página
  con 7 tarjetas y con 6).
- **Avisos de anuncios de INTRALU**: `check-anuncios.yml` revisa cada hora la
  home de cada usuario suscrito y le manda los anuncios, reglamentos,
  resoluciones y manuales nuevos, con su archivo adjunto incluido
  (`GET /anuncio/download/{codanu}`). Se revisa por usuario y no con una
  cuenta única porque no se pudo confirmar si la lista es global o por
  facultad. La primera corrida de cada usuario solo guarda el estado, sin
  avisar, para no mandar de golpe todo lo viejo.
- **`/avisos`**: activa o desactiva esos avisos sin darse de baja del bot —
  las notificaciones de notas nuevas siguen llegando igual. Nuevas columnas
  `anuncios_vistos`, `anuncios_seeded` y `avisos_activos` en `usuarios`
  (migración manual, ver `supabase/schema.sql`).
- Primeros tests automatizados del proyecto, con `node --test` (stdlib, sin
  dependencias nuevas): `pnpm test`. Cubren los parsers de fichas y anuncios,
  el diff de publicaciones vistas y el armado de mensajes.

## [1.3.0] - 2026-08-11

### Added

- **Aviso de caída de INTRALU al consultar `/notas` o `/estado`**: si el
  servicio lleva caído más del umbral mínimo (10 min, mismo que ya usa el
  aviso al admin), la respuesta agrega cuánto tiempo lleva caído y avisa
  que se notificará apenas vuelva — solo a quien preguntó, no a todos los
  usuarios activos. Quien pregunta queda anotado en la nueva tabla
  `service_status_interesados` (migración manual, ver `supabase/schema.sql`)
  y recibe un mensaje aparte cuando el servicio se recupera
  (`markIntraluUp` en `lib/service-status.js`), sin repetir el aviso a
  quien nunca preguntó nada durante la caída.

## [1.2.0] - 2026-07-16

### Added

- **`/ciclos`**: consulta las notas de un ciclo pasado bajo demanda, un
  período a la vez (nunca todos de golpe) — la primera vez que se pide
  un período dispara un login real (`fetch-historial.yml`, workflow
  aparte); una vez consultado, queda en caché permanente (`historial`)
  y las siguientes veces responde al toque.
- Primer uso de botones sin Mini App en el bot (`callback_query`) — los
  botones de `/ciclos` son una elección simple, no necesitan un
  formulario.

### Changed

- Etiquetas de los botones de `/ciclos` acortadas (año de 2 dígitos +
  dígito de ciclo, ej. `26-1`) y agrupadas en filas de 4 en vez de una
  por fila, para que quepan más sin tanto scroll.
- Al tocar un botón de `/ciclos`, el mensaje se edita en el momento
  (quita los botones y deja "seleccionado" o "buscando..., puede
  tardar unos minutos") en vez de solo cerrar el spinner sin dejar
  ningún rastro — evitaba que alguien pensara que no funcionó y
  volviera a tocar el mismo botón.
- `/ciclos` agregado al menú nativo de comandos de Telegram
  (`setMyCommands`, documentado en [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md))
  — antes solo aparecía en `/ayuda`.

## [1.1.0] - 2026-07-16

### Added

- **Chips NSP/0A en el simulador** (`public/simulador.html`): cada
  evaluación pendiente se puede marcar como "No Se Presentó" o "Anulada"
  con un toque, en vez de tener que saber que ambas cuentan como 0.
- **Fórmulas y PP visibles en el simulador**: se muestra el texto crudo
  de las fórmulas de prácticas/nota final de INTRALU, y el resultado
  desglosa el promedio de prácticas (PP) por separado, con un aviso si
  da menos de 6.
- **`check-new-registration.yml`**: workflow aparte (con su propio
  `concurrency group`) que revisa solo a los recién registrados apenas
  se registran — no comparte carril con la cadena de 5 min de
  `check-grade.yml`, así que corre casi al instante en vez de encolarse
  detrás de ella.
- **Promedio del curso en `/notas` y en los avisos de notas nuevas**:
  INTRALU ya calcula `promedios.promedio_final` por curso — ahora se
  muestra tal cual (sin recalcularlo) para no tener que sacar la cuenta
  a mano. Documentado en [`docs/GRADING-RULES.md`](docs/GRADING-RULES.md).
- **Mostrar/ocultar contraseña** en el formulario de registro, con
  validación en vivo por campo y bloqueo de los inputs mientras se
  envía.
- Botón de registro agregado a mensajes que antes solo lo mencionaban en
  texto (aviso de desactivación por login fallido, `/estado` cuando la
  cuenta está inactiva).

### Changed

- El chequeo casi-inmediato al registrarse ahora dispara
  `check-new-registration.yml` en vez de `check-grade.yml` — la primera
  versión compartía el `concurrency group` de la cadena de 5 min, que
  casi siempre está ocupada, así que en la práctica no era tan
  inmediato (ver [`docs/SCALING.md`](docs/SCALING.md)).
- `/notas` pasa a leer de `cursos` en vez de `last_grades` (mismo
  filtro de evaluaciones ya calificadas, ahora agrupado junto con el
  promedio de cada curso).
- Mensaje de confirmación de registro reescrito (más corto, sin la
  promesa vaga de "en los próximos minutos") en **ambos** caminos de
  registro: el comando de texto (`telegram-webhook`) y el formulario de
  Mini App (`registro-webapp`) — el segundo había quedado sin el
  tratamiento en una primera pasada, encontrado en revisión.
- La primera revisión tras registrarse manda un snapshot completo de
  notas en vez de guardar el estado en silencio.
- `AYUDA` y `/estado` reciben el mismo tratamiento visual (negritas,
  🟢/🔴) que ya tenía el resto de mensajes del bot.
- Ícono de mostrar/ocultar contraseña pasa de emoji (👁/🙈, que se ven
  distinto según el sistema operativo) a un ícono SVG propio.

### Fixed

- El simulador podía dejar que una nota anulada (0A) fuera la que
  `MIN(...)` descarta al elegir la nota más baja de un curso — una
  anulada ahora nunca es candidata a ser la descartada, aunque
  numéricamente sea la más baja.

### Security

- Documentados `WORKFLOW_DISPATCH_TOKEN` (GitHub) y
  `GITHUB_DISPATCH_TOKEN` (Supabase) en
  [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) — ambos acotados a permiso
  de solo Actions de este repo, sin acceso a código ni credenciales.

## [1.0.0] - 2026-07-16

Primera versión publicada. Bot de Telegram multiusuario que revisa
[INTRALU](https://alumnos.uni.edu.pe) y avisa por Telegram cuando aparece
una nota nueva.

### Added

- **Bot de Telegram** (`supabase/functions/telegram-webhook`): comandos
  `/registrar`, `/notas`, `/simular`, `/estado`, `/baja`, `/ayuda`.
- **Registro seguro vía Mini App** (`registro-webapp`): formulario dentro
  de Telegram — la contraseña de INTRALU nunca se escribe como texto en
  el chat. Verificación del `initData` con HMAC-SHA256 (algoritmo oficial
  de Telegram) para confiar en el `chat_id` sin sesión de servidor.
- **Chequeo periódico de notas** (`check-all-users.js`, GitHub Actions):
  login a INTRALU y notificación por Telegram evaluación por evaluación
  (no solo la nota final del curso), con 🟢/🔴 según aprobado/desaprobado
  y manejo de notas anuladas (`0A`) y no presentadas (`NSP`).
- **Simulador de nota final** (Mini App `simular-datos`): elige un curso y
  calcula con cuánto se aprueba usando la fórmula real de INTRALU como
  fuente de verdad (no una lista fija de evaluaciones), incluyendo el caso
  del Examen Sustitutorio.
- **Cifrado de credenciales**: contraseñas cifradas con AES-256-GCM
  (`lib/crypto.js` / `supabase/functions/*/crypto.ts`), llave maestra
  fuera de la base de datos, RLS sin policies en la tabla `usuarios`.
- **Cola de revisión por antigüedad**: cuando los usuarios activos superan
  lo que cabe en una sola pasada de 5 min, `check-all-users.js` prioriza a
  los nunca revisados y luego a los más atrasados (`seeded`/`updated_at`),
  en vez de dejar que las pasadas se atrasen sin límite.
- **Auto-encadenado de corridas** (`check-grade.yml`): cada corrida
  dispara la siguiente ~5 min después vía la API de GitHub
  (`workflow_dispatch`), en vez de depender solo del `schedule` nativo de
  GitHub Actions — medido y confirmado como poco confiable para
  intervalos de 5 min (ver [`docs/SCALING.md`](docs/SCALING.md)).
- **`benchmark-concurrency.js`**: script para medir el tiempo real de
  login + notas contra INTRALU a distinta concurrencia.
- **Documentación completa**: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md),
  [`docs/SECURITY.md`](docs/SECURITY.md),
  [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md),
  [`docs/GRADING-RULES.md`](docs/GRADING-RULES.md),
  [`docs/SCALING.md`](docs/SCALING.md), [`CONTRIBUTING.md`](CONTRIBUTING.md).

### Changed

- Migración de npm a pnpm — bloquea por defecto los scripts
  `postinstall` de las dependencias (un vector común de ataques a la
  cadena de suministro) y verifica el lockfile en cada install.
- `CONCURRENCY` del chequeo periódico subido de 5 a 15, y
  `SECONDS_PER_USER`/`RUN_WINDOW_SECONDS` recalibrados con mediciones
  reales desde GitHub Actions (~28-30s/usuario) en vez de una medición
  local (~14s/usuario) que no reflejaba la red real de producción.

### Security

- Header secreto (`X-Telegram-Bot-Api-Secret-Token`) validado en el
  webhook antes de procesar cualquier mensaje.
- Ninguna credencial real vive en el código ni en el historial de git —
  todo son Secrets de GitHub/Supabase.
- Detalle completo del modelo de amenazas, qué se probó y los incidentes
  reales durante el desarrollo (y cómo se corrigieron) en
  [`docs/SECURITY.md`](docs/SECURITY.md).
