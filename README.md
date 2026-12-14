# uni-notas-watcher

> 🇵🇪 Versión en español: [`README.es.md`](README.es.md)

A multi-user Telegram bot that monitors [INTRALU](https://alumnos.uni.edu.pe)
(the student portal of the National University of Engineering, Peru) and
automatically notifies students when a new grade is posted, per assessment
(Quiz 1, Midterm, Final Exam, etc.), not only the final course grade. It
also lists every recorded grade grouped by course (with each course average
already computed) and simulates what score is needed to pass a course
before the remaining grades are released.

**Bot in production:** [@OrceBotV2_bot](https://t.me/OrceBotV2_bot)
(the bot talks to students in Spanish, since it serves a Peruvian university).

> **Final course project.** A tool built with an LLM-based coding agent
> (**Claude Code**) to automate a real daily task: manually checking the
> university portal every time a grade is expected. Topic: *web scraping
> and notifications*.
> Presentation: [`presentation/uni-notas-watcher.pptx`](presentation/uni-notas-watcher.pptx)
> ([PDF](presentation/uni-notas-watcher.pdf)).

## Objective

Before this bot, finding out whether a grade was out meant logging in to
INTRALU, getting through a reCAPTCHA-protected login, opening every course
one by one and computing the average by hand, several times a day during
exam weeks. The goal is to automate all of that: check INTRALU every 5
minutes for every registered student and send a Telegram message only when
something changed.

## Key features

- **New-grade alerts per assessment** (Quiz 1, Midterm, Final Exam...),
  not just the final course grade, marked 🟢/🔴 for pass/fail (≥ 10 out of
  20), `NSP` (did not attend) and `0A` (annulled).
- **Course averages** exactly as INTRALU computes them, no manual math.
- **Grade simulator** (`/simular`): what you need to pass a course, using
  the course's real grading formulas and the grades still missing.
- **Past terms** (`/ciclos`), **PDF certificate downloads** (`/fichas`) and
  **alerts for new announcements** (`/avisos`).
- **Multi-user and secure:** passwords encrypted with AES-256-GCM;
  registration through a Telegram Mini App, so the password is never sent
  as a chat message.
- **Resilient to the website:** invisible reCAPTCHA v3 handled with headless
  Chrome, the 5-logins-per-IP limit respected, session reuse, and alerts
  when INTRALU goes down and comes back.

## Try it in 1 minute (demo mode, no credentials)

The [`sample-data/`](sample-data/) folder contains **made-up** sample data
(fictional courses, instructors and grades) with exactly the same structure
INTRALU returns. Demo mode runs the **same production code** for scraping
(`lib/session.js`), new-grade detection and alert formatting
(`lib/notificaciones.js`) against those files, without touching INTRALU,
Supabase or Telegram.

```bash
# Requirements: Node.js 22 or later
corepack enable          # enables pnpm (ships with Node)
pnpm install             # installs dependencies (see package.json)
pnpm run demo            # simulates two checks and prints the alerts
pnpm test                # 43 unit tests (node:test)
```

What the demo does:

1. **Check 1** with `sample-data/grades-before.json`: sends the snapshot of
   current grades (what a student receives right after registering).
2. **Check 2** with `sample-data/grades-after.json`: compares against the
   previous check and alerts **only what changed** (new grades, an annulled
   grade, updated averages).
3. Writes a report to `demo/output/grades-report.csv`.

Actual output of `pnpm run demo` (the real bot writes to students in
Spanish; the demo prints an English translation of each alert):

![Demo output](docs/img/demo-terminal.png)

Optional: `pnpm run demo -- --telegram` also sends those alerts (in their
original Spanish) to your Telegram if you set `TELEGRAM_TOKEN` and `CHAT_ID` in `.env`
(copy [`.env.example`](.env.example)).

## Full setup and commands

To run the real system (against INTRALU, with Supabase and GitHub Actions)
follow [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md). Summary:

```bash
pnpm install
cp .env.example .env     # fill in your own credentials
pnpm run test-login      # diagnostic login against INTRALU with your account
pnpm run check-all       # full check of every active user
```

| Command | What it does |
|---|---|
| `pnpm run demo` | Offline demo with sample data |
| `pnpm test` | Unit tests |
| `pnpm run test-login` | Tests login and scraping with your account |
| `pnpm run check-all` | Periodic check (GitHub Actions runs it every 5 min) |
| `pnpm run fetch-historial` | Grades from a past term (`/ciclos`) |
| `pnpm run fetch-fichas` | Downloads a certificate as PDF (`/fichas`) |
| `pnpm run check-anuncios` | Checks for new INTRALU announcements |

**Dependencies:** this is a Node.js project, so packages are installed from
[`package.json`](package.json) (exact versions pinned in `pnpm-lock.yaml`).
[`requirements.txt`](requirements.txt) lists the same dependencies plus the
environment requirements (Node 22+, pnpm, Chrome).

## Using the bot (for UNI students)

1. Open [@OrceBotV2_bot](https://t.me/OrceBotV2_bot) in Telegram.
2. Tap `/start` and then the **📝 Registrarme** button: a form opens inside
   Telegram, so you never type your password as a chat message.
3. Right after you register, the bot checks your grades and sends your
   current status. From then on it alerts you every 5 minutes if something
   is new. Use `/notas` to see everything recorded so far, or `/simular`
   to compute what you need to pass a course.

## Bot commands

- `/registrar`: opens the registration form (or `/registrar CODE PASSWORD` as text)
- `/notas`: all your recorded grades grouped by course, with 🟢/🔴 and each course average
- `/ciclos`: grades from a previous term (on demand, one term at a time)
- `/fichas`: lists your INTRALU records and certificates and downloads the one you pick as PDF
- `/avisos`: turns alerts for new INTRALU announcements on or off
- `/simular`: pick a course and simulate your final grade with what is missing
- `/estado`: whether you are active and when you were last checked
- `/baja`: deletes your registration and password
- `/ayuda`: command list

## How the LLM was used during development

The whole project was built by working with **Claude Code** (Anthropic's
coding agent) in the terminal and on GitHub. Every feature followed the
same workflow:

1. **Design:** describe the problem in plain language and ask for a design
   before any code. Designs are kept in
   [`docs/superpowers/specs/`](docs/superpowers/specs/).
2. **Plan:** turn the design into a step-by-step plan
   ([`docs/superpowers/plans/`](docs/superpowers/plans/)).
3. **Implementation and tests:** the agent writes the code and the tests
   with `node:test`, using trimmed copies of real INTRALU HTML (with
   made-up data) as fixtures.
4. **Debugging:** paste the failing GitHub Actions log or bot message into
   the agent and ask it to find the root cause before fixing anything.

### Core prompts (summary)

- *"I want a Telegram bot that logs in to alumnos.uni.edu.pe with my
  student code and password, checks my grades every 5 minutes and alerts
  me only when a new grade appears. Investigate how the site loads grades
  (there is no official API)."*
- *"Make it multi-user: let other students register from the bot without
  sending their password in the chat, and store passwords encrypted."*
- *"Add /simular: use the real formulas INTRALU shows for each course and
  tell me what I need to pass with the grades that are missing."*
- *"The bot deactivated every user within 3 minutes saying their password
  was wrong. Here is the Actions log. Find the real cause before touching
  any code."*
- *"Since today INTRALU answers 'Please complete the reCAPTCHA' to every
  login. Find out which kind of reCAPTCHA it is and how to get past it from
  GitHub Actions."*
- *"How many users can this really handle? Measure it with real Actions
  runs, don't estimate it."*

## Problem-solving process

The hardest problems were not in the code but in the third-party website,
which changes without notice. Each one was diagnosed with the agent from
real logs and is recorded in the [`CHANGELOG.md`](CHANGELOG.md):

| Observed symptom | Root cause | Fix |
|---|---|---|
| Every user deactivated within 3 min (2026-08-17) | INTRALU rejected all logins because of its own bug, and the bot read that as a wrong password | Deactivate only after 3 failures **and** 48 h without a successful login; if nobody can log in during a run, it is the site's fault |
| "Please complete the reCAPTCHA" on every login | Login started requiring an invisible reCAPTCHA v3 | If the HTTP login is rejected, retry with headless Chrome (`playwright-core`) and copy its cookies |
| Nobody could log in with 4 active users | INTRALU allows 5 logins per IP, then answers 429 for ~90 s | One login at a time, honor `Retry-After`, and reuse the saved session instead of logging in every 5 min |
| Alerts showing "📘" with no course name | The "Name" column started coming back as "--" | Read the name from the schedule JSON (`nomcur`), falling back to the column and then the course code |
| "You have no grades" for no reason | An expired session redirected to `/login` and was parsed as 0 courses | Detect the redirect and raise `SesionVencidaError` |
| GitHub returns 401 with a valid token | The PowerShell pipe appended a newline to the secret | Use `gh secret set --body` (documented in `.env.example`) |

General lesson: when the site fails, **don't trust the error message text**
(the university changes it) but signals that can't lie, such as elapsed
time or whether any user managed to log in.

## Documentation

The in-depth docs below are written in Spanish.

| Document | What it covers |
|---|---|
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | How the system is built, its 6 components, and why each technical decision was made |
| [`docs/SECURITY.md`](docs/SECURITY.md) | Threat model, encryption, identity verification, residual risks |
| [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) | How to deploy your own instance from scratch (Supabase, GitHub Pages, GitHub Actions) |
| [`docs/GRADING-RULES.md`](docs/GRADING-RULES.md) | How INTRALU works internally: formulas, NSP, annulled grades, make-up exam |
| [`docs/SCALING.md`](docs/SCALING.md) | How many users it supports today, the real bottleneck, and what more would take |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | How to run the project locally and contribute |
| [`CHANGELOG.md`](CHANGELOG.md) | Release history |

## Stack

- **Scraper** (Node.js, `lib/session.js`): logs in to INTRALU and extracts
  grades per assessment. There is no official API; it uses the site's
  internal HTML/JSON.
- **Telegram bot + Mini Apps** (Deno, [Supabase Edge Functions](https://supabase.com/docs/guides/functions)):
  handles commands and the registration and simulator forms.
- **Database** ([Supabase Postgres](https://supabase.com/docs/guides/database)):
  encrypted credentials, grades and formulas per user.
- **Mini App pages** ([GitHub Pages](https://pages.github.com/), `public/`
  folder): Supabase Edge Functions can't serve HTML on the free plan, so
  the forms live here and call the API with `fetch`.
- **Periodic check** ([GitHub Actions](https://docs.github.com/actions),
  `check-all-users.js`): runs every 5 minutes (or right away when someone
  registers), checks active users and sends alerts. See
  [`docs/SCALING.md`](docs/SCALING.md) for its real limits.

Full diagram in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## License

[MIT](LICENSE): use, copy and modify freely, without warranty.
