import type { RoadQuery, WorldSampler } from '../core/types';
import { isBridgeCoord } from './roads';
import type { TunnelSegmentInfo } from './amalfi';

/**
 * Shared Realistic Satellite-Style Hillshade Relief & Vector Road Renderer.
 *
 * Used identically by both the heading-up rotating GPS radar minimap and the
 * full-screen Amalfi Coast World Map overlay so navigation feels crisp, grounded,
 * and cartographically authentic:
 *   - NW directional Lambertian sun hillshade from terrain slope (∂h/∂x, ∂h/∂z)
 *   - Tyrrhenian Sea bathymetry (turquoise shallows -> deep cobalt) + surf foam
 *   - Natural Mediterranean biome textures (olive/pine canopy stipple, limestone
 *     cliff streaks on steep slopes, golden coastal shrubs, red-rock sandstone
 *     strata, alpine granite & high peaks)
 *   - Terracotta village rooftop clusters around Positano Harbor Promenade
 *   - Distinct vector road hierarchy: Coastal Highway, Cyan-cased Suspension
 *     Bridge, Dashed Amber Rock Tunnels, and Ochre-Brown Unpaved Rally Stages
 */

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function hash2D(x: number, z: number): number {
  const s = Math.sin(x * 0.0413 + z * 0.0571) * 43758.5453;
  return s - Math.floor(s);
}

/** Smooth deterministic micro-variation for organic satellite forest canopy stipple. */
function canopyNoise(x: number, z: number): number {
  const a = Math.sin(x * 0.023 + z * 0.019) * Math.cos(x * 0.014 - z * 0.027);
  const b = Math.sin(x * 0.087 - z * 0.064) * 0.45;
  const c = (hash2D(Math.floor(x / 18), Math.floor(z / 18)) - 0.5) * 0.55;
  return a * 0.5 + b + c;
}

/** Bake a square offscreen canvas containing the realistic satellite hillshade basemap. */
export function bakeSatelliteBasemap(
  size: number,
  world: WorldSampler,
  seaLevel: number,
  roads?: RoadQuery,
  tunnels: ReadonlyArray<TunnelSegmentInfo> = [],
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  const worldSize = world.size || 6400;
  const half = worldSize * 0.5;
  const eps = Math.max(8, worldSize / (size * 0.85));

  // NW directional sun vector (normalized) for dramatic crisp relief shading
  const sunX = -0.62;
  const sunY = 0.68;
  const sunZ = -0.52;
  const sunLen = Math.hypot(sunX, sunY, sunZ);
  const lx = sunX / sunLen;
  const ly = sunY / sunLen;
  const lz = sunZ / sunLen;

  const sampleH = (wx: number, wz: number): number =>
    world.reliefAt ? world.reliefAt(wx, wz) : world.heightAt(wx, wz);

  // Pre-sample height grid once so central differences are lightning-fast
  const heights = new Float32Array(size * size);
  for (let py = 0; py < size; py++) {
    const wz = (py / (size - 1)) * worldSize - half;
    const row = py * size;
    for (let px = 0; px < size; px++) {
      const wx = (px / (size - 1)) * worldSize - half;
      heights[row + px] = sampleH(wx, wz);
    }
  }

  for (let py = 0; py < size; py++) {
    const wz = (py / (size - 1)) * worldSize - half;
    const yPrev = Math.max(0, py - 1);
    const yNext = Math.min(size - 1, py + 1);
    for (let px = 0; px < size; px++) {
      const wx = (px / (size - 1)) * worldSize - half;
      const xPrev = Math.max(0, px - 1);
      const xNext = Math.min(size - 1, px + 1);
      const idx = py * size + px;
      const h = heights[idx];
      const o = idx * 4;

      if (h < seaLevel) {
        const depthM = seaLevel - h;
        const depthT = clamp(depthM / 22, 0, 1);
        const shelfT = clamp(depthM / 3.8, 0, 1);
        // Emerald-turquoise sunlit Mediterranean shallows fading into rich cobalt sea
        let r = 56 * (1 - shelfT) + 22 * shelfT;
        let g = 166 * (1 - shelfT) + 104 * shelfT;
        let b = 178 * (1 - shelfT) + 144 * shelfT;
        r = r * (1 - depthT) + 10 * depthT;
        g = g * (1 - depthT) + 40 * depthT;
        b = b * (1 - depthT) + 74 * depthT;

        // Crisp coastal surf foam ribbon along the shoreline
        if (depthM < 0.85) {
          const foam = (1 - depthM / 0.85) * (0.55 + 0.35 * Math.sin(wx * 0.045 + wz * 0.038));
          r = r * (1 - foam) + 224 * foam;
          g = g * (1 - foam) + 239 * foam;
          b = b * (1 - foam) + 244 * foam;
        } else {
          // Subtle sunlit sea ripple texture
          const ripple = Math.sin(wx * 0.018 + wz * 0.032) * 3;
          r += ripple * 0.4;
          g += ripple * 0.7;
          b += ripple;
        }

        d[o] = clamp(Math.round(r), 0, 255);
        d[o + 1] = clamp(Math.round(g), 0, 255);
        d[o + 2] = clamp(Math.round(b), 0, 255);
        d[o + 3] = 255;
        continue;
      }

      // Central-difference terrain normal for directional hillshade
      const dhdx = (heights[py * size + xNext] - heights[py * size + xPrev]) / (2 * eps);
      const dhdz = (heights[yNext * size + px] - heights[yPrev * size + px]) / (2 * eps);
      // Scale vertical relief slightly for crisp aerial readability
      const sx = -dhdx * 1.45;
      const sy = 1;
      const sz = -dhdz * 1.45;
      const nLen = Math.hypot(sx, sy, sz);
      const nx = sx / nLen;
      const ny = sy / nLen;
      const nz = sz / nLen;
      const slope = 1 - ny; // 0 = flat, 1 = vertical cliff
      const ndotl = clamp(nx * lx + ny * ly + nz * lz, 0, 1);

      // Ambient sky fill (cool shadow tint) + warm direct Mediterranean sunlight
      const shade = 0.46 + ndotl * 0.68;
      const shadowCool = (1 - ndotl) * 0.14;

      const cn = canopyNoise(wx, wz);
      const elevM = h - seaLevel;
      const elevT = clamp(elevM / 195, 0, 1);

      // Natural aerial satellite base palette by region
      let r = 68;
      let g = 86;
      let b = 52;

      // NE Red-Rock Canyon Mesa
      const canyonW = clamp((wx - 260) / 560, 0, 1) * clamp((140 - wz) / 480, 0, 1);
      // NW Ravello Alpine Massif
      const alpineW = clamp((-340 - wx) / 680, 0, 1) * clamp((180 - wz) / 520, 0, 1);
      // Sandy beach & golden harbor fringe
      const coastW = clamp(1 - elevM / 8.5, 0, 1);

      // Olive grove / Mediterranean pine variation
      const oliveShift = cn * 14;
      r += oliveShift * 0.65;
      g += oliveShift * 0.9;
      b += oliveShift * 0.4;

      // Blend Canyon terracotta sandstone strata
      if (canyonW > 0.01) {
        const strata = Math.sin(h * 0.42) * 14;
        const cr = 138 + strata;
        const cg = 86 + strata * 0.65;
        const cb = 58 + strata * 0.4;
        r = r * (1 - canyonW) + cr * canyonW;
        g = g * (1 - canyonW) + cg * canyonW;
        b = b * (1 - canyonW) + cb * canyonW;
      }

      // Blend Alpine slate granite & high sunlit limestone peaks
      if (alpineW > 0.01) {
        const ar = 76 + elevT * 62;
        const ag = 84 + elevT * 58;
        const ab = 88 + elevT * 54;
        r = r * (1 - alpineW) + ar * alpineW;
        g = g * (1 - alpineW) + ag * alpineW;
        b = b * (1 - alpineW) + ab * alpineW;
      }

      // Amalfi pale coastal limestone cliff streaks on steep slopes
      if (slope > 0.14) {
        const cliffW = clamp((slope - 0.14) / 0.28, 0, 1);
        const limeR = 166 + cn * 12;
        const limeG = 158 + cn * 11;
        const limeB = 144 + cn * 10;
        r = r * (1 - cliffW * 0.82) + limeR * (cliffW * 0.82);
        g = g * (1 - cliffW * 0.82) + limeG * (cliffW * 0.82);
        b = b * (1 - cliffW * 0.82) + limeB * (cliffW * 0.82);
      }

      // Subtle high-elevation alpine dust / snowcap dusting
      if (elevM > 142) {
        const snowW = clamp((elevM - 142) / 55, 0, 1) * clamp(1 - slope * 1.4, 0, 1);
        r = r * (1 - snowW) + 216 * snowW;
        g = g * (1 - snowW) + 220 * snowW;
        b = b * (1 - snowW) + 224 * snowW;
      }

      // Sandy Mediterranean beach edge
      if (coastW > 0.01) {
        const sandR = 176;
        const sandG = 161;
        const sandB = 128;
        r = r * (1 - coastW * 0.72) + sandR * (coastW * 0.72);
        g = g * (1 - coastW * 0.72) + sandG * (coastW * 0.72);
        b = b * (1 - coastW * 0.72) + sandB * (coastW * 0.72);
      }

      // Apply directional hillshade + gentle cool sky shadow tint
      r = r * shade - shadowCool * 8;
      g = g * shade + shadowCool * 2;
      b = b * shade + shadowCool * 16;

      // Subtle fine topographic contour hairlines every 20m (major every 60m)
      const mod20 = Math.abs((((h + 200) % 20) + 20) % 20);
      const mod60 = Math.abs((((h + 200) % 60) + 60) % 60);
      if (mod60 < 1.15) {
        r *= 0.82;
        g *= 0.84;
        b *= 0.86;
      } else if (mod20 < 0.72) {
        r *= 0.91;
        g *= 0.92;
        b *= 0.93;
      }

      d[o] = clamp(Math.round(r), 0, 255);
      d[o + 1] = clamp(Math.round(g), 0, 255);
      d[o + 2] = clamp(Math.round(b), 0, 255);
      d[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Subtle Positano terracotta village rooftop clusters around (0, 380)
  const wToPx = (wx: number, wz: number): [number, number] => [
    ((wx + half) / worldSize) * size,
    ((wz + half) / worldSize) * size,
  ];
  ctx.save();
  for (let i = 0; i < 84; i++) {
    const a = i * 2.39996;
    const rad = 60 + Math.sqrt(i / 84) * 380;
    const vx = Math.cos(a) * rad * 1.15;
    const vz = 440 + Math.sin(a) * rad * 0.72;
    if (sampleH(vx, vz) < seaLevel + 2) continue;
    const [sx, sy] = wToPx(vx, vz);
    const sz = Math.max(1.8, (size / 640) * (2.6 + (i % 3)));
    ctx.fillStyle = i % 3 === 0 ? 'rgba(186, 98, 66, 0.85)' : i % 3 === 1 ? 'rgba(218, 178, 134, 0.85)' : 'rgba(164, 82, 58, 0.82)';
    ctx.fillRect(sx - sz * 0.5, sy - sz * 0.5, sz, sz * 0.75);
  }
  // Tiny East Headland lighthouse marker
  const [lxPx, lyPx] = wToPx(1780, 980);
  ctx.fillStyle = '#f8fafc';
  ctx.beginPath();
  ctx.arc(lxPx, lyPx, Math.max(2, size * 0.004), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // If roads provided, bake crisp vector roads directly onto the full-map basemap
  if (roads) {
    drawRoadNetwork(ctx, roads, tunnels, worldSize, half, size, (wx, wz) => wToPx(wx, wz), 1);
  }

  return c;
}

/**
 * Draw the complete styled Amalfi road network in either world-map space or
 * rotated radar space (via the provided projection callback).
 */
export function drawRoadNetwork(
  ctx: CanvasRenderingContext2D,
  roads: RoadQuery,
  tunnels: ReadonlyArray<TunnelSegmentInfo>,
  _worldSize: number,
  _half: number,
  _canvasSize: number,
  project: (wx: number, wz: number) => [number, number],
  widthScale: number,
  stride = 1,
): void {
  const splines = roads.splines;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const trace = (pts: ReadonlyArray<{ point: { x: number; z: number } }>, closed: boolean) => {
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += stride) {
      const [sx, sy] = project(pts[i].point.x, pts[i].point.z);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    if (closed) ctx.closePath();
  };

  // Pass 1: Dark map casing for crisp separation over sunlit satellite relief
  for (let s = 0; s < splines.length; s++) {
    const sp = splines[s];
    if (sp.samples.length < 2) continue;
    const isHwy = sp.id === 'highway';
    const isRally = sp.id.includes('rally');
    trace(sp.samples, sp.closed);
    ctx.setLineDash([]);
    ctx.strokeStyle = isRally ? 'rgba(28, 18, 10, 0.72)' : 'rgba(10, 14, 20, 0.85)';
    ctx.lineWidth = (isHwy ? 7.4 : isRally ? 4.4 : 4.8) * widthScale;
    ctx.stroke();
  }

  // Pass 2: Distinct road fill by surface & biome
  for (let s = 0; s < splines.length; s++) {
    const sp = splines[s];
    if (sp.samples.length < 2) continue;
    const isHwy = sp.id === 'highway';
    const isAlpine = sp.id === 'mountain';
    const isCanyon = sp.id === 'valley';
    const isRally = sp.id.includes('rally');

    trace(sp.samples, sp.closed);
    if (isRally) {
      ctx.setLineDash([5 * widthScale, 4 * widthScale]);
      ctx.strokeStyle = '#c8925a';
      ctx.lineWidth = 2.6 * widthScale;
    } else {
      ctx.setLineDash([]);
      ctx.strokeStyle = isHwy
        ? '#f1f5f9'
        : isAlpine
          ? '#93c5fd'
          : isCanyon
            ? '#fdba74'
            : '#e2e8f0';
      ctx.lineWidth = (isHwy ? 4.1 : 2.5) * widthScale;
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Pass 3: Highlight the Grand Bay Suspension Bridge span in steel-cyan
  const hwy = splines.find((sp) => sp.id === 'highway');
  if (hwy && hwy.samples.length > 2) {
    ctx.beginPath();
    let active = false;
    for (let i = 0; i < hwy.samples.length; i++) {
      const p = hwy.samples[i].point;
      if (isBridgeCoord(p.x, p.z)) {
        const [sx, sy] = project(p.x, p.z);
        if (!active) {
          ctx.moveTo(sx, sy);
          active = true;
        } else {
          ctx.lineTo(sx, sy);
        }
      } else {
        active = false;
      }
    }
    ctx.strokeStyle = '#0ea5e9';
    ctx.lineWidth = 6.2 * widthScale;
    ctx.stroke();
    ctx.strokeStyle = '#e0f2fe';
    ctx.lineWidth = 2.8 * widthScale;
    ctx.stroke();
  }

  // Pass 4: Highlight carved mountain rock tunnels with amber dashed bore stripes
  for (let i = 0; i < tunnels.length; i++) {
    const t = tunnels[i];
    if (t.points.length < 2) continue;
    ctx.beginPath();
    for (let j = 0; j < t.points.length; j++) {
      const [sx, sy] = project(t.points[j][0], t.points[j][1]);
      if (j === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.strokeStyle = '#1f2937';
    ctx.lineWidth = 6.4 * widthScale;
    ctx.stroke();
    ctx.setLineDash([4 * widthScale, 3.5 * widthScale]);
    ctx.strokeStyle = '#ff9f1c';
    ctx.lineWidth = 3.0 * widthScale;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.restore();
}
