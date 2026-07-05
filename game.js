/* ============================================================================
   RIDGEWALKER — cozy diorama hiking sim (web prototype)
   Draw one freeform path from START to CAMP; the hiker walks it while terrain,
   weather and fading light drain Energy and Warmth. One decision. One path.
   ============================================================================ */
'use strict';

/* ----------------------------------------------------------------------------
   0. Small math / RNG / noise utilities
---------------------------------------------------------------------------- */
const TAU = Math.PI * 2;
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = t => t * t * (3 - 2 * t);
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// 2D simplex noise, permutation seeded from an RNG. Returns ~[-1,1].
function makeSimplex(rand) {
  const perm = new Uint8Array(512);
  const src = new Uint8Array(256);
  for (let i = 0; i < 256; i++) src[i] = i;
  for (let i = 255; i > 0; i--) { const j = (rand() * (i + 1)) | 0; const t = src[i]; src[i] = src[j]; src[j] = t; }
  for (let i = 0; i < 512; i++) perm[i] = src[i & 255];
  const grad = [[1, 1], [-1, 1], [1, -1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]];
  const F2 = 0.5 * (Math.sqrt(3) - 1), G2 = (3 - Math.sqrt(3)) / 6;
  return function (xin, yin) {
    const s = (xin + yin) * F2;
    const i = Math.floor(xin + s), j = Math.floor(yin + s);
    const t = (i + j) * G2;
    const x0 = xin - (i - t), y0 = yin - (j - t);
    let i1, j1; if (x0 > y0) { i1 = 1; j1 = 0; } else { i1 = 0; j1 = 1; }
    const x1 = x0 - i1 + G2, y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2, y2 = y0 - 1 + 2 * G2;
    const ii = i & 255, jj = j & 255;
    const gi0 = perm[ii + perm[jj]] & 7;
    const gi1 = perm[ii + i1 + perm[jj + j1]] & 7;
    const gi2 = perm[ii + 1 + perm[jj + 1]] & 7;
    let n0 = 0, n1 = 0, n2 = 0;
    let t0 = 0.5 - x0 * x0 - y0 * y0; if (t0 > 0) { t0 *= t0; n0 = t0 * t0 * (grad[gi0][0] * x0 + grad[gi0][1] * y0); }
    let t1 = 0.5 - x1 * x1 - y1 * y1; if (t1 > 0) { t1 *= t1; n1 = t1 * t1 * (grad[gi1][0] * x1 + grad[gi1][1] * y1); }
    let t2 = 0.5 - x2 * x2 - y2 * y2; if (t2 > 0) { t2 *= t2; n2 = t2 * t2 * (grad[gi2][0] * x2 + grad[gi2][1] * y2); }
    return 70 * (n0 + n1 + n2);
  };
}

/* ----------------------------------------------------------------------------
   1. Terrain type table (hidden hex-tile logic lives under a smooth surface)
---------------------------------------------------------------------------- */
// speed: movement multiplier · energy/warmth: drain multipliers · injury: risk/sec
const TERRAIN = {
  short_grass:   { name: 'short grass',    col: 0x8fb964, speed: 1.15, energy: 0.55, warmth: 0.45, injury: 0.00 },
  long_grass:    { name: 'long grass',     col: 0x7ba553, speed: 1.00, energy: 0.75, warmth: 0.45, injury: 0.00 },
  scrub:         { name: 'dense scrub',    col: 0x6f9a4c, speed: 0.82, energy: 1.05, warmth: 0.45, injury: 0.00 },
  forest:        { name: 'forest',         col: 0x517f42, speed: 0.90, energy: 0.85, warmth: 0.30, injury: 0.00, shelter: 0.6 },
  dense_forest:  { name: 'dense forest',   col: 0x3f6a36, speed: 0.74, energy: 0.95, warmth: 0.24, injury: 0.00, shelter: 0.85 },
  rocky:         { name: 'rocky ground',   col: 0x9a9284, speed: 0.86, energy: 1.20, warmth: 0.60, injury: 0.02 },
  smooth_rock:   { name: 'smooth rock',    col: 0xaba597, speed: 1.02, energy: 1.00, warmth: 0.60, injury: 0.01 },
  slippery_rock: { name: 'slippery rock',  col: 0x92a0a6, speed: 0.80, energy: 1.10, warmth: 0.72, injury: 0.07 },
  scree:         { name: 'loose scree',    col: 0xb2a88f, speed: 1.10, energy: 1.65, warmth: 0.70, injury: 0.11 },
  boulder:       { name: 'boulder field',  col: 0x8b8578, speed: 0.60, energy: 1.55, warmth: 0.70, injury: 0.06 },
  goat_track:    { name: 'goat track',     col: 0xbaae8c, speed: 1.22, energy: 0.85, warmth: 0.62, injury: 0.03 },
  river:         { name: 'river crossing', col: 0x4f97c6, speed: 0.55, energy: 1.55, warmth: 1.70, injury: 0.02, wet: true },
  marsh:         { name: 'marsh',          col: 0x6d8a63, speed: 0.68, energy: 1.35, warmth: 0.95, injury: 0.01, wet: true },
  snow:          { name: 'snow patch',     col: 0xeef3f7, speed: 0.78, energy: 1.35, warmth: 1.45, injury: 0.03 },
  ridge:         { name: 'exposed ridge',  col: 0xbcb3a2, speed: 1.16, energy: 0.90, warmth: 1.55, injury: 0.02, exposed: true },
  berry:         { name: 'berry zone',     col: 0x6a9a50, speed: 1.00, energy: 0.55, warmth: 0.45, injury: 0.00, food: true },
};

const WEATHER = {
  clear: { name: 'clear', icon: '☀️', energy: 1.00, warmth: 1.00, speed: 1.00, wind: 0.2 },
  wind:  { name: 'wind',  icon: '🌬️', energy: 1.05, warmth: 1.25, speed: 0.98, wind: 1.0 },
  rain:  { name: 'rain',  icon: '🌧️', energy: 1.30, warmth: 1.15, speed: 0.85, wind: 0.5, wet: true },
  fog:   { name: 'fog',   icon: '🌫️', energy: 1.05, warmth: 1.05, speed: 0.94, wind: 0.3, foggy: true },
  frost: { name: 'frost', icon: '❄️', energy: 1.10, warmth: 1.30, speed: 0.92, wind: 0.4, frost: true },
};

/* ----------------------------------------------------------------------------
   2. World generation — heightfield, river, terrain classification
---------------------------------------------------------------------------- */
const HALF = 60;           // world spans [-HALF, HALF] on X and Z
const EDGE_X = 48;         // start / camp sit near ±EDGE_X

const World = {
  seed: 0, level: 1, diff: 0,
  nH: null, nM: null, nR: null, nHash: null, nWarp: null,
  snowLine: 15, rockLine: 8, ridgeLine: 10, mountAmp: 18,
  riverPhase: 0, riverAmp: 20, hasRiver: true,
  start: { x: -EDGE_X, z: 0 }, camp: { x: EDGE_X, z: 0 },

  generate(seed, level) {
    this.seed = seed; this.level = level;
    this.diff = Math.min(1, (level - 1) / 9);            // 0..1 difficulty ramp
    const rand = mulberry32(seed);
    this.nH = makeSimplex(mulberry32(seed ^ 0x9e3779b1));
    this.nM = makeSimplex(mulberry32(seed ^ 0x1234567));
    this.nR = makeSimplex(mulberry32(seed ^ 0xabcdef));
    this.nHash = makeSimplex(mulberry32(seed ^ 0x55aa55aa));
    this.nWarp = makeSimplex(mulberry32(seed ^ 0x0f0f0f0f));

    this.mountAmp = 16 + this.diff * 12;
    this.snowLine = 15 - this.diff * 3.5;
    this.rockLine = 8 - this.diff * 2.2;
    this.ridgeLine = 9.5 - this.diff * 2.0;
    this.riverPhase = rand() * TAU;
    this.riverAmp = 14 + rand() * 12;
    this.riverBase = (rand() - 0.5) * 14;
    this.riverWidth = 2.0 + rand() * 1.2 + this.diff * 0.8;
    this.hasRiver = true;
    // massif corner varies per seed — a fixed corner would bias every route's
    // second half harder (spec: no directional difficulty bias)
    this.msx = rand() < 0.5 ? -1 : 1;
    this.msz = rand() < 0.5 ? -1 : 1;

    // hydrology profile must exist before anything samples heightAt
    this.buildRiverProfile();

    // choose sheltered low spots for start & camp
    this.start = this.findFlatSpot(-EDGE_X, rand);
    this.camp = this.findFlatSpot(EDGE_X, rand);
  },

  // domain-warped fractal
  fbm(n, x, y, oct, lac, gain) {
    let f = 1, a = 1, s = 0, m = 0;
    for (let i = 0; i < oct; i++) { s += a * n(x * f, y * f); m += a; f *= lac; a *= gain; }
    return s / m;
  },

  riverCenterX(z) {
    // meandering centreline as a function of z (kept low-frequency — sharp
    // hairpins make the water ribbon self-intersect)
    return this.riverBase + this.riverAmp * this.nR(z * 0.018 + this.riverPhase, 3.1)
      + 3.2 * this.nR(z * 0.038, 8.7);
  },
  riverDist(x, z) {
    return Math.abs(x - this.riverCenterX(z));
  },
  // 1 in the valley, tapering to 0 where the mountain frame rises — the river
  // reads as a spring/gorge instead of a ribbon climbing over the peaks
  riverFade(z) {
    return 1 - smoothstep(0.60, 0.72, Math.abs(z) / HALF);
  },

  // Hydrology: precompute the channel bed along the centreline and force it
  // monotonically downhill in the flow direction. Water never runs uphill;
  // where the land rises downstream the river cuts a gorge through it, and
  // steep bed drops become visible rapids.
  riverStep: 0.5, riverBed: null, flowDir: 1,
  buildRiverProfile() {
    const n = Math.round((HALF * 2) / this.riverStep) + 1;
    const raw = new Float32Array(n);
    const depth = 2.2 + this.diff * 0.5;
    for (let i = 0; i < n; i++) {
      const z = -HALF + i * this.riverStep;
      raw[i] = this.baseHeightAt(this.riverCenterX(z), z) - depth;
    }
    // flow from the higher half toward the lower half
    let a = 0, b = 0;
    for (let i = 0; i < n >> 1; i++) { a += raw[i]; b += raw[n - 1 - i]; }
    this.flowDir = a >= b ? 1 : -1;                 // +1 → downstream is +z
    const bed = new Float32Array(n);
    const i0 = this.flowDir === 1 ? 0 : n - 1;
    let cur = raw[i0];
    for (let k = 0; k < n; k++) {
      const i = this.flowDir === 1 ? k : n - 1 - k;
      cur = Math.min(raw[i], cur - 0.01);           // always descending downstream
      cur = Math.max(cur, 0.1);                     // don't burrow under the pedestal
      bed[i] = cur;
    }
    this.riverBed = bed;
  },
  riverBedAt(z) {
    const f = clamp((z + HALF) / this.riverStep, 0, this.riverBed.length - 1);
    const i = Math.floor(f), t = f - i;
    return this.riverBed[i] * (1 - t) + this.riverBed[Math.min(i + 1, this.riverBed.length - 1)] * t;
  },
  riverWaterAt(z) { return this.riverBedAt(z) + 0.35; },

  // landform without the river carve — the hydrology profile is derived from
  // this, so the carve itself can reference the profile without recursion
  baseHeightAt(x, z) {
    // gentle domain warp for organic flow
    const wx = x + 6 * this.nWarp(x * 0.02, z * 0.02);
    const wz = z + 6 * this.nWarp(x * 0.02 + 40, z * 0.02 - 20);
    const u = wx / HALF, v = wz / HALF;

    let h = 0;
    h += this.fbm(this.nH, wx * 0.020, wz * 0.020, 4, 2.0, 0.5) * 5.0;   // broad landform
    h += this.fbm(this.nH, wx * 0.060, wz * 0.060, 3, 2.1, 0.5) * 1.9;   // medium
    h += this.fbm(this.nH, wx * 0.150, wz * 0.150, 2, 2.0, 0.5) * 0.6;   // fine
    h += 3.0;                                                             // lift valley floor

    // mountain frame rising toward north/south edges
    const edge = smoothstep(0.34, 1.0, Math.abs(v));
    const ridged = 1 - Math.abs(this.fbm(this.nH, wx * 0.035 + 11, wz * 0.035 - 7, 3, 2.0, 0.55));
    h += edge * (4 + this.mountAmp * ridged * ridged);

    // a taller snowy massif toward one corner (like the reference)
    const massif = smoothstep(0.35, 1.15, u * 0.55 * this.msx + v * 0.85 * this.msz);
    h += massif * (this.mountAmp * 0.5) * (0.6 + 0.5 * ridged);
    return h;
  },

  heightAt(x, z) {
    let h = this.baseHeightAt(x, z);
    // river carve: channel floor follows the monotonic bed profile, blending
    // back to the natural terrain at the banks; fade tapers the whole cut
    // into a dry ravine where the frame mountains rise
    if (this.hasRiver && this.riverBed) {
      const fade = this.riverFade(z);
      if (fade > 0.02) {
        const d = this.riverDist(x, z);
        const carveW = this.riverWidth + 2.8;
        if (d < carveW) {
          const bed = this.riverBedAt(z);
          const t = smoothstep(this.riverWidth * 0.7, carveW, d);
          const carved = bed + (h - bed) * t;
          if (carved < h) h = lerp(h, carved, fade);
          h = Math.max(h, 0.2);
        }
      }
    }
    return h;
  },

  slopeAt(x, z) {
    const e = 1.2;
    const hx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
    const hz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
    return Math.sqrt(hx * hx + hz * hz) / (2 * e);
  },

  hash01(x, z) { return this.nHash(x * 0.9, z * 0.9) * 0.5 + 0.5; },
  moisture(x, z) { return this.fbm(this.nM, x * 0.03 + 5, z * 0.03 - 9, 3, 2.0, 0.55); },

  typeAt(x, z, h, slope) {
    // actual water exists only where the channel is fully carved (fade ≈ 1)
    const rf = this.hasRiver ? this.riverFade(z) : 0;
    if (rf > 0.9 && this.riverDist(x, z) < this.riverWidth * 0.9) return 'river';
    const r = this.hash01(x, z);
    const m = this.moisture(x, z);

    // near river banks & low ground → marsh sometimes
    if (rf > 0.9 && this.riverDist(x, z) < this.riverWidth + 2.4 && h < 3.4 && m > 0.05)
      return r < 0.6 ? 'marsh' : 'long_grass';

    if (h > this.snowLine) {
      if (slope > 1.05) return 'scree';
      return r < 0.85 ? 'snow' : 'slippery_rock';
    }
    if (h > this.rockLine + 3) {
      if (slope > 1.15) return 'scree';
      if (slope > 0.8) return r < 0.5 ? 'slippery_rock' : 'rocky';
      if (r < 0.06) return 'goat_track';
      if (slope < 0.32 && h > this.ridgeLine) return 'ridge';
      return r < 0.4 ? 'boulder' : 'smooth_rock';
    }
    if (h > this.rockLine) {
      if (slope > 0.95) return 'scree';
      if (slope < 0.3 && h > this.ridgeLine) return 'ridge';
      if (r < 0.05) return 'goat_track';
      return r < 0.55 ? 'rocky' : 'smooth_rock';
    }
    // lowland: moisture drives vegetation
    if (m > 0.34) {
      if (r < 0.05) return 'berry';
      return (m > 0.5 && h < 6) ? 'dense_forest' : 'forest';
    }
    if (m > 0.12) return r < 0.15 ? 'forest' : 'scrub';
    if (m > -0.25) return r < 0.5 ? 'long_grass' : 'short_grass';
    return 'short_grass';
  },

  findFlatSpot(px, rand) {
    let best = null, bestScore = 1e9;
    for (let i = 0; i < 40; i++) {
      const z = (rand() - 0.5) * 26;          // keep start/camp near the valley centre
      const x = px + (rand() - 0.5) * 8;
      if (this.riverDist(x, z) < this.riverWidth + 3) continue;
      const h = this.heightAt(x, z);
      const s = this.slopeAt(x, z);
      const score = s * 4 + Math.abs(h - 3) + Math.abs(z) * 0.05;
      if (score < bestScore) { bestScore = score; best = { x, z }; }
    }
    return best || { x: px, z: 0 };
  },
};

/* ----------------------------------------------------------------------------
   3. Three.js scene, camera, lighting, sky
---------------------------------------------------------------------------- */
let renderer, scene, camera, sky, sun, hemi, fill, campLight;
let campGlow = 0;   // base campfire-light level; loop() applies flicker on top
// coarse-pointer devices get a lighter rendering tier (phones/tablets)
const IS_TOUCH = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
let camOrbit = { az: -0.9, el: 0.72, r: 128, tx: 0, ty: 2, tz: 0 };

function initThree() {
  const app = document.getElementById('app');
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setSize(innerWidth, innerHeight);
  renderer.setPixelRatio(Math.min(devicePixelRatio, IS_TOUCH ? 1.5 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  app.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xd6e2ea, 150, 480);

  // gradient sky dome with a sun glow tied to the directional light
  const skyGeo = new THREE.SphereGeometry(400, 32, 16);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: {
      top: { value: new THREE.Color(0x5b8cc8) },
      mid: { value: new THREE.Color(0xa9cbe4) },
      bottom: { value: new THREE.Color(0xe8ddc4) },
      sunDir: { value: new THREE.Vector3(-0.4, 0.6, 0.3).normalize() },
      sunCol: { value: new THREE.Color(0xfff2d8) },
      glow: { value: 1.0 },
    },
    vertexShader: `varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
    fragmentShader: `uniform vec3 top; uniform vec3 mid; uniform vec3 bottom;
      uniform vec3 sunDir; uniform vec3 sunCol; uniform float glow; varying vec3 vP;
      void main(){
        vec3 d = normalize(vP);
        float h = d.y;
        vec3 c = h > 0.0 ? mix(mid, top, pow(h,0.62)) : mix(mid, bottom, pow(clamp(-h*1.6,0.0,1.0),0.6));
        float s = max(dot(d, sunDir), 0.0);
        c += sunCol * glow * (pow(s, 350.0)*0.9 + pow(s, 24.0)*0.22 + pow(s, 3.0)*0.08);
        gl_FragColor = vec4(c,1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  sky = new THREE.Mesh(skyGeo, skyMat);
  sky.renderOrder = -1;
  scene.add(sky);

  sun = new THREE.DirectionalLight(0xffe9c4, 3.0);
  sun.position.set(-70, 90, 40);
  sun.castShadow = true;
  const shadowRes = IS_TOUCH ? 2048 : 4096;
  sun.shadow.mapSize.set(shadowRes, shadowRes);
  sun.shadow.camera.near = 20; sun.shadow.camera.far = 340;
  const S = 100;
  sun.shadow.camera.left = -S; sun.shadow.camera.right = S;
  sun.shadow.camera.top = S; sun.shadow.camera.bottom = -S;
  sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.4;
  scene.add(sun);
  scene.add(sun.target);

  hemi = new THREE.HemisphereLight(0xa8c8e8, 0x5c6650, 0.55);
  scene.add(hemi);
  fill = new THREE.DirectionalLight(0x9db8dc, 0.3);
  fill.position.set(60, 40, -50);
  scene.add(fill);

  campLight = new THREE.PointLight(0xffb060, 0, 22, 2);
  scene.add(campLight);

  applyCamera();
  addEventListener('resize', onResize);
}

function onResize() {
  if (camera) {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    // orientation flips (phone rotate) need a different framing to keep both
    // START and CAMP on screen; plain resizes keep the player's orbit
    if (aspectCat() !== frameCat && Game.state !== 'title') frameCamera();
    else applyCamera();
  }
  renderer.setSize(innerWidth, innerHeight);
}

function applyCamera() {
  if (!camera) { camera = new THREE.PerspectiveCamera(34, innerWidth / innerHeight, 1, 900); }
  const { az, el, r, tx, ty, tz } = camOrbit;
  camera.position.set(
    tx + r * Math.cos(el) * Math.sin(az),
    ty + r * Math.sin(el),
    tz + r * Math.cos(el) * Math.cos(az)
  );
  camera.lookAt(tx, ty, tz);
}

// Frame the diorama across the valley so both START (left) and CAMP (right)
// sit comfortably inset from the screen edges — matches the reference framing.
// On narrow (portrait) screens the START→CAMP axis is rotated to run up the
// tall screen axis and the FOV widens, otherwise the markers land off-screen.
let camBaseR = 148, frameCat = 'wide';
function aspectCat() {
  const a = innerWidth / innerHeight;
  return a < 0.9 ? 'portrait' : a < 1.4 ? 'square' : 'wide';
}
function frameCamera() {
  const mx = (World.start.x + World.camp.x) / 2;
  const mz = (World.start.z + World.camp.z) / 2;
  frameCat = aspectCat();
  if (frameCat === 'portrait') { camera.fov = 44; camBaseR = 178; camOrbit.az = -0.32 + Math.PI / 2; }
  else if (frameCat === 'square') { camera.fov = 38; camBaseR = 156; camOrbit.az = -0.32; }
  else { camera.fov = 34; camBaseR = 148; camOrbit.az = -0.32; }
  camera.updateProjectionMatrix();
  camOrbit.el = 0.68; camOrbit.r = camBaseR;
  camOrbit.tx = mx * 0.2; camOrbit.ty = 5; camOrbit.tz = mz * 0.2;
  applyCamera();
}

/* ----------------------------------------------------------------------------
   4. Mesh construction for a generated world
---------------------------------------------------------------------------- */
let worldGroup = null;          // holds everything for the current map
let terrainMesh = null;
let cloudShadow = null;         // terrain-hugging overlay of drifting cloud shade
let dayPhase = 0.12;            // last time-of-day phase, for shadow strength
let startMarker, campMarker, startRing, campRing;
let hikerGroup = null, hikerBob = 0;
let animalZones = [];
let cloudGroup = null, rainSystem = null;
const tmpColor = new THREE.Color();
const tmpColor2 = new THREE.Color();

function disposeWorld() {
  if (!worldGroup) return;
  worldGroup.traverse(o => {
    if (o.isInstancedMesh) o.dispose();   // frees instanceMatrix/instanceColor GL buffers
    if (o.geometry) o.geometry.dispose();
    if (o.material) { (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m.dispose()); }
  });
  scene.remove(worldGroup);
  worldGroup = null; terrainMesh = null; rainSystem = null; cloudGroup = null;
  riverMesh = null; riverBaseY = null; riverRowArc = null; riverPathRows = null; riverFoam = null;
  cloudShadow = null;
}

function buildWorld() {
  disposeWorld();
  worldGroup = new THREE.Group();
  scene.add(worldGroup);

  buildTerrain();
  buildRiver();
  buildScatter();
  buildMarkers();
  buildClouds();
  buildRain();
  buildAnimals();
}

// Continuous, realistic terrain colouring: layered blends (grass → forest floor →
// rock → scree → snow) driven by height/slope/moisture noise, plus baked
// concavity AO. The hidden TERRAIN type table still drives the simulation.
const TCOL = {
  lush: new THREE.Color(0x4f8138), meadow: new THREE.Color(0x78a24e), dry: new THREE.Color(0x99a05a),
  forestFloor: new THREE.Color(0x3a5a2d),
  rockLo: new THREE.Color(0x847e74), rockHi: new THREE.Color(0x6f6f6e), rockDark: new THREE.Color(0x4f4d49),
  scree: new THREE.Color(0x9d968a), snow: new THREE.Color(0xf3f7fb),
  bank: new THREE.Color(0x77674a), marsh: new THREE.Color(0x5c7846),
};
const _rockC = new THREE.Color();

function terrainColorAt(x, z, h, slope, out) {
  const m = World.moisture(x, z);
  const patch = World.nHash(x * 0.045 + 7, z * 0.045 - 3);       // broad field patches
  const grain = World.hash01(x * 1.7, z * 1.7) - 0.5;            // fine grain

  // grass base — lush in moist ground, dry straw on parched patches
  out.copy(TCOL.meadow);
  out.lerp(TCOL.lush, smoothstep(0.0, 0.5, m + patch * 0.3));
  out.lerp(TCOL.dry, smoothstep(0.1, 0.55, -m + patch * 0.3) * 0.5);
  // dark forest floor under canopy zones (matches the tree distribution)
  out.lerp(TCOL.forestFloor, smoothstep(0.30, 0.55, m) * 0.8);

  // rock exposure by slope and altitude, with noisy striations
  const rockT = Math.max(
    smoothstep(0.62, 1.05, slope + grain * 0.2) * 0.94,
    smoothstep(World.rockLine - 1.2, World.rockLine + 2.0, h + patch * 1.4));
  if (rockT > 0.01) {
    _rockC.copy(TCOL.rockLo).lerp(TCOL.rockHi, smoothstep(6, World.snowLine, h));
    _rockC.lerp(TCOL.rockDark, clamp(0.5 - grain * 1.6, 0, 1) * 0.4);
    if (slope > 0.8 && h > World.rockLine - 1)
      _rockC.lerp(TCOL.scree, smoothstep(0.8, 1.35, slope + grain * 0.3) * 0.5);
    out.lerp(_rockC, clamp(rockT, 0, 1));
  }

  // snow — settles on high, flat-ish faces; noisy edge gives natural streaks
  const snowT = smoothstep(World.snowLine - 2.5, World.snowLine + 1.8, h + patch * 2.4) *
    smoothstep(1.65, 0.45, slope + grain * 0.25);
  out.lerp(TCOL.snow, clamp(snowT, 0, 1));
  // light dusting band below the snowline
  const dust = smoothstep(World.snowLine - 3.5, World.snowLine + 0.5, h + patch * 1.5) *
    smoothstep(0.95, 0.3, slope);
  out.lerp(TCOL.snow, clamp(dust * (0.45 + grain * 0.6), 0, 1) * 0.5);

  // wet earth along the river, marsh tint on low moist banks
  if (World.hasRiver) {
    const rf = World.riverFade(z);
    if (rf > 0.08) {
      const d = World.riverDist(x, z);
      const bankT = smoothstep(World.riverWidth + 1.3, World.riverWidth * 0.5, d) * rf;
      if (bankT > 0) {
        out.lerp(TCOL.bank, bankT * 0.6);
        if (h < 3.4 && m > 0.05 && d > World.riverWidth)
          out.lerp(TCOL.marsh, bankT * 0.5);
        // darken the submerged bed so the water above reads deep (only where
        // water actually exists — the dry ravine near the map edge stays earthy)
        out.lerp(tmpColor2.setHex(0x33464e), smoothstep(World.riverWidth * 0.95, World.riverWidth * 0.4, d) * smoothstep(0.85, 0.95, rf) * 0.75);
      }
    }
  }
  return out;
}

function buildTerrain() {
  const SEG = IS_TOUCH ? 200 : 240;
  const step = (HALF * 2) / SEG;
  const N = SEG + 1;
  const positions = new Float32Array(N * N * 3);
  const colors = new Float32Array(N * N * 3);

  // height grid first — slope + concavity AO come from finite differences,
  // which is far cheaper than calling World.slopeAt per vertex
  const H = new Float32Array(N * N);
  for (let j = 0; j < N; j++) {
    const z = -HALF + j * step;
    for (let i = 0; i < N; i++) H[j * N + i] = World.heightAt(-HALF + i * step, z);
  }
  const hAt = (i, j) => H[clamp(j, 0, SEG) * N + clamp(i, 0, SEG)];

  let p = 0;
  const K = 5;                       // AO sampling radius in cells (~2.5 units)
  for (let j = 0; j < N; j++) {
    const z = -HALF + j * step;
    for (let i = 0; i < N; i++) {
      const x = -HALF + i * step;
      const h = H[j * N + i];
      positions[p] = x; positions[p + 1] = h; positions[p + 2] = z;

      const dhx = (hAt(i + 2, j) - hAt(i - 2, j)) / (4 * step);
      const dhz = (hAt(i, j + 2) - hAt(i, j - 2)) / (4 * step);
      const slope = Math.sqrt(dhx * dhx + dhz * dhz);

      terrainColorAt(x, z, h, slope, tmpColor);

      // concavity AO: hollows darken, ridges catch light
      const around = (hAt(i + K, j) + hAt(i - K, j) + hAt(i, j + K) + hAt(i, j - K) +
        hAt(i + K, j + K) + hAt(i - K, j - K) + hAt(i + K, j - K) + hAt(i - K, j + K)) / 8;
      const ao = clamp(1 - (around - h) * 0.10, 0.72, 1.10);
      tmpColor.multiplyScalar(ao * (1 + (World.hash01(x * 0.7 + 31, z * 0.7) - 0.5) * 0.09));

      colors[p] = tmpColor.r; colors[p + 1] = tmpColor.g; colors[p + 2] = tmpColor.b;
      p += 3;
    }
  }
  const indices = new Uint32Array(SEG * SEG * 6);
  let q = 0;
  for (let j = 0; j < SEG; j++) {
    for (let i = 0; i < SEG; i++) {
      const a = j * N + i, b = a + 1, c = a + N, d = c + 1;
      indices[q++] = a; indices[q++] = c; indices[q++] = b;
      indices[q++] = b; indices[q++] = c; indices[q++] = d;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();

  // planar UVs for the drifting cloud-shadow overlay
  const uvs = new Float32Array(N * N * 2);
  let q2 = 0;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { uvs[q2++] = i / SEG; uvs[q2++] = j / SEG; }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));

  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0.0 });
  terrainMesh = new THREE.Mesh(geo, mat);
  terrainMesh.receiveShadow = true;
  terrainMesh.castShadow = true;
  worldGroup.add(terrainMesh);

  // cloud shadows: a second pass over the same geometry with a scrolling
  // soft-blob alpha texture — big moving light/dark patches like the reference
  cloudShadow = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
    map: cloudShadowTexture(), transparent: true, opacity: 0.35,
    depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
  cloudShadow.renderOrder = 1;
  worldGroup.add(cloudShadow);

  // soft ground skirt so edges don't float
  const skirt = new THREE.Mesh(
    new THREE.CylinderGeometry(HALF * 1.44, HALF * 1.44, 8, 48, 1, true),
    new THREE.MeshStandardMaterial({ color: 0x3a352b, roughness: 1, side: THREE.DoubleSide })
  );
  skirt.position.y = -4;
  worldGroup.add(skirt);
  const base = new THREE.Mesh(
    new THREE.CircleGeometry(HALF * 1.44, 48),
    new THREE.MeshStandardMaterial({ color: 0x2c2820, roughness: 1 })
  );
  base.rotation.x = -Math.PI / 2; base.position.y = -8;
  worldGroup.add(base);
}

let riverMesh = null, riverBaseY = null, riverRowArc = null, riverPathRows = null, riverFoam = null;
function buildRiver() {
  riverMesh = null; riverBaseY = null; riverRowArc = null; riverPathRows = null; riverFoam = null;
  if (!World.hasRiver) return;
  const zs = [];
  for (let z = -HALF; z <= HALF; z += 0.8) zs.push(z);
  if (World.flowDir === -1) zs.reverse();          // walk rows downstream
  const pos = [], col = [], idx = [], arcs = [], rowsMeta = [];
  const deep = new THREE.Color(0x255b80), calm = new THREE.Color(0x3f83ab), white = new THREE.Color(0xd8ecf4);
  let rows = 0, _prevPx = 0, _prevPz = 0, arc = 0, prevCx = 0, prevZ = 0, prevWater = 0;
  for (let k = 0; k < zs.length; k++) {
    const z = zs[k];
    const fade = World.riverFade(z);
    // water only where the channel is fully carved — it emerges from the gorge
    if (fade < 0.9) { if (rows > 1) break; rows = 0; arc = 0; pos.length = col.length = idx.length = arcs.length = rowsMeta.length = 0; continue; }
    const cx = World.riverCenterX(z);
    const z2 = zs[Math.min(k + 1, zs.length - 1)];
    const cx2 = World.riverCenterX(z2);
    const tx = cx2 - cx, tz = z2 - z;
    const tl = Math.hypot(tx, tz) || 1;
    let px = -tz / tl, pz = tx / tl;
    // blend with the previous row's perpendicular so tight bends don't twist
    if (rows > 0) {
      px = px * 0.45 + _prevPx * 0.55; pz = pz * 0.45 + _prevPz * 0.55;
      const pl = Math.hypot(px, pz) || 1; px /= pl; pz /= pl;
      arc += Math.hypot(cx - prevCx, z - prevZ);
    }
    _prevPx = px; _prevPz = pz;

    const hw = World.riverWidth * 0.85;
    // FLAT water level from the hydrology profile — same height across the
    // row, monotonically descending downstream (water never runs uphill)
    const water = World.riverWaterAt(z);
    pos.push(cx + px * hw, water, z + pz * hw);
    pos.push(cx - px * hw, water, z - pz * hw);
    arcs.push(arc, arc);
    rowsMeta.push({ x: cx, z, y: water, px, pz, hw });

    // colour by flow physics: steep bed drop → whitewater; deep gorge cut →
    // dark pool; gentle valley glide → calm teal
    const drop = rows > 0 ? Math.max(0, prevWater - water) / Math.max(0.3, Math.hypot(cx - prevCx, z - prevZ)) : 0;
    const cut = clamp((World.baseHeightAt(cx, z) - World.riverBedAt(z)) / 5, 0, 1);
    tmpColor.copy(calm).lerp(deep, cut * 0.9).lerp(white, clamp(drop * 9, 0, 0.85));
    col.push(tmpColor.r, tmpColor.g, tmpColor.b, tmpColor.r, tmpColor.g, tmpColor.b);
    prevCx = cx; prevZ = z; prevWater = water;

    if (rows > 0) {
      const a = (rows - 1) * 2;
      // wound so face normals point up — down-facing quads get backface-culled
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
    rows++;
  }
  if (rows < 2) return;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = new THREE.MeshPhysicalMaterial({
    vertexColors: true, roughness: 0.06, metalness: 0.0,
    clearcoat: 1.0, clearcoatRoughness: 0.18,
    transparent: true, opacity: 0.9, emissive: 0x0a1f2e, emissiveIntensity: 0.3,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  riverMesh = new THREE.Mesh(geo, mat);
  riverMesh.name = 'river';
  riverMesh.receiveShadow = true;
  riverBaseY = Float32Array.from(pos.filter((_, i) => i % 3 === 1));
  riverRowArc = Float32Array.from(arcs);
  riverPathRows = rowsMeta;
  worldGroup.add(riverMesh);
  buildRiverFoam();
}

// flecks of foam drifting downstream — the clearest "this water flows" cue
function buildRiverFoam() {
  if (!riverPathRows || riverPathRows.length < 4) return;
  const N = 42;
  const rand = mulberry32(World.seed ^ 0xf0a3);
  const geo = new THREE.BufferGeometry();
  const p = new Float32Array(N * 3);
  const meta = [];
  for (let i = 0; i < N; i++) {
    meta.push({ row: rand() * (riverPathRows.length - 1), side: (rand() - 0.5) * 1.5, speed: 2.2 + rand() * 1.6 });
  }
  geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
  const mat = new THREE.PointsMaterial({ color: 0xe8f4fa, size: 0.42, transparent: true, opacity: 0.55, depthWrite: false });
  riverFoam = new THREE.Points(geo, mat);
  riverFoam.userData.meta = meta;
  riverFoam.renderOrder = 2;
  worldGroup.add(riverFoam);
}

// Trees, rocks, bushes as instanced meshes — two species distributed by
// altitude & moisture: broadleaf woods in the moist valley, conifers climbing
// to the treeline, matching the reference photo.
function buildScatter() {
  const rand = mulberry32(World.seed ^ 0x777);
  const trunks = [], conifers = [], broadleafs = [], rocks = [], bushes = [];
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), scl = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const treeline = World.rockLine + 2.5;

  const density = 1.7;  // sampling grid spacing
  for (let x = -HALF + 2; x < HALF - 2; x += density) {
    for (let z = -HALF + 2; z < HALF - 2; z += density) {
      const jx = x + (rand() - 0.5) * density;
      const jz = z + (rand() - 0.5) * density;
      if (World.hasRiver && World.riverFade(jz) > 0.1 &&
        World.riverDist(jx, jz) < World.riverWidth + 0.6) continue;
      const h = World.heightAt(jx, jz);
      const slope = World.slopeAt(jx, jz);
      const type = World.typeAt(jx, jz, h, slope);
      const rr = rand();
      const m = World.moisture(jx, jz);
      // broadleaf share: high in the low moist valley, none near the treeline
      const blShare = smoothstep(treeline - 2, 3, h) * 0.85 * smoothstep(-0.1, 0.4, m);

      if (type === 'dense_forest' || type === 'forest') {
        const prob = type === 'dense_forest' ? 0.95 : 0.72;
        if (rr < prob) addTree(jx, h, jz, rand, trunks, rand() < blShare ? broadleafs : conifers, m4, q, pos, scl, up, false, rand() < blShare);
      } else if (type === 'scrub') {
        if (rr < 0.14) addTree(jx, h, jz, rand, trunks, conifers, m4, q, pos, scl, up, true);
        else if (rr < 0.32) addBush(jx, h, jz, rand, bushes, m4, pos, scl, false);
      } else if ((type === 'rocky' || type === 'smooth_rock' || type === 'scree' ||
        type === 'boulder' || type === 'slippery_rock') && rr < 0.4) {
        addRock(jx, h, jz, rand, rocks, m4, q, pos, scl);
        // sparse hardy conifers up to the treeline
        if (h < treeline && slope < 0.7 && rand() < 0.10)
          addTree(jx, h, jz, rand, trunks, conifers, m4, q, pos, scl, up, true);
      } else if ((type === 'long_grass' || type === 'berry') && rr < 0.14) {
        addBush(jx, h, jz, rand, bushes, m4, pos, scl, type === 'berry');
      } else if (type === 'short_grass' && rr < 0.025) {
        addTree(jx, h, jz, rand, trunks, rand() < 0.6 ? broadleafs : conifers, m4, q, pos, scl, up, false, true);
      } else if (type === 'ridge' && rr < 0.1) {
        addRock(jx, h, jz, rand, rocks, m4, q, pos, scl);
      }
    }
  }

  // NOTE: per-instance colour comes from setColorAt (instanceColor) — the base
  // material colour is left white and vertexColors stays OFF (these geometries
  // carry no color attribute, which would otherwise render them black).
  instanceIt(trunks, new THREE.CylinderGeometry(0.13, 0.2, 1.6, 5),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 }), true, true);
  instanceIt(conifers, coniferGeo(),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92 }), true, true);
  instanceIt(broadleafs, broadleafGeo(),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 }), true, true);
  instanceIt(rocks, new THREE.DodecahedronGeometry(0.7, 0),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true }), true, true);
  instanceIt(bushes, new THREE.IcosahedronGeometry(0.6, 1),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 }), true, true);
}

function coniferGeo() {
  // three stacked cones — spruce silhouette
  const g1 = new THREE.ConeGeometry(1.0, 1.8, 7); g1.translate(0, 1.45, 0);
  const g2 = new THREE.ConeGeometry(0.74, 1.5, 7); g2.translate(0, 2.4, 0);
  const g3 = new THREE.ConeGeometry(0.46, 1.1, 7); g3.translate(0, 3.25, 0);
  return mergeGeos([g1, g2, g3]);
}
function broadleafGeo() {
  // clustered rounded crowns
  const g1 = new THREE.IcosahedronGeometry(1.05, 1); g1.translate(0, 2.05, 0); g1.scale(1, 0.92, 1);
  const g2 = new THREE.IcosahedronGeometry(0.7, 1); g2.translate(0.72, 1.6, 0.22);
  const g3 = new THREE.IcosahedronGeometry(0.62, 1); g3.translate(-0.62, 1.75, -0.28);
  return mergeGeos([g1, g2, g3]);
}
function mergeGeos(list) {
  // de-index first: concatenating raw position arrays of indexed geometries
  // would otherwise render garbage triangle soup
  const flat = list.map(g => { const n = g.index ? g.toNonIndexed() : g; if (n !== g) g.dispose(); return n; });
  let total = 0; flat.forEach(g => total += g.attributes.position.count);
  const pos = new Float32Array(total * 3), nrm = new Float32Array(total * 3);
  let o = 0;
  flat.forEach(g => {
    g.computeVertexNormals();
    pos.set(g.attributes.position.array, o * 3);
    nrm.set(g.attributes.normal.array, o * 3);
    o += g.attributes.position.count;
    g.dispose();
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  return geo;
}

const _tiltEuler = new THREE.Euler();
function addTree(x, h, z, rand, trunks, foliage, m4, q, pos, scl, up, small, broadleaf) {
  const s = (small ? 0.45 : 0.75) + rand() * (small ? 0.3 : 0.85);
  // random yaw + a slight organic lean
  _tiltEuler.set((rand() - 0.5) * 0.09, rand() * TAU, (rand() - 0.5) * 0.09);
  q.setFromEuler(_tiltEuler);
  pos.set(x, h - 0.12, z); scl.set(s, s * (0.85 + rand() * 0.45), s);
  m4.compose(pos, q, scl);
  trunks.push({ m: m4.clone(), c: tmpColor.setHex(rand() < 0.5 ? 0x5d4630 : 0x6b543a).clone() });
  if (broadleaf) tmpColor.setHSL(0.27 + (rand() - 0.5) * 0.07, 0.42 + rand() * 0.14, 0.2 + rand() * 0.1);
  else tmpColor.setHSL(0.35 + (rand() - 0.5) * 0.05, 0.32 + rand() * 0.14, 0.14 + rand() * 0.1);
  // frost-dusted canopies near the treeline
  const frost = smoothstep(World.snowLine - 3.5, World.snowLine + 1, h);
  if (frost > 0) tmpColor.lerp(_SNOWC, frost * 0.55);
  foliage.push({ m: m4.clone(), c: tmpColor.clone() });
}
const _SNOWC = new THREE.Color(0xe6edf2);
function addRock(x, h, z, rand, rocks, m4, q, pos, scl) {
  const s = 0.35 + rand() * 1.0;
  q.setFromEuler(new THREE.Euler(rand() * TAU, rand() * TAU, rand() * TAU));
  pos.set(x, h + s * 0.08, z); scl.set(s, s * (0.55 + rand() * 0.4), s);   // half-buried
  m4.compose(pos, q, scl);
  const g = 0.38 + rand() * 0.16;
  tmpColor.setRGB(g, g * 0.99, g * 0.96);
  // snow-capped boulders above the snowline
  const frost = smoothstep(World.snowLine - 2, World.snowLine + 2, h);
  if (frost > 0) tmpColor.lerp(_SNOWC, frost * 0.7);
  rocks.push({ m: m4.clone(), c: tmpColor.clone() });
}
function addBush(x, h, z, rand, bushes, m4, pos, scl, berry) {
  const s = 0.35 + rand() * 0.5;
  pos.set(x, h + s * 0.25, z); scl.set(s * (1 + rand() * 0.4), s, s * (1 + rand() * 0.4));
  m4.compose(pos, new THREE.Quaternion(), scl);
  tmpColor.setHSL(berry ? 0.02 : 0.26 + rand() * 0.06, berry ? 0.45 : 0.35, berry ? 0.3 : 0.2 + rand() * 0.1);
  bushes.push({ m: m4.clone(), c: tmpColor.clone() });
}

function instanceIt(items, geo, mat, castShadow, receiveShadow) {
  if (!items.length) { geo.dispose(); return; }
  const inst = new THREE.InstancedMesh(geo, mat, items.length);
  for (let i = 0; i < items.length; i++) {
    inst.setMatrixAt(i, items[i].m);
    if (items[i].c) inst.setColorAt(i, items[i].c);
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  inst.castShadow = !!castShadow;
  inst.receiveShadow = !!receiveShadow;
  worldGroup.add(inst);
}

function buildMarkers() {
  // START — post + green pennant + pulsing ring
  const s = World.start; const sy = World.heightAt(s.x, s.z);
  startMarker = new THREE.Group();
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, 5, 6),
    new THREE.MeshStandardMaterial({ color: 0x7a5836, roughness: 1 }));
  post.position.y = 2.5; post.castShadow = true;
  const flag = new THREE.Mesh(new THREE.PlaneGeometry(2.9, 1.8),
    new THREE.MeshStandardMaterial({ color: 0x8fc24f, roughness: 0.6, side: THREE.DoubleSide, emissive: 0x5a8a2a, emissiveIntensity: 0.9 }));
  flag.position.set(1.45, 4.1, 0);
  startMarker.add(post, flag);
  startMarker.position.set(s.x, sy, s.z);
  worldGroup.add(startMarker);
  startRing = ringMesh(0x8fc24f);
  startRing.position.set(s.x, sy + 0.05, s.z);
  worldGroup.add(startRing);

  // CAMP — tent + campfire + pulsing ring
  const c = World.camp; const cy = World.heightAt(c.x, c.z);
  campMarker = new THREE.Group();
  const tent = new THREE.Mesh(new THREE.ConeGeometry(1.9, 2.4, 4),
    new THREE.MeshStandardMaterial({ color: 0xe0924c, roughness: 0.85, emissive: 0x3a1e08, emissiveIntensity: 0.5 }));
  tent.rotation.y = Math.PI / 4; tent.position.y = 1.2; tent.castShadow = true;
  const fire = new THREE.Mesh(new THREE.ConeGeometry(0.4, 1.0, 6),
    new THREE.MeshStandardMaterial({ color: 0xffb347, emissive: 0xff7b1a, emissiveIntensity: 2.4, roughness: 0.6 }));
  fire.position.set(2.4, 0.6, 0); fire.name = 'flame';
  const logs = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.2, 6),
    new THREE.MeshStandardMaterial({ color: 0x4a3524, roughness: 1 }));
  logs.position.set(2.0, 0.1, 0);
  campMarker.add(tent, logs, fire);
  campMarker.position.set(c.x, cy, c.z);
  worldGroup.add(campMarker);
  campRing = ringMesh(0xe8a55c);
  campRing.position.set(c.x, cy + 0.05, c.z);
  worldGroup.add(campRing);
  campLight.position.set(c.x + 2, cy + 1.5, c.z);
  campGlow = 0; campLight.intensity = 0;
}

function ringMesh(hex) {
  const m = new THREE.Mesh(new THREE.RingGeometry(2.6, 3.5, 44),
    new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }));
  m.rotation.x = -Math.PI / 2;
  m.renderOrder = 3;
  return m;
}

let _cloudShadowTex = null;
function cloudShadowTexture() {
  if (_cloudShadowTex) return _cloudShadowTex;
  const S = 256;
  const c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d');
  const rand = mulberry32(0xc10d5);
  // soft blobs drawn with wrap-around copies so the tiling texture has no seams
  for (let b = 0; b < 7; b++) {
    const bx = rand() * S, by = rand() * S, r = 34 + rand() * 52, a = 0.35 + rand() * 0.3;
    for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) {
      const grad = g.createRadialGradient(bx + ox, by + oy, r * 0.15, bx + ox, by + oy, r);
      grad.addColorStop(0, `rgba(22,32,46,${a})`);   // cool blue-dark, like real cloud shade
      grad.addColorStop(1, 'rgba(22,32,46,0)');
      g.fillStyle = grad;
      g.fillRect(bx + ox - r, by + oy - r, r * 2, r * 2);
    }
  }
  _cloudShadowTex = new THREE.CanvasTexture(c);
  _cloudShadowTex.wrapS = _cloudShadowTex.wrapT = THREE.RepeatWrapping;
  return _cloudShadowTex;
}

// shadow patches fade out toward night and under diffuse (rain/fog) light
function cloudShadowStrength() {
  const w = Game.weather;
  const base = w.foggy ? 0.12 : w.name === 'rain' ? 0.16 : 0.34;
  return base * (1 - smoothstep(0.6, 0.92, dayPhase));
}

let _cloudTex = null;
function cloudTexture() {
  if (_cloudTex) return _cloudTex;
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, 'rgba(255,255,255,0.95)');
  grad.addColorStop(0.45, 'rgba(252,253,255,0.55)');
  grad.addColorStop(1, 'rgba(250,252,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  _cloudTex = new THREE.CanvasTexture(c);
  return _cloudTex;
}

function buildClouds() {
  cloudGroup = new THREE.Group();
  const rand = mulberry32(World.seed ^ 0xc10d);
  const tex = cloudTexture();
  for (let i = 0; i < 7; i++) {
    const puff = new THREE.Group();
    const n = 4 + (rand() * 4 | 0);
    for (let k = 0; k < n; k++) {
      const mat = new THREE.SpriteMaterial({
        map: tex, transparent: true, depthWrite: false,
        opacity: 0.22 + rand() * 0.2, color: 0xffffff,
      });
      const sp = new THREE.Sprite(mat);
      const w = 9 + rand() * 14;
      sp.scale.set(w, w * (0.34 + rand() * 0.18), 1);
      sp.position.set((rand() - 0.5) * 16, (rand() - 0.5) * 2.2, (rand() - 0.5) * 8);
      puff.add(sp);
    }
    // keep clouds well above the highest peaks so they read as sky, not fog on hills
    puff.position.set((rand() - 0.5) * HALF * 2.2, 58 + rand() * 20, (rand() - 0.5) * HALF * 2.0);
    puff.userData.speed = 0.5 + rand() * 0.7;
    cloudGroup.add(puff);
  }
  worldGroup.add(cloudGroup);
}

function buildRain() {
  const COUNT = 1800;
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(COUNT * 3);
  const rand = mulberry32(World.seed ^ 0x5a1);
  for (let i = 0; i < COUNT; i++) {
    pos[i * 3] = (rand() - 0.5) * HALF * 2.2;
    pos[i * 3 + 1] = rand() * 60;
    pos[i * 3 + 2] = (rand() - 0.5) * HALF * 2.2;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({ color: 0xbcd0e0, size: 0.35, transparent: true, opacity: 0.6, depthWrite: false });
  rainSystem = new THREE.Points(geo, mat);
  rainSystem.visible = false;
  worldGroup.add(rainSystem);
}

function buildAnimals() {
  animalZones = [];
  const rand = mulberry32(World.seed ^ 0xa213);
  const kinds = [
    { t: 'deer', icon: '🦌', want: ['forest', 'dense_forest', 'long_grass'], txt: 'A deer watches quietly from the treeline' },
    { t: 'fox', icon: '🦊', want: ['scrub', 'rocky', 'smooth_rock'], txt: 'A fox slips between the rocks — a good sign of a safe pass' },
    { t: 'birds', icon: '🐦', want: ['short_grass', 'long_grass', 'scrub', 'ridge'], txt: 'A flock lifts from the grass ahead of you' },
  ];
  const n = 3 + (World.level > 3 ? 1 : 0);
  for (let i = 0; i < n; i++) {
    const kind = kinds[i % kinds.length];
    for (let tries = 0; tries < 30; tries++) {
      const x = (rand() - 0.5) * HALF * 1.5;
      const z = (rand() - 0.5) * HALF * 1.5;
      if (Math.abs(x) > EDGE_X - 6) continue;
      const h = World.heightAt(x, z);
      const type = World.typeAt(x, z, h, World.slopeAt(x, z));
      if (kind.want.includes(type)) {
        animalZones.push({ x, z, r: 8, type: kind.t, icon: kind.icon, txt: kind.txt, fired: false });
        break;
      }
    }
  }
}

/* ----------------------------------------------------------------------------
   5. Path drawing (ray-march onto the heightfield)
---------------------------------------------------------------------------- */
let pathPts = [];               // raw drawn points {x,z}
let pathLine = null;            // ink ribbon mesh
let drawCursor = null;
let drawing = false;
let drawPointerId = null;       // pointer that owns the draw (multi-touch guard)
let routeLocked = false;
const _ndc = new THREE.Vector2();
const _origin = new THREE.Vector3();
const _dir = new THREE.Vector3();

function screenToTerrain(clientX, clientY) {
  _ndc.set((clientX / innerWidth) * 2 - 1, -(clientY / innerHeight) * 2 + 1);
  _dir.set(_ndc.x, _ndc.y, 0.5).unproject(camera).sub(camera.position).normalize();
  _origin.copy(camera.position);
  // Clip the ray to the map footprint [-HALF,HALF]² first — heightAt keeps
  // generating virtual mountains off-map, which would otherwise shadow picks
  // (or seed the march "underground") at low camera tilt.
  let t0 = 0, t1 = 600;
  const axes = [[_origin.x, _dir.x], [_origin.z, _dir.z]];
  for (const [o, d] of axes) {
    if (Math.abs(d) < 1e-9) { if (Math.abs(o) > HALF) return null; continue; }
    const a = (-HALF - o) / d, b = (HALF - o) / d;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  if (t1 <= t0) return null;
  const P = new THREE.Vector3();
  P.copy(_dir).multiplyScalar(t0).add(_origin);
  // A negative seed means the ray entered under the terrain sheet at the
  // silhouette edge — those faces are hidden, keep marching for a +→- crossing.
  let t = t0, prevAbove = P.y - World.heightAt(P.x, P.z), step = 2.0;
  for (let i = 0; i < 700; i++) {
    t += step;
    if (t > t1) break;
    P.copy(_dir).multiplyScalar(t).add(_origin);
    const h = World.heightAt(P.x, P.z);
    const above = P.y - h;
    if (above <= 0 && prevAbove > 0) {
      let lo = t - step, hi = t;
      for (let k = 0; k < 22; k++) {
        const mid = (lo + hi) / 2;
        P.copy(_dir).multiplyScalar(mid).add(_origin);
        (P.y - World.heightAt(P.x, P.z) > 0) ? (lo = mid) : (hi = mid);
      }
      P.copy(_dir).multiplyScalar((lo + hi) / 2).add(_origin);
      if (Math.abs(P.x) > HALF || Math.abs(P.z) > HALF) return null;
      return { x: P.x, z: P.z };
    }
    prevAbove = above;
    step = clamp(above * 0.45, 0.5, 3.0);
  }
  return null;
}

function dist2(a, b) { const dx = a.x - b.x, dz = a.z - b.z; return dx * dx + dz * dz; }

// Perpendicular distance from the pointer ray to a 3D point — lets clicking the
// tall START flag (or its ground ring) register at any oblique camera angle.
function rayDistToMarker(clientX, clientY, m) {
  _ndc.set((clientX / innerWidth) * 2 - 1, -(clientY / innerHeight) * 2 + 1);
  _dir.set(_ndc.x, _ndc.y, 0.5).unproject(camera).sub(camera.position).normalize();
  const my = World.heightAt(m.x, m.z) + 1.6;
  const vx = m.x - camera.position.x, vy = my - camera.position.y, vz = m.z - camera.position.z;
  const t = vx * _dir.x + vy * _dir.y + vz * _dir.z;
  if (t < 0) return 1e9;
  const cx = camera.position.x + _dir.x * t, cy = camera.position.y + _dir.y * t, cz = camera.position.z + _dir.z * t;
  return Math.hypot(m.x - cx, my - cy, m.z - cz);
}

function beginDraw(hit) {
  drawing = true;
  pathPts = [{ x: World.start.x, z: World.start.z }];
  if (hit && dist2(hit, World.start) > 1) pathPts.push(hit);
  rebuildInk();
  Game.state = 'drawing';
  setHint('Keep dragging — reach the <b>camp</b> to lock your route');
}

function extendDraw(hit) {
  if (!hit) return;
  const last = pathPts[pathPts.length - 1];
  if (dist2(hit, last) < 0.5 * 0.5) return;
  // cap total points to keep it snappy — but keep testing the camp lock so the
  // generous catch radius still works on very long routes
  const capped = pathPts.length > 1500;
  if (!capped) {
    pathPts.push(hit);
    rebuildInk();
  }
  // reached camp? (generous catch radius so arriving at the tent reliably locks)
  if (dist2(hit, World.camp) < (8.5 * 8.5)) {
    if (capped) pathPts.push(hit);   // preserve the final approach segment
    lockRoute();
  }
}

function endDraw() {
  if (!drawing || routeLocked) return;
  drawing = false; drawPointerId = null;
  // released before reaching camp → discard, allow another attempt
  pathPts = [];
  rebuildInk();
  setHint('Hold on the <b style="color:#8fc24f">START</b> flag and drag a path to <b>camp</b>');
}

// Smooth the raw points into a dense polyline laid on the terrain
function smoothPath(raw, perUnit) {
  if (raw.length < 2) return raw.map(p => new THREE.Vector3(p.x, World.heightAt(p.x, p.z) + 0.2, p.z));
  const v = raw.map(p => new THREE.Vector3(p.x, 0, p.z));
  const curve = new THREE.CatmullRomCurve3(v, false, 'catmullrom', 0.5);
  let len = 0;
  for (let i = 1; i < v.length; i++) len += Math.hypot(v[i].x - v[i - 1].x, v[i].z - v[i - 1].z);
  const n = clamp(Math.round(len * (perUnit || 1.4)), 8, 1400);
  const pts = curve.getPoints(n);
  for (const p of pts) p.y = World.heightAt(p.x, p.z) + 0.2;
  return pts;
}

// persistent ink material & cursor — rebuilding them per pointermove leaked
// a geometry+material pair on every drag sample
const inkMat = new THREE.MeshBasicMaterial({ color: 0xf0e3c2, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false });
let inkCursor = null;
function getInkCursor() {
  if (!inkCursor) {
    inkCursor = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8),
      new THREE.MeshBasicMaterial({ color: 0xfff2d0 }));
  }
  return inkCursor;
}

function rebuildInk() {
  if (pathLine) { worldGroup.remove(pathLine); pathLine.geometry.dispose(); pathLine = null; }
  if (drawCursor) { worldGroup.remove(drawCursor); drawCursor = null; }
  if (pathPts.length < 1) return;
  const pts = smoothPath(pathPts, 2.0);
  if (pts.length < 2) return;

  const hw = 0.45;
  const pos = [], idx = [];
  const dir = new THREE.Vector3(), perp = new THREE.Vector3();
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(i - 1, 0)], b = pts[Math.min(i + 1, pts.length - 1)];
    dir.set(b.x - a.x, 0, b.z - a.z);
    if (dir.lengthSq() < 1e-6) dir.set(1, 0, 0); else dir.normalize();
    perp.set(-dir.z, 0, dir.x);
    const P = pts[i];
    // slope-scaled lift: the rendered mesh chords above the analytic height on
    // steep ridges, which would swallow a fixed +0.22 ribbon
    const px1 = P.x + perp.x * hw, pz1 = P.z + perp.z * hw;
    const px2 = P.x - perp.x * hw, pz2 = P.z - perp.z * hw;
    const h1 = World.heightAt(px1, pz1), h2 = World.heightAt(px2, pz2);
    const lift = 0.22 + Math.min(Math.abs(h1 - h2), 1.6) * 0.45;
    pos.push(px1, h1 + lift, pz1);
    pos.push(px2, h2 + lift, pz2);
    if (i < pts.length - 1) { const k = i * 2; idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  pathLine = new THREE.Mesh(geo, inkMat);
  pathLine.renderOrder = 2;
  worldGroup.add(pathLine);

  // draw tip cursor
  const tip = pts[pts.length - 1];
  drawCursor = getInkCursor();
  drawCursor.position.set(tip.x, tip.y + 0.2, tip.z);
  worldGroup.add(drawCursor);
}

/* ----------------------------------------------------------------------------
   6. Simulation
---------------------------------------------------------------------------- */
const Sim = {
  active: false, path: [], seg: [], totalLen: 0, dist: 0, energy: 100, warmth: 100,
  injured: false, lastType: '', typeHold: 0, elapsed: 0, weather: null, timePhase: 0,
  events: 0, injuries: 0, riverCrossed: false, result: null,
};

function lockRoute() {
  if (routeLocked) return;
  routeLocked = true; drawing = false; drawPointerId = null;
  pathPts.push({ x: World.camp.x, z: World.camp.z });
  rebuildInk();
  if (drawCursor) { worldGroup.remove(drawCursor); drawCursor = null; }
  flash();
  logEvent('Route locked — the hike begins', 'good');
  startSimulation();
}

function startSimulation() {
  const path = smoothPath(pathPts, 1.6);
  // arc-length table
  const seg = [0];
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    total += Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z);
    seg.push(total);
  }
  Object.assign(Sim, {
    active: true, path, seg, totalLen: total, dist: 0, energy: 100, warmth: 100,
    injured: false, lastType: '', typeHold: 99, elapsed: 0, weather: Game.weather,
    timePhase: 0, events: 0, injuries: 0, riverCrossed: false, result: null,
  });
  Game.state = 'simulating';
  setHint('');
  buildHiker();
}

function buildHiker() {
  if (hikerGroup) {
    if (hikerGroup.parent) hikerGroup.parent.remove(hikerGroup);
    hikerGroup.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  }
  hikerGroup = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.42, 0.7, 6, 12),
    new THREE.MeshStandardMaterial({ color: 0xc0503c, roughness: 0.8 }));
  body.position.y = 0.95; body.castShadow = true;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.34, 16, 12),
    new THREE.MeshStandardMaterial({ color: 0xe8c09a, roughness: 0.9 }));
  head.position.y = 1.7; head.castShadow = true;
  const hat = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.4, 12),
    new THREE.MeshStandardMaterial({ color: 0x3a6b4a, roughness: 0.8 }));
  hat.position.y = 1.98;
  const pack = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.7, 0.4),
    new THREE.MeshStandardMaterial({ color: 0x6b8e3d, roughness: 0.9 }));
  pack.position.set(0, 1.05, -0.42); pack.castShadow = true;
  hikerGroup.add(body, head, hat, pack);
  hikerGroup.scale.setScalar(1.35);       // a touch larger so the walk is watchable
  const p = Sim.path[0];
  hikerGroup.position.set(p.x, World.heightAt(p.x, p.z), p.z);
  worldGroup.add(hikerGroup);
}

function samplePathType(d) {
  // position at arc length d
  const p = posAt(d);
  const h = World.heightAt(p.x, p.z);
  const slope = World.slopeAt(p.x, p.z);
  return { p, h, slope, type: World.typeAt(p.x, p.z, h, slope) };
}

const _pa = new THREE.Vector3(), _pb = new THREE.Vector3();
// NOTE: callers that need two positions alive at once must pass distinct
// `out` targets — the default scratch target is shared.
function posAt(d, out) {
  out = out || _pa;
  const seg = Sim.seg, path = Sim.path;
  d = clamp(d, 0, Sim.totalLen);
  // binary search segment
  let lo = 0, hi = seg.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (seg[mid] < d) lo = mid + 1; else hi = mid; }
  const i = Math.max(1, lo);
  const t = (d - seg[i - 1]) / Math.max(1e-4, seg[i] - seg[i - 1]);
  return out.copy(path[i - 1]).lerp(path[i], t);
}

function stepSim(dt) {
  if (!Sim.active) return;
  dt = Math.min(dt, 0.05);
  Sim.elapsed += dt;
  const progress = Sim.dist / Sim.totalLen;
  Sim.timePhase = progress;                       // morning → night across the route

  const s = samplePathType(Sim.dist);
  const T = TERRAIN[s.type];
  const W = Sim.weather;

  // time-of-day warmth pressure (evening/night hits harder)
  const timeWarm = 1 + smoothstep(0.45, 1.0, progress) * (0.7 + World.diff * 0.5);
  const nightRisk = smoothstep(0.7, 1.0, progress);

  // wind exposure on ridges scales warmth loss
  const windExp = (T.exposed ? 1.6 : 1.0) * (1 + W.wind * 0.5);
  const shelter = T.shelter ? (1 - T.shelter * 0.6) : 1;

  const baseE = 2.1 + World.diff * 0.8;
  const baseW = 1.5 + World.diff * 0.7;
  Sim.energy -= baseE * T.energy * W.energy * dt;
  Sim.warmth -= baseW * T.warmth * W.warmth * timeWarm * windExp * shelter * dt;
  Sim.energy = Math.max(0, Sim.energy);
  Sim.warmth = Math.max(0, Sim.warmth);

  if (T.food) Sim.energy = Math.min(100, Sim.energy + 6 * dt);  // berries restore a little

  // injury chance
  let injK = T.injury * (W.frost ? 1.6 : 1) * (1 + nightRisk * 0.6);
  if (injK > 0 && Math.random() < injK * dt * 2.2) {
    Sim.injured = true; Sim.injuries++;
    Sim.energy = Math.max(0, Sim.energy - 8);
    logEvent(`Slipped on ${T.name}`, 'bad');
  }

  // movement
  let speed = (7.2 + World.diff * 0.5) * T.speed * W.speed;
  if (Sim.injured) speed *= 0.7;
  if (W.name === 'rain') speed *= 0.92;
  Sim.dist += speed * dt;

  // terrain-entry events (only when a type persists briefly to avoid spam)
  Sim.typeHold += dt;
  if (s.type !== Sim.lastType) {
    if (Sim.typeHold > 0.4) emitTerrainEvent(s.type, T, W);
    Sim.lastType = s.type; Sim.typeHold = 0;
  }
  if (s.type === 'river' && !Sim.riverCrossed) { Sim.riverCrossed = true; }

  // animal proximity
  const pos = s.p;
  for (const z of animalZones) {
    if (z.fired) continue;
    const dx = pos.x - z.x, dz = pos.z - z.z;
    if (dx * dx + dz * dz < z.r * z.r) {
      z.fired = true;
      logEvent(`${z.icon} ${z.txt}`, z.type === 'fox' ? 'good' : 'cool');
      if (z.type === 'birds') spawnBirds(z.x, z.z);
      if (z.type === 'deer') { spawnCritter(z.x, z.z, 'deer'); Sim.warmth = Math.min(100, Sim.warmth + 3); }
      if (z.type === 'fox') spawnCritter(z.x, z.z, 'fox');
    }
  }

  // update hiker transform (distinct scratch target — posAt's default is shared with pos)
  const nextP = posAt(Sim.dist + 0.6, _pb);
  hikerBob += dt * (Sim.injured ? 7 : 10) * (speed / 7);
  const bob = Math.abs(Math.sin(hikerBob)) * (Sim.injured ? 0.22 : 0.12);
  hikerGroup.position.set(pos.x, s.h + bob, pos.z);
  const dxh = nextP.x - pos.x, dzh = nextP.z - pos.z;
  if (dxh * dxh + dzh * dzh > 1e-8) hikerGroup.rotation.y = Math.atan2(dxh, dzh);
  hikerGroup.rotation.z = Sim.injured ? Math.sin(hikerBob) * 0.08 : 0;

  updateHUD();

  // outcome checks
  if (Sim.energy <= 0 || Sim.warmth <= 0) return endSim(false);
  if (Sim.dist >= Sim.totalLen - 0.5) return endSim(true);
}

function emitTerrainEvent(type, T, W) {
  const map = {
    ridge: ['Wind exposure increased on the ridge', 'bad'],
    river: ['River crossing — heat draining fast', 'cool'],
    scree: ['Loose scree underfoot — watch your footing', 'bad'],
    dense_forest: ['Dense forest cut the wind', 'good'],
    forest: ['The forest offers some shelter', 'good'],
    snow: ['Snow patch — cold seeps in', 'cool'],
    marsh: ['Boggy marsh slows the pace', 'bad'],
    boulder: ['Scrambling over boulders', 'bad'],
    goat_track: ['Found a goat track — quick going', 'good'],
    berry: ['Berry zone — a welcome snack', 'good'],
    long_grass: ['Wading through long grass', ''],
    slippery_rock: ['Slick rock ahead', 'bad'],
  };
  const e = map[type];
  if (e) logEvent(e[0], e[1]);
  if (Sim.energy < 30) logEvent('Fatigue increasing on the climb', 'bad');
}

function endSim(success) {
  if (!Sim.active) return;
  Sim.active = false;
  Sim.result = success;
  Game.state = 'ended';
  if (success) {
    campGlow = Math.max(campGlow, 2.4);
    logEvent('🏕️ Reached camp — you made it', 'good');
  } else {
    logEvent(Sim.warmth <= 0 ? '🥶 The cold won — hiker stopped' : '💤 Out of energy — hiker collapsed', 'bad');
    if (hikerGroup) hikerGroup.rotation.z = 1.3;   // slump
  }
  setTimeout(() => showEndScreen(success), success ? 900 : 1100);
}

function spawnBirds(x, z) {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color: 0x2a2a2a });
  const birds = [];
  for (let i = 0; i < 7; i++) {
    const b = new THREE.Mesh(new THREE.ConeGeometry(0.25, 0.7, 3), mat);
    b.rotation.z = Math.PI / 2;
    b.position.set((Math.random() - 0.5) * 3, 0, (Math.random() - 0.5) * 3);
    g.add(b); birds.push(b);
  }
  g.position.set(x, World.heightAt(x, z) + 1, z);
  worldGroup.add(g);
  const t0 = performance.now();
  (function fly() {
    const e = (performance.now() - t0) / 1000;
    g.position.y = World.heightAt(x, z) + 1 + e * 6;
    g.children.forEach((b, i) => { b.position.x += Math.sin(e * 6 + i) * 0.04; });
    if (e < 3) requestAnimationFrame(fly);
    else { worldGroup.remove(g); birds.forEach(b => b.geometry.dispose()); mat.dispose(); }
  })();
}

// A tiny stylized animal at a triggered zone — deer idles and watches, fox
// trots away over the terrain (spec: deer/fox events must be visible).
function spawnCritter(x, z, kind) {
  const deer = kind === 'deer';
  const mat = new THREE.MeshStandardMaterial({ color: deer ? 0x8a6a44 : 0xc4682c, roughness: 0.9 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(deer ? 0.3 : 0.22, deer ? 0.75 : 0.6, 4, 8), mat);
  body.rotation.z = Math.PI / 2; body.position.y = deer ? 0.62 : 0.42; body.castShadow = true;
  const head = new THREE.Mesh(new THREE.SphereGeometry(deer ? 0.2 : 0.16, 10, 8), mat);
  head.position.set(deer ? 0.58 : 0.45, deer ? 0.95 : 0.62, 0);
  const g = new THREE.Group();
  g.add(body, head);
  g.position.set(x, World.heightAt(x, z), z);
  const heading = Math.random() * TAU;
  g.rotation.y = heading;
  worldGroup.add(g);
  const t0 = performance.now();
  (function amble() {
    const e = (performance.now() - t0) / 1000;
    if (deer) {
      g.rotation.y = heading + Math.sin(e * 1.4) * 0.45;   // calm look-around
    } else {
      const d = e * 3.2;                                    // trot away
      const nx = x + Math.sin(heading) * d, nz = z + Math.cos(heading) * d;
      g.position.set(nx, World.heightAt(nx, nz) + Math.abs(Math.sin(e * 11)) * 0.14, nz);
    }
    if (e < 3.2) requestAnimationFrame(amble);
    else { worldGroup.remove(g); body.geometry.dispose(); head.geometry.dispose(); mat.dispose(); }
  })();
}

/* ----------------------------------------------------------------------------
   7. UI glue — HUD, event log, hints, overlays, progression
---------------------------------------------------------------------------- */
const $ = id => document.getElementById(id);

function updateHUD() {
  $('energyFill').style.width = Sim.energy + '%';
  $('warmthFill').style.width = Sim.warmth + '%';
  $('energyPct').textContent = Math.round(Sim.energy) + '%';
  $('warmthPct').textContent = Math.round(Sim.warmth) + '%';
  $('energyFill').style.filter = Sim.energy < 25 ? 'saturate(1.4) brightness(1.1)' : '';
  $('warmthFill').style.filter = Sim.warmth < 25 ? 'saturate(1.4) brightness(1.1)' : '';
  const prog = Math.round(clamp(Sim.dist / Sim.totalLen, 0, 1) * 100);
  $('progVal').textContent = prog + '%';
  const phase = Sim.timePhase < 0.4 ? 'morning' : Sim.timePhase < 0.7 ? 'afternoon' : Sim.timePhase < 0.88 ? 'evening' : 'night';
  $('timeVal').textContent = phase;
}

let logQueue = [];
function logEvent(text, cls) {
  const el = document.createElement('div');
  el.className = 'logline ' + (cls || '');
  el.innerHTML = `<span class="em">›</span>${text}`;
  const log = $('log');
  log.appendChild(el);
  while (log.children.length > 5) log.removeChild(log.firstChild);
  setTimeout(() => { el.style.animation = 'logOut .5s forwards'; setTimeout(() => el.remove(), 500); }, 5200);
}

function setHint(html) {
  const h = $('hint');
  if (!html) { h.classList.remove('show'); return; }
  h.innerHTML = html; h.classList.add('show');
}

function flash() {
  const f = $('flash');
  f.style.transition = 'none'; f.style.opacity = '0.4';
  void f.offsetWidth;   // force style flush so the fade below actually transitions
  f.style.transition = 'opacity .5s'; f.style.opacity = '0';
}

function setWeatherHUD() {
  const w = WEATHER[Game.weather.name];
  $('weatherIcon').textContent = w.icon;
  $('weatherName').textContent = w.name;
}

/* ---- progression (localStorage) ---- */
const Progress = {
  load() {
    try { const d = JSON.parse(localStorage.getItem('ridgewalker') || '{}'); this.xp = d.xp || 0; this.level = d.level || 1; }
    catch { this.xp = 0; this.level = 1; }
  },
  save() { try { localStorage.setItem('ridgewalker', JSON.stringify({ xp: this.xp, level: this.level })); } catch { } },
  xpForLevel(l) { return Math.round(100 * Math.pow(l, 1.35)); },
  add(xp) {
    this.xp += xp;
    let leveled = false;
    while (this.xp >= this.xpForLevel(this.level)) { this.xp -= this.xpForLevel(this.level); this.level++; leveled = true; }
    this.save();
    return leveled;
  },
  updateChip() {
    $('lvText').textContent = 'Level ' + this.level;
    const need = this.xpForLevel(this.level);
    $('xpText').textContent = `${this.xp} / ${need} XP`;
    $('xpFill').style.width = clamp(this.xp / need * 100, 0, 100) + '%';
  },
};

/* ----------------------------------------------------------------------------
   8. Game state / flow
---------------------------------------------------------------------------- */
const Game = {
  state: 'title',   // title | drawing | simulating | ended
  weather: WEATHER.clear,
  seed: 12345,
  mapLevel: 1,      // level the current map was generated with (retry must reuse it)

  newMap(newSeed) {
    routeLocked = false; drawing = false;
    Sim.active = false;                    // never leave a stale sim stepping into the new map
    pathPts = [];
    if (pathLine) { worldGroup && worldGroup.remove(pathLine); }
    hikerGroup = null;   // still parented to the old worldGroup — disposeWorld frees it
    campGlow = 0; campLight.intensity = 0;

    Progress.load();
    if (newSeed) { this.seed = (Math.random() * 1e9) | 0; this.mapLevel = Progress.level; }
    World.generate(this.seed, this.mapLevel);
    this.weather = pickWeather(Progress.level);
    buildWorld();
    rebuildInk();
    setWeatherHUD();
    Progress.updateChip();

    // frame camera on the valley
    frameCamera();

    this.state = 'drawing';
    $('hud').classList.add('show');
    $('levelChip').classList.add('show');
    setHint('Hold on the <b style="color:#8fc24f">START</b> flag and drag a path to <b>camp</b>');
    // reset HUD numbers
    Sim.energy = 100; Sim.warmth = 100; Sim.dist = 0; Sim.totalLen = 1; Sim.timePhase = 0;
    updateHUD();
  },
};

function pickWeather(level) {
  const d = clamp((level - 1) / 9, 0, 1);
  const roll = Math.random();
  // clearer at low levels, harsher higher
  const clearChance = 0.55 - d * 0.35;
  if (roll < clearChance) return WEATHER.clear;
  const bad = ['wind', 'rain', 'fog', 'frost'];
  return WEATHER[bad[(Math.random() * bad.length) | 0]];
}

function showEndScreen(success) {
  // scoring
  const survival = (Sim.energy + Sim.warmth) / 2;
  const safety = Math.round(clamp(survival - Sim.injuries * 8, 0, 100));
  const straight = Math.hypot(World.camp.x - World.start.x, World.camp.z - World.start.z);
  const eff = Math.round(clamp((straight / Math.max(straight, Sim.totalLen)) * 100 - Sim.elapsed * 0.4, 5, 100));
  const base = success ? 60 : 15;
  const score = success ? Math.round(base + safety * 0.5 + eff * 0.4) : Math.round(base + eff * 0.2);

  let xp = success ? 40 + Math.round(safety * 0.4 + eff * 0.5) : 12;
  xp = Math.round(xp * (1 + World.diff * 0.4));

  $('endStatus').textContent = success ? 'Journey complete' : 'The mountain won';
  $('endStatus').style.color = success ? '#8fc24f' : '#e06b52';
  $('endTitle').textContent = success ? 'You reached camp' : (Sim.warmth <= 0 ? 'Lost to the cold' : 'Ran out of energy');
  $('endMsg').textContent = success
    ? `A ${Sim.riverCrossed ? 'river-crossing ' : ''}route through ${Game.weather.name} weather. ${safety > 70 ? 'Barely broke a sweat.' : safety > 40 ? 'A hard-won arrival.' : 'You limped in on fumes.'}`
    : `Your route asked too much in ${Game.weather.name} conditions. Try a gentler line, or shelter in the forest.`;
  $('scSafety').textContent = success ? safety : '–';
  $('scEff').textContent = success ? eff : '–';
  $('scScore').textContent = score;

  const leveled = Progress.add(xp);
  $('xpLine').textContent = `+${xp} XP` + (leveled ? '  ·  Level up! Maps grow harsher.' : '');
  const need = Progress.xpForLevel(Progress.level);
  $('endXpFill').style.width = '0%';
  setTimeout(() => { $('endXpFill').style.width = clamp(Progress.xp / need * 100, 0, 100) + '%'; }, 250);
  Progress.updateChip();

  $('endOverlay').classList.add('show');
}

/* ----------------------------------------------------------------------------
   9. Input — pointer (draw + orbit), wheel (zoom)
---------------------------------------------------------------------------- */
let orbiting = false, lastPX = 0, lastPY = 0, orbitPointerId = null;
const touchPts = new Map();      // pointerId -> {x, y}, touch pointers only
let pinchDist = 0, pinchCX = 0;

function initInput() {
  const el = renderer.domElement;
  el.addEventListener('contextmenu', e => e.preventDefault());

  const startOrbit = (e, x, y) => {
    orbiting = true; orbitPointerId = e.pointerId;
    lastPX = x !== undefined ? x : e.clientX; lastPY = y !== undefined ? y : e.clientY;
    try { el.setPointerCapture(e.pointerId); } catch (_) { }
  };

  el.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch') touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (e.button === 2 || e.button === 1) { startOrbit(e); return; }   // mouse right/middle → orbit

    if (e.button === 0 && Game.state === 'drawing' && !routeLocked && !drawing) {
      const hit = screenToTerrain(e.clientX, e.clientY);
      const nearHit = hit && dist2(hit, World.start) < (8.5 * 8.5);
      // fat-finger allowance on touch
      const nearFlag = rayDistToMarker(e.clientX, e.clientY, World.start) < (e.pointerType === 'touch' ? 7.5 : 6);
      if (nearHit || nearFlag) {
        try { el.setPointerCapture(e.pointerId); } catch (_) { }
        drawPointerId = e.pointerId;
        beginDraw(nearHit ? hit : { x: World.start.x, z: World.start.z });
        return;
      }
    }

    // touch fallback: one finger away from the flag orbits, a second finger pinches
    if (e.pointerType === 'touch' && !drawing) {
      if (touchPts.size === 1) startOrbit(e);
      else { orbiting = false; orbitPointerId = null; pinchDist = 0; }
    }
  });

  el.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch' && touchPts.has(e.pointerId)) {
      touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPts.size >= 2 && !drawing) {                 // pinch = zoom, twist-drag = rotate
        const [a, b] = [...touchPts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        const cx = (a.x + b.x) / 2;
        if (pinchDist > 0) {
          camOrbit.r = clamp(camOrbit.r * (pinchDist / d), camBaseR * 0.8, camBaseR * 1.2);
          camOrbit.az -= (cx - pinchCX) * 0.005;
          applyCamera();
        }
        pinchDist = d; pinchCX = cx;
        return;
      }
    }
    if (orbiting && e.pointerId === orbitPointerId) {
      camOrbit.az -= (e.clientX - lastPX) * 0.005;
      camOrbit.el = clamp(camOrbit.el - (e.clientY - lastPY) * 0.005, 0.35, 0.95);
      lastPX = e.clientX; lastPY = e.clientY;
      applyCamera();
      return;
    }
    if (drawing && e.pointerId === drawPointerId) {
      const hit = screenToTerrain(e.clientX, e.clientY);
      extendDraw(hit);
      // lock if the pointer reaches the camp marker, even at oblique angles where
      // the ray would hit terrain behind the tent
      if (drawing && !routeLocked && rayDistToMarker(e.clientX, e.clientY, World.camp) < 6.5) {
        if (hit) { const last = pathPts[pathPts.length - 1]; if (dist2(hit, last) > 0.25) pathPts.push(hit); }
        lockRoute();
      }
    }
  });

  const dropTouch = e => {
    if (e.pointerType !== 'touch') return;
    touchPts.delete(e.pointerId); pinchDist = 0;
    // pinch ending with one finger still down → resume orbiting with it
    if (touchPts.size === 1 && !drawing && !orbiting) {
      const [pid] = touchPts.keys();
      const p = touchPts.get(pid);
      orbiting = true; orbitPointerId = pid; lastPX = p.x; lastPY = p.y;
    }
  };

  const up = e => {
    dropTouch(e);
    if (orbiting && (e.pointerId === orbitPointerId || e.button === 2 || e.button === 1)) { orbiting = false; orbitPointerId = null; }
    if (e.button === 0 && drawing && e.pointerId === drawPointerId) {
      // releasing on the camp still locks (handles fast flicks / sparse moves)
      if (!routeLocked && rayDistToMarker(e.clientX, e.clientY, World.camp) < 7) {
        const hit = screenToTerrain(e.clientX, e.clientY);
        if (hit) { const last = pathPts[pathPts.length - 1]; if (dist2(hit, last) > 0.25) pathPts.push(hit); }
        lockRoute();
      } else {
        endDraw();
      }
    }
  };
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', e => {
    dropTouch(e);
    if (orbiting && e.pointerId === orbitPointerId) { orbiting = false; orbitPointerId = null; }
    if (drawing && e.pointerId === drawPointerId) endDraw();
  });

  // spec: "slight zoom only" / never a top-down map view
  el.addEventListener('wheel', e => {
    e.preventDefault();
    camOrbit.r = clamp(camOrbit.r + Math.sign(e.deltaY) * 8, camBaseR * 0.8, camBaseR * 1.2);
    applyCamera();
  }, { passive: false });

  // buttons (blur after click so Enter/Space can't re-fire them mid-simulation)
  $('playBtn').addEventListener('click', e => {
    e.currentTarget.blur();
    $('titleOverlay').classList.remove('show');
    Game.newMap(true);
  });
  $('nextBtn').addEventListener('click', e => {
    e.currentTarget.blur();
    $('endOverlay').classList.remove('show');
    Game.newMap(true);
  });
  $('retryBtn').addEventListener('click', e => {
    e.currentTarget.blur();
    $('endOverlay').classList.remove('show');
    Game.newMap(false);   // same seed + same level parameters
  });
}

/* ----------------------------------------------------------------------------
   10. Weather / time-of-day visuals + main loop
---------------------------------------------------------------------------- */
const dayKeys = {
  //             sunColor    sunInt  hemiSky   hemiGround hemiInt  fog       exposure  skyTop   skyMid   skyBot
  morning: { sun: 0xffe3b0, si: 3.0, hs: 0xa8c8e8, hg: 0x66705a, hi: 0.5, fog: 0xd6e2ea, ex: 1.12, st: 0x5b8cc8, sm: 0xa9cbe4, sb: 0xe8ddc4 },
  evening: { sun: 0xff9548, si: 2.4, hs: 0xc79a78, hg: 0x54483c, hi: 0.42, fog: 0xdfb18c, ex: 1.04, st: 0x66649a, sm: 0xdf9f70, sb: 0xf2c488 },
  night: { sun: 0x8095c8, si: 0.55, hs: 0x2c3c58, hg: 0x181c24, hi: 0.32, fog: 0x1a2232, ex: 0.8, st: 0x0e1830, sm: 0x243049, sb: 0x364258 },
};

const _c1 = new THREE.Color(), _c2 = new THREE.Color(), _c3 = new THREE.Color();
const FROST_TINT = new THREE.Color(0x9ab8e0);
function lerpKey(a, b, t, key) { return _c1.setHex(a[key]).lerp(_c2.setHex(b[key]), t).getHex(); }

function updateDayNight(phase) {
  // phase 0..1 over the route: morning → evening → night
  dayPhase = phase;
  let from, to, t;
  if (phase < 0.6) { from = dayKeys.morning; to = dayKeys.evening; t = phase / 0.6; }
  else { from = dayKeys.evening; to = dayKeys.night; t = (phase - 0.6) / 0.4; }

  sun.color.setHex(from.sun).lerp(_c2.setHex(to.sun), t);
  sun.intensity = lerp(from.si, to.si, t) * (Game.weather.foggy || Game.weather.name === 'rain' ? 0.55 : 1);
  const ex = lerp(from.ex, to.ex, t);
  const lowAng = lerp(0.9, 0.22, phase);
  sun.position.set(-70 * Math.cos(lowAng * 1.2), 34 + 78 * Math.sin(lowAng), 40);

  hemi.color.setHex(from.hs).lerp(_c2.setHex(to.hs), t);
  hemi.groundColor.setHex(from.hg).lerp(_c2.setHex(to.hg), t);
  hemi.intensity = lerp(from.hi, to.hi, t) * (Game.weather.foggy ? 1.25 : 1);

  const fogHex = _c3.setHex(from.fog).lerp(_c1.setHex(to.fog), t).getHex();
  scene.fog.color.setHex(fogHex);
  // frost weather: subtle cool-blue cast, strongest in the shadowed faces
  // (stateless — hemi/fog are re-assigned from dayKeys above every frame)
  if (Game.weather.frost) {
    hemi.groundColor.lerp(FROST_TINT, 0.35);
    hemi.color.lerp(FROST_TINT, 0.12);
    scene.fog.color.lerp(FROST_TINT, 0.15);
  }
  const foggy = Game.weather.foggy;
  // keep fog well beyond the diorama so terrain stays readable; only edges fade
  scene.fog.near = foggy ? 60 : 160 - phase * 30;
  scene.fog.far = foggy ? 180 : 480 - phase * 90;

  const U = sky.material.uniforms;
  U.top.value.setHex(from.st).lerp(_c2.setHex(to.st), t);
  U.mid.value.setHex(from.sm).lerp(_c2.setHex(to.sm), t);
  U.bottom.value.setHex(from.sb).lerp(_c2.setHex(to.sb), t);
  // sky sun-glow follows the light rig
  U.sunDir.value.copy(sun.position).normalize();
  U.sunCol.value.copy(sun.color);
  U.glow.value = (foggy ? 0.4 : 1.0) * lerp(1.0, 0.35, smoothstep(0.75, 1.0, phase));

  renderer.toneMappingExposure = ex * (Game.weather.name === 'rain' ? 0.85 : 1);
  campGlow = Math.max(campGlow, phase > 0.8 ? (phase - 0.8) * 6 : 0);

  document.getElementById('vignette').classList.toggle('night', phase > 0.82);
}

let last = performance.now();
function loop(now) {
  const dt = Math.min((now - last) / 1000, 0.06);
  last = now;

  // idle auto-rotate on title
  if (Game.state === 'title') { camOrbit.az += dt * 0.05; applyCamera(); }

  // marker pulse
  const pulse = 0.6 + Math.sin(now * 0.004) * 0.35;
  if (startRing) { startRing.material.opacity = routeLocked ? 0 : pulse * 0.8; startRing.scale.setScalar(1 + Math.sin(now * 0.004) * 0.06); }
  if (campRing) { campRing.material.opacity = Game.state === 'ended' ? 0 : pulse * 0.8; campRing.scale.setScalar(1 + Math.sin(now * 0.004 + 1) * 0.06); }

  // campfire flicker
  if (campMarker) {
    const fl = campMarker.getObjectByName('flame');
    if (fl) { fl.scale.y = 1 + Math.sin(now * 0.02) * 0.2; fl.material.emissiveIntensity = 2 + Math.sin(now * 0.03) * 0.6; }
  }
  // flicker around the base glow — assigning (not accumulating) so it can't drift
  campLight.intensity = campGlow > 0 ? campGlow * (1 + Math.sin(now * 0.021) * 0.12 + Math.sin(now * 0.047) * 0.06) : 0;

  // clouds drift
  if (cloudGroup) cloudGroup.children.forEach(p => {
    p.position.x += p.userData.speed * dt;
    if (p.position.x > HALF * 2.3) p.position.x = -HALF * 2.3;
  });

  // travelling swell moving DOWNSTREAM — the wave phase follows arc length so
  // glints visibly run with the current (never upstream)
  if (riverMesh && riverBaseY && riverRowArc) {
    const pa = riverMesh.geometry.attributes.position;
    const tsec = now * 0.001;
    for (let i = 0; i < pa.count; i++) {
      pa.array[i * 3 + 1] = riverBaseY[i] +
        Math.sin(riverRowArc[i] * 0.9 - tsec * 3.2 + (i & 1) * 1.1) * 0.03;
    }
    pa.needsUpdate = true;
    riverMesh.geometry.computeVertexNormals();
  }

  // foam flecks advect downstream and recycle at the mouth
  if (riverFoam && riverPathRows) {
    const meta = riverFoam.userData.meta;
    const pa = riverFoam.geometry.attributes.position;
    const maxRow = riverPathRows.length - 1.001;
    for (let i = 0; i < meta.length; i++) {
      const m = meta[i];
      m.row += m.speed * dt * 1.1;                  // ~rows are 0.8-1 unit apart
      if (m.row >= maxRow) m.row = 0.01;
      const r0 = riverPathRows[Math.floor(m.row)], r1 = riverPathRows[Math.ceil(m.row)];
      const t = m.row - Math.floor(m.row);
      const px = r0.px, pz = r0.pz, lat = m.side * r0.hw * 0.55;
      pa.array[i * 3] = lerp(r0.x, r1.x, t) + px * lat;
      pa.array[i * 3 + 1] = lerp(r0.y, r1.y, t) + 0.06;
      pa.array[i * 3 + 2] = lerp(r0.z, r1.z, t) + pz * lat;
    }
    pa.needsUpdate = true;
  }

  // cloud shadows sweep slowly across the valley with the cloud drift
  if (cloudShadow) {
    cloudShadow.material.map.offset.x += dt * 0.0045;
    cloudShadow.material.opacity = cloudShadowStrength();
  }

  // rain
  const raining = Game.weather && Game.weather.name === 'rain' && (Game.state === 'simulating' || Game.state === 'drawing');
  if (rainSystem) {
    rainSystem.visible = raining;
    if (raining) {
      const pa = rainSystem.geometry.attributes.position;
      for (let i = 1; i < pa.count * 3; i += 3) {
        pa.array[i] -= 55 * dt;
        if (pa.array[i] < 0) pa.array[i] = 60;
      }
      pa.needsUpdate = true;
    }
  }

  // simulation
  if (Sim.active) { stepSim(dt); updateDayNight(Sim.timePhase); }
  else if (Game.state === 'drawing') updateDayNight(0.12);

  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}

/* ----------------------------------------------------------------------------
   11. Boot
---------------------------------------------------------------------------- */
function boot() {
  if (typeof THREE === 'undefined') {
    document.querySelector('#loading .t').textContent = 'Failed to load 3D engine';
    return;
  }
  initThree();
  initInput();
  Progress.load();
  Progress.updateChip();
  if (IS_TOUCH) {
    const ch = $('ctrlHint');
    if (ch) ch.textContent = 'One finger on the terrain rotates · pinch to zoom · draw from the START flag';
  }
  // build a preview world behind the title
  Game.seed = (Math.random() * 1e9) | 0;
  World.generate(Game.seed, Progress.level);
  Game.weather = WEATHER.clear;
  buildWorld();
  frameCamera();
  updateDayNight(0.12);
  Game.state = 'title';

  setTimeout(() => $('loading').classList.add('hide'), 400);
  requestAnimationFrame(loop);
}

window.addEventListener('load', boot);
