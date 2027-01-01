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
  mode: 'classic',             // classic | time
  timeLeft: 60,
  wind: 0,
};

const hoop = {
  x: 0, y: 0, vx: 0, vy: 0, w: 116,
  u: 0.45, v: 0.4,             // position inside the allowed area (0..1)
  fromU: 0.45, fromV: 0.4, toU: 0.45, toV: 0.4, tween: 1,
  ampX: 0, ampY: 0, phase: 0, flash: 0,
};

let ball = null;
let oldBalls = [];
let thrown = [];        // 60 saniye modunda havadaki toplar
let hoopDue = false;    // basket oldu, havada top kalmayınca pota yer değiştirir
let particles = [];
let popups = [];
let trail = [];
let aim = null;
let banners = [];

const bestKey = () => (game.mode === 'time' ? 'hoopMasterBestTime' : 'hoopMasterBest');
const loadBest = () => Number(store.get(bestKey(), 0)) || 0;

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
    for (const b of [ball, ...thrown, ...oldBalls]) {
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
      for (const b of [ball, ...thrown]) {
        if (!b) continue;
        const dx = p.x - b.x;
        const dy = p.y - b.y;
        const d = Math.hypot(dx, dy);
        if (d < BALL_R && d > 0.01) {
          p.x = b.x + (dx / d) * BALL_R;
          p.y = b.y + (dy / d) * BALL_R;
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
  if (live) b.vx += game.wind * dt;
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
  if (game.score > game.best) {
    game.best = game.score;
    store.set(bestKey(), game.best);
  }

  const swish = !b.touched;
  const earned = (swish ? 3 : 1) * (game.combo >= 5 ? 2 : 1);   // temiz atış +2, alev modu 2x
  game.coins += earned;
  store.set('hoopMasterCoins', game.coins);
  addPopup(hoop.x - 20, hoop.y + 75, `+${earned} ALTIN`, '#ffd257', 26);

  const title = comboTitles[game.combo]
    || (game.combo > 20 && game.combo % 5 === 0 ? 'EFSANE DEVAM EDİYOR!' : '');
  if (title) showBanner(title, game.combo === 5 ? 'ALEV MODU: 2x ALTIN' : `${game.combo} KOMBO`,
    game.combo >= 10 ? '#ffd257' : '#ff8a2a');
  updateMissions(swish);
  if (swish) sound.swish();
  else sound.noise(0.25, 0.25, 3000, 1200);
  sound.score(game.combo);

  addPopup(hoop.x - 20, hoop.y - 70, swish ? 'TEMİZ ATIŞ!' : 'BASKET!', '#ffffff', 40);
  addPopup(hoop.x - 20, hoop.y - 30, '+' + POINTS, '#ffd257', 34);
  if (game.combo >= 2) addPopup(hoop.x - 20, hoop.y + 120, 'KOMBO x' + game.combo, '#ff8a2a', 30);
  burst(hoop.x, hoop.y + 10, swish ? 34 : 20);
  game.shake = swish ? 6 : 4;
if (game.combo % 5 === 0) {
  game.coins += 5;
  store.set('hoopMasterCoins', game.coins);
  addPopup(spawn.x, spawn.y - 140, '+5 ALTIN!', '#ffd257', 34);
}
  if (game.mode === 'classic' && game.combo % 5 === 0 && game.lives < MAX_LIVES) {
    game.lives++;
    addPopup(spawn.x + 40, spawn.y - 90, 'BONUS TOP!', '#6ff0a8', 30);
  }

  const newLevel = 1 + Math.floor(game.makes / 3);
  if (newLevel > game.level) {
    game.level = newLevel;
    addPopup(view.W / 2, view.floorY - 560, 'SEVİYE ' + newLevel, '#8fd3ff', 46);
    if (newLevel === 4) showBanner('RÜZGÂR BAŞLADI!', 'Nişan çizgisine bak', '#8fd3ff');
  }
  updateHud(true);
}

function registerMiss(b = ball) {
  b.missed = true;
  game.combo = 0;
  if (game.mode === 'classic') game.lives--;
  sound.miss();
  addPopup(clamp(b.x, 90, view.W - 90), view.floorY - 110, 'KAÇTI', '#ff6b7a', 34);
  updateHud();
}

function shoot(vx, vy) {
  ball.vx = vx;
  ball.vy = vy;
  ball.spin = -vx / 90;                       // backspin
  ball.age = 0;
  ball.appear = 1;
  game.shots++;
  sound.shoot();
  if (game.mode === 'time') {
    // Süreli modda beklemek yok: sapana hemen yeni top gelir
    thrown.push(ball);
    ball = newBall();
    game.state = 'ready';
    return;
  }
  game.state = 'flying';
  trail = [];
}

function nextBall() {
  if (game.lives <= 0 || (game.mode === 'time' && game.timeLeft <= 0)) {
    endGame();
    return;
  }
  if (ball.scored) moveHoop();
  oldBalls.push(ball);
  ball = newBall();
  rollWind();
  game.state = 'ready';
}

function resetGame() {
  Object.assign(game, {
    score: 0, combo: 0, topCombo: 0, lives: MAX_LIVES,
    makes: 0, shots: 0, level: 1, timer: 0, shake: 0,
    bestAtStart: game.best, timeLeft: 60, wind: 0,
  });
  banners = [];
  Object.assign(hoop, {
    u: 0.45, v: 0.4, fromU: 0.45, fromV: 0.4, toU: 0.45, toV: 0.4,
    tween: 1, ampX: 0, ampY: 0, phase: 0, w: 116, flash: 0,
  });
  cancelAim();
  oldBalls = [];
  thrown = [];
  hoopDue = false;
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
  game.best = loadBest();
  resetGame();
  game.state = 'ready';
  document.body.classList.remove('in-menu');
  $('startScreen').classList.add('hidden');
  $('overScreen').classList.add('hidden');
}

function endGame() {
  game.state = 'over';
  banners = [];
  sound.gameOver();
  const heading = document.querySelector('#overScreen h2');
  if (heading) heading.textContent = game.mode === 'time' ? 'SÜRE BİTTİ' : 'OYUN BİTTİ';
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
  $('level').textContent = 'SEVİYE ' + game.level;
  $('lives').style.display = game.mode === 'time' ? 'none' : '';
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
  if (game.mode === 'time' && game.timeLeft <= 0) return;   // süre bitti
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

$('playBtn').addEventListener('click', () => { game.mode = 'classic'; startGame(); });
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

function stepThrown(dt) {
  if (game.mode !== 'time') return;
  for (const b of thrown) {
    stepBall(b, dt, true);
    if (b.scored) {
      b.sinceScore += dt;
      if (b.sinceScore === dt) hoopDue = true;
      b.done = b.floorHits > 0 || b.sinceScore > 0.9;
    } else if (b.floorHits > 0 || b.age > 6) {
      registerMiss(b);
      b.done = true;
    }
  }
  oldBalls.push(...thrown.filter((b) => b.done));
  thrown = thrown.filter((b) => !b.done);
  if (hoopDue && !thrown.length) {
    hoopDue = false;
    moveHoop();
    rollWind();
  }
}

function update(dt) {
  game.time += dt;
  updateBanners(dt);

  // 60 saniye modu: süre ilk atışla başlar, açık pencere varken durur
  if (game.mode === 'time' && game.shots > 0 && game.state !== 'over'
      && !document.querySelector('#ballShopModal, #missionModal')) {
    game.timeLeft = Math.max(0, game.timeLeft - dt);
    if (game.timeLeft === 0) {
      cancelAim();
      if (!thrown.length) endGame();     // havadaki top da sayılır
    }
  }
  placeHoop(dt);

  const inPlay = game.state === 'flying' || game.state === 'cooldown'
    || (game.state === 'over' && game.mode !== 'time');
  if (inPlay) stepBall(ball, dt, true);
  stepThrown(dt);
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
  diamond: '#38d9ff',
  emerald: '#17c964',
  galaxy: '#8b3dff'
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
  const theme = courtThemes[courtType] || courtThemes.gece;
  sky.addColorStop(0, theme.sky[0]);
  sky.addColorStop(0.6, theme.sky[1]);
  sky.addColorStop(1, theme.sky[2]);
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
    g.fillText(i % 2 ? '★  BASKET  ★' : 'HOOP MASTER', x, courtTop - 21);
  }

  // Hardwood floor
  const wood = g.createLinearGradient(0, courtTop, 0, H);
  wood.addColorStop(0, theme.floor[0]);
  wood.addColorStop(0.3, theme.floor[1]);
  wood.addColorStop(1, theme.floor[2]);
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
  g.fillStyle = theme.key;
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

  if (theme.snow) {
    g.fillStyle = 'rgba(255,255,255,0.75)';
    for (let i = 0; i < 110; i++) {
      g.beginPath();
      g.arc((i * 197) % W, (i * 131) % courtTop, 1.5 + (i % 3), 0, Math.PI * 2);
      g.fill();
    }
  }
}

function drawHoopBack() {
  const { x, y, w } = hoop;
  const boardX = x + w / 2 + 14;
  const poleX = Math.min(boardX + 52, view.W - 14);

  drawFireDim();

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

  drawBackFire();
}

// =====================================================
//  Kombo ateşi (parçacıklı gerçek alev)
// =====================================================
let flameLevel = 0;            // 0 = sönük, 1 = tutuştu, 2 = yanıyor, 3 = cehennem
let flameClock = 0;
const fire = { back: [], front: [], smoke: [], sparks: [], carry: {} };

/** Yumuşak, ucu yukarı uzayan tek bir alev parçası (bir kez çizilir). */
function makeFlameSprite(inner, mid, edge) {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 96;
  const g = c.getContext('2d');
  g.translate(32, 64);
  const grad = g.createRadialGradient(0, 0, 0, 0, 0, 31);
  grad.addColorStop(0, inner);
  grad.addColorStop(0.5, mid);
  grad.addColorStop(1, edge);
  g.fillStyle = grad;
  for (const [stretch, from, to] of [[1, 0, Math.PI], [2, Math.PI, Math.PI * 2]]) {
    g.save();
    g.scale(1, stretch);
    g.beginPath();
    g.arc(0, 0, 31, from, to);
    g.fill();
    g.restore();
  }
  return c;
}

const flameSprites = {
  yellow: makeFlameSprite('rgba(255,215,80,0.9)', 'rgba(255,135,0,0.6)', 'rgba(255,80,0,0)'),
  orange: makeFlameSprite('rgba(255,115,0,0.9)', 'rgba(240,55,0,0.65)', 'rgba(200,20,0,0)'),
  red: makeFlameSprite('rgba(230,45,0,0.85)', 'rgba(160,10,0,0.5)', 'rgba(100,0,0,0)'),
  smoke: makeFlameSprite('rgba(60,25,25,0.6)', 'rgba(40,20,25,0.35)', 'rgba(30,20,30,0)'),
};

function updateFlameLevel() {
  const c = game.combo;
  const target = c >= 10 ? 3 + Math.min(c - 10, 5) * 0.08
    : c >= 5 ? 2 + (c - 5) * 0.12
    : c >= 3 ? 1 + (c - 3) * 0.3 : 0;
  const dt = clamp(game.time - flameClock, 0, 0.05);
  flameClock = game.time;
  if (target > flameLevel) flameLevel = Math.min(target, flameLevel + dt * 3);
  else flameLevel = Math.max(target, flameLevel - dt * 9);
  if (game.shots === 0) flameLevel = 0;        // yeni oyun
  return dt;
}

/** Yanarken pota camı genişler; sol kenarı (çarpışma yüzeyi) yerinde kalır. */
function boardShape() {
  const k = clamp(flameLevel, 0, 1);
  const bx = hoop.x + hoop.w / 2 + 14;
  const bw = Math.max(24, Math.min(lerp(24, 82, k), view.W - 8 - bx));
  const sk = 14;
  const top = hoop.y - 120;
  const bottom = hoop.y + 24;
  // (u, v): camın üzerinde 0..1 arası konum
  const at = (u, v) => ({ x: bx + bw * u, y: lerp(top, bottom, v) - sk * u });
  return { bx, bw, at };
}

function quad(at, u0, v0, u1, v1) {
  const p = [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)];
  ctx.beginPath();
  ctx.moveTo(p[0].x, p[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(p[i].x, p[i].y);
  ctx.closePath();
}

/** Saniyede "rate" adet parçacık üretir. */
function emit(key, rate, dt, spawnOne) {
  fire.carry[key] = (fire.carry[key] || 0) + rate * dt;
  while (fire.carry[key] >= 1) {
    fire.carry[key] -= 1;
    spawnOne();
  }
}

function addFlame(pool, x, y, size, rise, life) {
  const tongue = Math.random() < 0.07;         // ara sıra uzun bir alev dili
  pool.push({
    x, y,
    vx: rand(-14, 14),
    vy: rise * rand(0.7, 1.3) * (tongue ? 1.9 : 1),
    size: size * rand(0.75, 1.25) * (tongue ? 1.35 : 1),
    life, max: life, seed: rand(0, 6.28),
  });
}

function stepFire(dt) {
  const L = flameLevel;
  if (L <= 0) {
    fire.back = [];
    fire.front = [];
    fire.smoke = [];
    fire.sparks = [];
    return;
  }

  const { at } = boardShape();
  const size = 7 + L * 2.8;
  const rise = 45 + L * 38;
  const extra = Math.max(0, L - 1);
  const edge = (key, rate, u0, v0, u1, v1, scale) => emit(key, rate, dt, () => {
    const t = Math.random();
    const p = at(lerp(u0, u1, t), lerp(v0, v1, t));
    addFlame(fire.back, p.x, p.y, size * scale, rise * scale, rand(0.3, 0.75));
  });

  // Pota camının çerçevesi
  edge('top', 45 + 38 * L, 0, 0, 1, 0, 1.1);
  edge('left', 12 + 26 * extra, 0, 0, 0, 1, 0.75);
  edge('right', 12 + 26 * extra, 1, 0, 1, 1, 0.85);
  edge('bottom', 30 * extra, 0, 1, 1, 1, 0.65);
  edge('inner', 22 * extra, 0.2, 0.42, 0.82, 0.42, 0.65);

  // Çember: arkada büyük, önde küçük alevler
  const rimPoint = (from) => {
    const a = from + Math.random() * Math.PI;
    return { x: hoop.x + Math.cos(a) * (hoop.w / 2), y: hoop.y + Math.sin(a) * 9 };
  };
  emit('rimBack', 22 * L, dt, () => {
    const p = rimPoint(Math.PI);
    addFlame(fire.back, p.x, p.y, size * 0.85, rise * 0.8, rand(0.3, 0.6));
  });
  emit('rimFront', 30 * L, dt, () => {
    const p = rimPoint(0);
    addFlame(fire.front, p.x, p.y, size * 0.6, rise * 0.45, rand(0.2, 0.45));
  });

  // Top da yanar
  const burning = [ball, ...thrown].filter((b) => !b.scored && !b.missed);
  emit('ball', (35 + 12 * L) * burning.length, dt, () => {
    const b = burning[Math.floor(Math.random() * burning.length)];
    addFlame(fire.back, b.x + rand(-0.8, 0.8) * BALL_R, b.y - rand(-0.1, 0.8) * BALL_R,
      10 + L * 2, 75 + L * 18, rand(0.22, 0.5));
  });

  emit('sparks', 14 * L, dt, () => {
    const p = at(Math.random(), Math.random());
    const life = rand(0.6, 1.3);
    fire.sparks.push({
      x: p.x + rand(-70, 20), y: p.y, vx: rand(-45, 45), vy: rand(60, 170),
      size: rand(1.5, 3.5), life, max: life, seed: rand(0, 6.28),
    });
  });
  emit('smoke', 9 * extra, dt, () => {
    const p = at(Math.random(), 0);
    const life = rand(0.9, 1.5);
    fire.smoke.push({
      x: p.x, y: p.y - 40, vx: rand(-12, 22), vy: rand(50, 90),
      size: rand(30, 52), life, max: life, seed: rand(0, 6.28),
    });
  });

  for (const pool of [fire.back, fire.front, fire.smoke, fire.sparks]) {
    for (const p of pool) {
      p.life -= dt;
      p.x += (p.vx + Math.sin(game.time * 9 + p.seed) * 24) * dt;
      p.y -= p.vy * dt;
      p.vy += 55 * dt;
    }
  }
  fire.back = fire.back.filter((p) => p.life > 0);
  fire.front = fire.front.filter((p) => p.life > 0);
  fire.smoke = fire.smoke.filter((p) => p.life > 0);
  fire.sparks = fire.sparks.filter((p) => p.life > 0);
}

function drawFlames(pool, strength) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const p of pool) {
    const age = 1 - p.life / p.max;
    const sprite = age < 0.2 ? flameSprites.yellow : age < 0.55 ? flameSprites.orange : flameSprites.red;
    const w = p.size * 2 * (1 - age * 0.6);
    const h = w * 1.9;                          // uzun, dil gibi
    ctx.globalAlpha = Math.min(1, (1 - age) * 1.5) * strength * 0.72;
    ctx.drawImage(sprite, p.x - w / 2, p.y - h * 0.667, w, h);
  }
  ctx.restore();
}

/** Yanarken salon hafif kararır, ateş öne çıkar. */
function drawFireDim() {
  if (flameLevel <= 0) return;
  ctx.fillStyle = `rgba(3,4,14,${Math.min(0.5, 0.17 * flameLevel)})`;
  ctx.fillRect(-20, -20, view.W + 40, view.H + 40);
}

/** Yanan pota camı ve arkadaki alevler (top bunların önünden geçer). */
function drawBackFire() {
  stepFire(updateFlameLevel());
  if (flameLevel <= 0) return;

  const L = flameLevel;
  const k = clamp(L, 0, 1);
  const { at } = boardShape();
  const mid = at(0.5, 0.5);

  ctx.save();

  // Kırmızı-turuncu ışık
  const radius = 110 + L * 60;
  const glow = ctx.createRadialGradient(mid.x, mid.y, 10, mid.x, mid.y, radius);
  glow.addColorStop(0, `rgba(255,80,0,${Math.min(0.5, 0.17 * L)})`);
  glow.addColorStop(1, 'rgba(200,20,0,0)');
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = glow;
  ctx.fillRect(mid.x - radius, mid.y - radius, radius * 2, radius * 2);
  ctx.globalCompositeOperation = 'source-over';

  // Duman
  for (const p of fire.smoke) {
    const a = p.life / p.max;
    const w = p.size * (2 - a);
    ctx.globalAlpha = a * 0.7 * k;
    ctx.drawImage(flameSprites.smoke, p.x - w / 2, p.y - w, w, w * 1.5);
  }

  // Kızgın cam
  ctx.globalAlpha = k;
  ctx.lineJoin = 'round';
  const face = ctx.createLinearGradient(0, at(0, 0).y, 0, at(0, 1).y);
  face.addColorStop(0, '#8f1500');
  face.addColorStop(0.55, '#d8360a');
  face.addColorStop(1, '#a51d00');
  ctx.fillStyle = face;
  quad(at, 0, 0, 1, 1);
  ctx.fill();

  ctx.shadowColor = '#ff6a00';
  ctx.shadowBlur = 16 + L * 7;
  for (const [color, width] of [['#ff6a00', 10], ['#ffc21f', 5.5], ['#fff2a0', 2]]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    quad(at, 0, 0, 1, 1);
    ctx.stroke();
  }
  for (const [color, width] of [['#ffb01f', 5], ['#fff2a0', 1.8]]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    quad(at, 0.2, 0.42, 0.82, 0.84);
    ctx.stroke();
  }
  ctx.restore();

  drawFlames(fire.back, k);

  // Kıvılcımlar
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const p of fire.sparks) {
    ctx.globalAlpha = (p.life / p.max) * k;
    ctx.fillStyle = p.life > p.max * 0.5 ? '#ffe27a' : '#ff6a1a';
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
    ctx.fill();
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

  drawFlames(fire.front, clamp(flameLevel, 0, 1) * 0.85);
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
  let vx = -v.dx * POWER;
  let vy = -v.dy * POWER;
  const steps = Math.round(difficulty().guideTime / STEP);
  for (let i = 1; i <= steps; i++) {
    vy += GRAVITY * STEP;
    vx += game.wind * STEP;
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
  for (const b of thrown) drawShadow(b, 1);
  drawShadow(ball, 1);
  for (const b of oldBalls) drawBall(b, Math.max(0, b.alpha), 1);

  // Top izi: mağazadan alınan iz her atışta, klasik iz komboda görünür
  const flying = game.state === 'flying' ? [ball] : thrown;
  if (trailType !== 'klasik' || game.combo >= 3) {
    for (const b of flying) {
      if (!b.scored) trail.push({ x: b.x + rand(-6, 6), y: b.y + rand(-6, 6), life: 0.28 });
    }
  }
  for (const t of trail) {
    const a = t.life / 0.28;
    ctx.fillStyle = trailColor(a);
    ctx.beginPath();
    ctx.arc(t.x, t.y, BALL_R * a, 0, Math.PI * 2);
    ctx.fill();
  }

  for (const b of thrown) drawBall(b, 1, 1);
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
    drawText('GERİ ÇEK VE BIRAK', Math.max(spawn.x + 40, 170), view.floorY + 90, 24, '#fff');
  }

  // Marker when the ball flies above the screen
  for (const b of [ball, ...thrown]) {
    if (b.y >= -BALL_R) continue;
    const x = clamp(b.x, 20, view.W - 20);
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
  drawStatus();
  drawBanner();
}
// =====================================================
//  MAĞAZA: toplar, izler, sahalar
// =====================================================
const shopGroups = {
  ball: {
    title: '🏀 TOPLAR', ownedKey: 'hoopMasterOwnedBalls', selectedKey: 'hoopMasterBall', free: 'normal',
    items: [
      { id: 'normal', name: 'Normal Top', price: 0 },
      { id: 'gold', name: 'Altın Top', price: 100 },
      { id: 'fire', name: 'Ateş Topu', price: 250 },
      { id: 'emerald', name: 'Zümrüt Top', price: 350 },
      { id: 'diamond', name: 'Elmas Top', price: 500 },
      { id: 'galaxy', name: 'Galaksi Top', price: 800 },
    ],
  },
  trail: {
    title: '✨ TOP İZLERİ', ownedKey: 'hoopMasterOwnedTrails', selectedKey: 'hoopMasterTrail', free: 'klasik',
    items: [
      { id: 'klasik', name: 'Klasik İz', price: 0, swatch: 'linear-gradient(90deg,#ffd257,#ff4a12)' },
      { id: 'buz', name: 'Buz İzi', price: 150, swatch: 'linear-gradient(90deg,#d9f6ff,#2a9dff)' },
      { id: 'gokkusagi', name: 'Gökkuşağı İzi', price: 300, swatch: 'conic-gradient(red,orange,yellow,lime,cyan,blue,magenta,red)' },
    ],
  },
  court: {
    title: '🏟️ SAHALAR', ownedKey: 'hoopMasterOwnedCourts', selectedKey: 'hoopMasterCourt', free: 'gece',
    items: [
      { id: 'gece', name: 'Gece Salonu', price: 0, swatch: 'linear-gradient(#17204a 55%,#e2a25c 55%)' },
      { id: 'gunbatimi', name: 'Gün Batımı', price: 200, swatch: 'linear-gradient(#a83a62 55%,#e2a25c 55%)' },
      { id: 'buz', name: 'Karlı Saha', price: 300, swatch: 'linear-gradient(#1f4a73 55%,#d9f1fb 55%)' },
      { id: 'neon', name: 'Neon Saha', price: 400, swatch: 'linear-gradient(#12063a 55%,#ff28aa 55%)' },
    ],
  },
};

const courtThemes = {
  gece: { sky: ['#080c22', '#17204a', '#2b2a5c'], floor: ['#b9713a', '#e2a25c', '#9a5a2c'], key: 'rgba(30,62,150,0.62)' },
  gunbatimi: { sky: ['#2a1350', '#a83a62', '#ff9a4d'], floor: ['#b9713a', '#e2a25c', '#9a5a2c'], key: 'rgba(120,30,90,0.62)' },
  buz: { sky: ['#0a1c33', '#1f4a73', '#5d8fb5'], floor: ['#9cc8dd', '#d9f1fb', '#7fb0c9'], key: 'rgba(30,90,160,0.55)', snow: true },
  neon: { sky: ['#05010f', '#12063a', '#3a0a6e'], floor: ['#1b1446', '#2c2270', '#120d33'], key: 'rgba(255,40,170,0.4)' },
};

let trailType = store.get('hoopMasterTrail', 'klasik');
let courtType = store.get('hoopMasterCourt', 'gece');

function trailColor(a) {
  if (trailType === 'buz') return `rgba(${Math.round(70 + 150 * a)},${Math.round(170 + 75 * a)},255,${a * 0.55})`;
  if (trailType === 'gokkusagi') return `hsla(${Math.round((game.time * 300 + a * 260) % 360)},100%,60%,${a * 0.6})`;
  return `rgba(255,${Math.round(80 + 150 * a)},30,${a * 0.45})`;
}

const ownedSet = (group) => new Set(store.get(group.ownedKey, group.free).split(','));

function applyItem(type, id) {
  if (type === 'ball') ballSprite = makeBallSprite(id);
  if (type === 'trail') trailType = id;
  if (type === 'court') {
    courtType = id;
    drawBackground();
  }
}

function openBallShop() {
  const previous = document.getElementById('ballShopModal');
  const scroll = previous?.querySelector('.shop-panel').scrollTop || 0;
  previous?.remove();
  cancelAim();

  const modal = document.createElement('div');
  modal.id = 'ballShopModal';
  modal.className = 'shop-overlay';

  const card = (type, item) => {
    const group = shopGroups[type];
    const owned = ownedSet(group).has(item.id);
    const selected = store.get(group.selectedKey, group.free) === item.id;
    const preview = type === 'ball'
      ? `<img src="${makeBallSprite(item.id).toDataURL()}" alt="${item.name}">`
      : `<div class="hm-swatch" style="background:${item.swatch}"></div>`;
    return `
      <div class="shop-card ${item.id} ${selected ? 'selected' : ''}">
        <div class="shop-ball">${preview}</div>
        <h3>${item.name}</h3>
        <div class="shop-price">${item.price === 0 ? 'ÜCRETSİZ' : '🪙 ' + item.price}</div>
        <button class="shop-action" data-type="${type}" data-id="${item.id}" ${selected ? 'disabled' : ''}>
          ${selected ? 'SEÇİLİ' : owned ? 'SEÇ' : 'SATIN AL'}
        </button>
      </div>`;
  };

  modal.innerHTML = `
    <div class="shop-panel">
      <div class="shop-header">
        <div>
          <div class="shop-eyebrow">HOOP MASTER</div>
          <h2>MAĞAZA</h2>
        </div>
        <button class="shop-close" id="closeShop">✕</button>
      </div>
      <div class="shop-balance">🪙 <span id="shopCoins">${game.coins}</span> ALTIN</div>
      ${Object.entries(shopGroups).map(([type, group]) => `
        <div class="hm-section">${group.title}</div>
        <div class="shop-grid">${group.items.map((item) => card(type, item)).join('')}</div>
      `).join('')}
    </div>`;

  document.body.appendChild(modal);
  modal.querySelector('.shop-panel').scrollTop = scroll;
  modal.querySelector('#closeShop').onclick = () => modal.remove();
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.remove();
  });

  modal.querySelectorAll('.shop-action').forEach((button) => {
    button.onclick = () => {
      const { type, id } = button.dataset;
      const group = shopGroups[type];
      const item = group.items.find((i) => i.id === id);
      const owned = ownedSet(group);

      if (!owned.has(id)) {
        if (game.coins < item.price) {
          button.textContent = 'ALTIN YETMİYOR';
          return;
        }
        game.coins -= item.price;
        owned.add(id);
        store.set('hoopMasterCoins', game.coins);
        store.set(group.ownedKey, [...owned].join(','));
      }

      store.set(group.selectedKey, id);
      applyItem(type, id);
      updateHud();
      openBallShop();
    };
  });
}

$('shopButton').addEventListener('click', openBallShop);

// =====================================================
//  Kombo yazıları
// =====================================================
const comboTitles = {
  3: 'İYİ GİDİYORSUN!',
  5: 'GÜZEL ATIŞ!',
  10: 'EFSANE BASKETÇİ!',
  15: 'DURDURULAMIYOR!',
  20: 'POTANIN KRALI!',
};

function showBanner(text, sub, color) {
  banners.push({ text, sub, color, life: 0 });
}

function updateBanners(dt) {
  if (!banners.length) return;
  banners[0].life += dt;
  if (banners[0].life > 1.4) banners.shift();
}

function drawBanner() {
  const b = banners[0];
  if (!b) return;
  const y = view.floorY * 0.36;
  const pop = 1 + Math.max(0, 0.22 - b.life) * 2.2;
  ctx.save();
  ctx.globalAlpha = clamp((1.4 - b.life) * 3, 0, 1);
  let size = 58;
  ctx.font = `italic 900 ${size}px system-ui, sans-serif`;
  size *= Math.min(1, (view.W - 50) / ctx.measureText(b.text).width);
  drawText(b.text, view.W / 2, y, size * pop, b.color);
  if (b.sub) drawText(b.sub, view.W / 2, y + 52, 28, '#ffffff');
  ctx.restore();
}

// =====================================================
//  Rüzgâr + süre göstergesi
// =====================================================
function rollWind() {
  if (game.level < 4) {
    game.wind = 0;
    return;
  }
  const max = Math.min(150, 40 + (game.level - 3) * 30);
  game.wind = rand(35, max) * (Math.random() < 0.5 ? -1 : 1);
}

function drawStatus() {
  if (game.state === 'menu') return;
  let y = (view.W > view.H ? 46 : 168) / view.scale;

  if (game.mode === 'time') {
    const left = Math.ceil(game.timeLeft);
    drawText('⏱ ' + left, view.W / 2, y, 52, left <= 10 ? '#ff5b5b' : '#ffffff');
    y += 48;
  }
  if (game.wind) {
    const strength = Math.round(Math.abs(game.wind) / 10);
    const arrows = game.wind > 0 ? '→→' : '←←';
    drawText(`RÜZGÂR ${arrows} ${strength}`, view.W / 2, y, 26, '#8fd3ff');
    y += 34;
  }
  if (game.combo >= 5) drawText('🔥 ALEV MODU 2x ALTIN', view.W / 2, y, 22, '#ffb02e');
}

// =====================================================
//  Görevler: tamamlanınca seviye atlar
// =====================================================
// Her seviyede hedef "goal" kadar, ödül "step" kadar artar
const missions = [
  { id: 'baskets', text: (n) => `${n} basket at`, goal: 10, reward: 20, step: 10 },
  { id: 'combo', text: (n) => `${n} kombo yap`, goal: 5, reward: 25, step: 15 },
  { id: 'swish', text: (n) => `${n} temiz atış yap`, goal: 5, reward: 30, step: 15 },
];

function missionInfo(m, data) {
  const level = data.levels[m.id];
  return { level, goal: m.goal * level, reward: m.reward + m.step * (level - 1) };
}

function loadMissions() {
  let data = null;
  try { data = JSON.parse(store.get('hoopMasterMissions', 'null')); } catch (e) { /* bozuk kayıt */ }
  return data && data.levels ? data
    : { levels: { baskets: 1, combo: 1, swish: 1 }, baskets: 0, combo: 0, swish: 0 };
}

function updateMissions(swish) {
  const data = loadMissions();
  data.baskets++;
  data.combo = Math.max(data.combo, game.combo);
  if (swish) data.swish++;
  for (const m of missions) {
    const { goal, reward } = missionInfo(m, data);
    if (data[m.id] < goal) continue;
    game.coins += reward;
    data.levels[m.id]++;
    data[m.id] = 0;                        // yeni seviye sıfırdan sayılır
    showBanner('GÖREV TAMAM!', `+${reward} altın · Sırada: ${m.text(missionInfo(m, data).goal)}`, '#6ff0a8');
  }
  store.set('hoopMasterMissions', JSON.stringify(data));
  store.set('hoopMasterCoins', game.coins);
}

function openMissions() {
  document.getElementById('missionModal')?.remove();
  const data = loadMissions();
  const modal = document.createElement('div');
  modal.id = 'missionModal';
  modal.className = 'hm-overlay';
  modal.innerHTML = `
    <div class="hm-panel">
      <h2>🎯 GÖREVLER</h2>
      ${missions.map((m) => {
        const { level, goal, reward } = missionInfo(m, data);
        const value = Math.min(data[m.id], goal);
        return `
          <div class="hm-mission">
            <div><b>${m.text(goal)}</b><span>🪙 ${reward}</span></div>
            <div class="hm-bar"><i style="width:${(value / goal) * 100}%"></i></div>
            <small>Seviye ${level} · ${value} / ${goal}</small>
          </div>`;
      }).join('')}
      <button type="button" class="hm-btn">KAPAT</button>
    </div>`;
  document.body.appendChild(modal);
  modal.querySelector('.hm-btn').onclick = () => modal.remove();
}

// =====================================================
//  Menü düğmeleri + Türkçe yazılar
// =====================================================
function goToMenu() {
  game.mode = 'classic';
  game.best = loadBest();
  resetGame();
  game.state = 'menu';
  document.body.classList.add('in-menu');
  $('overScreen').classList.add('hidden');
  $('startScreen').classList.remove('hidden');
}

function makeButton(text, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'hm-btn';
  button.textContent = text;
  button.addEventListener('click', onClick);
  return button;
}

function setupExtrasUI() {
  const style = document.createElement('style');
  style.textContent = `
    .hm-row { display: flex; gap: 8px; margin-top: 16px; }
    .hm-row .hm-btn { flex: 1; margin-top: 0; }
    .hm-btn { width: 100%; margin-top: 16px; padding: 12px 8px; border-radius: 14px;
      border: 1px solid rgba(255,255,255,.22); background: rgba(255,255,255,.1);
      color: #fff; font: 800 14px system-ui, sans-serif; cursor: pointer; }
    .hm-overlay { position: fixed; inset: 0; z-index: 50; display: flex; padding: 16px;
      overflow: auto; background: rgba(5,8,24,.75); }
    .hm-panel { width: min(360px, 100%); margin: auto; padding: 22px; border-radius: 22px;
      background: #18204a; color: #fff; text-align: center; }
    .hm-panel h2 { font-size: 20px; }
    .hm-mission { margin-top: 16px; text-align: left; }
    .hm-mission > div:first-child { display: flex; justify-content: space-between; gap: 8px; }
    .hm-bar { height: 8px; margin: 6px 0 2px; border-radius: 8px; background: rgba(255,255,255,.12); }
    .hm-bar i { display: block; height: 100%; border-radius: 8px; background: #ff8a2a; }
    .hm-swatch { width: 56px; height: 56px; margin: 0 auto; border-radius: 50%; }
    .hm-section { margin: 14px 0 8px; font-weight: 900; text-align: left; }
    .shop-panel { max-height: 90vh; overflow-y: auto; }
    body.in-menu #menuBtn { display: none; }
    @media (max-width: 359px) { .toolbar .icon-btn { width: 36px; height: 36px; } }
  `;
  document.head.appendChild(style);

  // Üstteki ana menü (ev) düğmesi, yeniden başlat düğmesinin yanında
  const restart = $('restartBtn');
  const home = document.createElement('button');
  home.type = 'button';
  home.id = 'menuBtn';
  home.className = restart.className;
  home.title = 'Ana menü';
  home.setAttribute('aria-label', 'Ana menü');
  home.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor"'
    + ' stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    + '<path d="M3 11.5 12 4l9 7.5M6 10v10h12V10M10 20v-6h4v6"/></svg>';
  home.addEventListener('click', () => {
    home.blur();
    goToMenu();
  });
  restart.insertAdjacentElement('beforebegin', home);

  const row = document.createElement('div');
  row.className = 'hm-row';
  row.append(
    makeButton('⏱ 60 SANİYE', () => { game.mode = 'time'; startGame(); }),
    makeButton('🎯 GÖREVLER', openMissions),
  );
  $('playBtn').insertAdjacentElement('afterend', row);
  $('againBtn').insertAdjacentElement('afterend', makeButton('ANA MENÜ', goToMenu));

  // Ekrandaki yazıları Türkçeleştir (öğe yoksa atlanır)
  const label = (id, text) => {
    const el = $(id)?.previousElementSibling;
    if (el) el.textContent = text;
  };
  const caption = (id, text) => {
    const el = $(id)?.nextElementSibling;
    if (el) el.textContent = text;
  };
  const text = (selector, value) => {
    const el = document.querySelector(selector);
    if (el) el.textContent = value;
  };
  label('score', 'PUAN');
  label('best', 'REKOR');
  label('combo', 'KOMBO');
  caption('finalBest', 'Rekor');
  caption('finalCombo', 'En iyi kombo');
  caption('finalAccuracy', 'İsabet');
  text('#playBtn', 'OYNA');
  text('#againBtn', 'TEKRAR OYNA');
  text('#newBest', 'YENİ REKOR!');
  text('#overScreen .final-label', 'PUAN');
  text('#startScreen p', 'Geri çek, nişan al ve bırak.');
  const list = document.querySelector('#startScreen ul');
  if (list) {
    list.innerHTML = '<li><b>3 kaçırma</b> oyunu bitirir</li>'
      + '<li><b>Temiz atış</b> ekstra altın</li>'
      + '<li><b>5 kombo</b> alev modu: 2x altın</li>';
  }
}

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

setupExtrasUI();
document.body.classList.add('in-menu');
$('soundBtn').setAttribute('aria-pressed', String(sound.on));
resize();
ball = newBall();
updateHud();
requestAnimationFrame(frame);
