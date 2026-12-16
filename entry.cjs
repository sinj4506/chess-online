'use strict';
// Public chess entry point. Rooms, authentication and audio stay on the game server.
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream');

const upstream = new URL(process.env.GAME_ORIGIN);
const host = process.env.RENDER_EXTERNAL_HOSTNAME;
if (upstream.protocol !== 'https:' || upstream.origin !== process.env.GAME_ORIGIN ||
    !/^[a-z0-9.-]+(:[0-9]+)?$/i.test(host || '') || upstream.host === host) {
  throw new Error('Check public and game origins');
}
const origin = 'https://' + host;
const html = fs.readFileSync(path.join(__dirname, 'index.html'));
// Expose only the explicitly selected, unmodified channel artwork.
const artFiles = new Map(
  ['4706','4707','4708','4709','4710','4712','4713','6008','6014','6017'].map(id => {
    const name = id + '.png';
    const file = path.join(__dirname, 'art', name);
    const size = fs.statSync(file).size;
    if (!size) throw new Error('Empty artwork: ' + name);
    return ['/art/' + name, { file, size }];
  })
);
const csp = [
  "default-src 'none'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "media-src 'self' blob:", "connect-src 'self' wss://" + host,
  "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"
].join('; ');
const maxUpload = 8 * 1024 * 1024;

// A visit can wake up a sleeping server while the players check their volume.
// No room is opened until the player confirms the sound dialog.
let lastVisit = 0;
function warmLobby() {
  if (Date.now() - lastVisit < 60000) return;
  lastVisit = Date.now();
  const visit = https.get(upstream, res => res.resume());
  visit.setTimeout(30000, () => visit.destroy());
  visit.on('error', () => {});
}

function reply(res, code, body = '') {
  if (res.headersSent) return res.destroy();
  res.writeHead(code).end(body);
}

const server = http.createServer((req, res) => {
  const { url, method, headers } = req;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (url === '/healthz' && method === 'GET') return reply(res, 200, 'ok');
  if (headers.host !== host) return reply(res, 421);

  if (/^\/(?:index\.html)?(?:\?.*)?$/.test(url) && ['GET', 'HEAD'].includes(method)) {
    if (method === 'GET') warmLobby();
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', csp);
    return reply(res, 200, html);
  }
  if (url === '/favicon.ico' && ['GET','HEAD'].includes(method)) {
    res.setHeader('Location', '/art/4713.png');
    return reply(res, 302);
  }
  const art = artFiles.get(url);
  if (art && ['GET','HEAD'].includes(method)) {
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Length', art.size);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    if (method === 'HEAD') return res.writeHead(200).end();
    res.writeHead(200);
    return pipeline(fs.createReadStream(art.file), res, () => {});
  }
  if (url === '/robots.txt') return reply(res, 200, 'User-agent: *\nDisallow: /\n');

  // Forward only the authenticated room-audio API to the fixed upstream.
  if (!/^\/audio\/[a-zA-Z0-9_-]{1,128}(?:\?v=[a-zA-Z0-9_.-]+)?$/.test(url) ||
      !['GET', 'POST'].includes(method)) return reply(res, 404);
  if (headers.origin && headers.origin !== origin) return reply(res, 403);
  if (!/^Bearer [^\s]+$/.test(headers.authorization || '')) return reply(res, 401);
  const audioHeaders = { authorization: headers.authorization, origin: upstream.origin };
  if (method === 'POST') {
    if (headers['content-type'] !== 'audio/mpeg') return reply(res, 415);
    if (!headers['content-length']) return reply(res, 411);
    if (Number(headers['content-length']) > maxUpload) return reply(res, 413);
    audioHeaders['content-length'] = headers['content-length'];
    audioHeaders['content-type'] = 'audio/mpeg';
  }

  const audio = https.request(new URL(url, upstream), { method, headers: audioHeaders }, result => {
    if (result.statusCode < 200 || result.statusCode >= 300) {
      result.resume();
      return reply(res, result.statusCode >= 400 ? result.statusCode : 502);
    }
    res.setHeader('Content-Type', method === 'GET' ? 'audio/mpeg' : 'application/json');
    res.writeHead(result.statusCode);
    pipeline(result, res, () => {});
  });
  audio.setTimeout(45000, () => audio.destroy(new Error('Timeout')));
  audio.on('error', () => { if (!res.destroyed) reply(res, 502); });
  res.on('close', () => { if (!res.writableFinished) audio.destroy(); });
  if (method === 'POST') req.pipe(audio);
  else audio.end();
});

server.on('upgrade', (req, socket, head) => {
  const h = req.headers;
  const key = h['sec-websocket-key'] || '';
  if (req.method !== 'GET' || req.url !== '/socket' || h.host !== host ||
      h.origin !== origin || h.upgrade?.toLowerCase() !== 'websocket' ||
      h['sec-websocket-version'] !== '13' || !/^[a-zA-Z0-9+/]{22}==$/.test(key)) {
    return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
  }
  // Keep the original WebSocket handshake and relay frames, including ping/close.
  const link = https.request(new URL('/socket', upstream), {
    agent: false,
    headers: {
      Connection: 'Upgrade', Upgrade: 'websocket', Origin: upstream.origin,
      'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13'
    }
  });
  const reject = () => socket.destroy();
  socket.on('error', reject);
  const abort = () => link.destroy();
  socket.once('close', abort);
  const timeout = setTimeout(abort, 55000);
  link.once('close', () => clearTimeout(timeout));
  link.on('error', reject);
  link.on('response', res => { res.resume(); reject(); });
  link.on('upgrade', (res, peer, first) => {
    clearTimeout(timeout);
    socket.removeListener('close', abort);
    peer.on('error', reject);
    peer.once('close', reject);
    socket.once('close', () => peer.destroy());
    const accept = res.headers['sec-websocket-accept'];
    if (socket.destroyed || res.statusCode !== 101 || !accept) return peer.destroy();
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    if (head.length) peer.write(head);
    if (first.length) socket.write(first);
    socket.pipe(peer).pipe(socket);
  });
  link.end();
});

server.listen(process.env.PORT || 10000, '0.0.0.0', () => console.log('Chess lobby ready'));

