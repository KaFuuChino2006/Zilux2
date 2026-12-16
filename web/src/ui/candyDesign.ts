import { floatLayouts, firstFloat, LIFT } from './candyFloat';
import { editionNames, firstEdition, affinity, cycleEdition } from './candyEdition';
import { deck, rotationPool } from './candyRoute';
import { BALLOON, EXPRESS, UPDRAFT, voyageLayouts } from './candyVoyage';
export const layouts = [
  '自动排版',
  '斜切晨光',
  '方格岛屿',
  '扇面光晕',
  '斜线拼色',
  '流光圆舞',
  '苏打波浪',
  '花瓣放射',
  '节拍彩带',
  '糖片叠影',
  '旋转光束',
  '音阶色柱',
  '拼色方砖',
  '彩虹拱桥',
  '奶油阶梯',
  '双层夹心',
  '聚光主词',
  '珍珠波浪',
  '唱片轨道',
  '丝带交叉',
  '翻糖书签',
  '云朵剧场',
  '果冻分格',
  '星芒折扇',
  '月牙摇篮',
  ...editionNames,
  '新系列轮播',
  ...floatLayouts,
  '失重组轮播',
  ...voyageLayouts,
  '奇旅轮播',
];

export const cycleFloat = cycleEdition + floatLayouts.length + 1;
export const cycleVoyage = layouts.length - 1;
function expand(id: number) {
  if (id === cycleEdition) return editionNames.map((_, i) => firstEdition + i);
  if (id === cycleFloat) return floatLayouts.map((_, i) => firstFloat + i);
  if (id === cycleVoyage) return voyageLayouts.map((_, i) => BALLOON + i);
  if (id > cycleFloat) return [BALLOON + id - cycleFloat - 1];
  return [id > cycleEdition ? firstFloat + id - cycleEdition - 1 : id - 1];
}
export function designs(
  lines: readonly { text: string }[],
  seed: number,
  choice: number,
  path: readonly { route: number; float: boolean; designRoute?: number }[] = [],
  selected: readonly number[] = [],
) {
  if (selected.length > 1 || choice > cycleFloat) {
    const pick = rotationPool((selected.length ? selected : [choice]).flatMap(expand), seed ^ 0x73de);
    return lines.map(() => pick());
  }
  // Keep the saved theatre cycle at 41. Individual settings are one-based,
  // but the internal compositions run consecutively from 0.
  if (choice === cycleFloat) {
    const draw = deck(floatLayouts.length, seed ^ 0x1728da, (k) => k);
    return lines.map(() => firstFloat + draw() - 1);
  }
  if (choice > cycleEdition) return lines.map(() => firstFloat + choice - cycleEdition - 1);
  if (choice !== 0 && choice !== cycleEdition) return lines.map(() => choice - 1);
  const fresh = deck(editionNames.length, seed ^ 0xb42a73, (k) => k % 4);
  const original = deck(firstEdition, seed ^ 0x79a65a, (k) => Number(k > 12), 1);
  // Two independent decks. Every group of five contains two new layouts.
  return lines.map((line, i) => {
    const route = path[i]?.designRoute ?? path[i]?.route;
    if (!choice && route >= UPDRAFT && route <= EXPRESS) return BALLOON + route - UPDRAFT;
    if (!choice && route >= LIFT && route < LIFT + floatLayouts.length) return firstFloat + route - LIFT;
    const n = line.text.trim().length;
    if (choice === cycleEdition || i % 5 === 0 || i % 5 === 2)
      return firstEdition - 1 + fresh((k) => affinity(k + firstEdition - 1, line.text));
    return (
      original((k) =>
        [15, 18, 20, 22].includes(k) ? (n >= 6 ? 0.26 : -0.45) : [13, 16, 17, 24].includes(k) && n < 8 ? 0.25 : 0,
      ) - 1
    );
  });
}

export function emphasis(mode: number, word: number, total: number) {
  switch (mode) {
    case 13:
      return 1 + ((word % 3) - 1) * 0.115;
    case 14:
      return word === 0 || word === total ? 1.13 : 0.93;
    case 15:
      return word === Math.floor(total / 2) ? 1.42 : 0.81;
    case 16:
      return 1 + 0.11 * Math.sin(word * 2.24);
    case 17:
      return word === 0 ? 1.29 : 0.96;
    case 19:
      return word === total ? 1.32 : 0.89;
    case 20:
      return word % 2 ? 0.9 : 1.13;
    case 22:
      return word === Math.round(total / 2) ? 1.24 : 0.94;
    default:
      return 1;
  }
}

// Position in em units. Arc tangents are clamped for legible CJK and
// multi-line curves get gentler to keep ascenders clear of the previous row.
export function baseline(mode: number, row: number, rows: number, q: number, word: number, span: number) {
  const sign = row % 2 ? -1 : 1;
  let y = 0,
    angle = 0,
    depth = 0;
  switch (mode) {
    case 12:
      y = 0.31 - 0.84 * q * q;
      angle = (-3.36 * q) / span;
      depth = -119 * q * q;
      break;
    case 13:
      y = -0.54 * q + 0.15 * ((word % 3) - 1);
      depth = 64 * ((word % 3) - 1);
      break;
    case 14:
      y = 0.16 * Math.cos(Math.PI * q) * sign;
      angle = -0.13 * q * sign;
      break;
    case 15:
      y = 0.12 * Math.cos(q * Math.PI);
      depth = 92 * (1 - 2 * q * q);
      break;
    case 16:
      y = 0.35 * Math.sin(q * 4.45);
      angle = (3.12 * Math.cos(q * 4.45)) / span;
      depth = 95 * Math.cos(q * 4.45);
      break;
    case 17:
      y = 0.58 * q + 0.22 * q * q;
      angle = 0.16 + 0.1 * q;
      depth = 135 * q;
      break;
    case 18:
      y = sign * q * 0.54;
      angle = sign * 0.17;
      depth = -sign * q * 105;
      break;
    case 19:
      y = word % 2 ? -0.13 : 0.13;
      angle = word % 2 ? -0.075 : 0.075;
      depth = word % 2 ? -70 : 70;
      break;
    case 20:
      y = 0.21 * Math.cos(q * 3.5);
      angle = -q * 0.18;
      break;
    case 21:
      y = 0;
      depth = 52 * sign;
      break;
    case 22:
      y = 0.47 * Math.abs(q) - 0.24;
      angle = 0.29 * q;
      depth = -88 * Math.abs(q);
      break;
    case 23:
      y = 0.86 * q * q - 0.28;
      angle = (3.44 * q) / span;
      depth = 106 * q * q;
      break;
  }
  const f = rows > 1 ? 0.48 : 1;
  return { y: y * f, angle: Math.min(0.31, Math.max(-0.31, angle)) * f, depth };
}
