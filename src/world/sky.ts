import * as THREE from 'three';

/**
 * Sky, sun, moon, stars, fog and the day/night cycle.
 *
 * One gradient sky dome (ShaderMaterial), one shadow-casting directional
 * light that follows the player, a hemisphere fill and a star field.
 * `update` only mutates uniforms, colours, light transforms and fog — no
 * allocations in the frame path.
 */

const TAU = Math.PI * 2;
const SUN_DISTANCE = 320;
const SHADOW_EXTENT = 95;
const SHADOW_FAR = 700;
const SKY_RADIUS = 4600;
const STAR_RADIUS = 4200;
const STAR_COUNT = 1500;
const SEED_STARS = 0x5eed5eed;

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
// Palette keyframes (sRGB hex; THREE.Color converts to linear working space)
// ---------------------------------------------------------------------------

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
}

function key(
  t: number,
  zenith: number,
  horizon: number,
  ground: number,
  fog: number,
  sun: number,
  hemiSky: number,
  hemiGround: number,
  sunIntensity: number,
  hemiIntensity: number,
  glow: number,
): PaletteKey {
  return {
    t,
    zenith: new THREE.Color(zenith),
    horizon: new THREE.Color(horizon),
    ground: new THREE.Color(ground),
    fog: new THREE.Color(fog),
    sun: new THREE.Color(sun),
    hemiSky: new THREE.Color(hemiSky),
    hemiGround: new THREE.Color(hemiGround),
    sunIntensity,
    hemiIntensity,
    glow,
  };
}

function createPalette(): PaletteKey[] {
  return [
    // Midnight — navy sky, cool moonlight.
    key(0, 0x050914, 0x0b1630, 0x03060d, 0x0a1426, 0x8fb0ff, 0x2a3a68, 0x11141f, 0.26, 0.98, 0.0),
    // Pre-dawn.
    key(4.5, 0x0a1330, 0x27355c, 0x070a16, 0x1a2542, 0xff9a66, 0x2f3f6e, 0x16131c, 0.22, 0.92, 0.15),
    // Sunrise — warm orange horizon, blue zenith.
    key(6, 0x2a4f86, 0xff8a4c, 0x1a1620, 0xd47a54, 0xff9a52, 0x6a7fb0, 0x3a2a24, 1.45, 0.62, 1.6),
    // Morning.
    key(7.5, 0x4a7fc0, 0xffd0a0, 0x2a2a2a, 0xc8b7a8, 0xffd9a8, 0x9db8e0, 0x4a3b2a, 2.2, 0.76, 0.9),
    // Noon — neutral warm sun, pale cyan horizon.
    key(12, 0x3d7ed6, 0xcfe6f5, 0x4a5560, 0xbcd8ee, 0xfff6e6, 0xbcd8ff, 0x4a3b2a, 2.8, 0.95, 0.35),
    // Late afternoon gold.
    key(16.5, 0x4576b8, 0xffd08a, 0x3a3430, 0xd8c3a0, 0xffe0a0, 0xa8c0e0, 0x4a3b2a, 2.5, 0.82, 0.9),
    // Sunset — the money shot.
    key(18, 0x2f4f86, 0xff6f38, 0x221a20, 0xe08a58, 0xff8a40, 0x7a90c0, 0x3a2a24, 1.55, 0.82, 1.9),
    // Dusk.
    key(19, 0x17244a, 0xb4553f, 0x101018, 0x7a4a44, 0xff7a40, 0x3e4f80, 0x201a24, 0.5, 0.9, 1.0),
    // Night.
    key(20.5, 0x070c1e, 0x16213c, 0x05070e, 0x131d34, 0x9ab4ff, 0x2b3b68, 0x11141f, 0.27, 0.94, 0.0),
    // Wrap back to midnight.
    key(24, 0x050914, 0x0b1630, 0x03060d, 0x0a1426, 0x8fb0ff, 0x2a3a68, 0x11141f, 0.26, 0.98, 0.0),
  ];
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
varying vec3 vDir;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec3 dir = normalize(vDir);
  float h = dir.y;

  float up = smoothstep(0.0, 0.52, h);
  vec3 col = mix(uHorizon, uZenith, pow(up, 0.6));
  col = mix(col, uGround, 1.0 - smoothstep(-0.22, 0.0, h));

  vec3 sunDir = normalize(uSunDir);
  float sd = max(dot(dir, sunDir), 0.0);
  col += uSunColor * uSunGlow * (pow(sd, 5.0) * 0.22 + pow(sd, 64.0) * 0.35);
  float sunDisc = smoothstep(0.9992, 0.99975, sd);
  col += uSunColor * sunDisc * uSunVis * 5.0;

  vec3 moonDir = normalize(uMoonDir);
  float md = max(dot(dir, moonDir), 0.0);
  float moonDisc = smoothstep(0.9995, 0.99985, md);
  col += uMoonColor * (moonDisc * 2.0 + pow(md, 100.0) * 0.1) * uMoonVis;

  // Faint blue airglow hugging the night horizon.
  col += vec3(0.01, 0.02, 0.05) * uMoonVis * (1.0 - smoothstep(0.0, 0.55, abs(h)));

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

// ---------------------------------------------------------------------------
// SkySystem
// ---------------------------------------------------------------------------

export class SkySystem {
  timeOfDay = 10.5;
  readonly sunLight: THREE.DirectionalLight;

  private readonly hemi: THREE.HemisphereLight;
  private readonly fog: THREE.Fog;
  private readonly background = new THREE.Color();
  private readonly skyMesh: THREE.Mesh;
  private readonly skyMat: THREE.ShaderMaterial;
  private readonly stars: THREE.Points;
  private readonly starsMat: THREE.PointsMaterial;
  private readonly palette: PaletteKey[];

  private dayLength = 24 * 60;
  private readonly playerPos = new THREE.Vector3();
  private readonly sunDir = new THREE.Vector3();
  private readonly moonDir = new THREE.Vector3();
  private readonly lightDir = new THREE.Vector3();

  private readonly zenith = new THREE.Color();
  private readonly horizon = new THREE.Color();
  private readonly ground = new THREE.Color();
  private readonly fogColor = new THREE.Color();
  private readonly sunColor = new THREE.Color();
  private readonly hemiSky = new THREE.Color();
  private readonly hemiGround = new THREE.Color();
  private sunIntensity = 2.8;
  private hemiIntensity = 0.95;
  private glow = 0.35;

  constructor(scene: THREE.Scene) {
    this.palette = createPalette();

    this.skyMat = new THREE.ShaderMaterial({
      uniforms: {
        uZenith: { value: this.zenith },
        uHorizon: { value: this.horizon },
        uGround: { value: this.ground },
        uSunColor: { value: this.sunColor },
        uMoonColor: { value: new THREE.Color(0xdbe6ff) },
        uSunDir: { value: this.sunDir },
        uMoonDir: { value: this.moonDir },
        uSunGlow: { value: this.glow },
        uSunVis: { value: 1 },
        uMoonVis: { value: 0 },
      },
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });

    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(SKY_RADIUS, 32, 20), this.skyMat);
    this.skyMesh.name = 'skyDome';
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -1000;
    scene.add(this.skyMesh);

    // Stars: uniform-ish upper sphere, additive points that fade in at night.
    const starRng = mulberry32(SEED_STARS);
    const positions = new Float32Array(STAR_COUNT * 3);
    const colors = new Float32Array(STAR_COUNT * 3);
    for (let i = 0; i < STAR_COUNT; i++) {
      const y = starRng() * 1.04 - 0.02;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const a = starRng() * TAU;
      positions[i * 3] = Math.cos(a) * r * STAR_RADIUS;
      positions[i * 3 + 1] = y * STAR_RADIUS;
      positions[i * 3 + 2] = Math.sin(a) * r * STAR_RADIUS;

      const brightness = 0.45 + starRng() * 0.55;
      const warm = starRng() < 0.18;
      colors[i * 3] = (warm ? 1.0 : 0.82 + starRng() * 0.18) * brightness;
      colors[i * 3 + 1] = (0.86 + starRng() * 0.14) * brightness;
      colors[i * 3 + 2] = (warm ? 0.78 : 0.92 + starRng() * 0.08) * brightness;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    this.starsMat = new THREE.PointsMaterial({
      size: 2.1,
      sizeAttenuation: false,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    this.stars = new THREE.Points(starGeo, this.starsMat);
    this.stars.name = 'stars';
    this.stars.frustumCulled = false;
    this.stars.visible = false;
    scene.add(this.stars);

    // Sun / moon directional light with a tight player-following shadow box.
    this.sunLight = new THREE.DirectionalLight(0xfff2dc, 2.8);
    this.sunLight.position.set(120, 280, 90);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    const shadowCam = this.sunLight.shadow.camera;
    shadowCam.left = -SHADOW_EXTENT;
    shadowCam.right = SHADOW_EXTENT;
    shadowCam.top = SHADOW_EXTENT;
    shadowCam.bottom = -SHADOW_EXTENT;
    shadowCam.near = 1;
    shadowCam.far = SHADOW_FAR;
    shadowCam.updateProjectionMatrix();
    this.sunLight.shadow.bias = -0.00025;
    this.sunLight.shadow.normalBias = 0.03;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    this.hemi = new THREE.HemisphereLight(0xbcd8ff, 0x4a3b2a, 0.95);
    scene.add(this.hemi);

    this.fog = new THREE.Fog(0xbcd8ee, 250, 2600);
    scene.fog = this.fog;
    this.background.copy(this.fog.color);
    scene.background = this.background;

    this.apply(this.timeOfDay, this.playerPos);
  }

  /** Jump to an hour (0..24, wraps) and apply lighting immediately. */
  setTime(hours: number): void {
    if (!Number.isFinite(hours)) return;
    this.timeOfDay = ((hours % 24) + 24) % 24;
    this.apply(this.timeOfDay, this.playerPos);
  }

  /** Real seconds per in-game day. 0 freezes the cycle. */
  setDayLength(seconds: number): void {
    this.dayLength = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  }

  update(dt: number, playerPos: THREE.Vector3): void {
    if (dt > 0 && this.dayLength > 0) {
      this.timeOfDay = (this.timeOfDay + (dt / this.dayLength) * 24) % 24;
    }
    this.apply(this.timeOfDay, playerPos);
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
    this.sunIntensity = a.sunIntensity + (b.sunIntensity - a.sunIntensity) * f;
    this.hemiIntensity = a.hemiIntensity + (b.hemiIntensity - a.hemiIntensity) * f;
    this.glow = a.glow + (b.glow - a.glow) * f;
  }

  private apply(t: number, playerPos: THREE.Vector3): void {
    this.playerPos.copy(playerPos);

    // Sun path: 06:00 east horizon, 12:00 high, 18:00 west horizon, 00:00 under.
    const angle = ((t - 6) / 24) * TAU;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    this.sunDir.set(cosA * 0.94, sinA, cosA * 0.34 + 0.16).normalize();
    this.moonDir
      .set(-this.sunDir.x + 0.16, -this.sunDir.y, -this.sunDir.z - 0.1)
      .normalize();

    const sunY = this.sunDir.y;
    const sunFactor = smoothstep(-0.06, 0.04, sunY);
    const nightFactor = smoothstep(0.0, -0.2, sunY);
    const sunVis = smoothstep(-0.1, 0.01, sunY);

    this.samplePalette(t);

    // Sky dome.
    const uniforms = this.skyMat.uniforms;
    uniforms.uSunGlow.value = this.glow * (0.3 + 0.7 * sunVis);
    uniforms.uSunVis.value = sunVis;
    uniforms.uMoonVis.value = nightFactor;

    // Directional light: sun by day, moon by night, fading through the swap.
    const useMoon = sunY < -0.05;
    const source = useMoon ? this.moonDir : this.sunDir;
    this.lightDir.copy(source);
    if (this.lightDir.y < 0.09) {
      this.lightDir.y = 0.09;
      this.lightDir.normalize();
    }
    this.sunLight.position.copy(this.playerPos).addScaledVector(this.lightDir, SUN_DISTANCE);
    this.sunLight.target.position.copy(this.playerPos);
    this.sunLight.target.updateMatrixWorld();

    if (useMoon) {
      this.sunLight.color.setHex(0x9db6ff);
      this.sunLight.intensity = 1.15 * nightFactor;
    } else {
      this.sunLight.color.copy(this.sunColor);
      this.sunLight.intensity = this.sunIntensity * sunFactor;
    }

    // Ambient fill.
    this.hemi.color.copy(this.hemiSky);
    this.hemi.groundColor.copy(this.hemiGround);
    this.hemi.intensity = this.hemiIntensity;

    // Fog + backdrop follow the horizon.
    this.fog.color.copy(this.fogColor);
    this.fog.near = 250 - 40 * nightFactor;
    this.fog.far = 2600 - 420 * nightFactor;
    this.background.copy(this.horizon);

    // Stars + dome ride along with the player.
    this.starsMat.opacity = nightFactor * 0.9;
    this.stars.visible = nightFactor > 0.02;
    this.stars.rotation.y = (t / 24) * TAU * 0.25;
    this.stars.position.copy(this.playerPos);
    this.skyMesh.position.copy(this.playerPos);
  }
}
