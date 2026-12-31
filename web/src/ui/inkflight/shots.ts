// The shot describes how to arrive, where each voice sits, and what the
// filament is doing in that shot. Durations always come from the song.
type Face = 'pen' | 'brush' | 'song' | 'sans';
type Arrangement = 'duo' | 'stack' | 'steps' | 'side' | 'column' | 'answer' | 'solo';
type Move = 'pull' | 'drop' | 'arc' | 'turn' | 'bank' | 'dive' | 'rise' | 'track';
export type Line = 'loop' | 'hook' | 'knot' | 'slash' | 'stitch' | 'tail' | 'ramp' | 'split'
  | 'orbit' | 'ribbon' | 'hatch' | 'coil' | 'braid' | 'dotted' | 'brush' | 'bolt' | 'weave'
  | 'frame' | 'guide' | 'bookmark' | 'none';
type Decoration = 'rings' | 'note' | 'watch' | 'birds' | 'corners' | 'quotes' | 'pulse'
  | 'dust' | 'mask' | 'cards' | 'snow' | 'sprig' | 'stars' | 'halo';
export const LINES: readonly Line[] = ['loop', 'hook', 'knot', 'slash', 'stitch', 'tail', 'ramp', 'split',
  'orbit', 'ribbon', 'hatch', 'coil', 'braid', 'dotted', 'brush', 'bolt', 'weave', 'frame', 'guide',
  'bookmark', 'none'];
export const MOVES: readonly Move[] = ['pull', 'drop', 'arc', 'turn', 'bank', 'dive', 'rise', 'track'];
export const LAYOUTS: readonly Arrangement[] = ['duo', 'stack', 'steps', 'side', 'column', 'answer', 'solo'];
export const DECORATIONS: readonly Decoration[] = ['rings', 'note', 'watch', 'birds', 'corners', 'quotes',
  'pulse', 'dust', 'mask', 'cards', 'snow', 'sprig', 'stars', 'halo'];
export interface Shot {
  move: Move;
  layout: Arrangement;
  top: Face;
  main: Face;
  line: Line;
  prop: Decoration;
  paper: boolean;
  // Incoming bank in degrees, then magnification at start and end of the hold.
  bank: number;
  near: number;
  far: number;
  accent?: boolean;
  release?: boolean;
}

function shot(move: Move, layout: Arrangement, top: Face, main: Face, line: Line,
  prop: Decoration, bank: number, near: number, far: number, paper = false,
  accent = false, release = false): Shot {
  return { move, layout, top, main, line, prop, bank, near, far, paper, accent, release };
}

// 示例歌词（设置面板里的实时预览，v2 共 18 个镜头）依次用到下标 0..16 与最后一个
// 收尾镜头，所以 9 条新线条（盘香/引路/交缠/穿针/星屑/飞白/书签/惊雷/取景）都排在
// 前 17 个里；更长的歌继续往下轮转，与经典镜头交替出现（31 经典 + 9 新 = 40 镜）。
export const sequence: Shot[] = [
  // —— 前 17 镜：示例曲全程 ——
  shot('pull',  'duo',    'pen',   'song',  'loop',     'rings',   -24, 1.55, .88),             //  0 开场（intro 用）
  shot('drop',  'stack',  'sans',  'pen',   'hook',     'note',    -15, 1.04, .93),             //  1
  shot('arc',   'duo',    'song',  'brush', 'coil',     'stars',   -20, 1.12, .92),             //  2 盘香
  shot('rise',  'answer', 'song',  'pen',   'guide',    'rings',    24, 1.02, 1.12),            //  3 引路
  shot('arc',   'duo',    'pen',   'sans',  'orbit',    'corners',  17, 1.21, .92),             //  4
  shot('turn',  'stack',  'brush', 'pen',   'braid',    'sprig',   -18, .96, 1.08),              //  5 交缠
  shot('drop',  'side',   'pen',   'brush', 'weave',    'note',     26, 1.06, .9),               //  6 穿针
  shot('bank',  'stack',  'sans',  'brush', 'slash',    'dust',    -32, .88, 1.08),              //  7
  shot('track', 'solo',   'song',  'song',  'dotted',   'halo',     14, 1, 1.1),                 //  8 星屑
  shot('bank',  'stack',  'pen',   'brush', 'brush',    'cards',    29, .93, 1.08, true),        //  9 飞白（纸白）
  shot('arc',   'side',   'song',  'song',  'hatch',    'snow',    -31, 1.38, .93, true),        // 10
  shot('drop',  'column', 'sans',  'song',  'bookmark', 'watch',   -16, .98, 1.12, true, true),  // 11 书签（纸白+红字）
  shot('dive',  'steps',  'sans',  'brush', 'bolt',     'pulse',   -38, .9, 1.16),               // 12 惊雷
  shot('rise',  'duo',    'song',  'pen',   'orbit',    'birds',    23, .94, 1.13),              // 13
  shot('track', 'steps',  'pen',   'brush', 'frame',    'watch',    13, 1.28, 1, true, true),    // 14 取景（纸白+红字）
  shot('arc',   'duo',    'brush', 'song',  'hatch',    'stars',    23, 1.05, .91, true),        // 15
  shot('drop',  'side',   'sans',  'brush', 'ribbon',   'sprig',    15, 1.09, .86, true, true),  // 16
  // —— 之后：全部经典镜头与新线条交替轮转 ——
  shot('track', 'stack',  'song',  'brush', 'orbit',    'halo',     19, .96, 1.04, true, false, true), // 17 释放
  shot('drop',  'column', 'sans',  'song',  'tail',     'dust',     21, .94, 1.35),              // 18
  shot('track', 'steps',  'pen',   'brush', 'knot',     'watch',    13, 1.28, 1, true, true),    // 19
  shot('turn',  'stack',  'pen',   'pen',   'ribbon',   'sprig',   -14, .81, 1.13),              // 20
  shot('rise',  'answer', 'song',  'pen',   'hook',     'rings',   -13, .98, 1.06),              // 21
  shot('turn',  'stack',  'pen',   'song',  'stitch',   'dust',     39, .93, 1.28),              // 22
  shot('track', 'side',   'song',  'brush', 'none',     'cards',    -7, .88, 1.06, true),        // 23
  shot('dive',  'stack',  'song',  'pen',   'ramp',     'birds',    24, .87, 1.08, true),        // 24
  shot('arc',   'solo',   'pen',   'pen',   'ribbon',   'quotes',  -23, 1.24, .89),              // 25
  shot('dive',  'stack',  'sans',  'sans',  'none',     'pulse',    12, 1.06, 1.19),              // 26
  shot('turn',  'duo',    'song',  'pen',   'hatch',    'corners',  46, 1.11, .88),              // 27
  shot('bank',  'stack',  'song',  'brush', 'slash',    'mask',    -39, .93, 1.24),              // 28
  shot('dive',  'duo',    'song',  'pen',   'none',     'rings',    35, 1.35, 1.04),              // 29
  shot('turn',  'stack',  'brush', 'pen',   'ribbon',   'stars',    27, 1.12, .94, false, false, true), // 30
  shot('drop',  'answer', 'song',  'pen',   'ramp',     'rings',    17, 1.01, 1.13),              // 31
  shot('turn',  'stack',  'sans',  'brush', 'none',     'mask',    -22, 1.2, .99),               // 32
  shot('rise',  'duo',    'brush', 'song',  'orbit',    'pulse',    22, .98, .94),               // 33
  shot('bank',  'stack',  'sans',  'song',  'ramp',     'rings',   -41, 1, 1.16),                // 34
  shot('turn',  'duo',    'song',  'song',  'stitch',   'pulse',    29, 1.3, .96),               // 35
  shot('arc',   'stack',  'song',  'song',  'hatch',    'stars',   -31, 1.1, 1, true),           // 36
  shot('dive',  'stack',  'sans',  'song',  'orbit',    'cards',    27, 1.14, 1.05, true, true), // 37
  shot('bank',  'duo',    'brush', 'pen',   'ribbon',   'sprig',   -36, 1.3, .96),               // 38
  // 收尾镜头：长尾句、放散与断线。
  shot('arc',   'stack',  'song',  'pen',   'split',    'rings',   -22, 1.26, .93, false, false, true), // 39
];
