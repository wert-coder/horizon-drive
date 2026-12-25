import * as THREE from 'three';

/**
 * Speed wind: memory-less camera-space wind streaks that stream past the
 * edges of the view and stretch with speed/boost. Lines live in camera space
 * (so they automatically match the chase / far / hood camera), wrap in a
 * bounded volume behind the near plane and are allocation-free per frame.
 *
 * A radial shader mask keeps the effect out of the middle of the screen: the
 * streaks read as air rushing past the car instead of an overlay converging
 * on the vanishing point. Spawn points also sit in an annulus for the same
 * reason.
 */

const STREAK_COUNT = 64;
const DEPTH = 46;
const NEAR_Z = -1.4;
/** Angular half-width of each streak: constant screen-space thickness. */
const WIDTH_ANGLE = 0.0016;
const MIN_SPEED = 26;
const MAX_OPACITY = 0.32;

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

  private randState = 0x7f4a7c15;
  private opacity = 0;
  private length = 1.6;
  private active = false;
  private speedKph = 0;
  private refKph = 175;
  private suppressed = false;

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.camera = camera;
    this.group.name = 'speed-wind';
    const vertCount = STREAK_COUNT * 6;
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    for (let i = 0; i < STREAK_COUNT; i++) {
      const o = i * 18;
      // Per streak: near-left, near-right, far-right, near-left, far-right,
      // far-left. Near vertices are bright; the tail fades to black for an
      // additive comet tail.
      const near = [o, o + 3, o + 9];
      const far = [o + 6, o + 12, o + 15];
      for (const v of near) {
        colors[v] = 0.95;
        colors[v + 1] = 0.96;
        colors[v + 2] = 1.0;
      }
      for (const v of far) {
        colors[v] = 0.0;
        colors[v + 1] = 0.0;
        colors[v + 2] = 0.0;
      }
    }
    this.geo = new THREE.BufferGeometry();
    this.pos = new THREE.BufferAttribute(positions, 3);
    this.pos.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', this.pos);
    this.geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, -24), 60);

    this.tint = new THREE.Color(0.82, 0.92, 1.0);
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 0 },
        uAspect: { value: camera.aspect > 0 ? camera.aspect : 1.78 },
        uTint: { value: this.tint },
      },
      vertexShader: /* glsl */ `
        attribute vec3 color;
        varying vec3 vColor;
        varying vec2 vNdc;
        void main() {
          vColor = color;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          vNdc = gl_Position.xy / gl_Position.w;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        uniform float uAspect;
        uniform vec3 uTint;
        varying vec3 vColor;
        varying vec2 vNdc;
        void main() {
          float r = length(vec2(vNdc.x * uAspect, vNdc.y));
          float mask = smoothstep(0.34, 0.62, r);
          vec3 c = vColor * uTint * uOpacity * mask;
          gl_FragColor = vec4(c, 1.0);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
    });
    this.material.name = 'speed-wind';

    this.mesh = new THREE.Mesh(this.geo, this.material);
    this.mesh.name = 'speed-wind-streaks';
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 900;
    this.mesh.visible = false;
    this.group.add(this.mesh);

    for (let i = 0; i < STREAK_COUNT; i++) this.resetStreak(i, true);
    // Keep the camera in the render graph so its camera-space child renders.
    if (!camera.parent) scene.add(camera);
    camera.add(this.group);
  }

  /** Reference top speed (km/h) of the active vehicle, from its spec. */
  setReference(kph: number): void {
    if (Number.isFinite(kph) && kph >= 60) this.refKph = kph;
  }

  /**
   * Mute the streaks (first-person driver view: the camera is inside the car,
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

  /** Advance and redraw the streaks. `dt` is clamped for tab-switch safety. */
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
    const targetLen = speedNorm > 0 ? lerp(1.6, 7.2, clamp(speedNorm, 0, 1)) : 1.6;
    this.length += (targetLen - this.length) * k;

    const active = !this.suppressed && this.opacity > 0.008 && speedNorm > 0.01;
    this.active = active;
    this.mesh.visible = active;
    this.material.uniforms.uOpacity.value = this.opacity;
    this.material.uniforms.uAspect.value =
      this.camera.aspect > 0 ? this.camera.aspect : 1.78;
    if (!active) return;

    // Cool white wind normally; warm edge during boost.
    const tr = boosting ? 1.0 : 0.82;
    const tg = boosting ? 0.9 : 0.92;
    const tb = boosting ? 0.76 : 1.0;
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
      const px = -y / r;
      const py = x / r;
      const depthNear = Math.max(0.8, -z);
      const zFar = z - this.length * this.sv[i];
      const depthFar = Math.max(0.8, -zFar);
      const wN = depthNear * WIDTH_ANGLE;
      const wF = depthFar * WIDTH_ANGLE;
      const o = i * 18;
      const nlx = x + px * wN;
      const nly = y + py * wN;
      const nrx = x - px * wN;
      const nry = y - py * wN;
      const flx = x + px * wF;
      const fly = y + py * wF;
      const frx = x - px * wF;
      const fry = y - py * wF;
      // near-left
      arr[o] = nlx;
      arr[o + 1] = nly;
      arr[o + 2] = z;
      // near-right
      arr[o + 3] = nrx;
      arr[o + 4] = nry;
      arr[o + 5] = z;
      // far-right
      arr[o + 6] = frx;
      arr[o + 7] = fry;
      arr[o + 8] = zFar;
      // near-left
      arr[o + 9] = nlx;
      arr[o + 10] = nly;
      arr[o + 11] = z;
      // far-right
      arr[o + 12] = frx;
      arr[o + 13] = fry;
      arr[o + 14] = zFar;
      // far-left
      arr[o + 15] = flx;
      arr[o + 16] = fly;
      arr[o + 17] = zFar;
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
    // Annulus spawn: no streak is born on the vanishing point, so the mask
    // never has to hide a bright head in the middle of the view.
    const r = 0.42 + Math.sqrt(this.rand()) * 0.58;
    const a = this.rand() * Math.PI * 2;
    this.sx[i] = Math.cos(a) * r * 13.5;
    this.sy[i] = Math.sin(a) * r * 8.2;
    this.sv[i] = 0.72 + this.rand() * 0.66;
    this.sz[i] = initial ? NEAR_Z - this.rand() * DEPTH : z;
  }

  private rand(): number {
    this.randState = (Math.imul(this.randState, 1664525) + 1013904223) >>> 0;
    return this.randState / 4294967296;
  }
}
