import { songCredit } from '../songCredits';
import { DEFAULT_LYRIC_THEME, type StageTheme, type LumiereSongInput } from '../lyricStage';
import { lyricFontStack, lyricFontStackOf } from '../lyricFont';
import { setFxOwner, type FxOwner, type overlapStyleOf } from '../overlapSettings';
import * as flashSettings from '../wenflashSettings';
import { hashStageSeed, inkNumber, mixColors, sample } from './inkMath';
import { arrangementFor, placeLetters, type StageLineAnchor, type StageGlyphPlacement } from './layout';
import { buildPhrase, type StageShotView } from './phrase';
import { paintPhrase, heldExitSeconds } from './frame';
import { Rig } from './rig';
import { matteTrack } from './motion';
import { scoreSong } from './score';
import { printPass } from './print';
import type { Container, Application, Filter } from 'pixi.js';

type Style = ReturnType<typeof overlapStyleOf> & {wenflashLayout?:flashSettings.WenflashLyrics; textureResolution?:number};

function nextAnchor(glyphs:StageGlyphPlacement[]):StageLineAnchor | null {
    const tail=glyphs.at(-1);
    if(!tail)return null;
    const lineLeft=Math.min(...glyphs.map(g=>g.x-g.width/2));
    const lineRight=Math.max(...glyphs.map(g=>g.x+g.width/2));
    const lineTop=Math.min(...glyphs.map(g=>g.y-g.fontSize/2));
    const lineBottom=Math.max(...glyphs.map(g=>g.y+g.fontSize/2));
    return {left:tail.x-tail.width/2,bottom:tail.y+tail.fontSize/2,lineLeft,lineRight,lineTop,lineBottom,
        centerX:(lineLeft+lineRight)/2,centerY:(lineTop+lineBottom)/2,fontSize:tail.fontSize};
}

function release(layer:Container, views:Iterable<StageShotView>) {
    const filters=new Set<Filter>();
    function collect(node:Container) {
        node.filters?.forEach(filter=>filters.add(filter));
        node.children.forEach(collect);
    }
    collect(layer);
    // A blur can be detached while a glyph is sharp. Its owner still needs to free it.
    for (const view of views) {
        for (const detail of [view.bracket, view.underline, view.marquee, view.bottomLine]) {
            if (detail) filters.add(detail.blur);
        }
        for (const glyph of view.glyphs) {
            if (glyph.sungBlur.filter) filters.add(glyph.sungBlur.filter);
            if (glyph.glow?.filter) filters.add(glyph.glow.filter);
            if (glyph.glow?.gradient) filters.add(glyph.glow.gradient.filter);
        }
    }
    layer.destroy({children:true});
    filters.forEach(f=>f.destroy());
}

function compose(pixi:typeof import('pixi.js'), app:Application, host:HTMLElement, song:LumiereSongInput,
    theme:StageTheme, cover:string[], style:Style, flash:boolean) {
    const {width,height}=app.screen;
    const fx=style.overlap;
    // 无封面时 fallbackColors 返回 hsl()。在建场时借排字画布统一成 RGB，逐帧绘制不再解析 CSS。
    const canvas=document.createElement('canvas').getContext('2d')!;
    const toInk=(value:string)=>{
        if (/^#[0-9a-f]{6}$/i.test(value)) return value;
        canvas.fillStyle='#808080';
        canvas.fillStyle=value;
        return '#'+inkNumber(canvas.fillStyle).toString(16).padStart(6,'0');
    };
    const colors=cover.length>=2?cover.map(toInk):['#7c8fff','#ee729d','#65d7bf','#ffc577'];
    const palette=fx.followCover?{paper:mixColors(colors[0],'#000000',.78),ink:mixColors(colors[0],'#ffffff',.6),
        accent:colors[1],colors}:{ink:toInk(fx.ink),paper:toInk(fx.paper),accent:toInk(fx.accent)};
    const root=new pixi.Container();
    const motion=fx.glyphMotion;
    const rig=new Rig(pixi,root,width,height,{host,glyphsOnly:flash,motion},palette);
    const press=new pixi.Container();
    const index=root.getChildIndex(rig.page);
    press.addChild(rig.page);
    root.addChildAt(press,index);
    const print=printPass(pixi,style);
    press.filters=[print];
    press.filterArea=new pixi.Rectangle(0,0,width,height);
    const layout=flash?(style.wenflashLayout??flashSettings.wenflashLayout()):fx.splitLyrics?'split':'whole';
    const score=scoreSong(song,cover.length>=2?[colors[1],colors[0],colors[2]??colors[0]]:[theme.accentColor,theme.primaryColor,theme.secondaryColor].map(toInk),flash,layout,flashSettings.wenflashPhraseSize(),flashSettings.currentWenflashSettings().order);
    const fontFallback='"Microsoft YaHei", "PingFang SC", sans-serif';
    const themeFace=theme.fontFamily?.trim();
    const fontFamily=themeFace
        ? lyricFontStackOf(themeFace,fontFallback)
        : lyricFontStack(fontFallback,song.lines.map(line=>line.text).join(' '),flash?'wenflash':'overlap');
    const ctx={canvas,face:fontFamily,weight:fx.fontWeight};
    const ranges=flashSettings.wenflashLineShuffleRanges();
    let anchor:StageLineAnchor|null=null;
    const sequence=score.map(shot=>{
        const mode=flash?flashSettings.wenflashArrangement():'horizontal';
        const arrangement=arrangementFor(mode,shot.slices[0].lineIndex);
        // Keep the historical page key as data so existing tracks retain their seeded artwork.
        const seed=hashStageSeed(song.trackKey+':tempera-p'+shot.page)+97*shot.ordinal;
        const baseFontSize=fx.sizeScale*(flash ? .8 + .15*sample(seed,0,1) : 1)*Math.min(150,Math.max(34,1.5*width/Math.max(5,1.05*shot.letters.length)));
        const letters=placeLetters({ctx,baseFontSize,width,height,seed,
            lines:[shot.letters],
            direction:arrangement==='vertical'?'vertical':'horizontal',previousLineAnchor:anchor,
            linePlacement:flash?flashSettings.wenflashLinePlacement():'follow',
            lineDirection:flashSettings.wenflashLineDirection(),lineDirectionMode:flashSettings.wenflashLineDirectionMode(),
            lineShuffleDirMin:ranges.direction.min,lineShuffleDirMax:ranges.direction.max,
            lineShuffleRandMin:ranges.random.min,lineShuffleRandMax:ranges.random.max,
            lineShuffleSeed:hashStageSeed(song.trackKey),entryRotation:flash?flashSettings.wenflashEntryRotation():0,
            lineRotation:flash?flashSettings.wenflashLineRotation():0},
            arrangement==='graphic'?flashSettings.wenflashGraphicShape():null,fx.glyphSettleStretch,flash,fx.sizeScale);
        if(flash)anchor=nextAnchor(letters);
        return {shot,letters,arrangement,baseFontSize,seed};
    });
    const follow=flash && flashSettings.wenflashArrangement()!=='graphic';
    const rollGain=follow ? -motion*flashSettings.wenflashCameraRotation() : 1;
    const matteAngle=matteTrack(flash ? sequence.map(({shot, letters}) => ({
        start:shot.startTime, end:shot.endTime, angle:rollGain*(letters[0]?.lineRotation??0),
    })) : [], flashSettings.wenflashCameraOverlap());
    // A jump needs only the currently retained phrases, even near the end of a long song.
    const retained: number[] = [];
    for (const item of sequence) retained.push(Math.max(item.shot.holdUntil, retained.at(-1) ?? -Infinity));
    const active=new Map<number,StageShotView>();
    function getView(i:number) {
        const item=sequence[i];
        if(!item)return null;
        let view=active.get(i);
        if(!view){
            view=buildPhrase(pixi,item.shot,item.letters,{programSeed:song.trackKey,glyphsOnly:flash,
                width,height,shotIndex:item.shot.page*32+item.shot.ordinal,fontWeight:fx.fontWeight,fontFamily,palette,
                baseFontSize:item.baseFontSize,arrangement:item.arrangement,seed:item.seed,followingLine:score[i+1]?.slices[0].lineIndex});
            view.container.zIndex=i+1;
            rig.sceneContainer.addChild(view.container);
            active.set(i,view);
        }
        return view;
    }
    const credit=songCredit(song);
    const card=!flash && fx.titleCard && credit.title?new pixi.Container():null;
    const zero=(song.lyricOffsetMs||0)/1000;
    const first=score[0]?.startTime??Infinity;
    const last=score.reduce((t,p)=>Math.max(t,p.lyricEndTime),0);
    if(card){
        const size=Math.max(26,.11*Math.min(width,height));
        const ink=palette.ink;
        const type=(text:string,fontSize:number)=>new pixi.Text({text,style:{fontFamily,fontSize,
            fill:ink,fontWeight:'700',align:'center',wordWrap:true,breakWords:true,wordWrapWidth:width*.75}});
        const title=type(credit.title,size);
        const detail=type(credit.byline,size*.36);
        title.anchor.set(.5);
        detail.anchor.set(.5);
        const space=credit.byline?detail.height+size*.23:0;
        title.y=-space/2;
        detail.y=(title.height+size*.23)/2;
        const lines=new pixi.Graphics();
        const half=Math.max(title.width,detail.width)/2+.42*size, tall=(title.height+space)/2+.3*size;
        card.scale.set(Math.min(1,height*.32/tall,width*.46/half));
        for(const sign of [-1,1]) {
            lines.moveTo(sign*(half-.28*size),-tall).lineTo(sign*half,-tall)
                .lineTo(sign*half,tall).lineTo(sign*(half-.28*size),tall)
                .stroke({color:ink,width:1.6,alpha:.6});
            lines.moveTo(-sign*half*.82,sign*tall).quadraticCurveTo(sign*half*.25,sign*(tall+size*.6),
                sign*half,sign*(tall-size*.14)).stroke({color:palette.accent,width:1.6,alpha:.75});
        }
        card.addChild(lines,title,detail);
        card.position.set(width/2,height/2);
        root.addChildAt(card,root.getChildIndex(press)+1);
    }
    app.stage.addChild(root);
    return {
        rig,
        draw(time:number) {
            const tail=heldExitSeconds(flash);
            let lo=0, hi=sequence.length;
            while (lo<hi) {
                const mid=(lo+hi)>>>1;
                if(sequence[mid].shot.startTime<=time) lo=mid+1;
                else hi=mid;
            }
            const at=lo-1;
            for(let i=at; i>=0 && retained[i]+tail>=time; --i) {
                if (sequence[i].shot.holdUntil+tail>=time) getView(i);
            }
            const current=getView(at);
            const next=getView(at+1);
            for(const [i,v] of active){
                const visible=v.shot.startTime<=time && v.shot.holdUntil+tail>=time;
                v.container.visible=visible;
                if(visible)paintPhrase(v,time,width,height,motion,theme,rig.offset,fx.rackFocus>0,flash);
                else if(v!==current && v!==next) {
                    release(v.container,[v]);
                    active.delete(i);
                }
            }
            rig.draw(current,next,time,width,height,palette,score[at]?.page??0,follow,matteAngle(time));
            if(card){
                const opening=first-zero>=1.15 && time<first;
                const rise=opening?(time-zero)/.46:(time-last-.32)/.68;
                const alpha=Math.max(0,Math.min(1,rise,opening?(first-time-.14)/.48:1));
                card.alpha=alpha*alpha*(3-2*alpha);
                card.visible=alpha>0;
                card.y=height*(.5+.035*(1-card.alpha));
                rig.sceneContainer.alpha=1-card.alpha;
            }
            app.render();
        },
        dispose(){
            // Pixi 8 shares the filter input group across passes. Unbind the last
            // frame before resizing or closing the canvas releases its pooled texture.
            const input=print.groups[0];
            const empty=pixi.Texture.EMPTY.source;
            input?.setResource(empty,1);
            input?.setResource(empty.style,2);
            release(root,active.values());
            active.clear();
        },
    };
}

/** Playback and previews share the same clock. No private ticker or audio subscription. */
export function createLetterScene(onPainted:(()=>void)|undefined, onError:(error:unknown)=>void,
    initial:Style, flash:boolean, owner:FxOwner, render:(run:()=>void)=>void = run=>run()) {
    const root=document.createElement('div');
    root.className='zl-flow-scene';
    root.style.cssText='position:absolute;inset:0;overflow:hidden';
    let song:LumiereSongInput|null=null,theme=DEFAULT_LYRIC_THEME,style=initial,colors:string[]=[];
    let app:Application|undefined,pixi:typeof import('pixi.js')|undefined,scene:ReturnType<typeof compose>|undefined;
    let disposed=false,dirty=true,painted=false,position=0,nextPaint=0,scheduled=0;
    let init:Promise<void>|undefined;
    const manual:[number,number,number]=[0,0,1];
    function draw(){
        scheduled=0;
        if(disposed||!app||!pixi)return;
        render(drawFrame);
    }
    function drawFrame(){
        if(!app||!pixi)return;
        setFxOwner(owner);
        try {
            if(dirty){
                dirty=false;
                scene?.dispose();
                scene=undefined;
                const w=Math.max(1,root.clientWidth),h=Math.max(1,root.clientHeight);
                app.renderer.resize(w,h);
                root.classList.remove('is-invert-flipped');
                if(song)scene=compose(pixi,app,root,song,theme,colors,style,flash);
                scene?.rig.setManualCamera(...manual);
            }
            if(scene)scene.draw((position+(song?.lyricOffsetMs||0))/1000);
            else app.render();
            if(!painted&&scene){painted=true;onPainted?.();}
        }catch(e){onError(e);}
    }
    function invalidate(){
        dirty=true;
        if(!scheduled&&!disposed&&app)scheduled=requestAnimationFrame(draw);
    }
    const observer=new ResizeObserver(()=>{
        if(app && (root.clientWidth!==app.screen.width || root.clientHeight!==app.screen.height)) invalidate();
    });
    function ready(){
        if(!root.isConnected || disposed)return Promise.resolve();
        return init??=(async()=>{
            pixi=await import('pixi.js');
            await document.fonts.ready;
            if(disposed)return;
            const created=new pixi.Application();
            await created.init({preference:'webgl',backgroundAlpha:0,autoStart:false,autoDensity:true,
                resolution:style.textureResolution??Math.min(2,devicePixelRatio),antialias:true});
            if(disposed){created.destroy({removeView:true,releaseGlobalResources:false},{children:true});return;}
            app=created;
            root.append(created.canvas);
            observer.observe(root);
            draw();
        })().catch(onError);
    }
    return {root,ready,refresh:invalidate,
        setSong(input:LumiereSongInput|null){if(input!==song){song=input;invalidate();}},
        setStyle(next:Style){style=next;invalidate();},
        setTheme(next:StageTheme){if(next.fontFamily!==theme.fontFamily||(next.fontFamilyStack??[]).join('|')!==(theme.fontFamilyStack??[]).join('|')||next.fontWeight!==theme.fontWeight||next.accentColor!==theme.accentColor||next.primaryColor!==theme.primaryColor||next.secondaryColor!==theme.secondaryColor)invalidate();theme=next;},
        setPalette(next:string[]){if(colors.join()!==next.join()){colors=[...next];invalidate();}},
        setManualCamera(x:number,y:number,z:number){manual[0]=x;manual[1]=y;manual[2]=z;scene?.rig.setManualCamera(x,y,z);},
        resize(){void ready();},
        update(ms:number){
            if(disposed)return;
            const seek=Math.abs(ms-position)>200;
            position=Number.isFinite(ms)?Math.max(0,ms):0;
            if(!app){void ready();return;}
            const fps=flash?flashSettings.wenflashRenderFps():0;
            // Keep a frame deadline instead of starting a new interval after rendering.
            // Otherwise a 30 fps cap on a 60 Hz screen can silently drop to 20 fps.
            const now=performance.now();
            if(!dirty&&!seek&&fps>1&&now+.5<nextPaint)return;
            const interval=fps>1 ? 1000/fps : 0;
            nextPaint=(dirty||seek||Math.abs(now-nextPaint)>interval ? now : nextPaint)+interval;
            if(scheduled)cancelAnimationFrame(scheduled);
            draw();
        },
        dispose(){
            if(disposed)return;
            disposed=true;
            observer.disconnect();
            cancelAnimationFrame(scheduled);
            scene?.dispose();
            scene=undefined;
            app?.destroy({removeView:true,releaseGlobalResources:false},{children:true});
            app=undefined;
            root.remove();
        },
    };
}
