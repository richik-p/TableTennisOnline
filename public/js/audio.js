// Sound effects synthesised with WebAudio; no audio files.

const KEY = 'tt.muted';

export class Sound {
  constructor() {
    this.ctx = null;
    this.muted = localStorage.getItem(KEY) === '1';
    // Browsers only allow audio after a user gesture.
    const unlock = () => {
      this.ensure();
      this.ctx?.resume();
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
  }

  ensure() {
    if (this.ctx) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    this.ctx = new Ctx();
    this.out = this.ctx.createGain();
    this.out.gain.value = this.muted ? 0 : 0.6;
    this.out.connect(this.ctx.destination);
    // One second of white noise, reused for every percussive sound.
    const len = this.ctx.sampleRate;
    this.noise = this.ctx.createBuffer(1, len, len);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  }

  setMuted(muted) {
    this.muted = muted;
    localStorage.setItem(KEY, muted ? '1' : '0');
    if (this.out) this.out.gain.value = muted ? 0 : 0.6;
  }

  get ready() {
    return this.ctx && this.ctx.state === 'running' && !this.muted;
  }

  // A pitched blip that drops from f0 to f1.
  tone(f0, f1, dur, gain, type = 'sine', delay = 0) {
    if (!this.ready) return;
    const t = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(this.out);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  // A burst of filtered noise.
  burst(freq, q, dur, gain, type = 'bandpass') {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = this.ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter).connect(g).connect(this.out);
    src.start(t, Math.random() * 0.5, dur + 0.02);
  }

  // Sounds in the style of an old sound chip: square and triangle waves and
  // short noise, with quick pitch drops.

  paddle(power = 0.5) {
    const p = Math.min(1.2, Math.max(0.1, power));
    this.tone(620 + p * 420, 300, 0.06, 0.12 + p * 0.08, 'square');
    this.tone(1240 + p * 500, 700, 0.03, 0.12, 'triangle');
    this.burst(2400, 0.9, 0.03, 0.18 + p * 0.2);
  }

  table(speed = 2) {
    const g = Math.min(0.4, 0.12 + speed * 0.06);
    this.tone(1480, 1100, 0.04, g, 'triangle');
    this.burst(4200, 1.4, 0.015, g * 0.4);
  }

  floor() {
    this.tone(500, 320, 0.05, 0.12, 'triangle');
  }

  net() {
    this.tone(130, 90, 0.14, 0.12, 'square');
    this.burst(380, 0.7, 0.12, 0.4, 'lowpass');
  }

  /** The click of a menu button. */
  blip() {
    this.tone(990, 990, 0.035, 0.08, 'square');
  }

  // Note sequences: [frequency, start (s), length (s)].
  tune(notes, gain = 0.1, type = 'square') {
    for (const [f, at, len] of notes) this.tone(f, f * 0.995, len, gain, type, at);
  }

  pointWon() {
    this.tune([[784, 0, 0.07], [1047, 0.07, 0.07], [1319, 0.14, 0.14]]);
  }

  pointLost() {
    this.tune([[392, 0, 0.1], [330, 0.1, 0.1], [262, 0.2, 0.18]], 0.09);
  }

  gameWon() {
    this.tune([[523, 0, 0.1], [659, 0.1, 0.1], [784, 0.2, 0.1], [1047, 0.3, 0.16], [784, 0.46, 0.08], [1047, 0.54, 0.4]]);
    this.tune([[262, 0, 0.3], [392, 0.3, 0.6]], 0.12, 'triangle');
  }

  gameLost() {
    this.tune([[494, 0, 0.16], [466, 0.18, 0.16], [440, 0.36, 0.16], [415, 0.54, 0.5]], 0.09);
  }
}
