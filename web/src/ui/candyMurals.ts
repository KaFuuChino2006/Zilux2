import { surface, cream as white } from './candyArt';
const { cos, sin, PI } = Math,
  tau = 2 * PI;
type Paint = string | CanvasGradient;
export function tools(c: CanvasRenderingContext2D) {
  c.lineCap = 'round';
  c.lineJoin = 'round';
  const path = (d: string, color: Paint, weight = 0) => {
    const p = new Path2D(d);
    if (weight) {
      c.strokeStyle = color;
      c.lineWidth = weight;
      c.stroke(p);
    } else {
      c.fillStyle = color;
      c.fill(p);
    }
  };
  const box = (x: number, y: number, w: number, h: number, r: number, color: Paint, weight = 0) => {
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    if (weight) {
      c.lineWidth = weight;
      c.strokeStyle = color;
      c.stroke();
    } else {
      c.fillStyle = color;
      c.fill();
    }
  };
  const orb = (x: number, y: number, r: number, color: Paint, weight = 0, a = 0, b = tau) => {
    c.beginPath();
    c.arc(x, y, r, a, b);
    if (weight) {
      c.strokeStyle = color;
      c.lineWidth = weight;
      c.stroke();
    } else {
      c.fillStyle = color;
      c.fill();
    }
  };
  const fade = (x: number, y: number, w: number, h: number, ...stops: string[]) => {
    const g = c.createLinearGradient(x, y, x + w, y + h);
    stops.forEach((s, j) => g.addColorStop(j / (stops.length - 1), s));
    return g;
  };
  const star = (x: number, y: number, r: number, color: string) => {
    c.save();
    c.translate(x, y);
    c.scale(r, r);
    path('M0 -1 Q.09 -.09 1 0 Q.09 .09 0 1 Q-.09 .09 -1 0 Q-.09 -.09 0 -1', color);
    c.restore();
  };
  const turn = (x: number, y: number, a: number, run: () => void) => {
    c.save();
    c.translate(x, y);
    c.rotate(a);
    run();
    c.restore();
  };
  return { path, box, orb, fade, star, turn };
}

// Each painted backdrop is a single cached texture. Keys, page halves,
// lyric badges and reflections occupy separate planes in front of it.
export function mural(id: number, colors: string[]) {
  const c = surface(1440, 936);
  c.scale(0.72, 0.72);
  c.translate(1000, 650);
  const { box, path, orb, fade, star, turn } = tools(c);
  const [paper, base, a, b, v, shade, hot, jam, ink] = colors;
  const tones = [base, a, b, v, white];
  function dots(gap: number, r: number, color: string) {
    for (let y = -670; y < 700; y += gap)
      for (let x = -1040; x < 1100; x += gap) orb(x + (y % 2) * gap * 0.5, y, r, color);
  }
  const sky = (...stops: string[]) => box(-1050, -710, 2100, 1420, 0, fade(-400, -620, 680, 1250, ...stops));
  switch (id) {
    case 24:
      sky(b, base, a);
      dots(55, 6, '#ffffff85');
      turn(0, 0, -0.108, () => {
        box(-827, -416, 1654, 866, 38, shade + '5c');
        box(-830, -435, 1660, 867, 34, white);
        for (let i = 0; i < 35; i++)
          for (const y of [-409, 380])
            turn(-786 + 46 * i, y, -0.46, () => box(-11, 0, 25, 32, 3, i % 2 ? b : hot + 'a8'));
        box(-808, -355, 1616, 706, 27, fade(0, -372, 0, 734, paper, white, paper));
        for (const r of [79, 93, 116]) orb(654, -224, r, jam + 'a9', 5);
        for (let j = 0; j < 4; j++) path('M363 ' + (-252 + 17 * j) + ' q52 -16 104 0 t104 0 t104 0', jam + '85', 5);
        star(659, -230, 51, hot + 'a1');
        for (let j = 0; j < 3; j++) box(-745, 172 + j * 36, 257 - j * 46, 6, 2, v + 'a6');
      });
      break;
    case 25:
      sky(a, paper, b);
      for (let j = 0; j < 12; j++)
        turn(-996 + j * 193, -40 + sin(j * 2.1) * 461, sin(j) * 0.2, () => {
          box(-156, -93, 312, 186, 71, tones[j % 4] + '95');
          path('M-64 80 q-5 37 -43 56 q82 -9 103 -56', tones[j % 4] + '95');
          for (let k = -1; k <= 1; k++) orb(k * 63, 0, 16, '#ffffffba');
        });
      break;
    case 26:
      sky(b, paper, a);
      turn(0, 0, -0.102, () => {
        for (let j = 0; j < 17; j++) {
          const x = -1090 + 136 * j;
          box(x, -799, 128, 1210, 28, fade(x, 0, 130, 0, white, paper, white));
          box(x, 388, 128, 24, 11, v + '95');
          if (![2, 6].includes(j % 7)) box(x + 89, -791, 87, 656, 31, fade(x, 0, 174, 0, shade, v, jam));
        }
        box(-1210, 456, 2420, 23, 7, white);
      });
      break;
    case 27:
      sky(base, paper, v);
      dots(47, 5, '#ffffff88');
      for (const side of [1, -1]) {
        c.save();
        c.scale(side, 1);
        path(
          'M-23 18 C301 72 273 464 867 306 L734 453 L834 566 C336 574 255 186 -23 18',
          fade(32, 0, 772, 530, jam, v, white, a, hot),
        );
        const loop = 'M0 6 C439 -516 813 -536 728 -65 C650 212 309 114 0 6 Z';
        path(loop, fade(-20, -280, 737, 457, hot, base, white, base, hot));
        path('M59 3 Q683 -192 718 -43 C635 189 325 103 59 3', fade(0, -67, 48, 219, v, shade, base));
        path('M86 -64 Q556 -460 671 -256', white, 12);
        c.restore();
      }
      box(-117, -124, 234, 249, 81, fade(-96, 0, 212, 0, v, white, base, jam));
      break;
    case 28:
      sky(a, paper, b);
      dots(32, 3, '#ffffffbe');
      turn(283, -5, 0.077, () => {
        box(-650, -488, 1304, 998, 53, shade + '73');
        box(-650, -503, 1304, 990, 53, white);
        box(-625, -477, 1255, 941, 40, fade(0, -470, 0, 948, b, paper, base));
        for (let k = 0; k < 46; k++) box(312 + k * 5, 334, 1 + (k % 3), 69, 1, shade + '9a');
        for (let j = 0; j < 4; j++) orb(487 - j * 74, -367, 24, tones[j]);
      });
      break;
    case 29:
      sky(v, a, paper);
      for (let i = 0; i < 21; i++) {
        const x = (i - 10) * 104,
          h = 114 + 242 * (1 + cos(i * 1.35));
        box(x, -675, 5, h, 2, white);
        orb(x, -675 + h, 15, white);
        star(x, -621 + h, 38, white);
        for (let j = 0; j < 3; j++) orb(x, 530 - j * 57 + cos(i) * 54, 24 - j * 6, tones[(i + j) % 5]);
      }
      break;
    case 30:
      sky(b, a, base);
      turn(0, 0, 0.18, () => {
        for (let j = -14; j < 15; j++) {
          box(-1320, j * 83, 2640, 4, 0, '#ffffff96');
          box(j * 83, -890, 4, 1780, 0, '#ffffff96');
        }
      });
      for (let j = 0; j < 4; j++)
        turn(j % 2 ? 723 : -710, j < 2 ? -404 : 416, j % 2 ? -0.42 : 0.5, () => {
          box(-244, -95, 488, 190, 9, v + 'a0');
          for (let k = 0; k < 10; k++) box(-216 + k * 46, -77, 29, 19, 6, white);
          for (let k = 0; k < 5; k++) box(-214 + k * 91, -39, 80, 109, 7, tones[k]);
        });
      break;
    case 31:
      sky(base, b, v);
      for (let i = 0; i < 46; i++) {
        const x = 1074 * sin(i * 17),
          y = 644 * cos(i * 2.3),
          r = 19 + 69 * (1 + cos(i * 4.7));
        orb(x, y, r, fade(x - r, y - r, 2 * r, 2 * r, '#ffffffbd', paper + '22', tones[i % 4] + '82', '#fffffff0'));
        orb(x, y, r, white + '99', 3);
        orb(x, y, r * 0.78, white, Math.max(3, 0.064 * r), 3.78, 4.54);
      }
      break;
    case 32:
      sky(v, base, a);
      turn(0, 0, -0.26, () => {
        for (let i = 0; i < 28; i++) {
          const x = 865 * sin(i * 3.9),
            y = (i - 14) * 61;
          box(x - 842, y, 843, 13 + (i % 4) * 11, 26, fade(x - 808, 0, 800, 0, '#ffffff00', tones[i % 5], white));
          star(x, y + 14, 39 + (i % 4) * 18, white);
        }
      });
      break;
    case 33:
      sky(b, v, base);
      dots(59, 5, '#ffffffb4');
      for (const side of [-1, 1]) {
        c.save();
        c.scale(side, 1);
        for (let i = 4; i >= 0; i--)
          turn(0, 16 * i, 0, () => {
            const d = 'M0 -351 Q311 -522 821 -403 L821 393 Q330 295 0 454 Z';
            path(d, i ? (i === 4 ? shade : tones[i]) : fade(0, 0, 820, 0, v, white, paper, white));
            path(d, white, 5);
          });
        for (let i = 0; i < 9; i++) path('M58 ' + (-229 + i * 72) + ' q363 -108 688 -17', v + '77', 3);
        path('M584 -437 L668 -427 L668 -234 L625 -282 L584 -242 Z', hot);
        c.restore();
      }
      break;
    case 34:
      sky(b, white, a);
      for (let k = 0; k < 2; k++) {
        const y = k ? 359 : -345;
        c.save();
        c.translate(0, y);
        c.scale(1, k ? -1 : 1);
        for (let j = 0; j < 2; j++) {
          const paint = fade(0, -300, 0, 490, k ? a : base, j ? white : v, j ? white : jam);
          box(-1100, -410, 2200, 413, 0, paint);
          for (let i = -10; i <= 10; i++)
            box(i * 115 - 62, -165, 124, 235 + 79 * (1 + sin(i * 2.25)) - (j ? 39 : 0), 62, paint);
        }
        for (let i = 0; i < 19; i++)
          turn((i - 9) * 112, -43 + 84 * sin(i * 2), i * 1.47, () => box(-32, -10, 64, 20, 10, tones[i % 4]));
        c.restore();
      }
      break;
    case 35:
      sky(shade, v, b);
      for (let k = -3; k <= 3; k++)
        path('M' + k * 300 + ' -660 l-301 941 h602 Z', fade(0, -560, 0, 882, '#ffffffc4', '#ffffff04'));
      for (let j = 0; j < 8; j++) {
        const y = 42 + 18 * 1.64 ** j,
          dy = (y - 42) * 0.64,
          w = (y + 16) * 0.62;
        for (let k = -32; k < 32; k++)
          path(
            'M' +
              k * w +
              ' ' +
              y +
              ' h' +
              w +
              ' L' +
              (k + 1) * (w + dy * 0.62) +
              ' ' +
              (y + dy) +
              ' h' +
              (-w - dy * 0.62) +
              'Z',
            (k + j) % 2 ? white + 'b3' : v + '68',
          );
      }
      break;
    case 36:
      sky(b, paper, a);
      for (const s of [-1, 1]) path('M-506 -31 L' + (-506 + s * 321) + ' 661', white, 49);
      for (let k = 0; k < 13; k++) orb(k * 172 - 1000, 667, 161 + 88 * sin(2 * k), white);
      break;
    case 37:
      sky(a, base, v);
      for (let j = 0; j < 6; j++)
        turn(0, 43, 0, () => {
          const f = 1.67 - j * 0.178;
          c.scale(f, f);
          path(
            'M0 372 C-117 251 -590 -13 -368 -254 C-225 -404 -68 -294 0 -166 C59 -300 227 -405 368 -254 C590 -13 124 247 0 372',
            j % 2 ? white + '7a' : hot + '65',
            32,
          );
        });
      for (let x = -1200; x < 1100; x += 494) path('M' + x + ' 28 h115 l63 -148 65 283 77 -201 43 66 h131', white, 9);
      break;
    case 38:
      for (let j = -7; j < 7; j++) {
        const x = j * 178;
        box(x, -712, 180, 1424, 0, fade(x, 0, 181, 0, tones[(j + 10) % 4], white, tones[(j + 9) % 4]));
        path('M' + x + ' -655 l178 420 v-420 Z', '#ffffffb2');
        path('M' + x + ' 655 l178 -420 v420 Z', shade + '40');
        star(x + 90, 416 * cos(j * PI), 52, white);
      }
      break;
    case 39:
      sky(ink, shade, v, base);
      for (let j = 0; j < 168; j++) star(999 * sin(428.1 * j), 639 * cos(j * 4.23), j % 9 ? 4 + (j % 7) : 36, white);
      for (let k = 0; k < 4; k++)
        turn(460 + 146 * k, -373 + k * 48, -0.41, () =>
          box(-412, -5, 414, 10, 6, fade(-410, 0, 410, 0, '#ffffff00', white)),
        );
      c.save();
      c.translate(-524, -235);
      c.rotate(-0.4);
      path('M45 -181 A192 192 0 1 0 182 77 A167 167 0 0 1 45 -181', '#fff1b7');
      c.restore();
      for (let j = 0; j < 12; j++) orb(-1054 + j * 201, 651 + sin(j * 1.48) * 63, 183, tones[j % 5] + 'c8');
      break;
  }
  return c.canvas;
}
