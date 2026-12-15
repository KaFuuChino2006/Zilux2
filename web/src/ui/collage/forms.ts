// A paper cut is a closed outline on a 1000 × 640 design grid. Coordinates may
// bleed past the trim. Keeping the paths separate lets each piece land on its own beat.
type Cut = (path:number[], swatch:number, stroke:number)=>void;
const tau=2*Math.PI;
export function cutPaper(id:number,density:number,emit:Cut) {
  let serial=0;
  const put=(path:number[],line=0,color=serial%4)=>{emit(path,color,line);serial++;};
  const box=(x:number,y:number,w:number,h:number,slant=0,line=0,color?:number)=>
    put([x,y,x+w,y,x+w+slant,y+h,x+slant,y+h],line,color);
  const oval=(x:number,y:number,rx:number,ry=rx,line=0,sides=48,phase=0,inner=1)=>{
    const points=[];
    for(let i=0;i<sides;i++){
      const a=phase+tau*i/sides,r=i%2?inner:1;
      points.push(x+Math.cos(a)*rx*r,y+Math.sin(a)*ry*r);
    }
    put(points,line);
  };
  function repeat(n:number,draw:(i:number,t:number)=>void){
    for(let i=0;i<n;i++)draw(i,i/Math.max(n-1,1));
  }
  const count=(n:number)=>Math.max(3,Math.round(n*density));
  function fan(n:number,start:number,range:number,reach:number,hub:number,cy=320){
    repeat(n,i=>{
      const a=start+range*i/n,b=a+range*.69/n;
      const r=reach*(.85+.15*Math.cos(i*2));
      put([500+hub*Math.cos(a),cy+hub*Math.sin(a),500+r*Math.cos(a),cy+r*Math.sin(a),
        500+r*Math.cos(b),cy+r*Math.sin(b),500+hub*Math.cos(b),cy+hub*Math.sin(b)]);
    });
  }
  const columns=(n:number,draw:(x:number,w:number,i:number,t:number)=>void)=>{
    const w=1040/n;repeat(n,(i,t)=>draw(-20+w*i,w,i,t));
  };
  function brackets(w:number,h:number,arm:number){
    for(const sx of [-1,1])for(const sy of [-1,1]){
      const x=500+w*sx,y=320+h*sy;
      put([x,y,x-sx*arm,y,x-sx*arm,y-sy*9,x-sx*9,y-sy*9,x-sx*9,y-sy*arm,x,y-sy*arm]);
    }
  }
  const grid=(nx:number,ny:number,pad:number)=>{
    columns(nx,(x,w,i)=>repeat(ny,j=>box(x+pad,j*660/ny-10+pad,w-2*pad,660/ny-2*pad,0,0,(i+3*j)%4)));
  };
  switch(id){
    case 0: columns(2,(x,w)=>box(x,-30,w-2,700));break;
    case 1: grid(2,2,7);break;
    case 2: columns(3,(x,w)=>box(x,-10,w-8,680));break;
    case 3: repeat(3,i=>box(-10,i*215,1020,208));break;
    case 4: grid(4,3,2);break;
    case 5: put([-10,-10,630,-10,-10,440]);put([1010,650,350,650,1010,240]);break;
    case 6: box(-320,-10,1060,660,-480);box(755,-10,900,660,-480);break;
    case 7: box(211,-5,120,660);box(0,410,1010,58);break;
    case 8: box(-10,144,513,520);box(508,-10,480,436);break;
    case 9: columns(6,(x,w,i)=>box(x,500-68*i,w-3,510));break;
    case 10: columns(count(9),(x,w)=>box(x,-10,w*.6,660));break;
    case 11: for(const x of [-40,760])for(const y of [-60,455])box(x,y,280,245);break;
    case 12: repeat(count(20),(i,t)=>box(170*Math.sin(i),t*600,920,16));break;
    case 13: box(-40,176,1080,244);break;
    case 14: box(-20,388,1040,310);box(0,374,1000,4);oval(750,374,97,97,3);break;
    case 15: columns(8,(x,w)=>put([x,670,x+w*.88,670,508+(x-500)*.09,187]));break;
    case 16: columns(count(18),(x,w)=>box(x,0,w+1,640));break;
    case 17: box(-30,80,1060,110);box(-30,465,1060,110);break;
    case 18: put([-30,376,1040,12,1040,231,-30,616]);break;
    case 19: for(const x of [50,87,894,937])box(x,0,12,640);break;
    case 20: repeat(count(14),(i,t)=>box(0,t*630,1040,70+i));break;
    case 21: repeat(6,i=>box(i*72,84+i*89,1040,82,-75));break;
    case 22: box(86,74,828,492,0,34);break;
    case 23: for(const x of [90,550])box(x,60,360,520,0,13);break;
    case 24: oval(500,320,280,280,54);break;
    case 25: put([155,540,350,95,709,95,863,540],31);break;
    case 26: brackets(340,190,98);break;
    case 27: repeat(5,i=>box(50+44*i,40+28*i,900-88*i,560-56*i,0,10));break;
    case 28: brackets(280,94,94);break;
    case 29: oval(500,296,242);box(258,293,484,396);break;
    case 30: grid(5,3,14);break;
    case 31: oval(500,202,152);put([458,275,542,275,650,666,350,666]);break;
    case 32: box(142,46,686,535);box(182,110,600,14);box(182,498,280,6);break;
    case 33: repeat(6,i=>oval(240+i*113,320,194,250,0,4));break;
    case 34: box(295,45,654,550,-230);break;
    case 35: put([12,40,580,40,936,320,580,600,12,600,352,320]);break;
    case 36: oval(-20,95,374);oval(1050,583,412);break;
    case 37: put([0,640,407,52,1000,640]);put([240,640,701,-15,1015,640]);break;
    case 38: for(const s of [-1,1])box(446-330*s,-10,108,660,660*s);break;
    case 39: oval(500,645,438);break;
    case 40: repeat(5,i=>box(45+i*66,47+i*59,586,290,-36));break;
    case 41: put([0,80,440,320,0,560]);put([1000,80,560,320,1000,560]);break;
    case 42: box(180,360,640,2);break;
    case 43: repeat(count(32),i=>oval(i*383%1000,i*277%633,3+i%5,3+i%5,0,8,0,.28));break;
    case 44: repeat(count(13),i=>oval(750,420,75+52*i,40+28*i,2));break;
    case 45: columns(count(14),x=>box(x,0,1,640));repeat(10,i=>box(0,i*71,1000,1));break;
    case 46: box(75,0,3,640);box(126,0,1,640);box(0,492,1000,2);break;
    case 47: repeat(count(20),i=>oval(i*257%977,i*169%640,5+(i*19)%40));break;
    case 48: repeat(5,i=>oval(5,628,510+i*62,510+i*62,8));break;
    case 49: box(0,0,1000,640,0,0,4);break;
    case 50:case 51:case 52:case 53:case 54:case 55:case 56:{
      const ratio=[1.95,2.6,1.33,1,.75,.54,.82][id-50],h=Math.min(540,916/ratio),w=h*ratio;
      for(const x of id===56?[251,749]:[500])box(x-w/2,320-h/2,w,h,0,26);
      break;
    }
    case 57: repeat(count(12),i=>oval(i*303%1013,i*231%654,34+i*6,34+i*6,5));break;
    case 58: repeat(7,(i,t)=>oval(131+t*756,275+75*Math.cos(i*2),135));break;
    case 59: oval(386,240,158);oval(614,240,158);put([242,306,758,306,500,592]);break;
    case 60: repeat(9,i=>oval(i*367%1000,76+i*211%540,81,117,0,8,0,.23));break;
    case 61: repeat(7,(_,t)=>oval(500+370*Math.cos(t*Math.PI),510-363*Math.sin(t*Math.PI),66,119));break;
    case 62: columns(count(8),(x,w)=>oval(x+w/2,421,w*.62,107,6));break;
    case 63: repeat(9,i=>oval(330+42*i,320,140,239,11));break;
    case 64: oval(550,270,376);oval(550,270,110,110,16);break;
    case 65: fan(count(22),0,tau,530,150);break;
    case 66: fan(9,0,tau,590,93);break;
    case 67: repeat(4,i=>oval(460,320,276+77*i,64+41*i,26));break;
    case 68: columns(10,(x,w)=>oval(x+w/2,452,31,31,12));break;
    case 69: for(const y of [0,566]){box(0,y,1000,74);columns(18,x=>box(x,y+22,30,30,0,0,4));} break;
    case 70: for(const s of [-1,1])columns(7,x=>box(x-176*s,0,34,640,352*s));break;
    case 71: repeat(count(9),(_,t)=>box(0,t*608,1000,39,35));break;
    case 72: oval(500,320,431,170,7);oval(500,320,161,161,34);oval(500,320,74);break;
    case 73: repeat(7,i=>box(i%2?196:-32,40+i*84,853,62));break;
    case 74: put([0,0,660,0,0,599]);put([1000,640,1000,80,271,640]);break;
    case 75: columns(count(10),(x,w,i)=>repeat(6,j=>oval(x+w/2,55+105*j,9+3*((i+j)%7))));break;
    case 76: brackets(168,168,51);box(0,319,1000,2);box(499,0,2,640);break;
    case 77: fan(count(40),0,tau,271,180);break;
    case 78: columns(count(6),(x,w)=>put([x,180,x+w,320,x,460,x,408,x+w*.61,320,x,232]));break;
    case 79: columns(count(15),(x,w,i)=>box(x,510-i%5*52,w*.42,299));break;
    case 80: grid(3,3,24);brackets(148,99,48);break;
    case 81: box(76,317,848,6);for(const x of [76,924])oval(x,320,31,31,6);break;
    case 82: columns(count(17),(x,w,i)=>box(x,0,w*(i%2?.2:.86),640));break;
    case 83: columns(9,(x,w,i)=>box(x,80+109*(i%3),w,268));break;
    case 84: fan(count(32),Math.PI,Math.PI,790,122,718);break;
    case 85: brackets(378,224,79);brackets(321,167,34);oval(500,320,72,72,2);break;
    case 86:case 87:case 88:case 89:case 90:case 91:case 92:case 93:case 94:case 95:{
      const k=id-86;
      repeat(k===1?2:count(10+k), (_,t)=>{
        const x=30+t*940,y=320+Math.sin(t*tau)*85;
        switch(k){
          case 0: box(-120,45+t*543,1240,13,60);break;
          case 1: put([0,24+t*592,1000,234+t*172,1000,280+t*80,0,80+t*480]);break;
          case 2: box(x,80,18,480,80*Math.cos(t*tau));break;
          case 3: put([x,640,500+(x-500)*.08,184,x+31,640]);break;
          case 4: oval(x,y,42,33,7);break;
          case 5: for(const dy of [-88,88])box(x,y+dy,35,6);break;
          case 6: box(x-14,120,29,400,0,5);break;
          case 7: box(x,160+575*(t-.5)**2,21,490);break;
          case 8: for(const dy of [-1,1])oval(x,320+dy*(y-320),16);break;
          case 9: box(x-23,570-478*t,46,23,0,4);break;
        }
      });break;
    }
    case 96:case 106: columns(id===96?3:8,(x,w,i)=>put([x-w*.4,660,x+w*.45,52+i*113%289,x+w*1.5,660]));break;
    case 97:case 102:case 109: repeat(7,(i,t)=>box(60+320*(id===109?t:1-t),36+85*i,240+640*(id===109?1-t:t),78,id===102?74:0));break;
    case 98: grid(6,4,4);break;
    case 99: box(120,178,362,505);box(100,112,824,104);break;
    case 100:case 110: columns(id===100?2:5,(x,w,i)=>box(x+w*.18,i%2?83:134,w*.64,540));break;
    case 101: box(0,0,1000,274);box(0,368,1000,300);break;
    case 103: columns(7,(x,w)=>box(x,60,w*.47,595,-46));break;
    case 104: oval(500,320,401,345,136,6);break;
    case 105: columns(5,(x,w,i)=>box(x,119*i,w*.92,411,138));break;
    case 107: put([0,0,515,0,382,322,541,361,391,640,0,640]);put([1000,0,546,0,421,306,607,354,427,640,1000,640]);break;
    case 108: put([0,0,830,0,670,161,252,327,112,640,0,640]);break;
    case 111: columns(9,(x,w,i)=>box(x,460-i*24,w,445,125));break;
    case 112: box(212,0,286,388);box(590,251,184,438);break;
    case 113: box(90,0,820,106);for(const x of [104,852])box(x,100,44,540);break;
    case 114: fan(13,-2.54,1.94,490,132,600);break;
    case 115: fan(17,-Math.PI,Math.PI,393,279,395);put([509,400,139,68,456,411]);break;
    case 116: box(178,104,644,432);box(265,458,117,6);break;
    case 117: repeat(4,i=>box(72,378+i*38,855-i*134,4));break;
    case 118: for(const x of [0,912])box(x,0,88,640);break;
    case 119: repeat(4,i=>box(140+i*62,58+i*48,542,371,28));break;
    case 120: fan(12,0,tau,740,29);oval(500,320,184,184,0,12,0,.4);break;
    default: throw new RangeError('Unknown paper composition '+id);
  }
}
