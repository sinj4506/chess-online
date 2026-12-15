'use strict';
const fs = require('node:fs');
const path = require('node:path');
if (!process.env.APP_CODE) throw new Error('Server configuration missing');
const target = path.join(__dirname, '.runtime.cjs');
let source = process.env.APP_CODE;
for (const [before, after] of JSON.parse(process.env.APP_PATCHES || '[]')) {
  if (!source.includes(before)) throw new Error('Runtime patch does not match');
  source = source.replace(before, after);
}
fs.writeFileSync(target, source, {mode: 0o600});
require(target);
