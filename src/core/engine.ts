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
  private showroomOrbitYaw = 0.68;
  private showroomOrbitPitch = 0.24;
  private showroomOrbitDist = 7.4;
  private showroomTargetYaw = 0.68;
  private showroomTargetPitch = 0.24;
  private showroomTargetDist = 7.4;
  private showroomUserOrbiting = false;
  private showroomIdlePause = 0;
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

  /** Build procedural concrete texture (board-formed grain, joints, tie holes). */
  private createConcreteTexture(mode: 'wall' | 'floor'): THREE.CanvasTexture {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = mode === 'wall' ? '#8c9096' : '#585d66';
    ctx.fillRect(0, 0, size, size);

    // Subtle organic concrete blotching
    for (let i = 0; i < 650; i++) {
      const x = (i * 173 + 29) % size;
      const y = (i * 311 + 57) % size;
      const r = 10 + (i % 34);
      const shade = mode === 'wall' ? 124 + ((i * 17) % 34) : 78 + ((i * 19) % 28);
      ctx.fillStyle = `rgba(${shade},${shade + 2},${shade + 5},0.065)`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Fine aggregate speckle
    for (let i = 0; i < 3600; i++) {
      const x = (i * 97 + 13) % size;
      const y = (i * 223 + 41) % size;
      const dark = i % 2 === 0;
      ctx.fillStyle = dark ? 'rgba(20,24,30,0.06)' : 'rgba(235,240,248,0.05)';
      ctx.fillRect(x, y, 2, 2);
    }

    if (mode === 'wall') {
      // Board-formed horizontal panel lines + architectural formwork tie-holes
      ctx.strokeStyle = 'rgba(30,34,40,0.28)';
      ctx.lineWidth = 2;
      for (let y = 0; y <= size; y += 128) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(size, y);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(30,34,40,0.22)';
      ctx.beginPath();
      ctx.moveTo(size * 0.5, 0);
      ctx.lineTo(size * 0.5, size);
      ctx.stroke();
      for (const tx of [64, 192, 320, 448]) {
        for (const ty of [64, 192, 320, 448]) {
          ctx.fillStyle = 'rgba(26,30,36,0.42)';
          ctx.beginPath();
          ctx.arc(tx, ty, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else {
      // Poured slab expansion joints
      ctx.strokeStyle = 'rgba(22,26,32,0.42)';
      ctx.lineWidth = 2;
      ctx.strokeRect(1, 1, size - 2, size - 2);
      ctx.strokeStyle = 'rgba(22,26,32,0.2)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(size * 0.5, 0);
      ctx.lineTo(size * 0.5, size);
      ctx.moveTo(0, size * 0.5);
      ctx.lineTo(size, size * 0.5);
      ctx.stroke();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(mode === 'wall' ? 3 : 6, mode === 'wall' ? 1.5 : 6);
    tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    return tex;
  }

  /** Soft radial ambient-occlusion contact shadow disc beneath parked vehicle. */
  private createContactShadowTexture(): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const g = ctx.createRadialGradient(size / 2, size / 2, size * 0.14, size / 2, size / 2, size * 0.5);
    g.addColorStop(0, 'rgba(6,8,12,0.72)');
    g.addColorStop(0.55, 'rgba(6,8,12,0.34)');
    g.addColorStop(1, 'rgba(6,8,12,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(canvas);
    return tex;
  }

  /**
   * Build architectural concrete & glass automotive design studio:
   * - Sunlit coastal horizon sky dome visible outside the glass facade
   * - Board-formed concrete rear & left feature walls with reveals
   * - Floor-to-ceiling mullioned glass curtain wall
   * - Exposed steel I-beam columns & coffered skylight louver ceiling
   * - Poured polished concrete slab floor + flush brushed-steel turntable
   */
  private buildShowroom(): void {
    const scene = this.showroomScene;
    scene.background = new THREE.Color(0xcbd7e6);
    scene.fog = new THREE.Fog(0xd8e2ed, 20, 68);
    scene.environment = this.scene.environment;
    scene.environmentIntensity = 1.15;

    // 1) Daylight coastal horizon backdrop dome (visible through glass wall)
    const domeMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {},
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        varying vec3 vDir;
        void main(){
          vec3 d = normalize(vDir);
          float h = d.y;
          vec3 sea = vec3(0.18, 0.36, 0.52);
          vec3 horizon = vec3(0.95, 0.90, 0.82);
          vec3 skyMid = vec3(0.42, 0.65, 0.92);
          vec3 skyZen = vec3(0.18, 0.38, 0.72);
          vec3 col = mix(sea, horizon, smoothstep(-0.14, 0.015, h));
          col = mix(col, skyMid, smoothstep(0.015, 0.28, h));
          col = mix(col, skyZen, smoothstep(0.28, 0.85, h));
          // Soft sun bloom toward the curtain wall side
          vec3 sunDir = normalize(vec3(0.68, 0.24, -0.68));
          float sun = pow(max(0.0, dot(d, sunDir)), 28.0);
          col += vec3(1.0, 0.88, 0.68) * sun * 0.55;
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(52, 32, 16), domeMat);
    dome.name = 'showroom-dome';
    dome.renderOrder = -2;
    scene.add(dome);

    // 2) Shared architectural PBR materials
    const concreteWallTex = this.createConcreteTexture('wall');
    const concreteFloorTex = this.createConcreteTexture('floor');

    const floorMat = new THREE.MeshStandardMaterial({
      map: concreteFloorTex,
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.14,
      envMapIntensity: 0.65,
    });
    const wallMat = new THREE.MeshStandardMaterial({
      map: concreteWallTex,
      color: 0xd9dce0,
      roughness: 0.86,
      metalness: 0.04,
      envMapIntensity: 0.35,
    });
    const darkSteelMat = new THREE.MeshStandardMaterial({
      color: 0x20252d,
      roughness: 0.34,
      metalness: 0.86,
      envMapIntensity: 0.9,
    });
    const brushedAlumMat = new THREE.MeshStandardMaterial({
      color: 0xaab2bd,
      roughness: 0.28,
      metalness: 0.9,
      envMapIntensity: 1.0,
    });
    const warmWoodMat = new THREE.MeshStandardMaterial({
      color: 0x7c5c43,
      roughness: 0.72,
      metalness: 0.05,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0xdbeeff,
      roughness: 0.08,
      metalness: 0.15,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
    });
    const skylightMat = new THREE.MeshBasicMaterial({
      color: 0xfaf7f0,
      toneMapped: false,
    });
    const ledStripMat = new THREE.MeshBasicMaterial({
      color: 0xfff1dc,
      toneMapped: false,
    });

    // 3) Poured polished concrete floor slab
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(34, 34), floorMat);
    floor.name = 'showroom-floor';
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.015;
    floor.receiveShadow = true;
    scene.add(floor);

    // 4) Flush motorized turntable + brushed aluminum bezel
    this.showroomTurntable.name = 'showroom-turntable';
    this.showroomTurntable.position.y = 0.0;
    scene.add(this.showroomTurntable);

    const plinthMat = new THREE.MeshStandardMaterial({
      color: 0x232832,
      roughness: 0.3,
      metalness: 0.45,
      envMapIntensity: 0.8,
    });
    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(3.28, 3.36, 0.04, 72), plinthMat);
    plinth.position.y = -0.022;
    plinth.receiveShadow = true;
    this.showroomTurntable.add(plinth);

    const bezel = new THREE.Mesh(new THREE.RingGeometry(3.24, 3.42, 72), brushedAlumMat);
    bezel.rotation.x = -Math.PI / 2;
    bezel.position.y = 0.002;
    scene.add(bezel);

    // Radial contact shadow disc directly beneath the parked car
    const shadowTex = this.createContactShadowTexture();
    const contactShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(5.8, 3.2),
      new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        depthWrite: false,
        opacity: 0.85,
      }),
    );
    contactShadow.rotation.x = -Math.PI / 2;
    contactShadow.rotation.z = Math.PI / 2;
    contactShadow.position.y = 0.006;
    this.showroomTurntable.add(contactShadow);

    // 5) Board-formed concrete rear wall (z = -7.2) + left architectural wall (x = -9.5)
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(20, 6.2, 0.45), wallMat);
    backWall.position.set(-2.5, 3.1, -7.2);
    backWall.receiveShadow = true;
    scene.add(backWall);

    // Warm oak acoustic slat accent niche on rear concrete wall
    for (let i = 0; i < 18; i++) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(0.11, 5.4, 0.14), warmWoodMat);
      slat.position.set(-7.6 + i * 0.24, 2.7, -6.92);
      scene.add(slat);
    }

    // Recessed warm baseboard wash strip along rear wall
    const baseWash = new THREE.Mesh(new THREE.BoxGeometry(19.2, 0.05, 0.08), ledStripMat);
    baseWash.position.set(-2.5, 0.08, -6.94);
    scene.add(baseWash);

    const leftWall = new THREE.Mesh(new THREE.BoxGeometry(0.45, 6.2, 18), wallMat);
    leftWall.position.set(-9.5, 3.1, 1.5);
    leftWall.receiveShadow = true;
    scene.add(leftWall);

    // 6) Floor-to-ceiling mullioned glass curtain wall (right x = 8.4 & front-back right wing)
    const glassRight = new THREE.Mesh(new THREE.PlaneGeometry(18, 6.0), glassMat);
    glassRight.rotation.y = -Math.PI / 2;
    glassRight.position.set(8.4, 3.0, 1.6);
    glassRight.renderOrder = 2;
    scene.add(glassRight);

    const glassRearWing = new THREE.Mesh(new THREE.PlaneGeometry(6.0, 6.0), glassMat);
    glassRearWing.position.set(5.4, 3.0, -7.0);
    glassRearWing.renderOrder = 2;
    scene.add(glassRearWing);

    // Steel structural columns & curtain-wall mullions
    const colGeo = new THREE.BoxGeometry(0.28, 6.2, 0.28);
    for (let z = -7.0; z <= 9.0; z += 4.0) {
      const colR = new THREE.Mesh(colGeo, darkSteelMat);
      colR.position.set(8.4, 3.1, z);
      scene.add(colR);
      const colL = new THREE.Mesh(colGeo, darkSteelMat);
      colL.position.set(-9.2, 3.1, z);
      scene.add(colL);
    }
    for (const mx of [2.5, 5.4, 8.4]) {
      const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.1, 6.1, 0.14), darkSteelMat);
      mullion.position.set(mx, 3.05, -7.0);
      scene.add(mullion);
    }
    // Horizontal transom rail across glass bays
    const transomR = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.1, 18), darkSteelMat);
    transomR.position.set(8.4, 4.3, 1.6);
    scene.add(transomR);

    // 7) Coffered concrete ceiling deck + overhead louvered daylight skylight
    const ceilLeft = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.35, 19), darkSteelMat);
    ceilLeft.position.set(-6.0, 6.1, 1.5);
    scene.add(ceilLeft);
    const ceilRight = new THREE.Mesh(new THREE.BoxGeometry(6.0, 0.35, 19), darkSteelMat);
    ceilRight.position.set(5.6, 6.1, 1.5);
    scene.add(ceilRight);

    // Central daylight skylight diffuser & structural louvers
    const skylight = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 13.5), skylightMat);
    skylight.rotation.x = Math.PI / 2;
    skylight.position.set(-0.2, 6.26, 0.2);
    scene.add(skylight);

    for (let z = -6.0; z <= 6.5; z += 1.25) {
      const louver = new THREE.Mesh(new THREE.BoxGeometry(6.0, 0.22, 0.08), darkSteelMat);
      louver.position.set(-0.2, 6.02, z);
      scene.add(louver);
    }

    // Two sleek floating linear studio softbox strips flanking the skylight
    for (const sx of [-2.4, 2.0]) {
      const housing = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.08, 7.6), darkSteelMat);
      housing.position.set(sx, 5.42, 0);
      scene.add(housing);
      const diffuser = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 7.4), ledStripMat);
      diffuser.rotation.x = Math.PI / 2;
      diffuser.position.set(sx, 5.37, 0);
      scene.add(diffuser);
    }

    // 8) Calibrated 3-point daylight studio lighting rig (warm sun key + cool sky fill + crisp rim)
    const hemi = new THREE.HemisphereLight(0xd9e8ff, 0x3b352f, 1.35);
    scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff4e2, 2.65);
    key.position.set(6.5, 8.2, 5.0);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 26;
    key.shadow.camera.left = -6;
    key.shadow.camera.right = 6;
    key.shadow.camera.top = 6;
    key.shadow.camera.bottom = -6;
    key.shadow.bias = -0.0005;
    key.shadow.normalBias = 0.02;
    scene.add(key);
    scene.add(key.target);

    const fill = new THREE.DirectionalLight(0x8bc2ff, 1.15);
    fill.position.set(-6.5, 3.8, 4.2);
    scene.add(fill);

    const rim = new THREE.DirectionalLight(0xffe1c2, 0.9);
    rim.position.set(-3.2, 4.0, -7.2);
    scene.add(rim);

    this.showroomLights.push(hemi, key, fill, rim);
    this.updateShowroomCamera(1);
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
    if (next) {
      this.showroomUserOrbiting = false;
      this.showroomIdlePause = 0;
      this.applyShowroomProjection();
      this.updateShowroomCamera(1);
    }
  }

  isShowroomActive(): boolean {
    return this.showroomActive;
  }

  /** Interactive drag-to-orbit handler called from ShowroomPreview pointer events. */
  orbitShowroom(deltaYaw: number, deltaPitch: number): void {
    this.showroomTargetYaw -= deltaYaw * 0.0075;
    this.showroomTargetPitch = Math.max(
      0.08,
      Math.min(0.72, this.showroomTargetPitch + deltaPitch * 0.0055),
    );
    this.showroomUserOrbiting = true;
    this.showroomIdlePause = 3.2;
  }

  /** Interactive zoom handler clamped cleanly inside the studio room. */
  zoomShowroom(deltaDist: number): void {
    this.showroomTargetDist = Math.max(4.6, Math.min(9.8, this.showroomTargetDist + deltaDist * 0.004));
    this.showroomIdlePause = 2.0;
  }

  private updateShowroomCamera(alpha: number): void {
    this.showroomOrbitYaw += (this.showroomTargetYaw - this.showroomOrbitYaw) * alpha;
    this.showroomOrbitPitch += (this.showroomTargetPitch - this.showroomOrbitPitch) * alpha;
    this.showroomOrbitDist += (this.showroomTargetDist - this.showroomOrbitDist) * alpha;

    const cosP = Math.cos(this.showroomOrbitPitch);
    const x = Math.sin(this.showroomOrbitYaw) * cosP * this.showroomOrbitDist;
    const z = Math.cos(this.showroomOrbitYaw) * cosP * this.showroomOrbitDist;
    const y = Math.max(0.55, Math.sin(this.showroomOrbitPitch) * this.showroomOrbitDist + 0.55);
    this.showroomCamera.position.set(x, y, z);
    this.showroomCamera.lookAt(0, 0.68, 0);
  }

  /** Advance turntable & damped studio orbit camera while showroom is open. */
  advanceShowroom(dt: number): void {
    if (!this.showroomActive) return;
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.05) : 0;
    if (this.showroomIdlePause > 0) {
      this.showroomIdlePause = Math.max(0, this.showroomIdlePause - step);
    } else {
      this.showroomUserOrbiting = false;
      this.showroomAngle = (this.showroomAngle + step * 0.22) % (Math.PI * 2);
      this.showroomTurntable.rotation.y = Engine.SHOWROOM_BASE_ANGLE + this.showroomAngle;
    }
    const alpha = this.showroomUserOrbiting
      ? 1 - Math.exp(-10 * step)
      : 1 - Math.exp(-6 * step);
    this.updateShowroomCamera(alpha);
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
      0.1 + Math.min(1, this.speedFxStrength) * 0.28;
    const chromaTarget =
      (cockpit ? 0.0018 : 0.0055) * Math.max(0, ramp - 0.15) +
      (boosting ? (cockpit ? 0.0025 : 0.0085) : 0);
    this.speedFx.uniforms.uChroma.value +=
      (chromaTarget - this.speedFx.uniforms.uChroma.value) * (dt > 0 ? 1 - Math.exp(-8 * dt) : 1);
    const curFlash = this.speedFx.uniforms.uImpactFlash.value;
    if (curFlash > 0.001) {
      this.speedFx.uniforms.uImpactFlash.value = curFlash * Math.exp(-6.5 * Math.max(dt, 0.001));
    } else {
      this.speedFx.uniforms.uImpactFlash.value = 0;
    }
  }

  /** Pulse the screen-edge impact flash inside the post-processing shader. */
  flashImpact(intensity: number): void {
    const val = Math.max(0, Math.min(1, intensity));
    if (val > this.speedFx.uniforms.uImpactFlash.value) {
      this.speedFx.uniforms.uImpactFlash.value = val;
    }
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
