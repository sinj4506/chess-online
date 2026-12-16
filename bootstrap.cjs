'use strict';
const fs = require('node:fs');
const path = require('node:path');
if (!process.env.APP_CODE) throw new Error('Server configuration missing');
// Preserve old bookmarks and invitation fragments when a separate lobby is active.
// The address is deployment configuration, never a value taken from the request.
const lobby = process.env.PUBLIC_LOBBY_ORIGIN;
if (lobby) {
  if (!/^https:\/\/[a-z0-9][a-z0-9-]*\.onrender\.com$/.test(lobby)) {
    throw new Error('Invalid lobby origin');
  }
  const index = path.join(__dirname, 'index.html');
  const html = fs.readFileSync(index, 'utf8');
  const redirect = `<script id="public-lobby">
    (() => {
      const to = ${JSON.stringify(lobby)};
      if (location.origin === to) return;
      const hash = location.hash;
      const forward = hash.startsWith('#join=') || hash === '#music-setup';
      location.replace(to + '/' + (forward ? hash : ''));
    })();
  </script>`;
  const tag = /<script id="public-lobby">[\s\S]*?<\/script>/;
  const updated = tag.test(html)
    ? html.replace(tag, redirect)
    : html.replace('<head>', '<head>' + redirect);
  if (updated !== html) fs.writeFileSync(index, updated);
}

const target = path.join(__dirname, '.runtime.cjs');
let source = process.env.APP_CODE;
for (const [before, after] of JSON.parse(process.env.APP_PATCHES || '[]')) {
  if (!source.includes(before)) throw new Error('Runtime patch does not match');
  source = source.replace(before, after);
}
fs.writeFileSync(target, source, {mode: 0o600});
require(target);
