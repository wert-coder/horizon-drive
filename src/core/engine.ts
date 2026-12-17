import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

/**
 * Renderer, camera, post-processing and the main RAF loop.
 * Systems subscribe with `onFrame`; the loop runs them, then renders.
 */
export class Engine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;

  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private frameCbs: ((dt: number) => void)[] = [];
  private last = performance.now();
  private quality: 'low' | 'high' = 'high';

  /* Adaptive resolution (high quality only): step the pixel ratio down when
   * the GPU cannot hold a smooth frame rate, so driving stays fluid. */
  private static readonly SCALES = [1, 0.85, 0.75] as const;
  private pixelRatio = 1;
  private frameTimeSum = 0;
  private frameSamples = 0;
  private adaptCooldown = 2;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    /* Start at native CSS pixels (crisp, fast to first frame); the adaptive
     * step-down below only kicks in if the GPU cannot hold a smooth rate. */
    this.pixelRatio = 1;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(innerWidth, innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 7000);
    this.camera.position.set(0, 12, -24);

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(
      new THREE.Vector2(innerWidth, innerHeight),
      0.32,
      0.55,
      0.82,
    );
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.scene.environment = this.buildEnvironment();
    this.scene.environmentIntensity = 0.85;

    addEventListener('resize', () => this.resize());
  }

  /**
   * Procedural studio-sky IBL: gradient dome plus warm sun, cool sky fill
   * and a low rim panel. Without this, metallic paint and chrome read black.
   */
  private buildEnvironment(): THREE.Texture {
    const env = new THREE.Scene();
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(60, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {},
        vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `
          varying vec3 vDir;
          void main(){
            float h = normalize(vDir).y;
            vec3 zenith = vec3(0.20, 0.38, 0.72);
            vec3 horizon = vec3(0.86, 0.90, 0.95);
            vec3 ground = vec3(0.12, 0.11, 0.09);
            vec3 col = mix(horizon, zenith, pow(smoothstep(0.0, 0.9, max(h, 0.0)), 0.7));
            col = mix(ground, col, smoothstep(-0.18, 0.04, h));
            gl_FragColor = vec4(col, 1.0);
          }`,
      }),
    );
    env.add(dome);

    const panel = (color: number, w: number, h: number, pos: [number, number, number]) => {
      const mat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
      mat.color.multiplyScalar(1);
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
      mesh.position.set(pos[0], pos[1], pos[2]);
      mesh.lookAt(0, 0, 0);
      env.add(mesh);
      return mat;
    };
    // Sun: hot warm disc for crisp clearcoat highlights.
    const sun = panel(0xffffff, 9, 9, [26, 34, 22]);
    sun.color.setRGB(14, 11.5, 8.5);
    // Cool sky fill overhead-front.
    const fill = panel(0xffffff, 34, 22, [-30, 26, 18]);
    fill.color.setRGB(0.75, 0.92, 1.35);
    // Warm low rim behind the car.
    const rim = panel(0xffffff, 30, 9, [6, 9, -46]);
    rim.color.setRGB(2.4, 1.75, 1.15);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const target = pmrem.fromScene(env, 0.035);
    pmrem.dispose();
    dome.geometry.dispose();
    (dome.material as THREE.Material).dispose();
    for (const m of [sun, fill, rim]) m.dispose();
    return target.texture;
  }

  /** Scale image-based lighting for night / dusk (1 = bright day). */
  setEnvironmentIntensity(value: number): void {
    this.scene.environmentIntensity = Math.max(0, value);
  }

  onFrame(cb: (dt: number) => void): void {
    this.frameCbs.push(cb);
  }

  start(): void {
    this.last = performance.now();
    const loop = (): void => {
      requestAnimationFrame(loop);
      const now = performance.now();
      const dt = Math.min((now - this.last) / 1000, 0.05);
      this.last = now;
      for (const cb of this.frameCbs) cb(dt);
      this.render();
      this.adapt(dt);
    };
    requestAnimationFrame(loop);
  }

  /**
   * If high-quality rendering stays under ~48 fps for a short window, lower
   * the render resolution one step at a time (1 → 0.85 → 0.75). Never
   * oscillates back up within a session; switching quality resets it.
   */
  private adapt(dt: number): void {
    if (this.quality !== 'high') return;
    if (dt > 0.2) return; // ignore tab-switch / shader-compile hitches
    this.frameTimeSum += dt;
    this.frameSamples++;
    this.adaptCooldown -= dt;
    if (this.frameSamples < 45 || this.frameTimeSum < 1.5) return;
    const fps = this.frameSamples / this.frameTimeSum;
    this.frameTimeSum = 0;
    this.frameSamples = 0;
    if (this.adaptCooldown > 0) return;
    if (fps >= 48) return;
    const next = Engine.SCALES.find((s) => s < this.pixelRatio - 0.001);
    if (next === undefined) return;
    this.pixelRatio = next;
    this.renderer.setPixelRatio(next);
    this.composer.setPixelRatio(next);
    this.resize();
    this.adaptCooldown = 4;
  }

  render(): void {
    if (this.quality === 'high') {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  setQuality(quality: 'low' | 'high'): void {
    if (this.quality === quality) return;
    this.quality = quality;
    const pr = 1;
    this.pixelRatio = pr;
    this.frameTimeSum = 0;
    this.frameSamples = 0;
    this.adaptCooldown = 2;
    this.renderer.setPixelRatio(pr);
    this.composer.setPixelRatio(pr);
    this.resize();
  }

  /** Current adaptive render scale (1 = native CSS pixels; 0.85 / 0.75 when stepping down). */
  getRenderScale(): number {
    return this.pixelRatio;
  }

  resize(): void {
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(innerWidth, innerHeight);
    this.composer.setSize(innerWidth, innerHeight);
  }
}
