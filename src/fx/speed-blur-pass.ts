import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

/**
 * Depth-aware background motion blur + vignette (high quality only).
 *
 * Every pixel reconstructs its world-space position from the scene depth
 * texture, then reprojects that point through the previous frame's
 * view-projection matrix. The resulting screen-space velocity is the real
 * camera-motion flow: roadside objects near the camera streak strongly while
 * distant geometry near the vanishing point stays sharp. The player car is
 * rigidly attached to the chase camera, so its silhouette (projected OBB rect +
 * depth band) is masked out to keep the vehicle crisp. Sky pixels (depth = 1)
 * have no parallax and are skipped.
 *
 * Fixed 12-tap jittered gather, no per-frame allocations. The per-frame
 * reprojection flow is stretched by a speed-driven shutter factor so 60 fps
 * gameplay still gets a cinematic edge smear. A gentle vignette keeps the
 * old speed-pass feel without tinting the centre.
 */

const TAP_COUNT = 12;

const VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform sampler2D tDepth;
  uniform mat4 uInvViewProj;
  uniform mat4 uPrevViewProj;
  uniform vec3 uCameraPos;
  uniform vec2 uCenter;
  uniform float uStrength;
  uniform float uVignette;
  uniform float uMaxBlur;
  uniform float uCarEnable;
  uniform vec4 uCarRect;
  uniform float uCarDepth;
  uniform float uCarHalfDepth;
  uniform vec2 uNearFade;
  uniform float uChroma;
  uniform float uImpactFlash;
  varying vec2 vUv;

  float ign(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }

  void main() {
    vec3 col = texture2D(tDiffuse, vUv).rgb;
    float dist = length(vUv - uCenter);
    float vig = 1.0 - uVignette * smoothstep(0.42, 1.05, dist);
    float amt = uStrength;

    if (amt > 0.004) {
      float depth = texture2D(tDepth, vUv).x;
      if (depth < 0.99999) {
        vec4 ndc = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
        vec4 wp = uInvViewProj * ndc;
        wp /= wp.w;
        float camDist = length(wp.xyz - uCameraPos);

        vec4 prevClip = uPrevViewProj * wp;
        vec2 prevUv = prevClip.xy / max(prevClip.w, 1e-4) * 0.5 + 0.5;
        vec2 vel = vUv - prevUv;

        /* Reject points that were behind / far outside the previous view
         * (camera cuts, teleports) instead of smearing across the screen. */
        float prevOk =
          step(1e-4, prevClip.w) *
          step(-0.5, prevUv.x) * step(prevUv.x, 1.5) *
          step(-0.5, prevUv.y) * step(prevUv.y, 1.5);
        vel *= prevOk;

        /* Very near geometry has unbounded screen velocity; fade it in.
         * First-person views push the fade out past the hood/dash so the
         * car body rigidly attached to the camera stays crisp. */
        vel *= smoothstep(uNearFade.x, uNearFade.y, camDist);

        /* Cinematic shutter stretch: reprojection gives the true per-frame
         * flow; stretching it with the speed ramp sells velocity at 60 fps
         * without turning the far horizon (tiny flow) into mush. */
        vel *= 1.15 + 1.45 * clamp(uStrength, 0.0, 1.25);

        float vlen = length(vel);
        vec2 clamped = vlen > 1e-6 ? vel * (min(1.0, uMaxBlur / vlen)) : vec2(0.0);

        /* Keep the player car crisp: projected OBB rect intersected with a
         * depth band around the car centre. */
        if (uCarEnable > 0.5) {
          float inRect =
            step(uCarRect.x, vUv.x) * step(vUv.x, uCarRect.z) *
            step(uCarRect.y, vUv.y) * step(vUv.y, uCarRect.w);
          float band = 1.0 - smoothstep(uCarHalfDepth, uCarHalfDepth + 1.6, abs(camDist - uCarDepth));
          float protect = inRect * band;
          clamped *= 1.0 - protect * 0.96;
        }

        vec2 stepv = clamped * amt;
        float stepLen = length(stepv);
        if (stepLen > 0.0004) {
          float jitter = ign(gl_FragCoord.xy) - 0.5;
          vec3 sum = vec3(0.0);
          float wsum = 0.0;
          for (int i = 0; i < ${TAP_COUNT}; i++) {
            float t = (float(i) + 0.5 + jitter) / float(${TAP_COUNT});
            float w = 1.0 - abs(t - 0.5) * 0.8;
            sum += texture2D(tDiffuse, vUv - stepv * (t - 0.5)).rgb * w;
            wsum += w;
          }
          col = sum / wsum;
        }
      }
    }

    // Radial chromatic aberration (subtle RGB split scaling with speed & boost)
    if (uChroma > 0.0002) {
      vec2 cDir = (vUv - uCenter) * dist * uChroma;
      float rC = texture2D(tDiffuse, clamp(vUv + cDir, 0.001, 0.999)).r;
      float bC = texture2D(tDiffuse, clamp(vUv - cDir, 0.001, 0.999)).b;
      col.r = mix(col.r, rC, 0.65);
      col.b = mix(col.b, bC, 0.65);
    }

    // Impact crimson screen-edge flash
    if (uImpactFlash > 0.002) {
      float edge = smoothstep(0.28, 0.95, dist);
      col = mix(col, vec3(1.0, 0.14, 0.1), edge * uImpactFlash * 0.55);
    }

    gl_FragColor = vec4(col * vig, 1.0);
  }
`;

export class SpeedBlurPass extends Pass {
  readonly uniforms: {
    tDiffuse: { value: THREE.Texture | null };
    tDepth: { value: THREE.DepthTexture | null };
    uInvViewProj: { value: THREE.Matrix4 };
    uPrevViewProj: { value: THREE.Matrix4 };
    uCameraPos: { value: THREE.Vector3 };
    uCenter: { value: THREE.Vector2 };
    uStrength: { value: number };
    uVignette: { value: number };
    uMaxBlur: { value: number };
    uCarEnable: { value: number };
    uCarRect: { value: THREE.Vector4 };
    uCarDepth: { value: number };
    uCarHalfDepth: { value: number };
    uNearFade: { value: THREE.Vector2 };
    uChroma: { value: number };
    uImpactFlash: { value: number };
  };

  private readonly fsQuad: FullScreenQuad;

  constructor() {
    super();
    this.needsSwap = true;
    this.uniforms = {
      tDiffuse: { value: null },
      tDepth: { value: null },
      uInvViewProj: { value: new THREE.Matrix4() },
      uPrevViewProj: { value: new THREE.Matrix4() },
      uCameraPos: { value: new THREE.Vector3() },
      uCenter: { value: new THREE.Vector2(0.5, 0.56) },
      uStrength: { value: 0 },
      uVignette: { value: 0.12 },
      uMaxBlur: { value: 0.075 },
      uCarEnable: { value: 0 },
      uCarRect: { value: new THREE.Vector4(0, 0, 0, 0) },
      uCarDepth: { value: 0 },
      uCarHalfDepth: { value: 1.5 },
      uNearFade: { value: new THREE.Vector2(0.6, 2.4) },
      uChroma: { value: 0 },
      uImpactFlash: { value: 0 },
    };
    const material = new THREE.ShaderMaterial({
      name: 'speed-blur',
      uniforms: this.uniforms,
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
    });
    this.fsQuad = new FullScreenQuad(material);
  }

  render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    this.uniforms.tDiffuse.value = readBuffer.texture;
    this.uniforms.tDepth.value = readBuffer.depthTexture ?? null;
    if (this.renderToScreen) {
      renderer.setRenderTarget(null);
    } else {
      renderer.setRenderTarget(writeBuffer);
      if (this.clear) {
        renderer.clear(renderer.autoClearColor, renderer.autoClearDepth, renderer.autoClearStencil);
      }
    }
    this.fsQuad.render(renderer);
  }

  dispose(): void {
    this.material?.dispose();
    this.fsQuad.dispose();
  }

  private get material(): THREE.ShaderMaterial {
    return this.fsQuad.material as THREE.ShaderMaterial;
  }
}
