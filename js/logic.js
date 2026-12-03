import Reveal from 'reveal.js';
import RevealNotes from 'reveal.js/plugin/notes';

import 'reveal.js/reset.css';
import 'reveal.js/reveal.css';
import 'reveal.js/theme/black.css';

import '../css/style.css';

// ============================================================================
// 1. КОНФИГУРАЦИЯ И УТИЛИТЫ
// ============================================================================
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const pad2 = (n) => String(n).padStart(2, '0');
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

const THEME_PALETTE = [
  { hue: 46, hex: '#facc15' },  // Янтарно-жёлтый
  { hue: 348, hex: '#f43f5e' }, // Кораллово-красный
  { hue: 199, hex: '#38bdf8' }, // Электрический синий
];

const CARD_SELECTOR =
  '.glass-card, .mini-card, .ir-step, .chain-node, .summary-item, .pyramid-layer, .agenda-item';

// ============================================================================
// 2. СИНТЕЗАТОР ЗВУКА (WEB AUDIO API)
// ============================================================================
class SoundEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.enabled = true;
    this.lastTick = 0;
  }

  unlock() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.85;
        const comp = this.ctx.createDynamicsCompressor();
        this.master.connect(comp);
        comp.connect(this.ctx.destination);
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  _ready() {
    if (!this.enabled) return false;
    this.unlock();
    return Boolean(this.ctx);
  }

  tone({ f = 440, to = f, type = 'triangle', d = 0.11, v = 0.045, delay = 0 } = {}) {
    if (!this._ready()) return;
    const c = this.ctx;
    const t = c.currentTime + delay;
    const osc = c.createOscillator();
    const gain = c.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(f, t);
    if (to !== f) osc.frequency.exponentialRampToValueAtTime(to, t + d);

    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(v, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + d);

    osc.connect(gain);
    gain.connect(this.master);
    osc.start(t);
    osc.stop(t + d + 0.02);
  }

  noise({ d = 0.24, from = 320, to = 2400, v = 0.04 } = {}) {
    if (!this._ready()) return;
    const c = this.ctx;
    const t = c.currentTime;
    const len = Math.floor(c.sampleRate * d);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

    const src = c.createBufferSource();
    src.buffer = buf;

    const filter = c.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.4;
    filter.frequency.setValueAtTime(from, t);
    filter.frequency.exponentialRampToValueAtTime(to, t + d);

    const gain = c.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(v, t + d * 0.28);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + d);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    src.start(t);
  }

  slide(dir = 'next') {
    const forward = dir !== 'prev';
    this.noise({ d: 0.24, from: forward ? 360 : 2500, to: forward ? 2500 : 360, v: 0.042 });
    this.tone({ f: forward ? 320 : 520, to: forward ? 560 : 320, d: 0.13, v: 0.032 });
  }

  fragment() {
    this.tone({ f: 640, to: 880, type: 'triangle', d: 0.08, v: 0.032 });
    this.tone({ f: 1280, type: 'sine', d: 0.1, v: 0.016, delay: 0.04 });
  }

  hide() {
    this.tone({ f: 840, to: 500, type: 'triangle', d: 0.08, v: 0.028 });
  }

  click() {
    this.tone({ f: 540, to: 300, type: 'square', d: 0.06, v: 0.025 });
  }

  tick() {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return;
    const now = performance.now();
    if (now - this.lastTick < 65) return;
    this.lastTick = now;
    this.tone({ f: 1850, type: 'sine', d: 0.03, v: 0.01 });
  }

  correct() {
    [523.25, 659.25, 783.99].forEach((f, idx) =>
      this.tone({ f, type: 'triangle', d: 0.16, v: 0.045, delay: idx * 0.065 })
    );
  }

  wrong() {
    this.tone({ f: 190, to: 105, type: 'sawtooth', d: 0.26, v: 0.032 });
  }

  win() {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) =>
      this.tone({ f, type: 'triangle', d: 0.28, v: 0.045, delay: idx * 0.085 })
    );
  }

  toggle() {
    this.enabled = !this.enabled;
    return this.enabled;
  }
}

// ============================================================================
// 3. ФОНОВАЯ ГЕОМЕТРИЧЕСКАЯ СЕТКА И ЧАСТИЦЫ-ИСКРЫ (CANVAS)
// ============================================================================
class BackdropFX {
  constructor() {
    this.hue = 46;
    this.targetHue = 46;
    this.mouse = { x: -9999, y: -9999 };
    this.sparks = [];
    this.topCtx = null;
    this.topRaf = 0;
  }

  setSlideHue(slideIndex) {
    const paletteItem = THEME_PALETTE[slideIndex % THEME_PALETTE.length];
    this.targetHue = paletteItem.hue;
    document.documentElement.style.setProperty('--hue', this.targetHue);
  }

  initBackgroundCanvas() {
    if (reduceMotion) return;
    const canvas = document.createElement('canvas');
    canvas.id = 'fx-canvas';
    document.body.prepend(canvas);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let w = 0;
    let h = 0;
    let nodes = [];
    let packets = [];
    let raf = 0;

    const drawLine = (x1, y1, x2, y2) => {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const count = Math.min(72, Math.round((w * h) / 20000));
      nodes = Array.from({ length: count }, (_, idx) => ({
        x: Math.random() * w,
        y: Math.random() * h,
        vx: (Math.random() - 0.5) * 0.26,
        vy: (Math.random() - 0.5) * 0.26,
        size: Math.random() * 2.4 + 1.8,
        hueOffset: [0, 302, 153][idx % 3], // янтарный / коралловый / синий сдвиг
      }));
      packets = [];
    };

    const frame = () => {
      this.hue += (this.targetHue - this.hue) * 0.04;
      ctx.clearRect(0, 0, w, h);
      ctx.lineWidth = 1;
      const linkDist = 145;

      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        const mdx = this.mouse.x - a.x;
        const mdy = this.mouse.y - a.y;
        const md = Math.hypot(mdx, mdy);

        if (md < 185) {
          a.vx += mdx * 0.000012;
          a.vy += mdy * 0.000012;
        }
        if (Math.hypot(a.vx, a.vy) > 0.52) {
          a.vx *= 0.96;
          a.vy *= 0.96;
        }

        a.x += a.vx;
        a.y += a.vy;
        if (a.x < 0 || a.x > w) a.vx *= -1;
        if (a.y < 0 || a.y > h) a.vy *= -1;

        const col = (this.hue + a.hueOffset) % 360;
        ctx.fillStyle = `hsla(${col}, 92%, 62%, 0.65)`;
        // Бруталистские квадратные узлы вместо точек
        ctx.fillRect(a.x - a.size / 2, a.y - a.size / 2, a.size, a.size);

        if (md < 155) {
          ctx.strokeStyle = `hsla(${this.hue}, 95%, 64%, ${(1 - md / 155) * 0.42})`;
          drawLine(a.x, a.y, this.mouse.x, this.mouse.y);
        }

        for (let k = i + 1; k < nodes.length; k++) {
          const b = nodes[k];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d < linkDist) {
            ctx.strokeStyle = `hsla(${col}, 88%, 58%, ${(1 - d / linkDist) * 0.2})`;
            drawLine(a.x, a.y, b.x, b.y);
          }
        }
      }

      // Импульсы данных, бегущие по граням
      for (let n = 0; n < 3 && packets.length < 6; n++) {
        const a = (Math.random() * nodes.length) | 0;
        const b = (Math.random() * nodes.length) | 0;
        if (
          a !== b &&
          Math.random() < 0.05 &&
          Math.hypot(nodes[a].x - nodes[b].x, nodes[a].y - nodes[b].y) < linkDist
        ) {
          packets.push({ a, b, t: 0 });
        }
      }

      packets = packets.filter((p) => p.t < 1 && nodes[p.a] && nodes[p.b]);
      for (const p of packets) {
        p.t += 0.024;
        const A = nodes[p.a];
        const B = nodes[p.b];
        const x = A.x + (B.x - A.x) * p.t;
        const y = A.y + (B.y - A.y) * p.t;
        ctx.fillStyle = `hsla(${this.hue}, 100%, 66%, 0.95)`;
        ctx.fillRect(x - 2.5, y - 2.5, 5, 5);
      }

      raf = requestAnimationFrame(frame);
    };

    resize();
    window.addEventListener('resize', resize);
    window.addEventListener(
      'pointermove',
      (e) => {
        this.mouse.x = e.clientX;
        this.mouse.y = e.clientY;
      },
      { passive: true }
    );
    document.addEventListener('pointerleave', () => {
      this.mouse.x = -9999;
      this.mouse.y = -9999;
    });
    document.addEventListener('visibilitychange', () => {
      cancelAnimationFrame(raf);
      if (!document.hidden) raf = requestAnimationFrame(frame);
    });
    raf = requestAnimationFrame(frame);
  }

  burst(x, y, count = 42, power = 5.5, hues = [46, 348, 199]) {
    if (reduceMotion) return;
    if (!this.topCtx) {
      const cv = document.createElement('canvas');
      cv.id = 'fx-top';
      cv.width = window.innerWidth;
      cv.height = window.innerHeight;
      document.body.appendChild(cv);
      window.addEventListener('resize', () => {
        cv.width = window.innerWidth;
        cv.height = window.innerHeight;
      });
      this.topCtx = cv.getContext('2d');
    }

    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = Math.random() * power + 1.2;
      this.sparks.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 2.1,
        life: 1,
        size: Math.random() * 4 + 2.5,
        h: hues[(Math.random() * hues.length) | 0],
      });
    }

    if (!this.topRaf) {
      const renderSparks = () => {
        const c = this.topCtx.canvas;
        this.topCtx.clearRect(0, 0, c.width, c.height);
        for (let i = this.sparks.length - 1; i >= 0; i--) {
          const p = this.sparks[i];
          p.vy += 0.13;
          p.x += p.vx;
          p.y += p.vy;
          p.life -= 0.017;
          if (p.life <= 0) {
            this.sparks.splice(i, 1);
            continue;
          }
          this.topCtx.fillStyle = `hsla(${p.h}, 95%, 60%, ${p.life})`;
          this.topCtx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
        }
        this.topRaf = this.sparks.length ? requestAnimationFrame(renderSparks) : 0;
        if (!this.topRaf) this.topCtx.clearRect(0, 0, c.width, c.height);
      };
      this.topRaf = requestAnimationFrame(renderSparks);
    }
  }
}

// ============================================================================
// 4. ИНТЕРАКТИВ КАРТОЧЕК: SPOTLIGHT, 3D-TILT И SCRAMBLE-ТЕКСТ
// ============================================================================
function initCardInteractions(sfx) {
  let activeCard = null;

  document.addEventListener(
    'pointermove',
    (e) => {
      const card = e.target.closest?.(CARD_SELECTOR);
      if (activeCard && activeCard !== card) {
        activeCard.style.removeProperty('transform');
      }
      activeCard = card || null;
      if (!card) return;

      const r = card.getBoundingClientRect();
      const sx = card.offsetWidth / (r.width || 1);
      const sy = card.offsetHeight / (r.height || 1);
      const lx = (e.clientX - r.left) * sx;
      const ly = (e.clientY - r.top) * sy;

      card.style.setProperty('--mx', `${lx}px`);
      card.style.setProperty('--my', `${ly}px`);

      // Мягкий 3D-наклон для крупных карточек
      if (!reduceMotion && card.matches('.glass-card, .ir-step')) {
        const nx = (e.clientX - r.left) / (r.width || 1) - 0.5;
        const ny = (e.clientY - r.top) / (r.height || 1) - 0.5;
        const rx = clamp(-ny * 5, -4, 4);
        const ry = clamp(nx * 6, -5, 5);
        card.style.transform = `perspective(900px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
      }
    },
    { passive: true }
  );

  let lastHovered = null;
  document.addEventListener(
    'pointerover',
    (e) => {
      const card = e.target.closest?.(CARD_SELECTOR);
      if (card && card !== lastHovered) sfx.tick();
      lastHovered = card || null;
    },
    { passive: true }
  );

  document.addEventListener('click', (e) => {
    if (e.target.closest?.('.agenda-item')) sfx.click();
  });
}

function scrambleText(el) {
  if (reduceMotion || !el) return;
  const original = el.dataset.orig ?? (el.dataset.orig = el.textContent);
  const glyphs = '01§#@/[]<>%&*';
  const t0 = performance.now();
  const duration = 560;

  (function step(now) {
    const progress = Math.min((now - t0) / duration, 1);
    let out = '';
    for (let i = 0; i < original.length; i++) {
      out +=
        original[i] === ' ' || i < original.length * progress
          ? original[i]
          : glyphs[(Math.random() * glyphs.length) | 0];
    }
    el.textContent = progress < 1 ? out : original;
    if (progress < 1) requestAnimationFrame(step);
  })(t0);
}

// ============================================================================
// 5. МЕХАНИКИ СЛАЙДОВ: СЧЁТЧИКИ, ТАЙМЕР, КАЛЬКУЛЯТОР И КВИЗ
// ============================================================================
function initCounters(deck) {
  if (location.search.includes('print-pdf')) return;
  document.querySelectorAll('.count').forEach((el) => {
    el.dataset.to = el.textContent.trim();
    el.textContent = '0';
  });

  const runCounter = (el) => {
    if (el.dataset.done) return;
    el.dataset.done = '1';
    const target = Number(el.dataset.to);
    if (reduceMotion) {
      el.textContent = target;
      return;
    }
    const t0 = performance.now();
    const duration = 1050;
    (function step(now) {
      const k = Math.min((now - t0) / duration, 1);
      el.textContent = Math.round(target * (1 - Math.pow(1 - k, 3)));
      if (k < 1) requestAnimationFrame(step);
    })(t0);
  };

  deck.on('fragmentshown', (e) => e.fragment.querySelectorAll('.count').forEach(runCounter));
}

function initTimer(deck, sfx) {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'timer-chip';
  chip.textContent = '00:00';
  chip.title = 'Таймер выступления: клик — сброс, T — скрыть';
  document.body.appendChild(chip);

  let startedAt = null;
  setInterval(() => {
    if (startedAt === null) return;
    const sec = Math.floor((Date.now() - startedAt) / 1000);
    chip.textContent = `${pad2(Math.floor(sec / 60))}:${pad2(sec % 60)}`;
  }, 500);

  deck.on('slidechanged', () => {
    if (startedAt === null) startedAt = Date.now();
  });

  chip.addEventListener('click', (e) => {
    e.stopPropagation();
    startedAt = Date.now();
    chip.textContent = '00:00';
    sfx.click();
  });

  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyT' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      chip.classList.toggle('is-hidden');
    }
  });
}

function initRiskCalculator(sfx) {
  const pInput = document.getElementById('r-p');
  if (!pInput) return;

  const iInput = document.getElementById('r-i');
  const resultBox = document.querySelector('.calc-result');
  const byId = (id) => document.getElementById(id);

  const levels = [
    [4, 'Низкий', 'lvl-low', 'Минимальный риск: соблюдать регламенты, NDA и фиксировать разрешения.'],
    [9, 'Средний', 'lvl-mid', 'Умеренный риск: усилить контроль доступа, аудит прав и логирование.'],
    [16, 'Высокий', 'lvl-high', 'Высокий риск: требуется правовая оценка, изоляция и срочные меры защиты.'],
    [25, 'Критический', 'lvl-crit', 'Критический уровень: высокая вероятность тяжкого вреда и уголовной квалификации.'],
  ];

  const update = (withSound) => {
    const pv = Number(pInput.value);
    const iv = Number(iInput.value);
    const score = pv * iv;
    const [_, label, cls, advice] = levels.find(([max]) => score <= max);

    byId('r-p-val').textContent = pv;
    byId('r-i-val').textContent = iv;
    resultBox.className = `glass-card calc-result ${cls}`;
    byId('r-score').textContent = score;
    byId('r-level').textContent = label;
    byId('r-strat').textContent = advice;
    byId('r-meter').style.width = `${(score / 25) * 100}%`;

    if (withSound) {
      sfx.tone({ f: 280 + score * 26, type: 'triangle', d: 0.08, v: 0.036 });
    }
  };

  [pInput, iInput].forEach((slider) => {
    slider.addEventListener('input', () => update(true));
    slider.addEventListener('pointerup', () => slider.blur());
  });

  document.querySelectorAll('.preset[data-p]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      pInput.value = btn.dataset.p;
      iInput.value = btn.dataset.i;
      update(false);
      sfx.click();
      btn.blur();
    });
  });

  update(false);
}

function initQuiz(sfx, fx) {
  const root = document.getElementById('quiz');
  if (!root) return;

  const questions = [
    {
      q: 'Что является обязательным условием для оценки доступа к системе как неправомерного?',
      o: [
        'Наличие сложных паролей на сервере',
        'Отсутствие законных оснований или согласия правообладателя',
        'Использование операционной системы Linux',
      ],
      a: 1,
      e: 'Ключевой критерий — противоправность действий и отсутствие прав или разрешения владельца.',
    },
    {
      q: 'Что фиксирует цепочка сохранности (Chain of Custody) в форензике?',
      o: [
        'Хронологию изъятия, хранения и исследования цифровых носителей',
        'Только скорость интернет-соединения в офисе',
        'Список установленных пользовательских программ',
      ],
      a: 0,
      e: 'Непрерывная фиксация обращений с носителями подтверждает целостность и допустимость доказательств.',
    },
    {
      q: 'Что усиливает квалификацию и ответственность по многим составам?',
      o: [
        'Работа на собственном изолированном стенде',
        'Действия группой лиц или причинение тяжких последствий',
        'Использование контрастной темы оформления',
      ],
      a: 1,
      e: 'Групповой сговор, служебное положение и тяжкий вред существенно повышают общественную опасность.',
    },
    {
      q: 'Какой принцип означает, что преступность деяния определяется только законом?',
      o: ['Принцип законности', 'Принцип оперативности', 'Принцип анонимности'],
      a: 0,
      e: 'Принцип законности исключает произвольное применение уголовной ответственности по аналогии.',
    },
  ];

  let idx = 0;
  let score = 0;
  let locked = false;

  const render = () => {
    if (idx >= questions.length) {
      const verdict =
        score === questions.length
          ? 'Отлично — ты полностью готов к защите и вопросам!'
          : score >= 2
          ? 'Хороший результат — осталось освежить пару деталей.'
          : 'Рекомендуем ещё раз пробежаться по ключевым слайдам.';

      root.innerHTML = `
        <span class="mono-tag">ИТОГ ПРОВЕРКИ</span>
        <div class="quiz-q">${score} из ${questions.length}</div>
        <p>${verdict}</p>
        <div class="quiz-foot">
          <span></span>
          <button type="button" class="preset quiz-next" id="quiz-again">Пройти заново</button>
        </div>
      `;

      if (score === questions.length) {
        sfx.win();
        [0.25, 0.5, 0.75].forEach((ratio, k) =>
          setTimeout(() => fx.burst(window.innerWidth * ratio, window.innerHeight * 0.4, 65, 7.5), k * 210)
        );
      }
      return;
    }

    const current = questions[idx];
    locked = false;
    root.innerHTML = `
      <span class="mono-tag">ВОПРОС ${idx + 1} / ${questions.length}</span>
      <div class="quiz-q">${current.q}</div>
      <div class="quiz-opts">
        ${current.o.map((opt, k) => `<button type="button" class="quiz-opt" data-k="${k}">${opt}</button>`).join('')}
      </div>
      <div class="quiz-exp"></div>
    `;
  };

  root.addEventListener('click', (e) => {
    e.stopPropagation();
    const nextBtn = e.target.closest('.quiz-next');
    const optBtn = e.target.closest('.quiz-opt');

    if (nextBtn) {
      if (nextBtn.id === 'quiz-again') {
        idx = 0;
        score = 0;
      } else {
        idx += 1;
      }
      sfx.click();
      render();
      return;
    }

    if (!optBtn || locked) return;
    locked = true;

    const current = questions[idx];
    const isCorrect = Number(optBtn.dataset.k) === current.a;
    const rect = optBtn.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;

    if (isCorrect) {
      score += 1;
      sfx.correct();
      fx.burst(cx, cy, 44, 6, [46, 142, 199]);
    } else {
      sfx.wrong();
      fx.burst(cx, cy, 24, 3.5, [348, 12, 35]);
    }

    root.querySelectorAll('.quiz-opt').forEach((btn, k) => {
      btn.disabled = true;
      if (k === current.a) btn.classList.add('is-right');
      else if (btn === optBtn) btn.classList.add('is-wrong');
    });

    root.querySelector('.quiz-exp').innerHTML = `
      <strong>${isCorrect ? 'Верно!' : 'Не совсем.'}</strong> ${current.e}
      <div class="quiz-foot">
        <span></span>
        <button type="button" class="preset quiz-next">${idx === questions.length - 1 ? 'К результату' : 'Следующий вопрос'} →</button>
      </div>
    `;
    document.activeElement?.blur?.();
  });

  render();
}

// ============================================================================
// 6. HUD, ПЕРЕХОДЫ WIPE, ПАРАЛЛАКС И КЛИК-ИМПУЛЬСЫ
// ============================================================================
function initHudAndTransitions(deck, sfx, fx) {
  const root = document.documentElement;

  // Кнопка звука
  if (!document.getElementById('sfx-toggle-btn')) {
    const btn = document.createElement('button');
    btn.id = 'sfx-toggle-btn';
    btn.type = 'button';
    btn.className = 'sfx-btn';
    btn.title = 'Включить / выключить звук (клавиша M)';
    btn.setAttribute('aria-label', 'Включить или выключить звук');
    btn.textContent = 'SFX: ON';

    const toggleSound = () => {
      const enabled = sfx.toggle();
      btn.textContent = enabled ? 'SFX: ON' : 'SFX: OFF';
      btn.classList.toggle('is-muted', !enabled);
      if (enabled) sfx.fragment();
    };

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSound();
    });

    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyM' && !e.ctrlKey && !e.metaKey && !e.altKey) toggleSound();
    });

    document.body.appendChild(btn);
  }

  // Уголки HUD и строка дела внизу
  const hud = document.createElement('div');
  hud.className = 'fx-hud';
  hud.innerHTML = '<i></i><i></i><i></i><i></i><span class="hud-status"><b></b><em></em></span>';
  document.body.appendChild(hud);
  const statusText = hud.querySelector('em');

  // Волна перехода между слайдами
  const wipe = document.createElement('div');
  wipe.className = 'fx-wipe';
  document.body.appendChild(wipe);

  const updateHud = (index) => {
    const total = deck.getTotalSlides?.() || 20;
    statusText.textContent = `CASE-FILE ${pad2(index + 1)}/${pad2(total)} // VERIFIED`;
    fx.setSlideHue(index);
  };

  const decodeSlideHeaders = (slide) => {
    slide?.querySelectorAll('.section-num, .eyebrow-pill').forEach(scrambleText);
  };

  let prevSlide = 0;

  const onReady = (e) => {
    const idx = e?.indexh || 0;
    prevSlide = idx;
    updateHud(idx);
    decodeSlideHeaders(deck.getCurrentSlide());
  };

  deck.isReady() ? onReady({ indexh: 0 }) : deck.on('ready', onReady);

  deck.on('slidechanged', (e) => {
    const current = e.indexh || 0;
    const dir = current < prevSlide ? 'prev' : 'next';
    sfx.slide(dir);

    wipe.classList.remove('go', 'back');
    void wipe.offsetWidth;
    wipe.classList.add('go');
    if (dir === 'prev') wipe.classList.add('back');

    prevSlide = current;
    updateHud(current);
    decodeSlideHeaders(e.currentSlide);
  });

  deck.on('fragmentshown', (e) => {
    sfx.fragment();
    e.fragment.querySelectorAll('.mono-tag, .card-code').forEach(scrambleText);
  });

  deck.on('fragmenthidden', () => sfx.hide());

  // Параллакс от положения курсора
  let parallaxRaf = 0;
  window.addEventListener(
    'pointermove',
    (e) => {
      if (parallaxRaf) return;
      parallaxRaf = requestAnimationFrame(() => {
        root.style.setProperty('--px', ((e.clientX / window.innerWidth - 0.5) * 2).toFixed(3));
        root.style.setProperty('--py', ((e.clientY / window.innerHeight - 0.5) * 2).toFixed(3));
        parallaxRaf = 0;
      });
    },
    { passive: true }
  );

  // Двойной бруталистский импульс при клике
  document.addEventListener('pointerdown', (e) => {
    sfx.unlock();
    if (reduceMotion) return;

    [0, 90].forEach((delay, step) => {
      setTimeout(() => {
        const ripple = document.createElement('div');
        ripple.className = 'fx-ripple';
        ripple.style.left = `${e.clientX}px`;
        ripple.style.top = `${e.clientY}px`;
        if (step === 1) ripple.style.borderColor = '#f43f5e';
        document.body.appendChild(ripple);
        ripple.addEventListener('animationend', () => ripple.remove());
      }, delay);
    });
  });
}

// ============================================================================
// 7. ИНИЦИАЛИЗАЦИЯ ПРИЛОЖЕНИЯ
// ============================================================================
const sfx = new SoundEngine();
const fx = new BackdropFX();

const deck = new Reveal({
  width: 1280,
  height: 720,
  margin: 0.05,
  hash: true,
  controls: true,
  progress: true,
  slideNumber: 'c/t',
  center: true,
  transition: 'fade',
  transitionSpeed: 'default',
  backgroundTransition: 'fade',
  plugins: [RevealNotes],
});

deck.initialize();
fx.initBackgroundCanvas();
initCardInteractions(sfx);
initCounters(deck);
initTimer(deck, sfx);
initRiskCalculator(sfx);
initQuiz(sfx, fx);
initHudAndTransitions(deck, sfx, fx);