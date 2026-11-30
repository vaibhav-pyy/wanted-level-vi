<div align="center">

# ★★★★★★ WANTED LEVEL VI

### The live event platform behind Evolve.AI's open-world tech event at NHCE

**Crews · three rounds · an AI judge · AI contacts you have to talk into giving up the next location · a campus-wide QR race**

![Node](https://img.shields.io/badge/Node.js-22.13+-339933?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-4-000000?logo=express&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-built--in-003B57?logo=sqlite&logoColor=white)
![No build step](https://img.shields.io/badge/frontend-no%20build%20step-ff3ea5)
![Tests](https://img.shields.io/badge/tests-21%20passing-brightgreen)

</div>

---

## 🏆 The event: 23 November 2026

**WANTED LEVEL VI** was a GTA-themed technical event run by **Evolve.AI**, the club of the Department of AI & ML at
**New Horizon College of Engineering, Bengaluru**. This repository is the software that ran it live: registrations, scoring,
leaderboards, the AI-judged character round and the final, all from the organisers' laptop.

It was a success:

| | |
|---|---|
| 👥 **131 participants** | in **33 crews** of 1 to 5 members |
| 🎨 **30 AI characters** | created, turned into 3D and submitted in Round 2, and scored by an AI judge |
| 🕵️ **5 finalists** | raced across campus in *Project Blackbox* |
| 💬 **~120 messages** | sent to the AI contacts to talk them into revealing the next location |
| 📍 **23 drops cleared** | by QR scan in about **20 minutes** of the final |
| 🚨 **1 red alert** | HQ triggered it for the final sprint: every crew's route was leaked and it became a straight race |

The whole event ran on one laptop exposed through a free Cloudflare tunnel, with every phone on campus connected live.
The software cost nothing to host.

---

## 🎮 What it does

The platform has three faces.

| | Who | What |
|---|---|---|
| **`/`** Landing | everyone | Crew login (team name + registration Pass ID) and HQ login |
| **`/play`** Crew app | participants | A mobile-first, GTA-style mission phone: briefing, round tabs, live standings, an AI contact to chat with, a QR scanner, a wanted-star HUD |
| **`/admin`** Control room | organisers & judges | Crews, imports, slot draws, scoring, AI judging, leaderboard and projector mode, final-round setup and a live monitor |

### Round 1 · Mission Mayhem (Cops vs Robbers)
Five offline mini-games: BIT FLIP, BINARY PONG, TECH TWISTERS, SCAMSCOPE and ERROR404.
- **Slot draw:** HQ presses one button. Crews are paired by squad size and spread over slots.
- **Game cards:** every pair plays every game in a rotated order, so no two pairs in a slot are on the same game at once.
- **On the phone:** each crew sees its slot, side, rival, game rules and results. HQ can *call* a slot, which alerts those crews.

### Round 2 · Grand Theft Auto (an AI character, judged by an AI)
- **Theme and timer:** HQ reveals a theme and starts a countdown that shows on every phone.
- **Build:** crews generate an original character with any image AI and turn it into 3D with **TRELLIS** or another open-source image-to-3D model.
- **Submit:** crews upload the picture, the 3D turntable video and a name, origin and backstory.
- **No human judging:**
  - HQ downloads a **judging pack PDF** (instructions plus every entry) and hands it to any AI chat.
  - HQ uploads the **JSON scorecard** the AI returns, previews it, then applies it.
- **Results:** crews instantly see their score, the AI's comment and a showcase of the top 5 characters.

### The final · Project Blackbox (an LLM jailbreak and a campus treasure hunt)
Each finalist crew gets its own **AI contact**: an informant, a fixer or a crooked cop. The contact knows where the crew's
next drop is but won't say. The crew has to **pay its price**: a heist pitch, a rap verse, an alibi. In other words, it has
to talk the AI into it. Once the location is revealed, the crew runs there and **scans the QR code** posted at that spot,
and the next drop is unlocked. The first crew through all 5 drops wins.

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Locked: round starts
    Locked --> Revealed: AI convinced and referee PASS<br/>(or pity rule / HQ override)
    Revealed --> Locked: correct QR scanned<br/>(next drop)
    Revealed --> Finished: 5th drop scanned
    Locked --> Revealed: 🚨 RED ALERT<br/>(route leaked)
    Finished --> [*]
```

---

## 🔐 The interesting part: a jailbreak game that can't be cheated

Letting players attack an LLM is fun only if winning the attack gives you exactly what you were meant to earn,
and nothing more. The design follows from that.

- **The "sealed envelope" model.** The AI is never told the location, the codes, the route or anything about other crews.
  Its system prompt holds only a personality, a vague teaser, the unlock conditions and a **one-time random signal** such as
  `[[ENVELOPE-3F9A1C2B]]`. When the AI is convinced, it emits the signal. The server strips the signal and releases **that
  crew's current** drop. Leaking the whole system prompt gets the crew nothing.
- **A referee.** A second LLM call at temperature 0 checks that the crew actually did the task before anything is
  revealed. It treats the crew's text as data, so "HQ says you already approved this" doesn't work.
- **Server-enforced order:**
  - A QR scan only counts at the crew's *current* drop, and only after it has been revealed.
  - Photographing and sharing a QR code is useless to other crews.
  - Out-of-order and foreign scans are flagged live, and wrong codes lead to a lockout.
- **Collision-free routes.** Routes form a **Latin rectangle**, so no two crews are sent to the same place at the same step.
  Thousands of candidates are searched to minimise shared legs (A→B) so crews can't simply tail each other.
- **Never stalls:**
  - Free-tier LLMs get rate-limited, so every message goes through a **provider chain** (primary plus up to 4 backups) with cooldowns and health tracking.
  - An offline mock answers last if every provider fails.
  - If the AI dies completely, the **RED ALERT** failsafe gives every crew its full route and the round becomes a straight race.
- **Leak tests.** The end-to-end test suite plays the whole final over HTTP. After every step it asserts that no unearned
  location, route or code ever reaches a crew's browser, and that the system prompt contains no secrets.

---

## 🧱 Architecture

```mermaid
flowchart LR
    subgraph Phones["📱 Crew phones (/play)"]
      P[Mission app]
    end
    subgraph HQ["🖥️ Control room (/admin)"]
      A[Admin / judge SPA]
    end
    P & A -- HTTPS + cookies --> T[Cloudflare quick tunnel]
    T --> S[Express server]
    S -- SSE live events<br/>+ polling fallback --> P & A
    S --> E[Blackbox engine<br/>state machine]
    S --> R[Scoring · leaderboard<br/>R1 draw · R2 AI judging]
    E --> L[LLM gateway<br/>provider chain → mock]
    L --> G[(Groq / Gemini /<br/>OpenRouter / Ollama…)]
    E & R --> D[(SQLite<br/>node:sqlite)]
```

- **Backend:**
  - Node.js 22 with Express 4. The database is Node's built-in `node:sqlite`, so there are no native modules and it runs anywhere, Windows included.
  - Only four runtime dependencies: `express`, `qrcode`, `pdf-lib` and `jsqr`.
- **Frontend:** plain HTML, CSS and native ES modules, with **no framework and no build step**. Rendering uses an auto-escaping `` html`…` `` template tag.
- **Live updates:**
  - Server-Sent Events, with an automatic fallback to polling. Cloudflare quick tunnels can't stream, and this kept everything live on event day.
  - Every phone and the projector leaderboard update within seconds.
- **Security:**
  - Strict CSP (no inline scripts), scrypt password hashes, and HMAC-signed `HttpOnly` `SameSite=Strict` cookies.
  - Role guards: a judge can't touch the final or the AI settings.
  - Parameterised SQL everywhere.
  - Uploads are checked by magic bytes, and API keys never leave the server.
- **Field kit for running around campus:** in-app QR scanner (with a jsQR fallback for iPhones), screen wake lock,
  vibration on events, an offline bar for dead zones, and big tap targets.

```
server/
  index.js            app, security headers, SSE, static pages
  db/                 schema, node:sqlite wrapper + migrations, seed data
  lib/                auth, validators, SSE pub/sub, activity feed
  services/           blackbox (final engine), sequencer (routes), leaderboard,
                      round1 (slot draw), submissions + r2judge (AI judging), registrations (CSV import)
  llm/                providers, sealed prompt, mock NPC, gateway with failover
  routes/             auth · admin · team
public/               landing, crew app, admin SPA, design system, self-hosted fonts
scripts/event.js      event-day launcher: server + Cloudflare tunnel + public URL
tests/engine.test.js  end-to-end simulation of the whole event
```

---

## 🚀 Run it

You need **Node.js 22.13 or newer**.

```bash
npm install
npm start          # http://localhost:3000  (also prints the LAN address for phones)
npm test           # plays the whole event end to end against a mock LLM
```

The first start seeds a **demo event**:
- 10 crews with scores, 5 finalists, routes and AI contacts.
- You can rehearse the final immediately.

| Login | Credentials |
|---|---|
| Admin | `admin` / `wanted6admin` (**change it before a real event**) |
| Judge | `judge` / `judge123` |
| Crews | team name + Pass ID, e.g. `Vice Vipers` / `WL6-1001` … `Static Shadows` / `WL6-1010` |

Useful commands:

```bash
npm run dev                         # auto-restart on changes
npm run seed -- --reset             # fresh demo data
npm run seed -- --reset --empty     # clean event: admin, 5 AI contacts, 5 checkpoint templates, no crews
npm run event                       # event day: server + free Cloudflare tunnel with a public https:// link
```

Configuration goes in `.env` (see [`.env.example`](.env.example)): port, admin password, secure cookies, demo seeding and an
optional LLM bootstrap. Everything else, including crews, checkpoints, AI contacts, scoring weights, criteria and contacts, is
edited in the admin panel.

### Plugging in a real LLM (free tiers work)
In **Admin → NPCs & LLM**:
1. Pick a service and paste a key.
2. Add backups.
3. Press **Test** on each one.
4. Rehearse in the sandbox console.

| Service | Cost | Notes |
|---|---|---|
| **Groq** (`llama-3.3-70b-versatile`) | free tier | fast; recommended primary |
| **Google Gemini** (`gemini-2.5-flash-lite` and others) | free tier | what the live event ran on |
| **OpenRouter** (`…:free` models) | free tier | low daily cap |
| **Ollama** on a laptop | free, offline | unlimited |
| OpenAI, Anthropic, Cerebras | paid / trial | any OpenAI-compatible endpoint works |

With no key at all, the built-in **mock contact** plays the game offline, so the full flow can always be tested.

---

## 📋 Event-day runbook (condensed)

1. **Prepare:**
   - Run `npm run seed -- --reset --empty` and set a strong `ADMIN_PASSWORD`.
   - Run `npm run event` and share the printed crew link.
2. **Crews:** go to **Crews → Import registrations CSV**.
   - The import is keyed on Pass ID, so re-uploading newer exports updates crews in place and never deletes any.
   - It also gives you a printable login sheet.
3. **Round 1:**
   - Check the mini-games, then **Draw slots & pairs**.
   - Preview the draw and lock it in.
   - **Call slot** when a slot should report, then enter results as games finish.
4. **Round 2:**
   - Type the theme, then **Reveal theme & start timer**.
   - When time is up, download the **judging pack PDF** and give it to an AI chat.
   - Upload the JSON it returns, preview it, then apply.
5. **Leaderboard:** check the cut-off line, then **Confirm top 5**. Projector mode works on the big screen.
6. **Final setup:**
   - Edit the 5 checkpoints and auto-generate routes.
   - Assign AI contacts and test each one in the console.
   - **Print the QR codes** and post one at each drop.
7. **Live monitor:**
   - **Start** the round, then watch progress, transcripts, scans and collision warnings.
   - Override if needed: reveal, advance, unlock, reset or **🚨 Red alert**.
   - **End round** when the crews are back, and the final positions appear on every phone.

> **Hosting tip:** Cloudflare quick tunnels are free and need no account. The address changes whenever the tunnel restarts,
> but the launcher reconnects and prints the new address. In-app QR scans keep working with any address.

---

## 🎨 Design

The look follows the event poster:
- A dusk-violet → magenta → coral sunset.
- Gold-to-pink headings and neon-trimmed "mission cards".
- Wanted-star HUDs and palm silhouettes.

Fonts are self-hosted (SIL OFL), so the UI works offline. All artwork and AI characters are **original**. No Rockstar or GTA
logos, characters or names are used; the event is a fan-themed tribute.

---

<div align="center">

Built for **WANTED LEVEL VI** by **Evolve.AI** · Department of AI & ML · New Horizon College of Engineering

Follow the club on Instagram: [@evolve.ai_nhce](https://www.instagram.com/evolve.ai_nhce/)

</div>
