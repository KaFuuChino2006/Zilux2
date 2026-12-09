import fs from 'node:fs';

const path = 'web/src/styles/ui-template.css';
let css = fs.readFileSync(path, 'utf8');
const before = css.length;
const crlf = css.includes('\r\n');
if (crlf) css = css.replace(/\r\n/g, '\n');
const done = [];
function rep(from, to, label, expect = 1) {
  const n = css.split(from).length - 1;
  if (n !== expect) throw new Error(`${label}: expected ${expect} got ${n}`);
  css = css.split(from).join(to);
  done.push(label);
}

// 换封面：去掉两处 blur（大图逐帧重模糊）
rep(`  transition: opacity 0.5s cubic-bezier(.4, 0, .2, 1), transform 0.5s cubic-bezier(.4, 0, .2, 1), filter 0.5s cubic-bezier(.4, 0, .2, 1);`,
  `  transition: opacity 0.5s cubic-bezier(.4, 0, .2, 1), transform 0.5s cubic-bezier(.4, 0, .2, 1);`,
  'fx hero img transition');
rep(`  transform: scale(0.94);
  filter: blur(7px);
  opacity: 0;`,
  `  transform: scale(0.94);
  opacity: 0;`,
  'fx hero is-out blur');
rep(`  transition: opacity var(--motion-fast) var(--motion-ease), transform var(--motion-fast) var(--motion-ease), filter var(--motion-fast) var(--motion-ease);`,
  `  transition: opacity var(--motion-fast) var(--motion-ease), transform var(--motion-fast) var(--motion-ease);`,
  'fx hero is-out transition');
rep(`@keyframes fx-hero-zoom {
  from {
    transform: scale(1.18) translateY(10px);
    filter: blur(14px);`,
  `@keyframes fx-hero-zoom {
  from {
    transform: scale(1.18) translateY(10px);`,
  'fx-hero-zoom blur');
rep(`    filter: none;
`, ``, 'fx-hero-zoom blur end');

// 首页标签入场：去掉 letter-spacing（逐帧布局）与 blur
rep(`@keyframes fx-home-label-in {
  0%   { opacity: 0; transform: translate3d(-10px, 8px, 0); filter: blur(6px); letter-spacing: 0.22em; }
  60%  { opacity: 1; letter-spacing: 0.08em; }
  100% { opacity: 1; transform: translate3d(0, 0, 0); filter: blur(0); letter-spacing: 0.05em; }
}`,
  `@keyframes fx-home-label-in {
  0%   { opacity: 0; transform: translate3d(-10px, 8px, 0); }
  60%  { opacity: 1; }
  100% { opacity: 1; transform: translate3d(0, 0, 0); }
}`,
  'fx-home-label-in layout');

// 滚动收封面：top 布局动画 → transform 位移（等价，只动合成层）
rep(`.fx-cards {
  top: calc((var(--fx-cover-h) - var(--fx-cards-overlap)) * (1 - var(--fx-collapse, 0)));
}`,
  `.fx-cards {
  top: calc(var(--fx-cover-h) - var(--fx-cards-overlap));
  transform: translate3d(0, calc((var(--fx-cover-h) - var(--fx-cards-overlap)) * var(--fx-collapse, 0) * -1), 0);
}`,
  'fx-cards top->transform');

// 每帧变量变化时不再重启 opacity 过渡
rep(`  opacity: calc(1 - var(--fx-collapse, 0) * 1.15);
  transition: opacity 0.08s linear;`,
  `  opacity: calc(1 - var(--fx-collapse, 0) * 1.15);`,
  'fx-cover transition');

fs.writeFileSync(path, crlf ? css.replace(/\n/g, '\r\n') : css);
console.log('applied', done.length, 'bytes', before, '->', css.length);
