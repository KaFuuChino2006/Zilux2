import type { Container, Graphics } from 'pixi.js';
import { drawFlowMg, FLOW_ORIGINAL_START, flowMgVariantForId } from '../flowMg';
import { flowCurveValue } from '../flowMotion';
import { clamp01, inkNumber, mixColors, parseColorChannels } from '../letterStage/inkMath';
import type { FlowSettings } from '../flowSettings';
import { cutPaper } from './forms';

export type Pixi = typeof import('pixi.js');
type Piece = {delay:number; span:number; enterDX:number; enterDY:number; drift:boolean; grow:boolean};
export interface Artwork {
  width:number; height:number; flowAngle:number; pixi:Pixi;
  palette:ReturnType<typeof paletteFor>;
  createGroup:(angle:number,x:number,y:number)=>Container;
  add:(node:Graphics,entry:Piece,parent:Container)=>void;
}

export function coverInks(candidates:string[]) {
  const ctx=document.createElement('canvas').getContext('2d')!;
  const colors=candidates.map(value=>{
    ctx.fillStyle='#778899';
    ctx.fillStyle=value;
    return '#'+inkNumber(ctx.fillStyle).toString(16).padStart(6,'0');
  });
  return colors.length>=2?colors:['#719adc','#f685a5','#85dacc','#edbf85'];
}

function light(color:string) {
  const {r,g,b}=parseColorChannels(color);
  return (r*.2126+g*.7152+b*.0722)/255;
}

export function paletteFor(s:FlowSettings,colors:string[],page:number) {
  const alternate=colors.map((_,i)=>colors[(page+i)%colors.length]);
  const [a,b,c]=s.background==='original'?['#484744','#b6b3ac','#737272']:
    s.background==='custom'?[s.accent,mixColors(s.paper,s.accent,.52),mixColors(s.ink,s.paper,.63)]:
    s.background==='lyrics'?alternate:colors;
  const paper=s.background==='original'?'#141413':s.background==='custom'?s.paper:mixColors(a,'#08070c',.83);
  const bright=light(paper)>.51;
  const base=s.text==='custom'?[s.ink]:s.text==='original'?[bright?'#141414':'#fff']:
    (s.text==='lyrics'?alternate:colors).map(color=>mixColors(color,bright?'#15131c':'#fffaf3',.69));
  const contrast=bright?'#110e17':'#fffbee';
  const inks=base.map(color=>Math.abs(light(paper)-light(color))<.42?mixColors(color,contrast,.76):color);
  return {paper,inks,blockA:a,blockB:b,blockC:c??mixColors(a,b,.5),accent:b,contrast};
}

export function paperLayer(pixi:Pixi,parent:Container,width:number,height:number,flowAngle:number,
  palette:Artwork['palette'],settings:FlowSettings,ids:number[]) {
  const nodes:{node:Graphics;entry:Piece;cx:number;cy:number}[]=[];
  const art:Artwork={
    pixi,width,height,flowAngle,palette,
    createGroup(angle,x,y){
      const layer=parent.addChild(new pixi.Container());
      layer.position.set(x-width/2,y-height/2);
      layer.rotation=angle;
      return layer;
    },
    add(node,entry,group){
      const bounds=node.getLocalBounds();
      const cx=bounds.x+bounds.width/2,cy=bounds.y+bounds.height/2;
      node.pivot.set(cx,cy);
      group.addChild(node);
      nodes.push({node,entry,cx,cy});
    },
  };
  const opacity=settings.mgOpacity/Math.sqrt(ids.length||1);
  const {mgScale:scale,mgStagger:stagger,mgDensity:density}=settings;
  if(settings.showBlocks) for(const id of ids) {
    const variant=flowMgVariantForId(id);
    if(variant!==undefined){
      drawFlowMg(art,{variant,scale,stagger,opacity,density});
      continue;
    }
    const group=art.createGroup(0,width/2,height/2);
    group.scale.set(scale);
    const {blockA,blockB,blockC,accent,paper}=palette;
    const swatches=[blockA,blockB,blockC,accent,paper];
    const form=id-FLOW_ORIGINAL_START;
    let index=0;
    cutPaper(form,density,(path,tone,stroke)=>{
      const coords=path.map((v,i)=>i%2?(v/640-.5)*height:(v/1000-.5)*width);
      const graphic=new pixi.Graphics().poly(coords,true);
      const gradient=form===16||form===20;
      const color=gradient?mixColors(blockA,blockB,clamp01(index/((form===16?18:14)*density-1))):
        mixColors(swatches[tone],paper,stroke?.12:.36);
      if(stroke)graphic.stroke({width:Math.max(1,stroke*height/640),color,alpha:opacity});
      else graphic.fill({color,alpha:opacity});
      const delay=stagger*(index%9)/16;
      art.add(graphic,{delay,span:.72,enterDX:Math.cos(flowAngle)*width*.06,
        enterDY:Math.sin(flowAngle)*height*.06,drift:index%3===1,grow:index%5===2},group);
      index++;
    });
  }
  if(settings.showDecor){
    const fine=parent.addChild(new pixi.Graphics());
    const u=Math.min(width,height),sign=ids[0]%2?1:-1;
    fine.moveTo(-width*.6,-u*.35*sign).lineTo(width*.6,u*.12*sign)
      .moveTo(-width*.52,u*.31*sign).lineTo(width*.63,-u*.32*sign)
      .stroke({color:palette.inks[0],width:1,alpha:.28});
    for(let i=0;i<5;i++){
      const x=width*(.25+i*.033)*sign,y=-height*.32,d=u*.009;
      fine.moveTo(x-d,y-d).lineTo(x+d,y+d).moveTo(x+d,y-d).lineTo(x-d,y+d);
    }
    fine.stroke({width:1.5,color:palette.inks[0],alpha:.55});
    const hatch=parent.addChild(new pixi.Graphics());
    for(let i=0;i<13;i++){
      const x=width*(-.49+i*.016);
      hatch.moveTo(x,height*.29).lineTo(x+sign*u*.14,height*.43);
    }
    hatch.stroke({width:1.6,color:palette.inks[0],alpha:.36});
  }
  return (elapsed:number)=>{
    const u=Math.min(width,height);
    for(const {node,entry,cx,cy} of nodes) {
      // 纸片进场跟随内容曲线（默认缓出）：起手带速滑入、越走越慢落位，之后接漂浮。
      const arrival=flowCurveValue(settings.contentCurve,clamp01((elapsed-entry.delay)/entry.span));
      const slide=(arrival-1)*settings.intensity;
      // 所有纸片落位后都保持可见的漂浮：两组不可公度的正弦叠加，
      // 相速度永远不为零，画面不会在入场结束后「刹停」。
      const phase=cx*.013+cy*.021+entry.delay*4.1+entry.span;
      const amp=u*(entry.drift?.026:.017)*(entry.grow?1.15:1);
      const floatX=Math.sin(elapsed*.95+phase)*amp+Math.sin(elapsed*1.61+phase*1.7)*amp*.42;
      const floatY=Math.cos(elapsed*.83+phase*1.2)*amp*.95+Math.sin(elapsed*1.43+phase*.6)*amp*.38;
      node.rotation=Math.sin(elapsed*.51+phase)*.05+Math.sin(elapsed*.83+phase*1.4)*.025;
      node.alpha=arrival;
      node.position.set(cx+entry.enterDX*slide+floatX,cy+entry.enterDY*slide+floatY);
      const breathe=1+.022*Math.sin(elapsed*.71+phase*1.1);
      node.scale.set((entry.grow?.88+.12*arrival:1)*breathe);
    }
  };
}
