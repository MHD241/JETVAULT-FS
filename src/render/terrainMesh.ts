// Chunked, level-of-detail terrain rendering for the two-level heightfield.
//
// Full-detail chunks are triangulated EXACTLY as world/terrain.ts samples the ground
// (NE-SW diagonal), so near the aircraft the drawn surface and the physics surface are
// the same triangles. Coarser LODs are used further away; skirts hide LOD cracks.

import { PRO } from '../config';
import * as THREE from 'three';
import { HeightGrid } from '../world/terrain';
import { LandCover } from '../world/world';

const HI_CHUNK = 64; // cells per chunk (patch half-extents are multiples of 960 m: 30 m cells, whole chunks)
const LO_CHUNK = 40; // cells per chunk (lo grid: 1600 cells -> 40 x 40 chunks)
const REGIONAL_RANGE = 45000; // m: regional chunks within this distance (plus altitude allowance) are drawn: a 5 x 5 block of 20 km squares at low altitude

interface Chunk {
  /** Patch id, or '' for the regional grid. */
  owner: string;
  /** Hidden because a higher-priority patch covers this chunk completely. */
  covered: boolean;
  grid: HeightGrid;
  r0: number; c0: number; cells: number;
  cx: number; cz: number; // three.js centre (east, -north)
  minY: number; maxY: number;
  lod: number;
  mesh: THREE.Mesh;
  geoms: Map<number, THREE.BufferGeometry>;
}

export interface TerrainOverlay {
  texture: THREE.Texture;
  /** west/south corner (east, north) and size in metres */
  e0: number; n0: number; size: number;
}

export interface TerrainPatch {
  grid: HeightGrid;
  lc: LandCover | null;
  overlay: TerrainOverlay | null;
  roads: TerrainOverlay | null;
  imagery: TerrainOverlay | null;
}

let grassTex: THREE.Texture | null = null, grassNTex: THREE.Texture | null = null;
function grassNormalTexture(): THREE.Texture {
  if (!grassNTex) { grassNTex = new THREE.TextureLoader().load(import.meta.env.BASE_URL + 'textures/grass001_n.jpg'); grassNTex.wrapS = grassNTex.wrapT = THREE.RepeatWrapping; grassNTex.anisotropy = 8; grassNTex.colorSpace = THREE.NoColorSpace; }
  return grassNTex;
}
function grassTexture(): THREE.Texture {
  if (!grassTex) {
    grassTex = new THREE.TextureLoader().load(import.meta.env.BASE_URL + 'textures/grass001.jpg');
    grassTex.wrapS = grassTex.wrapT = THREE.RepeatWrapping; grassTex.anisotropy = 8; grassTex.colorSpace = THREE.NoColorSpace;
  }
  return grassTex;
}

export class TerrainRenderer {
  readonly group = new THREE.Group();
  private chunks: Chunk[] = [];
  /** Multiplier on LOD switch distances (graphics setting). */
  detail = 1;
  loMaterial: THREE.MeshStandardMaterial;
  uniforms: Record<string, THREE.IUniform>;
  trianglesDrawn = 0;
  private patchInfo = new Map<string, { rect: { e0: number; e1: number; n0: number; n1: number }; prio: number; mat: THREE.MeshStandardMaterial; p: TerrainPatch }>();

  constructor(lo: HeightGrid | null, lcLo: LandCover | null) {
    const detailTex = makeNoiseTexture(256);
    this.uniforms = {
      uTime: { value: 0 },
      uNight: { value: 0 },
      uDetail: { value: detailTex },
      uWet: { value: 0 },
      uHigh: { value: 0 },
      uRegImg: { value: null },
      uRegRect: { value: new THREE.Vector3(0, 0, -1) },
    };
    this.loMaterial = makeTerrainMaterial(this.uniforms, lcLo, null);
    this.group.name = 'terrain';
    if (lo) {
      const nLo = (lo.n - 1) / LO_CHUNK;
      for (let i = 0; i < nLo; i++) for (let j = 0; j < nLo; j++) this.addChunk(lo, i * LO_CHUNK, j * LO_CHUNK, LO_CHUNK, this.loMaterial, '');
    }
  }

  /** Streams a high-resolution patch in (its chunks are created; regional terrain under it is lowered). */
  addPatch(id: string, p: TerrainPatch, prio: number) {
    this.removePatch(id);
    const g = p.grid;
    const rect = { e0: g.cx - g.half, e1: g.cx + g.half, n0: g.cy - g.half, n1: g.cy + g.half };
    const mat = makeTerrainMaterial(this.uniforms, p.lc, p.overlay, p.roads, p.imagery);
    mat.polygonOffset = true; mat.polygonOffsetFactor = -prio; mat.polygonOffsetUnits = -2 * prio; // later patches win where two overlap
    this.patchInfo.set(id, { rect, prio, mat, p });
    const nc = (g.n - 1) / HI_CHUNK;
    for (let i = 0; i < nc; i++) for (let j = 0; j < nc; j++) this.addChunk(g, i * HI_CHUNK, j * HI_CHUNK, HI_CHUNK, mat, id);
    this.refreshCover(rect);
  }

  /** Streams a patch out: its meshes, geometries, textures and material are freed. */
  removePatch(id: string) {
    const info = this.patchInfo.get(id);
    if (!info) return;
    this.chunks = this.chunks.filter((ch) => {
      if (ch.owner !== id) return true;
      this.group.remove(ch.mesh);
      for (const g of ch.geoms.values()) g.dispose();
      ch.mesh.geometry.dispose();
      return false;
    });
    for (const t of [info.p.overlay, info.p.roads, info.p.imagery]) t?.texture.dispose();
    info.mat.dispose();
    this.patchInfo.delete(id);
    this.refreshCover(info.rect);
  }

  /** Re-evaluates which chunks are covered by higher-priority patches, and rebuilds regional chunks near a changed rectangle. */
  private refreshCover(rect: { e0: number; e1: number; n0: number; n1: number }) {
    for (const ch of this.chunks) {
      const half = (ch.cells * ch.grid.step) / 2;
      const e0 = ch.cx - half, e1 = ch.cx + half, n0 = -ch.cz - half, n1 = -ch.cz + half;
      const prio = ch.owner ? this.patchInfo.get(ch.owner)!.prio : -1;
      ch.covered = false;
      for (const [id, o] of this.patchInfo) {
        if (id !== ch.owner && o.prio > prio && e0 >= o.rect.e0 && e1 <= o.rect.e1 && n0 >= o.rect.n0 && n1 <= o.rect.n1) ch.covered = true;
      }
      if (!ch.owner && e1 > rect.e0 - 1000 && e0 < rect.e1 + 1000 && n1 > rect.n0 - 1000 && n0 < rect.n1 + 1000) {
        // regional geometry under/near a patch depends on which patches exist: rebuild it
        for (const g of ch.geoms.values()) g.dispose();
        ch.geoms.clear(); ch.lod = -1;
      }
    }
  }

  /** Depth (m) to lower regional terrain under a high-resolution patch so the patch is drawn on top without z-fighting. */
  private underPatch = (e: number, n: number) => {
    for (const o of this.patchInfo.values()) { const r = o.rect; if (e > r.e0 + 60 && e < r.e1 - 60 && n > r.n0 + 60 && n < r.n1 - 60) return 40; }
    return 0;
  };

  private addChunk(grid: HeightGrid, r0: number, c0: number, cells: number, mat: THREE.Material, owner: string) {
    let minY = Infinity, maxY = -Infinity;
    for (let r = r0; r <= r0 + cells; r++) for (let c = c0; c <= c0 + cells; c++) {
      const h = grid.at(r, c);
      if (h < minY) minY = h; if (h > maxY) maxY = h;
    }
    const cx = grid.cx - grid.half + (c0 + cells / 2) * grid.step;
    const cz = -(grid.cy + grid.half - (r0 + cells / 2) * grid.step);
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
    mesh.position.set(cx, 0, cz);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.visible = false;
    this.group.add(mesh);
    this.chunks.push({ owner, covered: false, grid, r0, c0, cells, cx, cz, minY, maxY, lod: -1, mesh, geoms: new Map() });
  }

  /** Choose LODs for the camera position (three.js coords). */
  update(cam: THREE.Vector3, time: number) {
    this.uniforms.uTime.value = time;
    let tris = 0;
    // the higher the aircraft, the coarser the ground (fewer, larger squares): scale distances by altitude
    const alt = Math.max(0, cam.y);
    const altK = 1 + alt / 3500;
    for (const ch of this.chunks) {
      const half = (ch.cells * ch.grid.step) / 2;
      const dx = Math.max(0, Math.abs(cam.x - ch.cx) - half);
      const dz = Math.max(0, Math.abs(cam.z - ch.cz) - half);
      const dy = Math.max(0, cam.y - ch.maxY, ch.minY - cam.y);
      const dRaw = Math.hypot(dx, dz, dy * 0.5);
      const regional = ch.grid.step >= 100;
      // regional squares are only drawn near the aircraft (more of them as it climbs); the rest is released
      if (ch.covered || (regional && dRaw > REGIONAL_RANGE + alt * 14)) {
        ch.mesh.visible = false;
        if (ch.lod !== -1 && regional) { for (const g of ch.geoms.values()) g.dispose(); ch.geoms.clear(); ch.lod = -1; }
        continue;
      }
      const d = (dRaw * altK) / this.detail;
      let lod: number;
      if (!regional) lod = d < 2500 ? 1 : d < 6000 ? 2 : d < 12000 ? 4 : d < 24000 ? 8 : 16;
      else lod = d < 15000 ? 1 : d < 40000 ? 2 : d < 90000 ? 4 : d < 160000 ? 8 : 20;
      if (lod !== ch.lod || !ch.mesh.visible) {
        let g = ch.geoms.get(lod);
        if (!g) { g = buildChunkGeometry(ch.grid, ch.r0, ch.c0, ch.cells, lod, ch.cx, ch.cz, regional ? this.underPatch : null); ch.geoms.set(lod, g); }
        ch.mesh.geometry = g;
        ch.mesh.visible = true;
        ch.lod = lod;
        // free far-away detail
        for (const [k, gg] of ch.geoms) if (k < lod / 2) { gg.dispose(); ch.geoms.delete(k); }
      }
      const n = ch.cells / ch.lod;
      tris += n * n * 2;
    }
    this.trianglesDrawn = tris;
  }

  setNight(f: number) { this.uniforms.uNight.value = f; }
  setWet(f: number) { this.uniforms.uWet.value = f; }
  /** 0..1: how much the satellite photo replaces the drawn ground (PRO edition, high up). */
  setHigh(f: number) { this.uniforms.uHigh.value = f; if (f > 0.02) this.loadRegional(); }
  private regionalRequested = false;
  /** Loads the UK-wide satellite mosaic the first time it is needed (high altitude). */
  private loadRegional() {
    if (this.regionalRequested) return;
    this.regionalRequested = true;
    new THREE.TextureLoader().load('./data/scot/regional_sat.jpg', (t) => {
      t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = 4; t.generateMipmaps = true;
      this.uniforms.uRegImg.value = t; this.uniforms.uRegRect.value.set(0, 0, 700000);
    }, undefined, () => { /* no mosaic: the drawn ground stays */ });
  }
}

function buildChunkGeometry(grid: HeightGrid, r0: number, c0: number, cells: number, stride: number, cx: number, cz: number, lower: ((e: number, n: number) => number) | null = null) {
  const n = cells / stride + 1;
  const skirt = 4 * n; // perimeter vertices for skirts
  const pos = new Float32Array((n * n + skirt) * 3);
  const nor = new Float32Array((n * n + skirt) * 3);
  const s = grid.step;
  const ns = stride; // normal sampling distance in samples
  let k = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const r = r0 + i * stride, c = c0 + j * stride;
      const e = grid.cx - grid.half + c * s, no = grid.cy + grid.half - r * s;
      pos[k * 3] = e - cx;
      pos[k * 3 + 1] = grid.at(r, c) - (lower ? lower(e, no) : 0);
      pos[k * 3 + 2] = -no - cz;
      const hx = (grid.at(r, c + ns) - grid.at(r, c - ns)) / (2 * ns * s); // d/deast
      const hz = (grid.at(r + ns, c) - grid.at(r - ns, c)) / (2 * ns * s); // d/dsouth (= three +z)
      const l = Math.hypot(hx, 1, hz);
      nor[k * 3] = -hx / l; nor[k * 3 + 1] = 1 / l; nor[k * 3 + 2] = -hz / l;
      k++;
    }
  }
  const idx: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    for (let j = 0; j < n - 1; j++) {
      const nw = i * n + j, ne = nw + 1, sw = nw + n, se = sw + 1;
      idx.push(nw, sw, ne, ne, sw, se);
    }
  }
  // skirts: drop a curtain along each edge to hide cracks between LODs
  const depth = 6 + stride * 6;
  const edge: number[] = [];
  for (let j = 0; j < n; j++) edge.push(j); // north
  for (let i = 1; i < n; i++) edge.push(i * n + n - 1); // east
  for (let j = n - 2; j >= 0; j--) edge.push((n - 1) * n + j); // south
  for (let i = n - 2; i >= 1; i--) edge.push(i * n); // west
  const base = n * n;
  edge.forEach((v, m) => {
    const t = base + m;
    pos[t * 3] = pos[v * 3]; pos[t * 3 + 1] = pos[v * 3 + 1] - depth; pos[t * 3 + 2] = pos[v * 3 + 2];
    nor[t * 3] = nor[v * 3]; nor[t * 3 + 1] = nor[v * 3 + 1]; nor[t * 3 + 2] = nor[v * 3 + 2];
  });
  for (let m = 0; m < edge.length; m++) {
    const a = edge[m], b = edge[(m + 1) % edge.length];
    const a2 = base + m, b2 = base + ((m + 1) % edge.length);
    idx.push(a, a2, b, b, a2, b2, a, b, a2, b, b2, a2); // both windings
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

/** Tileable value-noise fBm texture used for terrain detail and water ripples. */
export function makeNoiseTexture(size: number) {
  const data = new Uint8Array(size * size * 4);
  const rnd = (x: number, y: number, s: number) => {
    const h = Math.sin(((x % s) * 127.1 + (y % s) * 311.7 + s * 17.3)) * 43758.5453;
    return h - Math.floor(h);
  };
  const vnoise = (x: number, y: number, period: number) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const tx = x - xi, ty = y - yi;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const p = period;
    const a = rnd((xi + p) % p, (yi + p) % p, p), b = rnd((xi + 1 + p) % p, (yi + p) % p, p);
    const c = rnd((xi + p) % p, (yi + 1 + p) % p, p), d = rnd((xi + 1 + p) % p, (yi + 1 + p) % p, p);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const ch = [0, 0, 0, 0];
    for (let o = 0; o < 4; o++) {
      let v = 0, amp = 0.5, tot = 0;
      for (let oct = 0; oct < 5; oct++) {
        const per = 4 << (oct + o % 2);
        v += vnoise((x / size) * per + o * 13.7, (y / size) * per + o * 7.1, per) * amp;
        tot += amp; amp *= 0.5;
      }
      ch[o] = v / tot;
    }
    const i = (y * size + x) * 4;
    data[i] = ch[0] * 255; data[i + 1] = ch[1] * 255; data[i + 2] = ch[2] * 255; data[i + 3] = ch[3] * 255;
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

function makeLandcoverTexture(lc: LandCover) {
  const t = new THREE.DataTexture(lc.data, lc.n, lc.n, THREE.RedFormat, THREE.UnsignedByteType);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

function makeTerrainMaterial(shared: Record<string, THREE.IUniform>, lc: LandCover | null, overlay: TerrainOverlay | null, roads: TerrainOverlay | null = null, imagery: TerrainOverlay | null = null) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0 });
  const empty = new THREE.DataTexture(new Uint8Array([30, 0, 0, 0]), 1, 1, THREE.RedFormat);
  empty.needsUpdate = true;
  const local = {
    uLc: { value: lc ? makeLandcoverTexture(lc) : empty },
    uLcN: { value: lc ? lc.n : 1 },
    uLcHalf: { value: lc ? lc.half : 1e9 },
    uLcC: { value: lc ? new THREE.Vector2(lc.cx, lc.cy) : new THREE.Vector2() },
    uLcStep: { value: lc ? lc.step : 1e9 },
    uOverlay: { value: overlay ? overlay.texture : null },
    uOverlayRect: { value: overlay ? new THREE.Vector3(overlay.e0, overlay.n0, overlay.size) : new THREE.Vector3(0, 0, -1) },
    uRoads: { value: roads ? roads.texture : null },
    uImg: { value: imagery ? imagery.texture : null },
    uPro: { value: PRO ? 1 : 0 },
    uGrass: { value: grassTexture() },
    uGrassN: { value: grassNormalTexture() },
    uImgRect: { value: imagery ? new THREE.Vector3(imagery.e0, imagery.n0, imagery.size) : new THREE.Vector3(0, 0, -1) },
    uRoadsRect: { value: roads ? new THREE.Vector3(roads.e0, roads.n0, roads.size) : new THREE.Vector3(0, 0, -1) },
  };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, shared, local);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWorldPos;\nvarying vec3 vWorldNormal;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvWorldNormal = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <fog_fragment>', '#ifdef USE_FOG\n vec3 hzT = mix(fogColor, vec3(0.50, 0.66, 0.92), 0.6);\n float dHz = length(vViewPosition);\n vec3 hzFar = mix(hzT, vec3(0.58, 0.70, 0.88), 0.5);\n gl_FragColor.rgb = mix(gl_FragColor.rgb, hzFar, 0.8 * smoothstep(2000.0, 24000.0, dHz));\n gl_FragColor.rgb = mix(gl_FragColor.rgb, hzT, smoothstep(22000.0, 40000.0, dHz));\n#endif\n#include <fog_fragment>')
      .replace('#include <common>', `#include <common>
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
uniform sampler2D uLc;
uniform float uLcN, uLcHalf, uLcStep, uTime, uNight, uWet;
uniform vec2 uLcC;
uniform sampler2D uDetail;
uniform sampler2D uOverlay;
uniform vec3 uOverlayRect;
uniform sampler2D uRoads;
uniform vec3 uRoadsRect;
uniform sampler2D uImg;
uniform vec3 uImgRect;
uniform float uPro;
uniform float uHigh;
uniform sampler2D uRegImg;
uniform vec3 uRegRect;
uniform sampler2D uGrass;
uniform sampler2D uGrassN;
uniform sampler2D uCloudShadow;
uniform vec3 uCloudShadowRect;
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec3 srgb(vec3 c) { return pow(c, vec3(2.2)); }
// ESA WorldCover class -> albedo, with per-field variation for cropland
vec3 classColor(float cls, vec2 en, float n1) {
  if (cls < 15.0) return srgb(vec3(0.14, 0.21, 0.09)) * (0.75 + 0.5 * n1);             // tree cover
  if (cls < 25.0) return srgb(vec3(0.33, 0.33, 0.21)) * (0.8 + 0.4 * n1);              // shrubland
  if (cls < 35.0) return srgb(vec3(0.30, 0.42, 0.16)) * (0.85 + 0.3 * n1);             // grassland / pasture
  if (cls < 45.0) {                                                                    // cropland: patchwork of fields
    vec2 w = en + 60.0 * vec2(texture2D(uDetail, en / 2300.0).r, texture2D(uDetail, en / 2300.0 + 0.5).g);
    float h = hash12(floor(w / 190.0));
    vec3 c = h < 0.35 ? vec3(0.40, 0.48, 0.22) : h < 0.6 ? vec3(0.62, 0.57, 0.36) : h < 0.8 ? vec3(0.46, 0.38, 0.26) : vec3(0.52, 0.55, 0.30);
    return srgb(c) * (0.9 + 0.2 * n1);
  }
  if (cls < 55.0) {                                                                    // built-up: roofs, streets, gardens
    float a = texture2D(uDetail, en / 61.0).b, b = texture2D(uDetail, en / 23.0).a;
    vec3 c = mix(vec3(0.33, 0.32, 0.31), vec3(0.36, 0.29, 0.25), smoothstep(0.45, 0.65, a));
    c = mix(c, vec3(0.27, 0.33, 0.21), smoothstep(0.55, 0.75, b) * 0.6);                // gardens and street trees
    return srgb(c) * (0.85 + 0.3 * n1);
  }
  if (cls < 65.0) return srgb(vec3(0.50, 0.46, 0.40)) * (0.85 + 0.3 * n1);             // bare
  if (cls < 75.0) return srgb(vec3(0.90, 0.92, 0.95));                                 // snow
  if (cls < 85.0) return srgb(vec3(0.05, 0.09, 0.11));                                 // water
  if (cls < 92.0) return srgb(vec3(0.30, 0.34, 0.22)) * (0.85 + 0.3 * n1);             // wetland
  return srgb(vec3(0.38, 0.31, 0.26)) * (0.85 + 0.3 * n1);                             // moss / heather
}
float lcAt(ivec2 p) { p = clamp(p, ivec2(0), ivec2(int(uLcN) - 1)); return texelFetch(uLc, p, 0).r * 255.0; }
float gWater; float gBuilt; float gPaved;
`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec2 en = vec2(vWorldPos.x, -vWorldPos.z);
  float n1 = texture2D(uDetail, en / 97.0).r;
  float n2 = texture2D(uDetail, en / 11.0).g;
  vec2 warp = (vec2(texture2D(uDetail, en / 410.0).b, texture2D(uDetail, en / 410.0 + 0.37).a) - 0.5) * 0.9;
  vec2 f = vec2((en.x - uLcC.x + uLcHalf) / uLcStep, (uLcC.y + uLcHalf - en.y) / uLcStep) + warp;
  vec2 i0 = floor(f); vec2 t = fract(f);
  float c00 = lcAt(ivec2(i0)), c10 = lcAt(ivec2(i0) + ivec2(1, 0)), c01 = lcAt(ivec2(i0) + ivec2(0, 1)), c11 = lcAt(ivec2(i0) + ivec2(1, 1));
  vec3 col = mix(mix(classColor(c00, en, n1), classColor(c10, en, n1), t.x), mix(classColor(c01, en, n1), classColor(c11, en, n1), t.x), t.y);
  float w00 = c00 > 75.0 && c00 < 85.0 ? 1.0 : 0.0, w10 = c10 > 75.0 && c10 < 85.0 ? 1.0 : 0.0;
  float w01 = c01 > 75.0 && c01 < 85.0 ? 1.0 : 0.0, w11 = c11 > 75.0 && c11 < 85.0 ? 1.0 : 0.0;
  gWater = smoothstep(0.35, 0.65, mix(mix(w00, w10, t.x), mix(w01, w11, t.x), t.y));
  if (uPro > 0.5 && gWater > 0.5 && vWorldPos.y < 3.0) discard;   // sea level water is drawn by the moving sea surface (seaSurface.ts)
  float b00 = c00 > 45.0 && c00 < 55.0 ? 1.0 : 0.0, b10 = c10 > 45.0 && c10 < 55.0 ? 1.0 : 0.0;
  float b01 = c01 > 45.0 && c01 < 55.0 ? 1.0 : 0.0, b11 = c11 > 45.0 && c11 < 55.0 ? 1.0 : 0.0;
  gBuilt = mix(mix(b00, b10, t.x), mix(b01, b11, t.x), t.y);
  // steep slopes show rock and scree
  float slope = 1.0 - clamp(vWorldNormal.y, 0.0, 1.0);
  col = mix(col, srgb(vec3(0.42, 0.40, 0.37)) * (0.8 + 0.4 * n2), smoothstep(0.25, 0.45, slope) * (1.0 - gWater));
  col *= 0.88 + 0.24 * n2;
  // PRO ground: authored fields instead of the blurry satellite photo (no photo reads, no sharpening: lighter on the GPU)
  if (uPro > 0.5) {
    float dd0 = length(vWorldPos - cameraPosition);
    float nearP = 1.0 - smoothstep(40.0, 600.0, dd0);
    float midP = 1.0 - smoothstep(250.0, 2600.0, dd0);
    float lc = t.x < 0.5 ? (t.y < 0.5 ? c00 : c01) : (t.y < 0.5 ? c10 : c11);
    float away = smoothstep(1700.0, 2600.0, length(en));          // not over the airfield itself
    if (lc > 15.0 && lc < 45.0) {
      // parcels of about 130 m with their own tone, mowing / crop stripes, and a hedgerow along the border
      vec2 w = en + 45.0 * (vec2(texture2D(uDetail, en / 900.0).r, texture2D(uDetail, en / 900.0 + 0.37).g) - 0.5) * 2.0;
      vec2 cell = w / 130.0; vec2 id = floor(cell); vec2 fc = fract(cell);
      float h1 = hash12(id), h2 = hash12(id + 7.7), h3 = hash12(id + 19.3);
      // UK farmland patchwork: each parcel is one of a few muted, realistic field tints - pasture, dark meadow, cut hay, pale stubble/arable -
      // instead of one saturated lime green. Desaturated and slightly olive, as grass looks under real daylight.
      vec3 pasture = vec3(0.21, 0.31, 0.10);
      vec3 meadow  = vec3(0.14, 0.23, 0.075);
      vec3 hay     = vec3(0.40, 0.35, 0.13);
      vec3 stubble = vec3(0.42, 0.33, 0.18);
      vec3 grass = h2 < 0.42 ? pasture : h2 < 0.66 ? meadow : h2 < 0.84 ? hay : stubble;
      grass = mix(grass, mix(pasture, meadow, 0.5), smoothstep(0.3, 0.7, texture2D(uDetail, en / 260.0).r) * 0.35);  // soft large-scale blend so borders are not hard
      grass *= mix(0.92, 1.08, h1) * (0.90 + 0.18 * n2);
      // real grass photo (ambientCG Grass001, CC0), two scales so the repeat does not show, fading to flat colour with distance
      float dG = length(vWorldPos - cameraPosition);
      vec3 g1 = texture2D(uGrass, en / 3.0).rgb, g2 = texture2D(uGrass, en / 17.0 + 0.31).rgb;
      float lum = dot(mix(g1, g2, 0.45), vec3(0.3, 0.55, 0.15)) / 0.30;     // photo brightness relative to its average
      lum = mix(1.0, clamp(lum, 0.55, 1.6), 1.0 - smoothstep(400.0, 6000.0, dG));
      // far grass: where there are no real blades the ground carries blade-like texture at three coarser scales, so it keeps the same
      // grainy, tufted look as the blades near you (strongest just past the blade rings, easing with distance), instead of a smooth colour
      float farW = smoothstep(300.0, 800.0, dG);
      float t1 = dot(texture2D(uGrass, en / 9.0 + 0.13).rgb, vec3(0.3, 0.55, 0.15)) / 0.30;
      float t2 = dot(texture2D(uGrass, en / 31.0 + 0.57).rgb, vec3(0.3, 0.55, 0.15)) / 0.30;
      float t3 = dot(texture2D(uGrass, en / 110.0 + 0.29).rgb, vec3(0.3, 0.55, 0.15)) / 0.30;
      float tuft = clamp(mix(mix(t1, t2, 0.5), t3, 0.4), 0.5, 1.7);
      lum = mix(lum, tuft, farW * (1.0 - 0.55 * smoothstep(3000.0, 14000.0, dG)));
      col = srgb(grass) * lum;
      {
        // tufts, clumps and dry patches at 0.5 - 6 m: this is what makes mown grass read as grass instead of a smooth smear. Each scale fades out
        // once its detail is smaller than a couple of pixels, so nothing shimmers.
        float pf = max(length(fwidth(en)), 1e-4);
        float w1 = smoothstep(1.5, 5.0, 0.55 / pf), w2 = smoothstep(1.5, 5.0, 1.8 / pf), w3 = smoothstep(1.5, 5.0, 6.0 / pf);
        vec2 wq = en + 9.0 * (texture2D(uDetail, en / 53.0).rg - 0.5);
        float c1 = (texture2D(uDetail, wq / 0.55).g - 0.5) * w1, c2 = (texture2D(uDetail, wq / 1.8 + 0.17).b - 0.5) * w2, c3 = (texture2D(uDetail, wq / 6.7 + 0.31).r - 0.5) * w3 * 0.6;
        col *= 1.0 + c1 * 0.9 + c2 * 0.85 + c3 * 0.7;
        float dry = smoothstep(0.02, 0.22, c3 + 0.35 * c2) * (0.35 + 0.65 * h2);
        col = mix(col, srgb(vec3(0.40, 0.34, 0.16)) * (0.9 + c1), dry * 0.45);
      }
      float ang = h3 * 3.1416;
      float stripe = sin(dot(w, vec2(cos(ang), sin(ang))) * (6.2832 / (3.0 + 3.0 * h2))) * 0.5 + 0.5;
      col *= 1.0 + (stripe - 0.5) * 0.06 * nearP * (lc < 35.0 ? 0.6 : 1.0) * away;
      float edge = min(min(fc.x, 1.0 - fc.x), min(fc.y, 1.0 - fc.y)) * 130.0 + (texture2D(uDetail, en / 7.0).r - 0.5) * 2.4;
      float hedge = (1.0 - smoothstep(0.8, 2.6, edge)) * step(0.3, h1) * away;
      col = mix(col, srgb(vec3(0.10, 0.17, 0.07)) * (0.8 + 0.5 * n2), hedge * 0.85 * midP);
    }
    if (lc < 15.0) col *= 0.78 + 0.55 * texture2D(uDetail, en / 5.0).g;      // woodland floor and canopy mottling
    if (lc > 45.0 && lc < 55.0) {                                            // built-up: calm grey roofs and streets with garden green, no coloured stripes
      float g2 = smoothstep(0.5, 0.7, texture2D(uDetail, en / 23.0).a);
      col = mix(srgb(vec3(0.38, 0.37, 0.36)), srgb(vec3(0.24, 0.31, 0.18)), g2 * 0.5) * (0.88 + 0.24 * n2);
      // inside the airfield (the land-cover map calls it built-up) the open ground is mown grass, not grey roofs
      vec2 auv = (en - uOverlayRect.xy) / max(uOverlayRect.z, 1.0);
      float inAF = uOverlayRect.z > 0.0 ? step(0.0, auv.x) * step(auv.x, 1.0) * step(0.0, auv.y) * step(auv.y, 1.0) : 0.0;
      if (inAF > 0.5) {
        vec3 mown = mix(srgb(vec3(0.19, 0.25, 0.10)), srgb(vec3(0.32, 0.30, 0.15)), smoothstep(0.35, 0.75, texture2D(uDetail, en / 140.0).r));
        float pf = max(length(fwidth(en)), 1e-4);
        vec2 wq = en + 9.0 * (texture2D(uDetail, en / 53.0).rg - 0.5);   // domain warp so the tiled detail never lines up into a visible grid
        float c1 = (texture2D(uDetail, wq / 0.55).g - 0.5) * smoothstep(1.5, 5.0, 0.55 / pf), c2 = (texture2D(uDetail, wq / 1.8 + 0.17).b - 0.5) * smoothstep(1.5, 5.0, 1.8 / pf), c3 = (texture2D(uDetail, wq / 6.7 + 0.31).r - 0.5) * smoothstep(1.5, 5.0, 6.7 / pf) * 0.6;
        float mowS = sin(dot(en, vec2(0.8, 0.6)) * (6.2832 / 9.0)) * 0.5 + 0.5;
        col = mown * (1.0 + c1 * 0.9 + c2 * 0.85 + c3 * 0.7) * (1.0 + (mowS - 0.5) * 0.10) * (0.9 + 0.2 * n2);
      }
    }
  }
  // Sentinel-2 true-colour imagery (real ground appearance), fading out at its edges
  float gImg = 0.0;
  if (uImgRect.z > 0.0) {
    vec2 iuv = (en - uImgRect.xy) / uImgRect.z;
    if (iuv.x > 0.0 && iuv.y > 0.0 && iuv.x < 1.0 && iuv.y < 1.0) {
      vec2 ed = min(iuv, 1.0 - iuv) * uImgRect.z;
      gImg = smoothstep(0.0, 1500.0, min(ed.x, ed.y));
      vec3 im = srgb(texture2D(uImg, iuv).rgb) * (0.94 + 0.12 * n2) * 0.78;   // the photo's pale airfield grass is blown out to white under the strong sun unless toned down
      // local contrast: the 6 m imagery is soft, so push it away from its own blurred neighbourhood
      vec3 blur = srgb((texture2D(uImg, iuv + vec2(0.0012, 0.0)).rgb + texture2D(uImg, iuv - vec2(0.0012, 0.0)).rgb
                      + texture2D(uImg, iuv + vec2(0.0, 0.0012)).rgb + texture2D(uImg, iuv - vec2(0.0, 0.0012)).rgb) * 0.25);
      im = clamp(im + (im - blur) * 0.8, 0.0, 0.62);
      float dIm = length(vWorldPos - cameraPosition);
      float wIm = uPro < 0.5 ? mix(0.55, 1.0, smoothstep(100.0, 800.0, dIm)) : max(uHigh, 0.8 * smoothstep(150.0, 1000.0, dIm));   // close up the photo is too soft: the drawn grass takes over
      col = mix(col, im, gImg * wIm * (1.0 - gWater * 0.6));
    }
  }
  // UK-wide satellite mosaic (400 m/pixel), used high up wherever the sharp airport photos do not reach
  if (uRegRect.z > 0.0 && uHigh > 0.01) {
    vec2 ruv2 = (en + uRegRect.z) / (2.0 * uRegRect.z);
    if (ruv2.x > 0.0 && ruv2.y > 0.0 && ruv2.x < 1.0 && ruv2.y < 1.0) {
      vec3 rg = texture2D(uRegImg, ruv2).rgb;
      float okR = step(0.03, rg.r + rg.g + rg.b);
      col = mix(col, srgb(rg) * (0.94 + 0.12 * n2), uHigh * (1.0 - gImg) * okR * (1.0 - gWater));
    }
  }
  // close-range ground detail: blade-scale and tuft-scale variation so grass, soil and crops are not smooth blurs
  {
    float dd = length(vWorldPos - cameraPosition);
    float nearF = 1.0 - smoothstep(70.0, 420.0, dd);
    float m = (texture2D(uDetail, en / 0.85).r - 0.5) * 0.55 + (texture2D(uDetail, en / 2.9).g - 0.5) * 0.5 + (texture2D(uDetail, en / 12.0).b - 0.5) * 0.35;
    col *= 1.0 + m * 0.95 * nearF * (1.0 - gWater);
  }
  // road network (OSM via Overture)
  if (uRoadsRect.z > 0.0) {
    vec2 ruv = (en - uRoadsRect.xy) / uRoadsRect.z;
    if (ruv.x > 0.0 && ruv.y > 0.0 && ruv.x < 1.0 && ruv.y < 1.0) {
      vec4 rd = texture2D(uRoads, ruv);
      col = mix(col, srgb(rd.rgb) * (0.9 + 0.2 * n2), rd.a * (1.0 - gWater) * (1.0 - 0.2 * gImg));
    }
  }
  // airport pavement overlay (taxiways / aprons) drawn from OSM geometry
  gPaved = 0.0;
  if (uOverlayRect.z > 0.0) {
    vec2 uv = (en - uOverlayRect.xy) / uOverlayRect.z;
    if (uv.x > 0.0 && uv.y > 0.0 && uv.x < 1.0 && uv.y < 1.0) {
      vec4 ov = texture2D(uOverlay, uv);
      gPaved = ov.a;
      float grain = texture2D(uDetail, en / 0.55).r - 0.5, blot = texture2D(uDetail, en / 6.5).b - 0.5;
      float nearP = 1.0 - smoothstep(40.0, 260.0, length(vWorldPos - cameraPosition));
      vec3 pav = srgb(ov.rgb) * (0.92 + 0.16 * n2 + (grain * 0.30 + blot * 0.10) * nearP);
      if (ov.r > 0.47) {
        // concrete apron: 7.5 m slabs with joints, plus weathering and oil staining
        vec2 gj = abs(fract(en / 7.5 + 0.5) - 0.5) * 7.5;
        float dj = length(vWorldPos - cameraPosition);
        float joint = 1.0 - smoothstep(0.03, 0.09 + dj * 0.0008, min(gj.x, gj.y));
        float tone = hash12(floor(en / 7.5 + 0.5));
        pav = mix(pav, srgb(vec3(0.46, 0.43, 0.38)) * (0.9 + 0.35 * n2), 0.55);   // warm sun-bleached concrete (the blue sky light made it read as blue-grey)
        pav *= 0.85 + 0.30 * tone;
        pav *= 1.0 - 0.38 * joint * (1.0 - smoothstep(250.0, 900.0, dj));
        pav *= 1.0 - 0.28 * smoothstep(0.1, 0.35, blot) * nearP;
        pav *= 1.0 - 0.18 * smoothstep(0.35, 0.65, texture2D(uDetail, en / 2.3).a) * nearP;   // oil and rubber staining
      }
      col = mix(col, pav, ov.a);
    }
  }
  col = mix(col, col * 0.55, uWet * (1.0 - gWater) * gPaved);
  // cloud shadows: dark patches on the ground under clouds, projected along the sun direction
  if (uCloudShadowRect.z > 0.0) {
    vec2 csUV = (vWorldPos.xz - uCloudShadowRect.xy + uCloudShadowRect.z) / (2.0 * uCloudShadowRect.z);
    if (csUV.x > 0.0 && csUV.y > 0.0 && csUV.x < 1.0 && csUV.y < 1.0) {
      float csh = texture2D(uCloudShadow, csUV).r;
      col *= 1.0 - csh * 0.45 * (1.0 - gWater * 0.7);
    }
  }
  // aerial perspective (MSFS-style depth): distant ground loses saturation and reads as atmospheric haze, so the land has depth instead of one flat green sheet.
  // The sky tint and brightness are added later by the fog; here we only bleed out the colour so far fields are muted grey-green, not lime.
  {
    float dA = length(vWorldPos - cameraPosition);
    float aer = (1.0 - exp(-dA * 0.00006)) * (1.0 - 0.6 * uNight);
    float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(col, vec3(lum) * 1.02, clamp(aer * 0.35, 0.0, 0.30) * (1.0 - gWater * 0.5));
  }
  diffuseColor.rgb = mix(col, srgb(vec3(0.015, 0.085, 0.17)), gWater * (1.0 - gPaved));
}
`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, uPro > 0.5 ? 0.30 : 0.08, gWater * (1.0 - gPaved));
roughnessFactor = mix(roughnessFactor, mix(0.85, 0.35, uWet), gPaved);
`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
if (uPro > 0.5) {
  // grass relief: the photo's normal map bends the lighting on the ground, strongest close to the camera and fading smoothly with distance
  vec2 enN = vec2(vWorldPos.x, -vWorldPos.z);
  float dN = length(vWorldPos - cameraPosition);
  vec3 nm = mix(texture2D(uGrassN, enN / 2.2).xyz, texture2D(uGrassN, enN / 9.0 + 0.17).xyz, 0.5) * 2.0 - 1.0;
  float gs = (1.0 - smoothstep(30.0, 500.0, dN)) * (1.0 - gPaved) * (1.0 - gWater) * (1.0 - gBuilt);
  vec3 wn2 = normalize(vec3(nm.x * 1.3 * gs, 1.0, -nm.y * 1.3 * gs));
  normal = normalize(mix(normal, normalize((viewMatrix * vec4(wn2, 0.0)).xyz), gs));
}
if (gWater > 0.01) {
  vec2 en2 = vec2(vWorldPos.x, -vWorldPos.z);
  float dW = length(vWorldPos - cameraPosition);
  float fadeW = 1.0 - smoothstep(250.0, 3500.0, dW);
  vec2 r1 = texture2D(uDetail, en2 / 31.0 + vec2(uTime * 0.011, uTime * 0.007)).rg - 0.5;
  vec2 r2 = texture2D(uDetail, en2 / 7.0 - vec2(uTime * 0.02, uTime * 0.013)).ba - 0.5;
  vec3 wn = normalize(vec3((r1.x + 0.5 * r2.x) * 0.18, 1.0, (r1.y + 0.5 * r2.y) * 0.18));
  if (uPro > 0.5) {
    // waves: long swells travelling with the wind, crossed by choppy mid waves and fine ripples (all animated), strongest near the camera
    vec2 s1 = texture2D(uDetail, en2 / 210.0 + vec2(uTime * 0.012, uTime * 0.006)).rg - 0.5;
    vec2 s2 = texture2D(uDetail, en2 / 95.0 - vec2(uTime * 0.02, -uTime * 0.011) + 0.41).ba - 0.5;
    vec2 s3 = texture2D(uDetail, en2 / 38.0 + vec2(uTime * 0.034, uTime * 0.02) + 0.77).rg - 0.5;
    vec2 s4 = texture2D(uDetail, en2 / 13.0 - vec2(uTime * 0.05, uTime * 0.04) + 0.19).ba - 0.5;
    vec2 sl = s1 * 1.0 + s2 * 0.85 + s3 * 0.6 + s4 * 0.4 + r2 * 0.25;
    wn = normalize(vec3(sl.x * 0.45 * fadeW, 1.0, sl.y * 0.45 * fadeW));
  }
  normal = normalize(mix(normal, normalize((viewMatrix * vec4(wn, 0.0)).xyz), gWater));
}
`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
if (gWater > 0.01) {
  // water: Fresnel sky reflection (sky blue at grazing angles, deep blue looking down) plus sun glitter from the animated ripples
  vec3 Vn = normalize(vViewPosition);
  float fr = pow(1.0 - clamp(dot(normalize(normal), Vn), 0.0, 1.0), 3.0);
  totalEmissiveRadiance += vec3(0.30, 0.52, 0.85) * (0.12 + 0.9 * fr) * gWater * (1.0 - gPaved) * (1.0 - uNight);
  if (uPro > 0.5) {
    vec2 enP = vec2(vWorldPos.x, -vWorldPos.z);
    float dP = length(vWorldPos - cameraPosition);
    float nearP2 = 1.0 - smoothstep(800.0, 9000.0, dP);
    // depth: how much of the surroundings is water (sampled 40-240 m around) - near the shore it is shallow: turquoise, sandy, see-through;
    // far from any shore it is deep, dark blue
    vec2 fW = vec2((enP.x - uLcC.x + uLcHalf) / uLcStep, (uLcC.y + uLcHalf - enP.y) / uLcStep);
    float stepW = max(uLcStep, 1.0);
    float acc = 0.0;
    for (int k = 0; k < 8; k++) {
      float a = float(k) * 0.7854, rr = (k < 4 ? 60.0 : 210.0);
      vec2 o = vec2(cos(a), sin(a)) * rr / stepW;
      float c = lcAt(ivec2(floor(fW + o)));
      acc += (c > 75.0 && c < 85.0) ? 1.0 : 0.0;
    }
    float deep = smoothstep(0.55, 1.0, acc / 8.0);               // 0 near a shore, 1 in open water
    vec3 shallow = vec3(0.10, 0.42, 0.40), deepC = vec3(0.01, 0.07, 0.19);
    vec3 wcol = mix(shallow, deepC, deep);
    float clear = 1.0 - deep;
    wcol += vec3(0.20, 0.17, 0.08) * clear * clear * 0.5;        // sandy bottom glimmering through the shallows
    totalEmissiveRadiance += wcol * (0.35 + 0.65 * (1.0 - fr)) * gWater * (1.0 - gPaved) * (1.0 - uNight) * 0.30;
    // foam: whitecaps on the wave crests (more in open water, wind-driven) and a bright surf line along the shore
    float crest = smoothstep(0.80, 0.97, texture2D(uDetail, enP / 17.0 + vec2(uTime * 0.03, uTime * 0.02) + 0.5).r * 0.6 + texture2D(uDetail, enP / 5.0 - uTime * 0.04).g * 0.4);
    float surf = smoothstep(0.85, 0.99, 1.0 - deep) * (0.5 + 0.5 * sin(uTime * 1.1 + enP.x * 0.2 + enP.y * 0.13));
    float foam = clamp(crest * (0.10 + 0.25 * deep) + surf * 0.45, 0.0, 1.0) * (1.0 - smoothstep(300.0, 4000.0, dP));
    totalEmissiveRadiance += vec3(0.85, 0.9, 0.95) * foam * 0.30 * gWater * (1.0 - gPaved) * (1.0 - uNight);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.8, 0.85, 0.9), foam * 0.35 * gWater);
  }
}
if (uNight > 0.01) {
  vec2 en3 = vec2(vWorldPos.x, -vWorldPos.z);
  // street lamps. With the road network (patches): a lamp every ~12 m along every road, each lighting a soft pool of ground (sigma about 5.5 m) with a hot core:
  // the streets of the city are lit. Without roads: lamps scattered on built-up land. The pools of the 3 x 3 cells around are summed, because a pool clipped
  // at its own cell would show as a square. Where a pixel covers more than a pool (far away) the pools give way to the road coverage itself (the mip map
  // of the road texture is the average), a steady glow along the road network that cannot sparkle.
  float CELL = 12.0;
  vec2 cp = en3 / CELL, cid = floor(cp);
  bool haveRoads = uRoadsRect.z > 0.0;
  float pool = 0.0, core = 0.0;
  for (int oy = -1; oy <= 1; oy++) for (int ox = -1; ox <= 1; ox++) {
    vec2 c2 = cid + vec2(float(ox), float(oy));
    vec2 lpos = (c2 + 0.5) * CELL;
    float has;
    if (haveRoads) {
      vec2 ru = (lpos - uRoadsRect.xy) / uRoadsRect.z;
      float onRoad = (ru.x > 0.0 && ru.y > 0.0 && ru.x < 1.0 && ru.y < 1.0) ? step(0.45, texture2D(uRoads, ru).a) : 0.0;
      has = onRoad * step(0.15, hash12(c2));
    } else {
      has = step(0.9, hash12(c2));
    }
    float dl = length(en3 - lpos);
    pool += exp(-dl * dl / 36.0) * has;
    core += smoothstep(1.4, 0.15, dl) * has;
  }
  pool = min(pool, 1.0);
  float res = 1.0 - smoothstep(5.0, 14.0, length(fwidth(en3)));
  float avgPool = 0.18 * (0.7 + 0.6 * hash12(floor(en3 / 150.0)));
  if (haveRoads) { vec2 ra = (en3 - uRoadsRect.xy) / uRoadsRect.z; avgPool = (ra.x > 0.0 && ra.y > 0.0 && ra.x < 1.0 && ra.y < 1.0) ? texture2D(uRoads, ra).a * 0.55 : 0.0; }
  float lit = mix(avgPool, pool, res);
  totalEmissiveRadiance += vec3(1.0, 0.72, 0.38) * smoothstep(0.15, 0.5, gBuilt) * (lit * 0.34 + core * res * 1.4) * uNight;
  // aprons and taxiways are lit at night (apron floodlights, spill light): a faint warm glow so the pavement reads against the dark grass
  totalEmissiveRadiance += vec3(0.62, 0.55, 0.42) * gPaved * uNight * 0.12;
}
`);
  };
  mat.customProgramCacheKey = () => (PRO ? 'pro-' : '') + (overlay ? 'terrain-ov' : 'terrain') + (roads ? '-rd' : '') + (imagery ? '-img' : '');
  return mat;
}
