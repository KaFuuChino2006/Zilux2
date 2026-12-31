#version 300 es
precision highp float;
uniform vec2 resolution;
uniform vec4 camera; // width, horizon, zoom, roll
uniform vec4 pan;    // x, y, direction, sky seed
uniform vec4 sun;    // x, y, radius, planet
uniform vec4 light;  // time, nightfall, pulse, orbit
uniform vec3 wipe;   // shutter position, slope, panel offset
uniform float flight;
uniform sampler2D field;
out vec4 color;

float sat(float x) { return clamp(x,0.,1.); }
mat2 spin(float a) { float c=cos(a),s=sin(a); return mat2(c,s,-s,c); }
float n(vec2 p) {
  vec2 u=fract(p);
  return texture(field,(floor(p)+.5+u*u*(3.-2.*u))/256.).r;
}
float fbm(vec2 p) {
  mat2 m=mat2(1.76,1.06,-1.06,1.76);
  float f=.50*n(p);
  p=m*p+3.2; f+=.25*n(p);
  p=m*p+3.2; f+=.13*n(p);
  p=m*p+3.2; f+=.07*n(p);
  p=m*p+3.2; f+=.035*n(p);
  return f+.018*n(m*p);
}
float stars(vec2 p, float time) {
  vec4 k=texture(field,(floor(p)+.5)/256.);
  vec2 d=fract(p)-.1-k.rg*.8;
  return smoothstep(.78,1.,k.b)*exp(-dot(d,d)*(95.+900.*k.r))*(.64+.36*sin(37.*k.g+time*1.9));
}

// Shaded crescent with a backlit atmosphere and a tilted, granular ring plane.
vec3 globe(vec3 sky, vec2 q, float time, float night, float orbit) {
  float d=length(q);
  vec2 ring=spin(.32+.1*cos(pan.w))*q;
  float a=length(ring*vec2(1.,5.3));
  float band=smoothstep(1.17,1.33,a)*(1.-smoothstep(1.65,2.35,a));
  float dust=n(vec2(113.*a,3.))*.7+n(vec2(410.*a,1.))*.24;
  float ringLight=band*(.12+dust*dust)+exp(-abs(a-1.18)*240.)*.74+exp(-abs(a-2.23)*126.)*.48;
  vec3 rim=mix(vec3(1.,.49,.22),vec3(.31,.82,1.),night);
  vec3 cloud=mix(vec3(.91,.27,.27),vec3(.15,.43,.97),night);
  float edge=abs(1.-d);
  vec3 c=sky;
  if(d<1.015) {
    float z=sqrt(max(0.,1.-d*d));
    vec3 norm=vec3(q,z);
    float l=dot(norm,normalize(vec3(-.68,-.55,-.55)));
    vec2 uv=spin(.31)*(q+vec2(z*.33,z*.19));
    float storm=fbm(uv*vec2(4.,7.)+time*.002);
    float air=fbm(uv*vec2(4.,20.)+storm*.93);
    vec3 body=mix(sky*.38,vec3(.025,.039,.16),.5);
    body+=cloud*(.35+air*.85)*pow(max(0.,l+.14),1.25);
    body+=rim*pow(sat(l+.15),3.)*(.65+.9*storm);
    body+=cloud*smoothstep(.48,.75,air)*(.055+.32*sat(l+.36));
    body+=rim*.49*pow(1.-z,3.);
    body+=vec3(.78,.29,.4)*pow(sat(q.y),2.)*.39;
    c=mix(c,body,1.-smoothstep(.994,1.004,d));
  }
  c+=rim*(.19*exp(-edge*15.)+.78*exp(-edge*163.))*(1.+orbit*.8);
  if (d>.999 || ring.y>0.) {
    c+=mix(vec3(1.,.61,.48),vec3(.52,.78,1.),night)*ringLight*(.43+.43*night+.34*orbit);
  }
  float glint=length(q-vec2(-.84,-.54));
  c+=vec3(1.,.73,.47)*(.027/(glint+.017)+.49*exp(-abs(q.y+.54)*420.-glint*3.));
  return c;
}

// Cloud banks are evaluated in world space, including their reflection.
vec3 daylight(vec2 p, float time, float night, float orbit) {
  vec2 q=(p-sun.xy)/900.;
  float h=(camera.y-p.y)/900.;
  vec2 uv=vec2((p.x-camera.x*.5)/900.,h);
  float r=sun.z/900., d=length(q);
  vec3 high=mix(vec3(.024,.071,.21),vec3(.006,.012,.081),night);
  vec3 mid=mix(vec3(.35,.266,.54),vec3(.065,.145,.42),night);
  vec3 low=mix(vec3(.98,.342,.298),vec3(.45,.213,.56),night);
  vec3 edge=mix(vec3(1.,.788,.442),vec3(.97,.473,.52),night);
  high=mix(high,vec3(.016,.086,.31),flight);
  mid=mix(mid,vec3(.07,.49,.77),flight);
  low=mix(low,vec3(.39,.76,.93),flight);
  edge=mix(edge,vec3(.93,.97,1.),flight);
  vec3 c=mix(edge,low,smoothstep(-.015,.146,h));
  c=mix(c,mid,smoothstep(.04,.38,h));
  c=mix(c,high,smoothstep(.23,.74,h));
  vec2 sky=uv+vec2(pan.w,0.);
  float axis=uv.y-.26*uv.x-.5;
  float detail=fbm(sky*vec2(3.,6.)+time*.002);
  float haze=exp(-abs(axis+(detail-.5)*.46)*6.);
  c+=mix(vec3(.12,.115,.25),vec3(.12,.24,.54),night)*haze*pow(detail*1.55,3.);
  c+=vec3(.37,.16,.39)*night*exp(-abs(axis+.08)*6.)*detail;
  float pin=stars(sky*45.,time)+.62*stars(sky*99.,time);
  c+=vec3(.8,.87,1.)*pin*(.32+.8*night+haze)*smoothstep(.12,.48,h);

  vec3 fire=mix(mix(vec3(1.,.48,.13),vec3(.97,.35,.34),night),vec3(.58,.83,1.),flight);
  if(sun.w>.5) {
    c=globe(c,q/r,time,night,orbit);
  } else {
    float spread=exp(-d*3.8);
    c+=fire*(spread*.55+.092/(.06+d));
    c+=vec3(1.,.95,.71)*(1.-smoothstep(r-.001,r+.001,d))*(1.+light.z*.12);
    c+=fire*.45*exp(-abs(d-r)*29.);
  }

  vec2 p0=vec2(uv.x+time*.006+pan.w,uv.y);
  // Perspective stretches the thin cirrus close to the horizon.
  float stratus=fbm(p0*vec2(2.,31.)+detail*.76);
  float amount=smoothstep(.51,.76,stratus)*(1.-smoothstep(.28,.83,h));
  c=mix(c,mix(low,edge,sat(1.12-d*2.4)),amount*(.55-orbit*.32));
  vec2 cp=p0*vec2(2.9,4.9)+vec2(0.,time*.003);
  float f=fbm(cp+detail*.72);
  float bank=.103+.31*smoothstep(.15,.93,abs(q.x))+.21*(detail-.52);
  float density=f-.56 + clamp((bank-h)*.9,-.15,.27)-.041*orbit+.079*flight;
  density-=.18*exp(-d*5.);
  float cover=smoothstep(-.016,.012,density)*smoothstep(.008,.079,h);
  vec3 shade=mix(vec3(.125,.116,.32),vec3(.027,.04,.17),night);
  shade=mix(shade,vec3(.52,.68,.94),flight);
  shade=mix(shade,low,.75*exp(-h*6.));
  float facing=exp(-abs(density)*20.);
  vec3 vapour=mix(shade,mid,.28+detail*.33);
  vapour+=fire*(.87-.55*night)*(facing+.38*stratus)*exp(-d*1.72);
  vapour+=edge*.55*exp(-abs(density-.019)*92.-d*1.5);
  vapour+=vec3(.35,.21,.45)*smoothstep(.60,.68,stratus)*.26;
  c=mix(c,vapour,cover*(1.-orbit*.44));
  c+=fire*.12*exp(-abs(density)*35.-d*1.4);
  c+=edge*.38*exp(-h*32.);
  if(sun.w<.5) c+=vec3(1.,.59,.26)*exp(-abs(q.y)*91.-abs(q.x)*3.)*.32;
  return c;
}

void main() {
  vec2 uv=gl_FragCoord.xy/resolution;
  uv.y=1.-uv.y;
  vec2 size=vec2(camera.x,900.);
  if(uv.x*size.x>wipe.x+wipe.y*(.5-uv.y)+wipe.z*(floor(3.*uv.y)-1.)) discard;
  vec2 p=spin(-camera.w)*((uv-.5)*size*vec2(pan.z,1.))/camera.z+size*.5-pan.xy;
  float time=light.x, night=light.y;
  float depth=(p.y-camera.y)/900.;
  vec3 c;
  if(depth>0.) {
    float z=1./(.085+depth);
    vec2 plane=vec2((p.x-sun.x)*.004*z,17.*z);
    float wave=n(plane+vec2(time*.14,-time*1.1))+.53*n(plane*2.72+time*.64)-.765;
    vec2 mirrored=p+vec2(wave*24.,-depth*1800.+wave*(48.+370.*depth));
    mirrored.y=min(mirrored.y,camera.y-1.);
    vec3 refl=daylight(mirrored,time,night,light.w);
    float ray=abs((p.x-sun.x)/900.+wave*.24);
    float lights=smoothstep(.39,.64,wave+.33*exp(-ray*12.));
    c=mix(vec3(.018,.049,.16),refl,.69-.54*smoothstep(0.,.48,depth)+.19*wave);
    c+=mix(vec3(1.,.63,.29),vec3(.37,.78,1.),night)*lights*(.19+1.9*exp(-ray*11.));
    c+=vec3(.27,.34,.57)*smoothstep(.27,.36,wave)*.31;
    c+=vec3(.97,.46,.22)*exp(-depth*83.)*.38;
  } else {
    c=daylight(p,time,night,light.w);
  }
  float lens=dot(uv-.5,uv-.5);
  c*=1.-.85*lens;
  float grain=texture(field,gl_FragCoord.xy/256.).g-.5;
  color=vec4(c+grain*.032,1.);
}
