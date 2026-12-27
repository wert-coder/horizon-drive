import * as THREE from 'three';

/**
 * Speed wind: memory-less camera-space wind ribbons that stream past the
 * edges of the view and stretch with speed/boost.
 *
 * Each of the 64 ribbons is a soft tapered quad: a bright, rounded head
 * (nearest the camera) that fades into a long sweeping feather tail, with a
 * three-layer cross-section (hot core + soft body + wide halo) computed in
 * the shader. Per-streak variation in lateral offset, depth, travel speed,
 * width, tail length, sideways sweep and seed keeps the field organic and
 * airy instead of reading as hard line strokes.
 *
 * Ribbons live in camera space (so they match chase / far / hood cameras),
 * wrap in a bounded volume behind the near plane and are allocation-free per
 * frame. A radial mask keeps the centre of the screen (and the vanishing
 * point) clear, depth fading softens far/very near ribbons, and ribbons
 * depth-test against the world so the car and scenery occlude them naturally.
 */

const STREAK_COUNT = 64;
const DEPTH = 44;
const NEAR_Z = -1.6;
const SPAWN_X = 19;
const SPAWN_Y = 11;
const MIN_SPEED = 26;
const MAX_OPACITY = 0.46;

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export interface WindState {
  opacity: number;
  length: number;
  streaks: number;
  active: boolean;
  speedKph: number;
  /** True while streaks are muted (first-person driver view). */
  suppressed: boolean;
}

export class SpeedWind {
  readonly group = new THREE.Group();

  private readonly mesh: THREE.Mesh;
  private readonly geo: THREE.BufferGeometry;
  private readonly pos: THREE.BufferAttribute;
  private readonly material: THREE.ShaderMaterial;
  private readonly tint: THREE.Color;
  private readonly camera: THREE.PerspectiveCamera;

  private readonly sx = new Float32Array(STREAK_COUNT);
  private readonly sy = new Float32Array(STREAK_COUNT);
  private readonly sz = new Float32Array(STREAK_COUNT);
  private readonly sv = new Float32Array(STREAK_COUNT);
  private readonly sw = new Float32Array(STREAK_COUNT);
  private readonly sr = new Float32Array(STREAK_COUNT);
  private readonly sk = new Float32Array(STREAK_COUNT);

  private randState = 0x7f4a7c15;
  private opacity = 0;
  private length = 1.8;
  private active = false;
  private speedKph = 0;
  private refKph = 175;
  private suppressed = false;

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.camera = camera;
    this.group.name = 'speed-wind';
    const vertCount = STREAK_COUNT * 6;
    const positions = new Float32Array(vertCount * 3);
    const shapes = new Float32Array(vertCount * 2);
    const seeds = new Float32Array(vertCount);
    // Quad vertex order: tail-left, tail-right, head-right,
    // tail-left, head-right, head-left.
    const sides = [-1, 1, 1, -1, 1, -1];
    const along = [0, 0, 1, 0, 1, 1];
    for (let i = 0; i < STREAK_COUNT; i++) {
      this.sr[i] = this.rand();
      for (let k = 0; k < 6; k++) {
        const v = i * 6 + k;
        shapes[v * 2] = sides[k];
        shapes[v * 2 + 1] = along[k];
        seeds[v] = this.sr[i];
      }
      this.resetStreak(i, true);
    }

    this.geo = new THREE.BufferGeometry();
    this.pos = new THREE.BufferAttribute(positions, 3);
    this.pos.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', this.pos);
    this.geo.setAttribute('aShape', new THREE.BufferAttribute(shapes, 2));
    this.geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, -22), 80);

    this.tint = new THREE.Color(0.86, 0.94, 1.0);
    this.material = new THREE.ShaderMaterial({
      name: 'speed-wind',
      uniforms: {
        uOpacity: { value: 0 },
        uAspect: { value: camera.aspect > 0 ? camera.aspect : 1.78 },
        uTint: { value: this.tint },
      },
      vertexShader: /* glsl */ `
        attribute vec2 aShape;
        attribute float aSeed;
        varying vec2 vNdc;
        varying vec2 vShape;
        varying float vSeed;
        varying float vDepth;
        void main() {
          vShape = aShape;
          vSeed = aSeed;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vDepth = max(0.001, -mv.z);
          gl_Position = projectionMatrix * mv;
          vNdc = gl_Position.xy / max(gl_Position.w, 1e-4);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        uniform float uAspect;
        uniform vec3 uTint;
        varying vec2 vNdc;
        varying vec2 vShape;
        varying float vSeed;
        varying float vDepth;
        void main() {
          // Cross-section: hot core + soft body + wide feathered halo.
          float side = clamp(abs(vShape.x), 0.0, 1.0);
          float edge = 1.0 - smoothstep(0.0, 1.0, side);
          float core = pow(edge, 3.2);
          float body = pow(edge, 1.6) * 0.55;
          float halo = pow(edge, 0.9) * 0.16;
          float cross = core + body + halo;

          // Long feather tail toward t = 0, rounded bright head near t = 1.
          float t = clamp(vShape.y, 0.0, 1.0);
          float tail = smoothstep(0.0, 0.82, t);
          float nose = 1.0 - smoothstep(0.88, 1.0, t);
          float along = pow(tail, 1.35) * nose;
          float headGlow = exp(-pow((t - 0.84) / 0.07, 2.0)) * 0.3 * nose;
          along += headGlow;

          // Keep the view centre / vanishing point clear.
          float r = length(vec2(vNdc.x * uAspect, vNdc.y));
          float radial = smoothstep(0.2, 0.54, r);

          // Fade in just before the near plane and soften distant ribbons.
          float depthFade =
            smoothstep(0.8, 2.3, vDepth) *
            (1.0 - 0.55 * smoothstep(8.0, 44.0, vDepth));

          float bright = 0.62 + 0.5 * vSeed;
          vec3 ribbonTint = mix(
            vec3(0.78, 0.9, 1.0),
            vec3(1.0, 0.95, 0.86),
            vSeed * 0.42
          );
          float a = cross * along * radial * depthFade * bright * uOpacity * 1.7;
          gl_FragColor = vec4(ribbonTint * uTint * a, 1.0);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
    });
    this.material.name = 'speed-wind';

    this.mesh = new THREE.Mesh(this.geo, this.material);
    this.mesh.name = 'speed-wind-streaks';
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 6;
    this.mesh.visible = false;
    this.group.add(this.mesh);

    // Keep the camera in the render graph so its camera-space child renders.
    if (!camera.parent) scene.add(camera);
    camera.add(this.group);
  }

  /** Reference top speed (km/h) of the active vehicle, from its spec. */
  setReference(kph: number): void {
    if (Number.isFinite(kph) && kph >= 60) this.refKph = kph;
  }

  /**
   * Mute the ribbons (first-person driver view: the camera is inside the car,
   * so wind rushing past the windshield would read as an overlay and cause
   * motion discomfort). Clearing the mute snaps the opacity back to zero.
   */
  setSuppressed(suppressed: boolean): void {
    const on = suppressed === true;
    if (on && !this.suppressed) {
      this.opacity = 0;
      this.active = false;
      this.mesh.visible = false;
      this.material.uniforms.uOpacity.value = 0;
    }
    this.suppressed = on;
  }

  /** Advance and redraw the ribbons. `dt` is clamped for tab-switch safety. */
  update(dt: number, speedKph: number, boosting: boolean): void {
    const step = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.05);
    const sp = Math.max(0, Number.isFinite(speedKph) ? speedKph : 0);
    this.speedKph = sp;
    const ref = this.refKph;
    const over = Math.max(0, sp - MIN_SPEED);
    const speedNorm = clamp(over / (ref * 0.68), 0, 1) * (boosting ? 1.22 : 1);
    const targetOpacity = this.suppressed
      ? 0
      : clamp(over / (ref * 0.6), 0, 1) * MAX_OPACITY * (boosting ? 1.18 : 1);

    const k = 1 - Math.exp(-5.5 * step);
    this.opacity += (targetOpacity - this.opacity) * k;
    const targetLen = speedNorm > 0 ? lerp(1.8, 8.6, clamp(speedNorm, 0, 1)) : 1.8;
    this.length += (targetLen - this.length) * k;

    const active = !this.suppressed && this.opacity > 0.008 && speedNorm > 0.01;
    this.active = active;
    this.mesh.visible = active;
    this.material.uniforms.uOpacity.value = this.opacity;
    this.material.uniforms.uAspect.value =
      this.camera.aspect > 0 ? this.camera.aspect : 1.78;
    if (!active) return;

    // Cool white wind normally; warm edge during boost.
    const tr = boosting ? 1.0 : 0.86;
    const tg = boosting ? 0.9 : 0.94;
    const tb = boosting ? 0.78 : 1.0;
    const c = this.tint;
    c.r += (tr - c.r) * k;
    c.g += (tg - c.g) * k;
    c.b += (tb - c.b) * k;

    const move = (sp / 3.6) * step;
    const arr = this.pos.array as Float32Array;
    for (let i = 0; i < STREAK_COUNT; i++) {
      let z = this.sz[i] + move * this.sv[i];
      if (z > NEAR_Z) {
        z -= DEPTH;
        this.resetStreak(i, false, z);
      }
      this.sz[i] = z;
      const x = this.sx[i];
      const y = this.sy[i];
      const r = Math.hypot(x, y);
      const px = r > 1e-4 ? -y / r : 1;
      const py = r > 1e-4 ? x / r : 0;
      const depthNear = Math.max(0.5, -z);
      const lenWorld = this.length * (0.55 + 0.75 * this.sr[i]) * this.sv[i];
      const zFar = z - lenWorld;
      const depthFar = Math.max(0.5, -zFar);
      // Sideways sweep: most wisps curve a little off the pure radial line.
      const sweep = this.sk[i] * lenWorld * 0.13;
      const tx = x + px * sweep;
      const ty = y + py * sweep;
      const halfW = this.sw[i] * 0.5;
      const wN = depthNear * halfW;
      const wF = depthFar * halfW * 0.34;
      const o = i * 18;
      // tail-left
      arr[o] = tx + px * wF;
      arr[o + 1] = ty + py * wF;
      arr[o + 2] = zFar;
      // tail-right
      arr[o + 3] = tx - px * wF;
      arr[o + 4] = ty - py * wF;
      arr[o + 5] = zFar;
      // head-right
      arr[o + 6] = x - px * wN;
      arr[o + 7] = y - py * wN;
      arr[o + 8] = z;
      // tail-left
      arr[o + 9] = tx + px * wF;
      arr[o + 10] = ty + py * wF;
      arr[o + 11] = zFar;
      // head-right
      arr[o + 12] = x - px * wN;
      arr[o + 13] = y - py * wN;
      arr[o + 14] = z;
      // head-left
      arr[o + 15] = x + px * wN;
      arr[o + 16] = y + py * wN;
      arr[o + 17] = z;
    }
    this.pos.needsUpdate = true;
  }

  getState(): WindState {
    return {
      opacity: Math.round(this.opacity * 1000) / 1000,
      length: Math.round(this.length * 100) / 100,
      streaks: STREAK_COUNT,
      active: this.active,
      speedKph: Math.round(this.speedKph),
      suppressed: this.suppressed,
    };
  }

  dispose(): void {
    this.group.removeFromParent();
    this.geo.dispose();
    this.material.dispose();
  }

  private resetStreak(i: number, initial: boolean, z = 0): void {
    // Annulus spawn: no ribbon starts on the vanishing point, and broad
    // lateral offsets keep ribbons distributed across the whole depth range.
    const r = 0.3 + Math.sqrt(this.rand()) * 0.72;
    const a = this.rand() * Math.PI * 2;
    this.sx[i] = Math.cos(a) * r * SPAWN_X;
    this.sy[i] = Math.sin(a) * r * SPAWN_Y;
    this.sv[i] = 0.72 + this.rand() * 0.66;
    this.sw[i] = 0.01 + Math.pow(this.rand(), 1.6) * 0.034;
    this.sk[i] = this.rand() * 2 - 1;
    this.sz[i] = initial ? NEAR_Z - this.rand() * DEPTH : z;
  }

  private rand(): number {
    this.randState = (Math.imul(this.randState, 1664525) + 1013904223) >>> 0;
    return this.randState / 4294967296;
  }
}
