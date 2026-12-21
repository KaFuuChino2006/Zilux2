layout(location=0) in vec4 sliceInfo;
layout(location=1) in vec4 poseA;
layout(location=2) in vec4 poseB;
uniform vec4 sandStyle; // finish, luster, foil, motion
out vec4 radiance;
out vec4 trail;

void main() {
    gl_Position=vec4(2.,2.,2.,1.);
    gl_PointSize=1.;
    radiance=vec4(0.);
    trail=vec4(1.,0.,0.,0.);
    float phase=poseB.y,route=poseB.z,seed=poseB.w;
    if(route<.5 || phase>=1.)return;
    int row=int(sliceInfo.x);
    vec4 word=words[row];
    float mid=.5*(sliceInfo.y+sliceInfo.z);
    uint id=hashU(uint(gl_VertexID)+uint(seed*59000.)*997u);
    vec2 rnd=vec2(hash1(id),hash1(id^921u));
    float a=hash1(id^32u),b=hash1(id^19u),k=hash1(id^547u);
    vec2 target=vec2(mix(sliceInfo.y,sliceInfo.z,rnd.x),rnd.y*1.11-.26);
    float sdf=wordInk(iChannel1,row,target)-.5;
    if(sdf>.006)return;
    vec2 offset=target-vec2(mid,.28);
    float hit=sandRank(offset,route,seed)+.105*(a-.5);
    float travel=phase-hit;
    if(travel>.16)return;
    float u=1.-smoothstep(-.57,.04,travel);
    float turn=seed*TAU;
    float spin=turn+TAU*b;
    float direction=b>.5?1.:-1.;
    vec2 drift,tangent;
    if(route<1.5) {
        // Rising eddies with a thin lateral crest.
        float crest=turn+4.7*u+target.x*4.;
        drift=vec2(.47*sin(crest)+.31*(b-.5),-1.56+.72*k+.2*sin(turn+offset.x*7.));
        tangent=drift+vec2(u*2.21*cos(crest),0.);
    } else if(route<2.5) {
        float angle=turn+atan(offset.y,offset.x)+u*3.6+.64*(a-.5);
        drift=vec2(cos(angle),sin(angle))*(.65+.62*k);
        tangent=drift+3.6*u*vec2(-drift.y,drift.x);
    } else {
        float lane=seed*4.+u*5.7;
        drift=vec2(direction*(1.09+.72*k),.62*sin(lane)*direction+.19*(k-.5));
        tangent=drift+vec2(0.,u*3.53*cos(lane)*direction);
    }
    vec2 curl=vec2(cos(spin+4.*u),sin(spin+4.*u));
    vec2 path=(drift+.135*curl)*u*sandStyle.w;
    vec2 local=(offset+path)*vec2(poseA.w,poseB.x);
    float c=cos(poseA.z),s=sin(poseA.z);
    vec2 layoutPos=word.xy+word.z*(vec2(mid,.28)+poseA.xy+mat2(c,s,-s,c)*local);
    if(glyph3D!=0) {
        vec3 ray=glyphBasis[2]*CAM_ZOOM+glyphBasis[0]*layoutPos.x+glyphBasis[1]*layoutPos.y;
        float along=(SHEET_Y-glyphEye.y)/ray.y;
        vec3 p=glyphEye+along*ray;
        p.y+=.21*word.z*(.38+k)*sin(PI*u)*sandStyle.w;
        vec3 v=p-EYE;
        gl_Position=vec4(dot(v,basis[0])*iResolution.y/iResolution.x,dot(v,basis[1]),0.,dot(v,basis[2])/CAM_ZOOM);
    } else gl_Position=vec4(layoutPos*vec2(iResolution.y/iResolution.x,1.),0.,1.);
    float glow=smoothstep(.0,.18,phase)*(1.-smoothstep(-.035,.135,travel));
    glow*=.55+.45*smoothstep(-.59,-.25,travel);
    float flare=pow(.5+.5*cos(phase*14.+turn+TAU*k),9.);
    float star=step(.957,a)*flare;
    vec3 pigment=wordColor(row);
    vec3 hue=pearl(pigment/max(.001,max(pigment.r,max(pigment.g,pigment.b))),step(1.5,sandStyle.x));
    vec3 fire=mix(hue,vec3(1.,.98,.89),.17+.71*flare);
    float speed=smoothstep(.01,.48,u)*sandStyle.w;
    radiance=vec4(fire,glow*(.33+.46*b+.48*flare)*sliceInfo.w);
    trail=vec4(normalize(tangent+.001),star,speed);
    float size=(.021+.042*k*k+.026*flare+.23*star+.061*speed)*word.z*.5*iResolution.y;
    gl_PointSize=clamp(size,2.,44.);
}
