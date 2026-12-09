import fs from 'node:fs';

const s = fs.readFileSync('web/src/styles/app.css', 'utf8');
let depth = 0;
let inStr = null;
let inC = false;
for (let i = 0; i < s.length; i++) {
  const c = s[i];
  const n = s[i + 1];
  if (inC) {
    if (c === '*' && n === '/') { inC = false; i++; }
    continue;
  }
  if (inStr) {
    if (c === '\\') { i++; continue; }
    if (c === inStr) inStr = null;
    continue;
  }
  if (c === '/' && n === '*') { inC = true; i++; continue; }
  if (c === '"' || c === "'") { inStr = c; continue; }
  if (c === '{') depth++;
  else if (c === '}') depth--;
}
console.log('depth', depth, 'len', s.length);
const L = s.split('\n');
for (let k = 13134; k < 13142; k++) console.log(k + 1, JSON.stringify(L[k] || '').slice(0, 90));
