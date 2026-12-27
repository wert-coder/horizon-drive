import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { SpeedBlurPass } from '../fx/speed-blur-pass';

/**
 * Speed-blur tuning: the depth-aware background motion-blur pass reprojects
 * every pixel through the previous frame's camera to get real camera-motion
 * flow (roadside geometry streaks, distant geometry and the car stay sharp).
 */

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
  private speedFx: SpeedBlurPass;
  private speedFxStrength = 0;
  private readonly prevViewProj = new THREE.Matrix4();
  private readonly curViewProj = new THREE.Matrix4();
  private readonly invViewProj = new THREE.Matrix4();
  private readonly prevCamPos = new THREE.Vector3();
  private hasPrevView = false;
  private readonly carMask = {
    enabled: false,
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    halfLength: 0,
    halfWidth: 0,
    height: 0,
  };
  private readonly maskClip = new THREE.Vector4();
  private frameCbs: ((dt: number) => void)[] = [];
  private last = performance.now();
  private quality: 'low' | 'high' = 'high';

  /* Dedicated garage showroom (W19b): a separate scene/camera/lighting rig
   * that reuses the main PMREM environment and renders instead of the game
   * world while a garage view is open — the paused game scene is untouched. */
  private readonly showroomScene = new THREE.Scene();
  private readonly showroomCamera: THREE.PerspectiveCamera;
  private readonly showroomTurntable = new THREE.Group();
  private readonly showroomLights: THREE.Object3D[] = [];
  private showroomActive = false;
  private showroomAngle = 0;
  private showroomRect: { cx: number; cy: number; w: number; h: number } | null = null;
  private static readonly SHOWROOM_BASE_ANGLE = 0.55;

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
    /* Manual reset so `renderer.info` accumulates every composer pass of the
       frame (used by perf QA and the adaptive scaler). */
    this.renderer.info.autoReset = false;

    this.camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 7000);
    this.camera.position.set(0, 12, -24);

    /* Composer targets with depth textures: the depth-aware speed pass
     * reconstructs world positions from the read buffer's depth. RenderPass
     * writes the scene into the current read buffer, so both ping-pong
     * targets need a depth texture, and each must be a fresh DepthTexture:
     * EffectComposer clones the first target, and RenderTarget.copy() clones
     * the DepthTexture while sharing its Source, which aliases the same GL
     * texture and triggers a framebuffer/texture feedback loop when the
     * speed pass samples one buffer's depth while rendering into the other. */
    const rtWidth = Math.max(1, Math.round(innerWidth * this.pixelRatio));
    const rtHeight = Math.max(1, Math.round(innerHeight * this.pixelRatio));
    const target = new THREE.WebGLRenderTarget(rtWidth, rtHeight, {
      type: THREE.HalfFloatType,
    });
    target.texture.name = 'EffectComposer.rt1';
    this.composer = new EffectComposer(this.renderer, target);
    this.composer.renderTarget1.depthTexture = new THREE.DepthTexture(rtWidth, rtHeight);
    this.composer.renderTarget2.depthTexture = new THREE.DepthTexture(rtWidth, rtHeight);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(
      new THREE.Vector2(innerWidth, innerHeight),
      0.32,
      0.55,
      0.82,
    );
    this.composer.addPass(this.bloom);
    this.speedFx = new SpeedBlurPass();
    this.composer.addPass(this.speedFx);
    this.composer.addPass(new OutputPass());

    this.scene.environment = this.buildEnvironment();
    this.scene.environmentIntensity = 0.85;

    this.showroomCamera = new THREE.PerspectiveCamera(30, innerWidth / innerHeight, 0.1, 120);
    this.showroomCamera.position.set(5.4, 2.35, 6.6);
    this.showroomCamera.lookAt(0, 0.62, 0);
    this.buildShowroom();

    addEventListener('resize', () => this.resize());
  }

  /** Build the garage studio once: dark floor, gradient backdrop, key lights. */
  private buildShowroom(): void {
    const scene = this.showroomScene;
    scene.background = new THREE.Color(0x05070c);
    scene.environment = this.scene.environment;
    scene.environmentIntensity = 1.0;

    // Backdrop dome (cheap gradient shader; no textures or network assets).
    const domeMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {},
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        varying vec3 vDir;
        void main(){
          vec3 d = normalize(vDir);
          float h = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
          vec3 low = vec3(0.012, 0.018, 0.032);
          vec3 mid = vec3(0.035, 0.06, 0.105);
          vec3 high = vec3(0.015, 0.025, 0.048);
          vec3 col = mix(low, mid, smoothstep(0.28, 0.52, h));
          col = mix(col, high, smoothstep(0.55, 0.95, h));
          float glow = pow(max(0.0, 1.0 - abs(d.y + 0.02) * 4.5), 3.0);
          float side = smoothstep(-0.2, 0.9, dot(normalize(d.xz + vec2(1e-4)), normalize(vec2(-0.55, -1.0))));
          col += vec3(0.24, 0.075, 0.02) * glow * side;
          col += vec3(0.01, 0.045, 0.07) * glow * (1.0 - side);
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(42, 24, 12), domeMat);
    dome.name = 'showroom-dome';
    dome.renderOrder = -2;
    scene.add(dome);

    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x0c1017,
      roughness: 0.36,
      metalness: 0.55,
      envMapIntensity: 0.7,
    });
    const floor = new THREE.Mesh(new THREE.CircleGeometry(15, 48), floorMat);
    floor.name = 'showroom-floor';
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.012;
    floor.receiveShadow = true;
    scene.add(floor);

    // Turntable plinth + accent rings.
    this.showroomTurntable.name = 'showroom-turntable';
    this.showroomTurntable.position.y = 0.012;
    scene.add(this.showroomTurntable);

    const plinthMat = new THREE.MeshStandardMaterial({
      color: 0x151a22,
      roughness: 0.32,
      metalness: 0.72,
      envMapIntensity: 0.8,
    });
    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(3.35, 3.45, 0.08, 64), plinthMat);
    plinth.position.y = -0.05;
    plinth.receiveShadow = true;
    this.showroomTurntable.add(plinth);

    const ringWarm = new THREE.Mesh(
      new THREE.TorusGeometry(3.42, 0.022, 6, 96),
      new THREE.MeshBasicMaterial({ color: 0xff6a3d, toneMapped: false }),
    );
    ringWarm.rotation.x = Math.PI / 2;
    ringWarm.position.y = 0.002;
    this.showroomTurntable.add(ringWarm);

    const ringCool = new THREE.Mesh(
      new THREE.TorusGeometry(4.9, 0.012, 6, 96),
      new THREE.MeshBasicMaterial({ color: 0x4dd8ff, transparent: true, opacity: 0.45, toneMapped: false }),
    );
    ringCool.rotation.x = Math.PI / 2;
    ringCool.position.y = -0.006;
    scene.add(ringCool);

    // Lights: cool hemisphere + warm key (shadows) + cool fill + warm rim.
    const hemi = new THREE.HemisphereLight(0xb9d2ff, 0x17110c, 1.15);
    scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff0dc, 2.5);
    key.position.set(5.2, 7.6, 5.4);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 24;
    key.shadow.camera.left = -5;
    key.shadow.camera.right = 5;
    key.shadow.camera.top = 5;
    key.shadow.camera.bottom = -5;
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.02;
    scene.add(key);
    scene.add(key.target);

    const fill = new THREE.DirectionalLight(0x6fb4ff, 1.05);
    fill.position.set(-6, 3.4, 3.6);
    scene.add(fill);

    const rim = new THREE.PointLight(0xff7a3d, 38, 24, 1.9);
    rim.position.set(-2.8, 2.4, -5.6);
    scene.add(rim);

    this.showroomLights.push(hemi, key, fill, rim);
  }

  /** Attach preview car groups here (children rotate on the turntable). */
  get showroomRoot(): THREE.Group {
    return this.showroomTurntable;
  }

  /** Toggle rendering between the game world and the garage showroom. */
  setShowroomActive(active: boolean): void {
    const next = active === true;
    if (next === this.showroomActive) return;
    this.showroomActive = next;
    if (next) this.applyShowroomProjection();
  }

  isShowroomActive(): boolean {
    return this.showroomActive;
  }

  /** Advance the showroom turntable (call once per frame while title/paused). */
  advanceShowroom(dt: number): void {
    if (!this.showroomActive) return;
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.05) : 0;
    this.showroomAngle = (this.showroomAngle + step * 0.32) % (Math.PI * 2);
    this.showroomTurntable.rotation.y = Engine.SHOWROOM_BASE_ANGLE + this.showroomAngle;
  }

  /**
   * Position/fit the showroom camera for a visible stage rectangle (CSS px):
   * the turntable stays centered inside that rect so the garage card never
   * covers the car. Pass null for full-viewport framing.
   */
  setShowroomRect(rect: { x: number; y: number; width: number; height: number } | null): void {
    if (!rect || !(rect.width > 1) || !(rect.height > 1)) {
      this.showroomRect = null;
    } else {
      this.showroomRect = {
        cx: rect.x + rect.width * 0.5,
        cy: rect.y + rect.height * 0.5,
        w: rect.width,
        h: rect.height,
      };
    }
    if (this.showroomActive) this.applyShowroomProjection();
  }

  private applyShowroomProjection(): void {
    const cam = this.showroomCamera;
    const W = Math.max(1, innerWidth);
    const H = Math.max(1, innerHeight);
    cam.aspect = W / H;
    cam.clearViewOffset();
    const rect = this.showroomRect;
    if (rect) {
      /* Shift the optical center to the visible stage rect. */
      const offX = W * 0.5 - rect.cx;
      const offY = H * 0.5 - rect.cy;
      cam.setViewOffset(W, H, offX, offY, W, H);
      /* Fit the ~5 m framed car to the smaller of the rect dimensions. */
      const fit = Math.min(1, rect.w / (W * 0.56), rect.h / (H * 0.86));
      const scale = Math.max(0.32, fit);
      cam.fov = 30 / Math.max(0.55, scale);
    } else {
      cam.fov = 30;
    }
    cam.updateProjectionMatrix();
  }

  /** Pre-compile showroom materials (programs) so swaps never hitch. */
  compileShowroom(): void {
    this.renderer.compile(this.showroomScene, this.showroomCamera);
  }

  /**
   * Procedural studio-sky IBL: gradient dome plus warm sun, cool sky fill,
   * a low rim panel, an overhead softbox and a flank strip light. Without
   * this, metallic paint and chrome read black; the extra panels give the
   * clearcoat/glass something to reflect at every camera angle.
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
    // Overhead softbox: broad cool top light for roof/hood clearcoat depth.
    const top = panel(0xffffff, 26, 18, [2, 48, -6]);
    top.color.setRGB(0.95, 1.05, 1.22);
    // Tall strip light on the flank: crisp shoulder/rim highlight on metal.
    const strip = panel(0xffffff, 5, 26, [36, 14, -10]);
    strip.color.setRGB(2.5, 2.65, 3.0);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const target = pmrem.fromScene(env, 0.035);
    pmrem.dispose();
    // The temp studio scene is never drawn again: release its GPU buffers now
    // so they do not linger in renderer.info.memory.
    env.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) mesh.geometry.dispose();
    });
    (dome.material as THREE.Material).dispose();
    for (const m of [sun, fill, rim, top, strip]) m.dispose();
    return target.texture;
  }

  /**
   * Speed-driven background motion blur + vignette (high quality only).
   * `dt` smooths the ramp so lifting off or braking eases the effect out.
   */
  setSpeedFx(
    speedKph: number,
    boosting: boolean,
    dt: number,
    refKph = 260,
    cockpit = false,
  ): void {
    const ref = Number.isFinite(refKph) && refKph > 20 ? refKph : 260;
    /* Normalise against the lower of the car's rated top speed and 185 km/h
     * so slower vehicles still get a dramatic edge smear while hypercars are
     * not over-blurred at half throttle. */
    const speedRef = Math.min(ref, 185);
    const sp = Math.max(
      0,
      Math.min(1.35, (Number.isFinite(speedKph) ? speedKph : 0) / speedRef),
    );
    /* Ramp from a slow cruise to a hard background smear: the blur grows
     * faster than the speedo needle, so 180 km/h reads dramatically different
     * from 100 km/h instead of merely being 2x. */
    const ramp = Math.max(0, Math.min(1.08, (sp - 0.1) / 0.72));
    /* Inside the cockpit the blur/vignette is dialled down: the eye is close
     * to the dash and windscreen, so the exterior edge smear reads as nausea
     * rather than speed. */
    const scale = cockpit ? 0.3 : 1;
    const target = Math.min(
      1.25,
      Math.pow(ramp, 1.15) * 1.02 * scale + (boosting ? 0.14 * scale : 0),
    );
    const k = dt > 0 ? 1 - Math.exp(-6 * dt) : 1;
    this.speedFxStrength += (target - this.speedFxStrength) * k;
    this.speedFx.uniforms.uStrength.value = this.speedFxStrength;
    this.speedFx.uniforms.uVignette.value =
      0.1 + Math.min(1, this.speedFxStrength) * 0.2;
  }

  /**
   * Player car OBB pose for the speed pass car-shield mask (world position
   * of the car origin on the ground plane, heading yaw, half extents in
   * metres). Call once per frame before the engine renders; the mask keeps
   * the chase-camera car crisp while the background blurs around it.
   */
  setSpeedFxCarPose(
    x: number,
    y: number,
    z: number,
    yaw: number,
    halfLength: number,
    halfWidth: number,
    height: number,
  ): void {
    const ok =
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      Number.isFinite(z) &&
      Number.isFinite(yaw) &&
      halfLength > 0.2 &&
      halfWidth > 0.2 &&
      height > 0.2;
    this.carMask.enabled = ok;
    if (!ok) return;
    this.carMask.x = x;
    this.carMask.y = y;
    this.carMask.z = z;
    this.carMask.yaw = yaw;
    this.carMask.halfLength = halfLength;
    this.carMask.halfWidth = halfWidth;
    this.carMask.height = height;
  }

  /** Compute per-frame uniforms for the depth-aware speed pass. */
  private updateSpeedFxUniforms(): void {
    const cam = this.camera;
    cam.updateMatrixWorld();
    this.curViewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    const strength = this.speedFxStrength;
    if (!this.hasPrevView || strength < 0.002) {
      this.prevViewProj.copy(this.curViewProj);
      this.prevCamPos.setFromMatrixPosition(cam.matrixWorld);
      this.hasPrevView = true;
    } else {
      // Camera cut / teleport: restart the history instead of smearing.
      const cx = cam.matrixWorld.elements[12];
      const cy = cam.matrixWorld.elements[13];
      const cz = cam.matrixWorld.elements[14];
      const dx = cx - this.prevCamPos.x;
      const dy = cy - this.prevCamPos.y;
      const dz = cz - this.prevCamPos.z;
      if (dx * dx + dy * dy + dz * dz > 400) {
        this.prevViewProj.copy(this.curViewProj);
      }
    }
    const u = this.speedFx.uniforms;
    this.invViewProj.copy(this.curViewProj).invert();
    u.uInvViewProj.value.copy(this.invViewProj);
    u.uPrevViewProj.value.copy(this.prevViewProj);
    u.uCameraPos.value.setFromMatrixPosition(cam.matrixWorld);
    u.uCarEnable.value = 0;

    const m = this.carMask;
    if (m.enabled && strength >= 0.002) {
      const fx = Math.sin(m.yaw);
      const fz = Math.cos(m.yaw);
      const rx = Math.cos(m.yaw);
      const rz = -Math.sin(m.yaw);
      /* Hood / driver cameras sit inside the car footprint: the body is
       * rigidly attached to the lens, so widen the near fade past the hood
       * and dash instead of using the projected OBB rect (whose rear corners
       * sit behind the camera). */
      const camX = cam.matrixWorld.elements[12];
      const camY = cam.matrixWorld.elements[13];
      const camZ = cam.matrixWorld.elements[14];
      const dxc = camX - m.x;
      const dzc = camZ - m.z;
      const localF = dxc * fx + dzc * fz;
      const localR = dxc * rx + dzc * rz;
      const firstPerson =
        localF > -0.25 * m.halfLength &&
        localF < m.halfLength + 0.4 &&
        Math.abs(localR) < m.halfWidth + 0.15 &&
        camY > m.y - 0.5 &&
        camY < m.y + m.height + 0.8;
      u.uNearFade.value.set(
        firstPerson ? 2.2 : 0.6,
        firstPerson ? 3.4 : 2.4,
      );
      if (firstPerson) {
        u.uCarEnable.value = 0;
        return;
      }
      const hl = m.halfLength + 0.2;
      const hw = m.halfWidth + 0.15;
      const hh = m.height * 0.5 + 0.15;
      const cx = m.x;
      const cy = m.y + m.height * 0.5;
      const cz = m.z;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let valid = true;
      for (let i = 0; i < 8; i++) {
        const sx = (i & 1) !== 0 ? 1 : -1;
        const sy = (i & 2) !== 0 ? 1 : -1;
        const sz = (i & 4) !== 0 ? 1 : -1;
        const px = cx + rx * sx * hw + fx * sz * hl;
        const py = cy + sy * hh;
        const pz = cz + rz * sx * hw + fz * sz * hl;
        this.maskClip.set(px, py, pz, 1).applyMatrix4(this.curViewProj);
        if (this.maskClip.w <= 0.05) {
          valid = false;
          break;
        }
        const invW = 1 / this.maskClip.w;
        const ux = this.maskClip.x * invW * 0.5 + 0.5;
        const uy = this.maskClip.y * invW * 0.5 + 0.5;
        if (ux < minX) minX = ux;
        if (ux > maxX) maxX = ux;
        if (uy < minY) minY = uy;
        if (uy > maxY) maxY = uy;
      }
      if (valid) {
        const pad = 0.003;
        u.uCarRect.value.set(
          Math.max(0, minX - pad),
          Math.max(0, minY - pad),
          Math.min(1, maxX + pad),
          Math.min(1, maxY + pad),
        );
        const camP = u.uCameraPos.value;
        const ddx = cx - camP.x;
        const ddy = cy - camP.y;
        const ddz = cz - camP.z;
        const carDist = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
        u.uCarDepth.value = carDist;
        /* Wide enough that the hood-camera hood (much nearer than the car
         * centre) stays inside the shielded rect, while the chase camera
         * still only protects geometry close to the car plane. */
        u.uCarHalfDepth.value = Math.max(m.halfLength + 0.7, carDist + 0.8);
        u.uCarEnable.value = 1;
      }
    }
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
    this.renderer.info.reset();
    if (this.showroomActive) {
      this.renderer.render(this.showroomScene, this.showroomCamera);
      return;
    }
    if (this.quality === 'high') {
      this.updateSpeedFxUniforms();
      this.composer.render();
      this.prevViewProj.copy(this.curViewProj);
      this.prevCamPos.setFromMatrixPosition(this.camera.matrixWorld);
      this.hasPrevView = true;
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  /**
   * Draw calls, triangles, compiled programs and GPU resource counts from
   * the most recent frame (all composer passes; showroom when active).
   */
  getRenderInfo(): {
    calls: number;
    triangles: number;
    programs: number;
    textures: number;
    geometries: number;
  } {
    const info = this.renderer.info;
    return {
      calls: info.render.calls,
      triangles: info.render.triangles,
      programs: info.programs?.length ?? 0,
      textures: info.memory.textures,
      geometries: info.memory.geometries,
    };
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
    this.hasPrevView = false;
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
    if (this.showroomActive) this.applyShowroomProjection();
  }
}
