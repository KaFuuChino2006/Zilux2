import { cream, type Field } from './candyArt';

// A 1600 x 1000 design grid. The major planes run off the edges of the
// viewport; only the wider type and the x anchors reflow on narrow windows.
export function layout(mode: number, width: number, colors: string[]) {
  const [, base, a, b, c, ink] = colors;
  const fields: Field[] = [];
  const mx = width / 1600;
  const unit = Math.min(1, Math.sqrt(mx));
  const push = (
    shape: Field['shape'],
    color: string,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    angle: number,
    delay: number,
    props: Partial<Field> = {},
  ) => {
    fields.push({ shape, color, x: x * mx, y, z, w, h, angle, delay, ...props });
  };
  const disc = (color: string, x: number, y: number, z: number, r: number, delay: number, props: Partial<Field> = {}) =>
    push('circle', color, x, y, z, r * 2 * unit, r * 2 * unit, 0, delay, props);
  const arc = (
    color: string,
    x: number,
    y: number,
    z: number,
    r: number,
    weight: number,
    angle: number,
    sweep: number,
    delay: number,
    spin = 0,
  ) => push('arc', color, x, y, z, r * 2 * unit, r * 2 * unit, angle, delay, { radius: weight * unit, sweep, spin });
  const band = (
    color: string,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    angle: number,
    delay: number,
    props: Partial<Field> = {},
  ) => push('bar', color, x, y, z, w, h, angle, delay, props);
  const bars = (x: number, y: number, angle: number, colors: string[], length: number, h: number) => {
    colors.forEach((color, j) => {
      const d = (j - (colors.length - 1) / 2) * (h + 14);
      band(
        color,
        x - d * Math.sin(angle),
        y + d * Math.cos(angle),
        -108 + j,
        length - j * 53,
        h,
        angle,
        j * 0.09 + 0.06,
        { radius: h / 2 },
      );
    });
  };
  const tones = [base, a, b, c, cream];
  const { sin, cos, PI } = Math;
  const ribbon = (j: number, color: string, y: number, h: number, angle: number, pattern: Field['print'] = 'solid') =>
    band(color, 0, y, -405 + j, 2450, h, angle, -0.045 - j * 0.056, {
      radius: h / 2,
      print: pattern,
      pitch: 36,
      speed: 21,
    });
  switch (mode) {
    case 0: // Offset type, a cropped sun and crossing diagonals.
      band(base, 0, -440, -495, 3200, 950, 0.24, -0.08);
      disc(a, -622, 276, -375, 552, -0.17);
      disc(cream, -627, 265, -370, 480, 0.033, { print: 'dots', pitch: 28, opacity: 0.85 });
      band(b, 707, -403, -290, 1940, 520, 0.92, -0.48);
      band(cream, 736, -372, -282, 1810, 155, 0.92, 0.215, { print: 'stripes', pitch: 24, speed: 18 });
      arc(cream, -480, 214, -244, 449, 10, 0.12, 0.88, 0.14, 0.13);
      arc(c, 498, -230, -159, 388, 68, -1.36, 0.71, 0.02, -0.33);
      arc(cream, 498, -230, -146, 417, 8, -1.72, 0.61, 0.19, -0.33);
      bars(648, 347, 0.19, [cream, cream, cream], 552, 13);
      break;
    case 1: // Three interlocking scallops and rising speed lines.
      band(cream, -190, -285, -498, 3050, 930, -0.32, -0.02, { print: 'grid', pitch: 88, opacity: 0.52 });
      for (let j = 0; j < 4; j++) disc(base, -930 + j * 615, -605 + j * 96, -440 + j, 453, -0.09 - j * 0.11);
      disc(a, 639, 236, -386, 549, -0.2);
      arc(b, 646, 260, -321, 445, 139, 1.5, 0.83, 0.061, 0.28);
      disc(cream, 734, 135, -231, 295, 0.26, { print: 'check', pitch: 52, opacity: 0.54, speed: 27 });
      band(c, -609, 290, -188, 1670, 137, 0.64, -0.36, { radius: 68 });
      band(cream, -652, 367, -185, 1610, 25, 0.64, -0.52, { radius: 12 });
      band(cream, -700, -349, -166, 794, 210, 0.14, 0.07, { print: 'dots', pitch: 24 });
      bars(475, -328, 0.21, [cream, b, cream], 710, 28);
      break;
    case 2: // A moving record of concentric broken rings.
      disc(base, -210, 45, -503, 912, -0.04);
      disc(cream, -206, 45, -460, 838, -0.22, { print: 'dots', pitch: 32, opacity: 0.46 });
      for (let k = 0; k < 5; k++) {
        arc(
          [a, cream, b, c, cream][k],
          -253,
          59,
          -372 + k * 9,
          852 - 86 * k,
          [91, 16, 69, 31, 9][k],
          k * 1.28,
          0.62 + k * 0.045,
          k < 2 ? -0.11 - k * 0.17 : 0.04 + (k - 2) * 0.166,
          k % 2 ? 0.24 : -0.27,
        );
      }
      band(b, 664, -351, -241, 740, 834, -0.41, -0.44, { print: 'stripes', pitch: 36, speed: 27 });
      disc(a, 744, -406, -175, 268, 0.04);
      bars(-651, -331, -0.28, [c, cream, c], 580, 20);
      break;
    case 3: // Kinetic poster, stepped stripes shooting in from opposite sides.
      band(base, 0, 0, -520, 3200, 1070, -0.49, -0.03, { print: 'check', pitch: 98, opacity: 0.55, speed: 19 });
      for (let j = 0; j < 5; j++) {
        const angle = 0.27 + (j % 2 ? Math.PI : 0);
        band(
          [c, a, cream, a, c][j],
          (-1) ** j * 520,
          (j - 2) * 221,
          -404 + j,
          2380,
          205,
          angle,
          j % 2 ? -0.09 - j * 0.08 : 0.03 + j * 0.054,
          { radius: 102 },
        );
      }
      disc(b, -612, 312, -295, 300, -0.42);
      disc(cream, -626, 298, -287, 252, 0.245, { print: 'stripes', pitch: 27, speed: 18 });
      arc(ink, 700, -297, -213, 340, 25, 0, 0.68, 0.06, -0.46);
      bars(522, 380, 0.27, [cream, ink], 800, 16);
      break;
    case 4: // Wide vertical columns, each extending from a different edge.
      for (let j = 0; j < 7; j++) {
        const h = 1020 + 280 * Math.sin(j * 3.5);
        band(
          [a, base, b, base, base, c, a][j],
          (j - 3) * 320,
          (j % 2 ? 1 : -1) * (h * 0.5 - 140),
          -456 + j,
          h,
          321,
          Math.PI * (j % 2 ? 0.56 : -0.44),
          j % 2 ? 0.03 + j * 0.046 : -0.02 - j * 0.076,
          { radius: 155 },
        );
      }
      disc(cream, 427, 203, -311, 571, 0.31, { print: 'dots', pitch: 29, opacity: 0.75 });
      arc(cream, -612, -349, -228, 382, 80, 0.9, 0.64, 0.01, 0.28);
      band(c, 579, 48, -186, 1170, 142, 1.23, 0.04, { print: 'stripes', pitch: 22, speed: -18 });
      bars(-577, 364, -0.09, [ink, cream], 634, 12);
      break;
    case 5: // Counterweights on a diagonal split with travelling waves.
      band(base, 493, 201, -528, 2750, 1100, 0.77, -0.04);
      band(cream, -120, -183, -496, 2600, 1700, 0.77, -0.2, { print: 'grid', pitch: 96, opacity: 0.56 });
      disc(a, -691, -372, -391, 620, -0.18);
      disc(b, 692, 380, -362, 530, -0.25);
      arc(cream, -663, -373, -336, 488, 56, 1.27, 0.79, -0.38, -0.28);
      arc(c, 644, 288, -315, 513, 107, -0.4, 0.77, -0.44, 0.42);
      for (let k = 0; k < 5; k++)
        push('wave', cream, 6, k * 41 - 336, -199 + k, 2380, 119, 0.035, 0.032 + k * 0.071, {
          radius: 10,
          pitch: 553,
          speed: 15,
        });
      bars(-656, 310, 0.52, [a, cream, a], 540, 31);
      break;
    case 6: // Scalloped bursting shapes and linked radial fans
      disc(base, -493, -125, -490, 902, -0.08, { print: 'rays', pitch: 23, speed: 24 });
      for (let k = 0; k < 3; k++) {
        const size = (1370 - 228 * k) * unit;
        push('flower', [c, b, a][k], 545, 200, -410 + 8 * k, size, size, 0.7 * k, -0.08 - k * 0.15, {
          radius: 8,
          spin: k % 2 ? 0.17 : -0.13,
        });
      }
      push('flower', cream, 539, 210, -361, 734 * unit, 734 * unit, 0.27, 0.064, {
        radius: 8,
        print: 'dots',
        pitch: 27,
        spin: -0.13,
      });
      band(a, -304, -392, -222, 1810, 235, 0.21, -0.45, { radius: 115 });
      band(cream, -290, -396, -207, 1820, 181, 0.21, 0.16, { print: 'steps', pitch: 84, speed: 19 });
      arc(c, -610, 320, -271, 244, 40, 0.2, 0.72, 0.042, -0.32);
      break;
    case 7: // Optical checkerboard with nested rounded-square paths
      band(base, 0, 0, -460, 2400, 1650, 0.36, -0.07, { print: 'warp', pitch: 128, speed: 19 });
      for (let k = 0; k < 7; k++) {
        const size = (1440 - 182 * k) * unit;
        push(
          'ticket',
          [cream, b, a][k % 3],
          -458,
          92,
          -430 + k,
          size,
          size,
          -0.46 + k * 0.22,
          k < 3 ? -0.15 - k * 0.16 : 0.086 * (k - 3),
          { radius: size * 0.22, spin: 0.096 },
        );
      }
      disc(a, 777, -390, -285, 460, -0.4);
      disc(ink, 695, -420, -229, 310, 0.089, { print: 'dots', pitch: 27, opacity: 0.77 });
      bars(581, 338, -0.11, [c, cream, b], 970, 53);
      break;
    case 8: // Folded diamond panels and dotted seam
      band(base, 0, 0, -505, 2640, 1360, -0.3, -0.035, { print: 'steps', pitch: 130, speed: 33 });
      for (let k = 0; k < 7; k++) {
        push(
          'shard',
          [c, a, cream, b, c, cream, a][k],
          (k - 3) * 336,
          Math.sin(k * 1.4) * 265,
          -401 + k,
          672 * mx,
          1555,
          -0.42,
          k % 2 ? -0.1 - k * 0.05 : k * 0.067,
          { print: k === 2 ? 'stripes' : 'solid' },
        );
      }
      band(ink, 0, -322, -175, 2380, 43, -0.15, 0.22, { print: 'dash', pitch: 73 });
      bars(-415, 319, 0.18, [cream, a, cream], 940, 15);
      break;
    case 9: // Wide parallel waveforms
      disc(a, 641, -85, -488, 648, -0.06);
      disc(c, -820, 411, -471, 425, -0.16);
      for (let k = 0; k < 10; k++) {
        push(
          'wave',
          [b, base, cream, b, c][k % 5],
          0,
          (k - 5) * 134,
          -432 + k,
          2450,
          451,
          0.17,
          k % 2 ? -0.08 - k * 0.047 : k * 0.062,
          { radius: k % 3 ? 82 : 32, pitch: 1240, speed: -17 },
        );
      }
      band(cream, -589, -166, -202, 755, 1210, 0.54, -0.44, { print: 'dots', pitch: 27, opacity: 0.75 });
      arc(ink, 525, 276, -185, 253, 25, 0.46, 0.74, 0.19, 0.48);
      break;
    case 10: // Diagonal equalizer columns and cut-out halo
      band(base, 0, 0, -494, 2350, 1450, 0.17, -0.08, { print: 'grid', pitch: 68, opacity: 0.7 });
      for (let k = 0; k < 15; k++) {
        const height = 550 + 345 * (1 + Math.cos(k * 1.42));
        band(
          [base, a, b, c, cream][k % 5],
          (k - 7) * 146,
          -590 + height * 0.28,
          -450 + k,
          height,
          116 * mx,
          1.24,
          -0.055 - k * 0.035,
          { radius: 55, print: k % 4 === 1 ? 'stripes' : 'solid', pitch: 22, speed: 26 },
        );
      }
      arc(a, -401, 322, -320, 428, 118, -1.3, 0.88, 0.02, 0.41);
      arc(cream, -401, 322, -319, 524, 25, 1.3, 0.87, 0.17, 0.35);
      disc(cream, 620, 266, -223, 236, 0.11, { print: 'rays', pitch: 18, speed: -65 });
      break;
    case 11: // Rounded tiled mosaic with quarter-circle cutouts
      for (let k = 0; k < 10; k++) {
        const x = ((k % 5) - 2) * 435,
          y = k < 5 ? 334 : -334;
        band([b, c, a, base][k % 4], x, y, -436 + k, 421 * mx, 646, 0, -0.04 - (k % 5) * 0.115, { radius: 67 });
        arc(cream, x, y, -311 + k, 201, 49, 0.5 * Math.PI * k, 0.48, 0.05 + (k % 5) * 0.094, 0.175);
      }
      band(cream, 0, 0, -197, 2500, 182, -0.09, 0.17, { print: 'dots', pitch: 23 });
      break;
    case 12: // A rainbow with a piped edge and sugar clouds.
      for (let k = 0; k < 6; k++)
        arc(
          [c, cream, b, a, cream, base][k],
          0,
          -528,
          -451 + k,
          1120 - 84 * k,
          k === 1 ? 21 : 79,
          0,
          0.5,
          -0.04 - k * 0.063,
        );
      for (let k = 0; k < 8; k++)
        disc(k % 3 ? cream : a, (k - 3.5) * 280, -532 + 67 * sin(k * 2), -173 + k, 241 + 66 * cos(k), 0.045 * k);
      break;
    case 13: // Staircase of offset capsule ends.
      for (let k = 0; k < 8; k++) {
        const x = (k - 3.5) * 264,
          y = 166 - 84 * k + 150 * sin(k * 0.9);
        band(tones[k % 4], x, y - 503, -441 + k, 1390, 253 * mx, PI / 2, -0.045 * k - 0.02, { radius: 124 * mx });
        arc(cream, x, y + 68, -202 + k, 85, 11, 0, 0.5, 0.072 * k);
      }
      ribbon(0, cream, 367, 204, -0.16, 'dots');
      break;
    case 14: // Layered wafer with scalloped edges.
      for (const side of [-1, 1]) {
        ribbon(side + 1, side === 1 ? a : b, side * 481, 496, 0.05);
        ribbon(side + 2, cream, side * 383, 43, 0.05, 'dash');
        for (let k = 0; k < 9; k++)
          disc(side === 1 ? base : c, (k - 4) * 252, side * 562 + 13 * k, -280 + k, 158, 0.024 + k * 0.044);
      }
      break;
    case 15: // Soft aperture and a stepped sunburst.
      disc(a, 0, 12, -436, 904, -0.04, { print: 'rays', pitch: 15, speed: 8 });
      disc(b, 0, 0, -412, 563, -0.14);
      disc(cream, 0, 0, -407, 483, -0.28, { opacity: 0.59 });
      for (let k = 0; k < 8; k++)
        arc(k % 2 ? cream : c, 0, 0, -218 + k, 580 + (k % 2) * 88, 21, (k * PI) / 4, 0.093, 0.062 * k, 0.21);
      break;
    case 16: // Three braided waves with a dotted wake.
      ribbon(0, b, 0, 1600, 0.13, 'grid');
      for (let k = 0; k < 7; k++)
        push(
          'wave',
          tones[(k + 3) % 5],
          0,
          (k - 3) * 106,
          -345 + k,
          2570,
          498,
          0.07,
          k < 3 ? -0.06 * (k + 1) : 0.071 * k,
          { pitch: 1550, radius: k % 2 ? 34 : 84, speed: 11, print: k === 4 ? 'dots' : 'solid' },
        );
      for (let k = 0; k < 9; k++)
        disc(cream, (k - 4) * 216, 298 + 104 * sin(k * 1.2), -149, 18 + 13 * cos(k), 0.06 * k);
      break;
    case 17: // Elliptical record grooves, drawn in opposing directions.
      for (const side of [-1, 1]) {
        disc(side === 1 ? b : base, 758 * side, 274 * side, -461, 562, -0.035);
        for (let k = 0; k < 6; k++)
          arc(
            k % 2 ? cream : a,
            758 * side,
            274 * side,
            -376 + k,
            538 - k * 67,
            k % 2 ? 6 : 37,
            0.65 * k,
            0.84,
            0.061 * k,
            side * (k + 1) * 0.09,
          );
        disc(c, 758 * side, 274 * side, -222, 123, 0.31);
      }
      ribbon(1, cream, -76, 63, 0.24, 'stripes');
      break;
    case 18:
      for (const side of [-1, 1]) {
        ribbon(side + 1, side > 0 ? a : b, 0, 319, side * 0.39);
        ribbon(side + 4, cream, side * 171, 36, side * 0.39, 'dash');
        ribbon(side + 6, side > 0 ? c : base, -side * 235, 81, side * 0.39);
        push('ticket', cream, side * 518, side * 345, -197, 609 * mx, 306, -side * 0.28, 0.22, { radius: 95 });
      }
      break;
    case 19: // Folded bookmarks on a fine check.
      ribbon(0, a, 0, 1800, 0, 'check');
      for (let k = 0; k < 6; k++) {
        const x = (k - 2.5) * 345,
          side = k % 2 ? 1 : -1;
        band(tones[k % 4], x, side * 524, -374 + k, 996, 272 * mx, PI / 2 + 0.08 * side, -0.05 - k * 0.065, {
          radius: 76,
        });
        push('shard', cream, x + side * 23, side * 163, -219, 120 * unit, 164, 0.1, 0.07 * k);
        disc(cream, x, side * 365, -182, 35, 0.11 + 0.063 * k);
      }
      break;
    case 20: // Cloud proscenium.
      disc(b, 0, 0, -477, 1054, -0.05, { print: 'dots', pitch: 39 });
      for (let k = 0; k < 16; k++) {
        const t = (PI * k) / 8;
        disc(
          tones[(k + 1) % 5],
          1002 * cos(t),
          653 * sin(t),
          -379 + k,
          239 + 42 * cos(5 * t),
          k % 2 ? -0.033 * k : 0.031 * k,
        );
        if (k % 2 === 0) arc(cream, 1002 * cos(t), 653 * sin(t), -190, 167, 9, t + PI * 0.6, 0.32, 0.028 * k);
      }
      break;
    case 21: // Offset jelly windows.
      for (let k = 0; k < 6; k++) {
        const x = ((k % 3) - 1) * 681,
          y = k < 3 ? 338 : -338;
        band(tones[k % 4], x, y, -460 + k, 643 * mx, 632, 0.05, -0.06 * k - 0.04, { radius: 154 });
        push('ticket', cream, x, y, -288 + k, 582 * mx, 570, 0.05, 0.06 * k, { radius: 133 });
        disc(cream, x - 166, y + 175, -182, 58, 0.12 + k * 0.04, { print: 'stripes', pitch: 16 });
      }
      break;
    case 22: // Folded fan.
      for (let k = 0; k < 13; k++) {
        const t = PI / 2 + (k - 6) * 0.184;
        band(tones[k % 5], 865 * cos(t), -747 + 865 * sin(t), -450 + k, 1470, 186, t, -0.027 * k - 0.035, {
          radius: 89,
          print: k % 4 === 0 ? 'stripes' : 'solid',
          pitch: 22,
        });
        disc(cream, 1252 * cos(t), -747 + 1252 * sin(t), -191, 36, k * 0.042);
      }
      arc(cream, 0, -747, -201, 1080, 15, 0.22, 0.41, 0.08);
      break;
    case 23:
      for (let k = 0; k < 5; k++)
        arc(tones[k], 0, 558, -409 + k, 1194 - k * 81, k % 2 ? 26 : 73, PI, 0.5, -0.07 * k - 0.03);
      for (let k = 0; k < 8; k++) {
        const x = (k - 3.5) * 242;
        const h = 200 + 207 * (1 + cos(k * 1.78));
        band(cream, x, 674 - h / 2, -208, h, 6, PI / 2, 0.038 * k);
        push('diamond', k % 2 ? c : cream, x, 674 - h, -193, 107, 156, 0, 0.11 + 0.053 * k, { spin: 0.13 });
      }
      break;
  }

  if (mode >= 24 && mode < 40) {
    const accent = mode === 39 ? cream : c;
    switch (mode) {
      case 24:
      case 30:
        for (let k = 0; k < 4; k++)
          band(cream, k % 2 ? 741 : -741, k < 2 ? 405 : -405, -185, 545, 21, 0.19, -0.036 - k * 0.113, {
            print: 'dash',
            pitch: 42,
            speed: 31,
          });
        break;
      case 26:
      case 37:
        for (let k = 0; k < 18; k++) {
          const x = (k - 8.5) * 98;
          band(k % 2 ? cream : a, x, 412, -192 + k, 38 + 147 * (1 + sin(k * 2.6)), 19, PI / 2, 0.025 * k, {
            radius: 9,
          });
        }
        break;
      case 27:
      case 34:
      case 36:
        for (let j = 0; j < 3; j++)
          push('wave', cream, 0, j * 24 - 443, -184 + j, 2600, 106, 0.017, j * 0.065 + 0.06, {
            radius: 10,
            pitch: 417,
            speed: 18,
          });
        break;
      case 28:
        for (let j = 0; j < 3; j++) arc(cream, -695, 17, -168, 481 + 41 * j, 9, 1.4 * j, 0.31, 0.038 * j, 0.44);
        break;
      case 32:
      case 39:
        for (let k = 0; k < 7; k++)
          band(
            cream,
            648 * sin(k * 1.33),
            k % 2 ? 404 : -352,
            -160 + k,
            324 + k * 55,
            12,
            mode === 32 ? 0.26 : 0.41,
            0.055 * k,
            { print: 'dash', pitch: 94, speed: 135 },
          );
        break;
      case 35:
        for (const side of [-1, 1])
          for (let j = 0; j < 3; j++)
            band(cream, side * (583 + j * 83), -364, -155 + j, 1142, 8, side * 0.92, 0.044 * j);
        break;
    }
    for (let j = 0; j < 12; j++) {
      const t = (j * PI) / 6 + mode * 0.51;
      const size = (j % 3 ? 47 : 94) * unit;
      push('diamond', j % 3 ? cream : accent, 690 * cos(t), 423 * sin(t), 45 + j, size, size, t, 0.045 * j, {
        spin: j % 2 ? 0.39 : -0.3,
      });
    }
  }

  if (mode >= 40) {
    const [syrup, jelly] = colors.slice(6, 8);
    switch (mode) {
      case 40: // Rising banks of clouds, cut with a pearl staircase.
        band(base, 0, 646, -527, 3300, 1140, 0.29, -0.02);
        for (let j = 0; j < 6; j++) {
          const x = -1040 + 409 * j,
            y = -537 + 145 * cos(1.67 * j) + j * 25;
          disc(tones[j % 4], x, y, -420 + j, 412, -0.04 - 0.044 * j);
          arc(cream, x, y, -370 + j, 372, 9, 0.24, 0.43, 0.033 * j);
          band(cream, x, 350 + j * 55, -295 + j, 641, 26, 0.29, 0.055 * j, { print: 'dash', pitch: 101, speed: 22 });
        }
        for (let j = 0; j < 5; j++) {
          const x = 357 + j * 153;
          band(j % 2 ? cream : a, x, 390 + j * 55, -294 + j, 385, 104, 0.29, -0.06 * j - 0.08, { radius: 52 });
        }
        break;
      case 41: // Crescent and orbit.
        disc(jelly, -366, 230, -602, 695, -0.03, { opacity: 0.65 });
        disc(base, -234, 292, -591, 656, -0.07);
        disc(cream, -242, 298, -580, 618, -0.13, { print: 'dots', pitch: 43 });
        for (let j = 0; j < 5; j++) {
          arc(
            [b, cream, c, cream, syrup][j],
            -88,
            638,
            -333 + j,
            990 + j * 48,
            j % 2 ? 12 : 39,
            3.33,
            0.49,
            -0.037 * (j + 1),
          );
        }
        disc(a, 757, 354, -188, 213, 0.041);
        arc(cream, 737, 353, -185, 257, 8, -0.43, 0.81, 0.09, 0.12);
        break;
      case 42: // A fan of translucent envelopes.
        for (const sign of [-1, 1]) {
          for (let j = 0; j < 4; j++) {
            band(
              [c, cream, a, b][j],
              sign * 819,
              sign * (462 + j * 75),
              -448 + j,
              1960,
              487,
              -0.46 + j * 0.114,
              -0.039 * (j + 1),
              { radius: 138 },
            );
          }
          band(cream, sign * 630, sign * 404, -305, 1486, 184, -0.25, 0.01, {
            print: 'stripes',
            pitch: 45,
            radius: 92,
            speed: 13,
          });
          for (let j = 0; j < 4; j++)
            band(
              j % 2 ? cream : jelly,
              sign * (847 - j * 105),
              -sign * (50 + j * 96),
              -155 + j,
              419 - j * 51,
              15,
              -0.25,
              0.08 * j,
              { radius: 8 },
            );
        }
        break;
      case 43: // Two tilted planetary disks.
        for (const sign of [-1, 1]) {
          const x = 676 * sign,
            y = -286 * sign;
          disc(sign > 0 ? jelly : syrup, x, y, -451, 523, -0.04);
          disc(sign > 0 ? b : c, x, y, -442, 476, -0.12);
          disc(cream, x, y, -424, 430, -0.194, { print: 'grid', pitch: 47 });
          for (let j = 0; j < 3; j++)
            arc(cream, x, y, -304 + j, 567 + 56 * j, j ? 6 : 19, sign * 1.28 + j * 0.5, 0.56, j * 0.06, sign * 0.111);
          band(cream, 0, sign * 388, -207, 1764, 14, -sign * 0.176, 0.126, {
            print: 'dash',
            pitch: 82,
            speed: sign * 38,
          });
        }
        break;
      case 44: // A pair of wide undulating ribbons, counter-rotating.
        for (const sign of [-1, 1]) {
          band(sign === 1 ? a : b, 0, sign * 735, -539, 3320, 717, 0.09 * sign, -0.03);
          for (let j = 0; j < 5; j++) {
            const h = [118, 26, 65, 15, 8][j];
            push(
              'wave',
              [sign > 0 ? c : base, cream, sign > 0 ? syrup : jelly, cream, cream][j],
              0,
              sign * (495 - j * 59),
              -451 + j,
              2920,
              227 + h * 2,
              0.081 * sign,
              -0.04 - j * 0.064,
              { radius: h, pitch: 1664, speed: sign * 3.1 },
            );
          }
        }
        break;
      case 45: // A lens made of overlapping apertures.
        for (let j = 0; j < 5; j++) {
          const r = 1032 - j * 143;
          disc([jelly, a, cream, c, base][j], 0, 12, -614 + j, r, -0.038 * (j + 1));
          arc(cream, 0, 12, -595 + j, r - 39, 11, j * 1.8, 0.63, j * 0.042, j % 2 ? 0.13 : -0.15);
        }
        disc(cream, 0, 12, -498, 459, 0.01, { print: 'rays', pitch: 41 });
        for (let j = 0; j < 12; j++) {
          const t = (PI * j) / 6;
          band(cream, 669 * cos(t), 525 * sin(t), -168 + j, 229, 16, t, j * 0.031, { radius: 8 });
        }
        break;
    }
    for (let j = 0; j < 12; j++) {
      const t = (j * PI) / 6 + mode * 0.8,
        d = (j % 3 === 0 ? 85 : 42) * unit;
      push('diamond', j % 4 ? cream : syrup, 704 * cos(t), 411 * sin(t), 7 + j, d, d, t, 0.04 * j, {
        spin: j % 2 ? 0.22 : -0.23,
      });
    }
  }
  // Reserve the foreground for objects tied to the vocal track.
  return fields.map((f) => ({ ...f, opacity: (f.opacity ?? 1) * (f.print?.length ? 0.53 : f.z < -300 ? 0.68 : 0.78) }));
}
