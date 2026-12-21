in vec4 radiance;
in vec4 trail;
void mainImage(out vec4 fragColor,in vec2 fragCoord) {
    vec2 v=gl_PointCoord*2.-1.;
    vec2 p=vec2(dot(v,vec2(trail.x,-trail.y)),dot(v,trail.yx));
    float r=length(p);
    float core=exp(-dot(p*p,vec2(6.,14.+55.*trail.w))*(1.+trail.z*6.));
    float rays=exp(-42.*min(abs(v.x),abs(v.y))-3.4*r);
    float light=core+.15*exp(-6.*r*r)+rays*trail.z;
    fragColor=vec4(radiance.rgb*radiance.a*light,0.);
}
