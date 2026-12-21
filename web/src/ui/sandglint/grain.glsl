// The film pattern depends only on output pixel coordinates. Bake once at
// canvas resolution and apply the luminance curve in the final colour pass.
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
void mainImage(out vec4 fragColor,in vec2 fragCoord){
    vec2 uv=fragCoord/iResolution.xy;
    vec2 frequency=iResolution.xy/1.79019609,nativeUv=vec2(uv.x,1.-uv.y);
    vec3 noise;
    for(int c=NO_UNROLL;c<3;c++)noise[c]=noise3(vec3(rotateUv(nativeUv,c==0?1.425:(c==1?3.892:5.835))*frequency,float(c)));
    noise=mix(vec3(noise.r),noise,.501960813999176);
    fragColor=vec4(.5+noise*.2,1.);
}
