in vec2 sheetCoord;
flat in vec4 glyphPose;
flat in vec2 glyphScale;
flat in int row;
flat in vec2 sliceBounds;
flat in vec3 gathering;
in float opacity;
void mainImage(out vec4 fragColor,in vec2 fragCoord){
    // Recover the glyph's own em coordinates from the plane position so the ink
    // atlas is sampled per fragment and stays crisp under any camera angle.
    vec2 plane=glyph3D!=0?layoutPoint(sheetCoord):sheetCoord;
    float mid=.5*(sliceBounds.x+sliceBounds.y);
    vec2 local=(plane-glyphPose.xy)/glyphPose.z;
    float c=cos(glyphPose.w),s=sin(glyphPose.w);
    vec2 raw=vec2(c*local.x+s*local.y,-s*local.x+c*local.y)/max(vec2(.0001),glyphScale);
    vec2 inkCoord=vec2(mid,.28)+raw;
    float pixel=max(length(dFdx(inkCoord)),length(dFdy(inkCoord)));
    float release=clamp((iTime-wordTimes[row].y)/RELEASE,0.,1.);
    vec4 ink=paintInk(row,inkCoord,release,pixel,sliceBounds.x,sliceBounds.y,gathering);
    fragColor=ink*opacity;
}
