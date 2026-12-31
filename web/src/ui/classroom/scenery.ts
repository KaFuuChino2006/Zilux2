import { grain } from './chalk';

type Pen = CanvasRenderingContext2D;
const tau = Math.PI * 2;

const honey = '#ffe186', snow = '#f7fff7', sky = '#91e5fa', pink = '#ffafbf';

function line(c: Pen, path: string, color: string, w = 2) {
  c.lineWidth = w;
  c.strokeStyle = color;
  c.stroke(new Path2D(path));
}

function star(c: Pen, x: number, y: number, radius: number, color: string) {
  c.save();
  c.translate(x, y);
  c.scale(radius * .73, radius);
  c.fillStyle = color;
  c.fill(new Path2D('M0 -1 Q.12 -.1 1 0 Q.12 .1 0 1 Q-.12 .1 -1 0 Q-.12 -.1 0 -1'));
  c.restore();
}

// Chalk motifs in the same local coordinates as the lettering.
export function decorations() {
  const board = document.createElement('canvas');
  board.width = 2220;
  board.height = 610;
  const c = board.getContext('2d')!;
  c.scale(2, 2);
  c.translate(-408, -201);
  c.lineJoin = c.lineCap = 'round';
  c.setLineDash([5, 7]);
  line(c, 'M432 306 C504 303 548 211 492 239 C459 255 521 287 578 244', snow, 2.2);
  c.setLineDash([]);
  line(c, 'M578 236 L644 220 L615 268 L607 249 Z M607 249 L644 220 L599 243 L596 260 L605 251', honey, 2.8);
  line(c, 'M585 261 l-12 10 M580 252 l-16 11 M637 247 l9 -13', sky);
  star(c, 468, 237, 10, pink);
  star(c, 661, 253, 9, snow);
  star(c, 673, 242, 5, honey);

  // A chalk sun peeks out of a cloud in the opposite corner.
  c.save();
  c.translate(1442, 262);
  for (let i = 0; i < 12; i++) {
    if (i < 8 || i > 10) line(c, 'M0 -30 l1 -9', honey, 2.8);
    c.rotate(tau / 12);
  }
  line(c, 'M-22 -6 A23 23 0 1 1 9 21 M-6 -5 l0 4 M7 -5 l0 4 M-4 6 q6 5 10 -1', honey, 2.6);
  c.restore();
  line(c, 'M1338 294 q-4 -16 19 -17 C1353 248 1395 238 1401 268 Q1427 254 1426 280 Q1443 281 1441 292 Z M1355 302 l58 -1 M1328 299 l13 0', sky, 2.5);
  line(c, 'M1302 251 q9 -10 18 0 q4 -11 16 -10 M1276 262 q6 -7 14 0 q7 -8 14 -6', snow);
  star(c, 1482, 323, 9, snow);

  // A tiny seaside town along the chalk rail.
  line(c, 'M1226 476 Q1277 470 1318 474 L1492 471 M1306 481 l100 -1 M1430 477 l48 0', sky);
  line(c, 'M1254 470 l-1 -19 24 -3 1 23 M1284 472 l1 -34 26 1 0 31 M1291 436 l4 -10 8 1 1 10 M1338 470 l-1 -19 22 -2 1 20 M1366 471 l0 -27 22 -15 15 14 -1 26 M1358 448 l30 -20 20 16 M1391 468 l-1 -11 -8 0 0 12 M1451 469 l0 -35 26 1 -1 34 M1458 433 l-1 -6 12 0 0 4', snow, 1.9);
  line(c, 'M1320 467 l3 -62 M1315 413 l17 1 M1317 419 l13 1 M1425 469 l-2 -79 M1410 401 l27 -1 M1416 407 l18 -1 M1422 400 q-39 49 -99 14 Q1302 427 1272 424 M1323 420 Q1377 452 1424 406 Q1477 427 1500 406 M1424 400 Q1477 416 1501 393', snow, 1.6);
  for (const x of [1261, 1269, 1293, 1304, 1344, 1351, 1459, 1469]) {
    line(c, 'M' + x + ' 458 l0 4', honey, 3);
    if (x > 1450 || x === 1293) line(c, 'M' + x + ' 446 l0 4', honey, 3);
  }
  line(c, 'M1431 372 l7 -17 6 15 16 1 -12 10 3 14 -14 -8 -12 6 4 -13 -10 -10 z', pink, 2.3);
  star(c, 1482, 361, 13, honey);
  star(c, 1471, 348, 6, snow);

  line(c, 'M549 460 L543 449 602 448 592 459 Z M572 442 l0 -42 -22 42 z M578 408 l0 33 19 -1 Z', snow, 2.3);
  line(c, 'M572 401 l0 -9 15 4 -15 4 M551 454 l41 -1', pink, 3);
  line(c, 'M527 463 q10 6 20 0 q12 7 23 0 q12 6 23 0 q10 7 20 1 q12 6 24 0 M548 473 l63 1 M617 471 l48 1 M638 481 l51 -1 M681 469 l23 1', sky, 2.4);
  star(c, 528, 424, 11, honey);
  star(c, 515, 437, 5, snow);
  line(c, 'M473 365 l0 -28 21 -6 0 23 M473 344 l20 -6 M473 362 c-9 -4 -14 5 -8 7 q8 1 8 -7 M494 352 c-8 -4 -15 5 -9 7 q9 1 9 -7', pink, 2.6);
  c.globalCompositeOperation = 'destination-out';
  c.fillStyle = grain(c);
  c.fillRect(408, 201, 1110, 305);
  return board;
}
