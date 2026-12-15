import { vertex } from './inkMath';
import type { overlapStyleOf } from '../overlapSettings';

export function lensLabel(value:number) {
    return value === 0 ? '平面' : (value > 0 ? '凹入 ' : '凸出 ') + Math.abs(value).toFixed(2);
}

export function printPass(pixi:typeof import('pixi.js'),style:Pick<ReturnType<typeof overlapStyleOf>,
    'postProcessLensDistortion'|'postProcessRgbShift'|'postProcessGrain'|'postProcessContrast'|'postProcessVignette'>) {
    const {postProcessLensDistortion:bend,postProcessRgbShift:shift,postProcessGrain:grain,
        postProcessContrast:contrast,postProcessVignette:edge}=style;
    return new pixi.Filter({
        glProgram:pixi.GlProgram.from({name:'zilux-page',vertex,fragment:`
        precision highp float;
        in vec2 vTextureCoord;
        uniform sampler2D uTexture;
        uniform vec4 uInputSize;
        uniform vec4 uOutputFrame;
        uniform vec4 uInputClamp;
        uniform vec4 uPrint;
        uniform float uEdge;
        out vec4 finalColor;
        void main(){
            vec2 size = uOutputFrame.zw*uInputSize.zw;
            vec2 p = vTextureCoord / size - .5;
            float radius = dot(p,p);
            // Positive presets bow inwards. Pin the four edges so no pixels
            // are stretched from the texture border, even at maximum strength.
            vec2 edgeWeight = max(vec2(0.), 1. - 4.*p*p);
            float inward = 1. + uPrint.x * .22 * edgeWeight.x * edgeWeight.y;
            float outward = 1. / (1. + max(0., -uPrint.x) * max(0., .5-radius) * .83);
            vec2 uv = (.5+p*(uPrint.x >= 0. ? inward : outward))*size;
            uv = clamp(uv,uInputClamp.xy,uInputClamp.zw);
            vec4 ink = texture(uTexture,uv);
            if(uPrint.y>0.) {
                vec2 delta = vec2(uInputSize.z*uPrint.y*3.,0.);
                ink.r=texture(uTexture,clamp(uv+delta,uInputClamp.xy,uInputClamp.zw)).r;
                ink.b=texture(uTexture,clamp(uv-delta,uInputClamp.xy,uInputClamp.zw)).b;
            }
            float noise=fract(52.982 * fract(dot(gl_FragCoord.xy,vec2(.06711,.00584))))-.5;
            ink.rgb += (ink.rgb-.5*ink.a)*uPrint.w + uPrint.z*noise*ink.a;
            ink.rgb *= 1.-uEdge*smoothstep(.05,.5,radius);
            finalColor=vec4(clamp(ink.rgb,vec3(0.),vec3(ink.a)),ink.a);
        }`}),
        resources:{inkUniforms:{uPrint:{value:new Float32Array([bend,shift,grain,contrast]),type:'vec4<f32>'},
            uEdge:{value:edge,type:'f32'}}},resolution:'inherit',
    });
}
