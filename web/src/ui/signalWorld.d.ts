import type { SignalFrame } from './signalScore';
export interface SignalWorld {
  resize(): void;
  draw(frame: SignalFrame): void;
  needsFrame(): boolean;
  dispose(): void;
}
export function createSignalWorld(
  main: HTMLDivElement,
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
): Promise<SignalWorld>;
