// Pointer and keyboard input. Tracks where the pointer is; game.js turns that
// into a paddle position each frame.

const TOUCH_LIFT = 46; // pixels the paddle sits above a finger so it stays visible

export class Input {
  constructor(canvas) {
    this.x = window.innerWidth / 2;
    this.y = window.innerHeight * 0.7;
    this.seen = false; // has the pointer moved yet?
    this.onPress = null; // click, tap or Space

    const track = (e) => {
      this.x = e.clientX;
      this.y = e.clientY - (e.pointerType === 'touch' ? TOUCH_LIFT : 0);
      this.seen = true;
    };
    window.addEventListener('pointermove', (e) => {
      // A finger only steers while it is down on the table, not on a button.
      if (e.pointerType !== 'touch' || e.target === canvas) track(e);
    });
    canvas.addEventListener('pointerdown', (e) => {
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
}
