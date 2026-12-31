import { songCredit } from '../songCredits';
import type { Application, Container } from 'pixi.js';
import type { FlowSettings } from '../flowSettings';
import type { OverlapSettings } from '../overlapSettings';
import type { LumiereSongInput } from '../lyricStage';
import { cameraAt, flowCurveValue, flowDrift, flowHash, layerPose, SLIDE_TRAVEL, type FlowPose } from '../flowMotion';
import { clamp01, mixColors, sample, vertex } from '../letterStage/inkMath';
import { entryOpacity, LETTER_ENTRIES, letterPose } from '../letterStage/motion';
import { printPass } from '../letterStage/print';
import { paletteFor, paperLayer, type Pixi } from './artwork';
import { isLyricEffectTransparent } from '../lyricTransparency';
import { handoffSpan, spreadActive, spreadAt, spreadExit, spreadExitAngle, spreadExitStyle, spreadTrack, typeset, type Spread } from './timeline';

const TAU=Math.PI*2;

export function createPress(pixi:Pixi,app:Application,plan:Spread[],song:LumiereSongInput,
  settings:FlowSettings,fx:OverlapSettings,colors:string[],font:string) {
  const {width:w,height:h}=app.screen;
  const u=Math.min(w,h);
  // 内容进出场 / 换版都用同一套 cubic-bezier 曲线（默认缓出：起手带速、持续减速）。
  const ease=(x:number)=>flowCurveValue(settings.contentCurve,clamp01(x));
  // 退场单独一条曲线（默认慢起—加速—缓停）：不跟入场抢速度，读得完再被带走。
  const exitEase=(x:number)=>flowCurveValue(settings.exitCurve,clamp01(x));
  type Pose=FlowPose;
  // 整首歌一套连续漂移与视差参数：远层（纸片/几何）比歌词层移动得少，运镜因此有纵深。
  const driftSeed=`flow-drift:${song.trackKey??''}:${plan[0]?.id??''}:${plan.length}`;
  const driftAmount=settings.cameraDrift??1;
  const parallax=settings.cameraParallax??.6;
  const artDepth=1-.32*parallax;
  const typeDepth=1+.10*parallax;
  // 六种逐字退场手势（与「重合」的消散体系同源）：0 漂散、1 落字、2 内收、3 旋离、4 闪断、5 折叠压扁。
  const exitGesture=(seed:number,index:number,rx:number,ry:number)=>{
    const rand=(salt:number)=>sample(seed,index+1,salt);
    const style=spreadExitStyle(seed);
    const radius=Math.hypot(rx,ry);
    let dx=0,dy=-1,spin=0,shrink=0,fall=0;
    if(style===1){dx=(rand(41)-.5)*.7;dy=1;fall=1;}
    else if(style===2){dx=radius>.001?-rx/radius:0;dy=radius>.001?-ry/radius:-.3;shrink=.5;}
    else if(style===4){dx=(rand(41)-.5)*.15;dy=-.12;}
    else if(style===5){dx=0;dy=0;shrink=.5;}
    else if(style===3){dx=radius>.001?-ry/radius:.4;dy=radius>.001?rx/radius:.4;spin=1.1;}
    else{
      const angle=-Math.PI/2+(sample(seed,0,37)-.5)*Math.PI*1.5+(rand(41)-.5)*Math.PI*.5;
      dx=Math.cos(angle);dy=Math.sin(angle);
      if(radius>.001){dx+=rx/radius*.6;dy+=ry/radius*.6;}
    }
    const length=Math.hypot(dx,dy)||1;
    return {
      style,dx:dx/length,dy:dy/length,spin,shrink,fall,
      distance:(1.05+rand(53)*.75)*(style===1?1.35:style===2?.8:1),
      rot:(rand(79)-.5)*.4,
      driftRate:.62+sample(seed,index+1,61)*.3,
      phase:sample(seed,index+1,59)*TAU,
    };
  };
  const endTime=Math.max(1,plan.at(-1)?.until??1);
  // 整首歌镜头缓慢推近：绝对时间的连续函数，换版时不会重置。
  const zoomAt=(t:number)=>1+settings.intensity*.14*flowCurveValue(settings.cameraZoomCurve,clamp01(t/endTime));
  // 每一版独立求自己的镜头位置：临界阻尼弹簧轨迹，上一句开口时接手当前位置与速度，
  // 目标换成下一句的退场方向（B 推 A 走）。快速连续换句时轨迹不会停住再重启。
  const poseFor=(index:number,t:number,drift:FlowPose):Pose=>{
    const row=plan[index];
    const move=row.move;
    const next=plan[index+1];
    if(move.cameraMotion==='rotation'){
      const outSpan=handoffSpan(plan,index);
      const duration=Math.max(.08,row.until-row.start+outSpan);
      const p=clamp01((t-row.start)/duration);
      const pose=cameraAt(move,p,w,h,settings.intensity,settings.cameraCurve,settings.cameraZoomCurve);
      // 旋转运镜本身没有方向；B 是滑动入场时，退场同样被 B 的入场方向推出去。
      const push=next && next.move.cameraMotion==='slide'
        ? spreadExit(plan,index,t) : 0;
      const pushAngle=spreadExitAngle(plan,index);
      return {
        x:pose.x+drift.x+push*Math.cos(pushAngle)*w*SLIDE_TRAVEL*settings.intensity,
        y:pose.y+drift.y+push*Math.sin(pushAngle)*h*SLIDE_TRAVEL*settings.intensity,
        scale:pose.scale*drift.scale,
        rotation:pose.rotation+drift.rotation,
      };
    }
    const track=spreadTrack(plan,index,t);
    return {
      x:w*.5+w*SLIDE_TRAVEL*settings.intensity*track.x+drift.x,
      y:h*.5+h*SLIDE_TRAVEL*settings.intensity*track.y+drift.y,
      scale:zoomAt(t)*drift.scale,
      rotation:drift.rotation,
    };
  };
  const stack=app.stage.addChild(new pixi.Container());
  const paper=stack.addChild(new pixi.Graphics().rect(0,0,w,h).fill(0xffffff));
  const art=stack.addChild(new pixi.Container());
  const type=stack.addChild(new pixi.Container());
  // Sample the paper once for the whole caption. The mask writes nothing outside glyphs.
  const negative=settings.inversion ? new pixi.Filter({
    blendRequired:true,resolution:'inherit',
    glProgram:pixi.GlProgram.from({name:'zilux-inverted-type',vertex,fragment:`
      precision highp float;
      in vec2 vTextureCoord;
      uniform sampler2D uTexture;
      uniform sampler2D uBackTexture;
      out vec4 finalColor;
      void main(){
        float alpha=texture(uTexture,vTextureCoord).a;
        vec3 paper=texture(uBackTexture,vTextureCoord).rgb;
        finalColor=vec4((vec3(1.)-paper)*alpha,alpha);
      }`}),
  }) : null;
  if(negative){
    type.filters=[negative];
    type.filterArea=new pixi.Rectangle(0,0,w,h);
  }
  const marks=stack.addChild(new pixi.Graphics());
  if(settings.showCornerMarks){
    const d=u*.034;
    for(const sign of [-1,1]){
      const x=w*(.5+.455*sign),y=h*(.5+.436*sign);
      marks.moveTo(x-sign*d,y).lineTo(x,y).lineTo(x,y-sign*d);
    }
    marks.stroke({width:Math.max(1,u/420),color:'#ffffff',alpha:.73});
  }
  const filter=printPass(pixi,settings);
  stack.filters=[filter];
  stack.filterArea=new pixi.Rectangle(0,0,w,h);
  const canvas=document.createElement('canvas').getContext('2d')!;
  const weight=String(settings.fontWeight) as import('pixi.js').TextStyleFontWeight;
  const unit=112;
  canvas.font=weight+' '+unit+'px "'+font.split(',')[0].replaceAll('"','')+'",sans-serif';
  const measure=(str:string)=>canvas.measureText(str).width/unit;
  function label(parent:Container,str:string,color:string,size=unit){
    const text=parent.addChild(new pixi.Text({text:str,style:{
      fontFamily:font,fontSize:size,fontWeight:weight,fill:'#ffffff',padding:6,
    },resolution:settings.postProcessTextureCompression?1:Math.min(1.5,app.renderer.resolution)}));
    text.anchor.set(.5);
    text.tint=color;
    return text;
  }
  function compose(index:number){
    const row=plan[index], seed=flowHash(row.id);
    const palette=paletteFor(settings,colors,row.page);
    const board=art.addChild(new pixi.Container());
    // 纸片/几何纸层单独装进子容器：透明背景模式下整层隐藏（不销毁、不重建），
    // 只留下歌词文字、碎片字、落字墨点与角标等前景。
    const paperArt=board.addChild(new pixi.Container());
    const headline=type.addChild(new pixi.Container());
    const animate=paperLayer(pixi,paperArt,w,h,row.move.flowAngle,palette,settings,row.ids);
    const ink=palette.inks;
    const accent=(i:number)=>ink[i%ink.length];
    const printed=typeset(row,w,h,settings.sizeScale,measure);
    const letters=printed.map(({g,x,y,size},i)=>{
      const color=settings.inversion?'#ffffff':accent(g.wordIndex??i);
      const halo=g.color && fx.keywordGlow>0 && !settings.inversion?label(headline,g.char,color):null;
      const text=label(headline,g.char,color);
      const shadow=label(headline,g.char,palette.paper);
      headline.swapChildren(text,shadow);
      const random=sample(seed,i,96);
      // 逐字入场与重合完全同一套七种字形：按字取样方向、旋转、缩放与入场样式。
      const salt=i*37+7;
      const spread=(sample(seed,salt,149)-.5)*1.7;
      const magnitude=size*.6*(.55+sample(seed,salt,151)*1.05);
      const entranceAngle=Math.PI/2+spread;
      const entrance={
        enterStyle:LETTER_ENTRIES[Math.floor(sample(seed,salt,193)*LETTER_ENTRIES.length)%LETTER_ENTRIES.length],
        enterX:Math.cos(entranceAngle)*magnitude,
        enterY:Math.sin(entranceAngle)*magnitude,
        enterRotation:(sample(seed,salt,157)-.5)*.7,
        enterScale:.6+sample(seed,salt,163)*.3,
        fontSize:size,
        rotation:0,
      };
      const settle=Math.max(.34,Math.min(1.05,Math.max(.34,g.endTime-g.startTime)+settings.glyphSettleStretch*.28));
      const gesture=exitGesture(seed,i,x,y);
      return {text,shadow,halo,color,x,y,size,g,random,entrance,settle,gesture};
    });
    // 落字时溅出的墨点：与「重合」同源，每个字按自己的种子与数量，随字淡入淡出。
    const specks=headline.addChild(new pixi.Graphics());
    // Cropped oversize type and fragments of neighbouring lines live on the paper.
    // The lyric itself stays above every piece, even when many designs are selected.
    // 每个碎片有自己的入场时刻与时长，不跟镜头同步：画面先出形，字再慢慢落进来。
    const scraps:{text:ReturnType<typeof label>;x:number;y:number;alpha:number;delay:number;span:number;seed:number;rotation:number}[]=[];
    if(settings.showDecor && !row.card){
      for(let i=0;i<6;i++){
        const source=plan[index+(i%3)-1]?.letters;
        if(!source?.length)continue;
        const char=source[Math.floor(source.length*sample(seed,i,54))].char;
        const text=label(board,char,accent(i));
        const large=i===1||i===4;
        const size=large?u*(.57+.37*sample(seed,i,119)):u*(.105+.14*sample(seed,i,921));
        text.scale.set(size/unit);
        const base=large ? .077 : .21;
        text.alpha=0;
        const rotation=(sample(seed,i,100)-.5)*.58;
        text.rotation=rotation;
        const x=(sample(seed,i,9)-.5)*w;
        const y=(i<3?-1:1)*h*(.27+.17*sample(seed,i,33));
        scraps.push({text,x,y,alpha:base,delay:.12+i*.055+sample(seed,i,301)*.16,span:.5+.35*sample(seed,i,402),seed:sample(seed,i,777)*6.28,rotation});
      }
    }
    const credits=row.card||!song.lines.length;
    const creditsTexts:{text:ReturnType<typeof label>;y:number;delay:number;span:number}[]=[];
    if(credits){
      const {title,byline}=songCredit(song);
      for(const [i,str]of [title,byline].entries()){
        if(!str)continue;
        const size=Math.min(u*(i?.041:.109),w*.78/Math.max(.1,measure(str)));
        const text=label(headline,str,ink[0],Math.min(120,Math.max(16,size)));
        text.scale.set(Math.min(1,w*.8/Math.max(1,text.width)));
        const y=(i?.076:-.038)*u;
        text.y=y;
        text.alpha=0;
        creditsTexts.push({text,y,delay:.08+i*.16,span:.6});
      }
    }
    const duration=Math.max(.08,row.until-row.start);
    const next=plan[index+1];
    // 下一版从它自己的开口时刻才开始进入，旧版同一时刻才开始退出（不再提前离场）。
    // 退场窗口与换版转场对齐：旧版滑出过程中逐渐淡出，不提前消失。
    const leaveSpan=next?Math.max(.001,handoffSpan(plan,index)):Math.min(.6,duration*.6);
    const exitStart=row.until;
    function draw(t:number,artPose:Pose,typePose:Pose){
      const transparent=isLyricEffectTransparent('flow');
      paper.visible=!transparent;
      paperArt.visible=!transparent;
      const elapsed=t-row.start;
      const progress=clamp01(elapsed/duration);
      const exit=Math.max(0,t-exitStart);
      const exitT=clamp01(exit/leaveSpan);
      const tail=exitEase(exitT);
      const dxIn=Math.cos(row.move.flowAngle)*w,dyIn=Math.sin(row.move.flowAngle)*h;
      // 换版的位移完全交给共享镜头（render 里统一算）：A 退场方向取 B 的入场方向。
      // 内容物的进场各自计时：纸片/碎片/标题字都有各自的 delay 与 span，
      // 不再统一等镜头窗口，画面会先出形、字再落进来，更有呼吸。
      board.position.set(artPose.x,artPose.y);
      board.rotation=artPose.rotation;
      board.scale.set(artPose.scale);
      board.alpha=1-tail;
      board.visible=board.alpha>.001;
      if(board.visible){
        if(!transparent)animate(elapsed);
        for(const s of scraps){
          // 线性漂移贯穿整句，不用 ease 曲线：碎片到句尾也不会提前减速停住。
          const travel=progress;
          const arrive=ease(clamp01((elapsed-s.delay)/s.span));
          const bob=Math.sin(elapsed*.95+s.seed)*u*.011+Math.sin(elapsed*1.51+s.seed*1.7)*u*.005;
          const bobX=(Math.sin(elapsed*.66+s.seed*1.3)*u*.010
            +Math.sin(elapsed*1.12+s.seed*.9)*u*.0045)*settings.intensity*arrive;
          const bobY=(Math.cos(elapsed*.58+s.seed*.7)*u*.009
            +Math.sin(elapsed*1.07+s.seed*1.4)*u*.0042)*settings.intensity*arrive;
          s.text.position.set(
            s.x+dxIn*(travel-.5)*.11+bobX,
            s.y+dyIn*(travel-.5)*.11+bob+bobY+(1-arrive)*u*.02,
          );
          s.text.rotation=s.rotation+Math.sin(elapsed*.63+s.seed*.6)*.12*arrive
            +Math.sin(elapsed*.37+s.seed*1.2)*.05*arrive;
          s.text.alpha=s.alpha*arrive;
        }
      }
      const fade=tail;
      const waiting=clamp01((t-row.end)/Math.max(.15,row.until-row.end));
      headline.visible=tail<1;
      // 有歌词的行交给逐字退场（每字各自移散/收拢/闪断……），整行只保留「等下一句」的压暗；
      // 标题卡等没有逐字动画的内容仍走整块淡出。
      headline.alpha=credits
        ?(1-fade)*(1-waiting*fx.holdFade)*(1-.66*tail)
        :(1-waiting*fx.holdFade);
      for(const c of creditsTexts){
        const arrive=ease(clamp01((elapsed-c.delay)/c.span));
        c.text.alpha=arrive;
        c.text.y=c.y+(1-arrive)*u*.014;
      }
      headline.position.set(typePose.x,typePose.y);
      headline.rotation=credits?0:typePose.rotation*.62;
      headline.scale.set(typePose.scale);
      if(!headline.visible)return;
      specks.clear();
      for(const [i,{text,shadow,halo,color,x,y,size,g,random,entrance,settle,gesture}] of letters.entries()){
        // 入场和「重合」同源：按字取相位后走 letterPose 的七种字形与二次缓出；
        // 落位后仍保留 flow 自己的呼吸、轻摆、关键词发光与退场剥落。
        const age=t-g.startTime;
        if(age<0){
          text.alpha=0;
          shadow.alpha=0;
          if(halo)halo.alpha=0;
          continue;
        }
        const progress=clamp01(age/settle);
        const phase=1-(1-progress)**2;
        const pose=letterPose(entrance,phase,settings.glyphMotion);
        const alpha=entryOpacity(g,age,fx.glyphFadeSeconds);
        const pulse=Math.exp(-((age/.18)**2));
        const light=ease((t-g.startTime+.04)/.13)*(1-ease((t-g.endTime)/.28));
        const glow=g.color?light*fx.keywordGlow:0;
        // 退场：六种手势按本版种子选一种，逐字按演唱顺序错开（先唱的先走），
        // 每个字走自己的慢起—加速—缓停曲线；整行的滑出仍在共享镜头里完成。
        const order=letters.length>1?i/(letters.length-1):0;
        const depart=exitT>0?clamp01((exitT-order*.45)/.55):0;
        const blow=exitT>0?exitEase(depart):0;
        const gestureDistance=u*fx.ghostDrift*gesture.distance*blow
          *(.82+.18*sample(seed,i+1,53));
        const exitX=gesture.dx*gestureDistance
          +Math.sin(t*gesture.driftRate+gesture.phase)*u*.0045*blow;
        const exitY=gesture.dy*gestureDistance+gesture.fall*u*.05*blow
          +Math.cos(t*gesture.driftRate*.86+gesture.phase*1.3)*u*.0045*blow;
        const exitShrink=(1-gesture.shrink*blow)*(1-.12*blow);
        const squash=gesture.style===5?1-.95*blow:1;
        let exitAlpha=1;
        if(exitT>0){
          if(gesture.style===4){
            // 闪断：逐字错峰，每个字在自己的退场窗口里闪几次后消失（整行一起断电会太生硬）。
            if(depart<=0)exitAlpha=1;
            else{
              const window=Math.max(.14,Math.min(.36,leaveSpan*.55));
              const blink=depart*leaveSpan;
              if(blink>=window)exitAlpha=0;
              else{const phase=(blink/window)*4;exitAlpha=phase%1<.58?1:.08;}
            }
          }else exitAlpha=1-blow;
        }
        const letterAlpha=alpha*exitAlpha;
        const breath=(Math.sin(t*.84+i*.9)*u*.0085
          +Math.sin(t*1.37+i*.37)*u*.0034)*settings.glyphMotion*progress;
        const sway=(Math.sin(t*.61+i*.63+random*6.28)*u*.0058
          +Math.sin(t*1.03+i*.21+random*2.1)*u*.0026)*settings.glyphMotion*progress;
        const tx=x+pose.x+sway+exitX;
        const ty=y+pose.y-1.4*pulse+breath+exitY;
        const scale=size/unit*(1+.065*light+.08*glow
          +.014*Math.sin(t*.72+i*.5)*progress+.006*Math.sin(t*1.31+i*.83)*progress);
        const sx=scale*pose.scaleX*(1+.02*pulse)*exitShrink;
        const sy=scale*pose.scaleY*(1+.02*pulse)*exitShrink*squash;
        text.position.set(tx,ty);
        text.scale.set(sx,sy);
        text.rotation=pose.rotation+Math.sin(t*.68+i*.7)*.045*progress
          +Math.sin(t*.43+i*1.1+random)*.018*progress+Math.sin(t*1.17+i*.9)*.009*progress
          +gesture.rot*blow+gesture.spin*blow;
        text.alpha=letterAlpha;
        text.tint=glow>0?mixColors(color,'#ffffff',clamp01(glow)):color;
        if(halo){
          halo.position.set(tx,ty);
          halo.rotation=text.rotation;
          halo.scale.set(sx*(1+.22*light),sy*(1+.22*light));
          halo.alpha=glow*letterAlpha*.32;
        }
        shadow.position.set(tx+size*.042,ty+size*.052);
        shadow.rotation=text.rotation;
        shadow.scale.set(sx,sy);
        shadow.alpha=settings.inversion?0:letterAlpha*.4;
        if(fx.specks>0&&age>0&&age<.6){
          const grainProgress=age/.6;
          const spread=1-(1-grainProgress)*(1-grainProgress);
          const speckSeed=seed+i*131;
          const grains=Math.round(fx.specks);
          for(let grain=0;grain<grains;grain++){
            const speckAngle=sample(speckSeed,grain,151)*TAU;
            const reach=(7+sample(speckSeed,grain,157)*24)*spread;
            const speckSize=3.4*(1-grainProgress*.85)*(.7+sample(speckSeed,grain,163)*.9);
            specks.circle(tx+Math.cos(speckAngle)*reach,
              ty+Math.sin(speckAngle)*reach-4*grainProgress,speckSize)
              .fill({color,alpha:.8*(1-grainProgress)*letterAlpha});
          }
        }
      }
    }
    return {draw,palette,board,headline,dispose(){board.destroy({children:true});headline.destroy({children:true});}};
  }
  const live=new Map<number,ReturnType<typeof compose>>();
  return {
    render(t:number){
      const at=spreadAt(plan,t);
      const current=plan[at];
      const active=spreadActive(plan,t);
      // 绝对时间的连续漂移（平移/滚转/呼吸缩放），叠加在换版镜头之上，句内也不会静止。
      const drift=flowDrift(driftSeed,t,w,h,settings.intensity,driftAmount);
      for(const [i,view] of live)if(!active.includes(i)){view.dispose();live.delete(i);}
      const views=active.map(i=>{
        let view=live.get(i);
        if(!view){view=compose(i);live.set(i,view);}
        return view;
      });
      // Re-establish painter order after a backwards seek.
      views.forEach((view,k)=>{
        if(art.children[k]!==view.board)art.setChildIndex(view.board,k);
        if(type.children[k]!==view.headline)type.setChildIndex(view.headline,k);
      });
      views.forEach((view,k)=>{
        const i=active[k]!;
        const base=poseFor(i,t,drift);
        view.draw(t,layerPose(base,artDepth,w,h),layerPose(base,typeDepth,w,h));
      });
      const p=live.get(at)!.palette;
      // 配色随上一版的淡出过渡：从上一版纸色混到当前版，淡出结束完全切换。
      const previous=at>0 && t<plan[at-1].until+Math.max(.001,handoffSpan(plan,at-1));
      const from=previous?live.get(at-1)?.palette??p:p;
      const mixSpan=previous?Math.max(.08,handoffSpan(plan,at-1)):.08;
      const mix=previous?ease(clamp01((t-current.start)/mixSpan)):1;
      paper.tint=mixColors(from.paper,p.paper,mix);
      marks.tint=mixColors(from.contrast,p.contrast,mix);
      marks.position.set(drift.x*.5,drift.y*.5);
      app.render();
      return {row:current,color:p.inks[0]};
    },
    dispose(){
      const input=filter.groups[0],empty=pixi.Texture.EMPTY.source;
      input?.setResource(empty,1);
      input?.setResource(empty.style,2);
      if(negative) input?.setResource(empty,3);
      stack.destroy({children:true});
      negative?.destroy();
      filter.destroy();
      live.clear();
    },
  };
}
