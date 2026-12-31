/**
 * 按时段的家常问候：启动页逐字打字与首页登录引导页大标题共用同一套分段与问候池。
 * 每个时段池子第一句是标准问候（夜深了 / 早上好 / 上午好 / 中午好 / 下午好 / 晚上好），
 * 其余给启动页随机挑着用。
 */

export const GREETING_POOLS: string[][] = [
  ['夜深了', '夜深了呀', '夜深人静', '夜色正浓', '晚安之前'],
  ['早上好', '早安', '早上好呀', '新的一天', '晨光正好', '元气满满'],
  ['上午好', '上午好呀', '阳光正好', '状态在线', '顺顺利利'],
  ['中午好', '中午好呀', '午安', '小憩片刻', '暖暖阳光'],
  ['下午好', '下午好呀', '午后时光', '下午茶时间', '来杯咖啡'],
  ['晚上好', '晚上好呀', '辛苦一天了', '放松一下', '华灯初上'],
];

/** 小时 → 时段下标：<5 深夜 / <9 早上 / <11 上午 / <14 中午 / <18 下午 / 其余晚上。 */
export function greetingPeriod(hour: number): number {
  return hour < 5 ? 0 : hour < 9 ? 1 : hour < 11 ? 2 : hour < 14 ? 3 : hour < 18 ? 4 : 5;
}

/** 这个时段的标准问候（池子第一句），如「晚上好」「夜深了」。 */
export function timeGreeting(hour: number): string {
  return GREETING_POOLS[greetingPeriod(hour)][0];
}

/** 启动页用：按时段随机挑一句问候。 */
export function greetingFor(hour: number, random: number = Math.random()): string {
  const pool = GREETING_POOLS[greetingPeriod(hour)];
  return pool[Math.min(pool.length - 1, Math.floor(random * pool.length))];
}
