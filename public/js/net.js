// The online link: one WebSocket to the game server. Same interface as
// local.js, plus the lobby calls.

const PING_MS = 2000;

export class NetLink {
  constructor() {
    this.handlers = {};
    this.ws = null;
    this.rtt = 0; // my round trip to the server, ms
    this.peerRtt = 0; // the opponent's, as reported by the server
    this.pingTimer = null;
    this.closedByUs = false;
  }

  /** Round trip between me and my opponent, in seconds. */
  get delay() {
    return (this.rtt + this.peerRtt) / 1000;
  }

  emit(type, msg = {}) {
    this.handlers[type]?.(msg);
  }

  connect() {
    return new Promise((resolve, reject) => {
      const url = new URL('./ws', window.location.href);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.search = '';
      url.hash = '';
      const ws = new WebSocket(url);
      this.ws = ws;
      let opened = false;
      ws.onopen = () => {
        opened = true;
        this.ping();
        setTimeout(() => this.ping(), 400);
        this.pingTimer = setInterval(() => this.ping(), PING_MS);
        resolve();
      };
      ws.onmessage = (e) => {
        let msg;
        try {
          msg = JSON.parse(e.data);
        } catch {
          return;
        }
        if (msg.t === 'pong') {
          const sample = performance.now() - msg.c;
          this.rtt = this.rtt ? this.rtt * 0.7 + sample * 0.3 : sample;
          this.peerRtt = msg.peer || 0;
          this.emit('ping', { rtt: this.rtt, peer: this.peerRtt });
        } else {
          this.emit(msg.t, msg);
        }
      };
      ws.onclose = () => {
        clearInterval(this.pingTimer);
        if (!opened) reject(new Error('Could not reach the game server.'));
        else if (!this.closedByUs) this.emit('closed');
      };
      ws.onerror = () => {};
    });
  }

  get open() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  send(msg) {
    if (this.open) this.ws.send(JSON.stringify(msg));
  }

  ping() {
    this.send({ t: 'ping', c: performance.now(), rtt: Math.round(this.rtt) });
  }

  // lobby
  quick(name) {
    this.send({ t: 'quick', name });
  }
  create(name) {
    this.send({ t: 'create', name });
  }
  join(name, code) {
    this.send({ t: 'join', name, code });
  }
  cancel() {
    this.send({ t: 'cancel' });
  }

  // match
  sendPad(x, y) {
    this.send({ t: 'pad', x: +x.toFixed(3), y: +y.toFixed(3) });
  }
  sendHit(hit) {
    this.send({ t: 'hit', ...hit });
  }
  sendResult(seq, o) {
    this.send({ t: 'res', seq, o });
  }
  rematch() {
    this.send({ t: 'rematch' });
  }
  leave() {
    this.closedByUs = true;
    clearInterval(this.pingTimer);
    this.ws?.close();
  }
}
