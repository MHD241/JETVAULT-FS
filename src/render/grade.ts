// Cinematic colour grading for the whole frame: HDR render -> grade (contrast, saturation, warm highlights / cool shadows,
// soft vignette, slight bloom-like highlight lift) -> ACES tone mapping and sRGB. Replaces the plain "render straight to screen".

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

const GradeShader = {
  uniforms: { tDiffuse: { value: null as THREE.Texture | null }, uContrast: { value: 1.14 }, uSat: { value: 1.06 }, uWarm: { value: 0.05 }, uVig: { value: 0.24 }, uNight: { value: 0 }, uExp: { value: 1.0 }, uSunUv: { value: new THREE.Vector3(0.5, 0.5, 0) } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uContrast, uSat, uWarm, uVig, uNight, uExp; uniform vec3 uSunUv; varying vec2 vUv;
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb * uExp;
      // sun glare: a warm veil that grows as you look towards the sun, plus a faint lens streak
      if (uSunUv.z > 0.01) {
        vec2 d = (vUv - uSunUv.xy) * vec2(1.7, 1.0);
        float r = length(d);
        float veil = 0.55 * exp(-r * 3.2) + 1.1 * exp(-r * 11.0) + 0.6 * exp(-r * 30.0); // strong sun shine: wide veil + hot core
        float streak = 0.25 * exp(-abs(d.y) * 55.0) * exp(-abs(d.x) * 1.6) + 0.15 * exp(-abs(d.x) * 70.0) * exp(-abs(d.y) * 1.3); // soft light streaks
        float look = exp(-r * 2.2);                                  // 1 when the sun is dead ahead, fading as it leaves the view
        c += vec3(1.0, 0.86, 0.62) * (veil * (1.0 + 4.0 * look) + streak * (1.0 + 2.0 * look)) * uSunUv.z * (1.0 - uNight);
        c = mix(c, vec3(1.6, 1.45, 1.2), clamp(look * look * 0.55 * uSunUv.z, 0.0, 0.7) * (1.0 - uNight));   // washes the whole picture out toward white, like being dazzled
      }
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      // contrast about a mid-grey in linear light (pivot 0.18), keeps highlights from clipping because tone mapping follows
      c = max(vec3(0.0), (c - 0.35) * uContrast + 0.35);
      // split toning: warm highlights, cool shadows
      float hi = smoothstep(0.25, 1.4, l), lo = 1.0 - smoothstep(0.0, 0.35, l);
      c *= mix(vec3(1.0), vec3(1.0 + uWarm, 1.0 + uWarm * 0.45, 1.0 - uWarm * 0.9), hi);
      c *= mix(vec3(1.0), vec3(1.0 - 0.05, 1.0 - 0.01, 1.0 + 0.08), lo * (1.0 - uNight));
      // saturation
      float g = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(g), c, uSat);
      // vignette
      vec2 d = vUv - 0.5; float v = 1.0 - uVig * smoothstep(0.35, 0.85, length(d) * 1.25);
      gl_FragColor = vec4(c * v, 1.0);
    }`,
};

export class Grade {
  readonly composer: EffectComposer;
  private pass: ShaderPass;
  private smaa: SMAAPass;
  private sharp: ShaderPass;
  private ao: GTAOPass | null = null;
  private bloom: UnrealBloomPass | null = null;
  enabled = true;

  constructor(private renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    const size = renderer.getSize(new THREE.Vector2()), pr = renderer.getPixelRatio();
    const rt = new THREE.WebGLRenderTarget(size.x * pr, size.y * pr, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, rt);
    this.composer.addPass(new RenderPass(scene, camera));
    // ambient occlusion: contact darkening where surfaces meet (under the aircraft, between buildings, in tree canopies)
    if (!new URLSearchParams(location.search).has('noao')) {
      const ao = new GTAOPass(scene, camera, size.x * pr, size.y * pr);
      ao.output = GTAOPass.OUTPUT.Default;
      ao.updateGtaoMaterial({ radius: 1.2, distanceExponent: 1.0, thickness: 2.0, scale: 1.0, samples: 16 });
      ao.blendIntensity = 0.7;
      this.ao = ao;
      this.composer.addPass(ao);
    }
    // bloom is OFF by default (same as the old ?nobloom look); add ?bloom to the URL to bring it back for comparison
    if (new URLSearchParams(location.search).has('bloom')) {
      this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.05, 0.3, 1.6);
      this.composer.addPass(this.bloom);
    }
    this.pass = new ShaderPass(GradeShader);
    this.composer.addPass(this.pass);
    this.composer.addPass(new OutputPass());
    // SMAA on the finished picture: smooths shimmering edges (thin lines, alpha-tested trees, shader edges) much more sharply than FXAA
    this.smaa = new SMAAPass();
    this.composer.addPass(this.smaa);
    // gentle contrast-adaptive sharpening so the picture is crisp after the edge smoothing
    this.sharp = new ShaderPass({
      uniforms: { tDiffuse: { value: null }, uPx: { value: new THREE.Vector2(1 / (size.x * pr), 1 / (size.y * pr)) }, uAmt: { value: 0.45 } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform sampler2D tDiffuse; uniform vec2 uPx; uniform float uAmt; varying vec2 vUv;
        void main() {
          vec3 c = texture2D(tDiffuse, vUv).rgb;
          vec3 n = texture2D(tDiffuse, vUv + vec2(0.0, uPx.y)).rgb, s = texture2D(tDiffuse, vUv - vec2(0.0, uPx.y)).rgb;
          vec3 e = texture2D(tDiffuse, vUv + vec2(uPx.x, 0.0)).rgb, w = texture2D(tDiffuse, vUv - vec2(uPx.x, 0.0)).rgb;
          vec3 mn = min(c, min(min(n, s), min(e, w))), mx = max(c, max(max(n, s), max(e, w)));
          vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, 0.0001), 0.0, 1.0));
          vec3 k = -amp * mix(0.125, 0.2, uAmt);
          gl_FragColor = vec4(clamp((c + (n + s + e + w) * k) / (1.0 + 4.0 * k), 0.0, 1.0), 1.0);
        }`,
    });
    this.composer.addPass(this.sharp);
  }
  /** Effects budget: 'min' = grading only, 'mid' = same as min while bloom is off, 'full' = + ambient occlusion. */
  setQuality(fx: 'min' | 'mid' | 'full') { if (this.ao) this.ao.enabled = fx === 'full'; if (this.bloom) this.bloom.enabled = fx !== 'min'; }
  setCamera(camera: THREE.Camera) { (this.composer.passes[0] as RenderPass).camera = camera; if (this.ao) this.ao.camera = camera as THREE.PerspectiveCamera; }
  setSize(w: number, h: number) { this.composer.setPixelRatio(this.renderer.getPixelRatio()); this.composer.setSize(w, h); const pr = this.renderer.getPixelRatio(); this.sharp.uniforms.uPx.value.set(1 / (w * pr), 1 / (h * pr)); }
  set(night: number, strength = 1, sunUv?: THREE.Vector3) {
    const u = this.pass.uniforms;
    if (sunUv) (u.uSunUv.value as THREE.Vector3).copy(sunUv);
    u.uExp.value = 1.0 - 0.2 * night;
    u.uNight.value = night;
    u.uContrast.value = 1 + 0.14 * strength; u.uSat.value = 1 + 0.06 * strength; u.uWarm.value = 0.05 * strength; u.uVig.value = 0.24 * strength;
  }
  render() { this.composer.render(); }
}
