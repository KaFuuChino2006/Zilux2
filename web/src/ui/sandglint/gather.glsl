// The grain and its destination on the distance field use the same local
// clock. This stays attached to the letter during camera and phrase motion.
float sandRank(vec2 pos, float route, float seed) {
    float wave=.07*sin(12.*pos.x+5.*pos.y+seed*TAU)+.038*sin(26.*pos.y+9.*pos.x);
    float order=pos.y+.5;
    if(route>2.5) order=.9-abs(pos.x)*1.63+.16*sin(pos.y*7.+seed*TAU);
    else if(route>1.5) order=length(pos)*1.75+.07*sin(atan(pos.y,pos.x)*3.+seed*TAU);
    return .38+.43*clamp(order+wave,0.,1.);
}
vec3 pearl(vec3 pigment, float gold) {
    return mix(mix(vec3(1.,.858,.67),pigment,.51),vec3(1.,.624,.195),gold);
}
