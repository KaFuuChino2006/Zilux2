// letter weight, higher is bolder
const float WORD_WEIGHT=.001;
// flat ink-to-accent face with optional shadow/bevel, shared by resting words and entering glyphs
uniform float WORD_SHADOW,bevel,letterTint;

// Sample the word's SDF inside one glyph's cell. Decoration offsets may reach
// past the cell; continue the distance field there so shadow tails taper
// naturally instead of ending on a slice boundary.
float cellField(int w,vec2 p,vec2 bounds){
    float outside=max(max(bounds.x-p.x,p.x-bounds.y),0.);
    vec2 q=vec2(clamp(p.x,bounds.x,bounds.y),p.y);
    float edge=wordInk(iChannel1,w,q)-.5-WORD_WEIGHT;
    if(outside<=0.)return edge;
    // Outside the slice, distance is measured from the inked part of its edge.
    // Adding a flat horizontal offset to a negative edge value would make the
    // whole padded strip glow (a visible rectangle) wherever a cut crosses ink.
    float gap=max(0.,edge);
    return sqrt(outside*outside+gap*gap);
}

// Shared by the resting word atlas and the entering glyph quads.
// clipLeft/clipRight delimit the glyph cell inside a flushed (padded) flight quad.
vec4 paintInk(int w,vec2 local,float release,float pixel,float clipLeft,float clipRight,float unused){
    // some cells of the strokes hold a glint that flashes as the dissolve passes it
    ivec2 cell=ivec2(floor(local/.06));
    uint glintHash=hashCell(cell,uint(1000.*max(0.,wordTimes[w].y)));
    vec2 glint=(vec2(cell)+.5+(vec2(hash1(glintHash),hash1(glintHash^1u))-.5)*.35)*.06;
    vec2 shadowLocal=local-vec2(.002,-.017);
    vec2 bounds=vec2(clipLeft,clipRight);
    // letter, its two bevel slopes, shadow and, while dissolving, the glint's stroke, all through one font lookup so it compiles once
    vec4 field=vec4(1.);
    float glintField=1.;
    int lookups=release>0.?5:4;
    for(int k=0;k<lookups;k++){
        vec2 probe=k==3?shadowLocal:(k==4?glint:local+.02*vec2(k==1,k==2));
        float f=cellField(w,probe,bounds);
        if(k<4)field[k]=f;
        else glintField=f;
    }
    vec3 pigment=wordColor(w);
    pigment/=max(pigment.r,max(pigment.g,pigment.b));
    float aa=max(.003,.64*pixel);
    float dissolve=released(local,release);
    // Solid ink stays inside its own cell: tails use the continued field, while
    // a neighbouring glyph is never redrawn as the slices pull apart.
    float inkField=local.x<clipLeft||local.x>clipRight?1.:field.x;
    float alpha=(1.-smoothstep(-aa,aa,inkField))*(1.-dissolve);
    // A pale, continuous face across the phrase. The stronger pigment
    // reaches the edge of the ink just before that stroke turns to dust.
    float height=smoothstep(-.1,CAP_HEIGHT,local.y);
    float tint=letterTint*(.32+.68*letterTint);
    float wash=mix(tint*(1.-.57*height),.88,released(local,1.32*release));
    vec3 face=mix(vec3(.956,.946,.938),vec3(1.,.998,.985),height);
    vec3 color=mix(face,pigment,wash);
    // Light catches the upper rim; a soft contact shadow keeps fine strokes
    // readable over bright flakes without a solid outline.
    vec2 slope=(field.yz-field.x)*bevel*smoothstep(-.035,.002,field.x);
    float rim=dot(slope,vec2(-.28,.67));
    color=color*(1.+min(0.,rim)*.46)+vec3(max(0.,rim));
    float reflection=local.y-.31+(local.x-.5*words[w].w)*.062;
    color+=vec3(.04,.045,.05)*exp(-72.*reflection*reflection)*min(1.,bevel*.14);
    color=clamp(color,0.,1.)*alpha;
    // Optional soft contact shadow, using the continued field near cell edges.
    float contact=1.-smoothstep(-.008,.042,field.x);
    float penumbra=1.-smoothstep(-.035,.128,field.w);
    float shade=WORD_SHADOW*(.46*contact+.69*penumbra)*(1.-released(shadowLocal,release))*(1.-alpha);
    color+=shade*vec3(.034,.028,.07);
    alpha+=shade;
    float r=released(glint,release),pulse=pow(max(0.,4.*r*(1.-r)),10.);
    vec2 offset=(local-glint)/pixel;
    float diamond=exp(-1.45*(abs(offset.x)+abs(offset.y))),rays=exp(-abs(offset.x)*4.-abs(offset.y)*.7)+exp(-abs(offset.y)*4.-abs(offset.x)*.7);
    float glintAlpha=step(.84,hash1(glintHash^2u))*step(glintField,0.)*pulse*min(.95,diamond*.65+rays*.32)*step(clipLeft,local.x)*(1.-step(clipRight,local.x));
    color=color*(1.-glintAlpha)+mix(pigment,vec3(1.),.45)*glintAlpha;
    alpha+=glintAlpha*(1.-alpha);
    return vec4(color,alpha);
}
