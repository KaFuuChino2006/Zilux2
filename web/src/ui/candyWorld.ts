import { guides, wordGuide, type GuideAnchor } from './candyGuide';
import { firstFloat, buoyancy } from './candyFloat';
import { theatre } from './candyTheatre';
import { firstEdition } from './candyEdition';
import { jellySurface, solos } from './candySolo';
import { BACK, FALL, HELIX, PRISM, flightProgress } from './candyDepth';
import { candyTunnel } from './candyTunnel';
import * as T from 'three';
import type { LumiereSongInput } from './lyricStage';
import { holds, type CandyOptions } from './candySettings';

import { glide, reel, clamp, ease, choreography, vocalFocus, wordCues } from './candyScore';
import { phrase } from './candyPhrasing';
import { balloonVariant, letterVariant, wordPose } from './candyMotion';
import { BALLOON, isVoyage, voyageRoute } from './candyVoyage';
import { scenery } from './candyScenery';
import { backdropFrame, backdropOpacity } from './candyBackdrop';
import { layer, cream } from './candyArt';
import { layout } from './candyLayout';
import { paletteFor } from './candyPalette';
import { confectionery, sculpt, guidingStar } from './candyJewels';
import { candySky } from './candySky';
import { isLyricEffectTransparent, onLyricEffectTransparency } from './lyricTransparency';
import {
  itinerary,
  rotationPool,
  followThrough,
  lens,
  stop,
  trackSeed,
  DIVE,
  GATE,
  REVEAL,
  MATCH,
  CRANE,
  axial,
  boardPose,
  type Path,
} from './candyRoute';
import { designs } from './candyDesign';
import type { CoverColors } from './coverColors';
import { outline, subtitle, typeset } from './candyPrint';
const { sin, cos } = Math;

export function candyWorld(canvas: HTMLCanvasElement) {
  const renderer = new T.WebGLRenderer({
    canvas,
    antialias: false,
    alpha: true,
    premultipliedAlpha: true,
    powerPreference: 'high-performance',
  });
  // 透明模式靠画布自带的 alpha 透出页面背景；非透明模式下天空画板会把整个画布写满，视觉与 alpha:false 一致。
  renderer.setClearColor(0x000000, 0);
  renderer.setClearAlpha(0);
  // Opening lyrics compiles the candy scene's shader programs synchronously on its first frames.
  // Three's optional diagnostic log fetch blocks that frame even when every shader is healthy.
  renderer.debug.checkShaderErrors = false;
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(46, 1, 10, 34000);
  scene.add(camera);
  const plane = new T.PlaneGeometry();

  let tunnel: ReturnType<typeof candyTunnel> | undefined;
  const kit = confectionery(),
    sky = candySky(scene, plane);
  let path: Path = [],
    tones: string[][] = [],
    lastCover: CoverColors | null = null,
    lastKeywords = '',
    expressive = true,
    lastDepth = -1,
    lastRoute = -1,
    lastPool = '',
    motionStyles: number[] = [],
    heldStyles = new Map<number, number>(),
    guideStyles: number[] = [],
    lastLayout = -1,
    lastReveal = -1,
    modes: number[] = [];
  let lastPalette = -1,
    lastChance = -1,
    lastParts = 0;
  let width = 1600,
    lines: ReturnType<typeof reel> = [],
    currentSong: LumiereSongInput | null = null;
  const material = (image: HTMLCanvasElement) => {
    const map = new T.CanvasTexture(image);
    map.colorSpace = T.SRGBColorSpace;
    return new T.MeshBasicMaterial({ map, transparent: true, depthWrite: false, depthTest: false });
  };
  const release = (m: T.MeshBasicMaterial) => {
    m.map?.dispose();
    m.dispose();
  };

  function build(i: number) {
    const group = new T.Group(),
      line = lines[i];
    scene.add(group);
    const colors = tones[i];
    const voyage = isVoyage(modes[i]);
    const floating = modes[i] >= firstFloat && modes[i] < BALLOON;
    const fields = voyage ? [] : layout(modes[i], width, colors).map((f) => layer(group, plane, f));
    const owned: T.MeshBasicMaterial[] = [];
    const print = (img: HTMLCanvasElement, order: number) => {
      const mat = material(img);
      owned.push(mat);
      const mesh = new T.Mesh(plane, mat);
      mesh.renderOrder = order;
      group.add(mesh);
      return mesh;
    };
    const next = lines[i + 1]?.timeMs ?? Infinity;
    const { glyphs, bottom, em } = typeset(
      line,
      width,
      i,
      colors,
      modes[i],
      lastKeywords,
      currentSong?.title ?? '',
      next,
      expressive,
      lastReveal,
    );
    const letters = glyphs.map((g, k) => {
      const mesh = print(g.image, 200 + k * 0.001);
      const jelly = g.mark.held && expressive ? jellySurface() : undefined;
      if (jelly) mesh.geometry = jelly.geometry;
      // Reuse the mask for a second, physically offset edge under each letter.
      const shell = new T.Mesh(
        mesh.geometry,
        new T.MeshBasicMaterial({
          map: mesh.material.map,
          color: colors[5],
          transparent: true,
          depthTest: false,
          depthWrite: false,
        }),
      );
      group.add(shell);
      return { ...g, mesh, shell, jelly };
    });
    const landscape = voyage ? scenery(modes[i], width, colors, print, i) : null;
    const stage =
      !voyage && !floating && modes[i] >= firstEdition
        ? theatre(modes[i], letters, width, em, colors, print, group, kit)
        : null;
    const background = landscape?.background ?? stage?.background;
    if (background) {
      camera.add(background);
      background.position.z = -1349;
      const map = background.material.map!;
      map.wrapS = map.wrapT = T.MirroredRepeatWrapping;
    }
    const sub = line.translation?.trim() ? subtitle(line.translation.trim(), width, colors[8]) : null;
    const caption = sub ? print(sub.image, 280) : null;

    const anchors: GuideAnchor[] = [];
    for (let j = 0; j < letters.length; ) {
      const first = letters[j];
      let n = j,
        x = 0,
        y = 0,
        depth = 0,
        angle = 0,
        end = first.end;
      while (n < letters.length && letters[n].onset === first.onset && letters[n].row === first.row) {
        x += letters[n].x;
        y += letters[n].y;
        depth += letters[n].depth;
        angle += letters[n].rot;
        end = Math.max(end, letters[n].end);
        n++;
      }
      anchors.push({
        row: first.row,
        depth: depth / (n - j),
        angle: angle / (n - j),
        held: first.mark.held,
        featured: first.mark.key || first.mark.held || !!first.mark.repeat,
        span: Math.abs(letters[n - 1].x - first.x) + (letters[n - 1].advance + first.advance) * 0.5,
        x: x / (n - j),
        y: y / (n - j),
        onset: first.onset,
        end,
      });
      j = n;
    }
    const guide = wordGuide(anchors, width, em, guideStyles[i], path[i].dir);
    const star = guidingStar(kit, group, guide, colors, em);
    const lastInk = letters.reduce((latest, g) => Math.max(latest, g.time), line.timeMs);
    const solo = solos(letters, em, group, kit, colors, i, plane, heldStyles);
    const contour = !voyage && !floating && !stage && i % 3 !== 2 && width > 820 ? outline(line.text) : null;
    const echo = contour ? print(contour.image, -144) : null;
    // Fine lines are drawn behind the glazed lettering.
    const accentMode = modes[i] % 6;
    const accents = Array.from({ length: 4 }, () =>
      Array.from({ length: 3 }, (_, k) => {
        const color = [cream, colors[2], cream][k];
        const shape = (['arc', 'bar', 'diamond', 'wave', 'circle', 'tick'] as const)[accentMode];
        const d = em * (1.58 + 0.24 * k);
        return layer(group, plane, {
          shape,
          color,
          x: 0,
          y: 0,
          w: d,
          h: shape === 'wave' ? em * 0.23 : shape === 'bar' ? 12 : d,
          z: 90 + k,
          delay: -0.01,
          angle: k * 2.1,
          radius: shape === 'arc' ? 16 : shape === 'wave' ? 7 : 5,
          pitch: em * 0.38,
          sweep: 0.21,
        });
      }),
    );
    // Stagger strokes at different depths in the space between compositions.
    const lane = new T.Group();
    scene.add(lane);
    const jewels = sculpt(kit, group, lane, i, width, colors, modes[i]);
    const streaks = Array.from({ length: 9 }, (_, k) =>
      layer(lane, plane, {
        shape: 'bar',
        color: k % 3 === 0 ? cream : colors[1 + (k % 4)],
        x: 0,
        y: (k - 4) * 121 + 29 * sin(k * 7 + i),
        z: -230 + k * 23,
        w: width * (0.25 + 0.11 * (k % 5)),
        h: [7, 14, 31, 10, 42][k % 5],
        angle: 0,
        delay: -0.01,
        radius: 32,
        print: k % 5 === 1 ? 'stripes' : 'solid',
        pitch: 20,
      }),
    );
    return {
      solo,
      guide,
      background,
      setSceneryVisible(visible: boolean) {
        landscape?.setBackgroundVisible(visible);
      },
      paintBackground(
        phase: number,
        opacity: number,
        frame: ReturnType<typeof backdropFrame>,
        breathing: number,
        hide = false,
      ) {
        if (!background) return;
        background.visible = !hide && opacity > 0.001;
        if (!background.visible) return;
        const height = -2 * background.position.z * Math.tan((camera.fov * Math.PI) / 360);
        background.scale.set(height * frame.width, height * frame.height, 1);
        background.rotation.set(frame.pitch, frame.yaw, frame.angle, 'ZXY');
        background.renderOrder = phase >= 0 ? -1600 : -1500;
        background.material.opacity = opacity;
        const map = background.material.map!;
        // Adjust UV coverage rather than stretching the painting on a wide
        // screen. Only the extra margin beyond the artwork is mirrored.
        const ratio = voyage ? 1.5 : Math.max(1, width / 1000);
        // Bound mirrored bleed on ultrawide displays so it cannot duplicate
        // a focal object such as the crescent moon.
        const artHeight = Math.max(
          (voyage ? 1.76 : 1.22) * breathing * frame.zoom,
          frame.width / (ratio * (1.23 - 2 * Math.abs(frame.driftX))),
          frame.height / (1.24 - 2 * Math.abs(frame.driftY)),
        );
        const artWidth = artHeight * ratio;
        map.repeat.set(frame.width / artWidth, frame.height / artHeight);
        map.offset.set((1 - map.repeat.x) / 2 - frame.driftX, (1 - map.repeat.y) / 2 - frame.driftY);
      },
      first: anchors[0],
      last: anchors.at(-1),
      focus(ms: number, returnTime: number) {
        return vocalFocus(anchors, ms, returnTime);
      },
      update(ms: number, opts: CandyOptions, pulse: number, motion: number, position: number) {
        const spacing = motion ? opts.spacing : 1;
        const pos = stop(path, i, width, spacing, opts.bank * motion);

        const outgoing = pos.route;
        const phase = position - i;
        lane.visible = !!motion && !pos.quick && !pos.deep && !pos.drop && phase > 0.04 && phase < 0.96;
        if (lane.visible) {
          const to = stop(path, i + 1, width, spacing, 0);
          lane.position.set((pos.x + to.x) * 0.5, (pos.y + to.y) * 0.5, (pos.z + to.z) * 0.5);
          lane.rotation.z = Math.atan2(to.y - pos.y, to.x - pos.x);
          jewels.passage(
            outgoing,
            phase,
            Math.hypot(to.x - pos.x, to.y - pos.y),
            to.z - pos.z,
            pos.dir,
            lane.rotation.z,
          );
          streaks.forEach((f, k) => {
            if (pos.float || axial(outgoing) || outgoing === CRANE) {
              f.mesh.visible = false;
              return;
            }
            const t = clamp((phase - 0.05 - (k % 4) * 0.048) / 0.76);
            f.animate(t * 1.22, 0, (t - 0.49) * 1.13 + 0.25, ms * 0.001, 0);
            f.mesh.position.x = width * (((k % 4) - 1.5) * 0.076 + (0.5 - t) * (0.31 + 0.11 * (k % 3)));
            f.mesh.material.uniforms.alpha.value = 0.73 * sin(t * Math.PI) ** 2;
          });
        }
        const away = clamp(phase);
        const dive = outgoing === DIVE ? ease((away - 0.18) / 0.48) : 0;
        const pose = boardPose(path, i, phase, opts.bank);
        const entry = phase < 0 ? path[i - 1] : undefined;
        if (entry?.route === BACK && phase > -1) {
          const remaining = 1 - flightProgress(1 + phase);
          pose.z -= remaining * (path[i].z - entry.z) * spacing * 1.12;
        }
        const launch = motion && pos.deep && outgoing !== BACK ? ease((away - 0.1) / 0.254) : 0;
        const opacity = motion ? pose.opacity : 1;
        group.position.set(pos.x + motion * pose.x, pos.y + motion * pose.y, pos.z + motion * pose.z);
        group.rotation.set(motion * pose.rx, motion * pose.ry, pos.roll + motion * pose.rz, 'ZXY');
        group.scale.setScalar(motion ? pose.scale : 1);
        const timing = choreography(lines, i, ms, opts.travel);
        const { detail, exit } = timing;
        const enter = entry?.deep ? Math.max(timing.enter, ease((1 + phase - 0.115) / 0.53)) : timing.enter;
        const seconds = ms * 0.001 * motion;
        const levity = motion * (opts.levity ?? 1) * (floating ? 1 : 0.53 * buoyancy(path, position));
        if (levity) {
          const angle = seconds * 0.84 + i * 1.82;
          group.position.y += levity * 21 * sin(angle);
          group.rotation.x += levity * 0.047 * cos(angle * 0.73);
          group.rotation.y += levity * 0.062 * sin(angle * 0.89);
        }
        const dir = i % 2 ? 1 : -1;
        group.visible = (!!motion || phase === 0) && enter > 0 && exit < 1 && opacity > 0.001;
        group.renderOrder = phase >= 0 ? 2 : 0;
        if (phase < 0 && [REVEAL, MATCH, BACK].includes(path[i - 1]?.route)) group.renderOrder = 3;
        lane.renderOrder = 1;
        const performance = (opts.expression ?? 1) * motion * ease(1 - Math.abs(phase) * 1.98);
        solo.animate(ms, group.visible ? performance : 0, opacity * (1 - launch));
        if (!group.visible) return;
        const starAmount = motion * clamp(opts.follow) * clamp(opts.guidance ?? 1) * (opts.guideStar ?? 0.8);
        star.update(ms, starAmount * ease(1 - Math.abs(phase) * 1.86) * opacity * (1 - launch));
        const response = (opts.response ?? 1) * motion;
        let fx = 0,
          fy = 0,
          weight = 0,
          slot = 0;
        const bursts: { slot: number; anchor: (typeof anchors)[number]; p: number; alpha: number; index: number }[] =
          [];
        for (let index = anchors.length - 1; index >= 0; index--) {
          const anchor = anchors[index];
          const age = ms - anchor.onset;
          const life = Math.min(1090, 478 + 0.56 * (anchor.end - anchor.onset));
          if (age < 0 || age >= life || !response) continue;
          const p = age / life;
          const amplitude = Math.sin(Math.PI * p) * (1 - p) ** 2;
          fx += anchor.x * amplitude;
          fy += anchor.y * amplitude;
          weight += amplitude;
          if (slot >= accents.length || (anchor.featured && performance > 0.15)) continue;
          bursts.push({ slot, anchor, p, alpha: opacity * clamp(p * 14) * clamp(response) * (1 - exit), index });
          const wave = accents[slot++];
          for (let k = 0; k < wave.length; k++) {
            const mark = wave[k],
              m = mark.mesh;
            mark.animate(1, 1, 0, 0, 0);
            const phase = 1 - (1 - p) ** 3;
            const alpha = Math.min(1, 1.24 * response * (1 - exit) * Math.min(1, p * 14) * (1 - p) ** 1.4);
            const angle = k * 2.094 + i * 0.7 + phase * 0.81;
            m.material.uniforms.alpha.value = alpha * opacity;
            const span = em * (0.47 + 0.69 * phase);
            if (accentMode === 0) {
              m.position.set(anchor.x, anchor.y, 50);
              m.rotation.z = angle;
              m.scale.set(span * (1.52 + 0.28 * k) + (anchor.span - em) * 0.75, span * (1.52 + 0.28 * k), 1);
            } else if (accentMode === 1) {
              m.position.set(anchor.x + dir * (phase - 0.44) * em * 0.76, anchor.y - em * (0.47 + 0.1 * k), 50);
              m.rotation.z = 0.11 * dir;
              m.scale.set(anchor.span * (1.18 - 0.24 * k) * Math.sin(p * Math.PI), 9, 1);
            } else if (accentMode === 3) {
              m.position.set(anchor.x, anchor.y - em * (0.58 + k * 0.094), 36);
              m.scale.set(anchor.span * 1.15, em * 0.21, 1);
              m.rotation.z = 0.055 * dir;
              m.material.uniforms.ends.value.set(ease((p - 0.4) / 0.6), ease((p - k * 0.05) / 0.43));
              m.material.uniforms.shift.value = p * em;
            } else if (accentMode === 4) {
              m.position.set(anchor.x + (k - 1) * anchor.span * 0.45, anchor.y + em * (phase * 0.9 - 0.32), -14);
              m.scale.setScalar(em * (0.34 + 0.27 * sin(p * Math.PI)) * (1 + k * 0.18));
            } else if (accentMode === 5) {
              m.position.set(
                anchor.x + anchor.span * (phase - 0.5) + (k - 1) * em * 0.35,
                anchor.y + em * (0.52 + 0.28 * sin(p * Math.PI)),
                84,
              );
              m.rotation.z = phase * 2.9 + k * 0.66;
              m.scale.setScalar(em * (0.17 + 0.16 * sin(p * Math.PI)));
            } else {
              m.position.set(anchor.x + span * cos(angle), anchor.y + span * sin(angle), 54);
              m.rotation.z = angle;
              m.scale.setScalar((0.12 + 0.25 * Math.sin(p * Math.PI)) * em);
            }
          }
        }
        for (; slot < accents.length; slot++) for (const mark of accents[slot]) mark.mesh.visible = false;
        if (weight) {
          fx /= weight;
          fy /= weight;
        }
        const hit = Math.min(1, weight * 2 + solo.light * 0.38) * response;
        jewels.decorate(
          motion ? enter : 1,
          motion ? detail : 1,
          motion ? Math.max(exit, away * 0.93) : 0,
          seconds,
          pulse,
          fx,
          fy,
          hit,
          opacity,
          levity,
        );
        for (const b of bursts) jewels.accent(b.slot, b.anchor.x, b.anchor.y, b.anchor.span, em, b.p, b.alpha, b.index);
        for (const field of fields) {
          field.animate(motion ? enter : 1, motion ? detail : 1, exit, seconds, pulse, fx, fy, hit);
          if (levity && field.mesh.visible) {
            const m = field.mesh;
            const a = seconds * 0.53 + 0.007 * m.renderOrder + i;
            m.position.y += levity * (m.renderOrder > 0 ? 48 : 24) * sin(a);
            m.position.z += levity * 47 * cos(a);
            m.rotation.z += levity * 0.044 * sin(a);
          }
          field.mesh.material.uniforms.alpha.value *= opacity * (1 - launch);
        }
        landscape?.animate(seconds, motion ? enter : 1, opacity * (1 - launch), hit, pulse, phase);
        const selectedStyle = motionStyles[i] || opts.style || (voyage ? balloonVariant + modes[i] - BALLOON + 1 : 0);
        const style = selectedStyle ? selectedStyle - 1 : [0, 3, 2, 6, 7, 1, 5, 4, 10, 9, 11, 8][i % 12];
        letters.forEach((g, k) => {
          const u = k / Math.max(1, letters.length - 1);
          const variant =
            g.letter && !selectedStyle
              ? letterVariant
              : selectedStyle || !expressive
                ? style
                : g.mark.repeat
                  ? 9
                  : g.mark.held
                    ? 11
                    : g.mark.key
                      ? 8
                      : style;
          const pose = wordPose(
            g,
            ms,
            em,
            variant,
            (style * 3 + 5 + Math.floor(i / 8)) % 8,
            next + 42 + u * Math.min(315, opts.travel * 0.24),
            !motion,
            opts.spring,
          );
          const m = g.mesh;
          m.visible = g.shell.visible = !!pose;
          if (!pose) {
            solo.echo(k, g, 0);
            return;
          }
          solo.pose(k, g, pose, ms, opts.jelly ?? 1);
          const air = levity * (floating ? 1 : 0.43);
          const angle = seconds * 1.36 + i * 0.886 + g.word * 1.44 + g.row;
          const depth = g.depth * motion + air * 57 * cos(angle * 0.72);
          if (air) {
            const age = ms - g.onset;
            const rise = sin(Math.PI * clamp(age / Math.min(1220, 580 + (g.end - g.onset) * 0.51))) ** 2;
            pose.x += em * 0.032 * air * cos(angle);
            pose.y += em * air * (0.096 * sin(angle) + 0.092 * rise * response);
            pose.ry += 0.083 * air * cos(angle);
            pose.rz += 0.039 * air * sin(angle * 0.88);
          }
          const rate = 1 - depth / 1292;
          const gate = outgoing === GATE ? ease((away - 0.07 - 0.16 * Math.abs(u - 0.5)) / 0.61) * motion : 0;
          const spread = dive * motion + launch * 0.7;
          const outward = g.x < 0 ? -1 : 1;
          const rock = motion * (0.08 * sin(seconds * 1.3 + g.word) + 0.05 * cos(g.row + i));
          m.position.set(
            pose.x * rate + outward * (spread * 0.44 + gate * 0.61) * width,
            pose.y * rate + spread * (pose.y + em * 0.62 * sin(i + k)),
            pose.z + depth + spread * 225 + sin(gate * Math.PI) * 182,
          );
          m.scale.set(pose.w * rate, pose.h * rate, 1);
          m.rotation.set(
            pose.rx + rock * 0.6,
            pose.ry + rock + (spread * 1.1 - gate * 1.36) * outward,
            pose.rz + spread * 0.26 * outward,
          );
          if (launch) {
            const spin = outgoing === HELIX ? 1.15 : outgoing === PRISM ? -0.69 : 0.13;
            m.rotation.z += pos.dir * spin * launch;
            m.position.y += launch * (outgoing === FALL ? 302 : em * 0.33 * sin(g.word * 1.71));
          }
          m.material.opacity = pose.opacity * opacity;
          m.material.map!.repeat.x = pose.crop;
          m.renderOrder = 200 + depth * 0.006 + k * 0.0001;
          solo.echo(k, g, ms - g.time);
          const shell = g.shell;
          shell.position.copy(m.position);
          shell.rotation.copy(m.rotation);
          shell.scale.copy(m.scale);
          shell.translateZ(-Math.min(29, em * 0.099));
          shell.renderOrder = m.renderOrder - 0.00004;
          shell.material.opacity = m.material.opacity * 0.85;
        });
        stage?.animate(ms, seconds, motion, enter, exit, opacity * (1 - launch), hit);
        if (echo && contour) {
          // Outlined repeats must not reveal the line before the singer does.
          const p = ease((ms - lastInk - 135) / 260);
          const height = Math.min(365, (width * 1.54) / contour.ratio);
          echo.scale.set(height * contour.ratio, height, 1);
          echo.position.set(width * dir * (0.09 * sin(seconds * 0.67) - exit * 0.2), dir * 424, -144);
          echo.rotation.z = [0.098, 0.14, 0, 0.26, -0.13, 0][i % 6];
          echo.material.opacity = opacity * 0.27 * p * (1 - ease(exit * 1.6));
        }
        if (caption && sub) {
          const a = ease((ms - (anchors[0]?.onset ?? line.timeMs) + 15) / 205);
          const end = ease((ms - next + 70) / 310);
          caption.position.set(width * 0.075 * (a - 1 + end) * dir, Math.max(-353, bottom - 64), 14);
          caption.scale.set(sub.w, sub.h * a * (1 - end), 1);
          caption.rotation.z = dir * 0.028;
          caption.material.opacity = opacity * (1 - launch) * a * (1 - end);
        }
      },
      dispose() {
        fields.forEach((f) => f.dispose());
        for (const wave of accents) for (const mark of wave) mark.dispose();
        stage?.dispose();
        background?.removeFromParent();
        solo.dispose();
        star.dispose();
        jewels.dispose();
        letters.forEach((g) => {
          g.jelly?.geometry.dispose();
          g.shell.material.dispose();
        });
        owned.forEach(release);
        streaks.forEach((f) => f.dispose());
        scene.remove(group, lane);
      },
    };
  }
  const boards = new Map<number, ReturnType<typeof build>>();
  function clear() {
    boards.forEach((b) => b.dispose());
    boards.clear();
  }
  function resize(w: number, h: number) {
    if (!w || !h) return;
    const ratio = Math.min(devicePixelRatio, 2, Math.sqrt(3300000 / (w * h)));
    renderer.setSize(Math.round(w * ratio), Math.round(h * ratio), false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const newWidth = Math.min(1850, Math.round(1000 * camera.aspect));
    if (Math.abs(newWidth - width) > 24) {
      clear();
      width = newWidth;
    }
  }
  const target = new T.Vector3(),
    forward = new T.Vector3();
  let lastDraw: [LumiereSongInput, number, CandyOptions, number, boolean, CoverColors | null] | null = null;
  // 画布 / 预览容器上的透明状态类：CSS 据此撤掉舞台与预览外框的底色。
  function syncTransparency(on: boolean) {
    if (canvas.classList.contains('is-lyric-transparent') !== on) canvas.classList.toggle('is-lyric-transparent', on);
    const host = canvas.closest<HTMLElement>('.ts-preview-stage');
    if (host && host.classList.contains('is-lyric-transparent') !== on) host.classList.toggle('is-lyric-transparent', on);
  }
  function draw(
    song: LumiereSongInput,
    ms: number,
    opts: CandyOptions,
    energy = 0,
    reduced = false,
    cover: CoverColors | null = null,
  ) {
    const transparent = isLyricEffectTransparent('candy');
    syncTransparency(transparent);
    const pool = [
      opts.guideIds,
      opts.dropEnabled,
      opts.dropHeight,
      opts.quickCut,
      opts.deepEnabled,
      opts.routeIds,
      opts.layoutIds,
      opts.styleIds,
      opts.holdIds,
      opts.paletteIds,
    ].join('|');
    if (
      pool !== lastPool ||
      song !== currentSong ||
      lastCover !== cover ||
      lastKeywords !== (opts.keywords ?? '') ||
      expressive !== (opts.expression ?? 1) > 0 ||
      lastDepth !== opts.depth ||
      lastRoute !== opts.route ||
      lastLayout !== opts.layout ||
      lastReveal !== (reduced ? 1 : (opts.reveal ?? 0)) ||
      opts.palette !== lastPalette ||
      opts.splitChance !== lastChance ||
      opts.maxParts !== lastParts
    ) {
      lastPool = pool;
      lastChance = opts.splitChance;
      lastParts = opts.maxParts;
      lastPalette = opts.palette;
      clear();
      lines = reel(song, lastChance, lastParts);
      currentSong = song;
      lastCover = cover;
      lastRoute = opts.route;
      const seed = trackSeed(song.trackKey);
      lastLayout = opts.layout;
      lastReveal = reduced ? 1 : (opts.reveal ?? 0);
      lastKeywords = opts.keywords ?? '';
      expressive = (opts.expression ?? 1) > 0;
      lastDepth = opts.depth;
      const selectedModes = lastLayout ? designs(lines, seed, lastLayout, [], opts.layoutIds) : null;
      path = itinerary(
        lines,
        seed,
        lastRoute,
        lastDepth,
        opts.deepEnabled,
        opts.routeIds,
        opts.dropEnabled,
        opts.dropHeight,
        selectedModes?.map(voyageRoute),
        opts.quickCut,
      );
      modes = selectedModes ?? designs(lines, seed, lastLayout, path, opts.layoutIds);
      const stylePick = rotationPool(opts.styleIds ?? [], seed ^ 0x42fe),
        palettePick = rotationPool(opts.paletteIds ?? [], seed ^ 0x7eba);
      motionStyles = lines.map(() => stylePick());
      const poolHolds = opts.holdIds?.length ? opts.holdIds : holds.slice(1).map((_, i) => i + 1);
      const pickHold = rotationPool(poolHolds, seed ^ 0xac31);
      // Assign by sung onset before any boards are built. Backward seeks and
      // changes in line wrapping must not change a sustained word's motion.
      heldStyles.clear();
      lines.forEach((line, i) => {
        if (!line.words.some((w) => w.endMs - w.startMs >= 840)) return;
        for (const mark of phrase(wordCues(line), '', '', lines[i + 1]?.timeMs ?? Infinity)) {
          if (mark.held && !heldStyles.has(mark.start)) heldStyles.set(mark.start, pickHold());
        }
      });
      const guidePick = rotationPool(
        opts.guideIds?.length ? opts.guideIds : guides.slice(1).map((_, i) => i + 1),
        seed ^ 0x758f,
      );
      guideStyles = lines.map(() => guidePick());
      tones = path.map((_, i) => paletteFor(i, opts.paletteIds?.length ? palettePick() : lastPalette, cover, seed));
    }

    const { position: progress, active, settling } = glide(lines, ms, opts.travel, path, opts.flightSpeed);
    const position = reduced ? active : progress;
    const motion = reduced ? 0 : 1;
    const pulse = clamp(energy) * motion * opts.beat;
    const bank = opts.bank * motion;
    const sec = ms * 0.001 * motion;
    const p = lens(path, position, width, motion ? opts.spacing : 1, bank);
    followThrough(p, path, active, width, opts.spacing, bank, settling * motion * (opts.cameraSpring ?? 1));
    const float = motion * buoyancy(path, position) * (opts.levity ?? 1);
    if (float) {
      p.x += float * width * 0.019 * sin(sec * 0.68);
      p.y += float * 40 * cos(sec * 0.88);
      p.roll += float * bank * 0.073 * sin(sec * 0.72 + 0.4);
      p.pull += float * (42 + 49 * sin(sec * 0.76));
      p.swivel += float * 0.094 * cos(sec * 0.62);
      p.tilt += float * 0.064 * sin(sec * 0.72);
    }
    const shot = { x: 0, y: 0, zoom: 0, yaw: 0, pitch: 0, roll: 0 };
    const guidance = motion * (opts.guidance ?? 1);
    let quietDrift = 0;
    let light = 0;
    let fx = 0,
      fy = 0,
      sustain = 0;
    // Prepare the following set during the hold, away from the centre of the pan.
    const advance = ms >= (lines[active].timeMs + (lines[active + 1]?.timeMs ?? Infinity)) * 0.5;
    const low = Math.max(0, active - 1),
      high = Math.min(lines.length - 1, active + (advance ? 2 : 1));
    for (const [j, board] of boards)
      if (j < low || j > high) {
        board.dispose();
        boards.delete(j);
      }
    for (let j = low; j <= high; j++) {
      if (!boards.has(j)) boards.set(j, build(j));
      const board = boards.get(j)!;
      board.update(ms, opts, pulse, motion, position);
      const f = board.focus(ms + 30, opts.returnTime);
      const w = ease(1 - Math.abs(j - position));
      light += w * board.solo.light;
      // Crossfade in the same space as the main camera, independent of
      // whether the board's lettering is already visible.
      const framing = path[j].quick ? 0.52 : 1;
      const amount = motion * (opts.expression ?? 1) * w * framing;
      let tracking = w * framing;
      // Fade out the ambient sway as the words take over. During a large
      // transition the route has priority over the outgoing lyric.
      const guideWeight = opts.follow && guidance ? w * w * guidance * p.free * framing : 0;
      const guide = guideWeight ? board.guide.frame(ms, opts.returnTime) : null;
      const blend = guide ? clamp(guideWeight * guide.strength) : 0;
      quietDrift += blend * clamp(opts.follow);
      let featured = 0;
      if (amount && opts.follow) {
        const focus = board.solo.focus(ms, opts.returnTime);
        featured = clamp(amount * focus.strength);
        for (const key of Object.keys(shot) as (keyof typeof shot)[])
          shot[key] += amount * focus[key] * (1 - 0.24 * blend);
        // The normal vocal follow already pulls towards this word.
        tracking *= 1 - 0.22 * amount * focus.strength;
      }
      if (guide) {
        const weight = guideWeight * (1 - 0.23 * featured);
        shot.x += weight * guide.x;
        shot.y += weight * guide.y;
        shot.zoom += weight * guide.zoom * (1 - 0.33 * featured);
        shot.roll += weight * guide.roll;
        shot.yaw += weight * guide.yaw;
        shot.pitch += weight * guide.pitch;
        tracking *= 1 - blend;
      }
      fx += tracking * f.x;
      fy += tracking * f.y;
      sustain += tracking * f.sustain;
    }
    const follow = motion * (opts.follow ?? 1) * (1 - 0.24 * float);
    // MATCH hands off between the two word positions in the transition.
    let wordX = 0,
      wordY = 0;
    if (p.focus) {
      const j = Math.floor(position),
        a = boards.get(j)?.last,
        b = boards.get(j + 1)?.first;
      const handoff = ease((p.u - 0.26) / 0.48);
      wordX = ((a?.x ?? 0) * (1 - handoff) + (b?.x ?? 0) * handoff) * p.focus * 0.85 * follow;
      wordY = ((a?.y ?? 0) * (1 - handoff) + (b?.y ?? 0) * handoff) * p.focus * 0.85 * follow;
    }
    const drift = 1 - 0.91 * clamp(quietDrift);
    const dx = shot.x * follow + wordX + p.free * (drift * width * 0.014 * sin(sec * 0.89) + follow * 0.237 * fx);
    const dy = shot.y * follow + wordY + p.free * (drift * 15 * sin(sec * 0.73) + follow * 0.32 * fy);
    const roll = p.roll + shot.roll * bank * follow;
    target.set(p.x + dx * cos(roll) - dy * sin(roll), p.y + dy * cos(roll) + dx * sin(roll), p.z);
    const layoutMargin = modes[Math.round(position)] >= firstEdition ? 1 : 0;
    const distance =
      1292 +
      layoutMargin * 57 * ease(1 - 2 * Math.abs(position - Math.round(position))) +
      opts.pull *
        (motion * (drift * (37 * cos(sec * 0.91) + 24 * sin(sec * 0.61)) + p.pull * (0.59 + 0.31 * opts.spacing)) -
          follow * (73 * sustain + shot.zoom));
    const swivel =
      shot.yaw * follow + p.swivel + p.free * (drift * 0.142 * sin(sec * 0.83) + ((follow * fx) / width) * 0.16);
    const tilt =
      shot.pitch * follow + p.tilt + p.free * (drift * motion * 0.105 * cos(sec * 0.84) + follow * fy * 0.00013);
    forward.set(swivel * cos(roll) - tilt * sin(roll), swivel * sin(roll) + tilt * cos(roll), 1).normalize();
    // Ease into the close-up limit instead of clipping the dolly velocity.
    const softDistance = distance >= 1068 ? distance : 988 + 80 * Math.exp((distance - 1068) / 80);
    const cameraDistance = opts.cameraSpring === 0 ? Math.max(988, distance) : softDistance;
    camera.position.copy(target).addScaledVector(forward, cameraDistance);
    camera.up.set(-sin(roll), cos(roll), 0);
    camera.lookAt(target);
    const fov = 46 + p.wide * motion * Math.min(1, 0.55 + 0.45 * opts.pull);
    if (camera.fov !== fov) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    const idx = Math.floor(position);
    // Subtract the path's long-range travel, keeping the actual camera bend,
    // word tracking and landing spring. Both layers share this basis on cuts.
    const a = path[idx],
      b = path[idx + 1];
    const spacing = motion ? opts.spacing : 1;
    const frame = backdropFrame({
      aspect: camera.aspect,
      fov,
      roll,
      swivel,
      tilt,
      distance: cameraDistance,
      panX: target.x / width - (a.x + (b.x - a.x) * (position - idx)) * spacing,
      panY: (target.y - (a.y + (b.y - a.y) * (position - idx)) * spacing) / 1000,
    });
    for (const [i, board] of boards) {
      board.setSceneryVisible(!transparent);
      if (!board.background) continue;
      const phase = position - i;
      const opacity = backdropOpacity(phase, path[idx].deep || path[idx].drop, !!boards.get(i + 1)?.background);
      board.paintBackground(phase, opacity, frame, 1 + 0.019 * light * motion + 0.016 * pulse, transparent);
    }
    if (motion && !transparent && (path[idx].deep || path[idx].drop))
      (tunnel ??= candyTunnel(scene)).frame(
        path[idx],
        path[idx + 1],
        position - idx,
        opts.spacing,
        tones[idx],
        tones[idx + 1],
        sec,
        pulse,
        width,
      );
    else if (tunnel && opts.deepEnabled === false && opts.dropEnabled === false) {
      tunnel.dispose();
      tunnel = undefined;
    } else tunnel?.hide();
    sky.setVisible(!transparent);
    if (!transparent)
      sky.update(
        tones[idx],
        tones[idx + 1],
        ease(position - idx),
        sec,
        camera.aspect,
        target.x / width,
        target.y / 1000,
        pulse * 0.35 + sustain * follow + light * 0.64,
        frame,
      );
    renderer.render(scene, camera);
    lastDraw = [song, ms, opts, energy, reduced, cover];
  }
  // 设置面板预览在暂停且稳定后不再由 worldPreview 逐帧调 draw；透明开关变化时用上一帧参数立即重绘，
  // 让切开关的瞬间就能看到效果，而不必等待下一次播放或调整滑块。画布 / 预览容器类名也在这里同步。
  const offTransparency = onLyricEffectTransparency((id) => {
    if (id !== 'candy') return;
    const on = isLyricEffectTransparent('candy');
    syncTransparency(on);
    if (!lastDraw || !canvas.isConnected) return;
    try {
      draw(...lastDraw);
    } catch (error) {
      console.warn('[糖果飞行] 透明背景切换重绘失败', error);
    }
  });
  return {
    draw,
    resize,
    clear,
    dispose() {
      offTransparency();
      lastDraw = null;
      syncTransparency(false);
      clear();
      tunnel?.dispose();
      kit.dispose();
      sky.dispose();
      plane.dispose();
      renderer.dispose();
    },
  };
}
