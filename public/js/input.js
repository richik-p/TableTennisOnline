// Pointer and keyboard input. Keeps a short history of where the pointer has
// been, so game.js can read it at an even pace each frame.
//
// Pointer events do not arrive in step with frames: a mouse reporting at
// 125 Hz gives a 60 Hz frame two updates one time and three the next, which
// makes the paddle judder even when the hand moves smoothly. Reading the
// pointer a few milliseconds in the past, between two real samples, gives
// every frame the same amount of movement.

const TOUCH_LIFT = 46; // pixels the paddle sits above a finger so it stays visible
const RESAMPLE_MS = 7; // how far behind the newest sample the pointer is read
const KEEP_MS = 120;
const MAX_AHEAD_MS = 8; // at most this much guessing past the newest sample
const FADE_FROM_MS = 12; // events this late: start taking the guess back...
const QUIET_MS = 20; // ...and by this late the pointer counts as stopped

export class Input {
  constructor(canvas) {
    this.x = window.innerWidth / 2;
    this.y = window.innerHeight * 0.7;
    this.seen = false; // has the pointer moved yet?
    this.onPress = null; // click, tap or Space
    this.samples = []; // { t, x, y }, oldest first
    this.out = { x: this.x, y: this.y };

    const add = (t, x, y) => {
      const s = this.samples;
      if (s.length && t <= s[s.length - 1].t) t = s[s.length - 1].t + 0.01;
      s.push({ t, x, y });
      while (s.length > 2 && t - s[0].t > KEEP_MS) s.shift();
    };
    const track = (e) => {
      const lift = e.pointerType === 'touch' ? TOUCH_LIFT : 0;
      // Fast mice report more often than events are delivered: use every report.
      const all = e.getCoalescedEvents?.() ?? [];
      for (const c of all.length ? all : [e]) add(c.timeStamp, c.clientX, c.clientY - lift);
      this.x = e.clientX;
      this.y = e.clientY - lift;
      this.seen = true;
    };
    window.addEventListener('pointermove', (e) => {
      // A finger only steers while it is down on the table, not on a button.
      if (e.pointerType !== 'touch' || e.target === canvas) track(e);
    });
    canvas.addEventListener('pointerdown', (e) => {
      // A finger put down somewhere new should jump there, not slide there.
      if (e.pointerType === 'touch') this.samples.length = 0;
      track(e);
      this.onPress?.();
    });
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'Space' || e.repeat) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'BUTTON') return;
      e.preventDefault();
      this.onPress?.();
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  /** Where the pointer was at frame time `now` (ms), smoothed; null before it has moved. */
  sample(now) {
    if (!this.seen) return null;
    const s = this.samples;
    const out = this.out;
    const last = s[s.length - 1];
    // Clocks that disagree, or a pointer that has been still: use the latest position.
    if (!last || Math.abs(now - last.t) > 1000) {
      out.x = this.x;
      out.y = this.y;
      return out;
    }
    const t = now - RESAMPLE_MS;
    if (t >= last.t || s.length < 2) {
      out.x = last.x;
      out.y = last.y;
      // Events running a little late: carry on along the last movement for a
      // few milliseconds rather than stall and then jump. A pointer that has
      // gone quiet for longer has stopped, and eases back to where it stopped.
      const prev = s[s.length - 2];
      const late = t - last.t;
      const fade = Math.min(1, Math.max(0, (QUIET_MS - late) / (QUIET_MS - FADE_FROM_MS)));
      const ahead = Math.min(late, MAX_AHEAD_MS) * fade;
      if (prev && ahead > 0 && last.t - prev.t < 30) {
        const k = ahead / (last.t - prev.t);
        out.x += (last.x - prev.x) * k;
        out.y += (last.y - prev.y) * k;
      }
      return out;
    }
    let i = s.length - 2;
    while (i > 0 && s[i].t > t) i -= 1;
    const a = s[i];
    const b = s[i + 1];
    const k = Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t)));
    out.x = a.x + (b.x - a.x) * k;
    out.y = a.y + (b.y - a.y) * k;
    return out;
  }
}
