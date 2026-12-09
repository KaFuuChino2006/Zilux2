import fs from 'node:fs';

const path = 'web/src/styles/app.css';
let css = fs.readFileSync(path, 'utf8');
const before = css.length;
const applied = [];
function rep(from, to, label, expect = 1) {
  const n = css.split(from).length - 1;
  if (n !== expect) throw new Error(`${label}: expected ${expect} got ${n}`);
  css = css.split(from).join(to);
  applied.push(label);
}

// 1) 海报入场：去掉逐帧 blur（40-50 张海报同时滤镜，200Hz 下最贵的一项）
rep(
  `@keyframes wall-poster-in{0%{opacity:0;transform:translate3d(0, var(--motion-rise-in), 0) scale(.985);filter:blur(6px)}\nto{opacity:1;transform:none;filter:blur(0)}\n}`,
  `@keyframes wall-poster-in{0%{opacity:0;transform:translate3d(0, var(--motion-rise-in), 0) scale(.985)}\nto{opacity:1;transform:none}\n}`,
  'wall-poster-in no blur'
);

// 2) 海报 hover：不再过渡 box-shadow / filter，will-change 只在 hover 期
rep(
  `.poster{transition: transform var(--motion-base) cubic-bezier(.22,1.28,.36,1),box-shadow var(--motion-base) var(--ease),filter var(--motion-base) var(--ease),scale var(--motion-fast) var(--ease);will-change:transform}`,
  `.poster{transition: transform var(--motion-base) cubic-bezier(.22,1.28,.36,1),scale var(--motion-fast) var(--ease)}\n.poster:hover{will-change:transform}`,
  'poster transition/will-change'
);
rep(
  `.poster img{width:100%;height:100%;object-fit:cover;transition: transform var(--motion-slow) var(--motion-ease),filter var(--motion-slow) var(--motion-ease)}`,
  `.poster img{width:100%;height:100%;object-fit:cover;transition: transform var(--motion-slow) var(--motion-ease)}`,
  'poster img transition'
);
rep(
  `.poster:hover img{filter:saturate(1.08) brightness(1.05)}`,
  ``,
  'poster hover filter'
);
rep(
  `.poster:hover{transform:scale(1.125);z-index:4;box-shadow:0 22px 52px #0000009e}`,
  `.poster:hover{transform:scale(1.125);z-index:4;box-shadow:0 22px 52px #0000009e}`,
  'poster hover static shadow'
);

// 3) 歌词侧列：删掉每行常驻 blur，保留已有 opacity fade
rep(
  `  filter: blur(clamp(0px, calc(var(--d, 3) * 1.05px), 5.5px)) !important;\n`,
  ``,
  'lyrics line blur x3',
  3
);

// 4) 播放条：删 will-change:width，backdrop-filter 不再参与过渡；resizing 期关模糊
rep(
  `.playerbar{width:372px;border-radius:var(--radius-pill);contain:layout paint style;will-change:width;backdrop-filter:blur(16px);transition: width var(--motion-slow) cubic-bezier(.22,1.62,.36,1),border-radius var(--motion-slow) var(--ease),background var(--motion-quick) var(--ease),transform var(--motion-fast) var(--ease),opacity var(--motion-fast) var(--ease),backdrop-filter 220ms linear}`,
  `.playerbar{width:372px;border-radius:var(--radius-pill);contain:layout paint style;backdrop-filter:blur(16px);transition: width 260ms cubic-bezier(.22,1.3,.36,1),border-radius 260ms var(--ease),background var(--motion-quick) var(--ease),transform var(--motion-fast) var(--ease),opacity var(--motion-fast) var(--ease)}`,
  'playerbar transition'
);
rep(
  `.playerbar{width:334px;border-radius:var(--radius-pill);transition: width .98s cubic-bezier(.22,1.28,.36,1),border-radius .72s var(--ease),background var(--motion-fast) var(--ease),transform var(--motion-fast) var(--ease),opacity var(--motion-fast) var(--ease)}`,
  `.playerbar{width:334px;border-radius:var(--radius-pill);transition: width 260ms cubic-bezier(.22,1.3,.36,1),border-radius 260ms var(--ease),background var(--motion-fast) var(--ease),transform var(--motion-fast) var(--ease),opacity var(--motion-fast) var(--ease)}`,
  'playerbar width .98s'
);
rep(
  `.playerbar.is-hidden{transform:translateY(120%);opacity:0;pointer-events:none}`,
  `.playerbar.is-hidden{transform:translateY(120%);opacity:0;pointer-events:none}\n.playerbar.is-resizing{backdrop-filter:none;background:var(--panel-solid)}`,
  'playerbar is-resizing'
);

// 5) AM 背景大图：不过渡 filter，尺寸与模糊降档
rep(
  `.am-bg-art { will-change: filter, transform; transform: translateZ(0);`,
  `.am-bg-art { will-change: transform; transform: translateZ(0);`,
  'am-bg-art will-change'
);
rep(
  `  width: 170vmax; height: 170vmax; object-fit: cover;`,
  `  width: 120vmax; height: 120vmax; object-fit: cover;`,
  'am-bg-art size'
);
rep(
  `  filter: blur(var(--am-bg-blur, 72px)) saturate(var(--am-bg-sat, 2.35)) contrast(0.94) brightness(1.16);`,
  `  filter: blur(var(--am-bg-blur, 48px)) saturate(var(--am-bg-sat, 2.35)) contrast(0.94) brightness(1.16);`,
  'am-bg-art blur'
);

// 6) reduced-motion：无限动画只跑一次；最小化/挂起时暂停全部动画
rep(
  `@media(prefers-reduced-motion:reduce){*{animation-duration: .001ms!important;transition-duration: .001ms!important}\n}`,
  `@media(prefers-reduced-motion:reduce){*{animation-duration: .001ms!important;animation-iteration-count:1!important;transition-duration: .001ms!important}\n}\nhtml.is-host-parked *,html.is-host-parked *::before,html.is-host-parked *::after{animation-play-state:paused!important}`,
  'reduce + host-parked'
);

fs.writeFileSync(path, css);
console.log('applied', applied.length, 'bytes', before, '->', css.length);
