import type { KineticSettings } from './kineticSettings';

export type KineticPrintSettings = Pick<
  KineticSettings,
  'lensDistortion' | 'rgbShift' | 'grain' | 'contrast' | 'vignette'
>;

export interface KineticPrintUniforms {
  lensDistortion: number;
  rgbShift: number;
  grain: number;
  contrast: number;
  vignette: number;
}

const clamp = (value: number | undefined, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : 0;

/** Keep shader inputs inside the same safe spans as 文闪「印刷与画质」. */
export function kineticPrintUniforms(value: Partial<KineticPrintSettings>): KineticPrintUniforms {
  return {
    lensDistortion: clamp(value.lensDistortion, -2, 2),
    rgbShift: clamp(value.rgbShift, 0, 1),
    grain: clamp(value.grain, 0, 1),
    contrast: clamp(value.contrast, 0, 1),
    vignette: clamp(value.vignette, 0, 2),
  };
}

export function lensLabel(value: number): string {
  const current = clamp(value, -2, 2);
  return current === 0 ? '平面' : (current > 0 ? '凹入 ' : '凸出 ') + Math.abs(current).toFixed(2);
}

const VERTEX = `
attribute vec2 aPosition;
varying vec2 vTextureCoord;
void main() {
  vTextureCoord = aPosition * 0.5 + 0.5;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

// Mirrors web/src/ui/letterStage/print.ts: lens bow, R/B misregistration,
// paper grain, contrast and vignette all operate on the finished frame.
const FRAGMENT = `
precision highp float;
varying vec2 vTextureCoord;
uniform sampler2D uTexture;
uniform vec4 uPrint;
uniform float uEdge;
uniform vec2 uTexel;
void main() {
  vec2 p = vTextureCoord - 0.5;
  float radius = dot(p, p);
  vec2 edgeWeight = max(vec2(0.0), 1.0 - 4.0 * p * p);
  float inward = 1.0 + uPrint.x * 0.22 * edgeWeight.x * edgeWeight.y;
  float outward = 1.0 / (1.0 + max(0.0, -uPrint.x) * max(0.0, 0.5 - radius) * 0.83);
  vec2 uv = 0.5 + p * (uPrint.x >= 0.0 ? inward : outward);
  uv = clamp(uv, vec2(0.0), vec2(1.0));
  vec4 ink = texture2D(uTexture, uv);
  if (uPrint.y > 0.0) {
    vec2 delta = vec2(uTexel.x * uPrint.y * 3.0, 0.0);
    ink.r = texture2D(uTexture, clamp(uv + delta, vec2(0.0), vec2(1.0))).r;
    ink.b = texture2D(uTexture, clamp(uv - delta, vec2(0.0), vec2(1.0))).b;
  }
  float noise = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.00584)))) - 0.5;
  float inkMask = step(0.00001, ink.a);
  ink.rgb += (ink.rgb - 0.5) * uPrint.w * inkMask;
  ink.rgb += vec3(uPrint.z * noise) * inkMask;
  ink.rgb *= 1.0 - uEdge * smoothstep(0.05, 0.5, radius);
  gl_FragColor = vec4(clamp(ink.rgb, vec3(0.0), vec3(1.0)), ink.a);
}`;

interface Printer {
  present(source: HTMLCanvasElement, settings: KineticPrintSettings): void;
  dispose(): void;
}

function shader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const result = gl.createShader(type);
  if (!result) throw new Error('无法创建跃格后处理着色器');
  gl.shaderSource(result, source);
  gl.compileShader(result);
  if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) {
    const reason = gl.getShaderInfoLog(result) || 'unknown shader error';
    gl.deleteShader(result);
    throw new Error('跃格后处理着色器编译失败：' + reason);
  }
  return result;
}

function webglPrinter(canvas: HTMLCanvasElement, gl: WebGLRenderingContext): Printer {
  let program: WebGLProgram | null = null;
  let buffer: WebGLBuffer | null = null;
  let texture: WebGLTexture | null = null;
  let position = -1;
  let sampler: WebGLUniformLocation | null = null;
  let print: WebGLUniformLocation | null = null;
  let edge: WebGLUniformLocation | null = null;
  let texel: WebGLUniformLocation | null = null;
  let ready = false;
  let disposed = false;

  function setup() {
    ready = false;
    const vert = shader(gl, gl.VERTEX_SHADER, VERTEX);
    const frag = shader(gl, gl.FRAGMENT_SHADER, FRAGMENT);
    const next = gl.createProgram();
    if (!next) {
      gl.deleteShader(vert);
      gl.deleteShader(frag);
      throw new Error('无法创建跃格后处理程序');
    }
    gl.attachShader(next, vert);
    gl.attachShader(next, frag);
    gl.linkProgram(next);
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    if (!gl.getProgramParameter(next, gl.LINK_STATUS)) {
      const reason = gl.getProgramInfoLog(next) || 'unknown link error';
      gl.deleteProgram(next);
      throw new Error('跃格后处理程序链接失败：' + reason);
    }
    program = next;
    buffer = gl.createBuffer();
    texture = gl.createTexture();
    if (!buffer || !texture) throw new Error('无法创建跃格后处理缓冲');
    position = gl.getAttribLocation(program, 'aPosition');
    sampler = gl.getUniformLocation(program, 'uTexture');
    print = gl.getUniformLocation(program, 'uPrint');
    edge = gl.getUniformLocation(program, 'uEdge');
    texel = gl.getUniformLocation(program, 'uTexel');
    if (position < 0 || !sampler || !print || !edge || !texel) throw new Error('跃格后处理缺少着色器参数');

    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    ready = true;
  }

  function release() {
    if (program) gl.deleteProgram(program);
    if (buffer) gl.deleteBuffer(buffer);
    if (texture) gl.deleteTexture(texture);
    program = null;
    buffer = null;
    texture = null;
    ready = false;
  }

  const lost = (event: Event) => {
    event.preventDefault();
    ready = false;
  };
  const restored = () => {
    if (disposed) return;
    try {
      setup();
    } catch (error) {
      console.warn('[跃格] 印刷后处理未能恢复', error);
    }
  };
  canvas.addEventListener('webglcontextlost', lost, false);
  canvas.addEventListener('webglcontextrestored', restored, false);
  setup();

  return {
    present(source, settings) {
      if (disposed || gl.isContextLost()) return;
      if (!ready) setup();
      const value = kineticPrintUniforms(settings);
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.uniform1i(sampler, 0);
      gl.uniform4f(print, value.lensDistortion, value.rgbShift, value.grain, value.contrast);
      gl.uniform1f(edge, value.vignette);
      gl.uniform2f(texel, 1 / Math.max(1, source.width), 1 / Math.max(1, source.height));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener('webglcontextlost', lost, false);
      canvas.removeEventListener('webglcontextrestored', restored, false);
      release();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}

function canvasPrinter(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): Printer {
  let noise: HTMLCanvasElement | null = null;
  function grainTile() {
    if (noise) return noise;
    noise = document.createElement('canvas');
    noise.width = noise.height = 96;
    const tile = noise.getContext('2d');
    if (!tile) return null;
    const pixels = tile.createImageData(96, 96);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const index = i >>> 2;
      const x = index % 96;
      const y = Math.floor(index / 96);
      const value = ((Math.imul(x + 11, 374761393) ^ Math.imul(y + 37, 668265263)) >>> 24) / 255;
      const tone = value > 0.5 ? 255 : 0;
      pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = tone;
      pixels.data[i + 3] = Math.round(Math.abs(value - 0.5) * 2 * 105);
    }
    tile.putImageData(pixels, 0, 0);
    return noise;
  }
  return {
    present(source, settings) {
      const value = kineticPrintUniforms(settings);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'copy';
      ctx.filter = value.contrast > 0 ? 'contrast(' + (100 + value.contrast * 100).toFixed(1) + '%)' : 'none';
      ctx.drawImage(source, 0, 0);
      ctx.filter = 'none';
      ctx.globalCompositeOperation = 'source-atop';
      if (value.vignette > 0) {
        const radius = Math.hypot(canvas.width, canvas.height) * 0.5;
        const vignette = ctx.createRadialGradient(canvas.width / 2, canvas.height / 2, radius * 0.22, canvas.width / 2, canvas.height / 2, radius);
        vignette.addColorStop(0, 'rgba(0,0,0,0)');
        vignette.addColorStop(1, 'rgba(0,0,0,' + Math.min(1, value.vignette * 0.62).toFixed(3) + ')');
        ctx.fillStyle = vignette;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      if (value.grain > 0) {
        const tile = grainTile();
        if (tile) {
          ctx.globalAlpha = Math.min(1, value.grain * 1.3);
          ctx.fillStyle = ctx.createPattern(tile, 'repeat') || '#000';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
      }
      ctx.restore();
    },
    dispose() {
      noise = null;
    },
  };
}

/**
 * Final-frame pass for 跃格. WebGL keeps the five filters real-time; the 2D
 * fallback retains composition even when hardware acceleration is unavailable.
 */
export function createKineticPrinter(canvas: HTMLCanvasElement): Printer {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    });
  } catch {
    /* Software-only WebViews fall through to the 2D compositor. */
  }
  if (gl) return webglPrinter(canvas, gl);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('跃格无法创建画布渲染上下文');
  return canvasPrinter(canvas, ctx);
}
