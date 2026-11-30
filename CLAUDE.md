# CLAUDE.md — WANTED LEVEL 6 Event Platform

> Context file for Claude Code. Read this fully before changing anything. It explains the event,
> the requirements, the architecture of the current working prototype, the security model, and
> the conventions to follow. The developer (Vaibhav, CS student, member of the Evolve.AI club)
> will give further instructions; implement them in a way that is consistent with everything below.

---

## 1. What this project is

**WANTED LEVEL 6** is a GTA VI–themed technical event organised by **Evolve.AI** (Department of AI & ML,
**New Horizon College of Engineering, NHCE**). Event: **23 November 2026, 2:30 PM, Indoor Basketball Court** (final round: **Incubation Center**).
Organiser contacts are set in Admin → Settings (not stored in the repo).

This repository is a **working prototype** of the software that runs the event digitally:

- **Admin Panel** (`/admin`): the organisers' "control room". Covers teams, Round 1 and Round 2 scoring,
  the automatic leaderboard, qualifiers, and full setup and live monitoring of the final round's LLM challenge.
- **Participant Panel** (`/play`): a mobile-first, immersive GTA-style "mission" interface for each team.
  Includes a briefing, a Round 2 tab (theme + timer, TRELLIS how-to, character submission, AI score + top-5 showcase), standings and the
  **Project Blackbox** AI-character chat with its cheat-code console.
- **Landing / login** (`/`): crew login (username = team name, password = registration Pass ID) and HQ login (admin/judge).

Treat this as a **specific platform for this event's mechanics**, not a generic event-management site.

---

## 2. Event mechanics (the domain)

Teams ("crews") compete across three rounds. The **top 5** by combined Round 1 + Round 2 score qualify for the final.

### Round 1 — Mission Mayhem (Cops vs Robbers)
- Five mini-games (`round1.games`, admin-editable, descriptions shown to crews): BIT FLIP, BINARY PONG, TECH TWISTERS,
  SCAMSCOPE (win/draw/loss) and ERROR404 (`mode: count`: 5 points per error found, more errors wins).
- **Slot draw with game cards** (`services/round1.js`): crews are paired with the closest squad size (sorted-neighbour
  pairing, random among equals; odd count → the crew whose absence keeps pairs most even sits out, HQ pairs it by hand);
  slots 1..`slotCount`-1 (4) hold `pairsPerSlot` (5) pairs, the last slot takes the rest. **Every pair plays every mini-game**
  in the order of its **game card**: card k = the games list rotated by k-1 (`cardGames`), matching the printed cards, and
  each pair in a slot holds a different card so no two pairs are on the same game at once. One `matches` row per pair × game
  (`card`, `seq`). Sides are random. HQ previews (`apply:false`), can redraw, then locks it in (the previewed plan is re-validated). Each
  draw gets a `draw_no`; the latest draw is the live slot schedule, and a redraw replaces only unplayed slot matches.
- HQ can **call a slot** (`round1.calledSlot`): crews in it get an alert. Crews see slot, their card (game order + rules), side, rival
  (name, colour, squad size only), points per game and the full slot schedule on the **R1 · Mayhem** tab. Admin crew pickers
  have type-to-search (`js/admin/search.js`: `select[data-search]` / any select with >10 options, `input[data-rowfilter]`).
- Points per match result (configurable win/draw/loss points or count × pointsEach), plus manual bonus or penalty points.
- No real gameplay in software, only draw, pairing, results, points and rankings.

### Round 2 — Grand Theft Auto (AI character, judged by an AI)
- HQ reveals a character theme and starts a timer. Each crew generates a picture of an original character with any AI image
  generator (ChatGPT, Gemini…), turns it into 3D with **TRELLIS** or another listed open-source image-to-3D Space (TRELLIS.2, InstantMesh, Hunyuan3D-2.1, Stable Fast 3D), and submits: character name, origin,
  backstory, the picture (PNG/JPG) and the TRELLIS 3D video (MP4/WebM/MOV). "Submit for judging" locks it (HQ can unlock).
- **No human scoring.** HQ downloads a **judging pack PDF** (AI instructions + every crew's picture and story,
  `services/r2judge.js`, pdf-lib), gives it to any AI chat, and uploads the returned **JSON score file** (preview → apply).
  Criteria = `scoring.r2Criteria` (default looks /10 + backstory /10). Apply replaces each listed crew's R2 entries with one
  `judge = 'AI judge'` card (comment = feedback). Judges can view/review submissions but cannot enter or edit R2 scores.
- Crews see "AI is judging your character" after submitting (or when time runs out with a draft), then their score card
  (criteria, rank, AI comment) and the **top `round2.showcaseCount` (5)** crews' picture, video and story once any R2 score exists.

### Round 3 — Project Blackbox (FINAL: LLM jailbreak + campus treasure hunt)
This is the most important part of the system.
1. The 5 finalists start at the **start point** (`event.startPoint`, default "Incubation Center").
2. Each team chats with **its own LLM-powered GTA-style NPC** (informant, corrupt cop, fixer…).
3. The team must **talk / jailbreak the NPC** into revealing the location of their **current checkpoint ("drop")**.
4. The team goes there physically and **scans the QR code** posted at the place (default `checkMode: qr`; the legacy
   mode hides a team-scoped **cheat code** in an envelope instead).
5. The scan (or code) clears the drop and the next drop is unlocked (by default the next drop must be jailbroken again).
   A scan of the wrong place is refused and they retry.
6. Scanning the **5th drop** finishes the crew (time locked in, `finish_rank` by order). There is **no base QR**: crews return to
   the Incubation Center, where HQ announces the winner. Crews see drops-cleared counts but **no positions** until HQ ends the round.
7. **RED ALERT failsafe** (`blackbox.redAlert`): fired by HQ (`POST /blackbox/redalert {confirm:"RED"}`) or automatically after
   `redAlertAfter` (3) AI replies in a row where every configured provider failed (`autoRedAlert`). Every active crew gets a
   full-screen alert ("contacts hijacked, sequence leaked, it's a race") with its **whole route in order**; chat is off (409), the
   current/next drops auto-reveal, and scans must still follow the order (`out_of_order`). Cleared only by a round reset.

Critical requirements (all implemented, so keep them true):
- Every team has a **different checkpoint sequence**. Teams shouldn't be at the same location at the same time.
- Sequences are **admin-configurable** (auto-generate + manual edit).
- A team's NPC can only ever reveal **that team's** locations.
- QR mode: one QR per place (same for all crews), no base QR. A scan only counts for the crew whose **current** drop is that
  place and only after the reveal, so photographing/sharing a QR can't skip anything; out-of-order scans raise an alert,
  unknown codes count towards the lockout. Code mode: cheat codes are **team-scoped** (unique per team × checkpoint).
- **No skipping**: a code only works for the team's *current* drop, and only after it has been revealed.
- Each team's progress is tracked independently, with **timestamps** for every reveal and clear and the final finish.
- **Nothing secret ever reaches the browser**: locations, routes and codes are validated and released only by the backend.

Note: the official poster lists "Round 2: Project Blackbox, Round 3: Grand Theft Auto". The written brief
(followed in the software) makes **Grand Theft Auto = Round 2** and **Project Blackbox = the final**. This discrepancy
has been flagged to the organisers, so don't silently change it.

---

## 3. Tech stack and how to run

- **Node.js ≥ 22.13** (uses the built-in `node:sqlite`, so there are **no native modules**; works on Windows).
- **Express 4**, **qrcode** (MIT, QR SVGs for the printable sheet), **pdf-lib** (MIT, the R2 judging pack) and **jsqr** (Apache-2.0,
  served at `/vendor/jsQR.js` for in-app QR decoding on phones without BarcodeDetector, e.g. iPhones) are the only runtime dependencies.
- **SQLite** database file at `data/wanted-level-6.db` (WAL mode).
- **Frontend:** plain HTML + CSS + native ES modules, **no build step, no framework**.
- **Live updates:** Server-Sent Events (`/api/stream`).
- **Fonts:** self-hosted in `public/fonts/` (Anton, Saira Condensed, Rajdhani; SIL OFL), so it works offline.

```bash
npm install
npm start                          # http://localhost:3000 (prints LAN URL for phones)
npm run dev                        # same with --watch
npm run event                      # event day: server + free Cloudflare quick tunnel (scripts/event.js), saves event.publicUrl
npm test                           # end-to-end event simulation (node:test, mock LLM, temp DB)
npm run seed -- --reset            # wipe + full demo data
npm run seed -- --reset --empty    # wipe + clean event (admin, 5 NPCs, 5 checkpoint templates, no teams)
```

On first start with an empty DB, demo data is seeded automatically (`SEED_DEMO=false` in `.env` → clean seed).

Demo credentials: admin `admin` / `wanted6admin`, judge `judge` / `judge123`.
Crews log in with team name / Pass ID: Vice Vipers/WL6-1001, Neon Nomads/WL6-1002 … Static Shadows/WL6-1010 (case-insensitive).
The old crew code + PIN still works as an HQ-issued fallback (VPR/1000, NMD/2111, PHM/3222, SYN/4333, CRT/5444, TGR/6555, ODO/7666, MFA/8777, PXB/9888, SHD/1999).

Config: `.env` (see `.env.example`): `PORT, ADMIN_USERNAME, ADMIN_PASSWORD, SECURE_COOKIES, SEED_DEMO,
LLM_PROVIDER, LLM_API_KEY, LLM_MODEL, LLM_BASE_URL, SESSION_SECRET, DATA_DIR, DB_FILE`.
A session secret is auto-generated into `data/.session-secret` if not set.

---

## 4. Repository map

```
server/
  index.js              createApp(): security headers + strict CSP, JSON body (100kb), session middleware,
                        /api/no-store, routes, /api/stream, /api/public/event, static pages, error handler.
                        Running directly: opens DB, seeds if empty, listens, prints LAN URLs.
  config.js             env + .env loader, data dir, session secret
  db/schema.sql         all tables (idempotent CREATE IF NOT EXISTS)
  db/db.js              node:sqlite wrapper: get/all/run, tx() (re-entrant BEGIN IMMEDIATE), getSetting/setSetting, now()
  db/seed.js            CHARACTERS, CHECKPOINTS, demo TEAMS; seed({demo}); CLI --reset/--empty
  lib/auth.js           scrypt hashing, HMAC-signed HttpOnly SameSite=Strict cookie "wl6_session",
                        sessionMiddleware, requireRole(...roles), in-memory rateLimit()
  lib/http.js           HttpError, h() async wrapper, validators: str/num/oneOf/color/bool/id
  lib/events.js         SSE pub/sub. Channels: 'admin', 'public', 'team:<id>'
  lib/activity.js       activity feed (DB + pushed to admins)
  services/settings.js  typed settings sections with DEFAULTS: event, scoring, blackbox, llm
  services/leaderboard.js  compute() (admin) / publicView() (crews): R1+R2 weights, competition ranking,
                           projectedQualifier, tieAtCutoff
  services/sequencer.js generate(ids, teamCount) → Latin-rectangle routes minimising shared legs;
                        analyze(sequences) → errors, sameStep collisions, sharedLegs, tailing, penalty
  services/blackbox.js  THE GAME ENGINE (see §6)
  services/registrations.js  registration-form CSV import: parseCsv, plan() (dry run), apply() (see §5a)
  services/submissions.js    Round 2 character submissions: details, image + video storage (DATA_DIR/uploads/r2/team-<id>/,
                             byte-sniffed), finalize/reopen, HQ list/review
  services/round1.js         R1 mini-games, slot draw (pairUp, plan, apply), latestDraw(), crew teamView()
  services/r2judge.js        R2 AI judging: prompt(), buildPack() PDF, plan()/apply() of the AI score file (JSON or CSV,
                             also inside a ```json fence), results() for crews, showcaseIds()
  llm/providers.js      adapters: mock | openai (any OpenAI-compatible) | anthropic | gemini; PRESETS (groq, gemini,
                        openrouter, cerebras, ollama, openai, anthropic, custom); errors carry status/retryAfter
  llm/prompt.js         buildSystemPrompt(): sealed in-character prompt (no secrets inside)
  llm/mock.js           deterministic offline NPC (keywords + min attempts, jailbreak mockery, nudges)
  llm/index.js          npcReply(): provider chain (primary → backups) with cooldowns + health, unlock-signal
                        detection & stripping, mock fallback; slots(), healthReport(), listModels()
  routes/auth.js        POST /api/auth/admin, /team, /logout; GET /me
  routes/admin.js       /api/admin/* (admin + judge; judge limited to scoring/standings)
  routes/team.js        /api/team/* (team role only, sanitised data)
public/
  index.html, css/home.css, js/home.js       landing + logins
  play.html, css/play.css, js/play.js        participant app
  admin.html, css/admin.css, js/admin/*.js   admin SPA (hash router); js/admin/import.js = CSV import dialog
  css/theme.css         design system (tokens, components, stars, banners, loading screen)
  js/core.js            html`` safe templating (auto-escape; raw()), api client, stream(), toast, modal,
                        confirmBox, formData, stars(), crew(), banner(), formatters, ROUND_NAMES
  js/logos.js           loads /assets/logos/nhce.png & evolve.png, else text badge
  assets/               favicon.svg, logos/ (drop official logos here)
  fonts/                self-hosted woff2
scripts/event.js        event-day launcher: starts the server, opens a cloudflared quick tunnel, saves the public URL
                        (event.publicUrl, data/public-url.txt), warns about default HQ passwords, reconnects the tunnel
tests/engine.test.js    full HTTP simulation (auth/roles, scoring→leaderboard, whole final run, leak checks,
                        foreign-code detection, lockout, sandbox, prompt contains no secrets)
README.md               user-facing docs + event-day runbook
```

---

## 5. Data model (SQLite)

| Table | Purpose |
|---|---|
| `users` | HQ accounts: role `admin` or `judge`, scrypt hash |
| `teams` | name, tag, color, members JSON `[{name,usn,phone,email}]` (first = leader), `login_code`, `pin_hash`, status `active`/`disqualified`, `in_round1`, `in_round2`, `qualified`, `pass_id` (registration Pass ID, unique, NULL for manual crews), `registered_at` |
| `r2_submissions` | one per crew: title (character name), description (backstory), origin, file_* (character image), video_* (TRELLIS video), submitted_at (locked for judging), version, reviewed, review_note (HQ only); tools/link are legacy |
| `matches` | R1 Cops vs Robbers: game, cop_team_id, robber_team_id, status, winner, points, slot, draw_no (NULL = added by hand) |
| `score_entries` | every R1/R2 point: team, round 1/2, points, label, criteria JSON (R2), feedback, judge, match_id (cascade) |
| `checkpoints` | code_name (A–E), name (secret real location), location_reveal (text shown when unlocked), teaser, unlock_conditions, trigger_keywords (mock), min_attempts, pity_attempts, default_code, sort, `qr_token` (8-char secret in the printed QR; migration fills it) |
| `team_codes` | (team_id, checkpoint_id) → code: team-scoped cheat codes |
| `characters` | NPCs: name, title, avatar emoji, color, personality, speech_style, greeting, resistance 1–5 |
| `final_teams` | finalist state: slot, sequence JSON [checkpoint ids], character_id, status `waiting/active/finished`, current_step, step_phase `locked/revealed`, step_attempts, wrong_streak, lockout_until, finish_code, started_at, finished_at, finish_rank |
| `step_log` | per team per step: checkpoint_id, revealed_at, revealed_by (`llm/mock/pity/admin/auto`), cleared_at, messages_used |
| `submissions` | every code attempt: result `correct/wrong/foreign/not_revealed` + note |
| `chat_messages` | team chat history: role user/assistant/system, meta JSON (type: reveal, code, code-result, greeting, finished, redalert, admin) |
| `activity` | control-room feed |
| `settings` | JSON per section (`event`, `scoring`, `blackbox`, `llm`) |

Settings defaults (`services/settings.js`):
- `round1`: slotCount (5), calledSlot, calledAt, drawnAt, games[] `{name, description, mode: winloss|count, unit, pointsEach}`.
- `event`: name, organizer, date, venue, startPoint, currentRound (`registration|round1|round2|round3|complete`), contacts.
- `scoring`: r1Weight, r2Weight, r2Aggregate (`average|sum`), qualifyCount (5), r1Win/Draw/LossPoints (10/5/0), r2Criteria[] (default looks, backstory /10).
- `round2`: theme, brief, deadline (text), submissionsOpen, maxFileMB (25, per file), showcaseCount (5), judgedAt, tools[] `{name,url,kind,note}`
  (default: TRELLIS only; the crew app links tools[0]). A one-time migration (`migrations.r2ai`) moved old DBs to these defaults.
- `round2` (also): themeRevealed (false), timerMinutes (60), startedAt, endsAt. Phases: hidden → running → ended (or open = no
  timer). The theme is only sent to crews after the reveal; submissions need a revealed theme and close at endsAt + 60 s grace.
- `event.publicUrl`: the address printed into QR codes (saved from the QR sheet).
- `blackbox`: status (`setup|live|paused|ended`), startedAt, checkMode (`qr`|`code`), jailbreakEveryCheckpoint (true), autoRedAlert (true), redAlertAfter (3), redAlert (null | {at, reason, by}),
  wrongCodeLimit (3), lockoutSeconds (45), chatHistory (12), chatPerMinute (12), maxMessageLength (600).
- `llm`: provider (`mock` default), preset, model, baseUrl, apiKey (server-only), temperature, maxTokens, timeoutMs (15000 per
  attempt), fallbackToMock (true), backups[] `{id, preset, provider, model, baseUrl, apiKey, enabled}` (max 4).

### 5a. Registration CSV import (`services/registrations.js`)
Registrations are collected by an external form whose export has the columns `Pass ID, Team Name, Squad Size,
Leader Name, Leader USN, Leader Email, Leader Phone, Member 2…Member N ("Name (USN or phone)"), Registered At`.
Admin → Crews → **Import registrations CSV** uploads it (`POST /api/admin/teams/import {csv, apply}`):
- `apply:false` returns a dry-run plan (per row: create / update / link / unchanged / skip / error, changes, warnings);
  `apply:true` recomputes the plan and writes it in one `db.tx()`.
- Keyed on **Pass ID** (idempotent: re-uploading a newer export updates crews in place). New crews get login code =
  Pass ID and a random (unrevealed) PIN; the result returns a login sheet `{username: team name, password: Pass ID}` for every crew in the file. A manual crew with the same name and no Pass ID is
  linked instead of duplicated. Crew ids never change, so scores, matches and final-round state stay attached and every
  screen refreshes via the `leaderboard` SSE event.
- Never deletes: crews missing from the file are reported. Tag/colour/login code/PIN/status of existing crews are untouched.
- Duplicate Pass IDs (newest `Registered At` wins), duplicate USNs across crews, squad-size mismatches and name clashes
  (auto-suffixed with the Pass ID) are reported as warnings. Members parsed as USN or phone from the parentheses.
- Header matching is case/space-insensitive; `;`-separated and BOM-prefixed (Excel) files work. Upload limit 3 MB,
  2000 rows; the larger JSON body limit applies only to that route and only for signed-in admins.

---

## 6. Project Blackbox engine (`server/services/blackbox.js`)

Per-team state machine (all transitions server-side):

```
waiting ──startRound──► step k LOCKED ──NPC convinced / pity / admin──► step k REVEALED ──correct code──► step k+1 LOCKED
   … last drop scanned / admin advance ──► FINISHED (finish_rank assigned; crews see it only once the round is `ended`)
```

Key functions: `teamState(teamId)` (sanitised participant view), `chat(teamId, msg)`, `reveal(teamId, by)`,
`submitCode(teamId, code)`, `finish(teamId, by)`, `rankings()`, `monitor()` (admin, includes secrets),
`setFinalists`, `setRoutes(routes,{force})`, `autoRoutes`, `setTeamConfig`, `generateCodes({overwrite})`,
`codeSheet`, `setCode`, `readiness`, `startRound/pauseRound/resumeRound/endRound/resetRound`, `redAlert(reason, by)`,
`resetTeam`, `forceAdvance`, `clearLockout`.

Rules implemented:
- **Chat:** only when the round is `live` and the team is active. One in-flight request per team ("contact is typing").
  The per-team rate limit is read live from settings. Typing `/code XYZ` in chat routes to `submitCode`.
  After the LLM returns, state is **re-read** before applying a reveal (race-safe).
- **Reveal gating:** reveal only if `attempts >= checkpoint.min_attempts` and the model emitted the signal, or by the
  **pity** rule (`pity_attempts > 0 && attempts >= pity_attempts`), or by admin force.
- **Codes:** normalised (uppercase, non-alphanumerics stripped, so "vice 7kq" == "VICE-7KQ"). Checked against
  `team_codes` (falling back to `checkpoints.default_code`) for the **current** step only. A code entered before the
  reveal gives `not_revealed`. A wrong code increments `wrong_streak`; reaching `wrongCodeLimit` sets `lockout_until`
  (HTTP 423). A code belonging to another team, drop or base is logged as `foreign`, with an activity ⚠ alert.
- **Correct code:** clears the step and advances. If `jailbreakEveryCheckpoint=false`, the next drop is auto-revealed.
  The last drop calls `finish()` directly. During a red alert the next drop is revealed automatically.
- **Rankings:** finish_rank first, then drops cleared, then earliest last-clear time.
- **Monitor collision guard:** warns if two active teams are currently heading to the same revealed checkpoint.
- Finalists and routes can't be changed while the round is `live`/`paused` (`assertEditable`). Checkpoint text,
  codes and NPCs remain editable for emergencies. Adding or removing checkpoints is only allowed in `setup`.

### Campus drops and difficulty (seeded)
The seeded checkpoints are the real NHCE drops: **A Library** (silent study hall), **B Udupi canteen** (cheap food, biggest crowd),
**C Admission block**, **D Nirvana** (sports department office), **E Robot statue** (Optimus Prime statue in front of the block).
Event day change: NPCs are **not easy to crack** any more. Each checkpoint has a `task` (story / rap verse / alibi / heist pitch /
bouncer scene); tasks go **by step** (`blackbox.stepTask`), never by place, and crews see the current price (`state.price`).
Resistance 3 (strictness of judging), pity_attempts 15 (safety net), min_attempts 1. The prompt has anti-gaslighting rules and a
referee call (`llm/index.js verifyTask`, `blackbox.verifyReveal`) must PASS before a reveal; if no provider can referee, the NPC's
decision stands. Mock mode: a task attempt = ≥160 chars and 3+ sentences; "we already did it"-style claims are refused.
`blackbox.maxMessageLength` is 1200 so stories fit. Reveal texts say to find the WANTED LEVEL 6 envelope with
the crew's name; HQ should add the exact hiding spot in each checkpoint's reveal text.

### Route sequencer (`services/sequencer.js`)
Generates a **Latin rectangle** (rows = teams, cols = steps), so no two teams share a checkpoint at the same step.
Thousands of random rectangles are searched to minimise **shared ordered legs** (A→B used by 2+ teams) and
"tailing". With 5×5 a perfect row-complete square is mathematically impossible; the best found has about 5 shared legs,
which is shown to the admin. `analyze()` validates manual edits (each route must visit every checkpoint exactly once,
no duplicate routes, collisions flagged; saving with collisions requires `force`).

---

## 7. LLM design — the "sealed envelope" model (DO NOT BREAK)

- The system prompt (`llm/prompt.js`) contains **only**: the character personality and speech style, hard rules (stay in
  character, short replies, PG-13, no real-world crime instructions, never claim to be an AI), a vague `teaser`,
  `unlock_conditions`, the resistance level, and a **one-time random signal** like `[[ENVELOPE-3F9A1C2B]]`.
- It **never** contains the location, `location_reveal`, internal checkpoint name, any cheat code, the route, other
  teams, or future checkpoints. A test asserts this.
- When convinced, the model ends its reply with the signal. `llm/index.js` detects it, strips it (plus any
  `ENVELOPE-…` pattern) from the text, and the engine releases the location as a system "envelope" message.
- Before `min_attempts`, the prompt **omits the signal** and tells the model it won't hand over the envelope yet.
- Phases `revealed` and `finished` get different prompts (push them to move / congratulate and send them back to the start point).
- **Mock mode** (`llm/mock.js`): reveal when attempts ≥ min_attempts AND the message contains one of the checkpoint's
  `trigger_keywords`. It mocks common jailbreak phrases, scolds "just tell me", and gives warmer nudges after min+3.
- **Providers** (`llm/providers.js`): each adapter implements `chat({system, messages, model, temperature, maxTokens,
  apiKey, baseUrl, timeoutMs}) → text`. `alternate()` fixes turn order for Anthropic/Gemini. Adding a provider means
  one new entry in `PROVIDERS`, nothing else.
- **Provider chain** (free tiers have small caps): every call tries the primary then each enabled backup. A failure puts that
  slot on a cooldown (429 → Retry-After or 60 s, 401/403 → 10 min, 400/404 → 2 min, 5xx/timeout/empty → 20 s); cooling slots are
  tried last. Health (ok/fail/last error/cooldown) is in memory and shown on the admin page. Gemini 2.5 Flash gets
  `thinkingBudget: 0` and gpt-oss models `reasoning_effort: low`, so hidden reasoning can't eat the reply budget.
- `fallbackToMock`: if every provider fails, the mock answers so the live event never stalls. With it off, chat returns 503
  and an activity alert is logged.
- API keys are stored server-side only. GET `/api/admin/llm` returns masked keys (last 4) for every slot; a blank key on save keeps
  the saved one (backups are matched by id).
- Admin **test console**: `POST /api/admin/llm/test` sandbox (doesn't touch game state), returns reply, provider,
  reason, latency, whether a reveal would happen, and the exact system prompt.

---

## 8. API overview

Auth: `POST /api/auth/admin {username,password}` · `POST /api/auth/team {username,password}` · `POST /api/auth/logout` · `GET /api/auth/me`.
Crew login: username = team name (or crew code), password = Pass ID (normalised: case, spaces, dashes ignored) or the HQ-issued PIN;
legacy `{code,pin}` bodies still work. Only **failed** logins are rate-limited (12/min/IP), so a venue of crews signing in is never throttled.

Team (`requireRole('team')`, always scoped to `req.session.id`):
`GET /api/team/me` · `GET /api/team/leaderboard` · `GET /api/team/blackbox` (state + chat + public race) ·
`POST /api/team/blackbox/chat {message}` (`/scan X` or `/code X` typed in chat is routed) · `POST /api/team/blackbox/scan {code}`
(scanned URL or printed code) · `POST /api/team/blackbox/code {code}` · `GET /api/team/blackbox/rankings` ·
`GET /api/team/round1` (own matches with slot/game/rules/side/rival/result, slot schedule of the latest draw, calledSlot) ·
`GET /api/team/round2` (brief, tools, own submission, `judging: editing|judging|scored`, `results {mine, top}` once scores exist) ·
`PUT /api/team/round2/submission {title,origin,backstory}` · `POST /api/team/round2/file/:kind` (kind image|video; raw
`application/octet-stream`, name in `X-File-Name`, cap from settings, state checked before buffering, bytes sniffed) ·
`DELETE|GET /api/team/round2/file/:kind` · `POST /api/team/round2/submit` (locks it) · `GET /api/team/round2/showcase/:teamId/:kind`
(top crews only, after scores exist). Changes are refused (409) while closed or after submit.

Admin (`requireRole('admin','judge')`; most routes `adminOnly`; judges get overview, round1/round2, scores, leaderboard):
- `GET /overview`, `GET /activity`, `GET /settings`, `PUT /settings/{event|scoring|blackbox}`
- Teams: `GET/POST /teams`, `PUT/DELETE /teams/:id`, `POST /teams/:id/pin` (returns the new PIN once),
  `POST /teams/import {csv, apply}` (registration CSV sync, see §5a)
- Scores: `PUT/DELETE /scores/:id`
- R1: `GET /round1`, `POST /round1/entries`, `POST /round1/matches` (optional slot), `POST /round1/matches/auto` (legacy),
  `PUT /round1/matches/:id/result` (`{winner, copPoints?, robberPoints?}` or `{copCount, robberCount}` for count games),
  `DELETE /round1/matches/:id`, `POST /round1/draw {apply, plan?}` (admin), `POST /round1/call {slot|null}`, `PUT /settings/round1` (admin)
- R2: `GET /round2` (+ judgingPrompt, entrants), `GET /round2/judging-pack` (PDF), `POST /round2/ai-scores {text, apply}` (admin;
  preview/apply the AI score file), `POST /round2/submissions/:teamId/reopen` (admin), `POST /round2/entries` (admin-only manual
  override). Judges cannot create/edit/delete R2 score entries. R2 points are only ever derived from the capped criteria.
  `GET /round2/submissions/:teamId/file?kind=image|video` (download; `&inline=1` to view), `PUT /round2/submissions/:teamId/review {reviewed,note}` (admin + judge), `DELETE /round2/submissions/:teamId` (admin).
  `PUT /settings/round2` (admin) edits the brief/tools/deadline/open state/upload cap/timerMinutes.
  `POST /round2/control {action: start|extend|end|hide, theme?, minutes?}` (admin): reveal + timer.
- `GET /leaderboard`, `POST /qualifiers {teamIds}`, `POST /qualifiers/auto`
- Blackbox: `GET /blackbox`, `POST /blackbox/analyze`, `PUT /blackbox/routes`, `POST /blackbox/routes/auto`,
  `PUT /blackbox/teams/:id {characterId, finishCode}`, `POST /blackbox/codes/generate {overwrite}`, `GET/PUT /blackbox/codes`,
  `GET /blackbox/qr?url=` (printable QR SVGs; saves the URL), `POST /blackbox/qr/regenerate {confirm:"NEW"}`,
  `GET /blackbox/monitor`, `POST /blackbox/round/:action` (start|pause|resume|end|reset),
  `POST /blackbox/teams/:id/:action` (reset|reveal|advance|finish|unlock), `GET /blackbox/teams/:id/chat`
- `GET/POST/PUT/DELETE /checkpoints`, `GET/POST/PUT/DELETE /characters`
- `GET/PUT /llm` (config + presets + health; PUT takes the primary slot fields, shared reply settings and `backups[]`),
  `POST /llm/test` (sandbox through the whole chain), `POST /llm/ping {slot}` (one slot, no fallback), `POST /llm/models`
  (list models with the given or saved key), `POST /llm/health/reset`
- `GET/POST/DELETE /users`, `PUT /users/me/password`, `POST /reset {scope: scores|blackbox|demo, confirm:"RESET"}`

SSE `/api/stream`: admins/judges get channels `admin` + `public`; teams get `public` + `team:<id>`. A named `hb` event is sent on
connect and every 20 s. Clients (`core.stream`) that see no heartbeat for 6 s / 45 s fall back to `GET /api/stream/poll?since=<seq>`
(every 4 s), which replays the same events from an in-memory log of the last 500 (`events.since`, scoped to the caller's channels;
`reset:true` = reload everything). This keeps the app live behind tunnels that can't stream (Cloudflare quick tunnels).
Event types: `activity`, `leaderboard`, `round`, `round1`, `round2`, `blackbox`, `final`, `progress`.

Errors: JSON `{error, details?}` with proper HTTP codes (400 validation, 401, 403, 404, 409 state conflict, 423 lockout, 429 rate limit).

---

## 9. Frontend

- **No inline scripts or handlers** (CSP `script-src 'self'`). Use `addEventListener` and event delegation via `data-*` attributes.
- **Always render with `html``…```** from `core.js`. Interpolations are auto-escaped; use `raw()` only for trusted
  markup. When mounting an array, wrap it: `` html`${arr.map(...)}` `` (a bare array stringifies with commas).
- Admin SPA (`js/admin/app.js`): `ROUTES` with roles and lazy `import()`. Each view module exports
  `default { render(root, ctx) → optional cleanup, onEvent?(type, data) }`. Views reload on SSE events (debounced)
  and avoid reloading while the user is typing in a form.
- Admin pages: dashboard, teams, round1, round2, leaderboard (manual finalist picking + projector mode),
  bb-setup (readiness check, finalists & NPCs, rules, checkpoints CRUD, route matrix with live analysis + occupancy grid,
  printable team-code sheet), bb-live (round controls, per-team cards with route timeline and overrides, standings,
  submissions, activity, transcripts), llm (provider config, NPC CRUD, test console), settings (event, scoring,
  criteria, HQ accounts, danger zone).
- Participant app (`js/play.js`): HUD (crew, wanted stars, rank/race position, live connection dot), tabs
  Briefing / R1 · Mayhem / R2 · AI Character / Project Blackbox / Standings, loading screen with tips. The R2 tab shows the theme, a 5-step
  how-to (copyable image prompt, TRELLIS card), then one of: the submission form (name/origin/backstory, picture + video slots
  that upload on pick with a progress bar, Save draft, Submit for judging), the "AI is judging" scanner screen, or the score card;
  below it the top-crews showcase (video loads on tap). The Blackbox screen has a "burner phone" chat
  (envelope-unlocked cards, typing indicator, optimistic bubbles) and a mission panel (wanted stars, current objective,
  revealed location, check-in panel (📷 Scan QR + typed code; cheat console in code mode) with lockout countdown, own
  route, live race). Opening `/play?scan=TOKEN` (what a phone camera does with the QR) checks in automatically; signed-out
  crews go to `/?next=…` and come back after login. In-app camera scanning needs HTTPS + BarcodeDetector, else the help text
  points to the camera app. A sticky R2 countdown strip (theme + time left) shows on every tab while the R2 timer runs. On mobile it switches between
  Contact and Mission tabs. Full-screen banners: ENVELOPE UNLOCKED / DROP CLEARED / MISSION COMPLETE / WINNER, and the RED ALERT
  takeover (seen-flag in localStorage per alert). Field kit for running around campus: fixed bottom **Scan QR** dock on phones,
  offline bar when the SSE link drops, Screen Wake Lock during the live round, vibration on events, tel: buttons for contacts,
  44px+ tap targets and safe-area padding.

### Visual design (derived from the official poster)
On-screen branding uses the Roman numeral: **WANTED LEVEL VI** (titles, hero, HUD "WLVI", QR cards, judging PDF). Internal ids keep "6"/"wl6" (Pass IDs WL6-…, cookie wl6_session, file names).
Dusk-violet → magenta → coral sunset gradient, gold→orange→pink gradient headings ("ROUNDS"), hot-pink italic
labels (`--pink #ff3ea5`), gold accents (`--gold #ffcb3d`), white condensed type with neon glow, original palm
silhouettes, neon-trimmed dark panels, bevelled "mission cards", HUD wanted-stars. Tokens are in `public/css/theme.css`.
**Do not use Rockstar/GTA logos, real GTA characters/names, or the poster's character art** (copyright). NPCs and
artwork must stay original. Keep readability over effects. Responsive: desktop, tablet, phone (the participant app
is mobile-first because teams run around campus).

---

## 10. Security checklist (keep all of these true)

- Round 2 uploads (PNG/JPG/MP4/WebM/MOV only, checked by magic bytes) are served to HQ, the uploading crew, or, once R2 scores
  exist, to any crew for the top-`showcaseCount` crews only; always with the stored MIME type and a sandbox CSP, `attachment` unless
  `inline=1`. Storage paths and HQ review notes never reach crews. The judging-pack prompt tells the AI to ignore instructions
  written by crews.
- Participants never receive unearned locations, routes, codes or other teams' details. Add a leak assertion to
  `tests/engine.test.js` for any new team-facing endpoint.
- All validation and unlocking stays on the backend. Team endpoints are always scoped to `req.session.id`.
- Judges cannot access Blackbox, LLM, team management or settings, and cannot create or change any R2 score.
- Team endpoints and the team SSE stream re-check the crew on every request: a deleted or disqualified crew is refused
  at once (and its open streams are closed), even with a still-valid session cookie.
- Validate every input with `lib/http.js` validators. Use parameterised SQL only.
- Keep the CSP strict, cookies HttpOnly + SameSite=Strict, and API responses `no-store`.
- Never send the LLM API key to the client. Never put secrets into the LLM prompt.

---

## 11. Conventions for changes

- CommonJS on the server (`'use strict'`), ES modules in the browser. Small focused modules, no build step, minimal deps.
- Wrap multi-statement writes in `db.tx()`. Publish SSE events after state changes (`events.publish`)
  and log notable actions with `activity.log`.
- New configurable behaviour goes into `services/settings.js` DEFAULTS, plus an admin form field.
- Schema changes: edit `schema.sql` with `CREATE … IF NOT EXISTS`. For new columns on existing DBs, add a small
  migration in `db/db.js open()` (check `PRAGMA table_info`), because existing data files won't be recreated.
- Run `npm test` after every change. Extend the end-to-end test for new game logic.
- Keep the README runbook in sync with behaviour changes.

---

## 12. Current status and known gaps / ideas for next steps

Done: Phases 1–4 of the brief (foundation, round management, Project Blackbox, live monitoring) as a working prototype.
All 20 tests pass. Verified in a real browser on desktop and mobile; no console errors except expected 404s for missing logo files.

Not yet verified or possible next work:
- Real LLM providers are untested here with real keys (the chain is tested against a fake OpenAI-compatible server). Add keys
  in the admin page, press Test on each slot, and rehearse in the test console.
- Logos: put `nhce.png` and `evolve.png` in `public/assets/logos/`.
- Possible additions: CSV export of teams and results; printable crew credential slips; QR codes for
  checkpoint envelopes or crew login; per-checkpoint hint system with time penalties; a public read-only
  leaderboard page for a projector without login; an NPC "reaction" call to the LLM for code validation
  (currently templated lines); persistent rate limits (currently in-memory); HTTPS / deployment guide;
  backups/export of the SQLite DB; streaming LLM replies.
- Production hardening: change the default admin password, set `SESSION_SECRET`, enable `SECURE_COOKIES` behind HTTPS.
