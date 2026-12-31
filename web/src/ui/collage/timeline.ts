import { FLOW_COMPOSITION_ORDER, FLOW_ORIGINAL_STYLES, FLOW_MG_STYLES } from '../flowMg';
import { flowHash, moveFor } from '../flowMotion';
import { createFlowPicker, type FlowHistory } from '../flowRotation';
import type { FlowSettings } from '../flowSettings';
import type { LumiereSongInput } from '../lyricStage';
import { sample } from '../letterStage/inkMath';
import { scoreSong } from '../letterStage/score';
import type { StageSegment } from '../letterStage/layout';

type Caption = {
  start:number; end:number; letters:StageSegment[]; page:number; card:boolean;
};
export type Spread = Caption & {
  id:string; ids:number[]; move:ReturnType<typeof moveFor>; until:number; lead:number;
};

function captions(song:LumiereSongInput, whole:boolean):Caption[] {
  const rows=scoreSong(song,[],false,whole?'whole':'split',5);
  const result:Caption[]=[];
  let last=0;
  for (const row of rows) {
    const letters:StageSegment[]=[];
    let space=false;
    for(const g of row.letters){
      if(!g.char.trim()){space=true;continue;}
      letters.push({...g,spaceBefore:space || g.spaceBefore});
      space=false;
    }
    if(!letters.length)continue;
    // Keep simultaneous vocals together so a zero-length cut can't swallow a line.
    const prev=result.at(-1);
    if(prev && row.startTime-prev.start<.095) {
      letters[0].spaceBefore=true;
      prev.letters.push(...letters);
      prev.end=Math.max(prev.end,row.endTime);
    } else {
      result.push({letters,start:row.startTime,end:row.endTime,page:row.page,card:false});
    }
    last=Math.max(last,row.endTime);
  }
  const duration=Math.max(last,song.durationMs/1000);
  // Instrumental passages keep moving without inventing timed lyrics.
  const timeline:Caption[]=[];
  function interlude(start:number,stop:number){
    for(let time=start;time<stop-.25;time+=6.4)
      timeline.push({start:time,end:Math.min(time+6.4,stop),letters:[],page:timeline.length,card:false});
  }
  const zero=(song.lyricOffsetMs||0)/1000;
  let cursor=zero;
  // Use the same printed spread as the ending. The first vocal still owns
  // its original cut, including the camera handoff at the exact onset.
  const first=result[0]?.start;
  if(first-zero>=1.15){
    cursor=Math.min(first,zero+7);
    timeline.push({start:zero,end:cursor,letters:[],page:0,card:true});
  }
  for(const line of result){
    if(line.start-cursor>3.4 || (!timeline.length && line.start-zero>.7))interlude(cursor,line.start);
    timeline.push(line);
    cursor=Math.max(cursor,line.end+.55);
  }
  if(!result.length) interlude(0,Math.max(1,duration-5));
  const start=result.length?last+.7:Math.max(.65,duration-5);
  timeline.push({start,end:Math.max(start+4,duration),letters:[],page:timeline.length,card:true});
  return timeline;
}

export function buildSpreads(song:LumiereSongInput,s:FlowSettings,seed:string,history:FlowHistory):Spread[] {
  const lines=captions(song,s.wholeLineLyrics);
  const select=createFlowPicker(s.mgSelection.length?s.mgSelection:FLOW_COMPOSITION_ORDER,seed,history);
  const base=createFlowPicker(FLOW_ORIGINAL_STYLES.map(x=>x.id),seed+'-paper',history);
  const effects=createFlowPicker(FLOW_MG_STYLES.map(x=>x.id),seed+'-motion',history);
  return lines.map((line,i)=>{
    const id=song.trackKey+'/'+i;
    let ids:number[];
    if(s.mgPlayback==='rotate') ids=[select()];
    else if(s.mgSelection.length) ids=s.mgSelection;
    else {
      ids=[base()];
      if(flowHash(seed+id)/4294967296<s.mgMix)
        for(let k=0;k<s.mgLayers;k++)ids.push(effects(ids));
    }
    const until=lines[i+1]?.start??line.end;
    // lead = 这一句开始唱之后的换版时长：下一句开口才启动转场，不再提前入场。
    const gap=i===0?0:line.start-lines[i-1].start;
    // 换版窗口不跨过下一句：最多占句距的 92%，避免连续三版同时在场。
    const lead=i===0?0:Math.min(1.15,Math.max(.3,gap*.72),gap*.92);
    // 每个版用各自的 id 取随机运镜：随机模式/随机方向时每句都会有变化。
    return {...line,id,ids,until,lead,move:moveFor(id,s,seed)};
  });
}

export function spreadAt(plan:Spread[],time:number) {
  let first=0,last=plan.length;
  while(first+1<last){
    const mid=(first+last)>>1;
    if(plan[mid].start<=time)first=mid;
    else last=mid;
  }
  return first;
}

/** 换版过渡时长：按这一版自身句距缩放，用于旧版淡出、清理与「上一版推出去」的窗口。 */
export function handoffSpan(plan:Spread[], index:number):number {
  if(index<0 || !plan[index]) return 0;
  const row=plan[index];
  const next=plan[index+1];
  if(!next) return 0;
  const gap=Math.max(.08, row.until-row.start);
  return Math.min(1.05, Math.max(.24, gap*.58));
}

/** 临界阻尼弹簧的二维采样：位置与速度在换目标时保持连续，方便连续快速换句。 */
export const SPREAD_RATE = 2.35;
type SpringTurn = {
  time:number; fromX:number; fromY:number; targetX:number; targetY:number;
  velocityX:number; velocityY:number; rate:number;
};
function springSample(turn:SpringTurn, time:number) {
  const dt=Math.max(0,time-turn.time);
  const dx=turn.fromX-turn.targetX, dy=turn.fromY-turn.targetY;
  const sx=turn.velocityX+turn.rate*dx, sy=turn.velocityY+turn.rate*dy;
  const decay=Math.exp(-turn.rate*dt);
  return {
    x:turn.targetX+(dx+sx*dt)*decay,
    y:turn.targetY+(dy+sy*dt)*decay,
    velocityX:(turn.velocityX-turn.rate*sx*dt)*decay,
    velocityY:(turn.velocityY-turn.rate*sy*dt)*decay,
  };
}
function entryTurn(row:Spread):SpringTurn {
  const angle=row.move.flowAngle;
  const dirX=Math.cos(angle), dirY=Math.sin(angle);
  return {
    time:row.start, fromX:-dirX, fromY:-dirY, targetX:0, targetY:0,
    velocityX:SPREAD_RATE*dirX, velocityY:SPREAD_RATE*dirY, rate:SPREAD_RATE,
  };
}

/** 一版的归一化二维位移系数（乘 width/height 与 SLIDE_TRAVEL*intensity 后使用）。
 *  入场从 -1 沿自己的入场方向指数缓出滑向画面正中，速度持续衰减但不会在下一句开口前归零；
 *  下一句开口的瞬间以当时的位移和速度接手，目标改成下一句的退场方向（B 推 A 出去），
 *  因此长句会稳稳居中，快速连续换句时画面一直在流，不会「停稳→再起步」。 */
export function spreadTrack(plan:Spread[], index:number, time:number) {
  const row=plan[index];
  if(!row) return {x:0,y:0,velocityX:0,velocityY:0};
  const entry=entryTurn(row);
  if(time<row.start) return {x:entry.fromX,y:entry.fromY,velocityX:0,velocityY:0};
  const next=plan[index+1];
  if(!next || time<row.until) return springSample(entry,time);
  const boundary=springSample(entry,row.until);
  const angle=spreadExitAngle(plan,index);
  const exit:SpringTurn={
    time:row.until, fromX:boundary.x, fromY:boundary.y,
    targetX:Math.cos(angle), targetY:Math.sin(angle),
    velocityX:boundary.velocityX, velocityY:boundary.velocityY, rate:SPREAD_RATE,
  };
  return springSample(exit,time);
}

/** 旋转运镜版的退场推力（0→1，临界阻尼从静止起步），方向由 spreadExitAngle 给出。 */
export function spreadExit(plan:Spread[], index:number, time:number):number {
  const row=plan[index];
  if(!row || !plan[index+1]) return 0;
  const dt=time-row.until;
  if(dt<=0) return 0;
  const rt=SPREAD_RATE*dt;
  return 1-(1+rt)*Math.exp(-rt);
}

/** 一版的生命周期：当前版一直画，旧版在自己的退场过渡（handoffSpan）结束前继续参与淡出。 */
export function spreadActive(plan:Spread[], time:number):number[] {
  const at=spreadAt(plan,time);
  const active:number[]=[at];
  for(let i=at-1;i>=0;i--){
    const row=plan[i];
    if(time>row.until+1.06) break;
    if(time<row.until+handoffSpan(plan,i)) active.unshift(i);
  }
  return active;
}

/** A 版退场时沿 B 版的入场方向被推出去；B 是旋转运镜（无方向）时退回 A 自己的方向。 */
export function spreadExitAngle(plan:Spread[], index:number):number {
  const row=plan[index];
  if(!row) return 0;
  const next=plan[index+1];
  if(!next || next.move.cameraMotion==='rotation') return row.move.flowAngle;
  return next.move.flowAngle;
}

/** 每一版文字选一种退场手势（每行固定由自己的 id 决定，回拖与重播稳定）。 */
export function spreadExitStyle(seed:number):number {
  return Math.floor(sample(seed,0,101)*6)%6;
}

/** 旧接口：一版位移在自身入场方向上的投影（用于回拖与旧测试）。 */
export function spreadOffset(plan:Spread[], index:number, time:number):number {
  const track=spreadTrack(plan,index,time);
  const angle=plan[index]?.move.flowAngle??0;
  return track.x*Math.cos(angle)+track.y*Math.sin(angle);
}

// One measured run per caption. Syllable timing and visual emphasis are independent.
export function typeset(row:Spread,w:number,h:number,scale:number,measure:(ch:string)=>number) {
  const letters=row.letters;
  const focus=letters[flowHash(row.id)%letters.length]?.wordIndex;
  let x=0;
  const units=letters.map((g,i)=>{
    const size=g.wordIndex===focus?1:.6+.17*(flowHash(row.id+i)%100)/100;
    const width=measure(g.char)*size;
    if(i && g.spaceBefore) x+=.32;
    const center=x+width*.5;
    x+=width+.015;
    return {g,center,size};
  });
  const strength=(flowHash(row.id+'-weight')%100)/100;
  const max=Math.min(h*(.142+.13*strength**2),w*.196);
  const size=Math.min(max*scale,w*.76/Math.max(.1,x));
  return units.map(({g,center,size:factor})=>({g,x:(center-x/2)*size,y:0,size:factor*size}));
}
