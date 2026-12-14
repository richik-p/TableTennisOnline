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

  paddle(power = 0.5) {
    const p = Math.min(1.2, Math.max(0.1, power));
    this.tone(430 + p * 260, 190, 0.07, 0.35 + p * 0.3, 'triangle');
    this.burst(1900, 0.8, 0.045, 0.25 + p * 0.3);
  }

  table(speed = 2) {
    const g = Math.min(0.55, 0.16 + speed * 0.09);
    this.tone(1250, 760, 0.045, g, 'sine');
    this.burst(3200, 1.2, 0.02, g * 0.5);
  }

  floor() {
    this.tone(520, 300, 0.05, 0.14, 'sine');
  }

  net() {
    this.burst(320, 0.7, 0.16, 0.5, 'lowpass');
  }

  pointWon() {
    this.tone(660, 660, 0.09, 0.22, 'triangle');
    this.tone(990, 990, 0.16, 0.22, 'triangle', 0.09);
  }

  pointLost() {
    this.tone(330, 300, 0.12, 0.2, 'triangle');
    this.tone(247, 220, 0.2, 0.2, 'triangle', 0.11);
  }

  gameWon() {
    [523, 659, 784, 1047].forEach((f, i) => this.tone(f, f, 0.22, 0.24, 'triangle', i * 0.11));
  }

  gameLost() {
    [392, 330, 262].forEach((f, i) => this.tone(f, f * 0.97, 0.28, 0.22, 'triangle', i * 0.16));
  }
}
