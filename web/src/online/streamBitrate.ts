/**
 * 跟着播放进度算「当前这一段的码率」。
 *
 * 做法：按播放位置换算出字节偏移，用 Range 只取那一段（64 KB），在窗口里数
 * FLAC 帧（14bit 同步码 + 帧头校验位）或读 MP3 帧头，用「帧长 × 采样率 ÷ 每帧采样数」
 * 得到这一段的瞬时码率。读不到就返回 null，界面继续用整首平均值。
 */

const WINDOW = 256 * 1024;

export async function probeLiveBitrate(
  url: string,
  byteOffset: number,
  sampleRate: number,
  container: string,
  signal?: AbortSignal,
): Promise<number | null> {
  if (!(sampleRate > 0)) return null;
  const start = Math.max(0, Math.floor(byteOffset));
  const end = start + WINDOW - 1;
  const response = await fetch(url, {
    signal,
    headers: { Range: `bytes=${start}-${end}` },
    cache: 'no-store',
  });
  if (!response.ok && response.status !== 206) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length < 4096) return null;
  // 窗口是按位置截的，几乎不会正好落在帧边界：按容器类型从头扫描同步码。
  const kind = container.toLowerCase();
  if (kind === 'flac') return flacBitrate(bytes, sampleRate);
  if (kind === 'mp3') return mp3Bitrate(bytes);
  return flacBitrate(bytes, sampleRate) ?? mp3Bitrate(bytes);
}

/** 每帧采样数：只认常见的固定块长，6/7 号（变长，要再读 1~2 字节）直接放弃。 */
function flacBlockSamples(code: number): number {
  if (code === 1) return 192;
  if (code >= 2 && code <= 5) return 576 << (code - 2);
  if (code >= 8 && code <= 15) return 256 << (code - 8);
  return 0;
}

function crc8(bytes: Uint8Array, from: number, to: number): number {
  let crc = 0;
  for (let i = from; i < to; i += 1) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

/** 返回帧头 CRC 字节的下标；格式不成立时返回 -1。 */
function flacHeaderCrcAt(bytes: Uint8Array, at: number): number {
  const blockCode = (bytes[at + 2] >> 4) & 0x0f;
  const rateCode = bytes[at + 2] & 0x0f;
  const b = bytes[at + 4];
  let q = at + 4;
  if ((b & 0x80) === 0) q += 1;
  else if ((b & 0xe0) === 0xc0) q += 2;
  else if ((b & 0xf0) === 0xe0) q += 3;
  else if ((b & 0xf8) === 0xf0) q += 4;
  else if ((b & 0xfc) === 0xf8) q += 5;
  else if ((b & 0xfe) === 0xfc) q += 6;
  else if (b === 0xfe) q += 7;
  else return -1;
  if (blockCode === 6) q += 1;
  else if (blockCode === 7) q += 2;
  if (rateCode === 12) q += 1;
  else if (rateCode === 13 || rateCode === 14) q += 2;
  return q < bytes.length ? q : -1;
}

/** FLAC：只认 CRC-8 校验通过的帧头，再用相邻帧间距算这一段码率。 */
function flacBitrate(bytes: Uint8Array, sampleRate: number): number | null {
  const syncs: number[] = [];
  let samples = 0;
  for (let i = 0; i + 12 < bytes.length && syncs.length < 160; i += 1) {
    if (bytes[i] !== 0xff || (bytes[i + 1] & 0xfe) !== 0xf8) continue;
    if ((bytes[i + 3] & 0x01) !== 0) continue;
    const rateCode = bytes[i + 2] & 0x0f;
    const channels = (bytes[i + 3] >> 4) & 0x0f;
    if (rateCode === 15 || channels > 10) continue;
    const crcAt = flacHeaderCrcAt(bytes, i);
    if (crcAt < 0 || crc8(bytes, i, crcAt) !== bytes[crcAt]) continue;
    if (samples === 0) {
      samples = flacBlockSamples((bytes[i + 2] >> 4) & 0x0f);
      if (samples === 0) return null;
    }
    syncs.push(i);
  }
  if (syncs.length < 2) return null;
  let sum = 0;
  for (let i = 1; i < syncs.length; i += 1) sum += syncs[i] - syncs[i - 1];
  const frameBytes = sum / (syncs.length - 1);
  if (!(frameBytes > 0)) return null;
  return Math.round((frameBytes * 8 * sampleRate) / samples);
}

function mp3Bitrate(bytes: Uint8Array): number | null {
  let at = 0;
  if (bytes.length > 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const size = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f);
    at = 10 + size;
  }
  const limit = Math.min(bytes.length - 4, at + 64 * 1024);
  for (; at <= limit; at += 1) {
    if (bytes[at] !== 0xff || (bytes[at + 1] & 0xe0) !== 0xe0) continue;
    const versionBits = (bytes[at + 1] >> 3) & 0x03;
    const layerBits = (bytes[at + 1] >> 1) & 0x03;
    const rateIndex = (bytes[at + 2] >> 2) & 0x03;
    const bitrateIndex = (bytes[at + 2] >> 4) & 0x0f;
    if (versionBits === 1 || layerBits !== 1 || rateIndex === 3 || bitrateIndex === 0 || bitrateIndex === 15) continue;
    const rates1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
    const rates2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
    const table = versionBits === 3 ? rates1 : rates2;
    return table[bitrateIndex] * 1000;
  }
  return null;
}
