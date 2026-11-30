'use strict';
// Typed settings with defaults. Stored as JSON in the `settings` table, edited from the Admin Panel.
const db = require('../db/db');
const config = require('../config');

const DEFAULTS = {
  event: {
    name: 'WANTED LEVEL VI',
    organizer: 'Evolve.AI — New Horizon College of Engineering',
    date: '2026-11-23T14:30:00+05:30',
    venue: 'Indoor Basketball Court',
    startPoint: 'Incubation Center',  // where Project Blackbox starts and where crews return for the results
    currentRound: 'registration', // registration | round1 | round2 | round3 | complete
    contacts: [],                 // [{ name, phone }] shown to crews; set in Admin → Settings
  },
  scoring: {
    r1Weight: 1,
    r2Weight: 1,
    r2Aggregate: 'average', // average | sum  (across judges)
    qualifyCount: 5,
    r1WinPoints: 10, r1DrawPoints: 5, r1LossPoints: 0,
    r2Criteria: [                 // what the AI judge scores in Round 2 (keys are the JSON fields it returns)
      { key: 'looks', label: 'Looks & design', max: 10 },
      { key: 'backstory', label: 'Backstory & origin', max: 10 },
    ],
  },
  round1: {
    slotCount: 4,                 // number of slots; slots 1..N-1 hold `pairsPerSlot` pairs, the last slot takes the rest
    pairsPerSlot: 5,              // pairs per slot (one game card each, so no two pairs in a slot play the same game at once)
    calledSlot: null,             // slot HQ has called up (crews in it get an alert)
    calledAt: null,
    drawnAt: null,
    games: [                      // mode: winloss = win/draw/loss points · count = pointsEach × count (e.g. errors found)
      { name: 'BIT FLIP', description: 'Your crew gets a random number. Convert it to binary and flip the water bottles to match it.', mode: 'winloss', unit: '', pointsEach: 0 },
      { name: 'BINARY PONG', description: 'Your crew gets a random number. Convert it to binary and place the ping pong balls from the box into the 3 cups to match it.', mode: 'winloss', unit: '', pointsEach: 0 },
      { name: 'TECH TWISTERS', description: 'Tech tongue twisters. Say each one right 4 times in a row.', mode: 'winloss', unit: '', pointsEach: 0 },
      { name: 'SCAMSCOPE', description: 'Two websites side by side: one is real, one is fake. Spot which is which and explain why.', mode: 'winloss', unit: '', pointsEach: 0 },
      { name: 'ERROR404', description: 'A short program hiding 4 to 5 errors. Every error you find is worth 5 points.', mode: 'count', unit: 'error found', pointsEach: 5 },
    ],
  },
  round2: {
    theme: 'Street legends of a neon coastal city',
    brief: 'Create an original GTA-style character for the theme. Generate a picture of it with ChatGPT, Gemini or any AI image generator, turn that picture into a 3D model with TRELLIS or one of the other free open-source image-to-3D tools listed, then upload the picture, the 3D model video and a creative backstory and origin. An AI judge scores every crew on looks and backstory.',
    deadline: '',                 // free text shown to crews, e.g. "4:30 PM" (the live timer below is the real clock)
    submissionsOpen: true,        // manual override: false blocks submissions even while the timer runs
    themeRevealed: false,         // the theme is secret until HQ presses "Reveal & start"
    timerMinutes: 60,             // build time started by the reveal (0 = no timer)
    startedAt: null,              // ISO, set by the reveal
    endsAt: null,                 // ISO; uploads close at this time (+60 s grace for uploads already in flight)
    maxFileMB: 25,                // upload cap per file (character image, 3D model video)
    showcaseCount: 5,             // top crews whose work everyone sees once the AI scores are in
    tools: [                      // shown to crews on the Round 2 tab (first = recommended); kind: ai-open | ai-free | tool | share
      { name: 'TRELLIS', url: 'https://huggingface.co/spaces/trellis-community/TRELLIS', kind: 'ai-open', note: 'Upload your character picture, press Generate, then download the 3D model video. Free and open source (MIT).' },
      { name: 'TRELLIS.2', url: 'https://huggingface.co/spaces/microsoft/TRELLIS.2', kind: 'ai-open', note: 'Newer, more detailed TRELLIS from Microsoft. Upload the picture, generate, then download the preview video (or screen-record the 3D view). Open source (MIT).' },
      { name: 'InstantMesh', url: 'https://huggingface.co/spaces/TencentARC/InstantMesh', kind: 'ai-open', note: 'Upload the picture, press Generate: it renders a turntable video of the 3D model you can download. Open source (Apache-2.0).' },
      { name: 'Hunyuan3D-2.1', url: 'https://huggingface.co/spaces/tencent/Hunyuan3D-2.1', kind: 'ai-open', note: 'Very good textures. Shows a rotating 3D model: screen-record it on your phone or laptop for the video. Open weights (Tencent Hunyuan community licence).' },
      { name: 'Stable Fast 3D', url: 'https://huggingface.co/spaces/stabilityai/stable-fast-3d', kind: 'ai-open', note: 'Very fast (seconds). Screen-record the 3D preview while you rotate it. Open weights (Stability AI community licence).' },
    ],
  },
  blackbox: {
    status: 'setup',              // setup | live | paused | ended
    startedAt: null,
    checkMode: 'qr',              // qr = crews scan the QR posted at each place | code = cheat codes in envelopes
    jailbreakEveryCheckpoint: true, // false = clearing a drop immediately reveals the next location
    autoRedAlert: true,           // failsafe: fire the red alert by itself when the AI contacts keep failing
    redAlertAfter: 3,             // …after this many AI replies in a row failed on every configured provider
    redAlert: null,               // {at, reason, by} once fired: every crew gets its whole route (cleared by a round reset)
    verifyReveal: true,           // a second, separate AI call checks the crew really completed the NPC's task before a reveal
    wrongCodeLimit: 3,            // wrong codes in a row before a lockout
    lockoutSeconds: 45,
    chatHistory: 12,              // messages of context sent to the LLM
    chatPerMinute: 12,            // per-team chat rate limit
    maxMessageLength: 1200,           // task answers (stories, verses) need room
  },
  llm: {
    provider: config.LLM_PROVIDER || 'mock', // mock | openai | anthropic | gemini  (the primary slot's API type)
    preset: '',                   // groq | gemini | openrouter | cerebras | ollama | openai | anthropic | custom (UI hint)
    model: config.LLM_MODEL || '',
    baseUrl: config.LLM_BASE_URL || '',
    apiKey: config.LLM_API_KEY || '',
    temperature: 0.8,
    maxTokens: 350,
    timeoutMs: 15000,             // per provider attempt; the next backup is tried after this
    fallbackToMock: true,         // if every provider fails mid-event, keep the game running
    backups: [],                  // [{id, preset, provider, model, baseUrl, apiKey, enabled}] tried in order after the primary
  },
};

function get(section) {
  const stored = db.getSetting(section, {});
  const def = DEFAULTS[section];
  return Array.isArray(def) ? stored : { ...def, ...stored };
}

function update(section, patch) {
  const next = { ...get(section), ...patch };
  db.setSetting(section, next);
  return next;
}

module.exports = { DEFAULTS, get, update };
