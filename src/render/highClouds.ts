// High cloud layers: flat sheets of cloud far above the aircraft (streaky ice cloud at about 9.5 km, small cotton-ball cells at about 6 km).
// The patterns are fixed in world coordinates, so they move past you as you fly, drift with the wind, and you can climb above or below them.

import * as THREE from 'three';

const FRAG_FN = `
float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y); }
float fbm5(vec2 p) { float a = 0.5, s = 0.0; for (int k = 0; k < 5; k++) { s += a * vn(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }`;

export class HighClouds {
  readonly group = new THREE.Group();
  private mats: THREE.ShaderMaterial[] = [];

  constructor(scene: THREE.Scene) {
    const mk = (kind: number, alt: number) => {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uSunD: { value: new THREE.Vector3(0, 1, 0) }, uTwi: { value: 0 }, uDay: { value: 1 }, uCam: { value: new THREE.Vector3() }, uKind: { value: kind } },
        vertexShader: `
          #include <common>
          #include <logdepthbuf_pars_vertex>
          varying vec3 vW;
          void main() {
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vW = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
            #include <logdepthbuf_vertex>
          }`,
        fragmentShader: `
          #include <common>
          #include <logdepthbuf_pars_fragment>
          uniform float uTime; uniform vec3 uSunD; uniform float uTwi; uniform float uDay; uniform vec3 uCam; uniform float uKind;
          varying vec3 vW;
          ${FRAG_FN}
          void main() {
            #include <logdepthbuf_fragment>
            vec2 p = vW.xz + vec2(uTime * 8.0, uTime * 2.0);
            float dens;
            if (uKind < 0.5) {
              float n = fbm5(vec2(p.x / 9000.0, p.y / 2600.0) + vec2(3.1, 1.7));
              dens = smoothstep(0.54, 0.74, n) * (0.25 + 0.75 * smoothstep(0.35, 0.7, fbm5(vec2(p.x / 2500.0, p.y / 600.0) + 9.0))) * 0.8;
            } else {
              float n = fbm5(p / 1000.0 + 5.0);
              dens = smoothstep(0.55, 0.75, n) * smoothstep(0.42, 0.72, fbm5(p / 14000.0 + 2.0)) * 0.7;
            }
            vec3 vdir = normalize(vW - uCam);
            float fade = (1.0 - smoothstep(60000.0, 170000.0, distance(vW.xz, uCam.xz))) * smoothstep(0.0, 0.06, abs(vdir.y));
            float a = dens * fade;
            if (a < 0.01) discard;
            float tw = clamp(uTwi * 1.6, 0.0, 1.0);
            float side = pow(max(dot(normalize(vdir.xz + 1e-5), normalize(uSunD.xz + 1e-5)), 0.0), 2.0);
            float core = 0.78 + 0.3 * smoothstep(0.0, 0.7, dens);   // thin edges a touch darker, thick middles brighter
            vec3 col = core * mix(vec3(1.0), mix(vec3(1.0, 0.72, 0.5), vec3(1.0, 0.55, 0.65), 0.45 * (1.0 - side)), tw) * (0.85 + 0.45 * side * tw) * uDay;
            gl_FragColor = vec4(col, a);
          }`,
        transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide,
      });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(300000, 300000, 1, 1).rotateX(-Math.PI / 2), mat);
      m.position.y = alt; m.frustumCulled = false; m.renderOrder = 3;
      this.group.add(m); this.mats.push(mat);
    };
    mk(0, 9500); mk(1, 6000);
    scene.add(this.group);
  }

  update(cam: THREE.Vector3, sunDir: THREE.Vector3, twi: number, dayLight: number, simTime: number, visible: boolean) {
    this.group.visible = visible;
    if (!visible) return;
    this.group.position.set(cam.x, 0, cam.z);
    for (const m of this.mats) {
      const u = m.uniforms;
      u.uTime.value = simTime; u.uSunD.value.copy(sunDir); u.uTwi.value = twi; u.uDay.value = dayLight; u.uCam.value.copy(cam);
    }
  }
}
