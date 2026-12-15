'use strict';
const fs = require('node:fs');
const path = require('node:path');
if (!process.env.APP_CODE) throw new Error('Server configuration missing');
const target = path.join(__dirname, '.runtime.cjs');
fs.writeFileSync(target, process.env.APP_CODE, {mode: 0o600});
require(target);
