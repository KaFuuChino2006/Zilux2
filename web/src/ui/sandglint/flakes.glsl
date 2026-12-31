// glitter sparkle: positive is sharper, brighter glints that twinkle faster and catch the colors too;
// negative calms the flakes: slower/frozen spin, matte faces, dimmer pigment tones and no hot glints
uniform float SPARKLE;
// glow and extra shine where word pigment has just been dropped in
uniform float FRESH_SHINE;
// distance in focus, in world units from the eye
uniform float FOCUS;
// lens opening, larger blurs the near and far glitter more
uniform float APERTURE;
// 透明背景模式：1 时跳过铺满画面的沙面底色，只累加落在闪粉上的采样，
// 并把五条采样射线的命中覆盖率写入第二个颜色附件供最终合成输出 alpha。
uniform float transparentBg;

// the glitter is scattered over a 10x10 floor in a 512x512 grid of cells, four flakes to a cell
uniform float flakeSize;
const float CELL=10./512.;
// a new generation of glitter is scattered every 3 s and rides the flow for 9 s; each flake shows for 6 of them, growing in and out over FADE seconds

const float FADE=.6;
// GGX single-bounce energy by the cosine to the eye, at the lowest and highest roughness
const vec2 BRDF_ENERGY[32]=vec2[32](vec2(.963485579,.935543537),vec2(.927107471,.856176674),vec2(.900337964,.797831237),vec2(.883154088,.749926031),vec2(.874827313,.709445238),vec2(.872618822,.674226046),vec2(.874337569,.643178701),vec2(.878454942,.61544776),vec2(.884102723,.59042716),vec2(.890457196,.567594469),vec2(.897530086,.546785951),vec2(.904364995,.527685225),vec2(.911172523,.509999931),vec2(.917560591,.49359557),vec2(.92333964,.478318483),vec2(.928835802,.464052081),vec2(.933787648,.45069164),vec2(.93809043,.438145876),vec2(.942026013,.426344514),vec2(.945628572,.415208369),vec2(.94875777,.40469411),vec2(.951823748,.394740194),vec2(.954590956,.385292202),vec2(.956919742,.37631771),vec2(.959003824,.367791981),vec2(.960959041,.359659016),vec2(.962808697,.351913631),vec2(.964451634,.344512403),vec2(.965854815,.337443024),vec2(.967271737,.330670536),vec2(.968507921,.324181944),vec2(.969594822,.317962229));
// the centre ray's nearest flake so far; a ray that meets none keeps its floor distance
struct Hit{
    float t;
    vec2 centre;
    uint seed;
    int layer;
};
// the same for the four corner rays of a pixel, a quarter pixel off its centre, side by side in vec4 lanes
struct Corners{
    vec4 t,cx,cz,layer;
    uvec4 seed;
};
// what shading needs of a flake apart from the ray: normal, paint, roughness squared, blend between the energy columns, shine
struct Look{
    vec3 n,albedo;
    float a2,blend,shine;
};
// two numbers in [0,1) from a flake's seed; the seed is already well mixed, so one multiply and shift per lane is enough
vec2 rnd2(uint seed,uint lane){
    uint h=(seed^lane*0x9e3779b9u)*0x85ebca6bu;
    h^=h>>16;
    return vec2(h&0xffffu,h>>16)/65536.;
}
mat3 rotation(float angle,vec3 axis){
    float c=cos(angle),s=sin(angle),t=1.-c;
    vec3 n=normalize(axis);
    return mat3(t*n.x*n.x+c,t*n.x*n.y+s*n.z,t*n.x*n.z-s*n.y,t*n.x*n.y-s*n.z,t*n.y*n.y+c,t*n.y*n.z+s*n.x,t*n.x*n.z+s*n.y,t*n.y*n.z-s*n.x,t*n.z*n.z+c);
}
// layer 0 spins fast and glints, layer 1 carries the pigment color
mat3 flakeRotation(uint seed,int layer){
    vec2 rate=layer==0?vec2(.0392,.0196):vec2(.0118,.0039),a=rnd2(seed,3u);
    // At the quiet end (-1.5) both layers hold still; at 0 they return to their normal drift.
    float twinkle=SPARKLE>=0.?(layer==0?1.+.5*SPARKLE:1.):1.+SPARKLE/1.5;
    float spin=(a.y*rate.y+rate.x)*15.*(rnd2(seed,2u).y<.5?-1.:1.)*max(0.,twinkle);
    return rotation(mod((a.x*2.-1.)*2.*TAU+spin*iTime,TAU),vec3(rnd2(seed,4u),rnd2(seed,5u).x));
}
vec3 flakeOffset(uint seed,int layer,vec2 centre){return vec3(centre.x,(rnd2(seed,2u).x-.5)*.05+(layer==0?.0394:.0359),centre.y)-EYE;}
// GGX from one light, with the energy single scattering loses added back
vec3 light(vec3 l,float power,vec3 v,vec3 n,vec3 albedo,float a2,float energy){
    vec3 h=normalize(l+v);
    float NoL=clamp(dot(n,l),0.,1.),NoV=clamp(dot(n,v),0.,1.),NoH=dot(n,h);
    vec3 f=albedo+(1.-albedo)*pow(max(1.-dot(h,v),0.),5.);
    float d=NoH*NoH*(a2-1.)+1.;
    float smith=.5/max(NoL*sqrt(NoV*NoV*(1.-a2)+a2)+NoV*sqrt(NoL*NoL*(1.-a2)+a2),.0001);
    return f*(1.+albedo*(1.-energy)/energy)*a2/(PI*d*d)*smith*NoL*power;
}

#ifdef READ_GRID
// Interpolate only the smooth inverse flow. The high-frequency flakes,
// five coverage samples, lighting and depth are still evaluated per pixel.
vec4 cubic(vec4 a,vec4 b,vec4 c,vec4 d,float t){
    return b+.5*t*(c-a+t*(2.*a-5.*b+4.*c-d+t*(3.*(b-c)+d-a)));
}
vec4 sampleRow(sampler2D grid,ivec2 p,float t) {
    return cubic(texelFetch(grid,p,0),texelFetch(grid,p+ivec2(1,0),0),
                 texelFetch(grid,p+ivec2(2,0),0),texelFetch(grid,p+ivec2(3,0),0),t);
}
vec4 originAt(sampler2D grid,vec2 uv){
    vec2 coord=uv*vec2(textureSize(grid,0)-3);
    ivec2 p=min(ivec2(floor(coord)),textureSize(grid,0)-4);
    vec2 f=coord-vec2(p);
    return cubic(sampleRow(grid,p,f.x),sampleRow(grid,p+ivec2(0,1),f.x),
                 sampleRow(grid,p+ivec2(0,2),f.x),sampleRow(grid,p+ivec2(0,3),f.x),f.y);
}
#endif
// a flake is about a pixel wide, so its square projects to the screen as a parallelogram; the five sample points of the pixel at s keep it if they fall inside and it is the nearest yet
void touch(vec3 oc,float dist,mat3 r,vec2 centre,float halfSize,uint seed,int layer,vec2 s,float quarter,inout Hit h0,inout Corners c){
    float z=dot(oc,CAM_FORWARD);
    vec2 sc=vec2(dot(oc,CAM_RIGHT),dot(oc,CAM_UP))*CAM_ZOOM/z;
    vec3 jx=(CAM_RIGHT*CAM_ZOOM-sc.x*CAM_FORWARD)/z,jy=(CAM_UP*CAM_ZOOM-sc.y*CAM_FORWARD)/z;
    vec2 a=vec2(dot(jx,r[0]),dot(jy,r[0]))*halfSize,b=vec2(dot(jx,r[1]),dot(jy,r[1]))*halfSize;
    float det=a.x*b.y-a.y*b.x;
    if(abs(det)<1e-20)return;
    // the pixel centre in the square's own coordinates, then how they move towards the corners
    vec2 d=(s-sc)/det,du=vec2(b.y,-b.x)*quarter/det,dv=vec2(-a.y,a.x)*quarter/det;
    float u=b.y*d.x-b.x*d.y,v=a.x*d.y-a.y*d.x;
    if(max(abs(u),abs(v))<=1.&&dist<h0.t)h0=Hit(dist,centre,seed,layer);
    const vec4 SX=vec4(-1.,1.,-1.,1.),SY=vec4(-1.,-1.,1.,1.);
    vec4 cu=u+SX*du.x+SY*du.y,cv=v+SX*dv.x+SY*dv.y;
    bvec4 hit=bvec4(vec4(lessThanEqual(max(abs(cu),abs(cv)),vec4(1.)))*vec4(lessThan(vec4(dist),c.t)));
    c.t=mix(c.t,vec4(dist),hit);
    c.cx=mix(c.cx,vec4(centre.x),hit);
    c.cz=mix(c.cz,vec4(centre.y),hit);
    c.layer=mix(c.layer,vec4(layer),hit);
    c.seed+=uvec4(hit)*(uvec4(seed)-c.seed);
}
// one flake, carried by the flow from its place at birth, tested against all five rays
void flake(ivec2 cell,uint seed,int layer,float age,vec2 origin,mat2 toWorld,vec2 sheet,vec3 d0,vec2 s,float quarter,float spread,inout Hit h0,inout Corners corners){
    vec2 r=rnd2(seed,0u);
    float shown=r.x*GENERATION,grow=smoothstep(shown,shown+FADE,age)*(1.-smoothstep(shown+2.*GENERATION-FADE,shown+2.*GENERATION,age));
    if(grow<=0.)return;
    vec2 xz=sheet+toWorld*((vec2(cell)+rnd2(seed,1u))*CELL-5.-origin);
    vec3 oc=flakeOffset(seed,layer,xz);
    float halfSize=(r.y*.0157+.0314)*.1*grow*flakeSize;
    // cheap reject before the rotation: the flake must pass within reach of the centre ray, spread covering the corners
    vec3 miss=cross(oc,d0);
    float dist=length(oc),reach=1.5*halfSize+spread*dist;
    if(dot(miss,miss)>reach*reach)return;
    touch(oc,dist,flakeRotation(seed,layer),xz,halfSize,seed,layer,s,quarter,h0,corners);
}
// walks the cells this generation's flakes were born in, along the centre ray's path through the glitter layer mapped back to birth
void traceFlakes(vec3 d0,vec2 s,float quarter,float spread,int generation,float age,vec2 origin,mat2 toBirth,vec2 sheet,inout Hit h0,inout Corners corners){
    float enter=(.07-EYE.y)/d0.y,leave=(.005-EYE.y)/d0.y;
    mat2 toWorld=inverse(toBirth);
    vec2 along=toBirth*d0.xz,p0=(origin+toBirth*(EYE.xz+d0.xz*enter-sheet)+5.)/CELL,direction=sign(along);
    ivec2 cell=ivec2(floor(p0));
    vec2 safeRay=vec2(abs(along.x)<1e-9?(along.x<0.?-1e-9:1e-9):along.x,abs(along.y)<1e-9?(along.y<0.?-1e-9:1e-9):along.y);
    vec2 delta=abs(vec2(CELL)/safeRay),next=(vec2(cell)+max(direction,vec2(0.))-p0)*CELL/safeRay;
    next=mix(next,vec2(1e30),equal(direction,vec2(0.)));
    uint generationHash=hashU(uint(generation)*0x2c1b3c6du^0xcb1ab31fu);
    for(int step=NO_UNROLL;step<48;step++){
        // one full hash per cell; a multiply gives each of its four flakes its own seed
        uint cellHash=hashCell(cell,generationHash);
        for(int k=NO_UNROLL;k<4;k++)flake(cell,(cellHash^uint(k+1)*0x632be59bu)*0x7feb352du,k>>1,age,origin,toWorld,sheet,d0,s,quarter,spread,h0,corners);
        float boundary=enter+min(next.x,next.y);
        // done past the glitter layer, or once every ray has met a flake nearer than any cell still ahead
        if(boundary>=leave||max(h0.t,max(max(corners.t.x,corners.t.y),max(corners.t.z,corners.t.w)))<=boundary)break;
        if(next.x<next.y){next.x+=delta.x;cell.x+=int(direction.x);}
        else{next.y+=delta.y;cell.y+=int(direction.y);}
    }
}
Look flakeLook(Hit hit){
    vec3 n=flakeRotation(hit.seed,hit.layer)[2];
    n=dot(flakeOffset(hit.seed,hit.layer,hit.centre),n)>0.?-n:n;
    vec4 pigment=textureLod(iChannel0,screenUv(sheetScreen(hit.centre),iResolution.xy),0.);
    // each flake keeps its own slight tint of the pigment under it
    vec3 albedo=2.49*pigment.rgb*(.75+.5*vec3(rnd2(hit.seed,6u),rnd2(hit.seed,7u).x));
    float quiet=clamp(-SPARKLE/1.5,0.,1.);
    float roughness=1.-.2*max(SPARKLE,0.);
    if(hit.layer==0){
        vec2 glint=rnd2(hit.seed,8u);
        if(glint.y<.5)albedo=mix(albedo,.8*vec3(1.,.47,.27)*glint.x*glint.x*glint.x,1.-quiet);
        albedo*=SPARKLE>=0.?1.+.8*SPARKLE:1.-.5*quiet;
        roughness=.3-.08*max(SPARKLE,0.)+.27*quiet;
    }
    roughness*=roughness;
    return Look(n,albedo,roughness*roughness,clamp((roughness-.1537870049980777)/.8462129950019223,0.,1.),1.+FRESH_SHINE*pigment.a);
}
vec3 shade(Look f,vec3 rd){
    // the energy table depends on the eye, not the light, so both lights share one lookup
    float x=clamp(clamp(dot(f.n,-rd),0.,1.)*32.-.5,0.,31.);
    vec2 table=mix(BRDF_ENERGY[int(x)],BRDF_ENERGY[min(int(x)+1,31)],fract(x));
    float energy=mix(table.x,table.y,f.blend);
    vec3 lit=light(vec3(.50373936,.69598544,-.51169336),10.,-rd,f.n,f.albedo,f.a2,energy)+light(vec3(.04815805,-.39421037,-.91776264),4.5,-rd,f.n,f.albedo,f.a2,energy);
    return lit*f.shine;
}
void mainImage(out vec4 fragColor,in vec2 fragCoord){
    float scale=viewScale(iChannel0);
    if(any(greaterThanEqual(fragCoord,viewEdge(scale,iResolution.xy))))discard;
    vec2 res=iResolution.xy*scale;
    vec2 s=screenPos(fragCoord,res),sheet=sheetPoint(s);
    vec2 newest,middle,oldest;
#ifdef READ_GRID
    vec2 uv=fragCoord/res;
    vec4 recent=originAt(iChannel1,uv);
    newest=recent.xy;
    middle=recent.zw;
    oldest=originAt(iChannel2,uv).xy;
#else
    generationOrigins(sheet,iTime,newest,middle,oldest);
#endif
    // the flow is smooth across a pixel, so neighbouring pixels give the local map from the sheet to each generation's birth places
    mat2 fromSheet=inverse(mat2(dFdx(sheet),dFdy(sheet)));
    mat2 birth0=mat2(dFdx(newest),dFdy(newest))*fromSheet,birth1=mat2(dFdx(middle),dFdy(middle))*fromSheet,birth2=mat2(dFdx(oldest),dFdy(oldest))*fromSheet;
    vec3 d0=viewRay(s);
    const vec4 SX=vec4(-1.,1.,-1.,1.),SY=vec4(-1.,-1.,1.,1.);
    float quarter=.5/res.y;
    vec4 sx=s.x+SX*quarter,sy=s.y+SY*quarter;
    vec4 dx=CAM_RIGHT.x*sx+CAM_UP.x*sy+CAM_FORWARD.x*CAM_ZOOM,dy=CAM_RIGHT.y*sx+CAM_UP.y*sy+CAM_FORWARD.y*CAM_ZOOM,dz=CAM_RIGHT.z*sx+CAM_UP.z*sy+CAM_FORWARD.z*CAM_ZOOM;
    Hit h0=Hit(-EYE.y/d0.y,vec2(0.),0u,-1);
    Corners corners=Corners(-EYE.y/(dy*inversesqrt(dx*dx+dy*dy+dz*dz)),vec4(0.),vec4(0.),vec4(-1.),uvec4(0u));
    float born=floor(iTime/GENERATION),spread=1./(res.y*CAM_ZOOM);
    for(int g=NO_UNROLL;g<3;g++)traceFlakes(d0,s,quarter,spread,int(born)-g,iTime-(born-float(g))*GENERATION,g==0?newest:(g==1?middle:oldest),g==0?birth0:(g==1?birth1:birth2),sheet,h0,corners);
    // each ray shows the opaque flake it hits or the sheet beneath; the centre ray also sets the depth
    vec4 pigment=textureLod(iChannel0,screenUv(sheetScreen(EYE.xz-EYE.y/d0.y*d0.xz),res),0.);
    vec3 ground=pigment.rgb*(vec3(1.,.498,1.)+FRESH_SHINE*pigment.a),colour=vec3(0.);
    float cover=0.;
    Look look=Look(vec3(0.),vec3(0.),0.,0.,0.);
    Hit last=Hit(0.,vec2(0.),0u,-1);
    for(int k=NO_UNROLL;k<5;k++){
        Hit hit=h0;
        vec3 rd=d0;
        if(k>0){
            // lane k-1 of the corners, picked with a one-hot mask
            vec4 e=vec4(equal(ivec4(1,2,3,4),ivec4(k)));
            uvec4 u=uvec4(e);
            rd=viewRay(s+quarter*vec2(dot(SX,e),dot(SY,e)));
            hit=Hit(dot(corners.t,e),vec2(dot(corners.cx,e),dot(corners.cz,e)),corners.seed.x*u.x+corners.seed.y*u.y+corners.seed.z*u.z+corners.seed.w*u.w,int(dot(corners.layer,e)));
        }
        if(hit.layer<0){
            if(transparentBg<.5)colour+=.2*ground;
            continue;
        }
        // neighbouring rays often meet the same flake, which only needs looking up once
        if(hit.seed!=last.seed||hit.layer!=last.layer){
            look=flakeLook(hit);
            last=hit;
        }
        colour+=.2*shade(look,rd);
        cover+=.2;
    }
    // the lens blur of the centre ray's depth, measured from one unit behind the eye
    float away=1.+dot(d0*h0.t,CAM_FORWARD);
    coverColor=vec4(cover,0.,0.,1.);
    fragColor=vec4(colour,.2*(away-FOCUS)/away*(APERTURE/(FOCUS-APERTURE))/.024);
}
