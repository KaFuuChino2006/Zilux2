import { saturate, type Score, type View } from './pmvScore';

export const smooth = (x: number) => { const t = saturate(x); return t*t*(3-2*t); };
export const fract = (x: number) => x-Math.floor(x);
export const noise = (i: number) => fract(Math.sin(i*127.1 + 311.7)*43758.5453);
export const H = 900;
export type Pen = CanvasRenderingContext2D;

// Height in the camera's coordinate system, from the horizon up to the sun.
// The near set, distant sky and water all use the same optical centre.
const shots: Record<View, [number, number, number, number, number]> = {
  // horizon, focal x, focal y, disc radius, roll
  bridge:   [636, .723, 506,  96, -.025],
  crossing: [724, .670, 556, 166, -.089],
  cabin:    [625, .310, 450,  68,  .012],
  tide:     [575, .704, 435, 233,  .008],
  flight:   [980, .704, 676,  78, -.147],
  express:  [706, .740, 505, 118,  .062],
  orbit:    [970, .548, 436, 323, -.168],
  city:     [780, .716, 370, 206, -.045],
};

export function camera(score: Score, ms: number, w: number, quiet: boolean) {
  const index = score.index(ms);
  const cue = score.shots[index];
  const {view, energy, cameraIn, cameraOut, seed, side} = cue;
  const span = cameraOut-cameraIn;
  const t = quiet ? .5 : saturate((ms-cameraIn)/span);
  const age = Math.max(0,ms-cameraIn);
  const lead = quiet || cameraIn === score.shots[0].start ? 0 :
    (1-saturate(age/Math.min(560,span*.4,score.step*1.04)))**4;
  const next = score.shots[index+1];
  const leave = !quiet && next && next.cameraIn !== cameraIn ?
    (1-saturate((cameraOut-ms)/Math.min(310,span*.23,score.step*.6)))**3 : 0;
  const beat = quiet ? 0 : Math.exp(-score.phase(ms)*7)*energy;
  const time = quiet ? cameraIn*.001 : ms*.001;
  const [horizon,x,sy,r,tilt] = shots[view];
  const scale = Math.min(1, w/920);
  const sx = w*x;
  const radius = r * Math.sqrt(scale);
  const planet = view === 'tide' || view === 'orbit' || view === 'city';
  const impact = cue.cut === 'rush';
  const roll = quiet ? 0 : tilt * (.82 - t*.54) + (seed%2 ? 1 : -1)*(.027*(t-.5) + lead*(impact ? .17 : .039));
  const zoom = 1 + (quiet ? 0 :
    .128*(seed%3 ? t : 1-t) + beat*.012 + lead*(impact ? .52 : .14) + leave*(next?.cut === 'rush' ? .31 : .07));
  const pan = quiet ? 0 : ((.5-t)*.087 + (seed%2 ? lead : -lead)*.09)*Math.min(1500,w);
  const drift = quiet ? 0 : Math.sin(time*.66+seed)*6;
  return {
    w, cue, time, ms, t, age, zoom, roll, lead, leave, pan, drift, beat, planet,
    side, horizon, sx, sy, radius, scale, quiet, next, night: cue.night,
    travel: time * (view === 'cabin' ? 2.25 : view === 'flight' ? .38 : 1),
  };
}

export type Frame = ReturnType<typeof camera>;

export function world(g: Pen, f: Frame) {
  g.translate(f.w/2,H/2);
  g.scale(f.side,1);
  g.rotate(f.roll);
  g.scale(f.zoom,f.zoom);
  g.translate(-f.w/2+f.pan,-H/2+f.drift);
}
