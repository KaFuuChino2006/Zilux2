/*
Created by Tonny Espeset, 2026
https://www.shadertoy.com/view/7Xy3WW
Diamond Dust Mk II
Feel free to use this code, but please keep this credit and link.
https://www.shadertoy.com/user/Espeset

Zilux2 adaptation of Common, Buffers A–D and Image. Dynamic lyric cues,
word distance fields and vortices replace the original English text loop.
*/
const float FLOW_HOLD=10.,FLOW_MORPH=10.;
uniform float FLOW_SPEED,COLOR_FADE,RELEASE,swirlAmount;
uniform int flowMode;
const float SLOW=.018;
const float PI=3.14159265;
const float TAU=PI*2.;
#define NO_UNROLL min(iFrame,0)
float viewScale(sampler2D a){
    float count=texelFetch(a,ivec2(0),0).a*1e5;
    return count<30.||count>100.?1.:count<60.?.75:count<90.?.5:.35;
}
vec2 viewEdge(float s,vec2 res){return ceil(s*res*.5)*2.;}
vec4 viewOf(sampler2D a,vec2 res){
    float s=viewScale(a);
    return vec4(s,s<1.?(viewEdge(s,res)-1.)/res:vec2(1e9),log2(s));
}
vec4 viewLod(sampler2D b,vec2 uv,float lod,vec4 view){return textureLod(b,min(uv*view.x,view.yz),lod+view.w);}
uniform vec3 EYE;
uniform mat3 basis;
#define CAM_RIGHT basis[0]
#define CAM_UP basis[1]
#define CAM_FORWARD basis[2]
const float CAM_ZOOM=2.41421342;
const float SHEET_Y=.04;
const vec2 FLOW_RIGHT=vec2(.83682,.54745);
const vec2 FLOW_AWAY=vec2(-.54686,.83723);
const vec2 FLOW_CENTER=vec2(.24,-.55);
const float CAP_HEIGHT=.59375;
// 3D lyric layer (follow camera): layout coordinates are laid onto the pigment
// sheet through a fixed reference camera, then viewed by the live camera.
uniform int glyph3D;
uniform mat3 glyphBasis;
uniform vec3 glyphEye;
// World sheet point -> layout coordinate, inverse of laying layout onto the sheet.
vec2 layoutPoint(vec2 q){
    vec3 v=vec3(q.x,SHEET_Y,q.y)-glyphEye;
    return vec2(dot(v,glyphBasis[0]),dot(v,glyphBasis[1]))*CAM_ZOOM/max(.0001,dot(v,glyphBasis[2]));
}
uniform vec3 WORD_COLORS[5];
float quintic(float x){
    x=clamp(x,0.,1.);
    return x*x*x*(x*(x*6.-15.)+10.);
}
uint hashU(uint v){
    v^=0xa3c59ac3u;v*=0x9e3779b9u;
    v^=v>>16u;v*=0x9e3779b9u;
    v^=v>>16u;v*=0x9e3779b9u;
    return v;
}
float hash1(uint v){return float(hashU(v))*(1./4294967296.);}
uint hashCell(ivec2 c,uint salt){return hashU(uint(c.x)*0x8da6b343u^uint(c.y)*0xd8163841u^salt);}
vec2 screenPos(vec2 fragCoord,vec2 res){return (2.*fragCoord-res)/res.y;}
vec2 screenUv(vec2 s,vec2 res){return (s*res.y+res)*.5/res;}
vec3 viewRay(vec2 s){return normalize(CAM_RIGHT*s.x+CAM_UP*s.y+CAM_FORWARD*CAM_ZOOM);}
vec2 sheetPoint(vec2 s){
    vec3 d=viewRay(s);
    return (EYE+d*((SHEET_Y-EYE.y)/d.y)).xz;
}
vec2 sheetScreen(vec2 q){
    vec3 v=vec3(q.x,SHEET_Y,q.y)-EYE;
    return vec2(dot(v,CAM_RIGHT),dot(v,CAM_UP))*CAM_ZOOM/dot(v,CAM_FORWARD);
}
float blurRadius(float lens){return clamp(abs(lens),.0001,.12)*.3;}
float dofWeight(float centerBlur,float centerLens,float blur,float lens){
    float weight=lens<centerLens?blur*41.:1.;
    if(!(centerBlur>blur+.00627451))weight=1.;
    return clamp(weight,0.,1.);
}

// Per-word origin, cell size and extent. Times carry onset, release, palette and reveal duration.
uniform int wordCount;
uniform vec4 words[24],wordTimes[24];
uniform float lyricDelta;
vec3 wordColor(int w){return WORD_COLORS[int(wordTimes[w].z)];}
float wordInk(sampler2D font,int w,vec2 local){
    vec2 pixel=vec2(64.+local.x*96.,192.-local.y*96.);
    if(any(lessThan(pixel,vec2(.5)))||pixel.x>=words[w].w*96.+128.||pixel.y>=255.5)return 1.;
    return textureLod(font,(pixel+vec2(0.,256.*float(w)))/vec2(textureSize(font,0)),0.).r;
}
float released(vec2 local,float progress){
    vec2 uv=local*vec2(.133,.71);
    float field=clamp(.5+.22*sin(uv.x*17.+uv.y*3.)+.18*sin(uv.x*47.-uv.y*11.)+.1*sin(uv.y*29.+uv.x*7.),0.,1.);
    float threshold=.22+.56*field;
    return smoothstep(threshold-.22,threshold+.22,progress);
}
vec2 wave(vec2 p,vec2 k,float a,float phase){return a*cos(dot(k,p)+phase)*vec2(k.y,-k.x);}
const vec2 PRESET_DRIFT[4]=vec2[4](vec2(0.,.13),vec2(.12,0.),vec2(0.,-.12),vec2(.03,.02));
const vec4 PRESET_WAVE[12]=vec4[12](vec4(2.1,.3,.045,.21),vec4(-.9,1.5,.05,-.17),vec4(.4,2.4,.05,.19),vec4(1.3,-.8,.04,-.23),vec4(1.9,-.4,.05,-.2),vec4(.8,1.6,.045,.16),vec4(1.2,.7,.09,.13),vec4(-.6,1.3,.085,-.11),vec4(1.5,-1.1,.06,.17),vec4(4.3,1.9,.009,.31),vec4(-2.2,4.1,.009,-.27),vec4(3.1,-3.6,.007,.23));
const float PRESET_PHASE[12]=float[12](0.,1.,2.,0.,3.,0.,0.,2.,4.,0.,1.3,2.7);
vec2 flowCoordinates(vec2 q){return vec2(dot(q-FLOW_CENTER,FLOW_RIGHT),dot(q-FLOW_CENTER,FLOW_AWAY));}
vec2 worldFlow(vec2 v){return FLOW_SPEED*(v.x*FLOW_RIGHT+v.y*FLOW_AWAY);}
vec2 baseFlow(vec2 p,float t){
    float span=FLOW_HOLD+FLOW_MORPH,c=mod(t,4.*span),i=floor(c/span),m=quintic((c-i*span-FLOW_HOLD)/FLOW_MORPH);
    int now=int(i),next=(now+1)%4,a=now==3?3:2,waves=3+a+(m>0.?(next==3?3:2):0);
    if(flowMode>0){now=flowMode-1;m=0.;a=now==3?3:2;waves=3+a;}
    vec2 v=(1.-m)*PRESET_DRIFT[now]+m*PRESET_DRIFT[next];
    for(int k=0;k<waves;k++){
        int j=k<3?9+k:(k<3+a?2*now+k-3:2*next+k-3-a);
        vec4 w=PRESET_WAVE[j];
        v+=(k<3?1.:(k<3+a?1.-m:m))*wave(p,w.xy,w.z,PRESET_PHASE[j]+w.w*t);
    }
    return v;
}
vec2 swirlFlow(vec2 p,float t,vec4 swirl){
    float u=(t-swirl.w)/1.8,r=abs(swirl.z);
    if(u<=0.||u>=1.)return vec2(0.);
    vec2 d=p-swirl.xy;
    float rise=sin(PI*u);
    return .16*swirlAmount*sign(swirl.z)*rise*rise*exp(-dot(d,d)/(r*r))*vec2(-d.y,d.x)/r;
}
// Backtracing runs from now to the oldest flake's birth. Walk the sorted
// history backwards once, evaluating only vortices alive at each substep.
uniform vec4 vortices[96];
uniform int vortexCount;
vec2 sheetFlow(vec2 q,float t,inout ivec2 rangeAtTime){
    vec2 p=flowCoordinates(q),v=baseFlow(p,t);
    while(rangeAtTime.x>0 && vortices[rangeAtTime.x-1].w>t-1.8)rangeAtTime.x--;
    while(rangeAtTime.y>rangeAtTime.x && vortices[rangeAtTime.y-1].w>=t)rangeAtTime.y--;
    for(int i=rangeAtTime.x;i<rangeAtTime.y;i++)v+=swirlFlow(p,t,vortices[i]);
    return worldFlow(v);
}
