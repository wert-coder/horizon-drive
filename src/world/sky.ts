import * as THREE from 'three';

/**
 * Sky, sun, moon, stars, clouds, fog and the day/night cycle.
 *
 * One gradient/cloud shader on a sky dome, one twinkling star field plus a
 * faint Milky Way band, one shadow-casting directional light that follows the
 * player with texel-snapped shadows, and a hemisphere fill. `update` only
 * mutates uniforms, colours, light transforms and fog — no allocations in the
 * frame path.
 *
 * `environmentState` is the shared lighting contract with the world-dressing
 * layer: it exposes the smooth 0..1 night factor plus the current focus so
 * props can switch on windows, neon and pooled street lights. Systems can
 * subscribe with `registerWorldTick`; `SkySystem` drives those ticks from
 * `update`/`setTime`, which keeps `main.ts` wiring untouched.
 */

const TAU = Math.PI * 2;
const SUN_DISTANCE = 300;
const SHADOW_EXTENT = 72;
const SHADOW_FAR = 650;
const SKY_RADIUS = 4600;
const STAR_RADIUS = 4200;
const STAR_COUNT = 1500;
const MILKY_COUNT = 2400;
const SEED_STARS = 0x5eed5eed;
const SEED_MILKY = 0x0badf00d;

/** Cloud drift in projected-sky units per real second (shader applies). */
const CLOUD_DRIFT_X = 0.0032;
const CLOUD_DRIFT_Y = 0.0011;
/** Wrap the cloud clock so float precision never degrades the noise. */
const CLOUD_TIME_WRAP = 100000;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// Shared environment state (world-dressing contract)
// ---------------------------------------------------------------------------

export interface EnvironmentState {
  /** 0 = full day, 1 = fully dark. Smooth through dawn/dusk. */
  night: number;
  /** 0..1 warmth near sunrise/sunset, useful for tinting lights. */
  golden: number;
  /** Current hour 0..24. */
  timeOfDay: number;
  /** Sun elevation, -1..1. */
  sunElevation: number;
  /** Current camera/car focus (shared scratch, do not mutate). */
  focus: THREE.Vector3;
}

export const environmentState: EnvironmentState = {
  night: 0,
  golden: 0,
  timeOfDay: 10.5,
  sunElevation: 1,
  focus: new THREE.Vector3(),
};

export type WorldTick = (
  dt: number,
  focus: THREE.Vector3,
  env: EnvironmentState,
) => void;

const worldTicks: WorldTick[] = [];

/** Register a per-frame world-dressing tick. Returns an unregister function. */
export function registerWorldTick(tick: WorldTick): () => void {
  worldTicks.push(tick);
  return () => {
    const i = worldTicks.indexOf(tick);
    if (i >= 0) worldTicks.splice(i, 1);
  };
}

// ---------------------------------------------------------------------------
// Palette keyframes (sRGB hex; THREE.Color converts to linear working space)
// ---------------------------------------------------------------------------

interface PaletteSpec {
  t: number;
  zenith: number;
  horizon: number;
  ground: number;
  fog: number;
  sun: number;
  hemiSky: number;
  hemiGround: number;
  sunIntensity: number;
  hemiIntensity: number;
  glow: number;
  starOpacity: number;
  fogDensity: number;
  cloudLit: number;
  cloudShade: number;
  cloudBelly: number;
  cloudRim: number;
  cloudOpacity: number;
}

interface PaletteKey {
  t: number;
  zenith: THREE.Color;
  horizon: THREE.Color;
  ground: THREE.Color;
  fog: THREE.Color;
  sun: THREE.Color;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  sunIntensity: number;
  hemiIntensity: number;
  glow: number;
  starOpacity: number;
  fogDensity: number;
  cloudLit: THREE.Color;
  cloudShade: THREE.Color;
  cloudBelly: THREE.Color;
  cloudRim: THREE.Color;
  cloudOpacity: number;
}

const PALETTE_SPECS: PaletteSpec[] = [
  {
    // Midnight — deep navy zenith, moonlit horizon, dark blue clouds.
    t: 0,
    zenith: 0x030711, horizon: 0x0b1732, ground: 0x02050c, fog: 0x0b1528,
    sun: 0x9db8ff, hemiSky: 0x26375f, hemiGround: 0x0a0e18,
    sunIntensity: 0.62, hemiIntensity: 0.58, glow: 0.0, starOpacity: 1.0,
    fogDensity: 0.00046,
    cloudLit: 0x2c3f60, cloudShade: 0x0a1220, cloudBelly: 0x16223a,
    cloudRim: 0xaac4ff, cloudOpacity: 0.5,
  },
  {
    // Pre-dawn — the first faint warmth under a cold sky.
    t: 4.2,
    zenith: 0x081330, horizon: 0x2b3d66, ground: 0x05080f, fog: 0x1a2744,
    sun: 0xffa070, hemiSky: 0x2c3e6c, hemiGround: 0x131522,
    sunIntensity: 0.4, hemiIntensity: 0.62, glow: 0.18, starOpacity: 0.7,
    fogDensity: 0.0005,
    cloudLit: 0x4a5572, cloudShade: 0x131a2c, cloudBelly: 0x332f46,
    cloudRim: 0xb08a9c, cloudOpacity: 0.5,
  },
  {
    // Dawn — peach and lilac over a cool ground.
    t: 5.6,
    zenith: 0x1e3f74, horizon: 0xff9a68, ground: 0x10141c, fog: 0x8a6a68,
    sun: 0xffa060, hemiSky: 0x6078a8, hemiGround: 0x2e2422,
    sunIntensity: 1.0, hemiIntensity: 0.82, glow: 1.5, starOpacity: 0.15,
    fogDensity: 0.00046,
    cloudLit: 0xffb890, cloudShade: 0x5a4a60, cloudBelly: 0xc07a74,
    cloudRim: 0xffa070, cloudOpacity: 0.72,
  },
  {
    // Sunrise — bright warm key, hazy horizon.
    t: 6.6,
    zenith: 0x2a5a9e, horizon: 0xffc08c, ground: 0x1a1a1c, fog: 0xd0a084,
    sun: 0xffc07a, hemiSky: 0x8aa4cc, hemiGround: 0x3a2c24,
    sunIntensity: 1.7, hemiIntensity: 0.88, glow: 1.8, starOpacity: 0.0,
    fogDensity: 0.00038,
    cloudLit: 0xffe0c0, cloudShade: 0x7a6470, cloudBelly: 0xd89a88,
    cloudRim: 0xffc080, cloudOpacity: 0.76,
  },
  {
    // Morning — clean blue, warm low sun.
    t: 8,
    zenith: 0x3f78c8, horizon: 0xffd8ae, ground: 0x2a2c2c, fog: 0xc4bdb2,
    sun: 0xffe2b8, hemiSky: 0xa8c4ea, hemiGround: 0x4a3b2a,
    sunIntensity: 2.35, hemiIntensity: 0.92, glow: 0.95, starOpacity: 0.0,
    fogDensity: 0.00034,
    cloudLit: 0xfff4e4, cloudShade: 0xa8b4c8, cloudBelly: 0xc8b8b8,
    cloudRim: 0xffe0b0, cloudOpacity: 0.72,
  },
  {
    // Noon — bright white cumulus with cool shaded bases.
    t: 12,
    zenith: 0x2e6fd0, horizon: 0xbcdcf4, ground: 0x4a5560, fog: 0xb8d4ea,
    sun: 0xfff6e8, hemiSky: 0xbcd8ff, hemiGround: 0x4a3b2a,
    sunIntensity: 3.0, hemiIntensity: 1.0, glow: 0.32, starOpacity: 0.0,
    fogDensity: 0.0003,
    cloudLit: 0xffffff, cloudShade: 0x9fb2cc, cloudBelly: 0xb4c0d4,
    cloudRim: 0xfff2d8, cloudOpacity: 0.8,
  },
  {
    // Late afternoon — long warm light.
    t: 16,
    zenith: 0x3f72bc, horizon: 0xffd28a, ground: 0x3a3430, fog: 0xd4c2a2,
    sun: 0xffd890, hemiSky: 0xa8c0e0, hemiGround: 0x4a3b2a,
    sunIntensity: 2.55, hemiIntensity: 0.92, glow: 1.0, starOpacity: 0.0,
    fogDensity: 0.00034,
    cloudLit: 0xfff0d0, cloudShade: 0xb0a8b8, cloudBelly: 0xd8b8a0,
    cloudRim: 0xffd090, cloudOpacity: 0.76,
  },
  {
    // Golden hour — amber sun, glowing cloud edges.
    t: 17.6,
    zenith: 0x3a5f9e, horizon: 0xff9a52, ground: 0x30262a, fog: 0xd89a70,
    sun: 0xffb060, hemiSky: 0x9aacd0, hemiGround: 0x4a3428,
    sunIntensity: 2.15, hemiIntensity: 1.0, glow: 1.65, starOpacity: 0.0,
    fogDensity: 0.00036,
    cloudLit: 0xffd8a8, cloudShade: 0x8a6a78, cloudBelly: 0xd88a70,
    cloudRim: 0xffa060, cloudOpacity: 0.8,
  },
  {
    // Sunset — orange-pink bellies, purple shadow, hot rim.
    t: 18.6,
    zenith: 0x2a3f72, horizon: 0xff6a3a, ground: 0x1e161c, fog: 0xc06a50,
    sun: 0xff7a3a, hemiSky: 0x7a8cb8, hemiGround: 0x4a3030,
    sunIntensity: 1.35, hemiIntensity: 1.05, glow: 2.05, starOpacity: 0.05,
    fogDensity: 0.0004,
    cloudLit: 0xffa070, cloudShade: 0x5a3a58, cloudBelly: 0xc05a5a,
    cloudRim: 0xff6a48, cloudOpacity: 0.82,
  },
  {
    // Blue hour — deep violet, last warm band at the horizon.
    t: 19.4,
    zenith: 0x101c40, horizon: 0x9a4a4a, ground: 0x0a0a12, fog: 0x5a3a44,
    sun: 0xff6a3a, hemiSky: 0x44557f, hemiGround: 0x2a242c,
    sunIntensity: 0.42, hemiIntensity: 0.82, glow: 0.8, starOpacity: 0.4,
    fogDensity: 0.00046,
    cloudLit: 0x6a4a6a, cloudShade: 0x1c1a2c, cloudBelly: 0x3a2a3a,
    cloudRim: 0xc07a6a, cloudOpacity: 0.6,
  },
  {
    // Night — moonlit, readable roads, deep blue shadows.
    t: 20.5,
    zenith: 0x04091a, horizon: 0x101c3a, ground: 0x03060e, fog: 0x0c162c,
    sun: 0x9ab8ff, hemiSky: 0x26365e, hemiGround: 0x0c101a,
    sunIntensity: 0.6, hemiIntensity: 0.55, glow: 0.0, starOpacity: 1.0,
    fogDensity: 0.00046,
    cloudLit: 0x2a3a58, cloudShade: 0x0a1220, cloudBelly: 0x18243a,
    cloudRim: 0xa8c0f0, cloudOpacity: 0.48,
  },
  {
    // Late night — a touch deeper than dusk-to-night.
    t: 22.5,
    zenith: 0x030612, horizon: 0x0b1630, ground: 0x02050c, fog: 0x0a1426,
    sun: 0x93b0ff, hemiSky: 0x22325a, hemiGround: 0x090d16,
    sunIntensity: 0.55, hemiIntensity: 0.52, glow: 0.0, starOpacity: 1.0,
    fogDensity: 0.00048,
    cloudLit: 0x283a58, cloudShade: 0x09111f, cloudBelly: 0x152138,
    cloudRim: 0xa2bcf0, cloudOpacity: 0.46,
  },
  {
    // Wrap back to midnight.
    t: 24,
    zenith: 0x030711, horizon: 0x0b1732, ground: 0x02050c, fog: 0x0b1528,
    sun: 0x9db8ff, hemiSky: 0x26375f, hemiGround: 0x0a0e18,
    sunIntensity: 0.62, hemiIntensity: 0.58, glow: 0.0, starOpacity: 1.0,
    fogDensity: 0.00046,
    cloudLit: 0x2c3f60, cloudShade: 0x0a1220, cloudBelly: 0x16223a,
    cloudRim: 0xaac4ff, cloudOpacity: 0.5,
  },
];

function createPalette(): PaletteKey[] {
  return PALETTE_SPECS.map((s) => ({
    t: s.t,
    zenith: new THREE.Color(s.zenith),
    horizon: new THREE.Color(s.horizon),
    ground: new THREE.Color(s.ground),
    fog: new THREE.Color(s.fog),
    sun: new THREE.Color(s.sun),
    hemiSky: new THREE.Color(s.hemiSky),
    hemiGround: new THREE.Color(s.hemiGround),
    sunIntensity: s.sunIntensity,
    hemiIntensity: s.hemiIntensity,
    glow: s.glow,
    starOpacity: s.starOpacity,
    fogDensity: s.fogDensity,
    cloudLit: new THREE.Color(s.cloudLit),
    cloudShade: new THREE.Color(s.cloudShade),
    cloudBelly: new THREE.Color(s.cloudBelly),
    cloudRim: new THREE.Color(s.cloudRim),
    cloudOpacity: s.cloudOpacity,
  }));
}

// ---------------------------------------------------------------------------
// Shaders
// ---------------------------------------------------------------------------

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKY_FRAG = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uGround;
uniform vec3 uSunColor;
uniform vec3 uMoonColor;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform float uSunGlow;
uniform float uSunVis;
uniform float uMoonVis;
uniform vec3 uCloudLit;
uniform vec3 uCloudShade;
uniform vec3 uCloudBelly;
uniform vec3 uCloudRim;
uniform float uCloudOpacity;
uniform float uCloudTime;
uniform vec2 uCloudDrift;
varying vec3 vDir;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    v += a * vnoise(p);
    p = rot * p * 2.03 + 13.7;
    a *= 0.5;
  }
  return v / 0.9375;
}

void main() {
  vec3 dir = normalize(vDir);
  float h = dir.y;

  // Vertical gradient: horizon haze -> zenith, then a grounded underside.
  float up = smoothstep(-0.02, 0.55, h);
  vec3 col = mix(uHorizon, uZenith, pow(up, 0.62));
  col = mix(col, uGround, 1.0 - smoothstep(-0.24, -0.01, h));

  vec3 sunDir = normalize(uSunDir);
  float sd = max(dot(dir, sunDir), 0.0);

  // Broad horizon haze + warm forward-scatter around the sun.
  float horizonBand = 1.0 - smoothstep(0.0, 0.24, abs(h));
  col += uSunColor * uSunGlow * (
    pow(sd, 4.0) * 0.10 +
    pow(sd, 32.0) * 0.24 +
    pow(sd, 220.0) * 0.55
  ) * (0.55 + 0.45 * horizonBand);

  vec2 flatDir = dir.xz / max(length(dir.xz), 1e-4);
  vec2 flatSun = sunDir.xz / max(length(sunDir.xz), 1e-4);
  float azimuth = max(dot(flatDir, flatSun), 0.0);
  col += uSunColor * uSunGlow * pow(azimuth, 6.0) * horizonBand * 0.22;

  vec3 moonDir = normalize(uMoonDir);
  float md = max(dot(dir, moonDir), 0.0);

  // Faint blue airglow hugging the night horizon.
  col += vec3(0.012, 0.022, 0.055) * uMoonVis * (1.0 - smoothstep(0.0, 0.55, abs(h)));

  // ---- Clouds ------------------------------------------------------------
  // Projected plane, domain-warped fbm cumulus + a high cirrus veil. The
  // drift vector moves layer 1; layers 2/3 scroll at different rates so the
  // sky never looks like one sliding sheet.
  if (uCloudOpacity > 0.002 && h > 0.0) {
    vec2 cuv = dir.xz / (dir.y + 0.18) * 0.55;
    vec2 drift = uCloudTime * uCloudDrift;

    float warp = vnoise(cuv * 0.75 + drift * 0.6 + 3.1);
    vec2 wuv = cuv + (warp - 0.5) * 0.32;

    float n1 = fbm(wuv + drift);
    float n2 = fbm(wuv * 2.17 + vec2(-drift.x * 1.7, drift.y * 1.3) + 19.7);
    float shape = n1 * 0.68 + n2 * 0.32;
    shape = clamp((shape - 0.48) * 1.45 + 0.5, 0.0, 1.0);
    float cloud = smoothstep(0.46, 0.70, shape);
    float band = smoothstep(0.015, 0.12, h) * (1.0 - smoothstep(0.50, 0.92, h));

    // High thin cirrus streaks, stretched along the wind.
    float cir = vnoise(vec2(wuv.x * 0.32, wuv.y * 1.7) + drift * 1.35 + 7.0);
    cir = smoothstep(0.56, 0.82, cir) * smoothstep(0.28, 0.62, h) * (1.0 - smoothstep(0.78, 1.0, h));

    float alpha = max(cloud * band, cir * 0.32) * uCloudOpacity;

    if (alpha > 0.001) {
      float density = smoothstep(0.50, 0.86, shape);
      vec3 cloudCol = mix(uCloudShade, uCloudLit, density);
      cloudCol *= 0.92 + 0.16 * n2;
      // Bellies glow warm at sunrise/sunset and stay dark by day.
      float low = 1.0 - smoothstep(0.10, 0.52, h);
      cloudCol = mix(cloudCol, uCloudBelly, low * 0.45);
      cloudCol += uSunColor * pow(sd, 3.0) * 0.16 * uSunVis;
      float edge = cloud * (1.0 - cloud) * 3.8;
      float rim = pow(sd, 6.0) * uSunVis + pow(md, 10.0) * uMoonVis;
      cloudCol += uCloudRim * rim * edge * 0.75;
      vec3 cirCol = mix(uCloudLit, uCloudRim, 0.35) * (0.92 + 0.1 * n2);
      cloudCol = mix(cloudCol, cirCol, smoothstep(0.0, 0.7, cir) * 0.55);
      col = mix(col, cloudCol, alpha);
    }
  }

  // ---- Sun and moon ------------------------------------------------------
  float sunDisc = smoothstep(0.99962, 0.99986, sd);
  col += mix(uSunColor, vec3(1.0), 0.6) * sunDisc * uSunVis * 6.0;

  float moonDisc = smoothstep(0.99972, 0.99991, md);
  float mare = vnoise(vec2(atan(dir.z, dir.x) * 8.0, dir.y * 28.0));
  vec3 moonCol = uMoonColor * (0.82 + 0.34 * mare);
  col += moonCol * (moonDisc * 2.2 + pow(md, 140.0) * 0.14) * uMoonVis;

  gl_FragColor = vec4(col, 1.0);

  // Match the renderer's output pipeline (no-ops when rendering into the
  // composer's linear HDR target, active for the direct low-quality path).
  #include <tonemapping_fragment>
  #include <colorspace_fragment>

  // Dither in output space to kill gradient banding.
  float dither = hash12(gl_FragCoord.xy) - 0.5;
  gl_FragColor.rgb += dither / 255.0;
}
`;

const STAR_VERT = /* glsl */ `
attribute float aSize;
attribute float aPhase;
attribute vec3 aColor;
uniform float uTime;
varying vec3 vColor;
varying float vTw;
void main() {
  vColor = aColor;
  float tw = 0.82 + 0.18 * sin(uTime * (0.6 + aPhase * 1.6) + aPhase * 6.2831);
  vTw = tw;
  gl_PointSize = aSize * (0.9 + 0.2 * tw);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const STAR_FRAG = /* glsl */ `
uniform float uOpacity;
varying vec3 vColor;
varying float vTw;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float d = length(p);
  float a = smoothstep(0.5, 0.08, d);
  gl_FragColor = vec4(vColor * (0.65 + 0.6 * vTw), a * uOpacity);
}
`;

// ---------------------------------------------------------------------------
// Star fields
// ---------------------------------------------------------------------------

interface StarField {
  points: THREE.Points;
  material: THREE.ShaderMaterial;
}

function makeStarField(
  count: number,
  seed: number,
  band: boolean,
  sizeMin: number,
  sizeMax: number,
): StarField {
  const rng = mulberry32(seed);
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const phases = new Float32Array(count);

  // Orthonormal basis for the Milky Way band.
  const bandN = new THREE.Vector3(0.32, 0.62, 0.72).normalize();
  const bandU = new THREE.Vector3(1, 0, 0).cross(bandN).normalize();
  const bandV = new THREE.Vector3().crossVectors(bandN, bandU).normalize();
  const tmp = new THREE.Vector3();

  for (let i = 0; i < count; i++) {
    if (band) {
      const a = rng() * TAU;
      // Gaussian-ish lateral offset for a soft band with a darker dust lane.
      const g = (rng() + rng() + rng() - 1.5) * 0.2;
      const lane = Math.sin(a * 5.0 + 1.3) * 0.5 + Math.sin(a * 2.0) * 0.5;
      const cut = lane > 0.55 && rng() < 0.55 ? 0.35 : 1;
      tmp
        .copy(bandU)
        .multiplyScalar(Math.cos(a))
        .addScaledVector(bandV, Math.sin(a))
        .addScaledVector(bandN, g * cut)
        .normalize()
        .multiplyScalar(STAR_RADIUS);
      const brightness = (0.3 + rng() * 0.55) * (0.55 + 0.45 * Math.abs(Math.sin(a * 3.0 + 0.7)));
      colors[i * 3] = 0.72 * brightness;
      colors[i * 3 + 1] = 0.8 * brightness;
      colors[i * 3 + 2] = 1.0 * brightness;
    } else {
      const y = rng() * 1.04 - 0.02;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const a = rng() * TAU;
      positions[i * 3] = Math.cos(a) * r * STAR_RADIUS;
      positions[i * 3 + 1] = y * STAR_RADIUS;
      positions[i * 3 + 2] = Math.sin(a) * r * STAR_RADIUS;
      const brightness = 0.4 + rng() * 0.6;
      const warm = rng() < 0.18;
      colors[i * 3] = (warm ? 1.0 : 0.8 + rng() * 0.2) * brightness;
      colors[i * 3 + 1] = (0.86 + rng() * 0.14) * brightness;
      colors[i * 3 + 2] = (warm ? 0.76 : 0.92 + rng() * 0.08) * brightness;
    }
    if (band) {
      positions[i * 3] = tmp.x;
      positions[i * 3 + 1] = tmp.y;
      positions[i * 3 + 2] = tmp.z;
    }
    sizes[i] = sizeMin + rng() * (sizeMax - sizeMin);
    phases[i] = rng();
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
    },
    vertexShader: STAR_VERT,
    fragmentShader: STAR_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  const points = new THREE.Points(geo, material);
  points.frustumCulled = false;
  points.visible = false;
  points.renderOrder = -500;
  return { points, material };
}

// ---------------------------------------------------------------------------
// SkySystem
// ---------------------------------------------------------------------------

export class SkySystem {
  timeOfDay = 10.5;
  readonly sunLight: THREE.DirectionalLight;

  private readonly hemi: THREE.HemisphereLight;
  private readonly fog: THREE.FogExp2;
  private readonly background = new THREE.Color();
  private readonly skyMesh: THREE.Mesh;
  private readonly skyMat: THREE.ShaderMaterial;
  private readonly starGroup = new THREE.Group();
  private readonly starField: StarField;
  private readonly milkyField: StarField;
  private readonly palette: PaletteKey[];

  private dayLength = 24 * 60;
  private cloudTime = 0;
  private readonly playerPos = new THREE.Vector3();
  private readonly sunDir = new THREE.Vector3();
  private readonly moonDir = new THREE.Vector3();
  private readonly lightDir = new THREE.Vector3();
  private readonly moonColor = new THREE.Color(0xdbe6ff);

  private readonly zenith = new THREE.Color();
  private readonly horizon = new THREE.Color();
  private readonly ground = new THREE.Color();
  private readonly fogColor = new THREE.Color();
  private readonly sunColor = new THREE.Color();
  private readonly lightColor = new THREE.Color();
  private readonly hemiSky = new THREE.Color();
  private readonly hemiGround = new THREE.Color();
  private readonly cloudLit = new THREE.Color();
  private readonly cloudShade = new THREE.Color();
  private readonly cloudBelly = new THREE.Color();
  private readonly cloudRim = new THREE.Color();
  private sunIntensity = 3.0;
  private hemiIntensity = 1.0;
  private glow = 0.32;
  private cloudOpacity = 0.8;
  private starOpacity = 0;
  private fogDensity = 0.0003;

  private readonly shadowRight = new THREE.Vector3();
  private readonly shadowUp = new THREE.Vector3();
  private readonly shadowFocus = new THREE.Vector3();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);

  // SO-01: environment atmosphere bias (multipliers), applied on top of day palette.
  private envFogMul = 1;
  private envFogColorMul = new THREE.Color(1, 1, 1);
  private envZenithMul = new THREE.Color(1, 1, 1);
  private envHorizonMul = new THREE.Color(1, 1, 1);
  private envCloudLitMul = new THREE.Color(1, 1, 1);
  private envCloudShadeMul = new THREE.Color(1, 1, 1);

  constructor(scene: THREE.Scene) {
    this.palette = createPalette();

    this.skyMat = new THREE.ShaderMaterial({
      uniforms: {
        uZenith: { value: this.zenith },
        uHorizon: { value: this.horizon },
        uGround: { value: this.ground },
        uSunColor: { value: this.sunColor },
        uMoonColor: { value: this.moonColor },
        uSunDir: { value: this.sunDir },
        uMoonDir: { value: this.moonDir },
        uSunGlow: { value: this.glow },
        uSunVis: { value: 1 },
        uMoonVis: { value: 0 },
        uCloudLit: { value: this.cloudLit },
        uCloudShade: { value: this.cloudShade },
        uCloudBelly: { value: this.cloudBelly },
        uCloudRim: { value: this.cloudRim },
        uCloudOpacity: { value: this.cloudOpacity },
        uCloudTime: { value: 0 },
        uCloudDrift: { value: new THREE.Vector2(CLOUD_DRIFT_X, CLOUD_DRIFT_Y) },
      },
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });

    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(SKY_RADIUS, 48, 26), this.skyMat);
    this.skyMesh.name = 'skyDome';
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -1000;
    scene.add(this.skyMesh);

    this.starField = makeStarField(STAR_COUNT, SEED_STARS, false, 1.1, 3.0);
    this.milkyField = makeStarField(MILKY_COUNT, SEED_MILKY, true, 0.55, 1.5);
    this.starGroup.name = 'stars';
    this.starGroup.add(this.starField.points);
    this.starGroup.add(this.milkyField.points);
    this.starGroup.frustumCulled = false;
    scene.add(this.starGroup);

    // Sun / moon directional light with a tight, texel-snapped shadow box.
    this.sunLight = new THREE.DirectionalLight(0xfff2dc, 3.0);
    this.sunLight.position.set(120, 280, 90);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    const shadowCam = this.sunLight.shadow.camera;
    shadowCam.left = -SHADOW_EXTENT;
    shadowCam.right = SHADOW_EXTENT;
    shadowCam.top = SHADOW_EXTENT;
    shadowCam.bottom = -SHADOW_EXTENT;
    shadowCam.near = 1;
    shadowCam.far = SHADOW_FAR;
    shadowCam.updateProjectionMatrix();
    this.sunLight.shadow.bias = -0.0002;
    this.sunLight.shadow.normalBias = 0.025;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    this.hemi = new THREE.HemisphereLight(0xbcd8ff, 0x4a3b2a, 1.0);
    scene.add(this.hemi);

    this.fog = new THREE.FogExp2(0xb8d4ea, 0.0003);
    scene.fog = this.fog;
    this.background.copy(this.fog.color);
    scene.background = this.background;

    this.apply(this.timeOfDay, this.playerPos, 0);
  }

  /** Jump to an hour (0..24, wraps) and apply lighting immediately. */
  setTime(hours: number): void {
    if (!Number.isFinite(hours)) return;
    this.timeOfDay = ((hours % 24) + 24) % 24;
    this.apply(this.timeOfDay, this.playerPos, 0);
  }

  /** Real seconds per in-game day. 0 freezes the cycle. */
  setDayLength(seconds: number): void {
    this.dayLength = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  }

  update(dt: number, playerPos: THREE.Vector3): void {
    if (dt > 0 && Number.isFinite(dt)) {
      if (this.dayLength > 0) {
        this.timeOfDay = (this.timeOfDay + (dt / this.dayLength) * 24) % 24;
      }
      // Clouds drift on their own clock (paused when dt = 0, wrapped to keep
      // float precision in the shader noise).
      this.cloudTime = (this.cloudTime + dt) % CLOUD_TIME_WRAP;
      this.starField.material.uniforms.uTime.value = this.cloudTime;
      this.milkyField.material.uniforms.uTime.value = this.cloudTime;
    }
    const step = dt > 0 && Number.isFinite(dt) ? dt : 0;
    this.apply(this.timeOfDay, playerPos, step);
  }

  dispose(): void {
    const scene = this.skyMesh.parent as THREE.Scene | null;
    if (scene) {
      scene.remove(this.skyMesh, this.starGroup, this.sunLight, this.sunLight.target, this.hemi);
      if (scene.fog === this.fog) scene.fog = null;
      if (scene.background === this.background) scene.background = null;
    }
    this.skyMesh.geometry.dispose();
    this.skyMat.dispose();
    this.starField.points.geometry.dispose();
    this.starField.material.dispose();
    this.milkyField.points.geometry.dispose();
    this.milkyField.material.dispose();
    this.sunLight.dispose();
    this.hemi.dispose();
  }

  /** SO-01: apply environment atmosphere bias (colour multipliers + fog density mul). */
  setEnvironmentBias(bias: {
    fogDensityMul: number;
    skyZenithMul: number;
    skyHorizonMul: number;
    skyFogMul: number;
    cloudLitMul: number;
    cloudShadeMul: number;
  } | null): void {
    if (!bias) {
      this.envFogMul = 1;
      this.envFogColorMul.setRGB(1, 1, 1);
      this.envZenithMul.setRGB(1, 1, 1);
      this.envHorizonMul.setRGB(1, 1, 1);
      this.envCloudLitMul.setRGB(1, 1, 1);
      this.envCloudShadeMul.setRGB(1, 1, 1);
      return;
    }
    this.envFogMul = Math.max(0.7, Math.min(1.35, bias.fogDensityMul));
    this.envFogColorMul.setHex(bias.skyFogMul);
    this.envZenithMul.setHex(bias.skyZenithMul);
    this.envHorizonMul.setHex(bias.skyHorizonMul);
    this.envCloudLitMul.setHex(bias.cloudLitMul);
    this.envCloudShadeMul.setHex(bias.cloudShadeMul);
  }

  // -------------------------------------------------------------------------

  private samplePalette(t: number): void {
    const keys = this.palette;
    let i = 0;
    while (i < keys.length - 2 && t >= keys[i + 1].t) i++;
    const a = keys[i];
    const b = keys[i + 1];
    const span = Math.max(1e-5, b.t - a.t);
    const f = THREE.MathUtils.clamp((t - a.t) / span, 0, 1);

    this.zenith.lerpColors(a.zenith, b.zenith, f);
    this.horizon.lerpColors(a.horizon, b.horizon, f);
    this.ground.lerpColors(a.ground, b.ground, f);
    this.fogColor.lerpColors(a.fog, b.fog, f);
    this.sunColor.lerpColors(a.sun, b.sun, f);
    this.hemiSky.lerpColors(a.hemiSky, b.hemiSky, f);
    this.hemiGround.lerpColors(a.hemiGround, b.hemiGround, f);
    this.cloudLit.lerpColors(a.cloudLit, b.cloudLit, f);
    this.cloudShade.lerpColors(a.cloudShade, b.cloudShade, f);
    this.cloudBelly.lerpColors(a.cloudBelly, b.cloudBelly, f);
    this.cloudRim.lerpColors(a.cloudRim, b.cloudRim, f);
    this.sunIntensity = a.sunIntensity + (b.sunIntensity - a.sunIntensity) * f;
    this.hemiIntensity = a.hemiIntensity + (b.hemiIntensity - a.hemiIntensity) * f;
    this.glow = a.glow + (b.glow - a.glow) * f;
    this.starOpacity = a.starOpacity + (b.starOpacity - a.starOpacity) * f;
    this.fogDensity = a.fogDensity + (b.fogDensity - a.fogDensity) * f;
    this.cloudOpacity = a.cloudOpacity + (b.cloudOpacity - a.cloudOpacity) * f;
  }

  private apply(t: number, playerPos: THREE.Vector3, dt: number): void {
    if (
      Number.isFinite(playerPos.x) &&
      Number.isFinite(playerPos.y) &&
      Number.isFinite(playerPos.z)
    ) {
      this.playerPos.copy(playerPos);
    }

    // Sun path: 06:00 east horizon, 12:00 high, 18:00 west horizon, 00:00 under.
    const angle = ((t - 6) / 24) * TAU;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    this.sunDir.set(cosA * 0.92, sinA, cosA * 0.32 + 0.18).normalize();
    this.moonDir
      .set(-this.sunDir.x * 0.9 + 0.18, -this.sunDir.y * 0.95 + 0.04, -this.sunDir.z * 0.8 - 0.14)
      .normalize();

    const sunY = this.sunDir.y;
    // Street lights / windows are fully on shortly after sunset.
    const night = smoothstep(0.04, -0.16, sunY);
    // Warm golden-hour factor: strongest just above the horizon.
    const golden =
      smoothstep(-0.12, 0.02, sunY) * (1 - smoothstep(0.16, 0.46, sunY));
    // Keep a warm directional alive through the whole sunset so the ground
    // never falls into a black gap before moonlight takes over.
    const sunFactor = smoothstep(-0.22, 0.03, sunY);
    const moonFactor = 1 - smoothstep(-0.12, 0.04, sunY);
    const sunVis = smoothstep(-0.08, 0.01, sunY);
    const moonVis = 1 - smoothstep(-0.12, 0.02, sunY);

    this.samplePalette(t);

    // Sky dome (apply environment tints to the palette colours used by uniforms).
    this.zenith.multiply(this.envZenithMul);
    this.horizon.multiply(this.envHorizonMul);
    this.cloudLit.multiply(this.envCloudLitMul);
    this.cloudShade.multiply(this.envCloudShadeMul);
    const uniforms = this.skyMat.uniforms;
    uniforms.uSunGlow.value = this.glow * (0.3 + 0.7 * sunVis);
    uniforms.uSunVis.value = sunVis;
    uniforms.uMoonVis.value = moonVis;
    uniforms.uCloudOpacity.value = this.cloudOpacity;
    uniforms.uCloudTime.value = this.cloudTime;

    // Directional light: warm sun by day, cool moon by night, blended through
    // the horizon so the swap has no intensity gap.
    const sunWeight = sunFactor;
    const moonWeight = moonFactor * 0.75;
    const useMoon = moonWeight > sunWeight;
    const source = useMoon ? this.moonDir : this.sunDir;
    this.lightDir.copy(source);
    if (this.lightDir.y < 0.1) {
      this.lightDir.y = 0.1;
      this.lightDir.normalize();
    }

    // Texel-snap the shadow focus so the 2048 map does not shimmer while
    // driving. The basis follows the light direction.
    const texel = (SHADOW_EXTENT * 2) / this.sunLight.shadow.mapSize.x;
    this.shadowRight.crossVectors(this.upAxis, this.lightDir);
    if (this.shadowRight.lengthSq() < 1e-6) this.shadowRight.set(1, 0, 0);
    else this.shadowRight.normalize();
    this.shadowUp.crossVectors(this.lightDir, this.shadowRight).normalize();
    const rx = Math.round(this.playerPos.dot(this.shadowRight) / texel) * texel;
    const uy = Math.round(this.playerPos.dot(this.shadowUp) / texel) * texel;
    const fz = this.playerPos.dot(this.lightDir);
    this.shadowFocus
      .copy(this.shadowRight)
      .multiplyScalar(rx)
      .addScaledVector(this.shadowUp, uy)
      .addScaledVector(this.lightDir, fz);

    this.sunLight.position.copy(this.shadowFocus).addScaledVector(this.lightDir, SUN_DISTANCE);
    this.sunLight.target.position.copy(this.shadowFocus);
    this.sunLight.target.updateMatrixWorld();

    const sunLightIntensity = this.sunIntensity * sunWeight;
    const moonLightIntensity = 0.62 * moonWeight;
    this.sunLight.intensity = sunLightIntensity + moonLightIntensity;
    this.lightColor.copy(this.sunColor).lerp(this.moonColor, useMoon ? 0.85 : 0);
    this.sunLight.color.copy(this.lightColor);

    // Ambient fill: cool sky, warm bounce, never crushed blacks.
    this.hemi.color.copy(this.hemiSky);
    this.hemi.groundColor.copy(this.hemiGround);
    this.hemi.intensity = this.hemiIntensity;

    // Fog + backdrop follow the horizon for seamless aerial perspective.
    this.fog.color.copy(this.fogColor).multiply(this.envFogColorMul);
    // envFogMul is clamped to [0.7, 1.35] by setEnvironmentBias so density
    // never jumps; identity (1) when no environment bias is installed.
    this.fog.density = this.fogDensity * this.envFogMul;
    this.background.copy(this.horizon);

    // Stars + dome ride along with the player.
    const starVis = this.starOpacity * smoothstep(-0.02, -0.14, sunY);
    this.starField.material.uniforms.uOpacity.value = starVis;
    this.milkyField.material.uniforms.uOpacity.value = starVis * 0.55;
    const starsVisible = starVis > 0.01;
    this.starField.points.visible = starsVisible;
    this.milkyField.points.visible = starsVisible;
    this.starGroup.rotation.y = (t / 24) * TAU * 0.22;
    this.starGroup.position.copy(this.playerPos);
    this.skyMesh.position.copy(this.playerPos);

    // Publish the shared contract before ticking the world dressing.
    environmentState.night = night;
    environmentState.golden = golden;
    environmentState.timeOfDay = t;
    environmentState.sunElevation = sunY;
    environmentState.focus.copy(this.playerPos);

    for (let i = 0; i < worldTicks.length; i++) {
      worldTicks[i](dt, this.playerPos, environmentState);
    }
  }
}
