const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createTsLoader, installDom } = require('./helpers/pluginTestKit.cjs');

test('歌词专属字体优先于公共字体，语言覆盖先于主字体，清空后回退公共字体', () => {
  const dom = installDom();
  try {
    localStorage.setItem('zilux2.lyricFont', 'Global Sans');
    localStorage.setItem('zilux2.lyricFonts', JSON.stringify({ ja: 'Global JP' }));
    localStorage.setItem('zilux2.lyricFont.mode.text', JSON.stringify({ main: 'Text Sans', ja: 'Text JP' }));
    const font = createTsLoader().load('web/src/ui/lyricFont.ts');
    assert.equal(font.lyricFontFamilyForMode('text', 'ja'), 'Text JP');
    assert.equal(font.lyricFontFamilyForMode('text', 'ko'), 'Text Sans');
    assert.equal(font.lyricFontFamilyForMode('empty', 'ja'), 'Global JP');
    assert.equal(font.lyricFontFamilyForMode('empty', 'ko'), 'Global Sans');
    assert.equal(font.lyricFontStack('fallback', 'ありがとう', 'text'), '"Text JP", fallback');
    assert.equal(font.lyricFontStack('fallback', 'hello', 'empty'), '"Global Sans", fallback');

    const stage = document.createElement('div');
    font.applyLyricFontScope(stage, 'empty');
    assert.match(stage.style.getPropertyValue('--lyric-font'), /Global Sans/);
    assert.equal(stage.style.getPropertyValue('--lyric-font-ja'), '"Global JP"');
    font.applyLyricFontScope(stage, 'text');
    assert.match(stage.style.getPropertyValue('--lyric-font'), /Text Sans/);
    assert.equal(stage.style.getPropertyValue('--lyric-font-ja'), '"Text JP"');
    font.setModeFontFamily('text', '');
    font.setModeFontFamily('text', '', 'ja');
    font.applyLyricFontScope(stage, 'text');
    assert.match(stage.style.getPropertyValue('--lyric-font'), /Global Sans/);
    assert.equal(stage.style.getPropertyValue('--lyric-font-ja'), '"Global JP"');
  } finally {
    dom.cleanup();
  }
});

test('纯字主题按自身字体档和歌曲主要语言解析字体', () => {
  const dom = installDom();
  try {
    localStorage.setItem('zilux2.lyricFont', 'Global Sans');
    localStorage.setItem('zilux2.lyricFonts', JSON.stringify({ en: 'Global English' }));
    localStorage.setItem('zilux2.lyricFont.mode.text', JSON.stringify({ main: 'Text Sans', ja: 'Text JP' }));
    const stage = createTsLoader().load('web/src/ui/lyricStage.ts');
    assert.equal(stage.lumiereThemeForCover('solid', null, 'こんにちは', 'text').fontFamily, 'Text JP');
    assert.equal(stage.lumiereThemeForCover('solid', null, 'hello world', 'text').fontFamily, 'Text Sans');
    assert.equal(stage.lumiereThemeForCover('solid', null, 'hello world').fontFamily, 'Global English');
  } finally {
    dom.cleanup();
  }
});

test('纯字、房间、唱片、文闪、重合与月落星阶没有绕过专属字体解析或刷新', () => {
  const root = path.resolve(__dirname, '..', 'src', 'ui');
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  assert.match(read('lumiere.ts'), /next\.fontFamily === theme\.fontFamily/);
  assert.match(read('lumiere.ts'), /theme\.fontFamily \?\? ''/);
  assert.match(read('roomScene.ts'), /applyLyricFontScope\(root,\s*'room'\)/);
  assert.match(read('vinylScene.ts'), /applyLyricFontScope\(root,\s*'vinyl'\)/);
  assert.match(read('letterStage/scene.ts'), /lyricFontStack\(fontFallback,/);
  assert.doesNotMatch(read('letterStage/scene.ts'), /modeFont\(flash \? 'wenflash' : 'overlap'\)/);
  assert.match(read('moonfallStage.ts'), /lyricFontStack\(baseFont, caption, 'moonfall'\)/);
  assert.match(read('moonfallStage.ts'), /samplesByGlyph\.clear\(\)/);
  const viteConfig = fs.readFileSync(path.resolve(__dirname, '..', 'vite.config.ts'), 'utf8');
  assert.match(viteConfig, /manualChunks[\s\S]*src\/ui\/lyricFont\.ts[\s\S]*return 'lyricFont'/);
});
