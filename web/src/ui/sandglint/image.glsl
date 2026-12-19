uniform int flyingMask;
uniform float bloomAmount,filmGrain,brightness,sceneTint;


// chromatic aberration: red and blue smeared radially in opposite directions, 18 taps each
vec4 chromatic(vec2 uv,vec4 view){
    vec2 towardCenter=vec2(.5)-uv;
    vec4 result=viewLod(iChannel0,uv,0.,view);
    float red=0.,blue=0.;
    // the taps are a fraction of a pixel apart, so each bilinear fetch between two of them stands for both
    for(int index=NO_UNROLL;index<9;index++){
        float displacement=(float(index)*2.+.5)*.000235294122;
        red+=viewLod(iChannel0,uv-towardCenter*displacement,0.,view).r;
        blue+=viewLod(iChannel0,uv+towardCenter*displacement,0.,view).b;
    }
    result.r=red/9.;
    result.b=blue/9.;
    return result;
}
// blooms only the light above the threshold, tinted by the colour around it: a 7x7 binomial blur of a small mip, the two outer taps on each side merged into one bilinear fetch
vec3 bloom(vec2 uv,vec4 view){
    vec2 stepUv=.02352941185*vec2(1.,iResolution.x/iResolution.y);
    const float AT[5]=float[5](-15./7.,-1.,0.,1.,15./7.),WEIGHT[5]=float[5](7.,15.,20.,15.,7.);
    vec4 total=vec4(0.);
    for(int k=NO_UNROLL;k<25;k++)total+=viewLod(iChannel0,uv+vec2(AT[k%5],AT[k/5])*stepUv,5.,view)*WEIGHT[k%5]*WEIGHT[k/5];
    return total.rgb/max(dot(total.rgb,vec3(.2126,.7152,.0722)),1e-6)*total.a/4096.;
}
vec3 aces(vec3 color){
    color=max(color,vec3(0.));
    vec3 a=vec3(dot(vec3(.59719,.35458,.04823),color),dot(vec3(.076,.90834,.01566),color),dot(vec3(.0284,.13383,.83777),color));
    vec3 mapped=(a*(a+.0245786)-.000090537)/(a*(.983729*a+.432951)+.238081);
    return clamp(vec3(dot(vec3(1.60475,-.53108,-.07367),mapped),dot(vec3(-.10208,1.10813,-.00605),mapped),dot(vec3(-.00327,-.07276,1.07602),mapped)),0.,1.);
}
// the grade, a fitted curve per channel
vec3 gradeCurve(vec3 color){
    vec3 value=vec3(28.2009178,-4.47737138,20.4365427);
    value=value*color+vec3(-101.437163,13.6101229,-63.9569408);
    value=value*color+vec3(136.645712,-16.442739,79.084147);
    value=value*color+vec3(-88.0052381,9.97617983,-48.5028081);
    value=value*color+vec3(29.3367147,-3.05535481,15.0955054);
    value=value*color+vec3(-4.0966274,1.35431496,-1.50459414);
    value=value*color+vec3(.351631336,.0282354678,.293262509);
    return clamp(value*color+vec3(-.00198259751,.00569606752,.0057168624),0.,1.);
}
vec3 toSrgb(vec3 color){return mix(1.055*pow(color,vec3(1./2.4))-.055,color*12.92,lessThanEqual(color,vec3(.0031308)));}
vec4 random4(vec2 coordinate){
    float value=sin(dot(coordinate,vec2(12.9898,78.233)))*43758.5453;
    return fract(value*vec4(1.,1.2154,1.3453,1.3647))*2.-1.;
}
float noise3(vec3 coordinate){
    vec3 grid=floor(coordinate)/256.+.5/256.,local=fract(coordinate),u=vec3(quintic(local.x),quintic(local.y),quintic(local.z));
    float total=0.;
    for(int k=NO_UNROLL;k<8;k++){
        vec3 corner=vec3(k>>2,(k>>1)&1,k&1),weight=mix(1.-u,u,corner);
        vec3 gradient=random4(vec2(random4(grid.xy+corner.xy/256.).w,grid.z+corner.z/256.)).xyz*4.-1.;
        total+=dot(gradient,local-corner)*weight.x*weight.y*weight.z;
    }
    return total;
}
vec2 rotateUv(vec2 coordinate,float angle){
    float aspect=iResolution.x/iResolution.y,c=cos(angle),s=sin(angle);
    coordinate.x*=aspect;
    coordinate=vec2(c*coordinate.x-s*coordinate.y,s*coordinate.x+c*coordinate.y);
    coordinate.x/=aspect;
    return coordinate;
}
// film grain: still gradient noise under two pixels across, one rotated layer per channel, strongest in the mid tones
vec3 grain(vec3 color,vec2 uv){
    vec2 frequency=iResolution.xy/1.79019609,nativeUv=vec2(uv.x,1.-uv.y);
    vec3 noise;
    for(int c=NO_UNROLL;c<3;c++)noise[c]=noise3(vec3(rotateUv(nativeUv,c==0?1.425:(c==1?3.892:5.835))*frequency,float(c)));
    noise=mix(vec3(noise.r),noise,.501960813999176);
    float luminance=dot(color,vec3(.3,.587,.114))*.556862771511078,reverse=clamp((luminance-.2)/-.2,0.,1.);
    reverse=reverse*reverse*(3.-2.*reverse);
    return color+noise*(1.-pow(reverse+luminance,4.))*.0372549027204514*filmGrain;
}
// the readable word layer: plain letters from our side of the surface that cast a soft shadow on the glitter, then dissolve into the fluid with a few glints as they go
vec4 lettering(vec2 s,float t){
    vec4 layer=vec4(0.);
    if(wordCount<=0)return layer;
    // The sheet point this fragment sees, converted back to layout coordinates
    // through the reference camera (so the letters live on the sheet in 3D mode).
    vec2 plane=glyph3D!=0?layoutPoint(sheetPoint(s)):s;
    for(int i=NO_UNROLL;i<wordCount;i++){
        if((flyingMask & (1<<i))!=0)continue;
        int w=i;
        float age=t-wordTimes[i].x,release=clamp((t-wordTimes[i].y)/RELEASE,0.,1.);
        if(age<0.||release>=1.)continue;
        vec2 local=(plane-words[i].xy)/words[i].z;
        // Glyph units per screen pixel, so anti-aliasing stays right under perspective.
        float pixel=max(length(dFdx(local)),length(dFdy(local)));
        if(local.x<-.58||local.x>words[i].w+.58||local.y<-.78||local.y>1.5)continue;
        vec4 ink=paintInk(w,local,release,pixel,-100.,100.,0.);
        layer=layer*(1.-ink.a)+ink;
    }
    return layer;
}
void mainImage(out vec4 fragColor,in vec2 fragCoord){
    vec2 uv=fragCoord/iResolution.xy;
    vec4 view=viewOf(iChannel2,iResolution.xy);
    vec3 hdr=chromatic(uv,view).rgb+bloomAmount*bloom(uv,view);
    if(sceneTint>0.){
        float v=clamp(dot(hdr,vec3(.21,.72,.07)),0.,1.);
        vec3 tint=mix(WORD_COLORS[0],WORD_COLORS[1],smoothstep(.0,.3,v));
        tint=mix(tint,WORD_COLORS[2],smoothstep(.3,.95,v));
        hdr=mix(hdr,(.16+tint)*max(hdr.r,max(hdr.g,hdr.b)),sceneTint);
    }
    vec3 color=toSrgb(gradeCurve(grain(aces(hdr*brightness),uv)));
    vec4 words=lettering(screenPos(fragCoord,iResolution.xy),iTime);
    fragColor=vec4(color*(1.-words.a)+words.rgb,1.);
}
