import * as Tone from "tone";

// ─── DOM ─────────────────────────────────────────────────────────────────────

const root = document.getElementById("app");
const canvas = document.createElement("canvas");
canvas.id = "canvas";
root.appendChild(canvas);

const introLineImage = new Image();
introLineImage.src = new URL("./assets/Line.svg", import.meta.url).href;

const toolbar = document.createElement("div");
toolbar.className = "toolbar";
root.appendChild(toolbar);

const clockControl = document.createElement("label");
clockControl.className = "time-control";
const clockLabel = document.createElement("span");
clockLabel.textContent = "Heure";
const clockSlider = document.createElement("input");
clockSlider.type = "range";
clockSlider.min = "0";
clockSlider.max = "23";
clockSlider.step = "1";
clockSlider.value = String(new Date().getHours());
const clockValue = document.createElement("span");
clockValue.className = "time-control__value";
clockControl.appendChild(clockLabel);
clockControl.appendChild(clockSlider);
clockControl.appendChild(clockValue);
toolbar.appendChild(clockControl);

const ctx = canvas.getContext("2d");
let dpr = Math.max(1, window.devicePixelRatio || 1);
let simulatedHour = Number(clockSlider.value);

function updateClockLabel() {
  clockValue.textContent = `${String(simulatedHour).padStart(2, "0")}h`;
}

clockSlider.addEventListener("input", () => {
  simulatedHour = Number(clockSlider.value);
  updateClockLabel();
  updateActiveSynthGroup();
});

updateClockLabel();

// ─── INTRO LINE ───────────────────────────────────────────────────────────────

let introLineHidden = false;
let introLineFadeStartedAt = null;
const INTRO_LINE_BASE_ALPHA = 0.28;
const INTRO_LINE_FADE_DURATION = 1400;

function getIntroLineAlpha(now = performance.now()) {
  if (introLineHidden) {
    if (introLineFadeStartedAt == null) return 0;
    const t = Math.min(
      1,
      Math.max(0, (now - introLineFadeStartedAt) / INTRO_LINE_FADE_DURATION),
    );
    return INTRO_LINE_BASE_ALPHA * (1 - t * t * (3 - 2 * t));
  }
  return INTRO_LINE_BASE_ALPHA * (0.96 + 0.04 * Math.sin(now * 0.0025));
}

function drawIntroLine() {
  if (!introLineImage.complete || !introLineImage.naturalWidth) return;
  const alpha = getIntroLineAlpha();
  if (alpha <= 0.001) return;
  const maxWidth = Math.min(window.innerWidth * 0.58, 960);
  const scale = maxWidth / introLineImage.naturalWidth;
  const width = introLineImage.naturalWidth * scale;
  const height = introLineImage.naturalHeight * scale;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.drawImage(
    introLineImage,
    (window.innerWidth - width) / 2,
    (window.innerHeight - height) / 2,
    width,
    height,
  );
  ctx.restore();
}

function hideIntroLine() {
  if (introLineHidden) return;
  introLineHidden = true;
  introLineFadeStartedAt = performance.now();
}

// ─── SOUND: TIME PERIODS ─────────────────────────────────────────────────────
// Morning   5h–10h  · Afternoon 10h–17h  · Evening 17h–5h

function getTimePeriod(hour = simulatedHour) {
  if (hour >= 5 && hour < 10) return "morning";
  if (hour >= 10 && hour < 17) return "afternoon";
  return "evening";
}

// Pentatonic notes [zone0_top … zone4_bottom], one array per layer (back→front)
const PENTATONIC_MORNING = [
  ["D4", "A3", "G3", "E3", "C3"], // back
  ["D3", "A2", "G2", "E2", "C2"], // middle
  ["D5", "A4", "G4", "E4", "C4"], // front
];
const PENTATONIC_AFTERNOON = [
  ["A2", "F#2", "E2", "D2", "B1"],
  ["A3", "F#3", "E3", "D3", "B2"],
  ["A4", "F#4", "E4", "D4", "B3"],
];
const PENTATONIC_EVENING = [
  ["Eb3", "Bb2", "Ab2", "F2", "C2"],
  ["Eb4", "Bb3", "Ab3", "F3", "C3"],
  ["Eb5", "Bb4", "Ab4", "F4", "C4"],
];

const PENTATONIC_NOTES_BY_PERIOD = {
  morning: PENTATONIC_MORNING,
  afternoon: PENTATONIC_AFTERNOON,
  evening: PENTATONIC_EVENING,
};

let PENTATONIC_NOTES_BY_LAYER = PENTATONIC_NOTES_BY_PERIOD[getTimePeriod()];

// ─── AUDIO CHAINS ─────────────────────────────────────────────────────────────
// Each period has its own effect chain: filter → chorus → delay → reverb → limiter

const masterVol = new Tone.Volume(-10).toDestination();

function makeChain(
  filterHz,
  chorusRate,
  chorusDelay,
  chorusDepth,
  delayTime,
  delayFeedback,
  reverbDecay,
  reverbWet,
) {
  const filter = new Tone.Filter(filterHz, "lowpass");
  const chorus = new Tone.Chorus(chorusRate, chorusDelay, chorusDepth);
  const delay = new Tone.FeedbackDelay(delayTime, delayFeedback);
  const reverb = new Tone.Reverb({ decay: reverbDecay, wet: reverbWet });
  // Soft compressor instead of hard limiter: smooths peaks without clipping
  const compressor = new Tone.Compressor({
    threshold: -18,
    ratio: 8,
    attack: 0.008,
    release: 0.18,
    knee: 6,
  });
  filter.connect(chorus);
  chorus.connect(delay);
  delay.connect(reverb);
  reverb.connect(compressor);
  compressor.connect(masterVol);
  return { filter, chorus, delay, reverb, compressor };
}

const chainMor = makeChain(1400, 0.6, 2.2, 0.07, "8n", 0.05, 4.5, 0.22); // warm dawn
const chainAft = makeChain(1200, 0.55, 1.8, 0.08, "8n", 0.06, 6, 0.18); // original
const chainEve = makeChain(600, 0.3, 3.5, 0.06, "4n", 0.12, 12, 0.35); // deep night

// ─── SYNTHS ───────────────────────────────────────────────────────────────────
// 3 layers × 5 zones per period. Layer timbres vary slightly to give depth.

function makeSynths(notes, osc, filterQ, fEnv, env, portamento, chain) {
  return notes.map(() =>
    new Tone.PolySynth(Tone.MonoSynth, {
      oscillator: osc,
      filter: { type: "lowpass", Q: filterQ, rolloff: -24 },
      filterEnvelope: fEnv,
      envelope: env,
      portamento,
      volume: -8, // reduce gain at source to prevent chain overload
    }).connect(chain.filter),
  );
}

// Morning – soft triangles, slow attack, warm dawn pad
const synthsMor = [
  makeSynths(
    PENTATONIC_MORNING[0],
    { type: "triangle" },
    0.9,
    {
      attack: 0.7,
      decay: 0.4,
      sustain: 0.25,
      release: 2.4,
      baseFrequency: 180,
      octaves: 2.0,
    },
    { attack: 0.55, decay: 0.45, sustain: 0.65, release: 2.8 },
    0.07,
    chainMor,
  ),
  makeSynths(
    PENTATONIC_MORNING[1],
    { type: "sine" },
    0.8,
    {
      attack: 0.8,
      decay: 0.45,
      sustain: 0.3,
      release: 2.6,
      baseFrequency: 140,
      octaves: 1.8,
    },
    { attack: 0.65, decay: 0.45, sustain: 0.68, release: 3.0 },
    0.08,
    chainMor,
  ),
  makeSynths(
    PENTATONIC_MORNING[2],
    { type: "triangle" },
    1.0,
    {
      attack: 0.6,
      decay: 0.4,
      sustain: 0.28,
      release: 2.2,
      baseFrequency: 220,
      octaves: 2.2,
    },
    { attack: 0.45, decay: 0.4, sustain: 0.65, release: 2.5 },
    0.06,
    chainMor,
  ),
];

// Afternoon – original group (sine/triangle/square)
const synthsAft = [
  makeSynths(
    PENTATONIC_AFTERNOON[0],
    { type: "sine" },
    1.1,
    {
      attack: 0.8,
      decay: 0.35,
      sustain: 0.2,
      release: 2.2,
      baseFrequency: 220,
      octaves: 2.2,
    },
    { attack: 0.45, decay: 0.45, sustain: 0.65, release: 2.8 },
    0.06,
    chainAft,
  ),
  makeSynths(
    PENTATONIC_AFTERNOON[1],
    { type: "triangle" },
    0.95,
    {
      attack: 0.75,
      decay: 0.4,
      sustain: 0.25,
      release: 2.1,
      baseFrequency: 250,
      octaves: 2.0,
    },
    { attack: 0.5, decay: 0.45, sustain: 0.65, release: 2.6 },
    0.08,
    chainAft,
  ),
  makeSynths(
    PENTATONIC_AFTERNOON[2],
    { type: "square" },
    0.85,
    {
      attack: 0.7,
      decay: 0.45,
      sustain: 0.3,
      release: 2.0,
      baseFrequency: 280,
      octaves: 1.8,
    },
    { attack: 0.55, decay: 0.4, sustain: 0.7, release: 2.4 },
    0.1,
    chainAft,
  ),
];

// Evening – fatsine pads, slow attack, deep organ-like texture
const synthsEve = [
  makeSynths(
    PENTATONIC_EVENING[0],
    { type: "fatsine", count: 3, spread: 12 },
    0.7,
    {
      attack: 1.8,
      decay: 0.6,
      sustain: 0.35,
      release: 4.0,
      baseFrequency: 80,
      octaves: 1.8,
    },
    { attack: 1.2, decay: 0.6, sustain: 0.7, release: 4.5 },
    0.12,
    chainEve,
  ),
  makeSynths(
    PENTATONIC_EVENING[1],
    { type: "fatsine", count: 2, spread: 8 },
    0.8,
    {
      attack: 1.5,
      decay: 0.5,
      sustain: 0.3,
      release: 3.8,
      baseFrequency: 110,
      octaves: 1.6,
    },
    { attack: 1.0, decay: 0.55, sustain: 0.7, release: 4.2 },
    0.1,
    chainEve,
  ),
  makeSynths(
    PENTATONIC_EVENING[2],
    { type: "triangle" },
    0.9,
    {
      attack: 1.2,
      decay: 0.5,
      sustain: 0.35,
      release: 3.5,
      baseFrequency: 160,
      octaves: 2.0,
    },
    { attack: 0.85, decay: 0.5, sustain: 0.72, release: 3.8 },
    0.09,
    chainEve,
  ),
];

const synthsByPeriod = {
  morning: synthsMor,
  afternoon: synthsAft,
  evening: synthsEve,
};
let activeSynths = synthsByPeriod[getTimePeriod()];

function updateActiveSynthGroup() {
  const period = getTimePeriod(simulatedHour);
  PENTATONIC_NOTES_BY_LAYER = PENTATONIC_NOTES_BY_PERIOD[period];
  activeSynths = synthsByPeriod[period];
}

function getSynth(layerIndex, zoneIndex) {
  return activeSynths[Math.max(0, Math.min(2, layerIndex))][zoneIndex];
}

// ─── AMBIENT BEDS ─────────────────────────────────────────────────────────────

const desertPlayer = new Tone.Player({
  url: new URL("./assets/desert-sand-dunes.mp3", import.meta.url).href,
  loop: true,
  fadeIn: 2.2,
  fadeOut: 2.2,
  volume: -10,
  playbackRate: 0.9,
}).connect(masterVol);

const mountainPlayer = new Tone.Player({
  url: new URL("./assets/GB3AD1300107.mp3", import.meta.url).href,
  loop: true,
  fadeIn: 1.4,
  fadeOut: 1.4,
  volume: -20,
  playbackRate: 0.72,
}).connect(masterVol);

let desertStarted = false;
let mountainStarted = false;

function startDesertBed() {
  if (!desertStarted) {
    desertPlayer.start();
    desertStarted = true;
  }
}
function startMountainBed() {
  if (!mountainStarted) {
    mountainPlayer.start();
    mountainStarted = true;
  }
}

Tone.loaded().then(() => startDesertBed());

// ─── SOUND STATE ──────────────────────────────────────────────────────────────

const trailNoteState = new Map(); // trail.id → { zoneIndex, layerIndex, note, period }
const drawNoteState = {
  active: false,
  zoneIndex: null,
  layerIndex: null,
  note: null,
  period: null,
};

// ─── SPEED → SOUND MODULATION ─────────────────────────────────────────────────
// Ball speed drives the filter cutoff: fast = bright/open, slow = dark/muffled.
// Velocity also scales with speed when a new note is triggered.

// Filter cutoff range per period [Hz]: [slowest, fastest]
// Kept narrow so slow balls are never muffled into inaudibility — effect is coloration, not gating
const SPEED_FILTER_RANGE = {
  morning: [1100, 2400],
  afternoon: [1000, 2200],
  evening: [700, 1400],
};
// Velocity range: stays in the upper half so all balls are clearly audible at any speed
const SPEED_VELOCITY_MIN = 0.78;
const SPEED_VELOCITY_MAX = 0.98;
const FILTER_SMOOTH = 0.04; // exponential smoothing (lower = slower, silkier transitions)

// Initial values match the mid-point of each range to avoid a cold-start filter dip
const smoothedFilterFreq = { morning: 1700, afternoon: 1600, evening: 1050 };
const periodFilters = {
  morning: chainMor.filter,
  afternoon: chainAft.filter,
  evening: chainEve.filter,
};

function updateSpeedModulation() {
  const period = getTimePeriod(simulatedHour);
  const now = performance.now();
  const speeds = getAllVisibleTrails()
    .filter(
      (t) =>
        !(t.ballHiddenUntil && now < t.ballHiddenUntil) && t.ballSpeed != null,
    )
    .map((t) => t.ballSpeed);
  if (!speeds.length) return;

  const avg = speeds.reduce((a, b) => a + b, 0) / speeds.length;
  const t = Math.max(
    0,
    Math.min(1, (avg - SPEED_MIN) / (SPEED_MAX - SPEED_MIN)),
  );
  const [lo, hi] = SPEED_FILTER_RANGE[period];
  smoothedFilterFreq[period] +=
    (lo + t * (hi - lo) - smoothedFilterFreq[period]) * FILTER_SMOOTH;
  periodFilters[period].frequency.value = smoothedFilterFreq[period];
}

function speedToVelocity(speed) {
  const t = Math.max(
    0,
    Math.min(1, (speed - SPEED_MIN) / (SPEED_MAX - SPEED_MIN)),
  );
  return SPEED_VELOCITY_MIN + t * (SPEED_VELOCITY_MAX - SPEED_VELOCITY_MIN);
}

// ─── BALL SOUND MANAGEMENT ────────────────────────────────────────────────────

const SOUND_ZONES_COUNT = 5;
const ZONE_LINE_OPACITY = 0.15;

function getZoneIndex(y) {
  return Math.floor(
    Math.min(
      SOUND_ZONES_COUNT - 1,
      Math.max(0, y / (window.innerHeight / SOUND_ZONES_COUNT)),
    ),
  );
}

function getTrailLayerIndex(trail) {
  return Math.max(0, getAllVisibleTrails().indexOf(trail));
}

function getLayerNotes(layerIndex) {
  return PENTATONIC_NOTES_BY_LAYER[
    Math.max(0, Math.min(PENTATONIC_NOTES_BY_LAYER.length - 1, layerIndex))
  ];
}

function releaseSynthNote(synthGroup, state) {
  const layer = Math.max(0, Math.min(2, state.layerIndex));
  synthGroup[layer][state.zoneIndex].triggerRelease(state.note, Tone.now());
}

function updateBallSound(trail) {
  if (!trail?.points || trail.points.length < 4) return;

  const now = performance.now();
  const period = getTimePeriod(simulatedHour);
  const prev = trailNoteState.get(trail.id);

  if (trail.ballHiddenUntil && now < trail.ballHiddenUntil) {
    if (prev) {
      releaseSynthNote(synthsByPeriod[prev.period] ?? activeSynths, prev);
      trailNoteState.delete(trail.id);
    }
    return;
  }

  const segCount = getSegCount(trail.points);
  const maxT = Math.max(0.001, segCount - 1e-4);
  const effectiveT = trail.isRightToLeft ? maxT - trail.ballT : trail.ballT;
  const { point: ballPos } = offsetPointOnPathStable(
    trail.points,
    effectiveT,
    OFFSET_DISTANCE,
    trail.prevBallNormal,
  );

  const onScreen =
    ballPos.x >= 0 &&
    ballPos.x <= window.innerWidth &&
    ballPos.y >= 0 &&
    ballPos.y <= window.innerHeight;
  if (!onScreen) {
    if (prev) {
      releaseSynthNote(synthsByPeriod[prev.period] ?? activeSynths, prev);
      trailNoteState.delete(trail.id);
    }
    return;
  }

  const layerIndex = getTrailLayerIndex(trail);
  const currentZone = getZoneIndex(ballPos.y);

  if (
    !prev ||
    prev.zoneIndex !== currentZone ||
    prev.layerIndex !== layerIndex ||
    prev.period !== period
  ) {
    if (prev)
      releaseSynthNote(synthsByPeriod[prev.period] ?? activeSynths, prev);
    const note = getLayerNotes(layerIndex)[currentZone];
    const velocity = speedToVelocity(trail.ballSpeed ?? BASE_SPEED);
    getSynth(layerIndex, currentZone).triggerAttack(note, Tone.now(), velocity);
    trailNoteState.set(trail.id, {
      zoneIndex: currentZone,
      layerIndex,
      note,
      period,
    });
  }
}

function stopBallSound(trailId) {
  const s = trailNoteState.get(trailId);
  if (s) {
    releaseSynthNote(synthsByPeriod[s.period] ?? activeSynths, s);
    trailNoteState.delete(trailId);
  }
}

function updateDrawSound(pos) {
  const period = getTimePeriod(simulatedHour);
  const onScreen =
    pos?.x >= 0 &&
    pos?.x <= window.innerWidth &&
    pos?.y >= 0 &&
    pos?.y <= window.innerHeight;

  if (!onScreen) {
    if (drawNoteState.active) {
      releaseSynthNote(
        synthsByPeriod[drawNoteState.period] ?? activeSynths,
        drawNoteState,
      );
      Object.assign(drawNoteState, {
        active: false,
        zoneIndex: null,
        layerIndex: null,
        note: null,
        period: null,
      });
    }
    return;
  }

  const currentZone = getZoneIndex(pos.y);
  const currentLayer = PENTATONIC_NOTES_BY_LAYER.length - 1;

  if (!drawNoteState.active) {
    const note = getLayerNotes(currentLayer)[currentZone];
    getSynth(currentLayer, currentZone).triggerAttack(note, Tone.now());
    Object.assign(drawNoteState, {
      active: true,
      zoneIndex: currentZone,
      layerIndex: currentLayer,
      note,
      period,
    });
    return;
  }

  if (
    drawNoteState.zoneIndex !== currentZone ||
    drawNoteState.layerIndex !== currentLayer ||
    drawNoteState.period !== period
  ) {
    releaseSynthNote(
      synthsByPeriod[drawNoteState.period] ?? activeSynths,
      drawNoteState,
    );
    const note = getLayerNotes(currentLayer)[currentZone];
    getSynth(currentLayer, currentZone).triggerAttack(note, Tone.now());
    Object.assign(drawNoteState, {
      zoneIndex: currentZone,
      layerIndex: currentLayer,
      note,
      period,
    });
  }
}

function stopDrawSound() {
  if (!drawNoteState.active) return;
  releaseSynthNote(
    synthsByPeriod[drawNoteState.period] ?? activeSynths,
    drawNoteState,
  );
  Object.assign(drawNoteState, {
    active: false,
    zoneIndex: null,
    layerIndex: null,
    note: null,
    period: null,
  });
}

// Mute everything when the tab is hidden to avoid stuck notes
window.addEventListener("visibilitychange", () => {
  if (!document.hidden) return;
  for (const [key, group] of Object.entries(synthsByPeriod)) {
    const notes = PENTATONIC_NOTES_BY_PERIOD[key];
    group.forEach((layer, l) =>
      layer.forEach((s, z) =>
        notes[l].forEach((n) => s.triggerRelease(n, Tone.now())),
      ),
    );
  }
  if (drawNoteState.active) stopDrawSound();
});

// ─── CONSTANTS ────────────────────────────────────────────────────────────────

const DRAW_SAMPLE_DISTANCE = 14;
const CURVE_HIT_DIST = 16;
const HANDLE_RADIUS = 8;
const BALL_RADIUS = 28;
const HANDLE_CLAMP = 0.33;
const VALIDATED_TRAIL_LIMIT = 3;
const VALIDATED_TRAIL_OPACITY = 0.85;
const VALIDATED_TRAIL_SCALE_DURATION = 260;
const EDGE_X_MARGIN = 60;
const FRONT_TRAIL_OPACITY = 0.9;
const OFFSET_DISTANCE = 28; // px above curve where ball rides
const MIN_BALL_CLEARANCE = 2;
const BASE_SPEED = 0.00042;
const GRAVITY_PULL = 0.000008;
const UPHILL_BRAKE = 0.0000006;
const SPEED_MIN = 0.00022;
const SPEED_MAX = 0.00185;
const BALL_TRAIL_LENGTH = 6;
const BALL_TRAIL_ALPHA = 0.45;
const BALL_RESPAWN_DELAY = 700; // ms

const CLOUD_COUNT = 7;
const CLOUD_COLOR = "rgb(255,255,255)";
const CLOUD_ALPHA = 0.95;
const CLOUD_BOTTOM_CEILING_RATIO = 3 / 5;
const CLOUD_ENTRY_MARGIN = 140;
const CLOUD_ENTRY_DURATION = 1400;
const CLOUD_SPAWN_INTERVAL = 1200;
const CLOUD_DRIFT_SPEED_MIN = 0.015;
const CLOUD_DRIFT_SPEED_MAX = 0.04;
const CLOUD_BOB_AMOUNT = 3.5;
const CLOUD_LOCAL_WOBBLE = 1.8;
const CLOUD_SHAPES = [
  { x: -26, y: 8, r: 19 },
  { x: -6, y: 2, r: 24 },
  { x: 18, y: 7, r: 20 },
  { x: -15, y: -8, r: 17 },
  { x: 12, y: -10, r: 16 },
];
const CLOUD_SHADOW_ALPHA = 0.08;
const CLOUD_SHADOW_BLUR = 10;
const CLOUD_SHADOW_Y = 3;
const CLOUD_CIRCLE_ALPHA = 0.85;
const CLOUD_CIRCLE_SHADOW_ALPHA = 0.12;
const CLOUD_CIRCLE_SHADOW_BLUR = 6;
const CLOUD_CIRCLE_SHADOW_Y = 2;

const STAR_COUNT = 50;
const STAR_MAX_OPACITY = 0.8;
const ORANGE_STAR_COUNT = 40;
const ORANGE_STAR_MAX_OPACITY = 1;
let stars = [],
  orangeStars = [];

const GRAIN_TILE = 256;
const GRAIN_ALPHA = 0.03;
let grainCanvas = null;

const BACKGROUND_BLUR_RADIUS = 20;
const BACKGROUND_BLUR_OPACITY = 0.32;

// ─── COLOR PALETTES ───────────────────────────────────────────────────────────

const SKY_BLUE_COLORS = [
  "#010b1e",
  "#03045e",
  "#00296b",
  "#003f88",
  "#00509d",
  "#3a86ff",
  "#0096c7",
  "#48cae4",
];
const SKY_WARM_COLORS = [
  "#fff0a0",
  "#FFDD00",
  "#FFD000",
  "#FFC300",
  "#FFB700",
  "#FFAA00",
  "#FFA200",
  "#FF9500",
  "#FF8800",
  "#FF7B00",
  "#e85d04",
  "#dc2f02",
];
const MOUNTAIN_COLORS = [
  "#3a0ca3",
  "#7209b7",
  "#b5179e",
  "#f72585",
  "#ffbe0b",
  "#fb5607",
  "#ff006e",
  "#8338ec",
  "#3a86ff",
  "#390099",
  "#9e0059",
  "#ff0054",
  "#ff5400",
  "#ffbd00",
  "#ffd500",
  "#fdc500",
  "#00509d",
  "#003f88",
  "#00296b",
  "#03045e",
  "#005f73",
  "#0a9396",
  "#2d6a4f",
  "#40916c",
  "#c9184a",
  "#ae2012",
  "#9d0208",
  "#dc2f02",
  "#e85d04",
];

function hexToRgb(hex) {
  const n = parseInt(hex.replace("#", ""), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
function rgbToHex({ r, g, b }) {
  const h = (x) =>
    Math.max(0, Math.min(255, Math.round(x)))
      .toString(16)
      .padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}
function mixHex(a, b, t) {
  const c1 = hexToRgb(a),
    c2 = hexToRgb(b);
  return rgbToHex({
    r: c1.r + (c2.r - c1.r) * t,
    g: c1.g + (c2.g - c1.g) * t,
    b: c1.b + (c2.b - c1.b) * t,
  });
}
function lightenHex(hex, amount) {
  return mixHex(hex, "#ffffff", Math.max(0, Math.min(1, amount)));
}
function luminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function getDarkestMountainColor(colors) {
  return (
    colors?.reduce((d, c) => (luminance(c) < luminance(d) ? c : d)) ?? "#ffffff"
  );
}
function makeGradientPairs(colors) {
  const pairs = [];
  for (let i = 0; i < colors.length - 1; i += 2) {
    const [a, b] = [colors[i], colors[i + 1]];
    pairs.push(luminance(a) >= luminance(b) ? [a, b] : [b, a]);
  }
  return pairs;
}

const SKY_GRADIENTS = {
  day: makeGradientPairs(SKY_WARM_COLORS),
  night: makeGradientPairs(SKY_BLUE_COLORS),
};
const MOUNTAIN_GRADIENTS = makeGradientPairs(MOUNTAIN_COLORS);

// ─── SKY ──────────────────────────────────────────────────────────────────────

function getSkyPhase(hourOverride = simulatedHour) {
  return hourOverride >= 7 && hourOverride < 18 ? "day" : "night";
}

function getSkyGradientNow(hourOverride = simulatedHour) {
  const list = SKY_GRADIENTS[getSkyPhase(hourOverride)];
  const ratio = (((hourOverride % 24) + 24) % 24) / 24;
  const idx = ratio * list.length;
  const i0 = Math.floor(idx) % list.length;
  const i1 = (i0 + 1) % list.length;
  const t = idx - Math.floor(idx);
  return {
    top: mixHex(list[i0][0], list[i1][0], t),
    bottom: mixHex(list[i0][1], list[i1][1], t),
  };
}

function drawSkyBackground() {
  const { top, bottom } = getSkyGradientNow();
  const grad = ctx.createLinearGradient(0, 0, 0, window.innerHeight);
  grad.addColorStop(0, bottom);
  grad.addColorStop(1, top);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);
}

// ─── STARS ────────────────────────────────────────────────────────────────────

function initStars() {
  const ceiling = window.innerHeight * CLOUD_BOTTOM_CEILING_RATIO;
  stars = Array.from({ length: STAR_COUNT }, () => ({
    x: Math.random() * window.innerWidth,
    y: Math.random() * ceiling * 0.9,
    size: 0.5 + Math.random() * 1.2,
    phase: Math.random() * Math.PI * 2,
    speed: 0.3 + Math.random() * 0.8,
  }));
}
function initOrangeStars() {
  const ceiling = window.innerHeight * CLOUD_BOTTOM_CEILING_RATIO;
  orangeStars = Array.from({ length: ORANGE_STAR_COUNT }, () => ({
    x: Math.random() * window.innerWidth,
    y: Math.random() * ceiling * 0.82,
    size: 0.25 + Math.random() * 0.75,
    phase: Math.random() * Math.PI * 2,
    speed: 0.18 + Math.random() * 0.45,
  }));
}

function drawStars() {
  const hour = simulatedHour;
  const isOrangeSky = (hour >= 5 && hour < 9) || (hour >= 15 && hour < 20);
  const phase = getSkyPhase();

  if (phase === "night") {
    if (!stars.length) initStars();
  } else if (isOrangeSky) {
    if (!orangeStars.length) initOrangeStars();
  } else return;

  const time = performance.now() * 0.001;
  const activeList = phase === "night" ? stars : orangeStars;
  const maxOp = phase === "night" ? STAR_MAX_OPACITY : ORANGE_STAR_MAX_OPACITY;

  ctx.save();
  ctx.fillStyle = "#ffffff";
  for (const star of activeList) {
    const burst = Math.pow(
      0.5 + 0.5 * Math.sin(time * star.speed + star.phase),
      7.5,
    );
    const sparkle = phase === "night" ? 0.22 * burst : 0.12 * burst;
    const opacity = Math.max(0, Math.min(1, maxOp * (0.1 + burst + sparkle)));
    ctx.globalAlpha = opacity;
    ctx.beginPath();
    ctx.arc(star.x, star.y, star.size, 0, Math.PI * 2);
    ctx.fill();
    if (opacity > (phase === "night" ? 0.45 : 0.28)) {
      ctx.globalAlpha = opacity * 0.22;
      ctx.beginPath();
      ctx.arc(star.x, star.y, star.size * 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

// ─── GRAIN ────────────────────────────────────────────────────────────────────

function createGrain() {
  grainCanvas = document.createElement("canvas");
  const gw = Math.max(16, Math.round(GRAIN_TILE * dpr));
  const gh = Math.max(16, Math.round(GRAIN_TILE * dpr));
  grainCanvas.width = gw;
  grainCanvas.height = gh;
  const gctx = grainCanvas.getContext("2d");
  const img = gctx.createImageData(gw, gh);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.floor(Math.random() * 256);
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  gctx.putImageData(img, 0, 0);
}

// ─── CLOUDS ───────────────────────────────────────────────────────────────────

let clouds = [],
  pendingClouds = [],
  cloudSpawnAccumulator = 0,
  cloudSystemStarted = false;

function createCloud(id) {
  const ceiling = window.innerHeight * CLOUD_BOTTOM_CEILING_RATIO;
  const dir = Math.random() < 0.5 ? -1 : 1;
  return {
    id,
    x:
      dir === 1
        ? -CLOUD_ENTRY_MARGIN - Math.random() * 120
        : window.innerWidth + CLOUD_ENTRY_MARGIN + Math.random() * 120,
    y: Math.min(Math.random() * Math.max(24, ceiling - 18) + 18, ceiling - 18),
    speed:
      CLOUD_DRIFT_SPEED_MIN +
      Math.random() * (CLOUD_DRIFT_SPEED_MAX - CLOUD_DRIFT_SPEED_MIN),
    direction: dir,
    bobPhase: Math.random() * Math.PI * 2,
    wobblePhase: Math.random() * Math.PI * 2,
    scale: 1.3 + Math.random() * 0.7,
    entryStartedAt: performance.now(),
    entryDuration: CLOUD_ENTRY_DURATION,
    circlePhases: CLOUD_SHAPES.map(() => Math.random() * Math.PI * 2),
  };
}

function startCloudSystem() {
  if (cloudSystemStarted) return;
  clouds = [];
  pendingClouds = [];
  cloudSpawnAccumulator = 0;
  cloudSystemStarted = true;
  for (let i = 0; i < CLOUD_COUNT; i++)
    pendingClouds.push({ id: i, delay: i * CLOUD_SPAWN_INTERVAL });
}

function updateClouds(deltaMs) {
  if (!cloudSystemStarted) return;
  cloudSpawnAccumulator += deltaMs;
  while (
    pendingClouds.length &&
    cloudSpawnAccumulator >= pendingClouds[0].delay
  )
    clouds.push(createCloud(pendingClouds.shift().id));
  if (!clouds.length) return;

  const ceiling = window.innerHeight * CLOUD_BOTTOM_CEILING_RATIO;
  const maxCenterY = Math.max(18, ceiling - 26);
  const now = performance.now() * 0.001;

  for (const c of clouds) {
    c.x += c.speed * deltaMs * c.direction;
    c.y +=
      (Math.sin(now * 0.8 + c.bobPhase) * CLOUD_BOB_AMOUNT +
        Math.sin(now * 1.2 + c.wobblePhase) * 1.5) *
      0.015;
    c.y = Math.max(18, Math.min(maxCenterY, c.y));
    const wrap = window.innerWidth + 160;
    if (c.x < -80) c.x += wrap;
    if (c.x > window.innerWidth + 80) c.x -= wrap;
  }
}

function drawClouds() {
  if (getSkyPhase() !== "day" || !clouds.length) return;
  const ceiling = window.innerHeight * CLOUD_BOTTOM_CEILING_RATIO;
  const time = performance.now() * 0.001;
  const span = 1.2;

  ctx.save();
  try {
    ctx.clip(getMountainsExclusionClip(), "evenodd");
  } catch {}

  for (const cloud of clouds) {
    const entry = Math.min(
      1,
      Math.max(0, (time * 1000 - cloud.entryStartedAt) / cloud.entryDuration),
    );
    const eased = entry * entry * (3 - 2 * entry);
    const boost = 0.35 + eased * 0.65;
    const alpha = eased * CLOUD_ALPHA;
    const sc = cloud.scale * span * boost;

    const silhouette = new Path2D();
    const circles = [];
    for (let i = 0; i < CLOUD_SHAPES.length; i++) {
      const sh = CLOUD_SHAPES[i];
      const j =
        Math.sin(time * 1.5 + cloud.circlePhases[i]) * CLOUD_LOCAL_WOBBLE;
      const cx = cloud.x + sh.x * sc + j * 0.35;
      const cy = Math.min(ceiling - 2, cloud.y + sh.y * sc + j * 0.25);
      const r = sh.r * sc;
      const cp = new Path2D();
      cp.arc(cx, cy, r, 0, Math.PI * 2);
      silhouette.addPath(cp);
      circles.push({ cx, cy, r });
    }

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.shadowColor = `rgba(0,0,0,${CLOUD_SHADOW_ALPHA})`;
    ctx.shadowBlur = CLOUD_SHADOW_BLUR;
    ctx.shadowOffsetY = CLOUD_SHADOW_Y;
    ctx.fillStyle = CLOUD_COLOR;
    ctx.fill(silhouette);
    ctx.restore();

    const sorted = circles.slice().sort((a, b) => a.cy - b.cy);
    ctx.save();
    ctx.globalAlpha = alpha * CLOUD_CIRCLE_ALPHA;
    ctx.fillStyle = CLOUD_COLOR;
    ctx.shadowColor = `rgba(0,0,0,${CLOUD_CIRCLE_SHADOW_ALPHA})`;
    ctx.shadowBlur = CLOUD_CIRCLE_SHADOW_BLUR;
    ctx.shadowOffsetY = CLOUD_CIRCLE_SHADOW_Y;
    for (const c of sorted) {
      ctx.beginPath();
      ctx.arc(c.cx, c.cy, c.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  ctx.restore();
}

// ─── CANVAS ───────────────────────────────────────────────────────────────────

function setCanvasSize() {
  dpr = Math.max(1, window.devicePixelRatio || 1);
  canvas.width = Math.floor(window.innerWidth * dpr);
  canvas.height = Math.floor(window.innerHeight * dpr);
  canvas.style.width = `${window.innerWidth}px`;
  canvas.style.height = `${window.innerHeight}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  createGrain();
}

// ─── GEOMETRY HELPERS ─────────────────────────────────────────────────────────

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
function clonePoints(pts) {
  return pts.map((p) => ({ x: p.x, y: p.y, type: p.type }));
}

function scaleInnerCurvePoints(points, scale) {
  const out = clonePoints(points);
  if (out.length < 3) return out;
  const cx = window.innerWidth / 2,
    cy = window.innerHeight / 2;
  for (let i = 1; i < out.length - 1; i++) {
    out[i].x = cx + (out[i].x - cx) * scale;
    out[i].y = cy + (out[i].y - cy) * scale;
  }
  out[0].x = 0;
  out[out.length - 1].x = window.innerWidth;
  return out;
}

function getTrailScale(trail, now) {
  if (!trail.scaleStartedAt) return trail.scaleTo ?? 1;
  const t = Math.min(
    1,
    Math.max(
      0,
      (now - trail.scaleStartedAt) /
        (trail.scaleDuration || VALIDATED_TRAIL_SCALE_DURATION),
    ),
  );
  if (t >= 1) {
    trail.scaleStartedAt = null;
    trail.scaleFrom = trail.scaleTo;
    return trail.scaleTo ?? 1;
  }
  const from = trail.scaleFrom ?? 1,
    to = trail.scaleTo ?? 1;
  return from + (to - from) * (t * t * (3 - 2 * t));
}

function getTrailOpacity(trail, now) {
  if (!trail.fadeStartedAt) return trail.fadeTo ?? trail.opacity ?? 1;
  const t = Math.min(
    1,
    Math.max(0, (now - trail.fadeStartedAt) / (trail.fadeDuration || 220)),
  );
  if (t >= 1) {
    trail.fadeStartedAt = null;
    trail.opacity = trail.fadeTo;
    trail.ballOpacity = trail.opacity;
    return trail.opacity;
  }
  const v =
    (trail.fadeFrom ?? trail.opacity ?? 1) +
    ((trail.fadeTo ?? 1) - (trail.fadeFrom ?? 1)) * (t * t * (3 - 2 * t));
  trail.opacity = v;
  trail.ballOpacity = v;
  return v;
}

function getTrailLighten(trail, now) {
  if (!trail.lightenStartedAt) return trail.lighten ?? 0;
  const t = Math.min(
    1,
    Math.max(
      0,
      (now - trail.lightenStartedAt) / (trail.lightenDuration || 220),
    ),
  );
  if (t >= 1) {
    trail.lightenStartedAt = null;
    trail.lighten = trail.lightenTo;
    return trail.lighten;
  }
  const v =
    (trail.lightenFrom ?? 0) +
    ((trail.lightenTo ?? 0) - (trail.lightenFrom ?? 0)) * (t * t * (3 - 2 * t));
  trail.lighten = v;
  return v;
}

function decimateSamples(samples, minD) {
  if (!samples?.length) return [];
  const out = [samples[0]];
  for (let i = 1; i < samples.length; i++)
    if (dist(out[out.length - 1], samples[i]) >= minD) out.push(samples[i]);
  if (out.length < 2 && samples.length > 1)
    out.push(samples[samples.length - 1]);
  return out;
}

function reduceAnchors(anchors, max) {
  if (anchors.length <= max) return anchors;
  return Array.from(
    { length: max },
    (_, i) => anchors[Math.round((i * (anchors.length - 1)) / (max - 1))],
  );
}

function cubicBezier(p0, p1, p2, p3, t) {
  const mt = 1 - t,
    mt2 = mt * mt,
    t2 = t * t;
  return {
    x:
      mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
    y:
      mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y,
  };
}

function anchorsToBezierPoints(anchors) {
  if (!anchors || anchors.length < 2) return [];
  const pts = [];
  const clampHandle = (origin, handle, maxLen) => {
    const vx = handle.x - origin.x,
      vy = handle.y - origin.y;
    const L = Math.hypot(vx, vy) || 0;
    if (L <= maxLen) return handle;
    const t = maxLen / L;
    return { x: origin.x + vx * t, y: origin.y + vy * t, type: "control" };
  };
  for (let i = 0; i < anchors.length - 1; i++) {
    const p0 = i > 0 ? anchors[i - 1] : anchors[i];
    const p1 = anchors[i],
      p2 = anchors[i + 1];
    const p3 = i + 2 < anchors.length ? anchors[i + 2] : anchors[i + 1];
    const maxH = Math.max(1, HANDLE_CLAMP * dist(p1, p2));
    const c1 = clampHandle(
      p1,
      {
        x: p1.x + (p2.x - p0.x) / 6,
        y: p1.y + (p2.y - p0.y) / 6,
        type: "control",
      },
      maxH,
    );
    const c2 = clampHandle(
      p2,
      {
        x: p2.x - (p3.x - p1.x) / 6,
        y: p2.y - (p3.y - p1.y) / 6,
        type: "control",
      },
      maxH,
    );
    const e1 = { x: p1.x, y: p1.y, type: "end" },
      e2 = { x: p2.x, y: p2.y, type: "end" };
    if (i === 0) pts.push(e1, c1, c2, e2);
    else pts.push(c1, c2, e2);
  }
  return pts;
}

function getSegCount(pts) {
  return Math.max(1, Math.floor((pts.length - 1) / 3));
}

function evalPath(pts, tG) {
  if (!pts || pts.length < 4) return { x: 0, y: 0 };
  const seg = Math.max(0, Math.min(getSegCount(pts) - 1, Math.floor(tG)));
  const t = Math.max(0, Math.min(1, tG - seg));
  const i = seg * 3;
  return cubicBezier(pts[i], pts[i + 1], pts[i + 2], pts[i + 3], t);
}

function pathTangent(pts, tG) {
  const eps = 0.01,
    maxT = getSegCount(pts) - 1e-4;
  const p0 = evalPath(pts, Math.max(0, Math.min(maxT, tG - eps)));
  const p1 = evalPath(pts, Math.max(0, Math.min(maxT, tG + eps)));
  return { x: p1.x - p0.x, y: p1.y - p0.y };
}

function computeStableNormal(pts, tG, prev) {
  const tan = pathTangent(pts, tG),
    len = Math.hypot(tan.x, tan.y) || 1;
  let n = { x: -tan.y / len, y: tan.x / len };
  if (prev && n.x * prev.x + n.y * prev.y < 0) n = { x: -n.x, y: -n.y };
  if (n.y > 0) n = { x: -n.x, y: -n.y };
  return n;
}

function offsetPointOnPathStable(pts, tG, offset, prev) {
  const base = evalPath(pts, tG);
  const normal = computeStableNormal(pts, tG, prev);
  return {
    base,
    normal,
    point: { x: base.x + normal.x * offset, y: base.y + normal.y * offset },
  };
}

function enforceBorderJoin(anchors) {
  if (!anchors || anchors.length < 2) return anchors;
  const out = anchors
    .map((a) => ({ x: a.x, y: a.y }))
    .sort((a, b) => a.x - b.x);
  const yS = out[0].y,
    yE = out[out.length - 1].y;
  out[0] = { x: -EDGE_X_MARGIN, y: yS };
  out[out.length - 1] = { x: window.innerWidth + EDGE_X_MARGIN, y: yE };
  if (out.length > 2) {
    out[1].x = Math.max(out[1].x, -EDGE_X_MARGIN * 0.3);
    out[1].y = yS;
    out[out.length - 2].x = Math.min(
      out[out.length - 2].x,
      window.innerWidth + EDGE_X_MARGIN * 0.3,
    );
    out[out.length - 2].y = yE;
  }
  return out;
}

function enforceMountainBounds(pts) {
  if (!pts || pts.length < 4) return;
  for (const p of pts) {
    p.x = Math.max(
      -EDGE_X_MARGIN,
      Math.min(window.innerWidth + EDGE_X_MARGIN, p.x),
    );
    p.y = Math.max(0, Math.min(window.innerHeight, p.y));
  }
  pts[0].x = -EDGE_X_MARGIN;
  pts[pts.length - 1].x = window.innerWidth + EDGE_X_MARGIN;
}

function enforceForwardX(pts) {
  if (!pts || pts.length < 4) return;
  const EPS = 2;
  for (let i = 3; i < pts.length; i += 3)
    if (pts[i].x < pts[i - 3].x + EPS) pts[i].x = pts[i - 3].x + EPS;
  for (let s = 0; s < getSegCount(pts); s++) {
    const i = s * 3,
      L = pts[i].x,
      R = Math.max(L + EPS, pts[i + 3].x);
    pts[i + 3].x = R;
    if (R - L <= EPS * 2) {
      pts[i + 1].x = L + EPS;
      pts[i + 2].x = R - EPS;
      continue;
    }
    pts[i + 1].x = Math.max(L + EPS, Math.min(R - EPS * 2, pts[i + 1].x));
    pts[i + 2].x = Math.max(
      pts[i + 1].x + EPS,
      Math.min(R - EPS, pts[i + 2].x),
    );
  }
}

function nearestOnCurve(pts, pos) {
  if (!pts || pts.length < 4) return { d: Infinity, t: 0, p: null };
  let best = { d: Infinity, t: 0, p: null };
  for (let s = 0; s < getSegCount(pts); s++) {
    for (let t = 0; t <= 1; t += 0.02) {
      const gt = s + t,
        p = evalPath(pts, gt),
        d = Math.hypot(p.x - pos.x, p.y - pos.y);
      if (d < best.d) best = { d, t: gt, p };
    }
  }
  return best;
}

function getMousePos(e) {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

// ─── STATE ────────────────────────────────────────────────────────────────────

const state = {
  trails: [],
  draftTrail: null,
  isDrawing: false,
  drawSamples: [],
  selectedTrail: null,
  draggingHandle: null,
  trailGradientIndex: 0,
};

// ─── TRAIL ────────────────────────────────────────────────────────────────────

function createTrail(points) {
  const gradient =
    MOUNTAIN_GRADIENTS[state.trailGradientIndex % MOUNTAIN_GRADIENTS.length];
  const basePoints = clonePoints(points);
  return {
    id: state.trailGradientIndex++,
    basePoints,
    points: clonePoints(points),
    gradient,
    ballColor: getDarkestMountainColor(gradient),
    opacity: 1,
    ballOpacity: 1,
    ballRadius: BALL_RADIUS,
    ballT: 0,
    ballSpeed: BASE_SPEED,
    prevBallNormal: null,
    ballTrail: [],
    ballHiddenUntil: 0,
    removeAt: null,
    fadeStartedAt: null,
    fadeFrom: 1,
    fadeTo: 1,
    fadeDuration: 220,
    lighten: 0,
    lightenFrom: 0,
    lightenTo: 0,
    lightenStartedAt: null,
    lightenDuration: 220,
    scaleFrom: 1,
    scaleTo: 1,
    scaleStartedAt: null,
    scaleDuration: VALIDATED_TRAIL_SCALE_DURATION,
  };
}

function getAllVisibleTrails() {
  return state.draftTrail
    ? [...state.trails, state.draftTrail]
    : [...state.trails];
}

function applyTrailOpacityStack(now = performance.now()) {
  const trails = getAllVisibleTrails();
  for (let i = 0; i < trails.length; i++) {
    const trail = trails[i];
    const slots = trails.length - i;
    trail.fadeFrom = trail.opacity ?? 1;
    trail.fadeTo =
      slots >= 3
        ? 0.65
        : slots === 2
          ? VALIDATED_TRAIL_OPACITY
          : FRONT_TRAIL_OPACITY;
    trail.fadeStartedAt = now;
    trail.fadeDuration = 220;
    trail.lightenFrom = trail.lighten ?? 0;
    trail.lightenTo = slots >= 3 ? 0.58 : slots === 2 ? 0.28 : 0;
    trail.lightenStartedAt = now;
    trail.lightenDuration = 220;
  }
}

// ─── RENDERING ────────────────────────────────────────────────────────────────

function createTrailMountainPath(trail) {
  const path = new Path2D();
  path.moveTo(0, window.innerHeight);
  path.lineTo(-EDGE_X_MARGIN, trail.points[0].y);
  path.lineTo(trail.points[0].x, trail.points[0].y);
  for (let s = 0; s < getSegCount(trail.points); s++) {
    const i = s * 3;
    path.bezierCurveTo(
      trail.points[i + 1].x,
      trail.points[i + 1].y,
      trail.points[i + 2].x,
      trail.points[i + 2].y,
      trail.points[i + 3].x,
      trail.points[i + 3].y,
    );
  }
  path.lineTo(window.innerWidth + EDGE_X_MARGIN, window.innerHeight);
  path.closePath();
  return path;
}

function getMountainsExclusionClip() {
  const mask = new Path2D();
  mask.rect(0, 0, window.innerWidth, window.innerHeight);
  for (const t of getAllVisibleTrails()) {
    try {
      mask.addPath(createTrailMountainPath(t));
    } catch {}
  }
  return mask;
}

function drawTrailMountain(trail) {
  if (!trail?.points || trail.points.length < 4) return;
  const lf = trail.lighten ?? Math.max(0, 1 - trail.opacity);
  const grad = ctx.createLinearGradient(0, 0, 0, window.innerHeight);
  grad.addColorStop(0, lightenHex(trail.gradient[0], lf * 0.75));
  grad.addColorStop(1, lightenHex(trail.gradient[1], lf * 0.6));
  const path = createTrailMountainPath(trail);
  ctx.save();
  ctx.filter = `blur(${BACKGROUND_BLUR_RADIUS}px)`;
  ctx.globalAlpha = Math.max(
    0,
    Math.min(1, trail.opacity * BACKGROUND_BLUR_OPACITY),
  );
  ctx.fillStyle = "#000000";
  ctx.fill(path);
  ctx.restore();
  ctx.save();
  ctx.globalAlpha = trail.opacity;
  ctx.fillStyle = grad;
  ctx.fill(path);
  ctx.restore();
}

function drawTrailBallShadow(trail) {
  if (!trail?.points || trail.points.length < 4) return;
  if (trail.ballHiddenUntil && performance.now() < trail.ballHiddenUntil)
    return;
  const maxT = Math.max(0.001, getSegCount(trail.points) - 1e-4);
  const { point: p, base } = offsetPointOnPathStable(
    trail.points,
    trail.isRightToLeft ? maxT - trail.ballT : trail.ballT,
    OFFSET_DISTANCE,
    trail.prevBallNormal,
  );
  p.y = Math.min(p.y, base.y - MIN_BALL_CLEARANCE);
  const color = "rgba(0,0,0,0.18)";
  ctx.save();
  ctx.shadowColor = color;
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 4;
  for (let i = 0; i < (trail.ballTrail?.length ?? 0); i++) {
    ctx.globalAlpha =
      (trail.ballOpacity * 0.15 * (i + 1)) / trail.ballTrail.length;
    ctx.beginPath();
    ctx.arc(
      trail.ballTrail[i].x,
      trail.ballTrail[i].y,
      trail.ballRadius,
      0,
      Math.PI * 2,
    );
    ctx.fillStyle = color;
    ctx.fill();
  }
  ctx.globalAlpha = trail.ballOpacity * 0.25;
  ctx.beginPath();
  ctx.arc(p.x, p.y, trail.ballRadius, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function drawTrailBall(trail) {
  if (!trail?.points || trail.points.length < 4) return;
  if (trail.ballHiddenUntil && performance.now() < trail.ballHiddenUntil)
    return;
  const lf = trail.lighten ?? Math.max(0, 1 - trail.opacity);
  const fill = lightenHex(trail.ballColor || "#ffffff", lf * 0.75);
  const maxT = Math.max(0.001, getSegCount(trail.points) - 1e-4);
  const sample = offsetPointOnPathStable(
    trail.points,
    trail.isRightToLeft ? maxT - trail.ballT : trail.ballT,
    OFFSET_DISTANCE,
    trail.prevBallNormal,
  );
  trail.prevBallNormal = sample.normal;
  const p = sample.point;
  p.y = Math.min(p.y, sample.base.y - MIN_BALL_CLEARANCE);
  trail.ballTrail = trail.ballTrail || [];
  trail.ballTrail.push({ x: p.x, y: p.y });
  if (trail.ballTrail.length > BALL_TRAIL_LENGTH) trail.ballTrail.shift();
  ctx.save();
  for (let i = 0; i < trail.ballTrail.length; i++) {
    ctx.globalAlpha =
      (trail.ballOpacity * BALL_TRAIL_ALPHA * (i + 1)) / trail.ballTrail.length;
    ctx.beginPath();
    ctx.arc(
      trail.ballTrail[i].x,
      trail.ballTrail[i].y,
      trail.ballRadius,
      0,
      Math.PI * 2,
    );
    ctx.fillStyle = fill;
    ctx.fill();
  }
  ctx.restore();
  ctx.save();
  ctx.globalAlpha = trail.ballOpacity;
  ctx.beginPath();
  ctx.arc(p.x, p.y, trail.ballRadius, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

function drawHandles(trail) {
  if (state.selectedTrail !== trail) return;
  const lf = trail.lighten ?? Math.max(0, 1 - trail.opacity);
  for (const p of trail.points) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, HANDLE_RADIUS, 0, Math.PI * 2);
    ctx.fillStyle = lightenHex(
      p.type === "end" ? trail.gradient[0] : trail.gradient[1],
      lf * 0.75,
    );
    ctx.fill();
  }
}

function drawSketchPreview() {
  if (!state.isDrawing || state.drawSamples.length < 2) return;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(state.drawSamples[0].x, state.drawSamples[0].y);
  for (let i = 1; i < state.drawSamples.length; i++)
    ctx.lineTo(state.drawSamples[i].x, state.drawSamples[i].y);
  ctx.lineWidth = 2;
  ctx.setLineDash([7, 5]);
  ctx.strokeStyle = "rgba(255,255,255,0.75)";
  ctx.stroke();
  ctx.restore();
  ctx.setLineDash([]);
}

function draw() {
  drawSkyBackground();
  drawIntroLine();
  drawStars();
  drawClouds();

  for (const trail of state.trails) {
    drawTrailBallShadow(trail);
    drawTrailMountain(trail);
    drawTrailBall(trail);
    updateBallSound(trail);
  }
  if (state.draftTrail) {
    drawTrailBallShadow(state.draftTrail);
    drawTrailMountain(state.draftTrail);
    drawTrailBall(state.draftTrail);
    updateBallSound(state.draftTrail);
  }

  drawSketchPreview();

  if (grainCanvas) {
    ctx.save();
    ctx.globalAlpha = GRAIN_ALPHA;
    const pat = ctx.createPattern(grainCanvas, "repeat");
    if (pat) {
      ctx.fillStyle = pat;
      ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);
    }
    ctx.restore();
  }

  for (const trail of state.trails) drawHandles(trail);
  if (state.draftTrail) drawHandles(state.draftTrail);
}

// ─── FINALIZE DRAWING ─────────────────────────────────────────────────────────

function estimateComplexity(samples) {
  if (samples.length < 3) return 6;
  let total = 0;
  for (let i = 1; i < samples.length - 1; i++) {
    let d = Math.abs(
      Math.atan2(
        samples[i].y - samples[i - 1].y,
        samples[i].x - samples[i - 1].x,
      ) -
        Math.atan2(
          samples[i + 1].y - samples[i].y,
          samples[i + 1].x - samples[i].x,
        ),
    );
    if (d > Math.PI) d = 2 * Math.PI - d;
    total += d;
  }
  return Math.max(
    6,
    Math.min(
      9,
      Math.round(
        6 + Math.min(1, total / (samples.length - 2) / (Math.PI / 5)) * 18,
      ),
    ),
  );
}

function finalizeDrawingSamples() {
  state.isDrawing = false;
  if (state.drawSamples.length < 2) {
    state.drawSamples = [];
    return;
  }

  let anchors = decimateSamples(state.drawSamples, DRAW_SAMPLE_DISTANCE);
  anchors = reduceAnchors(anchors, estimateComplexity(anchors));
  anchors = enforceBorderJoin(anchors);
  if (anchors.length < 2) {
    state.drawSamples = [];
    return;
  }

  const bezierPoints = anchorsToBezierPoints(anchors);
  if (bezierPoints.length < 4) {
    state.drawSamples = [];
    return;
  }

  enforceMountainBounds(bezierPoints);
  enforceForwardX(bezierPoints);
  enforceMountainBounds(bezierPoints);

  const isRightToLeft =
    state.drawSamples[state.drawSamples.length - 1].x < state.drawSamples[0].x;
  state.drawSamples = [];

  const trail = createTrail(bezierPoints);
  trail.isRightToLeft = isRightToLeft;

  if (state.trails.length >= VALIDATED_TRAIL_LIMIT)
    stopBallSound(state.trails.shift().id);
  if (!state.trails.length) startMountainBed();

  state.trails.push(trail);
  applyTrailOpacityStack(performance.now());
  state.draftTrail = null;
  state.selectedTrail = null;
  state.draggingHandle = null;
}

// ─── PHYSICS ──────────────────────────────────────────────────────────────────

function updateTrailPhysics(trail, deltaMs, now) {
  if (trail.ballHiddenUntil && now < trail.ballHiddenUntil) return;
  const maxT = Math.max(0.001, getSegCount(trail.points) - 1e-4);
  const t = Math.max(
    0,
    Math.min(maxT, trail.isRightToLeft ? maxT - trail.ballT : trail.ballT),
  );
  const tan = pathTangent(trail.points, t);
  let slope = tan.x === 0 ? 0 : tan.y / tan.x;
  if (trail.isRightToLeft) slope = -slope;

  trail.ballSpeed += Math.max(0, slope) * GRAVITY_PULL * deltaMs;
  trail.ballSpeed -= Math.max(0, -slope) * UPHILL_BRAKE * deltaMs;
  trail.ballSpeed += (BASE_SPEED - trail.ballSpeed) * 0.006;
  trail.ballSpeed = Math.max(SPEED_MIN, Math.min(SPEED_MAX, trail.ballSpeed));
  trail.ballT += trail.ballSpeed * deltaMs;

  if (trail.ballT >= maxT) {
    trail.ballSpeed = BASE_SPEED;
    trail.prevBallNormal = null;
    trail.ballT = 0;
    trail.ballHiddenUntil = now + BALL_RESPAWN_DELAY;
  }
}

function updateAllBalls(deltaMs, now) {
  for (const t of getAllVisibleTrails()) updateTrailPhysics(t, deltaMs, now);
}

function updateTrailingFade(now) {
  for (const t of getAllVisibleTrails()) {
    getTrailOpacity(t, now);
    getTrailLighten(t, now);
  }
}

// ─── INPUT ────────────────────────────────────────────────────────────────────

function findSelectableTrail(pos) {
  let best = null;
  for (const trail of getAllVisibleTrails()) {
    const hit = nearestOnCurve(trail.points, pos);
    if (!best || hit.d < best.hit.d) best = { trail, hit };
  }
  return best?.hit.d <= CURVE_HIT_DIST ? best : null;
}

canvas.addEventListener("mousedown", async (e) => {
  const pos = getMousePos(e);
  if (Tone.getContext().state !== "running") await Tone.start();
  startDesertBed();

  if (state.selectedTrail) {
    for (let i = 0; i < state.selectedTrail.points.length; i++) {
      if (dist(pos, state.selectedTrail.points[i]) <= HANDLE_RADIUS + 5) {
        state.draggingHandle = { trail: state.selectedTrail, index: i };
        return;
      }
    }
  }

  const sel = findSelectableTrail(pos);
  if (sel) {
    state.selectedTrail = sel.trail;
    return;
  }

  startCloudSystem();
  state.selectedTrail = null;
  state.isDrawing = true;
  state.drawSamples = [pos];
  updateDrawSound(pos);
});

window.addEventListener("mousemove", (e) => {
  const pos = getMousePos(e);
  if (state.isDrawing) {
    const last = state.drawSamples[state.drawSamples.length - 1];
    if (!last || dist(last, pos) >= DRAW_SAMPLE_DISTANCE)
      state.drawSamples.push(pos);
    updateDrawSound(pos);
    return;
  }
  if (state.draggingHandle?.trail) {
    const { trail, index: i } = state.draggingHandle;
    trail.points[i].x = Math.max(0, Math.min(window.innerWidth, pos.x));
    trail.points[i].y = Math.max(0, Math.min(window.innerHeight, pos.y));
    if (trail.basePoints?.[i]) {
      trail.basePoints[i].x = trail.points[i].x;
      trail.basePoints[i].y = trail.points[i].y;
    }
    enforceMountainBounds(trail.points);
    enforceForwardX(trail.points);
    enforceMountainBounds(trail.points);
  }
});

window.addEventListener("mouseup", () => {
  stopDrawSound();
  if (state.isDrawing) {
    finalizeDrawingSamples();
    if (!introLineHidden && state.trails.length) hideIntroLine();
  }
  state.draggingHandle = null;
});

let previousViewportWidth = window.innerWidth;
window.addEventListener("resize", () => {
  const sx = window.innerWidth / Math.max(1, previousViewportWidth);
  setCanvasSize();
  for (const trail of getAllVisibleTrails()) {
    for (const p of trail.points) p.x *= sx;
    if (trail.basePoints) for (const p of trail.basePoints) p.x *= sx;
    enforceMountainBounds(trail.points);
    enforceForwardX(trail.points);
    enforceMountainBounds(trail.points);
  }
  previousViewportWidth = window.innerWidth;
});

setCanvasSize();

// ─── ANIMATION LOOP ───────────────────────────────────────────────────────────

let lastTime = null;
function animate(ts) {
  if (lastTime == null) lastTime = ts;
  const delta = ts - lastTime;
  lastTime = ts;

  for (const trail of getAllVisibleTrails()) {
    trail.points = scaleInnerCurvePoints(
      trail.basePoints || trail.points,
      getTrailScale(trail, ts),
    );
    enforceMountainBounds(trail.points);
    enforceForwardX(trail.points);
    enforceMountainBounds(trail.points);
  }

  updateClouds(delta);
  updateAllBalls(delta, ts);
  updateTrailingFade(ts);
  updateSpeedModulation();
  draw();
  requestAnimationFrame(animate);
}

requestAnimationFrame(animate);
