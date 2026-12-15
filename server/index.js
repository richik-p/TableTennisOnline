// One process: serves the game's files over HTTP and runs matches over a
// WebSocket at /ws.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import dgram from 'node:dgram';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { Lobby } from './lobby.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// URL prefix -> directory (and, optionally, the only files allowed from it).
const MOUNTS = [
  {
    prefix: '/vendor/three/',
    dir: path.join(ROOT, 'node_modules/three/build'),
    only: new Set(['three.module.js', 'three.core.js']),
    longCache: true,
  },
  { prefix: '/shared/', dir: path.join(ROOT, 'shared') },
  { prefix: '/', dir: path.join(ROOT, 'public') },
];

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const gzipCache = new Map(); // file path -> { tag, body }

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

// The address the OS would use to reach the outside world, which is the one
// other devices on the network can reach us at. Connecting a UDP socket
// sends nothing; it only makes the OS pick a route.
function routedAddress() {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    let finished = false;
    const done = (address) => {
      if (finished) return;
      finished = true;
      try {
        sock.close();
      } catch {
        // already closed
      }
      resolve(address);
    };
    sock.once('error', () => done(null));
    setTimeout(() => done(null), 500).unref(); // never keep the caller waiting
    sock.connect(53, '192.0.2.1', () => {
      let address = null;
      try {
        address = sock.address().address;
      } catch {
        // no usable route
      }
      done(address);
    });
  });
}

/** This machine's IPv4 addresses on its networks, the most likely one first. */
export async function lanAddresses() {
  const all = Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
  const first = await routedAddress();
  return [...new Set([first, ...all])].filter((a) => all.includes(a));
}

// Answers the page when it is open on localhost and needs an address that
// works from other devices for its invite link. Nobody else gets an answer.
async function serveLan(req, res) {
  const host = (req.headers.host ?? '').replace(/:\d+$/, '');
  if (!LOOPBACK.has(req.socket.remoteAddress) || !LOCAL_NAMES.has(host)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    return;
  }
  const port = req.socket.localPort;
  const urls = (await lanAddresses()).map((address) => `http://${address}:${port}/`);
  res
    .writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    .end(JSON.stringify({ urls }));
}

function resolveFile(urlPath) {
  for (const mount of MOUNTS) {
    if (!urlPath.startsWith(mount.prefix)) continue;
    let rel = urlPath.slice(mount.prefix.length) || 'index.html';
    if (rel.endsWith('/')) rel += 'index.html';
    if (mount.only && !mount.only.has(rel)) return null;
    const file = path.resolve(mount.dir, rel);
    if (file !== mount.dir && !file.startsWith(mount.dir + path.sep)) return null;
    return { file, longCache: !!mount.longCache };
  }
  return null;
}

function serveStatic(req, res) {
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (urlPath === '/healthz') {
    // Readable from other origins, so a copy of the page hosted elsewhere can wake this server.
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' }).end('ok');
    return;
  }
  if (urlPath === '/lan') {
    serveLan(req, res).catch(() => res.writeHead(500).end());
    return;
  }
  const found = urlPath.includes('\0') ? null : resolveFile(urlPath);
  fs.stat(found?.file ?? '', (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    const { file, longCache } = found;
    const tag = `"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
    const headers = {
      'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'Cache-Control': longCache ? 'public, max-age=86400' : 'no-cache',
      ETag: tag,
      'X-Content-Type-Options': 'nosniff',
    };
    if (req.headers['if-none-match'] === tag) {
      res.writeHead(304, headers).end();
      return;
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, headers).end();
      return;
    }
    const compressible = /^(text\/|application\/(json|manifest)|image\/svg)/.test(headers['Content-Type']);
    if (compressible && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
      headers['Content-Encoding'] = 'gzip';
      headers.Vary = 'Accept-Encoding';
      const cached = gzipCache.get(file);
      if (cached?.tag === tag) {
        res.writeHead(200, headers).end(cached.body);
        return;
      }
      fs.readFile(file, (readErr, data) => {
        if (readErr) {
          res.writeHead(500).end();
          return;
        }
        zlib.gzip(data, (zipErr, body) => {
          if (zipErr) {
            res.writeHead(500).end();
            return;
          }
          gzipCache.set(file, { tag, body });
          res.writeHead(200, headers).end(body);
        });
      });
      return;
    }
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  });
}

/**
 * Build the HTTP + WebSocket server.
 *   points: points needed to win a game (default 11)
 *   timing: overrides for shared TIMING, in milliseconds
 *   lag:    artificial delay in ms added to every message in each direction,
 *           for trying the game under bad network conditions
 *   maxClients: connections accepted at once; further ones are turned away
 */
export function createGameServer({ points, timing, lag = 0, maxClients = 1000 } = {}) {
  // Equal timeouts fire in the order they were set, so message order is kept.
  const delayed = (fn) => (lag > 0 ? setTimeout(fn, lag) : fn());
  const lobby = new Lobby({ points, timing });
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    serveStatic(req, res);
  });

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 2048 });
  wss.on('connection', (ws) => {
    ws.on('error', () => {});
    if (wss.clients.size > maxClients) {
      ws.close(1013, 'Server is full');
      return;
    }
    ws.isAlive = true;
    const player = lobby.connect(
      (msg) => {
        delayed(() => {
          if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
        });
      },
      () => ws.close(4001, 'Replaced by a newer connection'),
    );

    // Simple flood guard: a client legitimately sends ~35 messages a second.
    let windowStart = Date.now();
    let count = 0;

    ws.on('pong', () => {
      ws.isAlive = true;
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const now = Date.now();
      if (now - windowStart > 1000) {
        windowStart = now;
        count = 0;
      }
      if (++count > 200) {
        ws.close(1008, 'Too many messages');
        return;
      }
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      delayed(() => {
        try {
          lobby.handle(player, msg);
        } catch (err) {
          console.error('Error handling message', err);
        }
      });
    });
    ws.on('close', () => lobby.disconnect(player));
  });

  // Drop connections that stopped answering pings.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 15000);
  heartbeat.unref();

  return {
    server,
    lobby,
    listen(port = 0, host = '0.0.0.0') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve(server.address().port));
      });
    },
    close() {
      clearInterval(heartbeat);
      lobby.shutdown();
      for (const ws of wss.clients) ws.terminate();
      return new Promise((resolve) => {
        wss.close(() => {
          server.close(() => resolve());
          server.closeAllConnections(); // do not wait for browsers' keep-alive sockets
        });
      });
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const points = Number(process.env.POINTS) > 0 ? Number(process.env.POINTS) : undefined;
  const lag = Math.max(0, Number(process.env.LAG_MS) || 0);
  const maxClients = Number(process.env.MAX_CLIENTS) > 0 ? Number(process.env.MAX_CLIENTS) : undefined;
  const game = createGameServer({ points, lag, maxClients });
  const host = process.env.HOST || '0.0.0.0';
  const port = await game.listen(Number(process.env.PORT) || 3000, host);
  console.log(`Table Tennis Online running at http://localhost:${port}`);
  if (host === '0.0.0.0') {
    // A convenience only: nothing waits for it and it may find nothing.
    lanAddresses()
      .then(([address]) => {
        if (address) console.log(`Other devices on your network: http://${address}:${port}`);
      })
      .catch(() => {});
  }

  // Hosts stop a container with SIGTERM: close up and exit rather than be killed.
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      console.log(`${signal} received, shutting down`);
      setTimeout(() => process.exit(0), 3000).unref();
      game.close().then(() => process.exit(0));
    });
  }
}
