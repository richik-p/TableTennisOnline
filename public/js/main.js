// Screens and flow: menu, waiting room, match HUD, result. Creates the scene
// and the game, and plugs a link (online or practice) into them.

import { Scene3D } from './scene.js';
import { Input } from './input.js';
import { Sound } from './audio.js';
import { Game } from './game.js';
import { LocalLink } from './local.js';
import { NetLink } from './net.js';

const $ = (id) => document.getElementById(id);
const NAME_KEY = 'tt.name';

const scene = new Scene3D($('game'));
const input = new Input($('game'));
const sound = new Sound();

let link = null;
let online = false;
let bannerTimer = 0;
let toastTimer = 0;
let overTimer = 0;
let leaveTimer = 0;

// ---------- small UI helpers ----------

function show(screen) {
  document.body.dataset.screen = screen;
  $('menu').hidden = screen !== 'menu';
  $('wait').hidden = screen !== 'wait';
  $('over').hidden = screen !== 'over';
  $('hud').hidden = screen !== 'game' && screen !== 'over';
  if (screen !== 'game') {
    $('banner').classList.remove('show');
    $('hint').classList.remove('show');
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

function playerName() {
  const name = $('name').value.trim().slice(0, 16);
  localStorage.setItem(NAME_KEY, name);
  return name;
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

  banner(title, sub, kind) {
    const el = $('banner');
    el.querySelector('.title').textContent = title;
    el.querySelector('.sub').textContent = sub;
    el.className = `show ${kind}`;
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => el.classList.remove('show'), kind === 'info' ? 2200 : 1700);
  },

  hint(text) {
    const el = $('hint');
    if (text) el.textContent = text;
    el.classList.toggle('show', !!text);
  },

  gameOver(won, score, me, names) {
    const current = link;
    clearTimeout(overTimer);
    overTimer = setTimeout(() => {
      if (link !== current) return;
      const title = $('over-title');
      title.textContent = won ? 'You win!' : `${names[1 - me]} wins`;
      title.className = won ? 'won' : 'lost';
      $('over-score').textContent = `${score[me]} – ${score[1 - me]}`;
      $('over-note').textContent = '';
      const again = $('btn-rematch');
      again.disabled = false;
      again.textContent = 'Rematch';
      show('over');
    }, 1500);
  },
};

const game = new Game({ scene, input, sound, ui });

// ---------- sessions ----------

function wire(l) {
  l.handlers = {
    start(msg) {
      clearTimeout(overTimer);
      show('game');
      game.begin(l, msg);
    },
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
      $('btn-copy').textContent = 'Copy invite link';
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
    closed() {
      endSession();
      toast('Connection to the server was lost.');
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
  link?.leave();
  link = null;
  game.stop();
  $('ping').hidden = true;
  show('menu');
}

async function goOnline(action) {
  if (link) return;
  menuError('');
  const l = new NetLink();
  wire(l);
  link = l;
  online = true;
  try {
    await l.connect();
  } catch (err) {
    if (link === l) link = null;
    menuError(err.message);
    return;
  }
  if (link !== l) return; // cancelled meanwhile
  $('ping').hidden = false;
  $('ping').textContent = '';
  action(l);
}

function startPractice(level) {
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

function inviteLink(code) {
  const url = new URL(window.location.href);
  url.search = `?room=${code}`;
  url.hash = '';
  return url.toString();
}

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

// ---------- start-up ----------

$('name').value = localStorage.getItem(NAME_KEY) ?? '';
show('menu');

// An invite link drops you straight into the room.
const invited = new URLSearchParams(window.location.search).get('room');
if (invited) {
  const code = invited.trim().toUpperCase().slice(0, 4);
  $('code').value = code;
  window.history.replaceState(null, '', window.location.pathname);
  goOnline((l) => l.join(playerName(), code));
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
