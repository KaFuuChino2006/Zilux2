// how strongly the ink wells keep feeding color into the flow
uniform float WELL_INK;
// Wall time per rendered frame normalized to the selected frame budget.
// Intentional frame pacing and audio rate changes are not GPU overload.
uniform float frameCost;
uniform mat3 prevBasis;
uniform vec3 prevEye;
// brightness fresh word pigment settles to after its first glow
const float WORD_GLOW=.3;

const vec3 DEEP=vec3(.025,.035,.06);
// greens, teal, gold and a pale sheen
const vec3 PAINTS[6]=vec3[6](vec3(.12,.3,.1),vec3(.05,.24,.2),vec3(.26,.3,.1),vec3(.32,.2,.06),vec3(.1,.28,.14),vec3(.26,.32,.24));
float lattice(ivec2 p){return float(hashCell(p+32768,0u))*(1./4294967296.);}
// value noise with its slope
vec3 noiseSlope(vec2 p){
    ivec2 i=ivec2(floor(p));
    vec2 f=fract(p),u=f*f*(3.-2.*f),du=6.*f*(1.-f);
    float a=lattice(i),b=lattice(i+ivec2(1,0)),c=lattice(i+ivec2(0,1)),d=lattice(i+ivec2(1));
    return vec3(a+(b-a)*u.x+(c-a)*u.y+(a-b-c+d)*u.x*u.y,du*(vec2(b-a,c-a)+(a-b-c+d)*u.yx));
}
// the multicolor whirlpool the pigment opens with: streams of paint wound along the level lines of a slow noise, softly marbled, with copper streaks, blue edges and a per-texel speckle
vec3 opening(vec2 q){
    vec2 p=q*.7;
    for(int i=NO_UNROLL;i<8;i++){
        vec3 n=noiseSlope(p+vec2(3.1,8.3));
        p+=.2*vec2(n.z,-n.y)/max(.35,length(n.yz));
    }
    // six soft noises: paint hue, the two scales of the stream mask, the stripes, brightness and the copper streaks
    const float NOISE_SCALE[6]=float[6](.9,.55,1.6,1.3,2.4,.8),NOISE_SHIFT[6]=float[6](23.1,11.7,2.9,4.7,7.7,31.7);
    float n[6];
    for(int i=NO_UNROLL;i<6;i++)n[i]=noiseSlope(p*NOISE_SCALE[i]+NOISE_SHIFT[i]).x;
    float hue=n[0]*6.,stream=smoothstep(.56,.78,n[1]*.8+n[2]*.2);
    float layer=p.y*7.+n[3]*4.,stripe=smoothstep(.15,.5,fract(layer))*smoothstep(1.,.65,fract(layer));
    int k=int(floor(hue));
    vec3 color=mix(PAINTS[k%6],PAINTS[(k+1)%6],smoothstep(.3,.7,fract(hue)))*(.6+.9*n[4]);
    color=mix(color,vec3(.34,.11,.04),stripe*smoothstep(.6,.76,n[5]))*stream*(.65+.35*stripe);
    color+=vec3(.02,.04,.18)*smoothstep(0.,.04,stream)*smoothstep(.1,.04,stream);
    uint cell=hashCell(ivec2(floor(q*80.))+4096,0u);
    return DEEP+color*(.75+.5*vec3(hash1(cell),hash1(cell^1u),hash1(cell^2u)));
}
// Catmull-Rom from nine bilinear taps, clamped to the nearest texels so it cannot ring; plain bilinear would smear the letters within a second
vec4 sharpSample(vec2 uv,vec2 res){
    vec2 p=uv*res-.5,f=fract(p),base=floor(p)+.5;
    vec2 w0=f*(-.5+f*(1.-.5*f)),w1=1.+f*f*(-2.5+1.5*f),w2=f*(.5+f*(2.-1.5*f)),w3=f*f*(-.5+.5*f),w12=w1+w2;
    vec2 t0=(base-1.)/res,t3=(base+2.)/res,t12=(base+w2/w12)/res;
    vec4 value=(texture(iChannel0,vec2(t0.x,t0.y))*w0.x+texture(iChannel0,vec2(t12.x,t0.y))*w12.x+texture(iChannel0,vec2(t3.x,t0.y))*w3.x)*w0.y;
    value+=(texture(iChannel0,vec2(t0.x,t12.y))*w0.x+texture(iChannel0,vec2(t12.x,t12.y))*w12.x+texture(iChannel0,vec2(t3.x,t12.y))*w3.x)*w12.y;
    value+=(texture(iChannel0,vec2(t0.x,t3.y))*w0.x+texture(iChannel0,vec2(t12.x,t3.y))*w12.x+texture(iChannel0,vec2(t3.x,t3.y))*w3.x)*w3.y;
    ivec2 c=ivec2(floor(p));
    vec4 a=texelFetch(iChannel0,c,0),b=texelFetch(iChannel0,c+ivec2(1,0),0),d=texelFetch(iChannel0,c+ivec2(0,1),0),e=texelFetch(iChannel0,c+ivec2(1),0);
    return clamp(value,min(min(a,b),min(d,e)),max(max(a,b),max(d,e)));
}
// the corner texel's alpha: the net count of slow frames plus the frame time smoothed over about four frames
float nextCount(float state){
    float x=state*1e5,count=floor(x),frame=max(fract(x)-.25,0.)*.2;
    if(x>100.){count=0.;frame=0.;}
    // a stall counts as one slow frame
    frame=mix(frame,min(frameCost,.05),.25);
    // a slow frame adds its length in 60ths of a second, a fast one takes one off; every 30 make the view smaller for good
    count=iTime<.5?0.:min(max(count+(frame>SLOW?floor(60.*min(frameCost,.05)+.5):-1.),30.*floor(count/30.)),90.);
    return (count+.25+5.*frame)*1e-5;
}
void fluid(out vec4 fragColor,in vec2 fragCoord){
    vec2 res=iResolution.xy,s=screenPos(fragCoord,res),q=sheetPoint(s);
    float t=iTime,dt=clamp(iTimeDelta,0.,.05);
    
    ivec2 swirls=ivec2(vortexCount);
    // one midpoint step back along the flow to where this texel's colour was a frame ago
    vec2 from=q;
    for(int k=NO_UNROLL;k<2;k++)from=q-(k==0?.5:1.)*dt*sheetFlow(from,t,swirls);
    // Reproject the previous fluid surface when the camera moves.
    vec3 v=vec3(from.x,SHEET_Y,from.y)-prevEye;
    vec3 localRay=v*prevBasis;
    vec2 uv=screenUv(localRay.xy*CAM_ZOOM/max(.001,localRay.z),res);
    // Shadertoy clears the buffers on a resize, so an empty texel starts over from the opening, like the first frame
    bool start=iFrame==0||texelFetch(iChannel0,ivec2(fragCoord),0)==vec4(0.);
    vec4 last;
    if(!start&&localRay.z>0.&&all(greaterThan(uv,vec2(0.)))&&all(lessThan(uv,vec2(1.))))last=sharpSample(uv,res);
    // colour from outside the view is more of the opening, drifting in
    else last=vec4(opening(start?q:from-vec2(.031,.019)*t),0.);
    if(start){
        fragColor=last;
        return;
    }
    vec3 excess=last.rgb-DEEP;
    float peak=max(excess.r,max(excess.g,excess.b));
    if(peak>WORD_GLOW)excess*=max(exp(-dt/1.5),WORD_GLOW/peak);
    vec3 color=DEEP+excess*exp(-3.*dt/COLOR_FADE);
    float fresh=last.a*exp(-dt/1.2);
    // ink wells on a 1.2 grid, three in five of them live, each pulsing and changing paint every 47 s
    // The centre is at least .2 * 1.2 = .24 from each cell boundary.
    // Even the largest well (.22) is entirely contained in its own cell.
    ivec2 c=ivec2(floor(q/1.2));
    uint h=hashCell(c+4096,0u);
    if(WELL_INK>0. && hash1(h)<=.6){
        vec2 well=(vec2(c)+.2+.6*vec2(hash1(h^1u),hash1(h^2u)))*1.2;
        float radius=mix(.1,.22,hash1(h^3u)),d=distance(q,well);
        if(d<=radius){
            vec3 ink=.8*PAINTS[int(hashU(h^uint(floor(t/47.+hash1(h^4u))))%6u)];
            float pulse=.6+.4*sin(.3*t+6.3*hash1(h^5u));
            color=mix(color,ink,(1.-exp(-2.5*WELL_INK*pulse*dt))*smoothstep(radius,.3*radius,d));
        }
    }
    // word pigment lands where the lettering dissolves this frame; alpha marks it as fresh
    for(int i=NO_UNROLL;i<wordCount;i++){
        int w=i;
        float release=wordTimes[i].y;
        float now=clamp((t-release)/RELEASE,0.,1.),before=clamp((t-lyricDelta-release)/RELEASE,0.,1.);
        if(now<=before)continue;
        // In 3D mode the pigment lands where the glyph is painted on the sheet.
        vec2 local=((glyph3D!=0?layoutPoint(q):s)-words[i].xy)/words[i].z;
        if(local.x<-.2||local.x>words[i].w+.2||local.y<-.32||local.y>.9)continue;
        float ink=smoothstep(.535,.495,wordInk(iChannel1,w,local));
        float amount=1.-exp(-2.4*max(0.,released(local,now)-released(local,before))*ink);
        color=mix(color,.9*wordColor(w),amount);
        fresh=1.-(1.-fresh)*(1.-amount);
    }
    fragColor=vec4(color,fresh);
}
void mainImage(out vec4 fragColor,in vec2 fragCoord){
    fluid(fragColor,fragCoord);
    // the corner keeps the frame-time count in place of fresh pigment
    if(max(fragCoord.x,fragCoord.y)<1.)fragColor.a=nextCount(texelFetch(iChannel0,ivec2(0),0).a);
}
