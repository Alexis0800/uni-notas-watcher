# uni-notas-watcher

> 🇬🇧 English version: [`README.md`](README.md)

Bot de Telegram multiusuario que revisa [INTRALU](https://alumnos.uni.edu.pe)
(el intranet de alumnos de la Universidad Nacional de Ingeniería, Perú) y
avisa automáticamente cuando aparece una nota nueva — por evaluación
(Práctica 1, Examen Parcial, Examen Final, etc.), no solo la nota final del
curso. También permite ver todas las notas registradas agrupadas por curso
(con el promedio de cada curso ya calculado, sin sacar la cuenta a mano) y
simular con cuánto se aprueba cada curso antes de que salgan las notas
que faltan.

**Bot en producción:** [@OrceBotV2_bot](https://t.me/OrceBotV2_bot)

> **Proyecto final del curso.** Herramienta desarrollada con un agente de
> programación basado en LLM (**Claude Code**) para automatizar una tarea
> diaria real: revisar a mano el intranet de la universidad cada vez que se
> espera una nota. Tema elegido: *web scraping y notificaciones*.
> Presentación: [`presentation/uni-notas-watcher.pptx`](presentation/uni-notas-watcher.pptx)
> ([PDF](presentation/uni-notas-watcher.pdf)).

## Objetivo

Antes de este bot, saber si salió una nota significaba entrar a INTRALU,
pasar el login con reCAPTCHA, abrir curso por curso y sacar la cuenta del
promedio a mano, varias veces al día en semana de exámenes. El objetivo es
automatizar todo eso: revisar INTRALU cada 5 minutos por cada alumno
registrado y avisar por Telegram solo cuando hay algo nuevo.

## Funciones principales

- **Aviso de notas nuevas por evaluación** (Práctica 1, Examen Parcial,
  Examen Final...), no solo la nota final del curso, con 🟢/🔴 según si
  aprueba (≥ 10), `NSP` (no se presentó) y `0A` (anulada).
- **Promedio de cada curso** tal como lo calcula INTRALU, sin sacar la
  cuenta a mano.
- **Simulador** (`/simular`): con cuánto se aprueba un curso según las
  fórmulas reales del curso y las notas que faltan.
- **Ciclos pasados** (`/ciclos`), **descarga de fichas en PDF** (`/fichas`)
  y **avisos de anuncios nuevos** (`/avisos`).
- **Multiusuario y seguro:** contraseñas cifradas con AES-GCM, registro por
  Mini App de Telegram (la contraseña nunca va como mensaje de chat).
- **Robusto frente al sitio:** reCAPTCHA v3 resuelto con Chrome headless,
  límite de 5 logins por IP respetado, reuso de sesión, aviso cuando
  INTRALU se cae y cuando vuelve.

## Probarlo en 1 minuto (modo demo, sin credenciales)

La carpeta [`sample-data/`](sample-data/) tiene datos de ejemplo
**inventados** (cursos, docentes y notas ficticias) con exactamente la
misma estructura que devuelve INTRALU. El modo demo corre el **mismo
código real** de scraping (`lib/session.js`), detección de notas nuevas y
formato de avisos (`lib/notificaciones.js`) contra esos archivos, sin
tocar INTRALU, Supabase ni Telegram.

```bash
# Requisitos: Node.js 22 o superior
corepack enable          # activa pnpm (viene con Node)
pnpm install             # instala dependencias (ver package.json)
pnpm run demo            # simula dos chequeos y muestra los avisos
pnpm test                # 43 tests unitarios (node:test)
```

Qué hace la demo:

1. **Chequeo 1** con `sample-data/grades-before.json`: manda el snapshot de
   notas actuales (lo que recibe un alumno al registrarse).
2. **Chequeo 2** con `sample-data/grades-after.json`: compara contra el
   chequeo anterior y avisa **solo lo que cambió** (notas nuevas, una nota
   anulada, promedios actualizados).
3. Escribe un reporte en `demo/output/grades-report.csv`.

Salida real de `pnpm run demo`:

![Salida de la demo](docs/img/demo-terminal.png)

Opcional: `pnpm run demo -- --telegram` manda esos mismos avisos a tu
Telegram si pones `TELEGRAM_TOKEN` y `CHAT_ID` en `.env`
(copia de [`.env.example`](.env.example)).

## Instalación completa y comandos

Para correr el sistema real (contra INTRALU, con Supabase y GitHub
Actions) seguí [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md). Resumen:

```bash
pnpm install
cp .env.example .env     # completa tus propias credenciales
pnpm run test-login      # login de diagnóstico contra INTRALU con tu usuario
pnpm run check-all       # chequeo completo de todos los usuarios activos
```

| Comando | Qué hace |
|---|---|
| `pnpm run demo` | Demo offline con datos de ejemplo |
| `pnpm test` | Tests unitarios |
| `pnpm run test-login` | Prueba el login y el scraping con tu usuario |
| `pnpm run check-all` | Chequeo periódico (lo corre GitHub Actions cada 5 min) |
| `pnpm run fetch-historial` | Notas de un ciclo pasado (`/ciclos`) |
| `pnpm run fetch-fichas` | Descarga una ficha en PDF (`/fichas`) |
| `pnpm run check-anuncios` | Revisa anuncios nuevos de INTRALU |

**Dependencias:** el proyecto es Node.js, así que sus paquetes se instalan
desde [`package.json`](package.json) (versiones fijadas en
`pnpm-lock.yaml`). [`requirements.txt`](requirements.txt) lista esas mismas
dependencias y los requisitos de entorno (Node 22+, pnpm, Chrome).

## Para usarlo (si eres estudiante UNI)

1. Abre el chat con [@OrceBotV2_bot](https://t.me/OrceBotV2_bot) en Telegram.
2. Toca `/start` y luego el botón **📝 Registrarme** — se abre un
   formulario dentro de Telegram, sin escribir tu contraseña como
   mensaje de texto en el chat.
3. En cuanto te registres, reviso tus notas casi al toque y te mando tu
   estado actual. Desde ahí, cada 5 minutos te aviso si hay algo nuevo.
   Usa `/notas` para ver todo lo registrado hasta ahora, o `/simular`
   para calcular con cuánto necesitas aprobar un curso.

## Comandos del bot

- `/registrar` — abre el formulario de registro (o `/registrar CODIGO CONTRASEÑA` por texto)
- `/notas` — todas tus notas registradas, agrupadas por curso, con 🟢/🔴 y el promedio de cada curso
- `/ciclos` — consulta tus notas de un ciclo anterior (bajo demanda, un período a la vez)
- `/fichas` — lista tus fichas y constancias de INTRALU y descarga la que elijas como PDF
- `/avisos` — activa o desactiva los avisos de anuncios nuevos de INTRALU
- `/simular` — elige un curso y simula tu nota final con lo que falta
- `/estado` — si estás activo y cuándo se revisó por última vez
- `/baja` — borra tu registro y tu contraseña
- `/ayuda` — lista de comandos

## Uso del LLM en el desarrollo

Todo el proyecto se construyó conversando con **Claude Code** (agente de
programación de Anthropic) en la terminal y en GitHub. El flujo de trabajo
fue el mismo para cada función:

1. **Diseño:** describir el problema en lenguaje natural y pedir un
   diseño antes de escribir código. Los diseños quedaron guardados en
   [`docs/superpowers/specs/`](docs/superpowers/specs/).
2. **Plan:** convertir el diseño en un plan paso a paso
   ([`docs/superpowers/plans/`](docs/superpowers/plans/)).
3. **Implementación y tests:** el agente escribe el código y los tests con
   `node:test`, usando recortes del HTML real de INTRALU (con datos
   inventados) como fixtures.
4. **Depuración:** pegarle al agente el log de GitHub Actions o el mensaje
   del bot que falló, y pedirle que encuentre la causa antes de arreglar.

### Prompts principales (resumen)

- *"Quiero un bot de Telegram que entre a alumnos.uni.edu.pe con mi código
  y contraseña, revise mis notas cada 5 minutos y me avise solo cuando
  aparece una nota nueva. Investiga cómo carga las notas el sitio (no hay
  API oficial)."*
- *"Hazlo multiusuario: que otros alumnos se registren desde el bot sin
  mandar su contraseña por chat, y guarda las contraseñas cifradas."*
- *"Agrega /simular: usa las fórmulas reales que muestra INTRALU para cada
  curso y dime con cuánto apruebo con las notas que faltan."*
- *"El bot desactivó a todos los usuarios en 3 minutos diciendo que su
  contraseña estaba mal. Aquí está el log de Actions. Encuentra la causa
  real antes de tocar código."*
- *"Desde hoy INTRALU responde 'Por favor complete el reCAPTCHA' a todos
  los logins. Averigua qué tipo de reCAPTCHA es y cómo pasarlo desde
  GitHub Actions."*
- *"¿Cuántos usuarios aguanta esto de verdad? Mídelo con corridas reales
  de Actions, no lo estimes."*

## Proceso de resolución de problemas

Los problemas más difíciles no fueron de código sino del sitio de
terceros, que cambia sin avisar. Cada uno se diagnosticó con el agente a
partir de logs reales y quedó registrado en el
[`CHANGELOG.md`](CHANGELOG.md):

| Problema observado | Causa encontrada | Solución |
|---|---|---|
| Todos los usuarios desactivados en 3 min (2026-08-17) | INTRALU rechazó todos los logins por un error propio, y el bot lo tomó como contraseña mala | Solo se desactiva tras 3 fallos **y** 48 h sin entrar; si nadie entra en una corrida es un fallo del sitio |
| "Por favor complete el reCAPTCHA" en todos los logins | El login pasó a exigir reCAPTCHA v3 (invisible) | Si el login HTTP es rechazado, se repite con Chrome headless (`playwright-core`) y se copian las cookies |
| Ningún usuario podía entrar con 4 usuarios activos | INTRALU permite 5 logins por IP y luego responde 429 por ~90 s | Logins de a uno, respetar `Retry-After` y reusar la sesión guardada en vez de loguear cada 5 min |
| Avisos con "📘" sin nombre de curso | La columna "Nombre" pasó a venir como "--" | Tomar el nombre del JSON del horario (`nomcur`) con respaldo a la columna y al código |
| "No tienes notas" sin motivo | Sesión vencida redirigía a `/login` y se leía como 0 cursos | Detectar la redirección y lanzar `SesionVencidaError` |
| GitHub responde 401 con un token válido | El pipe de PowerShell agregaba un salto de línea al secreto | Usar `gh secret set --body` (documentado en `.env.example`) |

Lección general: ante un fallo del sitio, **no confiar en el texto del
mensaje** (la universidad lo cambia) sino en señales que no mienten, como
el tiempo transcurrido o si algún usuario logró entrar.

## Documentación

| Documento | Para qué sirve |
|---|---|
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Cómo está armado el sistema, las 6 piezas, por qué cada decisión técnica |
| [`docs/SECURITY.md`](docs/SECURITY.md) | Modelo de amenazas, cifrado, verificación de identidad, riesgos residuales |
| [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) | Cómo desplegar tu propia instancia desde cero (Supabase, GitHub Pages, GitHub Actions) |
| [`docs/GRADING-RULES.md`](docs/GRADING-RULES.md) | Cómo funciona INTRALU por dentro: fórmulas, NSP, notas anuladas, Examen Sustitutorio |
| [`docs/SCALING.md`](docs/SCALING.md) | Cuántos usuarios soporta hoy, dónde está el cuello de botella real, qué haría falta para más |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Cómo correr el proyecto localmente y contribuir cambios |
| [`CHANGELOG.md`](CHANGELOG.md) | Historial de versiones publicadas |

## Stack

- **Scraper** (Node.js, `lib/session.js`): login a INTRALU y extracción de
  notas por evaluación — sin API oficial, es HTML/JSON interno del sitio.
- **Bot de Telegram + Mini Apps** (Deno, [Supabase Edge Functions](https://supabase.com/docs/guides/functions)):
  atiende comandos y los formularios de registro/simulador.
- **Base de datos** ([Supabase Postgres](https://supabase.com/docs/guides/database)):
  credenciales cifradas, notas y fórmulas por usuario.
- **Páginas de las Mini Apps** ([GitHub Pages](https://pages.github.com/),
  carpeta `public/`): Supabase Edge Functions no puede servir HTML en el
  plan gratis, así que los formularios viven acá y le pegan a la API por
  `fetch`.
- **Chequeo periódico** ([GitHub Actions](https://docs.github.com/actions),
  `check-all-users.js`): corre cada 5 minutos (o casi al toque al
  registrarse), revisa a los usuarios activos y notifica — ver
  [`docs/SCALING.md`](docs/SCALING.md) para los límites reales de esto.

Diagrama completo en [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Licencia

[MIT](LICENSE) — usa, copia y modifica libremente, sin garantía.
