import { glyphCamera, type Camera } from './camera';
import type { colors, Settings } from './settings';
import common from './common.glsl?raw';
import fluid from './fluid.glsl?raw';
import flakes from './flakes.glsl?raw';
import origins from './origins.glsl?raw';
import lens from './lens.glsl?raw';
import refine from './refine.glsl?raw';
import image from './image.glsl?raw';
import grain from './grain.glsl?raw';
import ink from './ink.glsl?raw';
import arrival from './arrival.glsl?raw';
import arrivalVertex from './arrival.vert.glsl?raw';
import gather from './gather.glsl?raw';
import motesVertex from './motes.vert.glsl?raw';
import motes from './motes.glsl?raw';
import type { Lettering } from './score';
import { isLyricEffectTransparent } from '../lyricTransparency';

const vertex = `#version 300 es
void main(){gl_Position=vec4(float((gl_VertexID&1)<<2)-1.,float((gl_VertexID&2)<<1)-1.,0.,1.);}`;
const header = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D iChannel0,iChannel1,iChannel2;
uniform highp sampler2D iCoverage;
uniform vec3 iResolution;
uniform float iTime,iTimeDelta;
uniform int iFrame;
`;
const main = '\nvoid main(){mainImage(resultColor,gl_FragCoord.xy);}';

function compileProgram(gl: WebGL2RenderingContext, body: string, vert = vertex, mrt = false) {
  const p = gl.createProgram()!;
  for (const [kind, src] of [
    [gl.VERTEX_SHADER, vert],
    [
      gl.FRAGMENT_SHADER,
      header +
        'layout(location=0) out vec4 resultColor;\n' +
        // 仅 flakes / lens / refine 三个通道声明覆盖率输出（第二个颜色附件）。
        (mrt ? 'layout(location=1) out vec4 coverColor;\n' : '') +
        common +
        '\n' +
        body +
        main,
    ],
  ] as const) {
    const shader = gl.createShader(kind)!;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    gl.attachShader(p, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(p);
  return p;
}

function finishProgram(gl: WebGL2RenderingContext, p: WebGLProgram) {
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const error =
      gl
        .getAttachedShaders(p)
        ?.map((s) => gl.getShaderInfoLog(s))
        .join('\n') || gl.getProgramInfoLog(p);
    gl.deleteProgram(p);
    throw Error('Diamond Dust: ' + error);
  }
  const uniforms = [
    'iChannel0',
    'iChannel1',
    'iChannel2',
    'iResolution',
    'sheetSize',
    'iTime',
    'iTimeDelta',
    'frameCost',
    'iFrame',
    'lyricDelta',
    'wordCount',
    'words',
    'wordTimes',
    'vortices',
    'vortexCount',
    'basis',
    'EYE',
    'prevBasis',
    'prevEye',
    'FLOW_SPEED',
    'COLOR_FADE',
    'RELEASE',
    'swirlAmount',
    'flowMode',
    'WORD_COLORS',
    'WELL_INK',
    'SPARKLE',
    'FRESH_SHINE',
    'FOCUS',
    'APERTURE',
    'flakeSize',
    'WORD_SHADOW',
    'bevel',
    'letterTint',
    'sandStyle',
    'flyingMask',
    'bloomAmount',
    'filmGrain',
    'grainMap',
    'brightness',
    'sceneTint',
    'glyph3D',
    'glyphBasis',
    'glyphEye',
    'transparentBg',
    'iCoverage',
  ];
  const u = Object.fromEntries(uniforms.map((k) => [k, gl.getUniformLocation(p, k)]));
  gl.useProgram(p);
  for (let i = 0; i < 3; i++) gl.uniform1i(u['iChannel' + i], i);
  if (u.grainMap) gl.uniform1i(u.grainMap, 3);
  if (u.iCoverage) gl.uniform1i(u.iCoverage, 4);
  return { p, u };
}

const GRAIN = 7,
  FLOW_GRID = 8;

/**
 * Linking large programs synchronously blocks the main thread for about a
 * second in ANGLE/WebView2. Queue all links, then wait for
 * KHR_parallel_shader_compile so opening the lyrics page keeps painting its
 * transition instead of freezing on the first shader.
 */
async function linkPrograms(gl: WebGL2RenderingContext, grid: boolean) {
  const flakesPass = (grid ? '#define READ_GRID\n' : '') + origins + '\n' + flakes;
  const bodies = [fluid, flakesPass, lens, refine, gather + ink + image, gather + ink + arrival, motes, grain];
  if (grid) bodies.push('#define WRITE_GRID\n' + origins);
  const compiled = bodies.map((body, i) =>
    compileProgram(
      gl,
      body,
      i === 6 ? header + common + gather + motesVertex : i === 5 ? arrivalVertex : vertex,
      i >= 1 && i <= 3,
    ),
  );
  const parallel = gl.getExtension('KHR_parallel_shader_compile') as { COMPLETION_STATUS_KHR: number } | null;
  if (parallel) {
    while (compiled.some((p) => !gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR))) {
      if (gl.isContextLost()) throw Error('流麻闪粉 WebGL 上下文已丢失');
      await new Promise<void>((resolve) => setTimeout(resolve, 4));
    }
  }
  return compiled.map((p) => finishProgram(gl, p));
}
function texture(gl: WebGL2RenderingContext, mips = false) {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return tex;
}

export async function createRenderer(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('webgl2', {
    // alpha 创建时即开启：透明背景模式只切换输出 alpha，不重建上下文。
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'high-performance',
  });
  if (
    !context ||
    !(context.getExtension('EXT_color_buffer_float') || context.getExtension('EXT_color_buffer_half_float'))
  )
    throw Error('流麻闪粉需要 WebGL2 浮点渲染');
  const gl = context;
  // Half floats can't preserve sub-pixel motion at world-space distances.
  // Keep the original per-pixel backtrace on half-float-only devices.
  const grid = !!gl.getExtension('EXT_color_buffer_float');
  const programs = await linkPrograms(gl, grid);
  if (gl.isContextLost()) throw Error('流麻闪粉 WebGL 上下文已丢失');
  const quads = gl.createVertexArray();
  const instances = gl.createBuffer();
  gl.bindVertexArray(quads);
  gl.bindBuffer(gl.ARRAY_BUFFER, instances);
  for (let i = 0; i < 3; i++) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 48, i * 16);
    gl.vertexAttribDivisor(i, 1);
  }
  gl.bindVertexArray(null);
  const atlas = texture(gl);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, 1280, 256 * 24);
  let frame = 0,
    lastTime = -1,
    w = 0,
    h = 0;
  function target(
    maxLod = 0,
    width = w,
    height = h,
    kind: 'layer' | 'flow' | 'grain' = 'layer',
    coverage = false,
  ) {
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    function attach(index: number) {
      const tex = texture(gl, maxLod > 0);
      if (maxLod) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, maxLod);
      if (kind === 'flow') {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texStorage2D(gl.TEXTURE_2D, 1, index ? gl.RG32F : gl.RGBA32F, width, height);
      } else if (kind === 'grain') {
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGB10_A2, width, height);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
      }
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + index, gl.TEXTURE_2D, tex, 0);
      return tex;
    }
    const tex = attach(0);
    const distant = kind === 'flow' ? attach(1) : null;
    // 覆盖率附件常驻在 b/c/d 上：关掉透明时 drawBuffers 只留附件 0，行为与原版一致；
    // 打开透明时三个通道启用 MRT，把闪粉覆盖率沿景深模糊传到最终合成。
    let cover: WebGLTexture | null = null;
    if (coverage) {
      cover = texture(gl);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, cover, 0);
    }
    if (distant || coverage) gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('浮点帧缓冲不可用');
    return { tex, fbo, maxLod, width, height, distant, cover };
  }
  type Target = ReturnType<typeof target>;
  let layers: Target[] = [];
  let field: Target | undefined, grainLayer: Target | undefined;
  let denseField = false;
  function free(layer?: Target) {
    if (!layer) return;
    gl.deleteTexture(layer.tex);
    gl.deleteTexture(layer.distant);
    gl.deleteTexture(layer.cover);
    gl.deleteFramebuffer(layer.fbo);
  }
  let previous: Camera | undefined;
  function draw(
    time: number,
    dt: number,
    text: Lettering,
    reset: boolean,
    settings: Settings,
    view: Camera,
    palette: ReturnType<typeof colors>,
    glyphView?: Camera,
    frameCost = dt,
  ) {
    const s = settings;
    // 每帧直接读取透明背景开关：预览与主舞台共用这条渲染路径，切换立即生效。
    const transparentMode = isLyricEffectTransparent('sandglint');
    const ratio = Math.min(
      1,
      Math.sqrt([520000, 1040000, 2070000][s.quality] / (canvas.width * canvas.height)),
    );
    const width = Math.max(2, 2 * Math.round((canvas.width * ratio) / 2)),
      height = Math.max(2, 2 * Math.round((canvas.height * ratio) / 2));
    if (width !== w || height !== h) {
      layers.forEach(free);
      w = width;
      h = height;
      // The lens reads up to LOD .9 and bloom up to LOD 5.
      layers = [
        target(),
        target(),
        target(1, width, height, 'layer', true),
        target(0, width, height, 'layer', true),
        target(5, width, height, 'layer', true),
      ];
      reset = true;
    }
    if (reset) frame = 0;
    const old = !previous || reset ? view : previous;
    previous = view;
    const matrix = [...view.right, ...view.up, ...view.forward];
    // Follow-camera mode paints lyrics on the sheet in 3D: layout coordinates go
    // through the fixed reference camera, then the live camera projects the sheet.
    const glyph3D = glyphView || s.cameraMode === 1 ? 1 : 0;
    const glyphLive = glyphView ?? (s.cameraMode === 1 ? glyphCamera(s) : view);
    const glyphMatrix = [...glyphLive.right, ...glyphLive.up, ...glyphLive.forward];
    const delta = frame === 0 ? 0 : Math.max(0, time - lastTime);
    lastTime = time;
    if (text.uploads.length) {
      gl.bindTexture(gl.TEXTURE_2D, atlas);
      for (const { row, width, data } of text.uploads)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row * 256, width, 256, gl.RED, gl.UNSIGNED_BYTE, data);
    }
    const a = layers[frame % 2],
      prev = layers[1 - (frame % 2)],
      b = layers[2],
      c = layers[3],
      d = layers[4];
    function pass(index: number, out: Target | null, channels: (WebGLTexture | null)[]) {
      const ctx = gl;
      const { p, u } = programs[index];
      ctx.bindFramebuffer(ctx.FRAMEBUFFER, out?.fbo ?? null);
      if (out?.cover) {
        // flakes(1)/lens(2)/refine(3) 在透明模式写覆盖率附件；其余情况只写颜色附件 0。
        ctx.drawBuffers(
          transparentMode && index >= 1 && index <= 3
            ? [ctx.COLOR_ATTACHMENT0, ctx.COLOR_ATTACHMENT1]
            : [ctx.COLOR_ATTACHMENT0],
        );
      }
      const x = out ? out.width : canvas.width,
        y = out ? out.height : canvas.height;
      ctx.viewport(0, 0, x, y);
      ctx.useProgram(p);
      if (u.transparentBg) ctx.uniform1f(u.transparentBg, transparentMode ? 1 : 0);
      ctx.uniform3f(u.iResolution, x, y, 1);
      ctx.uniform1f(u.iTime, time);
      ctx.uniform1f(u.iTimeDelta, dt);
      ctx.uniform1i(u.iFrame, frame);
      ctx.uniformMatrix3fv(u.basis, false, matrix);
      ctx.uniform3fv(u.EYE, view.eye);
      if (u.glyph3D) ctx.uniform1i(u.glyph3D, glyph3D);
      if (u.glyphBasis) ctx.uniformMatrix3fv(u.glyphBasis, false, glyphMatrix);
      if (u.glyphEye) ctx.uniform3fv(u.glyphEye, glyphLive.eye);
      if (index === FLOW_GRID) ctx.uniform2f(u.sheetSize, w, h);
      if (index === 0 || index === 1 || index === FLOW_GRID) {
        ctx.uniform1f(u.FLOW_SPEED, s.speed * 0.01);
        ctx.uniform1f(u.swirlAmount, s.swirl * 0.01);
        ctx.uniform1i(u.flowMode, s.flow);
      }
      if (index === 0) {
        ctx.uniform1f(u.frameCost, frameCost);
        ctx.uniformMatrix3fv(u.prevBasis, false, [...old.right, ...old.up, ...old.forward]);
        ctx.uniform3fv(u.prevEye, old.eye);
        ctx.uniform1f(u.WELL_INK, s.ink * 0.01);
        ctx.uniform1f(u.COLOR_FADE, s.persistence);
      }
      if (index === 1) {
        ctx.uniform1f(u.flakeSize, s.flakes * 0.01);
        ctx.uniform1f(u.SPARKLE, s.sparkle * 0.01);
        ctx.uniform1f(u.FRESH_SHINE, s.fresh * 0.01);
        ctx.uniform1f(u.FOCUS, 1 + view.distance * (1.2 + s.focus * 0.006));
        ctx.uniform1f(u.APERTURE, (0.00059 * s.aperture * view.distance) / 2.129);
      }
      if (index >= 4 && index <= 6) {
        ctx.uniform4f(u.sandStyle, s.finish, s.luster * 0.01, s.foil * 0.01, s.motion * 0.01);
        ctx.uniform1f(u.WORD_SHADOW, s.shadow * 0.01);
        ctx.uniform1f(u.bevel, s.bevel * 0.25);
        ctx.uniform1f(u.letterTint, s.tint * 0.01);
        ctx.uniform1i(u.flyingMask, text.flights.mask);
        ctx.uniform1f(u.bloomAmount, s.bloom * 0.01);
        ctx.uniform1f(u.filmGrain, s.grain * 0.01);
        ctx.uniform1f(u.brightness, s.light * 0.01);
        ctx.uniform1f(u.sceneTint, palette.tint);
      }
      if (u.lyricDelta) ctx.uniform1f(u.lyricDelta, delta);
      if (u.vortices) {
        ctx.uniform1i(u.vortexCount, text.vortexCount);
        if (text.vortexCount) ctx.uniform4fv(u.vortices, text.vortices, 0, text.vortexCount * 4);
      }
      if (u.wordCount || index === 5 || index === 6) {
        ctx.uniform1i(u.wordCount, text.count);
        ctx.uniform1f(u.RELEASE, s.dissolve * 0.001);
        ctx.uniform3fv(u.WORD_COLORS, palette.rgb);
        ctx.uniform4fv(u.words, text.words);
        ctx.uniform4fv(u.wordTimes, text.times);
      }
      channels.forEach((texture, i) => {
        ctx.activeTexture(ctx.TEXTURE0 + i);
        ctx.bindTexture(ctx.TEXTURE_2D, texture);
      });
      if (index === 5 || index === 6) {
        const { values, count } = text.flights;
        ctx.bindVertexArray(quads);
        ctx.bindBuffer(ctx.ARRAY_BUFFER, instances);
        ctx.enable(ctx.BLEND);
        if (index === 6) {
          const { grains, gathering } = text.flights;
          ctx.bufferData(ctx.ARRAY_BUFFER, grains, ctx.STREAM_DRAW, 0, gathering * 12);
          ctx.blendFunc(ctx.ONE, ctx.ONE);
          ctx.drawArraysInstanced(ctx.POINTS, 0, Math.round([11, 23, 32][s.quality] * s.grains), gathering);
        } else {
          ctx.bufferData(ctx.ARRAY_BUFFER, values, ctx.STREAM_DRAW, 0, count * 12);
          ctx.blendFunc(ctx.ONE, ctx.ONE_MINUS_SRC_ALPHA);
          ctx.drawArraysInstanced(ctx.TRIANGLE_STRIP, 0, 4, count);
        }
        ctx.disable(ctx.BLEND);
        ctx.bindVertexArray(null);
      } else ctx.drawArrays(ctx.TRIANGLES, 0, 3);
      if (out?.maxLod) {
        ctx.bindTexture(ctx.TEXTURE_2D, out.tex);
        ctx.generateMipmap(ctx.TEXTURE_2D);
      }
    }
    if (s.grain && (grainLayer?.width !== canvas.width || grainLayer.height !== canvas.height)) {
      free(grainLayer);
      grainLayer = target(0, canvas.width, canvas.height, 'grain');
      pass(GRAIN, grainLayer, []);
    }
    if (grid) {
      // Oblique views and tight vortices have more curvature in screen space.
      // Use hysteresis so camera breathing cannot churn allocations at the boundary.
      denseField = !!s.swirl || -view.forward[1] < (denseField ? 0.76 : 0.68);
      const pitch = denseField ? 2 : 5;
      const cols = Math.ceil(w / pitch) + 3,
        rows = Math.ceil(h / pitch) + 3;
      if (field?.width !== cols || field.height !== rows) {
        free(field);
        field = target(0, cols, rows, 'flow');
      }
    }
    pass(0, a, [prev.tex, atlas]);
    if (field) pass(FLOW_GRID, field, []);
    pass(1, b, field ? [a.tex, field.tex, field.distant!] : [a.tex]);
    pass(2, c, [b.tex, a.tex, null, null, b.cover]);
    pass(3, d, [c.tex, b.tex, a.tex, null, c.cover]);
    pass(4, null, [d.tex, atlas, a.tex, grainLayer?.tex ?? d.tex, d.cover]);
    if (text.flights.count) pass(5, null, [d.tex, atlas]);
    if (text.flights.gathering && s.grains > 0) pass(6, null, [d.tex, atlas]);
    frame++;
  }
  return {
    draw,
    dispose() {
      layers.forEach(free);
      free(field);
      free(grainLayer);
      gl.deleteBuffer(instances);
      gl.deleteVertexArray(quads);
      gl.deleteTexture(atlas);
      for (const { p } of programs) gl.deleteProgram(p);
    },
  };
}
