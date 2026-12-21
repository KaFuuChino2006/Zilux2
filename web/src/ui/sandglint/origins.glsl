const float GENERATION=3.;
// where sheet point q sat when each of the three living generations was scattered, traced back six midpoint steps per generation
void generationOrigins(vec2 q,float t,out vec2 newest,out vec2 middle,out vec2 oldest){
    ivec2 swirls=ivec2(vortexCount);
    float born=floor(t/GENERATION)*GENERATION,tau=t,h=(t-born)/6.;
    vec2 mid=q;
    newest=middle=q;
    // the half step and the whole step take turns, so the flow is written out once
    for(int i=NO_UNROLL;i<36;i++){
        bool midway=(i&1)==0;
        vec2 v=sheetFlow(midway?q:mid,midway?tau:tau-.5*h,swirls);
        if(midway)mid=q-.5*h*v;
        else{
            q-=h*v;
            tau-=h;
            if(i==11){newest=q;tau=born;h=GENERATION/6.;}
            else if(i==23){middle=q;tau=born-GENERATION;}
        }
    }
    oldest=q;
}

// A one-node halo on either side keeps cubic reconstruction valid up
// to the screen edge. The extra node at the end is the last cell's endpoint.
#ifdef WRITE_GRID
uniform vec2 sheetSize;
layout(location=1) out vec2 distant;
void mainImage(out vec4 recent,in vec2 coord) {
    vec2 uv=(coord-1.5)/(iResolution.xy-3.);
    vec2 q=sheetPoint(screenPos(uv*sheetSize,sheetSize));
    vec2 newest,middle;
    generationOrigins(q,iTime,newest,middle,distant);
    recent=vec4(newest,middle);
}
#endif
