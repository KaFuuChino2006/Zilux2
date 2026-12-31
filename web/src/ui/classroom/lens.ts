import * as T from 'three';

// A linear-light buffer keeps the glare of the windows separate from the
// shadows. The depth pass softens only desks very close to the camera.
export function lens(renderer: T.WebGLRenderer) {
  const hdr = renderer.extensions.has('EXT_color_buffer_float');
  const target = new T.WebGLRenderTarget(1, 1, {
    type: hdr ? T.HalfFloatType : T.UnsignedByteType,
    samples: Math.min(4, renderer.capabilities.maxSamples),
    depthTexture: new T.DepthTexture(1, 1),
    generateMipmaps: true, minFilter: T.LinearMipmapLinearFilter,
  });
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 2);
  const effect = new T.ShaderMaterial({
    depthTest: false, depthWrite: false,
    uniforms: {
      picture: { value: target.texture }, depth: { value: target.depthTexture },
      resolution: { value: new T.Vector2() }, clipRange: { value: new T.Vector2() },
      daylight: { value: 1 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }`,
    fragmentShader: `
      uniform sampler2D picture, depth;
      uniform vec2 resolution, clipRange;
      uniform float daylight;
      varying vec2 vUv;
      float zAt(vec2 p){
        float z=texture2D(depth,p).r;
        return clipRange.x*clipRange.y / mix(clipRange.y,clipRange.x,z);
      }
      void main(){
        float z = zAt(vUv);
        float r = resolution.y/900.;
        float blur = (1.-smoothstep(.39,1.55,z))*1.65;
        vec3 col = textureLod(picture,vUv,blur).rgb;
        // Short-range creases around the base of furniture and wall fittings.
        float shadow = 0.;
        vec2 radius = vec2(5.,0.)*r;
        for(int i=0;i<8;i++){
          float dz = z-zAt(vUv+radius/resolution);
          shadow += smoothstep(.015,.08,dz)*(1.-smoothstep(.11,.58,dz));
          radius = mat2(.707,.707,-.707,.707)*radius;
        }
        col *= 1.-.065*shadow;
        vec3 bloom = .56*textureLod(picture,vUv,3.4).rgb+.44*textureLod(picture,vUv,5.55).rgb;
        col += max(bloom-.43,0.)*.34;
        vec2 q = vUv-.5;
        col += vec3(.045,.087,.108) * daylight * pow(max(0.,1.-length((vUv-vec2(.09,.68))*vec2(1.78,1.))),3.);
        col *= (1.04-.57*dot(q,q));
        col = max(vec3(0.),(col-.168)*1.15+.168);
        col += vec3(.006,.012,.032)*(1.-smoothstep(.0,.37,col.g));
        col = mix(vec3(dot(col,vec3(.22,.68,.10))),col,1.085);
        gl_FragColor = vec4(col,1.);
        #include <colorspace_fragment>
      }`,
  });
  const quad = new T.Mesh(new T.PlaneGeometry(2, 2), effect);
  quad.frustumCulled = false;
  return {
    render(scene: T.Scene, eye: T.PerspectiveCamera, light: number) {
      const { width, height } = renderer.domElement;
      target.setSize(width, height);
      effect.uniforms.clipRange.value.set(eye.near, eye.far);
      effect.uniforms.resolution.value.set(width, height);
      effect.uniforms.daylight.value = [1, .62, .22][light];
      renderer.setRenderTarget(target);
      renderer.render(scene, eye);
      renderer.setRenderTarget(null);
      renderer.render(quad, camera);
    },
    dispose() { quad.geometry.dispose(); effect.dispose(); target.dispose(); },
  };
}
