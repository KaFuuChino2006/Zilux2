// Shirley's concentric map from the unit square to the lens disk
uniform float transparentBg;
vec2 disk(vec2 coordinate){
    float x=2.*coordinate.x-1.,y=2.*coordinate.y-1.,radius=y,angle;
    if(x*x>y*y){radius=x;angle=PI*.25*y/x;}
    else angle=PI*.25*x/y+PI*.5;
    return vec2(cos(angle)/(iResolution.x/iResolution.y),sin(angle))*radius;
}
void mainImage(out vec4 fragColor,in vec2 fragCoord){
    vec2 res=iResolution.xy;
    vec4 view=viewOf(iChannel1,res);
    if(any(greaterThanEqual(fragCoord,viewEdge(view.x,res))))discard;
    vec2 uv=fragCoord/(res*view.x);
    float centerLens=viewLod(iChannel0,uv,0.,view).a,centerBlur=blurRadius(centerLens),totalWeight=0.;
    vec4 total=vec4(0.);
    float totalCover=0.;
    // 8x8 lens samples; alpha carries the blur radius on to the refine pass
    for(int row=0;row<8;row++)for(int column=0;column<8;column++){
        vec2 coordinate=uv+disk((vec2(column,row)+.5)/8.)*centerBlur;
        if(any(lessThan(coordinate,vec2(0.)))||any(greaterThan(coordinate,vec2(1.))))continue;
        float lens=viewLod(iChannel0,coordinate,0.,view).a,blur=blurRadius(lens),weight=dofWeight(centerBlur,centerLens,blur,lens);
        total+=vec4(viewLod(iChannel0,coordinate,.9,view).rgb,blur)*weight;
        if(transparentBg>.5)totalCover+=textureLod(iCoverage,min(coordinate*view.x,view.yz),0.).r*weight;
        totalWeight+=weight;
    }
    coverColor=vec4(totalCover/max(totalWeight,1e-8),0.,0.,1.);
    fragColor=total/max(totalWeight,1e-8);
}
