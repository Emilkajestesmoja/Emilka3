(() => {
  'use strict';

  // --- STAŁE ---
  const WORLD_W = 360, WORLD_H = 640, GROUND_H = 90;
  const TRUNK_W = 84, SEG_H = 40, VISIBLE_SEG = 14;
  const BRANCH_LEN = 70;

  const TARGET_SCORE = 50; // cel: 50 punktów

  // --- MECHANIKA GRY (NIENARUSZONA) ---
  const TIME_DECAY_BASE = 0.26, TIME_DECAY_PER_SCORE = 0.0016;
  const TIME_GAIN_BASE = 0.10, TIME_GAIN_COMBO = 0.012;
  const MAX_COMBO_BONUS = 6, LOW_TIME_WARN = 0.18;
  const SHIFT_SPEED = 700, SAFE_ROWS = 4;

  // --- DOM ---
  const root = document.getElementById('root'), canvas = document.getElementById('game');
  const scoreEl = document.getElementById('score'), timeBarEl = document.getElementById('timeBar');
  const ui = document.getElementById('ui'), playBtn = document.getElementById('playButton');
  const toasts = document.getElementById('toasts');
  const ctx = canvas.getContext('2d');

  // --- STAN GRY ---
  let state = 'ready'; // 'ready' | 'running' | 'over' | 'win'
  let lastT = 0;
  let score = 0, best = Number(localStorage.getItem('timber_best_v2') || 0);
  let timeGauge = 1;
  let playerSide = -1, lastSide = 0, combo = 0;
  let segments = [], shiftY = 0, shake = 0, swing = 0;

  // --- EFEKTY GRAFICZNE ---
  let bgHills = [], clouds = [], chips = [], leaves = [], dusts = [], flyingLogs = [];
  let lowWarnCooldown = 0, audio = null;

  const rand = (a, b) => Math.random() * (b - a) + a;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // --- KLASY EFEKTÓW ---
  class Particle {
    constructor(x, y, vx, vy, life, gravity, color, size) {
      this.x = x; this.y = y; this.vx = vx; this.vy = vy;
      this.life = life; this.maxLife = life; this.gravity = gravity;
      this.color = color; this.size = size; this.rot = rand(0, Math.PI * 2);
    }
    update(dt) { this.life -= dt; this.vy += this.gravity * dt; this.x += this.vx * dt; this.y += this.vy * dt; }
    draw(alpha_mult = 1) {
      const t = clamp(this.life / this.maxLife, 0, 1); if (t <= 0) return;
      ctx.globalAlpha = t * alpha_mult; ctx.fillStyle = this.color;
      ctx.fillRect(this.x - this.size / 2, this.y - this.size / 2, this.size, this.size);
      ctx.globalAlpha = 1;
    }
    get alive() { return this.life > 0; }
  }

  class FlyingLog extends Particle {
    constructor(x, y, branch) {
      super(x, y, rand(70, 120) * -playerSide, rand(-250, -180), 1.2, 800, 'transparent', 0);
      this.branch = branch; this.vr = rand(3, 6) * -playerSide;
    }
    draw() {
      if (!this.alive) return;
      ctx.save(); ctx.translate(this.x, this.y); ctx.rotate(this.rot += this.vr * (1/60));
      drawTrunkSegment(0, 0, this.branch, TRUNK_W, SEG_H); ctx.restore();
    }
  }

  // --- AUDIO ---
  function ensureAudio() { if (!audio) try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} }
  function beep(type = 'chop', vol = 0.06) {
    if (!audio) return;
    const a = audio, o = a.createOscillator(), g = a.createGain(), now = a.currentTime;
    let f1 = 440, f2 = 330, dur = 0.07;

    if (type === 'chop') { f1 = 520; f2 = 380; dur = 0.06; }
    if (type === 'warn') { f1 = 740; f2 = 720; dur = 0.05; vol = 0.05; }
    if (type === 'dead') { f1 = 200; f2 = 120; dur = 0.18; vol = 0.07; }
    if (type === 'win')  { f1 = 880; f2 = 990; dur = 0.22; vol = 0.08; }

    o.type = (type === 'dead') ? 'square' : (type === 'win' ? 'sine' : 'triangle');
    o.frequency.setValueAtTime(f1, now); o.frequency.exponentialRampToValueAtTime(f2, now + dur);
    g.gain.setValueAtTime(vol, now); g.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.04);
    o.connect(g).connect(a.destination); o.start(now); o.stop(now + dur + 0.05);
  }

  // --- RYSOWANIE ŚWIATA ---
  function drawSky() {
    const sky = ctx.createLinearGradient(0, 0, 0, WORLD_H);
    sky.addColorStop(0, '#bde0fe'); sky.addColorStop(1, '#a2d2ff');
    ctx.fillStyle = sky; ctx.fillRect(0, 0, WORLD_W, WORLD_H);

    ctx.fillStyle = 'rgba(255, 245, 200, 0.8)';
    ctx.beginPath(); ctx.arc(WORLD_W * 0.8, WORLD_H * 0.15, 25, 0, Math.PI * 2); ctx.fill();

    clouds.forEach(c => {
      c.x += c.v * (1/60);
      if (c.x > WORLD_W + 40) c.x = -80;
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.beginPath();
      c.parts.forEach(p => ctx.arc(c.x + p.x, c.y + p.y, p.r, 0, Math.PI * 2));
      ctx.fill();
    });
  }

  function drawHills() {
    bgHills.forEach((layer) => {
      ctx.fillStyle = layer.color;
      ctx.beginPath(); ctx.moveTo(-5, WORLD_H);
      for (let j = 0; j < layer.points.length; j++) ctx.lineTo(layer.points[j].x, layer.points[j].y);
      ctx.lineTo(WORLD_W + 5, WORLD_H); ctx.closePath(); ctx.fill();
    });
  }

  function drawGround() {
    const gy = WORLD_H - GROUND_H;
    const g = ctx.createLinearGradient(0, gy, 0, WORLD_H);
    g.addColorStop(0, '#80b918'); g.addColorStop(1, '#55a630');
    ctx.fillStyle = g; ctx.fillRect(0, gy, WORLD_H, GROUND_H);
    ctx.fillStyle = 'rgba(0,0,0,0.18)'; ctx.fillRect(0, gy, WORLD_W, 3);

    for (let i = 0; i < 20; i++) {
      const x = (i * 37) % WORLD_W;
      const y = gy + 5 + (i * 13) % 10;
      ctx.fillStyle = '#9cce2b';
      ctx.beginPath(); ctx.moveTo(x-3, y); ctx.lineTo(x, y-6); ctx.lineTo(x+3, y); ctx.fill();
    }
  }

  function drawTrunkSegment(x, y, branch, w, h) {
    const grad = ctx.createLinearGradient(x, y, x + w, y);
    grad.addColorStop(0, '#a56b3f'); grad.addColorStop(0.5, '#d49a6a'); grad.addColorStop(1, '#a56b3f');
    ctx.fillStyle = grad; ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(0,0,0,0.1)'; ctx.fillRect(x, y, w, 1); ctx.fillRect(x, y + h - 1, w, 1);

    for(let i = 0; i < 3; i++) {
      ctx.fillStyle = 'rgba(0,0,0,0.08)';
      ctx.beginPath(); ctx.ellipse(x + w/2 + (i-1)*15, y + h/2, 2, h*0.4, 0, 0, Math.PI*2); ctx.fill();
    }
    if (branch !== 0) {
      const bh = h * 0.6; const by = y + h * 0.2; const bw = 70;
      const bx = branch < 0 ? (x - bw) : (x + w);
      ctx.fillStyle = '#96603a'; ctx.fillRect(bx, by, bw, bh);
      ctx.fillStyle = '#6f4523'; ctx.fillRect(bx + (branch < 0 ? bw - 2 : 0), by, 2, bh);
    }
  }

  function drawTrunk() {
    const center = WORLD_W / 2; const baseY = WORLD_H - GROUND_H;
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    ctx.beginPath(); ctx.ellipse(center, baseY, TRUNK_W * 0.6, 10, 0, 0, Math.PI * 2); ctx.fill();

    for (let i = 0; i < segments.length; i++) {
      const segY = baseY - i * SEG_H + shiftY;
      if (segY > WORLD_H || segY < -SEG_H) continue;
      drawTrunkSegment(center - TRUNK_W / 2, segY - SEG_H, segments[i].branch, TRUNK_W, SEG_H);
    }
  }

  function drawPlayer() {
    const center = WORLD_W/2, baseY = WORLD_H - GROUND_H;
    const swingRatio = clamp(swing, 0, 1);
    const squash = Math.sin(swingRatio * Math.PI) * 4;
    const px = center + (playerSide < 0 ? -(TRUNK_W/2 + 28) : (TRUNK_W/2 + 28));
    const py = baseY - SEG_H/2 - squash / 2;

    ctx.save();
    ctx.translate(px, py); ctx.scale(playerSide, 1);

    const bodyH = 28 + squash;
    ctx.fillStyle = '#d90429'; ctx.fillRect(-10, -bodyH/2, 20, bodyH);
    ctx.fillStyle = '#2b2d42'; for(let i=-1; i<=1; i+=2) ctx.fillRect(-10, -bodyH/2 + bodyH/2 + i*4, 20, 2);
    ctx.fillRect(-2, -bodyH/2, 4, bodyH);

    ctx.fillStyle = '#ffc971'; ctx.beginPath(); ctx.arc(0, -22, 9, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = '#432818'; ctx.beginPath(); ctx.arc(0, -18, 7, 0, Math.PI); ctx.fill();
    ctx.fillStyle = 'black'; ctx.beginPath(); ctx.arc(5, -23, 1.5, 0, Math.PI*2); ctx.fill();

    const angle = Math.sin(swingRatio * Math.PI) * 1.2;
    ctx.save(); ctx.translate(10, -10); ctx.rotate(-angle);
    ctx.fillStyle = '#8d5524'; ctx.fillRect(-2, -2, 28, 4);
    ctx.fillStyle = '#ced4da'; ctx.fillRect(24, -8, 10, 16);
    ctx.fillStyle = '#adb5bd'; ctx.fillRect(24, -1, 10, 2);
    ctx.restore();

    ctx.restore();
  }

  function drawGrave() {
    const cx = WORLD_W/2, cy = WORLD_H - GROUND_H - 80;
    ctx.fillStyle = '#6c757d';
    ctx.beginPath();
    ctx.moveTo(cx-40, cy+50); ctx.lineTo(cx-40, cy-20);
    ctx.arc(cx, cy-20, 40, Math.PI, 0);
    ctx.lineTo(cx+40, cy+50); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#495057'; ctx.fillRect(cx-45, cy+50, 90, 8);

    ctx.fillStyle = 'white'; ctx.textAlign = 'center';
    ctx.font = 'bold 16px monospace'; ctx.fillText('R.I.P.', cx, cy - 10);
    ctx.font = 'bold 32px monospace'; ctx.fillText(score, cx, cy + 25);
  }

  // --- INICJALIZACJA ---
  function initGraphics() {
    clouds = [];
    for(let i=0; i<4; i++) {
      let c = { x: rand(0, WORLD_W), y: rand(WORLD_H*0.1, WORLD_H*0.3), v: rand(5,15), parts:[] };
      for(let j=0; j<5; j++) c.parts.push({x:j*15, y:rand(-5,5), r:rand(8,15)});
      clouds.push(c);
    }
    bgHills = [];
    ['#6a994e', '#386641'].forEach((color, i) => {
      let layer = { color, points: [] };
      const startY = WORLD_H - GROUND_H - 120 + i * 50;
      for (let x = 0; x <= WORLD_W + 10; x += 30) layer.points.push({ x, y: startY + Math.sin(x * 0.05 + i) * 20 });
      bgHills.push(layer);
    });
    leaves = []; for (let i = 0; i < 20; i++) leaves.push({ x: rand(0, WORLD_W), y: rand(0, WORLD_H), phase: rand(0, 5), speed: rand(10, 20) });
  }

  // --- GŁÓWNA LOGIKA ---
  function resetGame() {
    score = 0; timeGauge = 1; playerSide = -1; lastSide = 0; combo = 0;
    shiftY = 0; shake = 0; swing = 0;
    chips = []; dusts = []; flyingLogs = []; lowWarnCooldown = 0;
    scoreEl.textContent = '0';
    timeBarEl.style.transform = 'scaleX(1)';
    timeBarEl.style.background = 'linear-gradient(90deg, #56f27b, #2f80ed)';
    segments = [];
    for (let i=0;i<VISIBLE_SEG;i++) segments.push({ branch: (i < SAFE_ROWS) ? 0 : nextBranch(0) });
  }

  function startGame() {
    ensureAudio(); resetGame();
    ui.classList.remove('show');
    state = 'running';
  }

  function winGame() {
    state = 'win';
    ui.classList.add('show');
    ui.querySelector('.panel').innerHTML = `
      <h1>WYGRANA!</h1>
      <p>Osiągnęłaś/osiągnąłeś 50 punktów.</p>
      <p class="controls-info">Za chwilę przejdziesz dalej...</p>
    `;
    beep('win', 0.08);
    setTimeout(() => {
      window.location.href = 'https://emilkajestesmoja.github.io/Emilka4/';
    }, 1400);
  }

  function endGame() {
    state = 'over';
    best = Math.max(best, score);
    localStorage.setItem('timber_best_v2', String(best));
    setTimeout(() => {
      ui.classList.add('show');
      ui.querySelector('.panel').innerHTML = `
        <h1>Koniec gry!</h1>
        <p>Twój rekord: <b>${best}</b></p>
        <div class="buttons"><button id="playButton" class="primary">Zagraj jeszcze raz</button></div>`;
      ui.querySelector('#playButton').addEventListener('click', startGame);
    }, 400);
  }

  function nextBranch(sideBias = 0) {
    const pNone = clamp(0.58 - score * 0.004, 0.20, 0.70);
    if (Math.random() < pNone) return 0;
    if (sideBias !== 0 && Math.random() < 0.6) return -sideBias;
    return Math.random() < 0.5 ? -1 : 1;
  }

  function chop(side) {
    ensureAudio();
    if (state === 'ready') return startGame();
    if (state !== 'running') return;

    playerSide = side; swing = 1; shake = 0.5;

    const centerX = WORLD_W / 2, baseY = WORLD_H - GROUND_H - SEG_H / 2;
    for (let i = 0; i < 8; i++) chips.push(new Particle(centerX + (TRUNK_W/2)*side, baseY, rand(160,260)*side, rand(-220,-120), rand(0.5,0.8), 900, '#d49a6a', rand(2,4)));
    for (let i = 0; i < 5; i++) dusts.push(new Particle(centerX + (TRUNK_W/2-10)*side, baseY, rand(20,40)*side, rand(-50,50), rand(0.3,0.5), 100, 'rgba(212,154,106,0.5)', rand(3,6)));

    const choppedSeg = segments.shift();
    flyingLogs.push(new FlyingLog(centerX, WORLD_H-GROUND_H-SEG_H/2, choppedSeg.branch));
    shiftY -= SEG_H;

    if (segments[0] && segments[0].branch === side) { beep('dead', 0.08); return endGame(); }

    segments.push({ branch: nextBranch(segments[segments.length-1]?.branch || 0) });
    score++;
    scoreEl.textContent = String(score);
    combo = (lastSide !== 0 && lastSide !== side) ? Math.min(MAX_COMBO_BONUS, combo + 1) : 0;
    lastSide = side;
    timeGauge = clamp(timeGauge + TIME_GAIN_BASE + combo * TIME_GAIN_COMBO, 0, 1);
    beep('chop', 0.06);

    if (score >= TARGET_SCORE) {
      winGame();
      return;
    }
  }

  // --- PĘTLA I OBSŁUGA ---
  function update(dt) {
    [...chips, ...dusts, ...flyingLogs].forEach(p => p.update(dt));
    chips = chips.filter(p => p.alive); dusts = dusts.filter(p => p.alive); flyingLogs = flyingLogs.filter(p => p.alive);

    if (state === 'running') {
      const decay = TIME_DECAY_BASE + TIME_DECAY_PER_SCORE * score;
      timeGauge = clamp(timeGauge - decay * dt, 0, 1);
      if (timeGauge <= 0) { beep('dead', 0.08); endGame(); }
      else if (timeGauge < LOW_TIME_WARN) {
        timeBarEl.style.background = 'linear-gradient(90deg, #ff7b7b, #ff3838)';
        if (lowWarnCooldown <= 0) { beep('warn'); lowWarnCooldown = 0.4; }
      } else {
        timeBarEl.style.background = 'linear-gradient(90deg, #56f27b, #2f80ed)';
      }
      if (lowWarnCooldown > 0) lowWarnCooldown -= dt;
    }
    if (shiftY < 0) shiftY = Math.min(0, shiftY + SHIFT_SPEED * dt);
    if (shake > 0) shake = Math.max(0, shake - 2 * dt);
    if (swing > 0) swing = Math.max(0, swing - 8 * dt);
    timeBarEl.style.transform = `scaleX(${timeGauge.toFixed(3)})`;
  }

  function render() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const s = canvas.width / WORLD_W;
    ctx.setTransform(s, 0, 0, s, 0, 0);

    ctx.clearRect(0,0,WORLD_W,WORLD_H);
    const dx = (Math.random()*2-1) * 2 * shake;
    const dy = (Math.random()*2-1) * 2 * shake;
    ctx.translate(dx, dy);

    drawSky();
    drawHills();
    leaves.forEach(l => {
      l.y += l.speed*(1/60); l.x += Math.sin(l.y*0.1 + l.phase);
      if (l.y > WORLD_H) l.y = -10;
      ctx.fillStyle = '#9cce2b';
      ctx.beginPath(); ctx.ellipse(l.x, l.y, 2, 3, l.x*0.1, 0, Math.PI*2); ctx.fill();
    });
    drawGround();
    flyingLogs.forEach(p => p.draw());
    drawTrunk();
    dusts.forEach(p => p.draw(0.5));
    chips.forEach(p => p.draw());
    if(state !== 'over') drawPlayer();
    if(state === 'over') drawGrave();
  }

  function loop(t) {
    const dt = Math.min(0.033, ((t - (lastT || t)) / 1000));
    lastT = t;
    update(dt);
    render();
    requestAnimationFrame(loop);
  }

  function init() {
    canvas.width = root.clientWidth; canvas.height = root.clientHeight;
    resetGame();
    initGraphics();
    ui.classList.add('show');
    requestAnimationFrame(loop);
  }

  // Sterowanie
  const onKey = (e) => {
    if (e.repeat) return;
    if (e.code === 'KeyR') { if (state !== 'running') startGame(); return; }
    if (state === 'ready' || state === 'running') {
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') chop(-1);
      else if (e.code === 'ArrowRight' || e.code === 'KeyD') chop(1);
      else if (e.code === 'Space') chop(playerSide * -1 || -1);
    }
  };
  const onPointer = (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX ?? (e.touches && e.touches[0]?.clientX);
    if (x == null || state === 'over' || state === 'win') return;
    chop((x - rect.left) < rect.width / 2 ? -1 : 1);
  };

  window.addEventListener('keydown', onKey);
  window.addEventListener('pointerdown', onPointer, { passive: true });
  playBtn.addEventListener('click', startGame);

  init();
})();