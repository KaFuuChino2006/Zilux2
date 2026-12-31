in vec4 radiance;
in vec4 trail;
void mainImage(out vec4 fragColor,in vec2 fragCoord) {
    vec2 v=gl_PointCoord*2.-1.;
    vec2 p=vec2(dot(v,vec2(trail.x,-trail.y)),dot(v,trail.yx));
    float r=length(p);
    float core=exp(-dot(p*p,vec2(6.,14.+55.*trail.w))*(1.+trail.z*6.));
    float rays=exp(-42.*min(abs(v.x),abs(v.y))-3.4*r);
    float light=core+.15*exp(-6.*r*r)+rays*trail.z;
    // 预乘覆盖：不透明模式下画布 alpha 已由合成通道写成 1，这里的 alpha 只对透明背景生效。
    vec3 rgb=min(radiance.rgb*radiance.a*light,vec3(1.));
    float alpha=clamp(max(rgb.r,max(rgb.g,rgb.b)),0.,1.);
    fragColor=vec4(rgb,alpha);
}
