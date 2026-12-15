// The online link: one WebSocket to the game server. Same interface as
// local.js, plus the lobby calls. If the connection drops in the middle of a
// match it reconnects and takes its seat back.

import { TIMING } from '../shared/constants.js';

const PING_MS = 2000;
const ATTEMPT_MS = 4000; // give up on one connection attempt after this long
const RETRY_MS = 900;
const SESSION_KEY = 'tt.session';

// Where the match server is: see the tt-server meta tag in index.html.
const setting = document.querySelector('meta[name="tt-server"]')?.content.trim() ?? '';
/** False for a copy of the game with no match server: practice only. */
export const HAS_SERVER = setting !== 'none';
/** True when the server is not the one that served this page. */
export const REMOTE_SERVER = HAS_SERVER && setting !== '';

function serverBase() {
  return new URL(REMOTE_SERVER ? setting.replace(/\/?$/, '/') : './', window.location.href);
}

/**
 * Free hosting tiers put an idle server to sleep. Knock on it as the page
 * loads, so it is awake by the time someone presses a button.
 */
export function wakeServer() {
  if (!REMOTE_SERVER) return;
  fetch(new URL('healthz', serverBase()), { mode: 'no-cors', cache: 'no-store' }).catch(() => {});
}

/** The seat saved by this tab, if it was in a match when the page went away. */
export function savedSession() {
  try {
    const s = JSON.parse(sessionStorage.getItem(SESSION_KEY));
    return s && typeof s.code === 'string' && typeof s.token === 'string' ? s : null;
  } catch {
    return null;
  }
}

export class NetLink {
  constructor() {
    this.handlers = {};
    this.ws = null;
    this.rtt = 0; // my round trip to the server, ms
    this.peerRtt = 0; // the opponent's, as reported by the server
    this.pingTimer = null;
    this.closedByUs = false;
    this.session = null; // { code, token }: my seat in the match being played
    this.seated = false; // has this link been in a match yet?
    this.resuming = false;
    this.retryUntil = 0; // while reconnecting: when to give up
    this.retryTimer = null;
    this.attempts = 0;
  }

  /** Round trip between me and my opponent, in seconds. */
  get delay() {
    return (this.rtt + this.peerRtt) / 1000;
  }

  emit(type, msg = {}) {
    this.handlers[type]?.(msg);
  }

  /** Open a socket. Resolves when it is open, rejects if it never opens. */
  connect() {
    return new Promise((resolve, reject) => {
      const url = new URL('ws', serverBase());
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.search = '';
      url.hash = '';
      const ws = new WebSocket(url);
      this.ws = ws;
      let opened = false;
      const giveUp = setTimeout(() => ws.close(), ATTEMPT_MS);
      ws.onopen = () => {
        opened = true;
        clearTimeout(giveUp);
        this.ping();
        setTimeout(() => this.ping(), 400);
        clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => this.ping(), PING_MS);
        resolve();
      };
      ws.onmessage = (e) => this.receive(e.data);
      ws.onclose = () => {
        clearTimeout(giveUp);
        if (this.ws !== ws) return;
        clearInterval(this.pingTimer);
        if (!opened) reject(new Error('Could not reach the game server.'));
        if (this.closedByUs) return;
        if (this.session) this.retry();
        else if (opened) this.emit('closed', { reason: 'lost' });
      };
      ws.onerror = () => {};
    });
  }

  receive(data) {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    switch (msg.t) {
      case 'pong': {
        const sample = performance.now() - msg.c;
        this.rtt = this.rtt ? this.rtt * 0.7 + sample * 0.3 : sample;
        this.peerRtt = msg.peer || 0;
        this.emit('ping', { rtt: this.rtt, peer: this.peerRtt });
        return;
      }
      case 'start':
      case 'resumed':
        this.keep(msg.code && msg.token ? { code: msg.code, token: msg.token } : null);
        this.seated = true;
        this.resuming = false;
        this.retryUntil = 0;
        break;
      case 'point':
        // A finished game cannot be resumed, so stop holding on to the seat.
        if (msg.over) this.keep(null);
        break;
      case 'left':
        this.keep(null);
        break;
      case 'err':
        if (this.resuming) {
          this.fail('ended'); // the match is gone
          return;
        }
        break;
      default:
    }
    this.emit(msg.t, msg);
  }

  keep(session) {
    this.session = session;
    try {
      if (session) sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
      else sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // Storage unavailable: reconnecting still works, a page reload will not.
    }
  }

  // The connection dropped mid-match: keep trying to get the seat back.
  retry() {
    const now = Date.now();
    if (!this.retryUntil) {
      this.retryUntil = now + TIMING.RESUME_GRACE - 1500;
      this.resuming = true;
      this.attempts = 0;
      this.emit('reconnecting');
    }
    if (now >= this.retryUntil) {
      this.fail('lost');
      return;
    }
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(
      () => {
        this.connect().then(
          () => this.send({ t: 'resume', ...this.session }),
          () => {}, // the close handler schedules the next attempt
        );
      },
      this.attempts++ === 0 ? 200 : RETRY_MS,
    );
  }

  fail(reason) {
    // A seat saved by an earlier page load that could not be taken back is
    // not news to the player: they have not seen a match on this page yet.
    if (!this.seated) reason = 'stale';
    this.keep(null);
    this.resuming = false;
    this.retryUntil = 0;
    this.closedByUs = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    this.ws?.close();
    this.emit('closed', { reason });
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
  /** Take back the seat a reloaded page was sitting in. */
  resume(session) {
    this.session = session;
    this.resuming = true;
    this.send({ t: 'resume', ...session });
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
  sendEmote(id) {
    this.send({ t: 'emote', id });
  }
  rematch() {
    this.send({ t: 'rematch' });
  }
  leave() {
    this.closedByUs = true;
    this.keep(null);
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    this.send({ t: 'leave' }); // say goodbye, so the seat is not held for us
    this.ws?.close();
  }
}
