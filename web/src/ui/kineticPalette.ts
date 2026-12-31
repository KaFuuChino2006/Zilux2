import { paletteFor } from './candyPalette';
import type { CoverColors } from './coverColors';

export const kineticPalettes = [
  ['#FFA8CB', '#E73350', '#FFE573', '#93214B'],
  ['#7FE7CF', '#3159EB', '#FFDF56', '#1A369A'],
  ['#FFD54D', '#FA5135', '#FFF7E9', '#A32B42'],
  ['#B09BFF', '#5537C8', '#DAF76C', '#3D2193'],
  ['#FFEAC7', '#EF5450', '#FFA3BE', '#BC2A4C'],
  ['#7FD7FF', '#2941E7', '#FFB6DB', '#33219A'],
  ['#FF9E82', '#F23E75', '#FFF189', '#8C1C4D'],
  ['#DAF569', '#28769C', '#FFA7D3', '#23498F'],
];

function colorRange(hex: string) {
  const value = parseInt(hex.replace('#', ''), 16);
  if (!Number.isFinite(value)) return 0;
  const r = (value >> 16) & 255, g = (value >> 8) & 255, b = value & 255;
  return Math.max(r, g, b) - Math.min(r, g, b);
}

// Follow the cover's dominant hues, borrowing the candy palette's proven
// light-field / vivid-ink / deep-shadow contrast for printed lyric blocks.
export function kineticCoverPalette(index: number, cover: CoverColors | null) {
  if (!cover) return kineticPalettes[Math.abs(index) % kineticPalettes.length];
  const samples = [cover.dominant, ...cover.palette];
  if (!samples.some((color) => colorRange(color) >= 22)) return kineticPalettes[Math.abs(index) % kineticPalettes.length];
  const tones = paletteFor(index, 4, cover, 0);
  return [tones[0], tones[6], tones[7], tones[8]];
}
