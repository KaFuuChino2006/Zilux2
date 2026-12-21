// letter weight, higher is bolder
// The same material covers settled words and entering glyphs.
uniform float WORD_SHADOW,bevel,letterTint;
uniform vec4 sandStyle; // finish, luster, foil, motion

// Sample the word's SDF inside one glyph's cell. Decoration offsets may reach
// past the cell; continue the distance field there so shadow tails taper
// naturally instead of ending on a slice boundary.
float cellField(int w,vec2 p,vec2 bounds){
    float outside=max(max(bounds.x-p.x,p.x-bounds.y),0.);
    vec2 q=vec2(clamp(p.x,bounds.x,bounds.y),p.y);
    float edge=wordInk(iChannel1,w,q)-.501-.0038*step(.5,sandStyle.x);
    if(outside<=0.)return edge;
    // Outside the slice, distance is measured from the inked part of its edge.
    // Adding a flat horizontal offset to a negative edge value would make the
    // whole padded strip glow (a visible rectangle) wherever a cut crosses ink.
    float gap=max(0.,edge);
    return sqrt(outside*outside+gap*gap);
}

// Shared by the resting word atlas and the entering glyph quads.
// clipLeft/clipRight delimit the glyph cell inside a flushed (padded) flight quad.
vec4 paintInk(int w,vec2 local,float release,float pixel,float clipLeft,float clipRight,vec3 gathering){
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
    pigment/=max(.001,max(pigment.r,max(pigment.g,pigment.b)));
    float aa=max(.003,.64*pixel);
    float dissolve=released(local,release);
    // Solid ink stays inside its own cell: tails use the continued field, while
    // a neighbouring glyph is never redrawn as the slices pull apart.
    float inkField=local.x<clipLeft||local.x>clipRight?1.:field.x;
    float alpha=(1.-smoothstep(-aa,aa,inkField))*(1.-dissolve);
    if(min(field.x,field.w)>.15 && glintField>0.)return vec4(0.);
    float fill=1.,front=0.;
    float seed=wordTimes[w].x*19.;
    ivec2 fleck=ivec2(floor(local*74.));
    float grain=hash1(hashCell(fleck,uint(1000.*wordTimes[w].x)));
    // Powder lands as a fine skeleton, followed by a continuous meniscus.
    if(gathering.y>.5 && gathering.x<1.) {
        vec2 pos=local-vec2(.5*(clipLeft+clipRight),.28);
        float hit=sandRank(pos,gathering.y,gathering.z);
        float t=gathering.x-hit;
        float crust=smoothstep(-.03,.026,inkField);
        float arrival=t+.104*(grain-.5)+.083*crust;
        fill=smoothstep(-.107,.075,arrival);
        front=smoothstep(-.145,-.02,t)*(1.-smoothstep(.0,.16,t));
        alpha*=fill;
    }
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
    float gold=step(1.5,sandStyle.x);
    vec3 metal=pearl(pigment,gold);
    float flow=0.;
    if(sandStyle.x>.5) {
        float sung=wordTimes[w].w*words[w].w;
        float q=local.x-sung+.15*(local.y-.26);
        float life=smoothstep(-.18,.04,iTime-wordTimes[w].x)*(1.-smoothstep(.0,.32,release));
        flow=exp(-19.*q*q)*life;
        float y=local.y+.033*sin(6.1*local.x+.7*iTime)+.022*sin(seed+local.x*2.7+iTime);
        // Thin changing bands refract the same colour as the spent pigment.
        float ribbon=exp(-135.*(y-.39)*(y-.39));
        float low=exp(-64.*(y-.14)*(y-.14));
        vec3 tintColor=mix(mix(vec3(1.,.89,.77),pigment,.72),vec3(.98,.54,.12),gold);
        float dye=letterTint*(.30+.74*(1.-height)+.59*low);
        vec3 porcelain=mix(vec3(.99,.99,1.),tintColor,clamp(dye,0.,.9));
        vec3 gilt=mix(vec3(.98,.56,.19),vec3(1.,.956,.75),.18+.52*height+.30*ribbon);
        gilt=mix(gilt,pigment,letterTint*.22);
        vec3 body=mix(porcelain,gilt,gold);
        body=mix(body,pigment,.83*released(local,1.32*release));
        float enamel=1.-smoothstep(.0,.034,abs(field.x));
        float ridge=clamp((field.z-field.x)*41.-(field.y-field.x)*17.,-1.,1.);
        float depth=min(1.3,bevel*.098);
        float facets=pow(grain,8.)*(.47+.53*cos(grain*92.+iTime*3.+local.y*7.));
        vec3 reflectionTint=mix(metal,vec3(1.),.47);
        color=body*(1.-.14*enamel*depth-.058*low);
        color+=depth*enamel*ridge*.41*reflectionTint;
        color+=sandStyle.z*(facets*.53-.047)*mix(metal,vec3(1.),.57);
        color+=sandStyle.y*(ribbon*.159+.46*flow+.19*flow*enamel)*reflectionTint;
        color=mix(color,metal,front*.56);
        // Pinpoint reflections stay on the same speck of foil as the camera moves.
        if(sandStyle.z>0. && field.x<.09) {
            ivec2 tile=ivec2(floor(local/.162));
            uint id=hashCell(tile,uint(1000.*wordTimes[w].x));
            float phase=hash1(id)*TAU;
            vec2 jewel=(vec2(tile)+.5+.22*vec2(sin(phase),cos(phase)))*.162;
            float twinkle=pow(.5+.5*cos(iTime*4.3+phase*7.),18.);
            vec2 p=abs((local-jewel)*14.);
            float star=exp(-40.*min(p.x,p.y)-3.8*max(p.x,p.y))+.53*exp(-12.*dot(p,p));
            float shine=step(cellField(w,jewel,bounds),0.)*star*twinkle*sandStyle.z;
            flow+=shine*3.4;
            color+=shine*vec3(1.,.98,.86);
        }
    }
    color=clamp(color,0.,1.)*alpha;
    // Optional soft contact shadow, using the continued field near cell edges.
    float contact=1.-smoothstep(-.008,.042,field.x);
    float penumbra=1.-smoothstep(-.035,.128,field.w);
    float shade=WORD_SHADOW*(.46*contact+.69*penumbra)*(1.-released(shadowLocal,release))*(1.-alpha)*fill;
    if(sandStyle.x>.5)shade*=1.+.42*contact;
    shade=min(shade,1.-alpha);
    color+=shade*vec3(.034,.028,.07);
    alpha+=shade;
    float light=(.56*front+.34*flow*fill*sandStyle.y)*(1.-dissolve);
    float halo=light*exp(-max(0.,field.x)*24.)*(1.-alpha);
    color+=metal*halo;
    alpha+=.42*halo;
    float r=released(glint,release),pulse=pow(max(0.,4.*r*(1.-r)),10.);
    vec2 offset=(local-glint)/pixel;
    float diamond=exp(-1.45*(abs(offset.x)+abs(offset.y))),rays=exp(-abs(offset.x)*4.-abs(offset.y)*.7)+exp(-abs(offset.y)*4.-abs(offset.x)*.7);
    float glintAlpha=step(.84,hash1(glintHash^2u))*step(glintField,0.)*pulse*min(.95,diamond*.65+rays*.32)*step(clipLeft,local.x)*(1.-step(clipRight,local.x));
    color=color*(1.-glintAlpha)+mix(pigment,vec3(1.),.45)*glintAlpha;
    alpha+=glintAlpha*(1.-alpha);
    return vec4(color,alpha);
}
