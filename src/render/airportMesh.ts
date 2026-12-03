// Airport rendering from real data: runway with ICAO markings, taxiway/apron pavement
// (painted into the terrain overlay so it lies exactly on the physics surface), taxiway
// centrelines, runway/taxiway lighting and an optically correct PAPI.

import { PRO } from '../config';
import * as THREE from 'three';
import { AirportData, Runway, TAXIWAY_HALF_WIDTH } from '../world/airport';
import { Terrain } from '../world/terrain';
import { TerrainOverlay } from './terrainMesh';

const OVERLAY_PX = 4096;

/**
 * Ground paint (lines, markings) is drawn on top of the terrain mesh. With a logarithmic depth buffer polygonOffset does
 * nothing, and the terrain mesh at distance is coarser than the real ground, so the paint sank out of sight. Pull the
 * painted fragments slightly towards the camera in depth instead (about 0.4 m at 100 m, growing with distance).
 */
/** Painted-marking materials: dimmed at night so the white paint does not glow blue against the dark asphalt like lit squares on the floor. */
const paintMats: THREE.MeshStandardMaterial[] = [];
function paintOnTop<T extends THREE.Material>(mat: T): T {
  if ((mat as unknown as THREE.MeshStandardMaterial).isMeshStandardMaterial) paintMats.push(mat as unknown as THREE.MeshStandardMaterial);
  mat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <logdepthbuf_fragment>', '#include <logdepthbuf_fragment>\n#ifdef USE_LOGDEPTHBUF\n gl_FragDepth -= 3.5e-4;\n#endif');
  };
  mat.customProgramCacheKey = () => 'paintOnTop';
  return mat;
}

export function buildPavementOverlay(ap: AirportData): TerrainOverlay {
  // square around all paved features
  const xs: number[] = [], ys: number[] = [];
  for (const t of ap.taxiways) for (const [x, y] of t) { xs.push(x); ys.push(y); }
  for (const a of ap.aprons) for (const [x, y] of a) { xs.push(x); ys.push(y); }
  for (const r of ap.runways) for (const e of r.ends) { xs.push(e.x); ys.push(e.y); }
  const minX = Math.min(...xs) - 150, maxX = Math.max(...xs) + 150;
  const minY = Math.min(...ys) - 150, maxY = Math.max(...ys) + 150;
  const size = Math.max(maxX - minX, maxY - minY);
  const e0 = (minX + maxX) / 2 - size / 2, n0 = (minY + maxY) / 2 - size / 2;
  const cv = document.createElement('canvas');
  cv.width = cv.height = OVERLAY_PX;
  const g = cv.getContext('2d')!;
  const k = OVERLAY_PX / size;
  const P = (x: number, y: number): [number, number] => [(x - e0) * k, OVERLAY_PX - (y - n0) * k];
  g.clearRect(0, 0, OVERLAY_PX, OVERLAY_PX);
  // aprons: concrete
  g.fillStyle = 'rgb(128,126,120)';
  for (const a of ap.aprons) {
    g.beginPath();
    a.forEach(([x, y], i) => { const [px, py] = P(x, y); if (i) g.lineTo(px, py); else g.moveTo(px, py); });
    g.closePath(); g.fill();
  }
  // taxiways: asphalt with shoulders
  g.lineJoin = 'round'; g.lineCap = 'round';
  for (const [w, col] of [[TAXIWAY_HALF_WIDTH * 2 + 7, 'rgb(118,116,108)'], [TAXIWAY_HALF_WIDTH * 2, 'rgb(84,84,82)']] as const) {
    g.strokeStyle = col; g.lineWidth = w * k;
    for (const t of ap.taxiways) {
      g.beginPath();
      t.forEach(([x, y], i) => { const [px, py] = P(x, y); if (i) g.lineTo(px, py); else g.moveTo(px, py); });
      g.stroke();
    }
  }
  // runway strip underneath the runway mesh (avoids grass showing at the edges)
  for (const rw of ap.runways) {
    if (rw.surface === 'grass') continue;
    const [a, b] = rw.ends;
    const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy);
    const ux = dx / L, uy = dy / L;
    g.strokeStyle = 'rgb(80,80,78)'; g.lineWidth = (rw.width + 6) * k; g.lineCap = 'butt';
    g.beginPath();
    g.moveTo(...P(a.x - ux * 60, a.y - uy * 60)); g.lineTo(...P(b.x + ux * 60, b.y + uy * 60));
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.NoColorSpace; // converted to linear in the shader
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return { texture: tex, e0, n0, size };
}

/** Road network overlay (Overture/OSM road segments) around the airport. */
export function buildRoadOverlay(roads: [string, [number, number][]][], cx = 0, cy = 0, size = 18000): TerrainOverlay {
  const e0 = cx - size / 2, n0 = cy - size / 2, px = 4096;
  const cv = document.createElement('canvas');
  cv.width = cv.height = px;
  const g = cv.getContext('2d')!;
  const k = px / size;
  const width: Record<string, number> = { motorway: 32, trunk: 24, primary: 17, secondary: 13, tertiary: 10.5, residential: 8.5, unclassified: 7.5, living_street: 6.5, service: 5.5 };   // wider than life: a 6 m pixel could not show a 5 m street, and the city should read as streets
  const order = ['service', 'living_street', 'unclassified', 'residential', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway'];
  g.lineCap = 'round'; g.lineJoin = 'round';
  for (const cls of order) {
    g.strokeStyle = cls === 'motorway' || cls === 'trunk' ? 'rgb(52,53,56)' : 'rgb(66,67,70)';
    g.lineWidth = Math.max(1, width[cls] * k);
    g.beginPath();
    for (const [c, pts] of roads) {
      if (c !== cls) continue;
      pts.forEach(([x, y], i) => { const X = (x - e0) * k, Y = px - (y - n0) * k; if (i) g.lineTo(X, Y); else g.moveTo(X, Y); });
    }
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 8;
  return { texture: tex, e0, n0, size };
}

/** Runway markings texture in runway coordinates (u across, v along from end[0]). */
/** Mown grass strip: light mown centre with mowing stripes, white edge lines, threshold bars and runway numbers. */
function grassRunwayTexture(rw: Runway) {
  const W = 128, H = 2048;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d')!;
  g.fillStyle = 'rgb(128,158,66)'; g.fillRect(0, 0, W, H);
  const stripes = 24;
  for (let i = 0; i < stripes; i++) { g.fillStyle = i % 2 ? 'rgba(190,214,112,0.5)' : 'rgba(104,136,52,0.45)'; g.fillRect(10, (i * H) / stripes, W - 20, H / stripes); }
  g.fillStyle = 'rgba(255,255,255,0.85)';
  g.fillRect(3, 0, 6, H); g.fillRect(W - 9, 0, 6, H); // edge lines (about 1.4 m wide)
  g.fillRect(3, 0, W - 6, 8); g.fillRect(3, H - 8, W - 6, 8); // threshold bars (about 4 m)
  const ends = rw.ends;
  ends.forEach((e, i) => {
    g.save();
    // image row 0 is the far end (v = 1); end[0] is at the bottom, text is turned so it reads from the approach end
    if (i === 0) g.translate(W / 2, H - 150); else { g.translate(W / 2, 150); g.rotate(Math.PI); }
    g.scale(-1, 0.5); // u runs right-to-left across the mesh, so mirror the glyphs
    g.fillStyle = 'rgba(255,255,255,0.92)';
    g.font = '700 84px Arial, Helvetica, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(e.ident, 0, 0);
    g.restore();
  });
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

function runwayTexture(rw: Runway) {
  const W = 1024, H = 8192;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d')!;
  const mx = W / rw.width; // px per metre across
  const my = H / rw.length; // px per metre along
  // asphalt with subtle wear
  g.fillStyle = 'rgb(58,58,58)';
  g.fillRect(0, 0, W, H);
  for (let i = 0; i < 9000; i++) {
    const v = 40 + Math.random() * 40;
    g.fillStyle = `rgba(${v},${v},${v},0.35)`;
    g.fillRect(Math.random() * W, Math.random() * H, 1 + Math.random() * 3, 1 + Math.random() * 6);
  }
  // wear: patched and repaved strips, long tyre streaks along the wheel tracks, sealed cracks, oil drips, and a slightly lighter centre strip
  {
    const rr = (() => { let sd = 7; return () => ((sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0) / 4294967296); })();
    for (let i = 0; i < 70; i++) {                                   // repaved patches: slightly different shades of grey
      const v = 46 + rr() * 26, w = (1.5 + rr() * 8) * mx, h = (6 + rr() * 70) * my;
      g.fillStyle = `rgba(${v},${v},${v + 1},0.5)`; g.fillRect(rr() * (W - w), rr() * (H - h), w, h);
    }
    for (let i = 0; i < 26; i++) {                                   // long wheel-track streaks
      const u = (0.3 + rr() * 0.4) * W, len = (40 + rr() * 260) * my;
      g.fillStyle = `rgba(20,20,20,${0.10 + rr() * 0.14})`; g.fillRect(u, rr() * (H - len), (0.25 + rr() * 0.5) * mx, len);
    }
    g.lineWidth = 1.4;
    for (let i = 0; i < 260; i++) {                                  // cracks and sealed joints
      let x = rr() * W, y = rr() * H;
      g.strokeStyle = `rgba(14,14,14,${0.35 + rr() * 0.3})`; g.beginPath(); g.moveTo(x, y);
      const horiz = rr() < 0.5;
      for (let k = 0; k < 5; k++) { x += (horiz ? 14 + rr() * 22 : (rr() - 0.5) * 14); y += (horiz ? (rr() - 0.5) * 14 : 14 + rr() * 22); g.lineTo(x, y); }
      g.stroke();
    }
    for (let i = 0; i < 40; i++) {                                   // oil drips
      const x = (0.35 + rr() * 0.3) * W, y = rr() * H, r = (0.2 + rr() * 0.5) * mx;
      g.fillStyle = 'rgba(8,8,10,0.45)'; g.beginPath(); g.ellipse(x, y, r, r * (1.5 + rr() * 3), 0, 0, 6.2832); g.fill();
    }
    g.strokeStyle = 'rgba(8,8,8,0.28)'; g.lineWidth = 0.35 * mx;     // transverse paving joints every 25 m
    for (let m = 25; m < rw.length; m += 25) { g.beginPath(); g.moveTo(0, m * my); g.lineTo(W, m * my); g.stroke(); }
  }
  // tyre rubber deposits in touchdown zones
  const rubber = (from: number) => {
    const grd = g.createLinearGradient(0, from * my, 0, (from + 500) * my);
    grd.addColorStop(0, 'rgba(15,15,15,0)'); grd.addColorStop(0.3, 'rgba(12,12,12,0.8)'); grd.addColorStop(1, 'rgba(15,15,15,0)');
    g.fillStyle = grd;
    g.fillRect(W * 0.3, from * my, W * 0.4, 500 * my);
  };
  const white = 'rgb(232,232,228)';
  // v measured from end[0]; draw each end in its own direction
  const drawEnd = (ident: string, displaced: number, flip: boolean) => {
    const V = (m: number) => (flip ? H - m * my : m * my); // metres from this end -> px
    const rect = (u0: number, m0: number, wu: number, lm: number) => {
      const y0 = V(m0), y1 = V(m0 + lm);
      g.fillRect(u0 * mx, Math.min(y0, y1), wu * mx, Math.abs(y1 - y0));
    };
    rubber(flip ? rw.length - displaced - 750 : displaced + 250);
    g.fillStyle = white;
    // displaced threshold: arrows on centreline and transverse bar
    if (displaced > 5) {
      for (let m = 20; m < displaced - 20; m += 50) {
        rect(rw.width / 2 - 0.45, m, 0.9, 25);
        // arrow head
        const yTip = V(m + 30), yBase = V(m + 22);
        g.beginPath(); g.moveTo((rw.width / 2) * mx, yTip); g.lineTo((rw.width / 2 - 2) * mx, yBase); g.lineTo((rw.width / 2 + 2) * mx, yBase); g.closePath(); g.fill();
      }
      rect(0.5, displaced - 1.8, rw.width - 1, 1.8);
    }
    // threshold piano keys: 12 stripes (1.8 m) for a 45 m runway, wider centre gap
    for (let i = 0; i < 6; i++) {
      rect(2.0 + i * 3.4, displaced + 6, 1.8, 30);
      rect(rw.width - 3.8 - i * 3.4, displaced + 6, 1.8, 30);
    }
    // designator
    g.save();
    const yNum = V(displaced + 48);
    g.translate((rw.width / 2) * mx, yNum);
    if (!flip) g.rotate(Math.PI);
    g.scale(mx, my);
    g.font = 'bold 9px Arial';
    g.textAlign = 'center'; g.textBaseline = 'top';
    g.fillText(ident.padStart(2, '0').split('').join(' '), 0, 0, 12);
    g.restore();
    // touchdown zone markings (pairs) at 150 m intervals and aiming point at 400 m
    for (const [m, bars] of [[150, 3], [300, 3], [450, 2], [600, 2], [750, 1], [900, 1]] as const) {
      for (let b = 0; b < bars; b++) {
        rect(rw.width / 2 - 4 - b * 1.6 - 1.2, displaced + m, 1.2, 22.5);
        rect(rw.width / 2 + 4 + b * 1.6, displaced + m, 1.2, 22.5);
      }
    }
    rect(rw.width / 2 - 9 - 6, displaced + 400, 6, 50);
    rect(rw.width / 2 + 9, displaced + 400, 6, 50);
  };
  drawEnd(rw.ends[0].ident, rw.ends[0].displaced, false);
  drawEnd(rw.ends[1].ident, rw.ends[1].displaced, true);
  g.fillStyle = white;
  // centreline 30 m stripes, 20 m gaps
  for (let m = rw.ends[0].displaced + 100; m < rw.length - rw.ends[1].displaced - 100; m += 50) {
    g.fillRect((rw.width / 2 - 0.45) * mx, m * my, 0.9 * mx, 30 * my);
  }
  // edge lines
  g.fillRect(0.4 * mx, 0, 0.9 * mx, H);
  g.fillRect((rw.width - 1.3) * mx, 0, 0.9 * mx, H);
  // ---- surface wear over everything (paint included): weathered, patched, cracked, stained asphalt
  let seed = 12345; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  // paint wear: knock small chips out of the white paint
  g.globalCompositeOperation = 'source-atop';
  for (let i = 0; i < 26000; i++) { const v = 45 + rnd() * 25; g.fillStyle = `rgba(${v},${v},${v + 2},${0.18 + rnd() * 0.35})`; g.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 3, 1 + rnd() * 5); }
  g.globalCompositeOperation = 'source-over';
  // repair patches: rectangles of slightly different asphalt
  for (let i = 0; i < 70; i++) { const w = (2 + rnd() * 6) * mx, h = (4 + rnd() * 18) * my, x = rnd() * (W - w), y = rnd() * (H - h), v = 38 + rnd() * 22; g.fillStyle = `rgba(${v},${v},${v},0.5)`; g.fillRect(x, y, w, h); g.strokeStyle = 'rgba(15,15,15,0.5)'; g.lineWidth = 1.5; g.strokeRect(x, y, w, h); }
  // slab joints: transverse every 25 m, longitudinal every 7.5 m, thin dark lines with a light edge
  g.lineWidth = 1.6;
  for (let m = 12; m < rw.length; m += 25) { g.strokeStyle = 'rgba(12,12,12,0.55)'; g.beginPath(); g.moveTo(0, m * my); g.lineTo(W, m * my); g.stroke(); g.strokeStyle = 'rgba(120,120,120,0.18)'; g.beginPath(); g.moveTo(0, m * my + 2); g.lineTo(W, m * my + 2); g.stroke(); }
  for (let u = 7.5; u < rw.width; u += 7.5) { g.strokeStyle = 'rgba(12,12,12,0.4)'; g.beginPath(); g.moveTo(u * mx, 0); g.lineTo(u * mx, H); g.stroke(); }
  // cracks
  g.lineWidth = 1.1; g.strokeStyle = 'rgba(8,8,8,0.55)';
  for (let i = 0; i < 260; i++) { let x = rnd() * W, y = rnd() * H; g.beginPath(); g.moveTo(x, y); for (let k = 0; k < 8; k++) { x += (rnd() - 0.5) * 26; y += (rnd() - 0.3) * 22; g.lineTo(x, y); } g.stroke(); }
  // tyre rubber: dark streaks in both wheel tracks through each touchdown zone, and heavy build-up right at the thresholds
  for (const flip of [false, true]) {
    for (let zone = 300; zone < 900; zone += 14) for (const off of [-3.2, 3.2, -8.5, 8.5]) {
      const a = (zone + rnd() * 10) * my, y0 = flip ? H - a : a, x = (rw.width / 2 + off + (rnd() - 0.5) * 2.2) * mx, len = (6 + rnd() * 40) * my * (flip ? -1 : 1);
      g.fillStyle = `rgba(10,10,10,${0.1 + rnd() * 0.18})`; g.fillRect(x, y0, (0.4 + rnd() * 0.9) * mx, len);
    }
  }
  // oil stains
  for (let i = 0; i < 120; i++) { const x = rnd() * W, y = rnd() * H, r = (0.3 + rnd() * 1.2) * mx; const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, 'rgba(8,8,10,0.45)'); gr.addColorStop(1, 'rgba(8,8,10,0)'); g.fillStyle = gr; g.fillRect(x - r, y - r, 2 * r, 2 * r); }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 16;
  tex.flipY = false; // canvas row 0 = runway end[0] (uv.y = 0)
  return tex;
}

export interface PapiUnit { pos: THREE.Vector3; angle: number; light: number }

export class AirportRenderer {
  readonly group = new THREE.Group();
  private lightMat: THREE.ShaderMaterial;
  private papi: { units: PapiUnit[]; colors: THREE.BufferAttribute; points: THREE.Points }[] = [];
  /** 0 = lights off (day), 1 = full intensity (night / low visibility). */
  lightLevel = 0;

  constructor(private ap: AirportData, private terrain: Terrain) {
    this.group.name = 'airport';
    this.lightMat = new THREE.ShaderMaterial({
      uniforms: { uLevel: { value: 1 }, uScale: { value: 1 }, uTime: { value: 0 } },
      vertexShader: `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        attribute vec3 color; attribute float size; attribute float always; attribute float fl;
        uniform float uLevel; uniform float uScale; uniform float uTime;
        varying vec3 vColor; varying float vA;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          #include <logdepthbuf_vertex>
          float d = -mv.z;
          float lvl = max(uLevel, always);
          // fl > 0: sequenced flasher ('rabbit') on the approach centreline; fl = distance from the threshold / 900 m, the flash runs toward the runway twice a second
          float fx = 1.0;
          if (fl > 0.0) { float ph = fract((uTime - (1.0 - fl) * 0.28) / 0.5); fx = smoothstep(0.0, 0.04, ph) * (1.0 - smoothstep(0.07, 0.2, ph)); lvl = max(lvl, 0.9) * fx; }
          vA = lvl;
          vColor = color;
          gl_PointSize = clamp(size * uScale * 900.0 / max(d, 1.0), 1.5, 24.0) * (0.35 + 0.65 * lvl) * (fl > 0.0 ? (0.4 + 0.6 * fx) : 1.0);
        }`,
      fragmentShader: `
        #include <common>
        #include <logdepthbuf_pars_fragment>
        varying vec3 vColor; varying float vA;
        void main() {
          #include <logdepthbuf_fragment>
          #ifdef USE_LOGDEPTHBUF
          gl_FragDepth -= 6.0e-4;   // like the paint: pulled slightly towards the camera, so the coarse terrain mesh cannot hide the lights from a low eye (a cockpit on the runway)
          #endif
          vec2 p = gl_PointCoord - 0.5;
          float r = length(p);
          float core = smoothstep(0.5, 0.0, r);
          float glow = exp(-r * r * 18.0);
          float a = (core * 0.6 + glow) * vA;
          if (a < 0.02) discard;
          gl_FragColor = vec4(vColor * (1.0 + 2.0 * glow), a);
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    for (const rw of ap.runways) this.buildRunway(rw);
    this.buildTaxiwayLines();
    this.buildFence();
    this.buildLights();
  }

  private h(e: number, n: number) { return this.terrain.heightAt(e, n); }

  private buildRunway(rw: Runway) {
    const [a, b] = rw.ends;
    const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy);
    const ux = dx / L, uy = dy / L, px = uy, py = -ux; // right-hand perpendicular
    const seg = Math.ceil(L / 10);
    const across = [0, 0.25, 0.5, 0.75, 1];
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    for (let i = 0; i <= seg; i++) {
      const t = i / seg;
      for (const s of across) {
        const off = (s - 0.5) * rw.width;
        const e = a.x + ux * L * t + px * off, n = a.y + uy * L * t + py * off;
        pos.push(e, this.h(e, n) + 0.04, -n);
        uv.push(1 - s, t);
      }
    }
    const m = across.length;
    for (let i = 0; i < seg; i++) for (let j = 0; j < m - 1; j++) {
      const p0 = i * m + j, p1 = p0 + 1, p2 = p0 + m, p3 = p2 + 1;
      idx.push(p0, p2, p1, p1, p2, p3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    // make sure faces point up regardless of runway direction
    const nrm = g.getAttribute('normal');
    if (nrm.getY(0) < 0) { g.setIndex(idx.map((_, k) => idx[k - (k % 3) + [0, 2, 1][k % 3]])); g.computeVertexNormals(); }
    const mat = paintOnTop(new THREE.MeshStandardMaterial({
      map: rw.surface === 'grass' ? grassRunwayTexture(rw) : runwayTexture(rw), roughness: rw.surface === 'grass' ? 1 : 0.85, metalness: 0,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
    }));
    const mesh = new THREE.Mesh(g, mat);
    mesh.receiveShadow = true;
    mesh.name = `runway ${rw.id}`;
    this.group.add(mesh);
  }

  /** Yellow stand lead-in line (70 m, along the parking heading) ending in a stop bar at each gate's stop mark. */
  addLeadIns(sites: { east: number; north: number; heading: number }[]) {
    const pos: number[] = [], idx: number[] = [];
    const quad = (cx: number, cy: number, ax: number, ay: number, len0: number, len1: number, hw: number) => {
      // strip along (ax, ay) from len0 to len1 (m from the stop mark), half-width hw; right vector = (ay, -ax)
      const rx = ay * hw, ry = -ax * hw, v = pos.length / 3;
      for (const [l, s] of [[len0, -1], [len0, 1], [len1, -1], [len1, 1]] as const) {
        const e = cx + ax * l + rx * s, n = cy + ay * l + ry * s;
        pos.push(e, this.h(e, n) + 0.07, -n);
      }
      idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
    };
    for (const s of sites) {
      const ax = -Math.sin(s.heading), ay = -Math.cos(s.heading); // from the stop mark back along the approach
      for (let l = 0; l < 70; l += 7) quad(s.east, s.north, ax, ay, l, Math.min(70, l + 5), 0.3);
      quad(s.east, s.north, ax, ay, -0.3, 0.3, 4); // stop bar across the line
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, paintOnTop(new THREE.MeshStandardMaterial({ color: 0xf0c020, roughness: 0.7, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6 })));
    mesh.name = 'stand lead-in lines';
    this.group.add(mesh);
  }

  private buildTaxiwayLines() {
    const pos: number[] = [], idx: number[] = [];
    // centreline (0.64 m wide) plus a double solid edge line on each side (0.22 m each), like real taxiway markings
    const OFFS: [number, number][] = [[0, 0.32], [TAXIWAY_HALF_WIDTH - 0.55, 0.11], [TAXIWAY_HALF_WIDTH - 0.95, 0.11], [-(TAXIWAY_HALF_WIDTH - 0.55), 0.11], [-(TAXIWAY_HALF_WIDTH - 0.95), 0.11]];
    for (const [off, w] of OFFS) for (const line of this.ap.taxiways) {
      // resample every 4 m so the line follows the terrain
      const pts: [number, number][] = [];
      for (let i = 0; i + 1 < line.length; i++) {
        const [x0, y0] = line[i], [x1, y1] = line[i + 1];
        const L = Math.hypot(x1 - x0, y1 - y0);
        const n = Math.max(1, Math.ceil(L / 4));
        for (let k = 0; k < n; k++) pts.push([x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n]);
      }
      pts.push(line[line.length - 1]);
      const base = pos.length / 3;
      for (let i = 0; i < pts.length; i++) {
        const [x, y] = pts[i];
        const [xa, ya] = pts[Math.max(0, i - 1)], [xb, yb] = pts[Math.min(pts.length - 1, i + 1)];
        const dx = xb - xa, dy = yb - ya, L = Math.hypot(dx, dy) || 1;
        const ux = -dy / L, uy = dx / L, cx = x + ux * off, cy = y + uy * off;
        const nx = ux * w, ny = uy * w;
        pos.push(cx + nx, this.h(cx + nx, cy + ny) + 0.05, -(cy + ny));
        pos.push(cx - nx, this.h(cx - nx, cy - ny) + 0.05, -(cy - ny));
        if (i > 0) {
          const p = base + (i - 1) * 2;
          idx.push(p, p + 1, p + 2, p + 1, p + 3, p + 2);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const mat = paintOnTop(new THREE.MeshStandardMaterial({
      color: 0xd8a920, roughness: 0.7, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6,
    }));
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = 'taxiway centrelines';
    this.group.add(mesh);
  }

  /** Perimeter security fence along the airport boundary: chain-link mesh with posts, 2.4 m high. */
  private buildFence() {
    const bd = this.ap.boundary;
    if (!bd || bd.length < 3) return;
    const cv = document.createElement('canvas'); cv.width = cv.height = 64;
    const g = cv.getContext('2d')!; g.clearRect(0, 0, 64, 64); g.strokeStyle = 'rgba(150,155,160,0.95)'; g.lineWidth = 2.2;
    g.beginPath(); for (let i = -1; i <= 1; i++) { g.moveTo(0, i * 64); g.lineTo(64, i * 64 + 64); g.moveTo(0, i * 64 + 64); g.lineTo(64, i * 64); } g.stroke();
    const tex = new THREE.CanvasTexture(cv); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.anisotropy = 4; tex.colorSpace = THREE.SRGBColorSpace;
    const H = 2.4, pos: number[] = [], uv: number[] = [], idx: number[] = [], posts: [number, number][] = [];
    let run = 0;
    for (let i = 0; i < bd.length; i++) {
      const [x0, y0] = bd[i], [x1, y1] = bd[(i + 1) % bd.length], L = Math.hypot(x1 - x0, y1 - y0);
      const n = Math.max(1, Math.ceil(L / 8));
      for (let k = 0; k <= n; k++) {
        const t = k / n, x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t, h0 = this.h(x, y), d = run + L * t;
        pos.push(x, h0 - 0.1, -y, x, h0 + H, -y); uv.push(d / 1.1, 0, d / 1.1, H / 1.1);
        if (k > 0) { const p = pos.length / 3 - 4; idx.push(p, p + 1, p + 2, p + 1, p + 3, p + 2); }
        if (k < n && (k % 1 === 0)) posts.push([x, y]);
      }
      run += L;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geo.setIndex(idx);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.4, side: THREE.DoubleSide, fog: true }));
    mesh.name = 'perimeter fence'; mesh.frustumCulled = false; this.group.add(mesh);
    const pm = new THREE.InstancedMesh(new THREE.BoxGeometry(0.1, H + 0.2, 0.1).translate(0, H / 2, 0), new THREE.MeshStandardMaterial({ color: 0x6b7077, roughness: 0.6, metalness: 0.5 }), posts.length);
    const m4 = new THREE.Matrix4();
    posts.forEach(([x, y], i) => { m4.makeTranslation(x, this.h(x, y) - 0.1, -y); pm.setMatrixAt(i, m4); });
    pm.frustumCulled = false; this.group.add(pm);
  }

  private buildLights() {
    const pos: number[] = [], col: number[] = [], size: number[] = [], always: number[] = [], flash: number[] = [];
    const add = (e: number, n: number, c: [number, number, number], s = 1, alw = 0, hgt = 0.35, fl = 0) => {
      pos.push(e, this.h(e, n) + hgt, -n); col.push(...c); size.push(s); always.push(alw); flash.push(fl);
    };
    for (const rw of this.ap.runways) {
      if (rw.surface === 'grass') continue; // unlit grass strip
      const [a, b] = rw.ends;
      const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy);
      const ux = dx / L, uy = dy / L, px = uy, py = -ux;
      const off = rw.width / 2 + 1.5;
      for (let m = 0; m <= L; m += PRO ? 30 : 60) {
        for (const s of [-1, 1]) add(a.x + ux * m + px * off * s, a.y + uy * m + py * off * s, [1, 0.95, 0.8], PRO ? 2.2 : 1, PRO ? 0.15 : 0, 0.35);   // pro: edge lights bigger, faintly visible even before dark
      }
      // threshold (green) and runway end (red) bars at both ends, including displaced thresholds
      for (const [end, dir] of [[a, 1], [b, -1]] as const) {
        const tx = end.x + ux * dir * end.displaced, ty = end.y + uy * dir * end.displaced;
        for (let k = -6; k <= 6; k++) {
          add(tx + px * k * 3.5, ty + py * k * 3.5, [0.2, 1, 0.35], 1.2);
          add(end.x + px * k * 3.5 - ux * dir * 1, end.y + py * k * 3.5 - uy * dir * 1, [1, 0.12, 0.1], 1.1);
        }
        if (!PRO) {
          // simple approach light centreline (barrettes every 30 m out to 600 m)
          for (let m = 30; m <= 600; m += 30) {
            for (let k = -2; k <= 2; k++) add(end.x - ux * dir * m + px * k * 1.2, end.y - uy * dir * m + py * k * 1.2, [1, 0.95, 0.8], 1, 0, 1.5);
          }
        } else {
        // approach lighting (ALSF-2 style): centreline barrettes every 30 m out to 900 m, crossbars at 150 / 300 / 450 / 600 / 750 m,
        // red side rows over the last 270 m, and sequenced flashers from 300 m outward. Faintly visible in daylight too.
        const W: [number, number, number] = [1, 0.95, 0.82], R: [number, number, number] = [1, 0.14, 0.1];
        const at = (m: number, lat: number, c: [number, number, number], sz: number, alw: number, hgt = 1.5, fl = 0) =>
          add(end.x - ux * dir * m + px * lat, end.y - uy * dir * m + py * lat, c, sz, alw, hgt, fl);
        for (let m = 30; m <= 900; m += 30) {
          for (let k = -2; k <= 2; k++) at(m, k * 1.0, W, 1.9, 0.55);
          if (m >= 300) at(m, 0, [1, 1, 1], 4.2, 0, 1.9, m / 900);
          if (m <= 270) for (const sgn of [-1, 1]) for (const l of [9, 10.5, 12]) at(m, sgn * l, R, 1.7, 0.45);
        }
        for (const [m, half, step] of [[150, 9, 1.8], [300, 15, 1.5], [450, 6, 1.5], [600, 6, 1.5], [750, 6, 1.5]] as const) {
          for (let l = -half; l <= half + 1e-6; l += step) if (Math.abs(l) > 2.5) at(m, l, W, 1.8, 0.5);
        }
        // runway centreline lights and touchdown-zone bars
        for (let m = 0; m <= L; m += 15) add(end.x + ux * dir * m, end.y + uy * dir * m, W, 1.7, 0, 0.3);
        for (let m = 60; m <= 900; m += 60) for (const sgn of [-1, 1]) for (const l of [5.5, 7, 8.5]) add(tx + ux * dir * m + px * sgn * l, ty + uy * dir * m + py * sgn * l, W, 0.9, 0, 0.3);
        }
      }
    }
    // taxiway edge (blue)
    for (const line of this.ap.taxiways) {
      for (let i = 0; i + 1 < line.length; i++) {
        const [x0, y0] = line[i], [x1, y1] = line[i + 1];
        const L = Math.hypot(x1 - x0, y1 - y0);
        const nx = -(y1 - y0) / L, ny = (x1 - x0) / L;
        for (let m = 0; m < L; m += 45) {
          const x = x0 + ((x1 - x0) * m) / L, y = y0 + ((y1 - y0) * m) / L;
          for (const s of [-1, 1]) add(x + nx * (TAXIWAY_HALF_WIDTH + 1) * s, y + ny * (TAXIWAY_HALF_WIDTH + 1) * s, [0.2, 0.35, 1], PRO ? 1.5 : 0.7);
        }
        if (PRO) for (let m = 0; m < L; m += 30) add(x0 + ((x1 - x0) * m) / L, y0 + ((y1 - y0) * m) / L, [0.2, 1, 0.35], 1.5, 0, 0.3);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('size', new THREE.Float32BufferAttribute(size, 1));
    g.setAttribute('always', new THREE.Float32BufferAttribute(always, 1));
    g.setAttribute('fl', new THREE.Float32BufferAttribute(flash, 1));
    {
      // the light fixtures themselves, visible in daylight: a small grey base with a yellow lens (as in the real edge-light rows)
      const fixtures: number[] = [];
      for (const rw of this.ap.runways) {
        if (rw.surface === 'grass') continue;
        const [a, b] = rw.ends, dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy), ux = dx / L, uy = dy / L, px = uy, py = -ux, off = rw.width / 2 + 1.5;
        for (let m = 0; m <= L; m += 60) for (const sd of [-1, 1]) fixtures.push(a.x + ux * m + px * off * sd, a.y + uy * m + py * off * sd);
      }
      if (fixtures.length) {
        const base = new THREE.CylinderGeometry(0.16, 0.2, 0.28, 8).translate(0, 0.14, 0), lens = new THREE.CylinderGeometry(0.1, 0.1, 0.1, 8).translate(0, 0.33, 0);
        const bm = new THREE.InstancedMesh(base, new THREE.MeshStandardMaterial({ color: 0x8a8d90, roughness: 0.6, metalness: 0.4 }), fixtures.length / 2);
        const lm = new THREE.InstancedMesh(lens, new THREE.MeshStandardMaterial({ color: 0xffcf40, emissive: 0xffaa00, emissiveIntensity: 0.6, roughness: 0.3 }), fixtures.length / 2);
        const m4 = new THREE.Matrix4();
        for (let i = 0; i < fixtures.length / 2; i++) { const e = fixtures[2 * i], n = fixtures[2 * i + 1]; m4.makeTranslation(e, this.h(e, n), -n); bm.setMatrixAt(i, m4); lm.setMatrixAt(i, m4); }
        bm.frustumCulled = false; lm.frustumCulled = false; bm.castShadow = true;
        this.group.add(bm, lm);
      }
    }
    const pts = new THREE.Points(g, this.lightMat);
    pts.frustumCulled = false;
    pts.name = 'airfield lights';
    this.group.add(pts);

    // PAPI: 4 units left of each runway, 300 m past the (displaced) threshold
    for (const rw of this.ap.runways) {
      if (rw.surface === 'grass') continue; // no PAPI on the grass strip
      const [a, b] = rw.ends;
      const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy);
      const ux = dx / L, uy = dy / L, px = uy, py = -ux;
      for (const [end, dir] of [[a, 1], [b, -1]] as const) {
        const d = end.displaced + 300;
        const units: PapiUnit[] = [];
        const ppos: number[] = [], pcol: number[] = [], psz: number[] = [], palw: number[] = [];
        // left side relative to the landing direction; angles outer -> inner (ICAO 3 deg)
        const angles = [3.5, 3 + 1 / 6, 3 - 1 / 6, 2.5];
        for (let k = 0; k < 4; k++) {
          const lat = -(rw.width / 2 + 15 + k * 9) * dir;
          const e = end.x + ux * dir * d + px * lat, n = end.y + uy * dir * d + py * lat;
          const p = new THREE.Vector3(e, this.h(e, n) + 0.9, -n);
          units.push({ pos: p, angle: angles[k], light: 0 });
          ppos.push(p.x, p.y, p.z); pcol.push(1, 1, 1); psz.push(2.2); palw.push(1);
        }
        const pg = new THREE.BufferGeometry();
        pg.setAttribute('position', new THREE.Float32BufferAttribute(ppos, 3));
        const colors = new THREE.Float32BufferAttribute(pcol, 3);
        pg.setAttribute('color', colors);
        pg.setAttribute('size', new THREE.Float32BufferAttribute(psz, 1));
        pg.setAttribute('always', new THREE.Float32BufferAttribute(palw, 1));
        const points = new THREE.Points(pg, this.lightMat);
        points.frustumCulled = false;
        points.name = `PAPI ${end.ident}`;
        this.group.add(points);
        this.papi.push({ units, colors, points });
      }
    }
  }

  /** PAPI colour depends on the observer's elevation angle above each unit. */
  update(eye: THREE.Vector3, lightLevel: number, pixelScale: number) {
    this.lightLevel = lightLevel;
    this.lightMat.uniforms.uLevel.value = lightLevel;
    { const k = 1 - 0.78 * Math.min(1, lightLevel); for (const m of paintMats) m.color.setScalar(k); }
    this.lightMat.uniforms.uScale.value = pixelScale;
    this.lightMat.uniforms.uTime.value = performance.now() / 1000;
    for (const p of this.papi) {
      p.units.forEach((u, k) => {
        const d = Math.hypot(eye.x - u.pos.x, eye.z - u.pos.z);
        const elev = (Math.atan2(eye.y - u.pos.y, d) * 180) / Math.PI;
        // ~0.25 deg transition sector as on real units
        const t = THREE.MathUtils.clamp((elev - u.angle) / 0.25 + 0.5, 0, 1);
        p.colors.setXYZ(k, 1, 0.12 + 0.88 * t, 0.1 + 0.9 * t);
      });
      p.colors.needsUpdate = true;
    }
  }

  /** For tests / HUD: number of white PAPI lights seen from eye for the given runway end. */
  papiWhites(eye: THREE.Vector3, endIndex: number) {
    const p = this.papi[endIndex];
    return p.units.filter((u) => Math.atan2(eye.y - u.pos.y, Math.hypot(eye.x - u.pos.x, eye.z - u.pos.z)) * 180 / Math.PI > u.angle).length;
  }
}
