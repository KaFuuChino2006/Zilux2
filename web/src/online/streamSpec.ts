/**
 * 读播放流头部，得出「这首歌实际下发的解析度」。
 *
 * 界面上的音质徽标不能写死「高解析度无损」：同一份设置下，不同歌曲、不同平台
 * 真实拿到的可能是 24bit/96kHz FLAC、16bit/44.1kHz CD、320k MP3 或 128k
 * 试听片段。宿主 /api/stream/info 只给 quality/format/bitrate，没有采样率与位深，
 * 所以这里再用 Range 请求读前 128 KB，自己解析 FLAC STREAMINFO / WAV fmt /
 * MP3 帧头，拿到真实规格。读完立即 Cancel，不会把整首歌拉下来。
 */

export interface StreamSpec {
  /** 容器/编码：flac / wav / mp3 / m4a / ogg / … */
  container: string;
  lossless: boolean;
  sampleRate?: number;
  bits?: number;
  /** bps：有损格式由帧头算；无损格式用「整首字节数 ÷ 时长」算真实平均码率 */
  bitrate?: number;
  channels?: number;
  /** 整首流的总字节数（来自 Content-Range 的 total） */
  totalBytes?: number;
}

const HEAD_BYTES = 128 * 1024;

export async function probeStreamSpec(
  url: string,
  signal?: AbortSignal,
  durationMs?: number,
): Promise<StreamSpec | null> {
  let head: { bytes: Uint8Array; totalBytes?: number };
  try {
    head = await readHead(url, signal);
  } catch {
    return null;
  }
  const spec = parseHead(head.bytes);
  if (!spec) return null;
  if (head.totalBytes && head.totalBytes > 0) spec.totalBytes = head.totalBytes;
  // 无损没有「码率字段」，但整首字节数 ÷ 时长就是它实际的压缩后码率
  if (head.totalBytes && head.totalBytes > 0 && durationMs && durationMs > 0 && !spec.lossless) {
    spec.bitrate = spec.bitrate ?? Math.round((head.totalBytes * 8000) / durationMs);
  }
  if (!spec.bitrate && head.totalBytes && head.totalBytes > 0 && durationMs && durationMs > 0) {
    spec.bitrate = Math.round((head.totalBytes * 8000) / durationMs);
  }
  return spec;
}

async function readHead(
  url: string,
  signal?: AbortSignal,
): Promise<{ bytes: Uint8Array; totalBytes?: number }> {
  const response = await fetch(url, {
    signal,
    headers: { Range: `bytes=0-${HEAD_BYTES - 1}` },
    cache: 'no-store',
  });
  if (!response.ok && response.status !== 206) throw new Error(`probe ${response.status}`);
  let totalBytes: number | undefined;
  const range = response.headers.get('Content-Range') ?? '';
  const all = /\/(\d+)\s*$/.exec(range);
  if (all) totalBytes = Number(all[1]);
  else if (response.status === 200) {
    const len = Number(response.headers.get('Content-Length') ?? 0);
    if (len > 0) totalBytes = len;
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const whole = new Uint8Array(await response.arrayBuffer());
    return { bytes: whole.subarray(0, Math.min(whole.length, HEAD_BYTES)), totalBytes };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < HEAD_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.length;
    }
  }
  try {
    await reader.cancel();
  } catch {
    /* 已经读完或宿主不认 Range：忽略 */
  }
  const out = new Uint8Array(Math.min(total, HEAD_BYTES));
  let offset = 0;
  for (const chunk of chunks) {
    if (offset >= out.length) break;
    const take = Math.min(chunk.length, out.length - offset);
    out.set(chunk.subarray(0, take), offset);
    offset += take;
  }
  return { bytes: out, totalBytes };
}

function parseHead(bytes: Uint8Array): StreamSpec | null {
  if (bytes.length < 16) return null;
  if (tag(bytes, 0, 'fLaC')) return parseFlac(bytes);
  if (tag(bytes, 0, 'RIFF') && tag(bytes, 8, 'WAVE')) return parseWav(bytes);
  if (tag(bytes, 0, 'OggS')) return { container: 'ogg', lossless: false };
  if (tag(bytes, 4, 'ftyp')) return parseMp4(bytes);
  if (tag(bytes, 0, 'ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return parseMp3(bytes);
  return null;
}

function tag(bytes: Uint8Array, at: number, text: string): boolean {
  if (at + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i += 1) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
}

/** FLAC STREAMINFO：20bit 采样率 / 3bit 声道 / 5bit 位深。 */
function parseFlac(bytes: Uint8Array): StreamSpec {
  const spec: StreamSpec = { container: 'flac', lossless: true };
  let at = 4;
  while (at + 4 <= bytes.length) {
    const last = (bytes[at] & 0x80) !== 0;
    const type = bytes[at] & 0x7f;
    const size = (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3];
    if (type === 0 && size >= 34 && at + 4 + 34 <= bytes.length) {
      const p = at + 4;
      spec.sampleRate = (bytes[p + 10] << 12) | (bytes[p + 11] << 4) | (bytes[p + 12] >> 4);
      spec.channels = ((bytes[p + 12] >> 1) & 0x07) + 1;
      spec.bits = (((bytes[p + 12] & 0x01) << 4) | (bytes[p + 13] >> 4)) + 1;
      return spec;
    }
    if (last || size <= 0) break;
    at += 4 + size;
  }
  return spec;
}

/** WAV：fmt chunk 里直接有 PCM 位深与采样率。 */
function parseWav(bytes: Uint8Array): StreamSpec {
  const spec: StreamSpec = { container: 'wav', lossless: true };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 12;
  while (at + 8 <= bytes.length) {
    const id = ascii(bytes, at, 4);
    const size = view.getUint32(at + 4, true);
    if (id === 'fmt ' && at + 8 + 16 <= bytes.length) {
      const format = view.getUint16(at + 8, true);
      spec.channels = view.getUint16(at + 10, true);
      spec.sampleRate = view.getUint32(at + 12, true);
      spec.bits = view.getUint16(at + 22, true);
      // 1 = PCM，3 = IEEE float，0xFFFE = extensible（子格式里仍是 PCM/float）
      spec.lossless = format === 1 || format === 3 || format === 0xfffe;
      return spec;
    }
    if (size <= 0 || at + 8 + size > bytes.length) break;
    at += 8 + size + (size & 1);
  }
  return spec;
}

/** MP3：跳 ID3v2 后读第一帧头，拿采样率与码率。 */
function parseMp3(bytes: Uint8Array): StreamSpec {
  const spec: StreamSpec = { container: 'mp3', lossless: false };
  let at = 0;
  if (tag(bytes, 0, 'ID3') && bytes.length >= 10) {
    const size = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f);
    at = 10 + size;
  }
  const limit = Math.min(bytes.length - 4, at + 64 * 1024);
  for (; at <= limit; at += 1) {
    if (bytes[at] !== 0xff || (bytes[at + 1] & 0xe0) !== 0xe0) continue;
    const versionBits = (bytes[at + 1] >> 3) & 0x03; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
    const layerBits = (bytes[at + 1] >> 1) & 0x03; // 1 = Layer III
    const rateIndex = (bytes[at + 2] >> 2) & 0x03;
    const bitrateIndex = (bytes[at + 2] >> 4) & 0x0f;
    if (versionBits === 1 || layerBits !== 1 || rateIndex === 3 || bitrateIndex === 0 || bitrateIndex === 15) continue;
    const rates = versionBits === 3
      ? [44100, 48000, 32000]
      : versionBits === 2
        ? [22050, 24000, 16000]
        : [11025, 12000, 8000];
    const rates1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
    const rates2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
    const table = versionBits === 3 ? rates1 : rates2;
    spec.sampleRate = rates[rateIndex];
    spec.bitrate = table[bitrateIndex] * 1000;
    spec.channels = ((bytes[at + 3] >> 6) & 0x03) === 3 ? 1 : 2;
    return spec;
  }
  return spec;
}

/** MP4/M4A：ALAC 是无损，mp4a 是有损；采样率在 moov 里，头部不一定够，就不猜。 */
function parseMp4(bytes: Uint8Array): StreamSpec {
  const text = ascii(bytes, 0, Math.min(bytes.length, 4096));
  if (text.includes('alac')) return { container: 'alac', lossless: true };
  return { container: 'm4a', lossless: false };
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  let out = '';
  const end = Math.min(bytes.length, at + length);
  for (let i = at; i < end; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
}
