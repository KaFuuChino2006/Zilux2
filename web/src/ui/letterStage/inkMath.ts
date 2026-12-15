export const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
export const easeInOut = (t: number) => t * t * (3 - 2 * t);
export const lerp = (a: number, b: number, t: number) => a + t * (b - a);

// Stable seeds preserve the choices encoded by existing Zilux2 presets.
// FNV-1a over UTF-16 units, followed by multiplicative hashing of sample indices.
export function hashStageSeed(key: string) {
    let h = 0x811c9dc5;
    for (let k = 0; k < key.length; ++k) {
        h ^= key.charCodeAt(k);
        h += (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24);
    }
    return h >>> 0;
}

export function sample(seed: number, index: number, salt = 0) {
    const address = (seed + 97 + index * 97) ^ salt;
    return (Math.imul(0x9e3779b1, address) >>> 0) * 2 ** -32;
}

/** 粒子与线稿只接受 24 位颜色。异常输入不能把 NaN 传给 Pixi 并中断整帧。 */
export function inkNumber(color: string): number {
    const hex = color.trim().replace(/^#/, '');
    if (/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex)) return Number.parseInt(hex.slice(0, 6), 16);
    if (/^[0-9a-f]{3}$/i.test(hex)) return Number.parseInt([...hex].map(c => c + c).join(''), 16);
    return 0x808080;
}

export function parseColorChannels(color: string) {
    const rgb = inkNumber(color);
    return {r: rgb >> 16 & 255, g: rgb >> 8 & 255, b: rgb & 255};
}

export function mixColors(from: string, to: string, t: number) {
    const a = parseColorChannels(from), b = parseColorChannels(to);
    return '#' + (['r', 'g', 'b'] as const).map(k => Math.round(lerp(a[k], b[k], clamp01(t))).toString(16).padStart(2,'0')).join('');
}

// Pixi's input texture may have padding outside the filter frame.
export const vertex = `
in vec2 aPosition;
out vec2 vTextureCoord;
uniform vec4 uOutputFrame;
uniform vec4 uOutputTexture;
uniform vec4 uInputSize;
void main() {
    vec2 screen = uOutputFrame.xy + uOutputFrame.zw * aPosition;
    vec2 ndc = screen / uOutputTexture.xy * 2.0 - 1.0;
    gl_Position = vec4(ndc.x, ndc.y * uOutputTexture.z, 0., 1.);
    vTextureCoord = aPosition * uOutputFrame.zw * uInputSize.zw;
}`;
