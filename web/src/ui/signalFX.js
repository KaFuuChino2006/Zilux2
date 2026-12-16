import * as T from 'three';

const tone = (source, light, sat = 1) => new T.Color().setHSL(
  source.h, Math.min(.94, Math.max(.48, source.s) * sat), light, T.SRGBColorSpace,
);
const hex = (c) => '#' + c.getHexString();
const face = (a, b) => ({
  lights: [tone(a,.66), tone(b,.69), tone(a,.89,.65), tone(a,.61), tone(b,.78), tone(a,.59,1.6), tone(b,.81)],
  cream: hex(tone(a,.93,.85)),
  gold: hex(tone(b,.62,1.8)),
  cold: hex(tone(a,.64,1.65)),
  dark: hex(tone(a,.075)),
  screen: hex(tone(a,.19)),
  bulb: tone(a,.81,.85),
});
function makeSignalPalette(frontA, frontB, backA, backB) {
  return {
    primary: tone(frontA, .65, 1.35),
    accent: tone(backA, .68, 1.35),
    front: face(frontA, frontB),
    back: face(backA, backB),
  };
}

// Derive separate brightness levels once per cover. Dark artwork should
// colour the stage without making the sung portion of a word unreadable.
export function signalPalette(cover) {
  if (!cover) return null;
  const parse = (hex) => new T.Color(hex).getHSL({}, T.SRGBColorSpace);
  const main = parse(cover.dominant);
  const other = cover.palette.map(parse).find(({ h, s }) => {
    const d = Math.abs(h - main.h);
    return s > .15 && Math.min(d, 1 - d) > .075;
  }) ?? { ...main, h: main.h + .1 };
  return makeSignalPalette(main, other, other, main);
}

// Random stage scheme: every roll picks four distinct colours from anywhere on
// the hue wheel, pairs them into a front face and a back face, and derives the
// same light / TV tones as the cover palette. `avoid` keeps consecutive rolls
// from landing on nearly the same front/back hues.
export function randomSignalPalette(seed = Math.random(), avoid = null) {
  const raw = Math.abs(Number(seed) || 0);
  const mixed = Math.sin(raw * 127.1 + 311.7) * 43758.5453123;
  let state = (Math.floor((mixed - Math.floor(mixed)) * 4294967296) ^ 0x9e3779b9) >>> 0;
  const rnd = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const dist = (a, b) => {
    const d = Math.abs(a - b) % 1;
    return Math.min(d, 1 - d);
  };
  let hues = [];
  for (let attempt = 0; attempt < 60; attempt++) {
    hues = [];
    let guard = 0;
    while (hues.length < 4 && guard++ < 160) {
      const h = rnd();
      if (hues.every((x) => dist(x, h) > 0.085)) hues.push(h);
    }
    if (hues.length < 4) continue;
    if (!avoid || (dist(hues[0], avoid.a) > 0.045 && dist(hues[2], avoid.b) > 0.045)) break;
  }
  while (hues.length < 4) hues.push(rnd());
  const source = (h) => ({ h, s: 0.66 + rnd() * 0.26, l: 0.64 });
  const palette = makeSignalPalette(source(hues[0]), source(hues[1]), source(hues[2]), source(hues[3]));
  palette.hues = hues.slice();
  return palette;
}

// A short horizontal sync slip across the whole lens. Displace colour and
// depth together, tapering at the frame edges to avoid stretched borders.
export const lensSlip = /* glsl */ `
  uniform vec2 lensFault;
  float hashBand(vec2 p) {
    return fract(52.982 * fract(dot(p, vec2(.06711056,.00583715))));
  }
  vec2 slip(vec2 uv, out float split, out float scan) {
    float power = lensFault.x;
    split = 0.;
    scan = 0.;
    if (power < .001) return uv;
    float tick = floor(lensFault.y * 26.);
    float strip = hashBand(vec2(floor(uv.y * 22.), tick));
    float line = hashBand(vec2(floor(uv.y * 130.), tick + 19.));
    float sweep = abs(fract(uv.y + lensFault.y * 2.4) - .5);
    float catchUp = 1. - smoothstep(.01, .085, sweep);
    float dx = (strip - .5) * (.012 + .11 * step(.78, strip))
             - .039 * catchUp - .027 * step(.94, line);
    float edge = smoothstep(0., .10, min(uv.x, 1. - uv.x));
    split = power * edge * (.004 + .22 * abs(dx));
    scan = power * (.16 * step(.92, line) + .18 * catchUp);
    return uv + vec2(dx * edge * power, 0.);
  }
`;

// Whole-lens distortion pool used during the automatic camera orbit. Each spin
// picks one enabled look and holds it for the whole turn, fading in and out.
export const lensTurnShader = /* glsl */ `
  uniform vec3 lensTurn; // x: power 0..1, y: mode index, z: time+seed
  vec2 turnUV(vec2 uv, out float split) {
    split = 0.;
    float power = lensTurn.x;
    if (power < .001) return uv;
    int mode = int(lensTurn.y + .5);
    float t = lensTurn.z;
    vec2 q = uv - .5;
    vec2 r = uv;
    if (mode == 0) {
      // Horizontal band slip, wider swaths than the idle glitch.
      float band = floor(uv.y * 16. + hashBand(vec2(t * 37.1, 1.7)) * 4.);
      float h = hashBand(vec2(band, floor(t * 18.)));
      r.x += (h - .5) * .12 * power * step(.35, h) + sin(uv.y * 40. + t * 23.) * .006 * power;
      split = power * (.007 + .03 * abs(r.x - uv.x));
    } else if (mode == 1) {
      // Vertical roll plus a diagonal shear.
      r.y = fract(r.y + (uv.x - .5) * .15 * power + t * .1 * power);
      r.x += (r.y - .5) * .035 * power;
      split = power * .014;
    } else if (mode == 2) {
      // Slow chromatic prism breathing zoom.
      float z = 1. - .032 * power * sin(t * 2.4 + uv.y * 3.);
      r = .5 + q * z;
      split = power * .02;
    } else if (mode == 3) {
      // Gentle barrel zoom with a slow swirl.
      float a = power * .03 * sin(t * 2. + uv.x * 4.);
      float c = cos(a), s = sin(a);
      r = .5 + mat2(c, -s, s, c) * q * (1. - .032 * power);
      split = power * .008;
    } else if (mode == 4) {
      // Horizontal strips shuffled sideways.
      float rows = 20.;
      float row = floor(uv.y * rows);
      float h = hashBand(vec2(row, floor(t * 22.)));
      r.x = fract(r.x + (h - .5) * .22 * power * step(.45, h));
      split = power * .022;
    } else if (mode == 5) {
      // Soft water-ripple warp.
      r.x += sin(uv.y * 36. + t * 21.) * .015 * power;
      r.y += sin(uv.x * 27. + t * 17.) * .01 * power;
      split = power * .013;
    } else if (mode == 6) {
      // Pixel-block mosaic sampling.
      vec2 cells = vec2(1.7777, 1.) * mix(180., 64., power);
      vec2 cell = floor(uv * cells);
      vec2 cellUV = (cell + .5) / cells;
      float h = hashBand(cell + floor(t * 16.));
      r = mix(uv, cellUV, step(.68, h) * power * .9);
      split = power * .02;
    } else {
      // Mirrored kaleidoscope fold.
      vec2 p = abs(fract(uv * vec2(1.8, 1.) + vec2(t * .05, 0.)) - .5);
      r = mix(uv, p, .26 * power);
      r.x += sin(uv.y * 22. + t * 16.) * .012 * power;
      split = power * .018;
    }
    return clamp(r, .001, .999);
  }
`;

// Distort the incoming video signal only. Glass highlights, the bezel and the
// physical scanline pitch stay in place. Keep the wipe in texture coordinates.
export const crtSample = /* glsl */ `
  vec2 tvUV = vMapUv;
  vec2 tvDx = dFdx(vMapUv), tvDy = dFdy(vMapUv);
  float fault = signalFX.x;
  float remaining = signalFX.y;
  float oldWeight = 0.;
  float oldMask = 1.;
  float newMask = 1.;
  vec2 oldUV = tvUV;
  vec2 ghostUV = tvUV;
  float ghostAmt = 0.;
  float styleSplit = 0.;
  float invNew = 0.;
  float flashNew = 0.;
  float tear = 0.;
  if (remaining > .001 && handoff.x > .001 && lyricWipe.z > 0.) {
    // Each lyric TV draws its own glitch entrance/exit from a pool of 12
    // styles. remaining runs 1 -> 0 over the cut; t runs 0 -> 1 with it.
    float t = 1. - remaining;
    float amp = clamp(handoff.x, 0., 1.);
    float rem = remaining * remaining * amp;
    float id = floor(glitchStyle.x + .5);
    float gv = glitchStyle.y;
    float gd = glitchStyle.z < 0. ? -1. : 1.;
    float ga = glitchStyle.w;
    float k = 1. - pow(1. - t, 2.);
    oldWeight = handoff.y * (1. - smoothstep(0., .46, t));
    if (id < .5) {
      // 0: vertical roll + slice tearing
      tvUV.y += gd * rem * (.55 + .25 * ga);
      tvUV.y += rem * .018 * sin(vMapUv.x * 20. + t * 34. + gv * 6.28);
      tvUV.x += remaining * .02 * sin(vMapUv.y * 26. + t * 40.);
      oldUV.y -= gd * k * (.42 + .2 * ga);
      oldWeight = handoff.y * (1. - smoothstep(.02, .5 + .12 * ga, t));
      styleSplit = rem * .035;
      float sl = floor(vMapUv.y * 18. + gv * 3.);
      float r = fract(sin(sl * 12.9898 + gv * 78.233) * 43758.5453);
      tvUV.x += remaining * step(.74, r) * (r - .6) * .26 * amp;
    } else if (id < 1.5) {
      // 1: horizontal whip with motion smear
      tvUV.x += gd * rem * (.62 + .18 * ga);
      tvUV.x += rem * .035 * sin(vMapUv.y * 70. + t * 46.);
      tvUV.y += rem * .012 * sin(vMapUv.y * 26. + gv * 5.);
      tvUV.x += remaining * step(.8, fract(vMapUv.y * 22. + gv)) * .06 * amp;
      oldUV.x -= gd * k * (.5 + .16 * ga);
      ghostAmt = clamp(rem * 1.15, 0., .72);
      ghostUV = tvUV - vec2(gd * (.09 + .03 * ga), 0.);
      styleSplit = rem * .04;
    } else if (id < 2.5) {
      // 2: horizontal slice shred with missing blocks
      float slices = 15. + floor(ga * 3.) * 3.;
      float sy = floor(vMapUv.y * slices);
      float tick = floor(t * 16.);
      float r = fract(sin(sy * 12.9898 + gv * 78.233 + tick * 3.71) * 43758.5453);
      float r0 = fract(sin(sy * 4.531 + gv * 37.719) * 43758.5453);
      float sh = (r - .5) * step(.35, r) * 2.;
      tvUV.x += sh * rem * .5;
      tvUV.x += remaining * .03 * sin(vMapUv.y * 44. + t * 50.);
      oldUV.x -= sh * k * .34 * amp;
      float hole = step(.82, r0);
      oldWeight = handoff.y * (1. - smoothstep(.02, .58, t)) * (1. - hole * (1. - smoothstep(0., .18, t)));
      newMask = mix(1., smoothstep(.1, .42, t), hole);
      styleSplit = rem * .06;
    } else if (id < 3.5) {
      // 3: chroma ghost / channel separation
      tvUV.x += gd * (.018 * remaining + .012 * sin(vMapUv.y * 50. + t * 30.) * remaining) * amp;
      tvUV.y += rem * .01 * sin(vMapUv.x * 16. + gv * 6.);
      oldUV.x -= gd * (.045 + .03 * ga) * k;
      oldWeight = handoff.y * (1. - smoothstep(.04, .5, t));
      styleSplit = rem * (.11 + .05 * ga);
      tear = max(tear, remaining * step(.55, fract(vMapUv.y * 34. + gv * 7.)));
    } else if (id < 4.5) {
      // 4: zoom punch with a slight twist
      float s = remaining * remaining * amp;
      float zoom = 1. + s * (.5 + .25 * ga);
      float ang = s * gd * .18;
      float cs = cos(ang), sn = sin(ang);
      vec2 c = tvUV - vec2(.5, .5);
      tvUV = vec2(.5, .5) + vec2(c.x * cs - c.y * sn, c.x * sn + c.y * cs) * zoom;
      tvUV.y += s * .02 * sin(vMapUv.x * 18. + gv * 6.);
      float z2 = 1. + k * .22 * amp;
      vec2 oc = oldUV - vec2(.5, .5);
      oldUV = vec2(.5, .5) + oc * z2;
      oldUV.x += gd * k * .1 * amp;
      oldWeight = handoff.y * (1. - smoothstep(.02, .52, t));
      styleSplit = s * .05;
    } else if (id < 5.5) {
      // 5: CRT collapse to a bright line, then unfold
      float cy = .5 + gd * .04;
      float bandNew = .5 * k;
      float bandOld = .5 * (1. - k);
      float dn = abs(vMapUv.y - cy);
      newMask = 1. - smoothstep(bandNew - .015, bandNew + .015, dn);
      oldMask = 1. - smoothstep(bandOld - .015, bandOld + .015, dn);
      tvUV.x += gd * (1. - k) * .12 * amp;
      oldUV.x -= gd * k * .12 * amp;
      oldWeight = handoff.y * (1. - smoothstep(.62, .86, t));
      flashNew = sin(3.14159 * clamp(t, 0., 1.)) * amp * 1.25;
      styleSplit = remaining * .03;
    } else if (id < 6.5) {
      // 6: block dissolve with shuffled cells
      vec2 cells = vec2(17. + floor(ga * 4.), 12.);
      vec2 cell = floor(vMapUv * cells);
      float r = fract(sin(dot(cell, vec2(127.1, 311.7)) + gv * 57.3) * 43758.5453);
      float r2 = fract(r * 91.7 + ga);
      float th = .08 + r * .7;
      newMask = 1. - smoothstep(th, th + .14, remaining);
      float th2 = .12 + r2 * .72;
      oldMask = smoothstep(th2, th2 + .12, remaining);
      vec2 cellSize = vec2(1., 1.) / cells;
      vec2 shift = (vec2(r, fract(r * 7.3 + gv)) - vec2(.5, .5)) * cellSize * remaining * 1.6 * amp;
      tvUV = vMapUv + shift;
      oldUV = vMapUv - shift * .7;
      oldWeight = handoff.y * (1. - smoothstep(.82, .98, t));
      styleSplit = remaining * .015;
      tear = max(tear, remaining * step(.6, r));
    } else if (id < 7.5) {
      // 7: tape wrap roll with split seam
      tvUV.y = fract(vMapUv.y + gd * remaining * (.32 + .3 * ga) * amp);
      tvUV.x += remaining * .03 * sin(vMapUv.y * 30. + t * 24.) * amp;
      oldUV.y = fract(vMapUv.y - gd * k * (.28 + .24 * ga) * amp);
      oldUV.x -= remaining * .02 * amp;
      oldWeight = handoff.y * (1. - smoothstep(.16, .5, t));
      styleSplit = remaining * (.05 + .04 * ga);
      ghostAmt = remaining * remaining * .5 * amp;
      ghostUV = tvUV - vec2(0., gd * .06);
      tear = max(tear, remaining * step(.7, fract(vMapUv.y * 21. + gv * 5.)));
    } else if (id < 8.5) {
      // 8: sine wave ripple
      float s = remaining * remaining * amp;
      tvUV.x += sin(vMapUv.y * 26. + t * 34. + gv * 6.28) * .055 * s;
      tvUV.y += sin(vMapUv.y * 11. + t * 20.) * .014 * s;
      tvUV.x += (vMapUv.y - .5) * .06 * s;
      oldUV.x -= sin(vMapUv.y * 22. - t * 28.) * .075 * k * amp;
      oldUV.y += cos(vMapUv.y * 15. + gv * 5.) * .022 * k * amp;
      oldWeight = handoff.y * (1. - smoothstep(.05, .52, t));
      styleSplit = rem * (.04 + .04 * ga);
    } else if (id < 9.5) {
      // 9: horizontal blind shutter
      float rows = 7. + floor(ga * 3.) * 2.;
      float ry = fract(vMapUv.y * rows);
      float r = fract(sin(floor(vMapUv.y * rows) * 91.7 + gv * 37.) * 43758.5453);
      float d = abs(ry - .5);
      newMask = step(d, clamp(t * 1.55 - r * .28, 0., 1.) * .5);
      oldMask = step(d, clamp(1. - t * 1.9 - r * .2, 0., .5));
      tvUV.x += (r - .5) * remaining * .08 * amp;
      oldUV.x -= (r - .5) * remaining * .08 * amp;
      oldWeight = handoff.y * (1. - smoothstep(.72, .97, t));
      styleSplit = remaining * .05 * amp;
    } else if (id < 10.5) {
      // 10: inverted strobe flash
      float s = remaining * remaining * amp;
      tvUV.x += gd * sin(t * 42. + gv * 6.28) * .045 * s;
      tvUV.y += cos(t * 33. + gv * 4.) * .02 * s;
      oldUV.x -= gd * k * .1 * amp;
      oldWeight = handoff.y * (1. - smoothstep(.02, .42, t));
      float strobe = step(.42, fract(t * 6. + gv));
      invNew = clamp(remaining * 1.4, 0., 1.) * amp * strobe;
      flashNew = remaining * remaining * remaining * amp * 1.1;
      styleSplit = s * .07;
    } else {
      // 11: heat melt / vertical drip
      float s = remaining * remaining * amp;
      tvUV.x += sin(vMapUv.y * 44. + t * 22. + gv * 6.) * .04 * s + gd * .07 * s;
      tvUV.y += (vMapUv.y - .5) * .05 * s;
      oldUV.x -= gd * .1 * k * amp;
      oldUV.y -= .04 * k * amp;
      oldWeight = handoff.y * (1. - smoothstep(.02, .5, t));
      ghostAmt = clamp(remaining * .85 * amp, 0., .7);
      ghostUV = tvUV + vec2(.012 * sin(vMapUv.y * 60.), .05 + .03 * ga);
      styleSplit = remaining * .05 * amp;
      tear = max(tear, remaining * step(.68, fract(vMapUv.y * 26. + gv * 9.)));
    }
  }
  if (fault > .001) {
    float tickTV = floor(glassTime * 24.) + signalFX.w;
    float groupTV = floor(vMapUv.y * 17.);
    float nTV = fract(sin(dot(vec2(groupTV,tickTV),vec2(12.9898,78.233))) * 43758.54);
    float bandTV = 1. - smoothstep(.01,.098,abs(fract(vMapUv.y - glassTime * 1.8 + signalFX.w) - .5));
    tear = max(tear, max(bandTV, step(.77, nTV)));
    tvUV.x += fault * (tear * (.034 + .11 * (nTV - .5)) + .003 * sin(tickTV + vMapUv.y * 308.));
  }
  vec4 tvPixel = textureGrad(map, tvUV, tvDx, tvDy);
  if (ghostAmt > .001) {
    vec4 ghostPixel = textureGrad(map, ghostUV, tvDx, tvDy);
    tvPixel.rgb = mix(tvPixel.rgb, ghostPixel.rgb, ghostAmt);
  }
  if (fault > .001 || styleSplit > .001) {
    vec2 splitTV = vec2(styleSplit + fault * (.008 + .028 * tear), 0.);
    tvPixel.r = textureGrad(map, tvUV + splitTV, tvDx, tvDy).r;
    tvPixel.b = textureGrad(map, tvUV - splitTV, tvDx, tvDy).b;
  }
  if (invNew > .001) tvPixel.rgb = mix(tvPixel.rgb, vec3(1.) - tvPixel.rgb, invNew);
  if (flashNew > .001) tvPixel.rgb += vec3(.62,.82,1.) * flashNew * newMask;
  if (fault > .001) {
    vec2 cellTV = floor(vMapUv * vec2(308.,164.)) + floor(glassTime * 32.);
    float snowTV = fract(52.982 * fract(dot(cellTV,vec2(.06711056,.00583715))));
    tvPixel.rgb += vec3(.64,.87,1.) * fault * (.045 + .38 * tear) * snowTV * snowTV;
  }
  if (lyricWipe.z > 0.) {
    tvPixel.rgb *= newMask;
    float row = step(.5,tvUV.y)*step(1.5,lyricWipe.z);
    float x = 1. - tvUV.x + (.09*400./512.) * tvUV.y;
    float cursor = mix(lyricWipe.x,lyricWipe.y,row);
    float feather = max(.012,1.15*fwidth(x));
    float sung = smoothstep(-feather,feather,cursor-x);
    float letter = smoothstep(.09,.36,min(tvPixel.g,tvPixel.b));
    float spark = exp(-abs(cursor-x)*36.) * mix(singing.x,singing.y,row);
    tvPixel.rgb *= mix(vec3(1.),ink,sung*letter);
    tvPixel.rgb += letter * spark * (.27*ink+.12);
    if (oldWeight > .001) {
      vec3 prior = textureGrad(previousMap,oldUV,tvDx,tvDy).rgb;
      float oldLetter = smoothstep(.09,.36,min(prior.g,prior.b));
      prior *= mix(vec3(1.),ink,oldLetter);
      tvPixel.rgb = mix(tvPixel.rgb,prior * oldMask,oldWeight);
    }
  }
  diffuseColor *= tvPixel;
`;

export const LYRIC_GLITCH_STYLES = 12;
function hash32(x) {
  x = Math.imul(x ^ (x >>> 16), 2246822507);
  x = Math.imul(x ^ (x >>> 13), 3266489909);
  return (x ^ (x >>> 16)) >>> 0;
}
// Deterministic per-TV, per-cut draw: the same seek lands on the same style
// while every TV rolls its own style, direction, strength and delay.
export function lyricGlitchPick(no, index, tile, seed = 0) {
  const mix = Math.imul(seed | 0, 0x85ebca6b) >>> 0;
  const a = hash32(((no + 1) * 7919 + (index + 1) * 104729 + (tile + 2) * 1299709 + mix) >>> 0);
  const b = hash32(a ^ 0x9e3779b9);
  const c = hash32(b + 0x7f4a7c15);
  return {
    id: a % LYRIC_GLITCH_STYLES,
    gv: (b & 0xffff) / 65535,
    gd: (b >>> 16) & 1 ? -1 : 1,
    ga: ((b >>> 20) & 0xfff) / 4095,
    delay: ((c & 0xffff) / 65535) * 0.16,
  };
}
export function tuneScreen(screen, frame, pan, bass) {
  const { no, mat, tile, lyric } = screen;
  // Lyric TVs follow their own scheduled switches: a cut can roll in sync or
  // walk screen by screen, and each sung word can roll a fresh style mid-line.
  const fx = lyric ? frame.screenFx?.[tile >= 0 ? tile : 4] : null;
  const phase = lyric && fx ? fx.phase : frame.change;
  const pick = lyric
    ? lyricGlitchPick(no, fx ? fx.index : frame.index, tile, fx ? fx.seed : 0)
    : null;
  const stagger = pick && lyric && !fx ? pick.delay * frame.transition : 0;
  const amount = Math.min(1, Math.max(0, phase / Math.max(0.35, 1 - stagger)));
  const ease = amount * amount * (3 - 2 * amount);
  const motion = lyric ? amount : 0;
  const amp = lyric ? (fx ? fx.amp : frame.transition) : 0;
  const prevOn = lyric ? (fx ? fx.prev : false) && !!frame.previous : false;
  mat.handoff.value.set(amp, prevOn ? Math.min(1, amp * 3) : 0);
  if (pick) mat.style.value.set(pick.id, pick.gv, pick.gd, pick.ga);
  else mat.style.value.set(0, 0, 1, 0);
  const seed = ((no * 47) % 101) / 101;
  let glitch = ease * (lyric ? 0.32 : 1.1) + pan * (lyric ? 0.20 : 0.84);
  if (!lyric) {
    const burst = (frame.time * 0.28 + seed) % 1;
    if (burst < 0.055) glitch += Math.sin((burst * Math.PI) / 0.055) * (0.68 + 0.42 * bass);
  }
  mat.fx.value.set(Math.min(1, glitch) * frame.glitch, motion, (fx ? fx.index : frame.index) % 3, seed);
}

// A Gaussian core and a broad penumbra share the same world-space axis as
// the light. The floor is shaded directly, with no overlapping decal planes.
export const beamLayout = /* glsl */ `
  uniform vec4 beamBase[4]; // ground centre and radius
  uniform vec3 beamUp[4];
  uniform vec4 beamTint[4]; // linear radiance and foreground attenuation
  uniform float rigPower;
`;

export const stageMist = /* glsl */ `
  ${beamLayout}
  uniform sampler2D stageDepth;
  uniform mat4 viewToWorld, clipToView;

  vec3 eyeToSurface(vec2 uv) {
    uv = clamp(uv, 0., 1.);
    float z = texture2D(stageDepth, uv).r;
    vec4 hit = clipToView * vec4(uv * 2. - 1., z * 2. - 1., 1.);
    return hit.xyz / hit.w;
  }

  vec3 litMist(vec2 uv, vec2 blur) {
    if (rigPower <= 0.) return vec3(0.);
    vec3 eye = viewToWorld[3].xyz;
    vec3 path = mat3(viewToWorld) * eyeToSurface(uv);
    float stopAt = max(.001, length(path));
    vec3 ray = path / stopAt;
    vec3 result = vec3(0.);
    // Blur the occlusion along the same shutter path as the stage. Keep
    // separate depths at silhouettes so a far wall never moves a near edge.
    vec4 stops = vec4(stopAt);
    if (dot(blur,blur) > 1.e-8) {
      stops = vec4(length(eyeToSurface(uv - .8 * blur)), length(eyeToSurface(uv - .4 * blur)),
                   length(eyeToSurface(uv + .4 * blur)), length(eyeToSurface(uv + .8 * blur)));
    }

    for (int i = 0; i < 4; ++i) {
      vec3 axis = beamUp[i];
      vec3 rel = eye - beamBase[i].xyz;
      vec3 across = rel - axis * dot(rel, axis);
      vec3 slope = ray - axis * dot(ray, axis);
      // Closest approach to the beam, including a gentle vertical falloff.
      // This keeps the integral bounded even when looking along its axis.
      float spread = dot(slope, slope) + .042 * ray.y * ray.y + .002;
      float mid = -(dot(across, slope) + .042 * (rel.y - 3.6) * ray.y) / spread;
      float h = rel.y + mid * ray.y;
      // Diffuse the high end before it can narrow to a visible emitter.
      float radius = beamBase[i].w * clamp(1. - h / 12., .46, 1.);
      vec3 delta = across + slope * mid;
      float r2 = dot(delta, delta) / (radius * radius);
      float span = radius * inversesqrt(spread);
      // Approximate the integrated Gaussian between the eye and the first
      // opaque surface. A foreground object obscures only the mist behind it.
      float visible = smoothstep(-span, span, stopAt - mid)
                    + dot(smoothstep(-span, span, stops - mid), vec4(1.));
      // Stop the beam at its aim point instead of letting the cone run
      // through the tower to the floor behind it.
      float along = dot(rel + mid * ray, axis);
      float ending = smoothstep(-.95, .42, along);
      float coverage = smoothstep(-span, span, mid - .62) * visible * ending * .2;
      float altitude = smoothstep(-.55, 1.45, h) * (1. - smoothstep(4.3, 10.6, h));
      float fog = .74 * exp(-4.6 * r2) + .26 * exp(-1.42 * r2);
      float density = mix(.52, 1.35, smoothstep(.1, 5., h));
      result += beamTint[i].rgb * beamTint[i].a * fog * coverage * altitude * density;
    }
    return result * .32;
  }
`;

export const stagePools = /* glsl */ `
  ${beamLayout}
  vec3 poolLight(vec3 p) {
    vec3 c = vec3(0.);
    if (rigPower <= 0.) return c;
    for (int i = 0; i < 4; ++i) {
      vec3 d = p - beamBase[i].xyz;
      vec3 ortho = d - beamUp[i] * dot(d, beamUp[i]);
      float radius = beamBase[i].w;
      float r2 = dot(ortho, ortho) / (radius * radius);
      c += beamTint[i].rgb * (.29 * exp(-3.8 * r2) + .065 * exp(-1.24 * r2));
    }
    return c;
  }
`;

export function createSpotlights(scene) {
  const heads = [];
  const uniforms = {
    beamBase: { value: [] },
    beamUp: { value: [] },
    beamTint: { value: [] },
    rigPower: { value: 0 },
  };
  for (const z of [-1, 1]) {
    for (const x of [-1, 1]) {
      const light = new T.SpotLight(0xffffff, 0, 26, 0.16, 0.9, 2);
      light.position.set(x * 5.85, 12, z * 6.15);
      scene.add(light, light.target);
      const base = new T.Vector4(),
        up = new T.Vector3(),
        tint = new T.Vector4();
      uniforms.beamBase.value.push(base);
      uniforms.beamUp.value.push(up);
      uniforms.beamTint.value.push(tint);
      heads.push({
        index: heads.length,
        x,
        z,
        light,
        base,
        up,
        tint,
        cold: new T.Color(x * z > 0 ? 0x70dcff : 0x9b9aff),
        warm: new T.Color(x * z > 0 ? 0xff9959 : 0xffe4ac),
      });
    }
  }

  const white = new T.Color(1, 1, 1);
  const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
  // Six light styles across the tower. Heads are ordered back-left,
  // back-right, front-left, front-right; each entry is [x, y, cone radius].
  const formations = [
    // 交叉 X
    [[-1.75, 2.95, 1.15], [1.7, 1.25, 1.25], [-1.7, 1.15, 1.25], [1.75, 2.95, 1.15]],
    // 双高双低
    [[-0.95, 3.15, 1.05], [0.95, 3.15, 1.05], [-1.8, 1.05, 1.45], [1.8, 1.05, 1.45]],
    // 反向交叉
    [[-1.75, 1.25, 1.25], [1.75, 2.95, 1.15], [-1.75, 2.95, 1.15], [1.75, 1.25, 1.25]],
    // 中央光柱
    [[-0.55, 3.15, 1.05], [0.55, 3.15, 1.05], [-0.55, 1.35, 1.32], [0.55, 1.35, 1.32]],
    // 四角拱门
    [[-1.8, 2.85, 1.22], [1.8, 2.85, 1.22], [-1.8, 1.2, 1.32], [1.8, 1.2, 1.32]],
    // 阶梯斜排
    [[-1.65, 3.0, 1.15], [-0.85, 1.45, 1.26], [0.85, 1.65, 1.2], [1.65, 3.0, 1.15]],
  ];
  const styleCount = formations.length;
  const allStyles = (1 << styleCount) - 1;
  function allowedStyles(mask) {
    const allowed = [];
    for (let k = 0; k < styleCount; k++) if (mask & (1 << k)) allowed.push(k);
    return allowed.length ? allowed : Array.from({ length: styleCount }, (_, k) => k);
  }
  // Deterministic random walk through the enabled styles: every visit picks a
  // style other than the current one, so seeks reproduce the same look.
  function pickStyle(previousStyle, step, mask) {
    const pool = allowedStyles(mask);
    if (pool.length === 1) return pool[0];
    const choices = pool.filter((k) => k !== previousStyle);
    let h = (step + 0x9e3779b9) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
    h = (h ^ (h >>> 16)) >>> 0;
    return choices[h % choices.length];
  }
  function styleFor(step, mask, random) {
    const pool = allowedStyles(mask);
    if (!random) return pool[step % pool.length];
    let style = pool[0];
    for (let k = 1; k <= step; k++) style = pickStyle(style, k, mask);
    return style;
  }
  function nextStyle(current, step, mask, random) {
    const pool = allowedStyles(mask);
    if (pool.length === 1) return pool[0];
    if (random) return pickStyle(current, step, mask);
    return pool[(pool.indexOf(current) + 1) % pool.length];
  }
  let previous = -1,
    beatLength = 0.52,
    beatNo = 0,
    style = 0,
    previousStyle = 0,
    sinceBeat = 0,
    sinceStyle = 0,
    flash = 0,
    rawAverage = 0.2,
    lastOnset = -10,
    rawPrevious = 0,
    styleMask = allStyles,
    styleEvery = 8,
    styleRandom = true,
    styleSoundMode = false,
    soundBeats = 0,
    soundGroup = 0;

  function restart(time, level, mask, every, random, styleSound) {
    styleMask = mask;
    styleEvery = every;
    styleRandom = random;
    styleSoundMode = styleSound;
    previous = time;
    beatLength = 0.52;
    beatNo = Math.max(0, Math.floor(time / beatLength));
    sinceBeat = time - beatNo * beatLength;
    const group = Math.floor(beatNo / styleEvery);
    soundBeats = 0;
    soundGroup = 0;
    style = styleFor(styleSoundMode ? 0 : group, styleMask, styleRandom);
    previousStyle = !styleSoundMode && group > 0 ? styleFor(group - 1, styleMask, styleRandom) : style;
    sinceStyle = styleSoundMode ? 0 : sinceBeat + (beatNo - group * styleEvery) * beatLength;
    rawAverage = rawPrevious = level;
    lastOnset = -10;
    flash = Math.exp(-sinceBeat * 5.2) * (0.62 + 0.38 * Math.min(1, level));
  }

  function advance(level) {
    beatNo += 1;
    sinceBeat = 0;
    flash = Math.max(flash, 0.62 + 0.38 * Math.min(1, level));
    if (!styleSoundMode && beatNo % styleEvery === 0) {
      previousStyle = style;
      style = nextStyle(previousStyle, beatNo / styleEvery, styleMask, styleRandom);
      sinceStyle = 0;
    }
  }

  function aim(time, angle, pan, heat, bass, strength, palette, beat = 0, config = {}) {
    uniforms.rigPower.value = strength;
    const b = clamp(bass || 0, 0, 1.6);
    const input = clamp(beat || 0, 0, 1.5);
    const mask = clamp(Math.round(config.styles ?? allStyles), 1, allStyles) || allStyles;
    const every = clamp(Math.round(config.every ?? 8), 1, 16);
    const random = config.random !== false;
    const audio = clamp(config.audio ?? 1, 0, 1.5);
    const audioOff = config.audioOff === true;
    const styleSound = config.styleSource === 'sound';
    const beamSound = config.beamSource === 'sound';
    const wantBeats = 0.5 + clamp(config.glide ?? 0.8, 0, 1) * 3.5;
    if (previous < 0 || time < previous - 0.05 || time - previous > 0.35) {
      restart(time, input, mask, every, random, styleSound);
    } else if (
      mask !== styleMask ||
      every !== styleEvery ||
      random !== styleRandom ||
      styleSound !== styleSoundMode
    ) {
      const sourceChanged = styleSound !== styleSoundMode;
      const everyChanged = every !== styleEvery;
      const choicesChanged = mask !== styleMask || random !== styleRandom;
      styleMask = mask;
      styleEvery = every;
      styleRandom = random;
      const allowed = allowedStyles(mask);
      if (sourceChanged) {
        styleSoundMode = styleSound;
        previousStyle = style;
        soundBeats = 0;
        if (styleSoundMode) {
          soundGroup = 0;
          style = styleFor(0, styleMask, styleRandom);
          sinceStyle = 0;
        } else {
          const group = Math.floor(beatNo / styleEvery);
          style = styleFor(group, styleMask, styleRandom);
          sinceStyle = sinceBeat + (beatNo - group * styleEvery) * beatLength;
        }
      } else if (everyChanged && !styleSoundMode) {
        const group = Math.floor(beatNo / styleEvery);
        previousStyle = style;
        style = styleFor(group, styleMask, styleRandom);
        sinceStyle = sinceBeat + (beatNo - group * styleEvery) * beatLength;
      } else if (choicesChanged && !allowed.includes(style)) {
        const pool = allowed;
        previousStyle = style;
        style = pool[0] === style ? pool[Math.min(1, pool.length - 1)] : pool[0];
        sinceStyle = 0;
      } else if (choicesChanged && !allowed.includes(previousStyle)) {
        previousStyle = style;
      }
    }
    const dt = clamp(time - previous, 0, 0.08);
    previous = time;
    if (dt > 0) {
      sinceBeat += dt;
      sinceStyle += dt;
      rawAverage += (input - rawAverage) * clamp(dt * 1.1, 0, 1);
      const rising =
        input > rawAverage * 1.26 + 0.04 && input > 0.14 && input > rawPrevious + 0.015;
      if (
        rising &&
        sinceBeat > Math.max(0.3, beatLength * 0.55) &&
        time - lastOnset > 0.3
      ) {
        // Lock the step to the kick and learn its period (clamped to 0.36–0.8s).
        if (sinceBeat > 0.3 && sinceBeat < 0.8) beatLength += (sinceBeat - beatLength) * 0.28;
        lastOnset = time;
        advance(input);
      } else if (sinceBeat >= beatLength) {
        advance(input);
      }
      flash *= Math.exp(-dt * 5.2);
      if (styleSound) {
        // Sound-driven style cadence: loudness feeds the clock, so busier or
        // louder passages turn the look over sooner and silence slows it down.
        soundBeats += (dt * (0.45 + 1.55 * clamp(input, 0, 1.25))) / 0.52;
        while (soundBeats >= styleEvery) {
          soundBeats -= styleEvery;
          soundGroup += 1;
          previousStyle = style;
          style = nextStyle(previousStyle, soundGroup, styleMask, styleRandom);
          sinceStyle = 0;
        }
      }
    }
    rawPrevious = input;
    // 关闭音频律动时保持满律动峰值亮度（不随低频/鼓点起伏），避免关闭后整体变暗。
    const loud = audioOff ? 1.6 : clamp(b * audio, 0, 1.6);
    // 放大律动幅度：去掉底噪后把响度超出部分拉大，并叠加鼓点包络，
    // 让灯具亮度在安静段与鼓点之间形成明显的明暗落差。
    const loudBoost = clamp(Math.max(0, loud - 0.06) * 1.8, 0, 2.2);
    const soundFlash = audioOff ? 1 : flash * clamp(audio, 0, 1.5);
    const beatHit = audioOff ? 1 : flash * (0.35 + 0.65 * clamp(b, 0, 1.2)) * audio;
    const hit = beamSound ? 0 : beatHit;
    const drive = audioOff
      ? 3.0
      : beamSound
        ? clamp(0.32 + 1.15 * loudBoost + 0.95 * soundFlash, 0, 3.0)
        : clamp(0.36 + 1.3 * loudBoost + 1.5 * beatHit, 0, 3.0);
    // Glide between styles with a long smootherstep and rest in between. The
    // beat only breathes brightness into the beams, never position.
    const transition = Math.max(0.3, Math.min(wantBeats, every * 0.95) * beatLength);
    const rawTravel = clamp(sinceStyle / transition, 0, 1);
    const travel = rawTravel * rawTravel * rawTravel * (rawTravel * (rawTravel * 6 - 15) + 10);
    const now = formations[style];
    const before = formations[previousStyle];
    const sin = Math.sin(angle),
      cos = Math.cos(angle);
    for (const { index: i, x, z, light, base, up, tint, cold, warm } of heads) {
      if (!strength) {
        light.intensity = 0;
        tint.set(0, 0, 0, 0);
        continue;
      }
      const t = time;
      const from = before[i],
        to = now[i];
      let tx = from[0] + (to[0] - from[0]) * travel;
      let ty = from[1] + (to[1] - from[1]) * travel;
      let radius = from[2] + (to[2] - from[2]) * travel;
      // A slow, wide drift keeps each style alive without any snap or jitter.
      tx += 0.13 * Math.sin(t * 0.42 + i * 1.7 + style * 0.7);
      ty += 0.09 * Math.sin(t * 0.36 + i * 2.1 + style * 0.9);
      radius *= 1 + 0.05 * Math.sin(t * 0.5 + i * 1.3 + style);
      // Orbiting the camera gently drags the whole rig along.
      tx += pan * (0.4 * z * sin + 0.16 * cos);
      let tz = -0.66 - 0.07 * (0.5 + 0.5 * Math.sin(t * 0.44 + i * 1.4));
      tz -= pan * (0.26 * x * cos - 0.1 * sin);
      tx = clamp(tx, -2.3, 2.3);
      ty = clamp(ty, 0.72, 3.42);
      tz = clamp(tz, -0.84, -0.58);
      const target = light.target.position;
      target.set(tx, ty, tz);
      const distance = up.subVectors(light.position, target).length();
      up.divideScalar(distance);
      radius *= 0.85 + 0.22 * clamp(loud, 0, 1.2) + 0.1 * flash;
      base.set(target.x, target.y, target.z, radius);
      light.angle = Math.atan((radius * 1.08) / distance);
      const power = strength * drive * (0.95 + 0.05 * Math.sin(t * 0.6 + i));
      const foreground = T.MathUtils.smoothstep((x * sin + z * cos) * Math.SQRT1_2, -0.25, 0.86);
      if (palette) {
        const { primary, accent } = palette;
        light.color.lerpColors(primary, accent, x * z > 0 ? .3 * heat : 1 - .3 * heat);
        light.color.lerp(white, 0.22 * hit);
      } else light.color.lerpColors(cold, warm, heat);
      light.intensity = distance * distance * 9.2 * power;
      const { r, g, b: blue } = light.color;
      tint.set(r * power, g * power, blue * power, 1 - 0.2 * foreground);
    }
    return { flash, loud };
  }
  return { uniforms, aim };
}
