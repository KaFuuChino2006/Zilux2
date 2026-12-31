'use strict';
/**
 * 桌面背景歌词「封面在左」的布局回归契约。
 *
 * 旧实现里 `.lyrics-left` 还沿用主歌词页的 `width:clamp(220px,26vw,380px)`，
 * 绝对定位的歌曲信息于是以这条 380px 窄列为右边界，长标题大半跑到屏幕左侧之外被裁掉。
 * 现在歌曲信息进入正常文档流：上方是信息、下方是自适应剩余高度的歌词列，
 * 小屏和竖屏下也不会互相遮挡。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'src', 'styles', 'app.css'), 'utf8');

test('背景歌词封面在左：信息与歌词上下分区，不靠绝对定位压在一起', () => {
  assert.match(
    css,
    /\.lyrics-view\.is-background-lyrics\.is-bg-cover-left:not\(\.is-lumiere\) \.lyrics-frame\{[^}]*flex-direction:column[^}]*align-items:flex-end/,
    'frame 必须纵向排：先信息后歌词',
  );
  assert.match(
    css,
    /\.lyrics-view\.is-background-lyrics\.is-bg-cover-left:not\(\.is-lumiere\) \.lyrics-frame\{[^}]*padding:clamp\(20px,4vh,96px\)[^}]*!important/,
    '背景窗要压过主歌词页全局的 !important 内边距，否则小屏仍用旧的 5vh/8vh 留白',
  );
  assert.match(
    css,
    /\.lyrics-view\.is-background-lyrics\.is-bg-cover-left:not\(\.is-lumiere\) \.lyrics-left\{[^}]*position:static[^}]*width:min\(100%,clamp\(340px,42vw,1500px\)\)/,
    '.lyrics-left 必须回到文档流并撑满歌词列可用宽，不能保留 380px 旧列宽',
  );
  assert.match(
    css,
    /\.lyrics-view\.is-background-lyrics\.is-bg-cover-left:not\(\.is-lumiere\) \.lyrics-meta\{[^}]*position:static[^}]*width:100%/,
    '歌曲信息相对信息列排布，不能再次绝对定位到窄列外',
  );
  assert.match(
    css,
    /\.lyrics-view\.is-background-lyrics\.is-bg-cover-left:not\(\.is-lumiere\) \.lyrics-right\{[^}]*flex:1 1 0[^}]*min-height:0/,
    '歌词列吃掉剩余高度，小屏不顶到歌曲信息上',
  );
  assert.match(
    css,
    /\.lyrics-view\.is-background-lyrics\.is-bg-cover-left:not\(\.is-lumiere\) \.lyrics-right\{[^}]*align-self:flex-end/,
    '纵向 flex 中必须收回继承自基类的 align-self:stretch，列宽才不会被拉满',
  );
});

test('背景歌词封面在左：字号同时受视口宽高约束，窄屏/竖屏不挤爆列宽', () => {
  assert.match(
    css,
    /\.lyrics-view\.is-background-lyrics\.is-bg-cover-left:not\(\.is-lumiere\) \.lyrics-right \.lyric-line\{[^}]*font-size:clamp\(26px,min\(3\.3vh,4\.6vw\),62px\)/,
  );
  assert.match(
    css,
    /\.lyrics-view\.is-background-lyrics\.is-bg-cover-left:not\(\.is-lumiere\) \.lyrics-right \.lyric-line\.is-active\{[^}]*font-size:clamp\(30px,min\(3\.9vh,5\.6vw\),74px\)/,
  );
  assert.match(
    css,
    /\.lyrics-view\.is-background-lyrics\.is-bg-cover-left:not\(\.is-lumiere\) \.lyrics-title\{[^}]*font-size:clamp\(20px,min\(2\.5vh,2\.2vw\),44px\)/,
  );
});

test('软件内歌词页封面在左同样撑满整宽后再定位歌曲信息', () => {
  assert.match(
    css,
    /\.lyrics-view\.is-cover-left:not\(\.is-background-lyrics\):not\(\.is-lumiere\) \.lyrics-left\{[^}]*width:100%;height:100%/,
  );
  assert.match(
    css,
    /\.lyrics-view\.is-cover-left:not\(\.is-background-lyrics\):not\(\.is-lumiere\) \.lyrics-meta\{[^}]*right:clamp\(20px,6vw,220px\)/,
  );
});
