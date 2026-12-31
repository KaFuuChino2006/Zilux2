import { extractLyricKeywords, keywordForWord } from '../keywords';
import type { LumiereSongInput } from '../lyricStage';
import type { StageSegment } from './layout';
import type { Phrase } from './phrase';
import { songCredit, vocalLines } from '../songCredits';
import { appendWenflashEndCard, type CardLine } from '../wenflashEndCard';
import { hashStageSeed, sample } from './inkMath';

type ScoreLine = Phrase & {letters:StageSegment[]; card:boolean; page:number; ordinal:number};
const credits = /^\s*(?:词|曲|作[词曲]|编曲|制作人|出品|监制|录音|混音|母带|吉他|贝斯|鼓|和声|弦乐|统筹|企划|发行|OP|SP|Lyrics?|Music|Arrang\w*|Producer|Mixed|Mastered)\s*[:：]/i;
const wordBreaks = new Intl.Segmenter('zh', {granularity:'word'});

// Timing often arrives one syllable at a time. Keep the type and colour together
// across a word without rounding its individual timestamps.
function markWords(letters: StageSegment[]) {
    let text = '';
    const offsets = letters.map(g => {
        if (g.spaceBefore) text += ' ';
        const index = text.length;
        text += g.char;
        return index;
    });
    let i = 0, wordIndex = 0;
    for (const {index, segment} of wordBreaks.segment(text)) {
        const first = i;
        while (i < offsets.length && offsets[i] < index + segment.length) {
            letters[i++].wordIndex = wordIndex;
        }
        if (i > first && segment.trim()) wordIndex++;
        else if (!segment.trim()) {
            for (let j=first; j<i; j++) letters[j].wordIndex = wordIndex-1;
        }
    }
}

// Some lyric sources hang the space on the previous token or send it as a bare
// token; an older parse can leave every word with spaceBefore=false. The line
// text still carries the original spacing, so when its characters match the
// word list, restore the missing gaps from it. Without this the rebuilt text
// glues a whole English line into one "word" and split captions stop breaking.
function alignSpaces(letters: StageSegment[], fullText: string) {
    const solid = fullText.replace(/\s+/g, '');
    let joined = '';
    for (const g of letters) if (g.char.trim()) joined += g.char;
    if (!solid || joined !== solid) return;
    let at = 0;
    let prev: StageSegment | undefined;
    for (const g of letters) {
        if (!g.char.trim()) { prev = g; continue; }
        const found = fullText.indexOf(g.char, at);
        if (found < 0) return;
        const gap = fullText.slice(at, found);
        // A whitespace grapheme of its own already draws the gap.
        if (gap && /\s/.test(gap) && !(prev && !prev.char.trim())) g.spaceBefore = true;
        at = found + g.char.length;
        prev = g;
    }
}

const graphemes = new Intl.Segmenter(undefined, {granularity:'grapheme'});

export function scoreSong(song:LumiereSongInput, palette:string[], flash:boolean,
    split:'whole'|'split'|'mixed', phraseSize:number, order:'time'|'random'|'all-random'='time') {
    const keys = extractLyricKeywords(song.lines, palette.length ? palette : null);
    const timed:CardLine[] = [];
    for (const line of vocalLines(song)) {
        if (credits.test(line.text) || !line.text.trim()) continue;
        timed.push({fullText:line.text, startTime:line.timeMs/1000,
            endTime:(line.timeMs+Math.max(20,line.durationMs))/1000,
            words:line.words.map(w=>({text:w.text,spaceBefore:w.spaceBefore,startTime:w.startMs/1000,endTime:w.endMs/1000}))});
    }
    const {title,byline,label}=songCredit(song);
    const zero=(song.lyricOffsetMs||0)/1000;
    const intro=flash && !!title && timed.length>0 && timed[0].startTime-zero>=1.4;
    if(intro){
        // A separate opening page in the same type, ink and camera as the lyrics.
        const span=Math.min(2.6,(timed[0].startTime-zero)*.48);
        timed.unshift({fullText:label,startTime:zero,endTime:zero+span,words:[]});
    }
    const endCard=flash?appendWenflashEndCard(timed,title,byline):-1;
    if(endCard>0 && song.durationMs>0){
        const stop=zero+song.durationMs/1000;
        const last=timed[endCard-1].endTime;
        const available=stop-last;
        if(available<1.45)timed.splice(endCard);
        else if(timed.at(-1)!.endTime>stop-.35){
            // On short tails, write the two credits together before the cut.
            timed.splice(endCard,2,{fullText:label,words:[],startTime:last+.28,endTime:stop-.35});
        }
    }
    const phrases:ScoreLine[]=[];
    const mixed = new Set<number>();
    if (split==='mixed') {
        const seed=hashStageSeed(song.trackKey+':mixed-lyrics');
        const pool=timed.map((_,i)=>i);
        for(let k=0;k<Math.ceil(pool.length/2);k++){
            const j=k+Math.floor(sample(seed,k,421)*(pool.length-k));
            mixed.add(pool[j]);
            pool[j]=pool[k];
        }
    }
    let page=0, ordinal=0, pageStart=0;
    timed.forEach((line,lineIndex)=>{
        const card=endCard>=0 && lineIndex>=endCard;
        const words=line.words.length?line.words:[{...line,text:line.fullText}];
        const letters:StageSegment[]=[];
        for(const word of words) {
            const parts=[...graphemes.segment(word.text)];
            const unit=Math.max(.001,word.endTime-word.startTime)/Math.max(1,parts.length);
            const color=keywordForWord(word.text,keys)?.color;
            for(const [i,{segment:char}] of parts.entries()) {
                letters.push({char,color,spaceBefore:i===0 && !!word.spaceBefore,startTime:word.startTime+i*unit,endTime:word.startTime+(i+1)*unit});
            }
        }
        alignSpaces(letters, line.fullText);
        markWords(letters);
        const count=letters.length;
        const divide=!card && !(intro && !lineIndex) && (split==='split'||mixed.has(lineIndex));
        if(lineIndex && ((intro && lineIndex===1) || lineIndex===endCard || lineIndex-pageStart>=6 ||
            line.startTime-timed[lineIndex-1].endTime>2.5 || (split==='mixed' && mixed.has(lineIndex-1)!==divide && !card))) {
            page++;
            pageStart=lineIndex;
            ordinal=0;
        }
        const ends: number[] = [];
        if (divide && !flash) {
            // Balance 2–4 captions by word count. A single word is kept intact.
            const breaks = letters.flatMap((g, i) =>
                i && g.char.trim() && g.wordIndex !== letters[i-1].wordIndex ? [i] : []);
            const groups = Math.min(breaks.length + 1, 4, Math.max(2, Math.ceil(count / 5)));
            for (let n=1; n<groups; n++) {
                ends.push(breaks[Math.round(n * (breaks.length+1) / groups)-1]);
            }
        } else if (divide) {
            const limit = Math.max(1, Math.round(phraseSize));
            // Untimed, spaced lines use words as units. Preserve the provider's
            // syllable windows when individual word timing is present.
            const spaced=!line.words.length && /\s/u.test(line.fullText) &&
                !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(line.fullText);
            if(spaced){
                let groups=0;
                for(let i=0;i<count;i++){
                    if(!letters[i].char.trim())continue;
                    if(!i || letters[i].spaceBefore || !letters[i-1].char.trim()){
                        if(groups && groups%limit===0)ends.push(i);
                        groups++;
                    }
                }
            } else {
                const latin = /[\p{Script=Latin}\p{N}]/u;
                for (let i=limit; i<count; i+=limit) {
                    while (i<count && !letters[i].spaceBefore && latin.test(letters[i-1].char) && latin.test(letters[i].char)) i++;
                    if (i<count) ends.push(i);
                }
            }
        }
        let start=0;
        for (const stop of [...ends, count]) {
            const slice=letters.slice(start,stop);
            if(slice.some(g=>g.char.trim())) {
                const startTime=slice[0].startTime;
                const endTime=Math.max(startTime+.02,...slice.map(g=>g.endTime));
                const id='p'+page+'-s'+ordinal;
                if (flash && (order==='all-random' || (divide && order==='random'))) {
                    const seed=hashStageSeed(song.trackKey+id);
                    const letters=slice.filter(g=>/[\p{L}\p{N}]/u.test(g.char));
                    for (let k=letters.length-1;k>0;k--) {
                        const a=letters[k], b=letters[Math.floor(sample(seed,k,37)*(k+1))];
                        [a.startTime,b.startTime]=[b.startTime,a.startTime];
                        [a.endTime,b.endTime]=[b.endTime,a.endTime];
                    }
                }
                phrases.push({id, page, ordinal:ordinal++, letters:slice, card, songCard:card || (intro && !lineIndex), startTime, endTime,
                    lyricEndTime:endTime,holdUntil:endTime,slices:[{lineIndex,segmentStart:start}]});
            }
            start=stop;
        }
    });
    // Duets can start a second line before the last fragment of the first line.
    // Preserve input order at equal timestamps and use the same clock for camera and exits.
    phrases.sort((a,b) => a.startTime - b.startTime);
    phrases.forEach((p,i)=>{
        const next=phrases[i+1];
        if (flash) {
            if(intro && !i && next){
                p.exitAt=p.holdUntil=Math.max(p.endTime,next.startTime-.85);
                return;
            }
            const release=next&&!next.card?next.startTime:p.endTime;
            p.exitAt=p.holdUntil=p.card?Infinity:Math.max(p.endTime,release+.5);
        } else {
            p.scatterAt=Math.max(p.endTime, next?.startTime ?? p.endTime);
            p.holdUntil=Math.max(p.scatterAt, phrases[i+2]?.startTime ?? phrases.at(-1)!.endTime);
        }
    });
    return phrases;
}
