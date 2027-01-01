'use strict';

/* =====================================================
   HOOP MASTER - vanilla JS, HTML5 Canvas, no libraries
   All distances are in "world units"; the canvas is
   scaled so the game plays the same on every screen.
   ===================================================== */

// ---------- Tuning ----------
const STEP = 1 / 240;          // fixed physics step (seconds)
const GRAVITY = 1600;
const BALL_R = 28;
const RIM_R = 4;               // thickness of the rim
const MAX_DRAG = 200;          // drag distance for full power
const MIN_DRAG = 25;           // shorter drags cancel the shot
const POWER = 8.5;             // launch speed per unit of drag
const MAX_LIVES = 3;
const POINTS = 2;

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const canvas = $('court');
const ctx = canvas.getContext('2d');
const background = document.createElement('canvas');

// ---------- Helpers ----------
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a, b) => a + Math.random() * (b - a);
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* storage blocked */ }
  },
};

// ---------- Game state ----------
const view = { cssW: 0, cssH: 0, dpr: 1, scale: 1, W: 0, H: 0, floorY: 0 };
const spawn = { x: 0, y: 0 };
const range = { minX: 0, maxX: 0, minH: 320, maxH: 450 };

const game = {
  state: 'menu',               // menu | ready | aiming | flying | cooldown | over
  score: 0,
  coins: Number(store.get('hoopMasterCoins', 0)) || 0,
  best: Number(store.get('hoopMasterBest', 0)) || 0,
  bestAtStart: 0,
  combo: 0,
  topCombo: 0,
  lives: MAX_LIVES,
  makes: 0,
  shots: 0,
  level: 1,
  timer: 0,
  time: 0,
  shake: 0,
};

const hoop = {
  x: 0, y: 0, vx: 0, vy: 0, w: 116,
  u: 0.45, v: 0.4,             // position inside the allowed area (0..1)
  fromU: 0.45, fromV: 0.4, toU: 0.45, toV: 0.4, tween: 1,
  ampX: 0, ampY: 0, phase: 0, flash: 0,
};

let ball = null;
let oldBalls = [];
let particles = [];
let popups = [];
let trail = [];
let aim = null;

function difficulty() {
  const l = game.level;
  return {
    rimWidth: Math.max(88, 116 - (l - 1) * 4),
    guideTime: Math.max(0.3, 0.66 - (l - 1) * 0.055),
    ampY: l >= 3 ? Math.min(55, (l - 2) * 15) : 0,
    ampX: l >= 6 ? Math.min(40, (l - 5) * 12) : 0,
    speed: 1.1 + Math.min(1, Math.max(0, l - 3) * 0.14),
  };
}

// =====================================================
//  Sound (synthesised with Web Audio - no asset files)
// =====================================================
const sound = {
  on: store.get('hoopMasterSound', '1') === '1',
  ctx: null,
  noiseBuffer: null,

  unlock() {
    if (!this.on) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!this.ctx) {
      this.ctx = new AC();
      const len = this.ctx.sampleRate;
      this.noiseBuffer = this.ctx.createBuffer(1, len, len);
      const data = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  },

  envelope(volume, start, attack, duration) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(Math.max(volume, 0.0002), start + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    g.connect(this.ctx.destination);
    return g;
  },

  tone(freq, duration, type, volume, endFreq, delay = 0) {
    if (!this.on || !this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, t + duration);
    o.connect(this.envelope(volume, t, 0.005, duration));
    o.start(t);
    o.stop(t + duration + 0.02);
  },

  noise(duration, volume, freq, endFreq, delay = 0, attack = 0.02) {
    if (!this.on || !this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 0.8;
    filter.frequency.setValueAtTime(freq, t);
    filter.frequency.exponentialRampToValueAtTime(endFreq, t + duration);
    src.connect(filter);
    filter.connect(this.envelope(volume, t, attack, duration));
    src.start(t);
    src.stop(t + duration + 0.02);
  },

  shoot()  { this.noise(0.22, 0.18, 500, 1600); },
  bounce(p) {
    this.tone(150, 0.16, 'sine', 0.45 * p, 55);
    this.noise(0.05, 0.12 * p, 900, 400, 0, 0.003);
  },
  rim(p) {
    this.tone(520, 0.32, 'triangle', 0.2 * p, 505);
    this.tone(1330, 0.2, 'sine', 0.1 * p, 1300);
  },
  board(p) { this.tone(210, 0.14, 'square', 0.1 * p, 130); },
  swish()  { this.noise(0.4, 0.5, 5200, 1400); },
  score(combo) {
    const base = 523 * Math.pow(1.06, Math.min(combo - 1, 8));
    this.tone(base, 0.16, 'triangle', 0.2, null, 0.05);
    this.tone(base * 1.5, 0.3, 'triangle', 0.2, null, 0.15);
    if (combo >= 3) this.noise(1.1, 0.16, 900, 1500, 0.1, 0.3);   // crowd cheer
  },
  miss()     { this.tone(220, 0.3, 'sawtooth', 0.09, 110); },
  gameOver() {
    [392, 330, 262, 196].forEach((f, i) => this.tone(f, 0.32, 'triangle', 0.2, null, i * 0.17));
  },
};

// =====================================================
//  Layout / resizing
// =====================================================
function resize() {
  const oldFloor = view.floorY;
  const oldW = view.W;

  view.cssW = Math.max(1, canvas.clientWidth || window.innerWidth);
  view.cssH = Math.max(1, canvas.clientHeight || window.innerHeight);
  view.dpr = Math.min(window.devicePixelRatio || 1, 2);
  view.scale = Math.min(view.cssW / 640, view.cssH / 760);
  view.W = view.cssW / view.scale;
  view.H = view.cssH / view.scale;
  view.floorY = view.H - Math.max(110, view.H * 0.14);

  canvas.width = Math.round(view.cssW * view.dpr);
  canvas.height = Math.round(view.cssH * view.dpr);

  spawn.x = Math.max(115, (view.W - 1000) / 2 + 170);
  spawn.y = view.floorY - 140;

  range.maxX = Math.min(view.W - 135, spawn.x + 660);
  range.minX = Math.min(spawn.x + 300, range.maxX - 60);
  range.maxH = clamp(view.floorY - 240, 370, 460);
  range.minH = 320;

  // Keep everything in place relative to the court
  if (oldW) {
    const dy = view.floorY - oldFloor;
    const dx = view.W - oldW;
    for (const b of [ball, ...oldBalls]) {
      if (!b) continue;
      b.y += dy;
      b.x = clamp(b.x + Math.max(0, dx) / 2, BALL_R, view.W - BALL_R);
    }
    cancelAim();
    if (ball && (game.state === 'ready' || game.state === 'menu')) {
      ball.x = spawn.x;
      ball.y = spawn.y;
    }
  }

  placeHoop(0);
  resetNet();
  drawBackground();
}

// =====================================================
//  Hoop + net
// =====================================================
function placeHoop(dt) {
  const d = difficulty();
  const prevX = hoop.x;
  const prevY = hoop.y;

  if (hoop.tween < 1) {
    hoop.tween = Math.min(1, hoop.tween + dt / 0.8);
    const t = ease(hoop.tween);
    hoop.u = lerp(hoop.fromU, hoop.toU, t);
    hoop.v = lerp(hoop.fromV, hoop.toV, t);
  }
  const k = Math.min(1, dt * 1.5);
  hoop.ampX += (d.ampX - hoop.ampX) * k;
  hoop.ampY += (d.ampY - hoop.ampY) * k;
  hoop.w += (d.rimWidth - hoop.w) * Math.min(1, dt * 3);
  hoop.phase += dt * d.speed;

  hoop.x = lerp(range.minX, range.maxX, hoop.u) + Math.sin(hoop.phase * 0.7) * hoop.ampX;
  hoop.x = Math.min(hoop.x, view.W - 115);
  hoop.y = view.floorY - lerp(range.minH, range.maxH, hoop.v) + Math.sin(hoop.phase) * hoop.ampY;
  hoop.vx = dt ? (hoop.x - prevX) / dt : 0;
  hoop.vy = dt ? (hoop.y - prevY) / dt : 0;
}

/** Pick a new spot close to the current one (but visibly different). */
function moveHoop() {
  const reach = Math.min(0.45, 0.18 + game.level * 0.03);
  const nudge = (value) => {
    let step = rand(0.1, reach) * (Math.random() < 0.5 ? -1 : 1);
    if (value + step < 0 || value + step > 1) step = -step;
    return clamp(value + step, 0, 1);
  };
  hoop.fromU = hoop.u;
  hoop.fromV = hoop.v;
  hoop.toU = nudge(hoop.u);
  hoop.toV = nudge(hoop.v);
  hoop.tween = 0;
}

const NET_COLS = 7;
const NET_ROWS = 5;
const NET_DROP = 17;
let net = [];

function netPin(col) {
  const t = col / (NET_COLS - 1);
  return {
    x: hoop.x - hoop.w / 2 + hoop.w * t,
    y: hoop.y + Math.sin(Math.PI * t) * 9,
  };
}

function netRestWidth(row) {
  return (hoop.w * (1 - 0.4 * (row / (NET_ROWS - 1)))) / (NET_COLS - 1);
}

function resetNet() {
  net = [];
  for (let r = 0; r < NET_ROWS; r++) {
    for (let c = 0; c < NET_COLS; c++) {
      const x = hoop.x + (c - (NET_COLS - 1) / 2) * netRestWidth(r);
      const y = hoop.y + r * NET_DROP;
      net.push({ x, y, px: x, py: y });
    }
  }
}

function link(a, b, length, aFixed) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy) || 0.001;
  const diff = (dist - length) / dist;
  const share = aFixed ? 1 : 0.5;
  if (!aFixed) {
    a.x += dx * diff * 0.5;
    a.y += dy * diff * 0.5;
  }
  b.x -= dx * diff * share;
  b.y -= dy * diff * share;
}

function updateNet(dt) {
  for (let r = 0; r < NET_ROWS; r++) {
    for (let c = 0; c < NET_COLS; c++) {
      const p = net[r * NET_COLS + c];
      if (r === 0) {
        const pin = netPin(c);
        p.x = p.px = pin.x;
        p.y = p.py = pin.y;
        continue;
      }
      const vx = (p.x - p.px) * 0.96;
      const vy = (p.y - p.py) * 0.96;
      p.px = p.x;
      p.py = p.y;
      // Gentle pull back to the resting shape
      const restX = hoop.x + (c - (NET_COLS - 1) / 2) * netRestWidth(r);
      const restY = hoop.y + r * NET_DROP;
      p.x += vx + (restX - p.x) * 0.02;
      p.y += vy + (restY - p.y) * 0.02 + 500 * dt * dt;

      // The ball pushes the strings apart
      if (ball) {
        const dx = p.x - ball.x;
        const dy = p.y - ball.y;
        const d = Math.hypot(dx, dy);
        if (d < BALL_R && d > 0.01) {
          p.x = ball.x + (dx / d) * BALL_R;
          p.y = ball.y + (dy / d) * BALL_R;
        }
      }
    }
  }

  for (let iter = 0; iter < 2; iter++) {
    for (let r = 1; r < NET_ROWS; r++) {
      for (let c = 0; c < NET_COLS; c++) {
        const i = r * NET_COLS + c;
        link(net[i - NET_COLS], net[i], NET_DROP, r === 1);
        if (c > 0) link(net[i - 1], net[i], netRestWidth(r), false);
      }
    }
  }
}

// =====================================================
//  Ball + physics
// =====================================================
function newBall() {
  return {
    x: spawn.x, y: spawn.y, vx: 0, vy: 0,
    angle: -0.3, spin: 0, age: 0, appear: 0,
    scored: false, sinceScore: 0, missed: false,
    floorHits: 0, touched: false, alpha: 1,
  };
}

/** Push the ball out of a point of contact and reflect its velocity. */
function bounceOff(b, px, py, minDist, restitution) {
  const dx = b.x - px;
  const dy = b.y - py;
  const dist = Math.hypot(dx, dy);
  if (dist >= minDist || dist === 0) return 0;

  const nx = dx / dist;
  const ny = dy / dist;
  b.x = px + nx * minDist;
  b.y = py + ny * minDist;

  let rvx = b.vx - hoop.vx;
  let rvy = b.vy - hoop.vy;
  const vn = rvx * nx + rvy * ny;
  if (vn >= 0) return 0;

  rvx -= (1 + restitution) * vn * nx;
  rvy -= (1 + restitution) * vn * ny;
  b.vx = rvx * 0.995 + hoop.vx;
  b.vy = rvy * 0.995 + hoop.vy;
  b.spin = lerp(b.spin, (-rvx * ny + rvy * nx) / BALL_R, 0.5);
  return -vn;                                  // impact speed
}

function hitRect(b, x0, y0, x1, y1, restitution) {
  return bounceOff(b, clamp(b.x, x0, x1), clamp(b.y, y0, y1), BALL_R, restitution);
}

function stepBall(b, dt, live) {
  const prevY = b.y;
  const prevRimY = hoop.y - hoop.vy * dt;

  b.age += dt;
  b.vy += GRAVITY * dt;
  b.x += b.vx * dt;
  b.y += b.vy * dt;
  b.angle += b.spin * dt;

  // Side walls
  if (b.x < BALL_R && b.vx < 0) {
    b.x = BALL_R;
    b.vx *= -0.65;
  } else if (b.x > view.W - BALL_R && b.vx > 0) {
    b.x = view.W - BALL_R;
    b.vx *= -0.65;
  }

  // Floor
  if (b.y > view.floorY - BALL_R) {
    b.y = view.floorY - BALL_R;
    if (b.vy > 90) {
      b.floorHits++;
      if (live) sound.bounce(clamp(b.vy / 900, 0.15, 1));
      b.vy *= -0.68;
      b.vx *= 0.85;
    } else {
      b.vy = 0;
      b.vx *= 0.99;
      b.floorHits = Math.max(1, b.floorHits);
    }
    b.spin = b.vx / BALL_R;
  }

  if (!live) return;

  // Rim (front and back edge)
  const left = hoop.x - hoop.w / 2;
  const right = hoop.x + hoop.w / 2;
  for (const rimX of [left, right]) {
    const impact = bounceOff(b, rimX, hoop.y, BALL_R + RIM_R, 0.55);
    if (impact > 0) b.touched = true;
    if (impact > 90) {
      sound.rim(clamp(impact / 700, 0.2, 1));
      hoop.flash = 0.25;
      game.shake = Math.min(4, impact / 200);
    }
  }

  // Bracket and backboard
  const boardX = right + 14;
  hitRect(b, right, hoop.y - 3, boardX, hoop.y + 3, 0.5);
  const impact = hitRect(b, boardX, hoop.y - 118, boardX + 10, hoop.y + 26, 0.68);
  if (impact > 90) sound.board(clamp(impact / 700, 0.2, 1));

  const inside = b.x > left + RIM_R && b.x < right - RIM_R;

  // The net stops the ball from coming up through the hoop from below
  if (inside && b.vy < 0 && prevY - BALL_R >= prevRimY && b.y - BALL_R < hoop.y) {
    b.y = hoop.y + BALL_R;
    b.vy *= -0.3;
  }

  // Basket: the ball's centre crosses the rim line, moving down, between the rim edges
  if (!b.scored && !b.missed && inside && prevY < prevRimY && b.y >= hoop.y) {
    registerScore(b);
  }
}

// =====================================================
//  Rules
// =====================================================
function registerScore(b) {
  b.scored = true;
  b.vx = b.vx * 0.35 + hoop.vx * 0.5;         // the net slows the ball
  b.vy *= 0.7;

  game.combo++;
  game.makes++;
  game.topCombo = Math.max(game.topCombo, game.combo);
  game.score += POINTS;
  game.coins += 1;
store.set('hoopMasterCoins', game.coins);
  if (game.score > game.best) {
    game.best = game.score;
    store.set('hoopMasterBest', game.best);
  }

  const swish = !b.touched;
  if (swish) sound.swish();
  else sound.noise(0.25, 0.25, 3000, 1200);
  sound.score(game.combo);

  addPopup(hoop.x - 20, hoop.y - 70, swish ? 'SWISH!' : 'BUCKET!', '#ffffff', 40);
  addPopup(hoop.x - 20, hoop.y - 30, '+' + POINTS, '#ffd257', 34);
  if (game.combo >= 2) addPopup(hoop.x - 20, hoop.y + 120, 'COMBO x' + game.combo, '#ff8a2a', 30);
  burst(hoop.x, hoop.y + 10, swish ? 34 : 20);
  game.shake = swish ? 6 : 4;
if (game.combo % 5 === 0) {
  game.coins += 5;
  store.set('hoopMasterCoins', game.coins);
  addPopup(spawn.x, spawn.y - 140, '+5 ALTIN!', '#ffd257', 34);
}
  if (game.combo % 5 === 0 && game.lives < MAX_LIVES) {
    game.lives++;
    addPopup(spawn.x + 40, spawn.y - 90, 'BONUS BALL!', '#6ff0a8', 30);
  }

  const newLevel = 1 + Math.floor(game.makes / 3);
  if (newLevel > game.level) {
    game.level = newLevel;
    addPopup(view.W / 2, view.floorY - 560, 'LEVEL ' + newLevel, '#8fd3ff', 46);
  }
  updateHud(true);
}

function registerMiss() {
  ball.missed = true;
  game.combo = 0;
  game.lives--;
  sound.miss();
  addPopup(clamp(ball.x, 90, view.W - 90), view.floorY - 110, 'MISS', '#ff6b7a', 34);
  updateHud();
}

function shoot(vx, vy) {
  ball.vx = vx;
  ball.vy = vy;
  ball.spin = -vx / 90;                       // backspin
  ball.age = 0;
  ball.appear = 1;
  game.shots++;
  game.state = 'flying';
  trail = [];
  sound.shoot();
}

function nextBall() {
  if (game.lives <= 0) {
    endGame();
    return;
  }
  if (ball.scored) moveHoop();
  oldBalls.push(ball);
  ball = newBall();
  game.state = 'ready';
}

function resetGame() {
  Object.assign(game, {
    score: 0, combo: 0, topCombo: 0, lives: MAX_LIVES,
    makes: 0, shots: 0, level: 1, timer: 0, shake: 0,
    bestAtStart: game.best,
  });
  Object.assign(hoop, {
    u: 0.45, v: 0.4, fromU: 0.45, fromV: 0.4, toU: 0.45, toV: 0.4,
    tween: 1, ampX: 0, ampY: 0, phase: 0, w: 116, flash: 0,
  });
  cancelAim();
  oldBalls = [];
  particles = [];
  popups = [];
  trail = [];
  ball = newBall();
  placeHoop(0);
  resetNet();
  updateHud();
}

function startGame() {
  sound.unlock();
  resetGame();
  game.state = 'ready';
  document.body.classList.remove('in-menu');
  $('startScreen').classList.add('hidden');
  $('overScreen').classList.add('hidden');
}

function endGame() {
  game.state = 'over';
  sound.gameOver();
  $('finalScore').textContent = game.score;
  $('finalBest').textContent = game.best;
  $('finalCombo').textContent = game.topCombo;
  $('finalAccuracy').textContent =
    (game.shots ? Math.round((game.makes / game.shots) * 100) : 0) + '%';
  $('newBest').classList.toggle('hidden', !(game.score > game.bestAtStart));
  $('overScreen').classList.remove('hidden');
}

let shown = { score: 0, combo: 0 };

function updateHud(animate) {
  const set = (id, text, pop) => {
    const el = $(id);
    el.textContent = text;
    if (pop) {
      el.classList.remove('pop');
      void el.offsetWidth;                    // restart the CSS animation
      el.classList.add('pop');
    }
  };
  set('score', game.score, animate && game.score !== shown.score);
  set('combo', 'x' + game.combo, animate && game.combo !== shown.combo);
  set('best', game.best);
  set('coins', game.coins);
  $('level').textContent = 'LEVEL ' + game.level;
  $('comboStat').classList.toggle('hot', game.combo >= 3);
  [...$('lives').children].forEach((el, i) => el.classList.toggle('lost', i >= game.lives));
  $('lives').setAttribute('aria-label', game.lives + ' balls left');
  shown = { score: game.score, combo: game.combo };
}

// =====================================================
//  Input (mouse, touch and pen via Pointer Events)
// =====================================================
function toWorld(e) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) / view.scale, y: (e.clientY - r.top) / view.scale };
}

function aimVector() {
  const dx = aim.x - aim.startX;
  const dy = aim.y - aim.startY;
  const len = Math.hypot(dx, dy);
  const used = Math.min(len, MAX_DRAG);
  const k = len ? used / len : 0;
  return { dx: dx * k, dy: dy * k, len: used, power: used / MAX_DRAG };
}

function cancelAim() {
  aim = null;
  canvas.classList.remove('aiming');
  if (game.state === 'aiming') {
    game.state = 'ready';
    ball.x = spawn.x;
    ball.y = spawn.y;
  }
}

canvas.addEventListener('pointerdown', (e) => {
  if (e.button > 0 || aim) return;
  e.preventDefault();
  sound.unlock();
  // Don't make the player wait for the previous ball
  if (game.state === 'cooldown' && game.lives > 0) nextBall();
  if (game.state !== 'ready') return;

  const p = toWorld(e);
  aim = { id: e.pointerId, startX: p.x, startY: p.y, x: p.x, y: p.y };
  game.state = 'aiming';
  ball.appear = 1;
  canvas.classList.add('aiming');
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* not supported */ }
});

canvas.addEventListener('pointermove', (e) => {
  if (!aim || e.pointerId !== aim.id) return;
  const p = toWorld(e);
  aim.x = p.x;
  aim.y = p.y;
  const v = aimVector();
  ball.x = spawn.x + v.dx * 0.35;
  ball.y = spawn.y + v.dy * 0.35;
});

canvas.addEventListener('pointerup', (e) => {
  if (!aim || e.pointerId !== aim.id) return;
  const p = toWorld(e);
  aim.x = p.x;
  aim.y = p.y;
  const v = aimVector();
  if (v.len < MIN_DRAG) {
    cancelAim();
    return;
  }
  ball.x = spawn.x + v.dx * 0.35;
  ball.y = spawn.y + v.dy * 0.35;
  aim = null;
  canvas.classList.remove('aiming');
  shoot(-v.dx * POWER, -v.dy * POWER);
});

canvas.addEventListener('pointercancel', cancelAim);
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

$('playBtn').addEventListener('click', startGame);
$('againBtn').addEventListener('click', startGame);
$('restartBtn').addEventListener('click', (e) => {
  e.currentTarget.blur();
  startGame();
});

function toggleSound() {
  sound.on = !sound.on;
  store.set('hoopMasterSound', sound.on ? '1' : '0');
  $('soundBtn').setAttribute('aria-pressed', String(sound.on));
  if (sound.on) {
    sound.unlock();
    sound.tone(660, 0.12, 'triangle', 0.2);
  } else if (sound.ctx) {
    sound.ctx.suspend();
  }
}
$('soundBtn').addEventListener('click', toggleSound);

window.addEventListener('keydown', (e) => {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  const key = e.key.toLowerCase();
  if (key === 'r' && game.state !== 'menu') startGame();
  if (key === 'm') toggleSound();
  if (key === 'escape') cancelAim();
});

window.addEventListener('resize', resize);

// =====================================================
//  Update
// =====================================================
function addPopup(x, y, text, color, size) {
  popups.push({ x, y, text, color, size, life: 0 });
}

function burst(x, y, n) {
  const colors = ['#ffd257', '#ff8a2a', '#ffffff', '#6fd8ff'];
  for (let i = 0; i < n; i++) {
    const a = rand(0, Math.PI * 2);
    const s = rand(120, 420);
    particles.push({
      x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 180,
      life: rand(0.5, 1), max: 1, size: rand(2.5, 6),
      color: colors[i % colors.length],
    });
  }
}

function update(dt) {
  game.time += dt;
  placeHoop(dt);

  const inPlay = game.state === 'flying' || game.state === 'cooldown' || game.state === 'over';
  if (inPlay) stepBall(ball, dt, true);
  updateNet(dt);
  ball.appear = Math.min(1, ball.appear + dt * 4);

  if (game.state === 'flying') {
    if (ball.scored) {
      ball.sinceScore += dt;
      if (ball.floorHits > 0 || ball.sinceScore > 0.9) {
        game.state = 'cooldown';
        game.timer = 0.15;
      }
    } else if (ball.floorHits > 0 || ball.age > 6) {
      registerMiss();
      game.state = 'cooldown';
      game.timer = game.lives > 0 ? 0.6 : 1.1;
    }
  } else if (game.state === 'cooldown') {
    game.timer -= dt;
    if (game.timer <= 0) nextBall();
  }

  for (const b of oldBalls) {
    stepBall(b, dt, false);
    b.alpha -= dt * 1.6;
  }
  oldBalls = oldBalls.filter((b) => b.alpha > 0);

  for (const p of particles) {
    p.vy += 700 * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.life -= dt;
  }
  particles = particles.filter((p) => p.life > 0);

  for (const p of popups) p.life += dt;
  popups = popups.filter((p) => p.life < 1.3);

  for (const t of trail) t.life -= dt;
  trail = trail.filter((t) => t.life > 0);

  hoop.flash = Math.max(0, hoop.flash - dt);
  game.shake = Math.max(0, game.shake - dt * 22);
}

// =====================================================
//  Artwork
// =====================================================
function makeBallSprite(type = 'normal') {
  const S = 256;
  const R = S / 2;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');

  g.beginPath();
  g.arc(R, R, R - 1, 0, Math.PI * 2);
  g.clip();
  const ballColors = {
  normal: '#e8701f',
  gold: '#ffd700',
  fire: '#ff3b16',
  diamond: '#38d9ff'
};

g.fillStyle = ballColors[type] || ballColors.normal;
  g.fillRect(0, 0, S, S);

  // Pebbled leather
  for (let i = 0; i < 2600; i++) {
    g.fillStyle = i % 2 ? 'rgba(110,40,0,0.28)' : 'rgba(255,185,110,0.22)';
    g.beginPath();
    g.arc(Math.random() * S, Math.random() * S, rand(0.8, 2.2), 0, Math.PI * 2);
    g.fill();
  }

  // Seams
  g.strokeStyle = '#2d1206';
  g.lineWidth = 8;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(R, 0);
  g.lineTo(R, S);
  g.moveTo(0, R);
  g.lineTo(S, R);
  g.moveTo(R * 0.36, R * 0.16);
  g.bezierCurveTo(R * 0.95, R * 0.6, R * 0.95, R * 1.4, R * 0.36, R * 1.84);
  g.moveTo(R * 1.64, R * 0.16);
  g.bezierCurveTo(R * 1.05, R * 0.6, R * 1.05, R * 1.4, R * 1.64, R * 1.84);
  g.stroke();
  return c;
}

let ballSprite = makeBallSprite(store.get('hoopMasterBall', 'normal'));


function drawBall(b, alpha, scale) {
  const r = BALL_R * scale;
  const selectedBall = store.get('hoopMasterBall', 'normal');

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(b.x, b.y);

  // Ateş topu efekti
  if (selectedBall === 'fire') {
    ctx.shadowColor = '#ff3b16';
    ctx.shadowBlur = 22;
  }

  // Elmas topu efekti
  if (selectedBall === 'diamond') {
    ctx.shadowColor = '#38d9ff';
    ctx.shadowBlur = 25;
  }

  ctx.save();
  ctx.rotate(b.angle);
  ctx.drawImage(ballSprite, -r, -r, r * 2, r * 2);
  ctx.restore();

  ctx.shadowBlur = 0;

  // Işık ve gölge
  const shade = ctx.createRadialGradient(
    -r * 0.35, -r * 0.4, r * 0.05,
    0, 0, r
  );
  shade.addColorStop(0, 'rgba(255,240,210,0.45)');
  shade.addColorStop(0.35, 'rgba(255,200,140,0.04)');
  shade.addColorStop(0.75, 'rgba(60,15,0,0.12)');
  shade.addColorStop(1, 'rgba(45,8,0,0.55)');

  ctx.fillStyle = shade;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#4a1b05';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.restore();
}


function drawShadow(b, alpha) {
  const height = view.floorY - b.y - BALL_R;
  const k = clamp(1 - height / 700, 0.25, 1);
  ctx.fillStyle = `rgba(40,15,0,${0.42 * k * alpha})`;
  ctx.beginPath();
  ctx.ellipse(b.x, view.floorY + 2, BALL_R * 1.15 * k, 8 * k, 0, 0, Math.PI * 2);
  ctx.fill();
}

/** Static arena, rendered once per resize. */
function drawBackground() {
  background.width = canvas.width;
  background.height = canvas.height;
  const g = background.getContext('2d');
  g.setTransform(view.scale * view.dpr, 0, 0, view.scale * view.dpr, 0, 0);
  const { W, H, floorY } = view;
  const courtTop = floorY - 42;

  const sky = g.createLinearGradient(0, 0, 0, courtTop);
  sky.addColorStop(0, '#080c22');
  sky.addColorStop(0.6, '#17204a');
  sky.addColorStop(1, '#2b2a5c');
  g.fillStyle = sky;
  g.fillRect(0, 0, W, courtTop + 1);

  // Spotlights
  for (let i = 0; i < 4; i++) {
    const x = (W * (i + 0.5)) / 4;
    const beam = g.createLinearGradient(x, 0, x, courtTop);
    beam.addColorStop(0, 'rgba(190,210,255,0.16)');
    beam.addColorStop(1, 'rgba(190,210,255,0)');
    g.fillStyle = beam;
    g.beginPath();
    g.moveTo(x - 14, 0);
    g.lineTo(x + 14, 0);
    g.lineTo(x + 170, courtTop);
    g.lineTo(x - 170, courtTop);
    g.fill();
  }

  // Crowd in the stands
  const shirts = ['#3d3a74', '#57407a', '#2f4f7d', '#6b3f5e', '#35566b', '#4b4a68'];
  const skins = ['#7a5a58', '#8d6e66', '#5d464c', '#9a7a6c'];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let row = 0; row < 7; row++) {
    const y = courtTop - 270 + row * 33;
    g.fillStyle = `rgba(8,10,30,${0.25 + row * 0.03})`;
    g.fillRect(0, y + 14, W, 34);
    for (let x = (row % 2) * 17; x < W + 20; x += 34) {
      const jx = x + rnd() * 8 - 4;
      const jy = y + rnd() * 8 - 4;
      g.globalAlpha = 0.45 + row * 0.07;
      g.fillStyle = shirts[Math.floor(rnd() * shirts.length)];
      g.beginPath();
      g.arc(jx, jy + 22, 14, Math.PI, 0);
      g.fill();
      g.fillStyle = skins[Math.floor(rnd() * skins.length)];
      g.beginPath();
      g.arc(jx, jy + 2, 7.5, 0, Math.PI * 2);
      g.fill();
    }
  }
  g.globalAlpha = 1;

  // Sideline boards
  g.fillStyle = '#0b0f2b';
  g.fillRect(0, courtTop - 44, W, 44);
  g.fillStyle = '#ff8a2a';
  g.fillRect(0, courtTop - 46, W, 3);
  g.font = 'italic 900 20px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (let x = 130, i = 0; x < W + 130; x += 260, i++) {
    g.fillStyle = i % 2 ? '#6fd8ff' : '#ffffff';
    g.fillText(i % 2 ? '★  SWISH  ★' : 'HOOP MASTER', x, courtTop - 21);
  }

  // Hardwood floor
  const wood = g.createLinearGradient(0, courtTop, 0, H);
  wood.addColorStop(0, '#b9713a');
  wood.addColorStop(0.3, '#e2a25c');
  wood.addColorStop(1, '#9a5a2c');
  g.fillStyle = wood;
  g.fillRect(0, courtTop, W, H - courtTop);
  for (let y = courtTop, row = 0; y < H; row++) {
    const h = 10 + row * 2.5;
    g.fillStyle = 'rgba(90,42,10,0.28)';
    g.fillRect(0, y, W, 1.2);
    for (let x = -((row * 73) % 190); x < W; x += 190) {
      g.fillRect(x, y, 1.2, h);
      g.fillStyle = `rgba(255,225,170,${((row * 7 + Math.abs(x)) % 5) * 0.018})`;
      g.fillRect(x + 2, y + 1, 186, h - 1);
      g.fillStyle = 'rgba(90,42,10,0.28)';
    }
    y += h;
  }

  // Painted key and court lines
  g.fillStyle = 'rgba(30,62,150,0.62)';
  g.beginPath();
  g.moveTo(W - 340, floorY - 24);
  g.lineTo(W, floorY - 24);
  g.lineTo(W, floorY + 46);
  g.lineTo(W - 390, floorY + 46);
  g.closePath();
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.85)';
  g.lineWidth = 3;
  g.stroke();
  g.beginPath();
  g.moveTo(0, floorY - 36);
  g.lineTo(W, floorY - 36);
  g.moveTo(0, floorY + 66);
  g.lineTo(W, floorY + 66);
  g.stroke();
  g.beginPath();
  g.ellipse(spawn.x, floorY + 6, 92, 24, 0, 0, Math.PI * 2);
  g.stroke();

  // Soft gloss reflection
  const gloss = g.createLinearGradient(0, courtTop, 0, courtTop + 60);
  gloss.addColorStop(0, 'rgba(255,255,255,0.18)');
  gloss.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gloss;
  g.fillRect(0, courtTop, W, 60);
}

function drawHoopBack() {
  const { x, y, w } = hoop;
  const boardX = x + w / 2 + 14;
  const poleX = Math.min(boardX + 52, view.W - 14);

  // Stand
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#2a3157';
  ctx.lineWidth = 16;
  ctx.beginPath();
  ctx.moveTo(poleX, view.floorY - 4);
  ctx.lineTo(poleX, y - 20);
  ctx.lineTo(boardX + 8, y - 40);
  ctx.stroke();
  ctx.strokeStyle = '#4a558a';
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.fillStyle = '#c2303f';
  ctx.beginPath();
  ctx.roundRect
    ? ctx.roundRect(poleX - 15, view.floorY - 120, 30, 118, 10)
    : ctx.rect(poleX - 15, view.floorY - 120, 30, 118);
  ctx.fill();

  // Glass backboard, seen slightly from the side
  ctx.fillStyle = 'rgba(190,230,255,0.28)';
  ctx.strokeStyle = '#eef7ff';
  ctx.lineWidth = 3;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(boardX, y - 118);
  ctx.lineTo(boardX + 24, y - 130);
  ctx.lineTo(boardX + 24, y + 14);
  ctx.lineTo(boardX, y + 26);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = '#ff5a36';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(boardX + 5, y - 52);
  ctx.lineTo(boardX + 19, y - 59);
  ctx.lineTo(boardX + 19, y - 8);
  ctx.lineTo(boardX + 5, y - 1);
  ctx.closePath();
  ctx.stroke();
  ctx.fillStyle = '#eef7ff';
  ctx.fillRect(boardX - 1, y - 119, 10, 146);

  // Bracket and far half of the rim
  ctx.strokeStyle = '#c93d12';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(x + w / 2, y);
  ctx.lineTo(boardX, y);
  ctx.stroke();
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.ellipse(x, y, w / 2, 9, 0, Math.PI, Math.PI * 2);
  ctx.stroke();

  drawBackFlames();
}

// =====================================================
//  Kombo alevleri
// =====================================================
let flameLevel = 0;            // 0 = sönük, 1 = küçük, 2 = büyük, 3 = güçlü
let flameClock = 0;
let flameFills = null;

function getFlameFills() {
  if (flameFills) return flameFills;
  const make = (stops) => {
    const g = ctx.createLinearGradient(0, 0.2, 0, -1);
    stops.forEach(([at, color]) => g.addColorStop(at, color));
    return g;
  };
  flameFills = {
    outer: make([[0, 'rgba(255,90,0,0.95)'], [0.55, 'rgba(232,36,6,0.85)'], [1, 'rgba(190,0,0,0)']]),
    middle: make([[0, 'rgba(255,190,20,1)'], [0.6, 'rgba(255,112,0,0.9)'], [1, 'rgba(255,60,0,0)']]),
    core: make([[0, 'rgba(255,255,215,1)'], [0.55, 'rgba(255,225,60,0.95)'], [1, 'rgba(255,170,0,0)']]),
  };
  return flameFills;
}

/** Tek bir alev dili: kıvrılan, titreyen, üç renk katmanlı. */
function drawFlame(px, py, width, height, seed, alpha) {
  if (alpha <= 0.01 || height < 2) return;
  const t = game.time;
  const flicker = 1 + 0.2 * Math.sin(t * 11 + seed * 2.1) + 0.12 * Math.sin(t * 23 + seed * 5.3);
  const sway = 0.5 * Math.sin(t * 7 + seed * 1.7) + 0.25 * Math.sin(t * 15 + seed * 3.9);
  const curl = 0.55 * Math.sin(t * 9 - seed * 2.9);
  const fills = getFlameFills();

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(px, py);
  for (const [fill, sw, sh] of [[fills.outer, 1, 1], [fills.middle, 0.68, 0.74], [fills.core, 0.36, 0.46]]) {
    ctx.save();
    ctx.scale(width * sw, height * flicker * sh);
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(-1, 0);
    ctx.bezierCurveTo(-1.25, -0.3, -0.15 + curl, -0.5, sway, -1);
    ctx.bezierCurveTo(0.15 + curl, -0.62, 1.3, -0.35, 1, 0);
    ctx.quadraticCurveTo(0, 0.2, -1, 0);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function updateFlameLevel() {
  const c = game.combo;
  // 3: küçük, 5: büyük, 10: güçlü; aradaki her basket de alevi biraz yükseltir
  const target = c >= 10 ? 3 + Math.min(c - 10, 5) * 0.08
    : c >= 5 ? 2 + (c - 5) * 0.12
    : c >= 3 ? 1 + (c - 3) * 0.3 : 0;
  const dt = clamp(game.time - flameClock, 0, 0.05);
  flameClock = game.time;
  // Yavaşça büyür, kombo bozulunca hızla söner
  if (target > flameLevel) flameLevel = Math.min(target, flameLevel + dt * 3);
  else flameLevel = Math.max(target, flameLevel - dt * 9);
  if (game.shots === 0) flameLevel = 0;        // yeni oyun
}

function flameHeight() {
  const heights = [0, 34, 68, 115];
  const i = Math.min(2, Math.floor(flameLevel));
  return lerp(heights[i], heights[i + 1], flameLevel - i);
}

/** Potanın arkasındaki uzun alevler (top bunların önünden geçer). */
function drawBackFlames() {
  updateFlameLevel();
  if (flameLevel <= 0) return;

  const { x, y, w } = hoop;
  const L = flameLevel;
  const h = flameHeight();
  const width = 8 + L * 2.6;

  ctx.save();

  // Sıcak ışıma
  ctx.globalCompositeOperation = 'lighter';
  const radius = w * (0.6 + L * 0.28);
  const glow = ctx.createRadialGradient(x, y - h * 0.3, 4, x, y - h * 0.3, radius);
  glow.addColorStop(0, `rgba(255,130,20,${0.1 * L})`);
  glow.addColorStop(1, 'rgba(255,60,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(x - radius, y - h * 0.3 - radius, radius * 2, radius * 2);
  ctx.globalCompositeOperation = 'source-over';

  // Arka kenardan yükselen alevler
  for (let i = 0; i < 9; i++) {
    const a = Math.PI + (i / 8) * Math.PI;
    const tall = i % 2 ? 1.15 : 0.85;
    drawFlame(x + Math.cos(a) * (w / 2), y + Math.sin(a) * 9,
      width, h * tall, i + 20, clamp(L, 0, 1) * 0.92);
  }

  // 10+ kombo: yanlarda dev alevler
  const strong = clamp(L - 2, 0, 1);
  for (const side of [-1, 1]) {
    drawFlame(x + side * (w / 2 + 6), y + 6, 20, h * 1.3, side * 4 + 40, strong);
    drawFlame(x + side * (w / 2 + 18), y + 8, 11, h * 0.75, side * 7 + 50, strong);
  }

  // 5+ kombo: kopup yükselen küçük alevler
  for (let i = 0; i < 12; i++) {
    const p = (game.time * 1.3 + i * 0.37) % 1;
    const px = x + Math.sin(i * 12.9) * (w / 2) + Math.sin(game.time * 5 + i) * 7;
    const py = y - h * (0.6 + p * 1.1);
    drawFlame(px, py, 4.5 * (1 - p), h * 0.22 * (1 - p), i + 60, clamp(L - 1, 0, 1) * (1 - p));
  }

  ctx.restore();
}

/** Ön kenardaki kısa alevler. */
function drawFrontFlames() {
  if (flameLevel <= 0) return;

  const { x, y, w } = hoop;
  const h = flameHeight() * 0.42;
  const width = 7 + flameLevel * 1.8;

  ctx.save();
  for (let i = 0; i < 9; i++) {
    const a = (i / 8) * Math.PI;
    const edge = 0.6 + 0.4 * Math.abs(Math.cos(a));
    drawFlame(x + Math.cos(a) * (w / 2), y + Math.sin(a) * 9,
      width, h * edge, i, clamp(flameLevel, 0, 1) * 0.88);
  }
  ctx.restore();
}

function drawHoopFront() {
  // File
  ctx.strokeStyle = 'rgba(255,255,255,0.82)';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  for (let r = 0; r < NET_ROWS - 1; r++) {
    for (let c = 0; c < NET_COLS; c++) {
      const i = r * NET_COLS + c;
      for (const j of [c > 0 ? i + NET_COLS - 1 : -1, c < NET_COLS - 1 ? i + NET_COLS + 1 : -1]) {
        if (j < 0) continue;
        ctx.moveTo(net[i].x, net[i].y);
        ctx.lineTo(net[j].x, net[j].y);
      }
    }
  }
  const last = (NET_ROWS - 1) * NET_COLS;
  ctx.moveTo(net[last].x, net[last].y);
  for (let c = 1; c < NET_COLS; c++) ctx.lineTo(net[last + c].x, net[last + c].y);
  ctx.stroke();

  drawFrontFlames();

  // Pota çemberinin ön kısmı
  const { x, y, w } = hoop;
  ctx.lineCap = 'round';
  ctx.strokeStyle = hoop.flash > 0 ? '#ffd257' : '#ff6a1f';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.ellipse(x, y, w / 2, 9, 0, 0, Math.PI);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,220,180,0.7)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(x, y - 1.5, w / 2, 9, 0, 0.15, Math.PI - 0.15);
  ctx.stroke();
}

function drawStand() {
  const top = spawn.y + BALL_R + 4;
  ctx.strokeStyle = '#2a3157';
  ctx.lineWidth = 8;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(spawn.x, top + 6);
  ctx.lineTo(spawn.x, view.floorY);
  ctx.moveTo(spawn.x - 26, view.floorY + 2);
  ctx.lineTo(spawn.x + 26, view.floorY + 2);
  ctx.stroke();
  ctx.strokeStyle = '#8b97cf';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.ellipse(spawn.x, top - 8, 24, 13, 0, 0.1, Math.PI - 0.1);
  ctx.stroke();
}

function drawAim() {
  const v = aimVector();
  const hot = `hsl(${Math.round(120 - v.power * 115)}, 95%, 60%)`;

  // Elastic pull line
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 3;
  ctx.setLineDash([6, 8]);
  ctx.beginPath();
  ctx.moveTo(spawn.x, spawn.y);
  ctx.lineTo(spawn.x + v.dx * 0.9, spawn.y + v.dy * 0.9);
  ctx.stroke();
  ctx.setLineDash([]);

  if (v.len < MIN_DRAG) return;

  // Trajectory guide: same maths as the real physics
  let x = ball.x;
  let y = ball.y;
  const vx = -v.dx * POWER;
  let vy = -v.dy * POWER;
  const steps = Math.round(difficulty().guideTime / STEP);
  for (let i = 1; i <= steps; i++) {
    vy += GRAVITY * STEP;
    x += vx * STEP;
    y += vy * STEP;
    if (y > view.floorY - BALL_R || x < BALL_R || x > view.W - BALL_R) break;
    if (i % 11 === 0) {
      const fade = 1 - i / steps;
      ctx.globalAlpha = 0.3 + fade * 0.7;
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = 'rgba(10,14,40,0.6)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 3 + fade * 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;

  // Power meter around the ball
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath();
  ctx.arc(ball.x, ball.y, BALL_R + 11, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = hot;
  ctx.beginPath();
  ctx.arc(ball.x, ball.y, BALL_R + 11, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * v.power);
  ctx.stroke();
}

function drawText(text, x, y, size, color) {
  ctx.font = `italic 900 ${size}px "Avenir Next", "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = size / 5;
  ctx.strokeStyle = 'rgba(10,12,36,0.85)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function render() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(background, 0, 0);

  const k = view.scale * view.dpr;
  const sx = game.shake ? rand(-game.shake, game.shake) : 0;
  const sy = game.shake ? rand(-game.shake, game.shake) : 0;
  ctx.setTransform(k, 0, 0, k, sx * k, sy * k);

  // Camera flashes in the crowd
  for (let i = 0; i < 6; i++) {
    const t = (game.time * 0.6 + i * 0.37) % 2.2;
    if (t > 0.12) continue;
    const n = Math.floor(game.time * 0.6 + i * 0.37) + i * 13;
    ctx.fillStyle = `rgba(255,255,255,${1 - t / 0.12})`;
    ctx.beginPath();
    ctx.arc((n * 197) % view.W, view.floorY - 290 + ((n * 53) % 160), 3.5, 0, Math.PI * 2);
    ctx.fill();
  }

  drawHoopBack();
  drawStand();
  for (const b of oldBalls) drawShadow(b, Math.max(0, b.alpha));
  drawShadow(ball, 1);
  for (const b of oldBalls) drawBall(b, Math.max(0, b.alpha), 1);

  // Fire trail when on a streak
  if (game.state === 'flying' && game.combo >= 3 && !ball.scored) {
    trail.push({ x: ball.x + rand(-6, 6), y: ball.y + rand(-6, 6), life: 0.28 });
  }
  for (const t of trail) {
    const a = t.life / 0.28;
    ctx.fillStyle = `rgba(255,${Math.round(80 + 150 * a)},30,${a * 0.45})`;
    ctx.beginPath();
    ctx.arc(t.x, t.y, BALL_R * a, 0, Math.PI * 2);
    ctx.fill();
  }

  drawBall(ball, 1, 0.6 + 0.4 * ball.appear);
  drawHoopFront();
  if (game.state === 'aiming') drawAim();

  // First-shot hint
  if (game.state === 'ready' && game.shots === 0) {
    const pulse = (game.time * 1.1) % 1;
    ctx.globalAlpha = 1 - pulse;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    const hx = spawn.x - 30 - pulse * 40;
    const hy = spawn.y + 20 + pulse * 30;
    ctx.beginPath();
    ctx.moveTo(hx + 16, hy - 3);
    ctx.lineTo(hx, hy + 10);
    ctx.lineTo(hx + 20, hy + 13);
    ctx.stroke();
    ctx.globalAlpha = 1;
    drawText('DRAG BACK & RELEASE', Math.max(spawn.x + 40, 170), view.floorY + 90, 24, '#fff');
  }

  // Marker when the ball flies above the screen
  if (ball.y < -BALL_R) {
    const x = clamp(ball.x, 20, view.W - 20);
    ctx.fillStyle = '#ff8a2a';
    ctx.beginPath();
    ctx.moveTo(x, 8);
    ctx.lineTo(x - 12, 28);
    ctx.lineTo(x + 12, 28);
    ctx.fill();
  }

  for (const p of particles) {
    ctx.globalAlpha = clamp(p.life * 2, 0, 1);
    ctx.fillStyle = p.color;
    ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
  }
  for (const p of popups) {
    ctx.globalAlpha = clamp((1.3 - p.life) * 2.5, 0, 1);
    const grow = 1 + Math.max(0, 0.18 - p.life) * 2.5;
    const x = clamp(p.x, 110, view.W - 110);
    drawText(p.text, x, p.y - p.life * 45, p.size * grow, p.color);
  }
  ctx.globalAlpha = 1;
}
// =====================================================
//  BALL SHOP
// =====================================================
const ballShop = [
  { id: 'normal', name: 'Normal Top', price: 0 },
  { id: 'gold', name: 'Altın Top', price: 100 },
  { id: 'fire', name: 'Ateş Topu', price: 250 },
  { id: 'diamond', name: 'Elmas Top', price: 500 }
];

const ownedBalls = new Set(
  store.get('hoopMasterOwnedBalls', 'normal').split(',')
);


function openBallShop() {
  document.getElementById('ballShopModal')?.remove();

  const modal = document.createElement('div');
  modal.id = 'ballShopModal';
  modal.className = 'shop-overlay';

  const selectedBall = store.get('hoopMasterBall', 'normal');

  modal.innerHTML = `
    <div class="shop-panel">
      <div class="shop-header">
        <div>
          <div class="shop-eyebrow">HOOP MASTER</div>
          <h2>TOP MAĞAZASI</h2>
        </div>
        <button class="shop-close" id="closeShop">✕</button>
      </div>

      <div class="shop-balance">
        🪙 <span id="shopCoins">${game.coins}</span> ALTIN
      </div>

      <div class="shop-grid">
        ${ballShop.map(item => {
          const owned = ownedBalls.has(item.id);
          const selected = selectedBall === item.id;
          const preview = makeBallSprite(item.id).toDataURL();

          return `
            <div class="shop-card ${item.id} ${selected ? 'selected' : ''}">
              <div class="shop-ball">
                <img src="${preview}" alt="${item.name}">
              </div>
              <h3>${item.name}</h3>
              <div class="shop-price">
                ${item.price === 0 ? 'ÜCRETSİZ' : '🪙 ' + item.price}
              </div>
              <button class="shop-action"
                data-ball="${item.id}"
                ${selected ? 'disabled' : ''}>
                ${selected ? 'SEÇİLİ' : owned ? 'SEÇ' : 'SATIN AL'}
              </button>
            </div>
          `;
        }).join('')}
      </div>

      <div class="shop-footer">Yeni toplar, yeni tarz! 🏀</div>
    </div>
  `;

  document.body.appendChild(modal);

  modal.querySelector('#closeShop').onclick = () => modal.remove();

  modal.addEventListener('click', e => {
    if (e.target === modal) modal.remove();
  });

  modal.querySelectorAll('.shop-action').forEach(button => {
    button.onclick = () => {
      const item = ballShop.find(b => b.id === button.dataset.ball);
      if (!item) return;

      if (!ownedBalls.has(item.id)) {
        if (game.coins < item.price) {
          alert('Yeterli altının yok!');
          return;
        }

        game.coins -= item.price;
        ownedBalls.add(item.id);

        store.set('hoopMasterCoins', game.coins);
        store.set('hoopMasterOwnedBalls', [...ownedBalls].join(','));
      }

      ballSprite = makeBallSprite(item.id);
      store.set('hoopMasterBall', item.id);

      updateHud();
      modal.remove();
      openBallShop();
    };
  });
}


$('shopButton').addEventListener('click', openBallShop);
// =====================================================
//  Main loop
// =====================================================
let lastTime = null;
let accumulator = 0;

function frame(now) {
  if (lastTime !== null) accumulator += Math.min((now - lastTime) / 1000, 0.05);
  lastTime = now;
  while (accumulator >= STEP) {
    update(STEP);
    accumulator -= STEP;
  }
  render();
  requestAnimationFrame(frame);
}

document.addEventListener('visibilitychange', () => {
  lastTime = null;
  if (document.hidden) cancelAim();
});

document.body.classList.add('in-menu');
$('soundBtn').setAttribute('aria-pressed', String(sound.on));
resize();
ball = newBall();
updateHud();
requestAnimationFrame(frame);
