// the bokeh refine: a 3x3 gather sized by the blur radius, weighted against depth so edges stay clean
uniform float transparentBg;
void mainImage(out vec4 fragColor,in vec2 fragCoord){
    vec2 res=iResolution.xy;
    vec4 view=viewOf(iChannel2,res);
    vec2 edge=viewEdge(view.x,res),uv=fragCoord/(res*view.x);
    // past the drawn area the edge colour carries on, so the Image's wide bloom reads no stale texels
    if(any(greaterThanEqual(fragCoord,edge))){
        vec3 colour=viewLod(iChannel0,min(fragCoord,edge-.5)/(res*view.x),0.,view).rgb;
        coverColor=vec4(0.);
        fragColor=vec4(colour,dot(colour*vec3(greaterThan(colour,vec3(.239))),vec3(.2126,.7152,.0722)));
        return;
    }
    vec4 center=viewLod(iChannel0,uv,0.,view),total=vec4(0.);
    float centerLens=viewLod(iChannel1,uv,0.,view).a,totalWeight=0.;
    float centerCover=transparentBg>.5?textureLod(iCoverage,min(uv*view.x,view.yz),0.).r:0.,totalCover=0.;
    for(int k=NO_UNROLL;k<9;k++){
        vec2 coordinate=uv+vec2(float(k%3-1)/(iResolution.x/iResolution.y),float(k/3-1))*.085*center.a;
        vec4 neighbour=viewLod(iChannel0,coordinate,0.,view);
        float weight=dofWeight(center.a,centerLens,neighbour.a,viewLod(iChannel1,coordinate,0.,view).a);
        total+=neighbour*weight;
        if(transparentBg>.5)totalCover+=textureLod(iCoverage,min(coordinate*view.x,view.yz),0.).r*weight;
        totalWeight+=weight;
    }
    vec3 colour=total.rgb/max(totalWeight,1e-8);
    coverColor=vec4(totalCover/max(totalWeight,1e-8),0.,0.,1.);
    fragColor=vec4(colour,dot(colour*vec3(greaterThan(colour,vec3(.239))),vec3(.2126,.7152,.0722)));
}
