const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (mod, path) => mod._compile(ts.transpileModule(fs.readFileSync(path,'utf8'), {
  compilerOptions: {module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022},
}).outputText, path);
const {placeLetters} = require('../src/ui/letterStage/layout.ts');

function layout(text, width=1600, height=960, scale=1.12, flash=false, seed=17) {
  const letters=[];
  for (const {segment} of new Intl.Segmenter('zh',{granularity:'word'}).segment(text)) {
    const wordIndex=letters.length;
    for (const char of segment) {
      const startTime=letters.length/10;
      letters.push({wordIndex,char,startTime,endTime:startTime+.1});
    }
  }
  const baseFontSize=scale*Math.min(150,Math.max(34,1.5*width/Math.max(5,1.05*letters.length)));
  const canvas={measureText(char) {
    return {width:baseFontSize*(char===' '? .28 : /[a-z]/i.test(char)? .56 : 1)};
  }};
  return placeLetters({lines:[letters],width,height,baseFontSize,seed,direction:'horizontal',
    ctx:{canvas,face:'sans-serif',weight:700}},null,1.32,flash,scale);
}

const text='我把傍晚写在车窗的雾气上，等下一班列车带我回到熟悉的街道';
test('重合长句按实际字宽换行，保留逐字时间和强调词',()=>{
  for (const [w,h] of [[1600,960],[1280,720],[460,800]]) {
    for (const seed of [1,17,23,41]) {
      const glyphs=layout(text,w,h,1.12,false,seed);
      assert.equal(glyphs.map(g=>g.char).join(''),text);
      assert.ok(glyphs.at(-1).rowIndex>0);
      assert.ok(Math.min(...glyphs.map(g=>g.fontSize)) >= Math.min(w,h)*.037);
      assert.ok(Math.max(...glyphs.map(g=>g.fontSize)) > Math.min(w,h)*.07);
      for (const [i,g] of glyphs.entries()) {
        assert.equal(g.startTime,i/10);
        assert.equal(g.endTime,i/10+.1);
        assert.ok(Math.abs(g.x-w/2)+g.width/2 <= w*.215+.001);
        if (g.char==='，') assert.equal(g.rowIndex,glyphs[i-1].rowIndex);
      }
    }
  }
});

test('重合英文长句整词换行，极长文本保持在上下两句的各自区域内',()=>{
  const line='When the morning reaches the station we will take the long way home';
  const glyphs=layout(line);
  assert.ok(glyphs.at(-1).rowIndex>0);
  for (let i=1;i<glyphs.length;i++) {
    if(glyphs[i].segmentIndex===glyphs[i-1].segmentIndex) assert.equal(glyphs[i].rowIndex,glyphs[i-1].rowIndex);
  }
  for (const g of layout(text.repeat(5),1280,720,2)) {
    assert.ok(Math.abs(g.y-360)+g.fontSize/2 < 720*.2);
  }
});

test('重合短句保持单行，长句跟随字号倍率，文闪的长句仍按原来的方向排列',()=>{
  assert.equal(layout('下一站见').at(-1).rowIndex,0);
  const size=scale=>Math.min(...layout(text,1600,960,scale).map(g=>g.fontSize));
  assert.ok(size(1.25)>size(.85));
  assert.equal(layout(text,1600,960,1.12,true).at(-1).rowIndex,0);
});
