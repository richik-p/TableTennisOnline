// Screens and flow: menu, waiting room, match HUD, result. Creates the scene
// and the game, and plugs a link (online or practice) into them.

import { Scene3D } from './scene.js';
import { Input } from './input.js';
import { Sound } from './audio.js';
import { Game } from './game.js';
import { LocalLink } from './local.js';
import { NetLink, savedSession, wakeServer, HAS_SERVER, REMOTE_SERVER } from './net.js';
import { EMOTES } from '../shared/constants.js';

const $ = (id) => document.getElementById(id);
const NAME_KEY = 'tt.name';
const REACT_GAP_MS = 800;
const WAKE_LIMIT_MS = 75000; // how long to wait for a sleeping server to start
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const scene = new Scene3D($('game'));
const input = new Input($('game'));
const sound = new Sound();

let link = null;
let online = false;
let bannerTimer = 0;
let toastTimer = 0;
let overTimer = 0;
let leaveTimer = 0;
let holdTimer = 0;
let lastReact = 0;
let lanBase = null; // this computer's address on its network, when the page is open on localhost
const sayTimers = { me: 0, opp: 0 };

// ---------- small UI helpers ----------

function show(screen) {
  document.body.dataset.screen = screen;
  $('menu').hidden = screen !== 'menu';
  $('wait').hidden = screen !== 'wait';
  $('over').hidden = screen !== 'over';
  $('hud').hidden = screen !== 'game' && screen !== 'over';
  if (screen !== 'game' && screen !== 'over') {
    closeReactions();
    $('say-me').classList.remove('show');
    $('say-opp').classList.remove('show');
  }
  if (screen !== 'game') {
    $('banner').classList.remove('show');
    $('hint').classList.remove('show');
    $('rally').classList.remove('show');
  } else {
    // A focused button would swallow the Space key that serves.
    document.activeElement?.blur();
  }
}

function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

function menuError(text) {
  $('menu-error').textContent = text;
}

function menuStatus(text) {
  $('menu-status').textContent = text;
  document.querySelector('#menu .card').classList.toggle('busy', !!text);
}

function playerName() {
  const name = $('name').value.trim().slice(0, 16);
  localStorage.setItem(NAME_KEY, name);
  return name;
}

function clock(seconds) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function setPoints(el, value) {
  const text = String(value);
  if (el.textContent === text) return;
  el.textContent = text;
  if (value > 0) {
    el.classList.remove('bump');
    void el.offsetWidth; // restart the animation
    el.classList.add('bump');
  }
}

// What the game asks the page to show.
const ui = {
  score(score, server, me, names) {
    $('name-me').textContent = names[me];
    $('name-opp').textContent = names[1 - me];
    setPoints($('pts-me'), score[me]);
    setPoints($('pts-opp'), score[1 - me]);
    document.querySelector('#scoreboard .me').classList.toggle('serving', server === me);
    document.querySelector('#scoreboard .opp').classList.toggle('serving', server === 1 - me);
  },

  /** sticky: stays up until the next banner replaces it. */
  banner(title, sub, kind, sticky = false) {
    const el = $('banner');
    el.querySelector('.title').textContent = title;
    el.querySelector('.sub').textContent = sub;
    el.className = `show ${kind}`;
    clearTimeout(bannerTimer);
    if (!sticky) {
      bannerTimer = setTimeout(() => el.classList.remove('show'), kind === 'info' ? 2200 : 1700);
    }
  },

  /** Hits in the current point; shown once a rally gets going. */
  rally(count) {
    const el = $('rally');
    if (count >= 4) el.textContent = `Rally ${count}`;
    el.classList.toggle('show', count >= 4);
  },

  hint(text) {
    const el = $('hint');
    if (text) el.textContent = text;
    el.classList.toggle('show', !!text);
  },

  gameOver(won, score, me, names, stats) {
    const current = link;
    clearTimeout(overTimer);
    overTimer = setTimeout(() => {
      if (link !== current) return;
      const title = $('over-title');
      title.textContent = won ? 'You win!' : `${names[1 - me]} wins`;
      title.className = won ? 'won' : 'lost';
      $('over-score').textContent = `${score[me]} – ${score[1 - me]}`;
      const facts = [];
      if (stats.longest >= 2) facts.push(`Longest rally ${stats.longest} shots`);
      facts.push(`Match time ${clock(stats.seconds)}`);
      $('over-stats').textContent = facts.join(' · ');
      $('over-note').textContent = '';
      $('over-react').hidden = !online;
      const again = $('btn-rematch');
      again.disabled = false;
      again.textContent = 'Rematch';
      show('over');
    }, 1500);
  },
};

const game = new Game({ scene, input, sound, ui });

// ---- waiting for a dropped opponent ----

function holdFor(name, grace) {
  const until = Date.now() + grace;
  const tick = () => {
    const left = Math.ceil((until - Date.now()) / 1000);
    const sub = left > 0 ? `Waiting ${left} s for them to come back` : 'Ending the match…';
    ui.banner(`${name} lost connection`, sub, 'info', true);
  };
  clearInterval(holdTimer);
  tick();
  holdTimer = setInterval(tick, 500);
}

function endHold() {
  clearInterval(holdTimer);
  holdTimer = 0;
}

// ---- quick reactions ----

function closeReactions() {
  $('reactions').hidden = true;
  $('btn-react').setAttribute('aria-expanded', 'false');
}

function say(who, id) {
  const text = EMOTES[id];
  if (!text) return;
  // Whose it is shows in where the bubble sits and its colour, not in a name.
  const el = $(`say-${who}`);
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(sayTimers[who]);
  sayTimers[who] = setTimeout(() => el.classList.remove('show'), 2400);
}

function react(id) {
  closeReactions();
  if (!online || !link || !EMOTES[id]) return;
  const now = performance.now();
  if (now - lastReact < REACT_GAP_MS) return;
  lastReact = now;
  link.sendEmote(id);
  say('me', id);
}

EMOTES.forEach((text, id) => {
  for (const host of [$('reactions'), $('over-react')]) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.dataset.emote = id;
    chip.append(text);
    if (host.id === 'reactions') {
      const key = document.createElement('kbd');
      key.textContent = id + 1;
      chip.append(key);
    }
    chip.addEventListener('click', () => {
      react(id);
      chip.blur();
    });
    host.append(chip);
  }
});

// ---------- sessions ----------

function wire(l) {
  l.handlers = {
    start(msg) {
      clearTimeout(overTimer);
      endHold();
      $('btn-react').hidden = !online;
      show('game');
      game.begin(l, msg);
    },
    // Back in my seat after my own connection dropped, or after a page reload.
    resumed(msg) {
      clearTimeout(overTimer);
      endHold();
      $('btn-react').hidden = false;
      show('game');
      game.begin(l, msg, true);
    },
    away(msg) {
      game.interrupt();
      holdFor(game.oppName, msg.grace);
    },
    back() {
      endHold();
      game.interrupt();
      ui.banner('Back in play', 'Replaying the point', 'info');
    },
    reconnecting() {
      endHold();
      game.interrupt();
      if (document.body.dataset.screen === 'game') {
        ui.banner('Reconnecting…', 'Your connection dropped', 'info', true);
      }
      $('ping').textContent = '';
      $('ping').className = 'bad';
    },
    emote: (msg) => say('opp', msg.id),
    serve: (msg) => game.onServe(msg),
    hit: (msg) => game.onHit(msg),
    pad: (msg) => game.onPad(msg),
    point: (msg) => game.onPoint(msg),

    queued() {
      $('wait-title').textContent = 'Looking for an opponent';
      $('wait-room').hidden = true;
      show('wait');
    },
    room(msg) {
      $('wait-title').textContent = 'Waiting for your friend';
      $('wait-room').hidden = false;
      $('room-code').textContent = msg.code;
      $('btn-copy').textContent = canShare ? 'Share invite link' : 'Copy invite link';
      $('invite-url').textContent = inviteLink(msg.code);
      $('invite-note').textContent = inviteNote();
      show('wait');
    },
    err(msg) {
      endSession();
      menuError(msg.msg || 'Something went wrong.');
    },
    rematch() {
      $('over-note').textContent = `${game.oppName} wants a rematch.`;
    },
    left() {
      const name = game.mode === 'idle' ? 'Your opponent' : game.oppName;
      endSession();
      toast(`${name} left the match.`);
    },
    closed(msg) {
      endSession();
      if (msg.reason === 'ended') toast('The match ended while you were away.');
      else if (msg.reason !== 'stale') toast('Connection to the server was lost.');
    },
    ping(msg) {
      const el = $('ping');
      const ms = Math.round(msg.rtt);
      el.textContent = `${ms} ms`;
      el.className = ms > 180 ? 'bad' : ms > 90 ? 'slow' : '';
    },
  };
}

function endSession() {
  clearTimeout(overTimer);
  endHold();
  link?.leave();
  link = null;
  game.stop();
  $('ping').hidden = true;
  $('btn-react').hidden = true;
  show('menu');
}

let waking = null; // the link that is waiting for a sleeping server, if any

/** quiet: say nothing if the server cannot be reached, and do not wait for it. */
async function goOnline(action, quiet = false) {
  if (link) return;
  menuError('');
  const l = new NetLink();
  wire(l);
  link = l;
  online = true;
  const started = Date.now();
  for (;;) {
    try {
      await l.connect();
      break;
    } catch (err) {
      if (link !== l) return; // the player chose the computer meanwhile
      // A server hosted elsewhere may be asleep: keep knocking for a while.
      if (REMOTE_SERVER && !quiet && Date.now() - started < WAKE_LIMIT_MS) {
        menuStatus('Waking the game server. This can take up to a minute…');
        waking = l;
        await sleep(2500);
        if (link !== l) return;
        continue;
      }
      waking = null;
      link = null;
      menuStatus('');
      if (!quiet) menuError(err.message);
      return;
    }
  }
  if (link !== l) {
    l.leave(); // connected after all, but nobody is waiting for it any more
    return;
  }
  waking = null;
  menuStatus('');
  $('ping').hidden = false;
  $('ping').textContent = '';
  $('ping').className = '';
  action(l);
}

function startPractice(level) {
  if (link && link === waking) {
    // Not waiting for the sleeping server after all.
    waking = null;
    link = null;
    menuStatus('');
  }
  if (link) return;
  menuError('');
  const l = new LocalLink({
    level,
    name: playerName() || 'You',
    getPlayerX: () => game.pad.x,
  });
  wire(l);
  link = l;
  online = false;
  l.start();
}

// A link copied from a page open on "localhost" would point the friend at
// their own computer, so use this computer's network address when we know it.
function inviteLink(code) {
  const url = new URL(lanBase ?? window.location.href);
  url.search = `?room=${code}`;
  url.hash = '';
  return url.toString();
}

/** Who the invite link can reach, which depends on where this page is served from. */
function inviteNote() {
  const host = window.location.hostname;
  if (LOCAL_HOSTS.has(host)) {
    return lanBase
      ? 'This link works for anyone on the same Wi-Fi or network as this computer.'
      : 'This link only works on this computer. To play someone else, host the game: see the README.';
  }
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|\.local$/.test(host)) {
    return 'This link works for anyone on the same Wi-Fi or network. The game starts as soon as they join.';
  }
  return 'Send them the link or the code. The game starts as soon as they join.';
}

// Phones get the share sheet; everything else copies to the clipboard.
const canShare = !!navigator.share && window.matchMedia('(pointer: coarse)').matches;

// ---------- buttons ----------

$('btn-quick').addEventListener('click', () => goOnline((l) => l.quick(playerName())));
$('btn-create').addEventListener('click', () => goOnline((l) => l.create(playerName())));
$('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = $('code').value.trim().toUpperCase();
  if (code.length !== 4) {
    menuError('Enter the 4-letter room code.');
    return;
  }
  goOnline((l) => l.join(playerName(), code));
});
for (const btn of document.querySelectorAll('[data-level]')) {
  btn.addEventListener('click', () => startPractice(btn.dataset.level));
}

$('btn-cancel').addEventListener('click', endSession);
$('btn-menu').addEventListener('click', endSession);

$('btn-copy').addEventListener('click', async () => {
  const text = inviteLink($('room-code').textContent);
  if (canShare) {
    try {
      await navigator.share({ title: 'Table Tennis Online', text: 'Play me at table tennis', url: text });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return; // they closed the share sheet
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    $('btn-copy').textContent = 'Link copied';
  } catch {
    // Clipboard blocked: show the link so it can be copied by hand.
    window.prompt('Copy this link and send it to your friend:', text);
  }
});

$('btn-rematch').addEventListener('click', () => {
  if (!link) return;
  if (online) {
    const again = $('btn-rematch');
    again.disabled = true;
    again.textContent = 'Waiting for opponent…';
  }
  link.rematch();
});

// Leaving forfeits, so ask for a second press.
$('btn-leave').addEventListener('click', () => {
  const btn = $('btn-leave');
  if (btn.classList.contains('confirm') || game.mode === 'over') {
    btn.classList.remove('confirm');
    clearTimeout(leaveTimer);
    endSession();
    return;
  }
  btn.classList.add('confirm');
  btn.blur();
  leaveTimer = setTimeout(() => btn.classList.remove('confirm'), 2500);
});

function showMute() {
  const btn = $('btn-mute');
  btn.setAttribute('aria-pressed', String(sound.muted));
  btn.setAttribute('aria-label', sound.muted ? 'Sound off' : 'Sound on');
}
$('btn-mute').addEventListener('click', () => {
  sound.setMuted(!sound.muted);
  showMute();
  $('btn-mute').blur();
});
showMute();

// Retro (low resolution, dithered) or sharp picture; remembered.
function showScreenMode() {
  const btn = $('btn-screen');
  btn.textContent = scene.retro ? 'Screen: retro' : 'Screen: sharp';
  btn.setAttribute('aria-pressed', String(scene.retro));
}
$('btn-screen').addEventListener('click', () => {
  scene.setRetro(!scene.retro);
  showScreenMode();
});
showScreenMode();

// Every button clicks like an old menu.
document.addEventListener('click', (e) => {
  if (e.target.closest?.('.btn, .chip, .icon-btn')) sound.blip();
});

$('btn-react').addEventListener('click', () => {
  const open = $('reactions').hidden;
  $('reactions').hidden = !open;
  $('btn-react').setAttribute('aria-expanded', String(open));
  $('btn-react').blur();
});

// 1-4 send a reaction without taking the pointer off the table.
window.addEventListener('keydown', (e) => {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape') {
    closeReactions();
    return;
  }
  if (document.activeElement?.tagName === 'INPUT') return;
  const id = Number(e.key) - 1;
  const screen = document.body.dataset.screen;
  if (Number.isInteger(id) && EMOTES[id] && (screen === 'game' || screen === 'over')) react(id);
});

// ---------- start-up ----------

$('name').value = localStorage.getItem(NAME_KEY) ?? '';
show('menu');

if (!HAS_SERVER) {
  // A copy of the game served as plain files, with no match server set up.
  $('online-options').hidden = true;
  $('tagline').textContent = 'First to 11. You against the computer.';
  $('practice-label').textContent = 'choose a level';
} else if (LOCAL_HOSTS.has(window.location.hostname) && !REMOTE_SERVER) {
  // Ask the server for an address other devices can use (see inviteLink).
  fetch('lan')
    .then((res) => (res.ok ? res.json() : null))
    .then((info) => {
      if (typeof info?.urls?.[0] === 'string') lanBase = info.urls[0];
    })
    .catch(() => {});
}
wakeServer();

// An invite link drops you straight into the room.
const invited = HAS_SERVER ? new URLSearchParams(window.location.search).get('room') : null;
const saved = HAS_SERVER ? savedSession() : null;
if (invited) {
  const code = invited.trim().toUpperCase().slice(0, 4);
  $('code').value = code;
  window.history.replaceState(null, '', window.location.pathname);
  goOnline((l) => l.join(playerName(), code));
} else if (saved) {
  // The page was reloaded in the middle of a match: take the seat back.
  goOnline((l) => l.resume(saved), true);
}

window.addEventListener('resize', () => scene.resize());
window.addEventListener('orientationchange', () => scene.resize());

function loop(now) {
  game.frame(now);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// Handle for the browser tests and for poking around in the console.
window.__tt = {
  game,
  scene,
  get link() {
    return link;
  },
};
