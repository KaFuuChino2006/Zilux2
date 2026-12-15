export interface CardLine {
  startTime: number;
  endTime: number;
  fullText: string;
  blockIndex?: number;
  words: { text: string; startTime: number; endTime: number; spaceBefore?:boolean }[];
}

/** 片尾卡一行的书写时长：0.16 秒一个字，1.1–3.2 秒封顶，和短句出字的节奏对得上。 */
const cardSpanSeconds = (text: string) => Math.max(1.1, Math.min(3.2, [...text].length * 0.16));

/** 最后一句唱完到片尾卡开口之间的留白。 */
const CARD_DELAY_SECONDS = 2;
/** 歌名与歌手两行之间的留白。 */
const CARD_GAP_SECONDS = 0.6;

/**
 * 文闪片尾：把「歌名 + 歌手」当作歌词的最后两行接在歌词链后面（words 为空，交给字形时间轴按
 * 行长均匀铺开，和普通歌词走同一套分段/绘制）。返回卡片第一行的下标，没有卡片时返回 -1，
 * 绘制阶段据此判断哪些镜头属于片尾卡。
 */
export function appendWenflashEndCard(lines: CardLine[], title?: string | null, artist?: string | null): number {
  const texts = [(title ?? '').trim(), (artist ?? '').trim()].filter(text => text.length > 0);
  const last = lines[lines.length - 1];
  if (!texts.length || !last) return -1;
  // 断段标记要两边都有值才生效：整首歌本来没有分段标记时（常见情况）给最后一句补一个，
  // 已经带标记的歌词一律不碰，让 2 秒空隙自己去分段。
  if (last.blockIndex === undefined && !lines.some(line => line.blockIndex !== undefined)) last.blockIndex = 0;
  const blockIndex = (last.blockIndex ?? 0) + 1;
  const cardLineStart = lines.length;
  let at = last.endTime + CARD_DELAY_SECONDS;
  for (const text of texts) {
    const span = cardSpanSeconds(text);
    lines.push({ startTime: at, endTime: at + span, fullText: text, words: [], blockIndex });
    at += span + CARD_GAP_SECONDS;
  }
  return cardLineStart;
}
