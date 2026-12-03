// Airliner visuals from the converted packs in public/models/airliners (tools/airliners/convert.mjs): body-frame geometry (x nose, y right, z down, metres),
// one mesh per material. Static (no moving surfaces or gear animation). Models: "A350 V5" by Newbie99999993, "Lufthansa Airbus A340-600" by Dave Love
// SketchFab and "Airbus A320-200" by Dlourine, all CC BY 4.0.
import * as THREE from 'three';
import type { Aircraft } from '../sim/fdm/aircraft';
import type { FlightControls } from '../sim/controls';

interface MatMeta { name: string; map: string; color: number[]; opacity: number; metal: number; rough: number; n: number; ni: number; pos: number; nrm: number; uv: number; idx: number }

export async function buildPack(base: string, id: string, doubleSided = false): Promise<THREE.Group> {
  const out = new THREE.Group();
    const [meta, bin] = await Promise.all([fetch(base + id + '.json').then((r) => r.json()), fetch(base + id + '.bin').then((r) => r.arrayBuffer())]);
    const tl = new THREE.TextureLoader(), texs = new Map<string, THREE.Texture>();
    const tex = (n: string) => { let t = texs.get(n); if (!t) { t = tl.load(base + n); t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; texs.set(n, t); } return t; };
    for (const m of meta.materials as MatMeta[]) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bin, m.pos, m.n * 3), 3));
      g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(bin, m.nrm, m.n * 3), 3, true));
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(bin, m.uv, m.n * 2), 2));
      g.setIndex(new THREE.BufferAttribute(new Uint32Array(bin, m.idx, m.ni), 1));
      g.computeBoundingSphere();
      const glass = m.opacity < 0.98;
      const mat = new THREE.MeshStandardMaterial({
        map: m.map ? tex(m.map) : null, color: m.map ? 0xffffff : new THREE.Color().setRGB(m.color[0], m.color[1], m.color[2], THREE.LinearSRGBColorSpace),
        metalness: Math.min(m.metal, 0.4), roughness: Math.max(m.rough, 0.35), transparent: glass, opacity: glass ? Math.max(0.35, m.opacity) : 1, side: glass || doubleSided ? THREE.DoubleSide : THREE.FrontSide,
      });
      if (doubleSided && !glass) { mat.metalness = 0; mat.roughness = Math.max(mat.roughness, 0.75); mat.envMapIntensity = 0.15; mat.userData.envI = 0.15; mat.emissive.set(0xffffff); mat.emissiveMap = mat.map; mat.color.multiplyScalar(0.25); mat.userData.deck = true; } // flight deck: the outdoor sky reflection turned everything blue
      let mat2: THREE.Material = mat;
      if (!doubleSided) mat2 = upgradeMaterial(mat, m, glass, id);
      const mesh = new THREE.Mesh(g, mat2); mesh.castShadow = !glass; mesh.receiveShadow = true;
      out.add(mesh);
    }
    return out;
}


const WHEEL_ANGLE_N = { value: 0 }, WHEEL_ANGLE_M = { value: 0 };
const WHEEL_MATS = new Set(['Material.034', 'Material.035', 'Material.036', 'Material.037', 'Material.039', 'Material.040', 'Material.043', 'Material.044', 'Material.045', 'Material.046', 'Material.047', 'Material.048', 'Material.049', 'Material.050', 'Material.055']);

/** Glossy clear-coated paint, dark glossy glass and (for the plain white A320) an invented livery painted in the shader. */
function upgradeMaterial(mat: THREE.MeshStandardMaterial, m: MatMeta, glass: boolean, id: string): THREE.Material {
  const lum = 0.2126 * mat.color.r + 0.7152 * mat.color.g + 0.0722 * mat.color.b;
  const textured = !!mat.map;
  const p = new THREE.MeshPhysicalMaterial({ map: mat.map, color: mat.color, side: mat.side, transparent: mat.transparent, opacity: mat.opacity, name: m.name });
  if (glass) { p.roughness = 0.05; p.metalness = 0; p.clearcoat = 1; p.clearcoatRoughness = 0.03; p.envMapIntensity = 1.4; return p; }
  if (textured || lum > 0.8) { p.roughness = 0.28; p.metalness = Math.min(0.35, m.metal); p.clearcoat = 0.9; p.clearcoatRoughness = 0.12; p.envMapIntensity = 1.5; }
  else if (lum < 0.06) { p.roughness = 0.12; p.metalness = 0; p.clearcoat = 0.6; p.clearcoatRoughness = 0.1; p.envMapIntensity = 0.9; }   // windows, black trim
  else { p.roughness = 0.4; p.metalness = Math.max(0.3, m.metal); p.clearcoat = 0.3; p.envMapIntensity = 1.2; }
  if (id === 'a320' && WHEEL_MATS.has(m.name)) {
    // wheels and tyres spin: vertices near the wheel axis turn about the lateral axis with the flight model's wheel angle
    const nose = m.name === 'Material.034' || m.name === 'Material.035' || m.name === 'Material.036' || m.name === 'Material.037';
    const cx = nose ? 13.7 : 1.1, cz = nose ? 3.4 : 3.2, R = nose ? 0.6 : 0.75;
    p.onBeforeCompile = (sh) => {
      sh.uniforms.uWA = nose ? WHEEL_ANGLE_N : WHEEL_ANGLE_M;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uWA;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          { vec2 d = vec2(transformed.x - ${cx.toFixed(2)}, transformed.z - ${cz.toFixed(2)});
            if (length(d) < ${R.toFixed(2)}) { float c = cos(uWA), s = sin(uWA); transformed.x = ${cx.toFixed(2)} + d.x * c - d.y * s; transformed.z = ${cz.toFixed(2)} + d.x * s + d.y * c; } }`);
    };
    p.customProgramCacheKey = () => 'a320wheel' + (nose ? 'n' : 'm');
    return p;
  }
  if (id === 'a320' && !textured && lum > 0.8) {
    // invented livery (no real airline): dark blue fin and engine lips, a blue cheat line under the windows, grey belly
    const fin = m.name === 'Material.033';
    p.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vLivP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvLivP = position;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vLivP;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          vec3 navy = vec3(0.025, 0.07, 0.24);
          ${fin ? 'diffuseColor.rgb = navy;' : `
          float band = smoothstep(0.0, 0.05, vLivP.z + 0.46) * (1.0 - smoothstep(0.0, 0.05, vLivP.z + 0.2));
          float belly = smoothstep(0.55, 0.9, vLivP.z);
          float tail = (1.0 - smoothstep(-15.0, -13.0, vLivP.x)) * (1.0 - smoothstep(-2.0, -1.2, vLivP.z));
          float body = step(abs(vLivP.y), 2.3) * step(-17.0, vLivP.x) * step(vLivP.x, 18.9);
          diffuseColor.rgb = mix(diffuseColor.rgb, navy, clamp(band * 0.95 + tail, 0.0, 1.0) * body);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.64, 0.68), belly * body * 0.85);`}`);
    };
    p.customProgramCacheKey = () => 'a320liv' + (fin ? 'f' : 'b');
  }
  return p;
}

export class AirlinerModel {
  readonly root = new THREE.Group();
  landingLight = new THREE.SpotLight(0xffffff, 0);
  private body = new THREE.Group();
  constructor(private id: string) { this.root.name = 'airliner ' + id; this.root.add(this.body); this.landingLight.visible = false; this.root.add(this.landingLight, this.landingLight.target); }

  private lights: { pts: THREE.Points; kind: 'nav' | 'strobe' | 'beacon' }[] = [];
  async load(base = './models/airliners/') { this.body.add(await buildPack(base, this.id)); this.addLights(); }

  /** Navigation (red left, green right), white strobes and the red beacon, placed from the model's own extremes. */
  private addLights() {
    let rTip: THREE.Vector3 | null = null, lTip: THREE.Vector3 | null = null, tail: THREE.Vector3 | null = null, topZ = 0;
    const v = new THREE.Vector3();
    this.body.traverse((o) => {
      const m = o as THREE.Mesh; if (!m.isMesh) return;
      const a = m.geometry.getAttribute('position');
      for (let i = 0; i < a.count; i++) {
        v.fromBufferAttribute(a, i);
        if (!rTip || v.y > rTip.y) rTip = v.clone();
        if (!lTip || v.y < lTip.y) lTip = v.clone();
        if (!tail || v.x < tail.x) tail = v.clone();
        if (Math.abs(v.y) < 0.4 && Math.abs(v.x) < 4 && v.z < topZ) topZ = v.z;
      }
    });
    if (!rTip || !lTip || !tail) return;
    const cv = document.createElement('canvas'); cv.width = cv.height = 64;
    const g = cv.getContext('2d')!, gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.7)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(cv);
    const add = (pos: THREE.Vector3, color: number, size: number, kind: 'nav' | 'strobe' | 'beacon') => {
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute([pos.x, pos.y, pos.z], 3));
      const pts = new THREE.Points(geo, new THREE.PointsMaterial({ color, size, sizeAttenuation: false, map: tex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
      pts.frustumCulled = false; pts.visible = false; this.body.add(pts); this.lights.push({ pts, kind });
    };
    const r = rTip as THREE.Vector3, l = lTip as THREE.Vector3, t = tail as THREE.Vector3;
    add(new THREE.Vector3(r.x, r.y - 0.3, r.z), 0x20ff40, 9, 'nav'); add(new THREE.Vector3(l.x, l.y + 0.3, l.z), 0xff2020, 9, 'nav');
    add(new THREE.Vector3(r.x, r.y - 0.3, r.z), 0xffffff, 12, 'strobe'); add(new THREE.Vector3(l.x, l.y + 0.3, l.z), 0xffffff, 12, 'strobe'); add(new THREE.Vector3(t.x + 0.3, 0, t.z), 0xffffff, 12, 'strobe');
    add(new THREE.Vector3(2, 0, topZ - 0.15), 0xff2010, 11, 'beacon');
  }


  /** The nose landing light (same behaviour as the 737's): on while the landing-light switch and the battery are on, brighter at night. The model is otherwise static. */
  private lightReady = false;
  private t = 0;
  update(ac: Aircraft, c: FlightControls, dt: number, night: number) {
    this.t += dt;
    if (this.id === 'a320') { WHEEL_ANGLE_N.value = -(ac.gearStates[0]?.wheelAngle ?? 0); WHEEL_ANGLE_M.value = -(((ac.gearStates[1]?.wheelAngle ?? 0) + (ac.gearStates[2]?.wheelAngle ?? 0)) / 2); }
    const pow = c.masterBattery, strobe = c.strobes && pow && (this.t % 1.2) < 0.07, beacon = c.beacon && pow && (this.t % 1.0) < 0.12;
    for (const L of this.lights) L.pts.visible = L.kind === 'nav' ? c.navLights && pow : L.kind === 'strobe' ? strobe : beacon;
    if (!this.lightReady) {
      const nose = ({ a320: 18.8, a340: 37.7, a350: 36.9, c17: 26.5 } as Record<string, number>)[this.id] ?? 18;
      const L = this.landingLight; L.position.set(nose - 6, 0, 1.4); L.target.position.set(nose + 90, 0, 4); L.angle = 0.2; L.penumbra = 0.4; L.distance = 1500; L.decay = 1.4; L.color.set(0xfff4e0);
      this.lightReady = true;
    }
    this.landingLight.visible = true;
    this.landingLight.intensity = c.landingLight && c.masterBattery ? 9000 * (0.3 + night) : 0;
  }
  setCockpitView(inCockpit: boolean) { this.body.visible = !inCockpit; }
}

/** No flight-deck model for these airliners: the cockpit view is an outside view from the pilot's eye with the airframe hidden. */
/** Where the supplied A320 flight deck sits in each airliner's body frame (offset from its A320 position). The A340 has no deck of its own: it gets the A320's (same Airbus layout) moved to its longer nose. */
const DECK_AT: Record<string, [number, number, number, string]> = { a320: [0, 0, 0, 'a320_cockpit'], a340: [18.9, 0, -0.3, 'a320_cockpit'], a350: [18.1, 0, -0.35, 'a320_cockpit'], c17: [0, 0, 0, 'c17_cockpit'] };
export class AirlinerCockpit {
  readonly root = new THREE.Group(); private started = false;
  /** the flight deck is only fetched when the cockpit view is first used; only the A320 has one (the supplied deck, airframe cut away) */
  constructor(private id = '') {}
  update(_dt: number, night: number) {
    // the deck is lit by the game's blue sky light only; a texture-coloured self-light keeps its real colours (dimmer at night)
    this.root.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined; if (m && m.userData?.deck) m.emissiveIntensity = 0.8 - 0.1 * night; });
    const at = DECK_AT[this.id]; if (this.started || !at) return;
    this.started = true;
    this.root.position.set(at[0], at[1], at[2]);
    buildPack('./models/airliners/', at[3], true).then((g) => this.root.add(g)).catch((e) => console.warn('A320 flight deck not loaded', e));
  }
}
