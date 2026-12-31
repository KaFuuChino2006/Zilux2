import { lyricFontStack } from './lyricFont';
import { smooth, type Frame, type Pen } from './pmvCamera';
import { saturate, type Shot, type Syllable } from './pmvScore';
import { bloom, line } from './pmvSet';

const serif = 'Georgia, "STZhongsong", "Songti SC", "SimSun", "Yu Mincho", serif';
const sans = '"Segoe UI", "Microsoft YaHei", "Zilux2 Sans SC", sans-serif';
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const punct = /^\p{P}+$/u;
const graphemes = new Intl.Segmenter(undefined, {granularity:'grapheme'});

interface Run {
  word: Syllable;
  width: number;
  gap: number;
}

// Balance rows using ink widths, then prefer natural language boundaries.
// Widths are in em units so resizing never changes the vocal timeline.
function wrap(runs: Run[], count: number) {
  const rows: Run[][] = [];
  const width = (r: Run) => r.width+r.gap;
  let left = runs.reduce((sum,r) => sum+width(r),0);
  let first = 0;
  for (let row=0;row<count-1;row++) {
    let best = Infinity, cut = first, total = 0;
    const ideal = left/(count-row);
    for (let i=first;i<runs.length-(count-row-1);i++) {
      total+=width(runs[i]);
      const next = runs[i+1].word;
      const cost = Math.abs(total-ideal)
        + (punct.test(next.text) || /[（「『【《“‘(\[]$/u.test(runs[i].word.text) ? 4 : next.boundary ? 0 : 1.32)
        - (next.space || punct.test(runs[i].word.text) ? .42 : 0);
      if (cost<best) { best=cost; cut=i+1; }
    }
    const slice = runs.slice(first,cut);
    rows.push(slice);
    for (const r of slice) left-=width(r);
    first=cut;
  }
  rows.push(runs.slice(first));
  return rows;
}

function captions(g: Pen,text: string,width: number,size: number) {
  const font = '500 100px '+lyricFontStack(sans,text,'pmv');
  g.font=font;
  const measure = (s: string) => g.measureText(s).width*.01;
  const rows = [text];
  if (measure(text)*size>width) {
    let best=Infinity, cut=0;
    for (const c of graphemes.segment(text)) {
      if (c.index===0) continue;
      const cost=Math.abs(c.index-text.length*.5) + (cjk.test(c.segment)||!c.segment.trim() ? 0 : 6);
      if (cost<best) { best=cost; cut=c.index; }
    }
    if (cut) rows.splice(0,1,text.slice(0,cut).trim(),text.slice(cut).trim());
  }
  return { rows,font,size:Math.min(size,width/Math.max(1,...rows.map(measure))) };
}

export function compose(g: Pen, cue: Shot, w: number) {
  const {view,words,card,side} = cue;
  const portrait=w<1010;
  const impact=!card && (view==='express' || view==='orbit');
  const vertical=!portrait && !card && view==='flight'
    && words.length >= 3 && words.length<=12 && words.every(k => cjk.test(k.text));
  const italic = !cjk.test(cue.text) && !impact && /\p{Script=Latin}/u.test(cue.text);
  const font = (italic ? 'italic ' : '')+(impact ? '900 ' : '400 ')+'100px '
    +lyricFontStack(impact ? '"Arial Black", '+sans : serif,cue.text,'pmv');
  g.font=font;
  const sideShot = view==='crossing' || view==='tide' || view==='city' || view==='bridge' || view==='flight';
  const zone = portrait ? .84 : vertical ? .41 : view==='crossing' ? .50 : sideShot ? .595 : view==='cabin' ? .70 : .78;
  const maxWidth = Math.min(w*zone,1350);
  const spacing = card ? .23 : impact ? .036 : words.length<=5 ? .17 : .10;
  const runs=words.map((word,i) => ({
    word,
    width: vertical ? 1 : g.measureText(word.text).width*.01,
    gap: i===0 ? 0 : word.space ? .32 : spacing,
  }));
  const measured = runs.reduce((sum,r)=>sum+r.gap+r.width,0);
  const stepped = !portrait && !vertical && !card && (view==='city' || view==='crossing') && measured>6.6;
  const preferred = portrait ? Math.min(103,w*.155) : impact ? 135 : stepped ? 97 : 82;
  const count = Math.min(runs.length, vertical ? (words.length>5 ? 2 : 1)
    : Math.min(3,Math.max(stepped ? 2 : 1,Math.ceil(measured*preferred/maxWidth))));
  const rows = wrap(runs,count);
  const lengths = rows.map(row => row.reduce((s,r,j)=>s+r.width+(j ? r.gap : 0),0));
  const lineHeight=vertical ? 1.43 : 1.24;
  const em = Math.min(
    vertical ? 118 : card ? 154 : impact ? 218 : 157,
    (vertical ? 472 : maxWidth*(stepped ? .77 : 1))/Math.max(.1,...lengths),
    (vertical ? maxWidth : portrait ? 375 : view==='express' ? 263 : 328)/(1+lineHeight*(rows.length-1)),
  );
  const cells=[];
  for (const [i,row] of rows.entries()) {
    const cross = (i-(rows.length-1)/2)*lineHeight*em;
    let pos = -lengths[i]*em*.5+(stepped ? (i/(rows.length-1)-.5)*maxWidth*.23 : 0);
    for (const [j,run] of row.entries()) {
      const size = run.width*em;
      if (j) pos += run.gap*em;
      const mid=pos+size*.5;
      cells.push({x: vertical ? -cross : mid,y: vertical ? mid : cross,word:run.word,size,row:i});
      pos+=size;
    }
  }
  const height = vertical ? Math.max(...lengths)*em : em*(1+lineHeight*(count-1));
  const baseX = w*(.5 - side*(portrait ? 0 : vertical ? .173 : view==='crossing' ? .17 : sideShot ? .116 : 0));
  const baseY = portrait ? (view==='crossing' || view==='bridge' ? 319 : view==='express' ? 359 : 406)
    : vertical ? 403 : view==='express' ? 341 : view==='cabin' || view==='orbit' ? 431
    : view==='bridge' || view==='tide' ? 347 : 389;
  const caption = captions(g,cue.subtitle,Math.min(w*(portrait ? .85 : sideShot ? .58 : .73),1210),
    Math.min(card ? 38 : 34, w*.048));
  const metrics=g.measureText('Ag');
  const baseline = (metrics.actualBoundingBoxAscent-metrics.actualBoundingBoxDescent)*.5;
  g.font=font;
  const m=g.measureText(cjk.test(cue.text) ? '星' : 'Ag');
  return {font,em,height,cells,impact,vertical,stepped,baseX,baseY,caption,baseline,
    inkY:(m.actualBoundingBoxAscent-m.actualBoundingBoxDescent)*.5,
    width:vertical ? em*(1+(rows.length-1)*lineHeight) : Math.max(...lengths)*em,
  };
}

type Layout = ReturnType<typeof compose>;

export function gleam(g: Pen,x: number,y: number,r: number,ink: string) {
  g.save(); g.translate(x,y);
  bloom(g,0,0,r*2.4,r*1.4,ink);
  g.fillStyle='#fffde4';
  g.beginPath(); g.moveTo(0,-r);
  g.quadraticCurveTo(.03*r,-.09*r,r*1.8,0);
  g.quadraticCurveTo(.03*r,.09*r,0,r);
  g.quadraticCurveTo(-.03*r,.09*r,-r*1.8,0);
  g.quadraticCurveTo(-.03*r,-.09*r,0,-r);
  g.fill(); g.restore();
}

function subtitle(g: Pen,l: Layout,f: Frame) {
  const {rows,font,size}=l.caption;
  const y=l.height*.5;
  if (f.cue.card) {
    const w = Math.min(l.width*.52,f.w*.28);
    const rule = g.createLinearGradient(-w,0,w,0);
    rule.addColorStop(0,'#fff2bd00'); rule.addColorStop(.5,'#ffe2a6'); rule.addColorStop(1,'#fff2bd00');
    g.fillStyle=rule; g.fillRect(-w,y+23,w*2,1.6);
    gleam(g,0,y+24,12,'#ffa741');
  }
  if (!f.cue.subtitle) return;
  g.save();
  g.translate(0,y+size*.55+(f.cue.card ? 53 : l.impact ? 58 : 39));
  g.scale(size/100,size/100);
  g.font=font;
  g.lineWidth=5;
  g.strokeStyle='#100b2666';
  g.fillStyle='#fff8eb';
  g.shadowBlur=6; g.shadowColor='#0c0b27';
  for (const [i,row] of rows.entries()) {
    g.strokeText(row,0,l.baseline+i*127);
    g.fillText(row,0,l.baseline+i*127);
  }
  g.restore();
}

export function lettering(g: Pen,l: Layout,f: Frame) {
  const {cue,quiet,ms}=f;
  const {em,cells,height,impact,vertical}=l;
  const span=cue.end-cue.start;
  const age=Math.max(ms-cue.start,0);
  const exit = quiet || !f.next ? 0 : (1-saturate((cue.end-ms)/Math.min(span*.16,180)))**3;
  const entry = quiet ? 0 : (1-saturate(age/Math.min(span*.33,impact ? 350 : 510)))**4;
  const ink=f.night>.72 ? '#91eeff' : '#ffcc72';
  g.save();
  g.translate(l.baseX+f.pan*.21, l.baseY+f.drift*.38);
  g.textAlign='center'; g.textBaseline='alphabetic'; g.lineJoin='round';
  // A feathered exposure under the type keeps the highlights on the sea
  // and avoids a rectangular backing strip over the picture.
  g.save();
  g.globalAlpha=cue.view==='cabin' || f.w<1010 ? .91 : .69;
  bloom(g,0,0,Math.max(l.width*.99,f.w*.36),height*.82+149,'#09081f');
  if (cue.subtitle) bloom(g,0,height*.5+55,Math.min(f.w*.66,890),111,'#0b0923');
  g.restore();
  g.globalAlpha=1-exit*.46;
  g.save();
  const drift = quiet ? 0 : (f.t-.5)*.042;
  const z = 1+drift+f.beat*.016+(impact ? entry*Math.min(.42,.94*f.w/l.width-1) : -entry*.07)+exit*.053;
  g.scale(z,z);
  if (impact) {
    g.rotate(-.067+f.roll*.15);
    g.transform(1,0,-.095,1,0,0);
  } else if (!quiet) g.rotate(f.roll*f.side*.23);

  g.font=l.font;
  const scale=em/100;
  for (const [i,cell] of cells.entries()) {
    const {word,x,y}=cell;
    const lag=i/Math.max(1,cells.length-1);
    const enter=quiet ? 0 : (1-saturate(age/Math.min(span*.27,325)-lag*.48))**3;
    const attack=ms-word.at;
    const length=Math.max(1,word.end-word.at);
    const release=ms-word.end;
    const focus=cue.card || punct.test(word.text) ? 0 :
      quiet ? +(attack>=0 && release<0) : smooth((attack+92)/142)*(1-smooth((release+44)/241));
    const hit=quiet || cue.card || attack<0 ? 0 : Math.exp(-attack/162);
    const lift=quiet ? 0 : (focus*.07+hit*.023)*em;
    const dx=vertical ? lift : (l.stepped ? (cell.row ? 1 : -1) : f.side)*enter*Math.min(impact ? 98 : 54,f.w*(impact ? .019 : .043));
    const dy=vertical ? -enter*em*.6 : enter*em*.39-lift;
    const growth=quiet ? 1 : 1+focus*.047+hit*.021;
    g.save();
    g.globalAlpha*=(1-enter*.37)*(cue.card || attack>=0 ? 1 : .90);
    g.translate(x+dx,y+dy);
    g.scale(scale*growth,scale*growth*(1-.17*enter));
    if (enter>0) g.rotate((lag-.5)*enter*.22);
    if (impact && (entry>.015 || exit>.015)) {
      g.lineWidth=1.2;
      g.strokeStyle='#ffab787a';
      g.strokeText(word.text,-(entry+exit)*22,l.inkY+(entry+exit)*11);
      g.strokeStyle='#8beeff88';
      g.strokeText(word.text,(entry+exit)*21,l.inkY-(entry+exit)*9);
    }
    g.shadowColor='#0c081c';
    g.shadowBlur=impact ? 10 : 6;
    g.shadowOffsetY=2;
    g.lineWidth=impact ? 2 : 2.7;
    g.strokeStyle='#26183488';
    g.strokeText(word.text,0,l.inkY);
    g.shadowColor=focus>.1 ? ink : '#100b29';
    g.shadowBlur=focus>.1 ? 13*focus : 3;
    g.shadowOffsetY=0;
    g.fillStyle=cue.card || attack>=0 ? '#fff8eb' : '#e4e8ff';
    g.fillText(word.text,0,l.inkY);
    if (focus>0) {
      g.globalAlpha*=focus;
      g.shadowBlur=0;
      const gradient=g.createLinearGradient(0,-52,0,44);
      gradient.addColorStop(0,'#fffffb'); gradient.addColorStop(.42,'#fff5c5'); gradient.addColorStop(1,ink);
      g.fillStyle=gradient; g.fillText(word.text,0,l.inkY);
    }
    g.restore();
    if (focus>0 && !quiet && attack>=0 && release<=0) {
      const travel=cell.size*(saturate(attack/length)-.5);
      const u=x+(vertical ? em*.55 : travel),v=y+(vertical ? travel : em*.57);
      g.save();
      g.globalAlpha*=focus;
      g.globalCompositeOperation='lighter';
      if (vertical) line(g,u,y-cell.size*.5,u,v,1.6,ink+'ac');
      else line(g,x-cell.size*.5,v,u,v,1.6,ink+'ac');
      gleam(g,u,v,em*(.063+.046*hit),ink);
      g.restore();
    }
  }
  g.restore();
  g.globalAlpha*=1-entry*.48;
  subtitle(g,l,f);
  g.restore();
}
