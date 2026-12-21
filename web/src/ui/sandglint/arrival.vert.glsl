#version 300 es
precision highp float;
precision highp int;
layout(location=0) in vec4 sliceInfo; // atlas row, glyph slice left/right edges, opacity
layout(location=1) in vec4 poseA;     // letterPose x, y, rotation, scaleX
layout(location=2) in vec4 poseB;     // scaleY, progress, route, seed
uniform vec3 iResolution;
uniform vec4 words[24];
uniform int glyph3D;
uniform mat3 glyphBasis;
uniform vec3 glyphEye;
uniform mat3 basis;
uniform vec3 EYE;
const float CAM_ZOOM=2.41421342;
const float SHEET_Y=.04;
// 3D mode: position on the pigment sheet (affine on the plane, so it interpolates
// perspective-correctly). 2D mode: the original layout coordinate.
out vec2 sheetCoord;
// Layout-space glyph centre, height and rotation, flat per slice, so the fragment
// can recover the glyph's own em coordinates exactly under any camera angle.
flat out vec4 glyphPose;
flat out vec2 glyphScale;
flat out int row;
flat out vec2 sliceBounds;
flat out vec3 gathering;
out float opacity;
void main(){
    row=int(sliceInfo.x);
    vec4 word=words[row];
    float mid=.5*(sliceInfo.y+sliceInfo.z);
    vec2 corner=vec2(gl_VertexID&1,gl_VertexID>>1);
    // Pad each slice so its light spill and soft shadow have room to finish;
    // the fragment shader keeps the solid ink inside sliceInfo.yz.
    float pad=min(.5,.46+.04*max(.08,sliceInfo.z-sliceInfo.y));
    vec2 inkCoord=vec2(mix(sliceInfo.y-pad,sliceInfo.z+pad,corner.x),mix(-.78,1.50,corner.y));
    sliceBounds=sliceInfo.yz;
    gathering=poseB.yzw;
    opacity=sliceInfo.w;
    vec2 local=(inkCoord-vec2(mid,.28))*vec2(poseA.w,poseB.x);
    float c=cos(poseA.z),s=sin(poseA.z);
    vec2 center=word.xy+word.z*(vec2(mid,.28)+poseA.xy);
    vec2 layoutPos=center+word.z*mat2(c,s,-s,c)*local;
    glyphPose=vec4(center,word.z,poseA.z);
    glyphScale=vec2(poseA.w,poseB.x);
    if(glyph3D!=0){
        // Layout coordinate -> pigment sheet through the fixed reference camera.
        vec3 ray=glyphBasis[2]*CAM_ZOOM+glyphBasis[0]*layoutPos.x+glyphBasis[1]*layoutPos.y;
        float along=(SHEET_Y-glyphEye.y)/ray.y;
        vec2 q=glyphEye.xz+along*ray.xz;
        sheetCoord=q;
        // Sheet point -> clip space through the live camera with real perspective.
        vec3 v=vec3(q.x,SHEET_Y,q.y)-EYE;
        gl_Position=vec4(dot(v,basis[0])*(iResolution.y/iResolution.x),dot(v,basis[1]),0.,dot(v,basis[2])/CAM_ZOOM);
    }else{
        sheetCoord=layoutPos;
        gl_Position=vec4(layoutPos*vec2(iResolution.y/iResolution.x,1.),0.,1.);
    }
}
