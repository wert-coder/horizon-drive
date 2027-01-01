/**
 * Pure 2D collision math shared by the runtime solver and QA. Shapes live in
 * the XZ plane. Yaw follows the game convention: forward = (sin yaw, cos yaw),
 * right = (cos yaw, -sin yaw).
 */

export interface Point2 {
  x: number;
  z: number;
}

export interface CircleShape {
  shape: 'circle';
  x: number;
  z: number;
  radius: number;
}

export interface CapsuleShape {
  shape: 'capsule';
  ax: number;
  az: number;
  bx: number;
  bz: number;
  radius: number;
}

export interface ObbShape {
  shape: 'obb';
  x: number;
  z: number;
  halfLength: number;
  halfWidth: number;
  yaw: number;
}

export type Shape2D = CircleShape | CapsuleShape | ObbShape;

export interface CircleContact {
  /** Unit normal pointing from the shape toward the circle centre. */
  nx: number;
  nz: number;
  /** Overlap depth (> 0). */
  penetration: number;
  /** Deepest point on the circle boundary toward the shape. */
  cx: number;
  cz: number;
}

export interface ClosestResult {
  x: number;
  z: number;
  distance: number;
  inside: boolean;
}

export function clampNum(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/* ------------------------------------------------------------------ */
/* Vertical span overlap (RC-03 airborne-over-traffic rule)            */
/* ------------------------------------------------------------------ */

/** Player body extents relative to the chassis origin (m). */
export const PLAYER_BODY_BOTTOM_EXTENT = 0.95;
export const PLAYER_BODY_TOP_EXTENT = 0.85;
export const VERTICAL_CONTACT_SKIN = 0.02;

/** Resolve a collider's vertical span `[yMin, yMax]` from schema fields. */
export function colliderVerticalSpan(c: {
  y?: number;
  height?: number;
  yMin?: number;
  yMax?: number;
}): { min: number; max: number } {
  const fallbackY = typeof c.y === 'number' && Number.isFinite(c.y) ? c.y : 0;
  const min =
    typeof c.yMin === 'number' && Number.isFinite(c.yMin) ? c.yMin : fallbackY;
  const max =
    typeof c.yMax === 'number' && Number.isFinite(c.yMax)
      ? c.yMax
      : min + (typeof c.height === 'number' && Number.isFinite(c.height) ? c.height : 0);
  return { min, max };
}

/**
 * True when the player body span `[bodyY - bottom, bodyY + top]` overlaps a
 * collider span `[cMin, cMax]` (with the standard contact skin). An airborne
 * player whose body bottom clears a traffic car roof returns false; a car
 * landing into traffic overlaps and collides through the normal solver.
 */
export function verticalSpansOverlap(
  bodyY: number,
  cMin: number,
  cMax: number,
  bottomExtent: number = PLAYER_BODY_BOTTOM_EXTENT,
  topExtent: number = PLAYER_BODY_TOP_EXTENT,
  skin: number = VERTICAL_CONTACT_SKIN,
): boolean {
  return (
    bodyY - bottomExtent < cMax - skin &&
    bodyY + topExtent > cMin + skin
  );
}

/** Closest point on segment AB to P, written to `out`. */
export function closestPointOnSegment(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  out: Point2,
): Point2 {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  let t = lenSq > 1e-12 ? ((px - ax) * abx + (pz - az) * abz) / lenSq : 0;
  t = clampNum(t, 0, 1);
  out.x = ax + abx * t;
  out.z = az + abz * t;
  return out;
}

export function obbLocal(
  obb: ObbShape,
  dx: number,
  dz: number,
): { f: number; r: number } {
  const sinY = Math.sin(obb.yaw);
  const cosY = Math.cos(obb.yaw);
  return { f: dx * sinY + dz * cosY, r: dx * cosY - dz * sinY };
}

export function obbWorld(
  obb: ObbShape,
  f: number,
  r: number,
): { x: number; z: number } {
  const sinY = Math.sin(obb.yaw);
  const cosY = Math.cos(obb.yaw);
  return { x: obb.x + f * sinY + r * cosY, z: obb.z + f * cosY - r * sinY };
}

/** Closest point on a shape to P, plus whether P is inside. */
export function closestPointOnShape(px: number, pz: number, shape: Shape2D, out: ClosestResult): ClosestResult {
  if (shape.shape === 'circle') {
    const dx = px - shape.x;
    const dz = pz - shape.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 1e-9) {
      out.x = shape.x + (dx / dist) * shape.radius;
      out.z = shape.z + (dz / dist) * shape.radius;
      out.distance = Math.max(0, dist - shape.radius);
      out.inside = dist < shape.radius;
    } else {
      out.x = shape.x + shape.radius;
      out.z = shape.z;
      out.distance = 0;
      out.inside = true;
    }
    return out;
  }
  if (shape.shape === 'capsule') {
    const q: Point2 = { x: 0, z: 0 };
    closestPointOnSegment(px, pz, shape.ax, shape.az, shape.bx, shape.bz, q);
    const dx = px - q.x;
    const dz = pz - q.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 1e-9) {
      out.x = q.x + (dx / dist) * shape.radius;
      out.z = q.z + (dz / dist) * shape.radius;
      out.distance = Math.max(0, dist - shape.radius);
      out.inside = dist < shape.radius;
    } else {
      out.x = q.x + shape.radius;
      out.z = q.z;
      out.distance = 0;
      out.inside = true;
    }
    return out;
  }
  // OBB
  const sinY = Math.sin(shape.yaw);
  const cosY = Math.cos(shape.yaw);
  const dx = px - shape.x;
  const dz = pz - shape.z;
  const localF = dx * sinY + dz * cosY;
  const localR = dx * cosY - dz * sinY;
  const nearF = clampNum(localF, -shape.halfLength, shape.halfLength);
  const nearR = clampNum(localR, -shape.halfWidth, shape.halfWidth);
  const dF = localF - nearF;
  const dR = localR - nearR;
  const distSq = dF * dF + dR * dR;
  const pxWorld = shape.x + nearF * sinY + nearR * cosY;
  const pzWorld = shape.z + nearF * cosY - nearR * sinY;
  out.x = pxWorld;
  out.z = pzWorld;
  if (distSq > 1e-12) {
    out.distance = Math.sqrt(distSq);
    out.inside = false;
  } else {
    out.distance = 0;
    out.inside = Math.abs(localF) <= shape.halfLength && Math.abs(localR) <= shape.halfWidth;
  }
  return out;
}

/** Circle vs shape contact. Null when separated. */
export function circleShapeContact(
  px: number,
  pz: number,
  radius: number,
  shape: Shape2D,
  out?: CircleContact,
): CircleContact | null {
  const res = out ?? { nx: 0, nz: 0, penetration: 0, cx: 0, cz: 0 };
  if (shape.shape === 'circle') {
    const dx = px - shape.x;
    const dz = pz - shape.z;
    const minDist = radius + shape.radius;
    const distSq = dx * dx + dz * dz;
    if (distSq >= minDist * minDist) return null;
    let dist = Math.sqrt(distSq);
    let nx: number;
    let nz: number;
    if (dist < 1e-8) {
      nx = 1;
      nz = 0;
      dist = 0;
    } else {
      nx = dx / dist;
      nz = dz / dist;
    }
    res.nx = nx;
    res.nz = nz;
    res.penetration = minDist - dist;
    res.cx = px - nx * radius;
    res.cz = pz - nz * radius;
    return res;
  }
  if (shape.shape === 'capsule') {
    const q: Point2 = { x: 0, z: 0 };
    closestPointOnSegment(px, pz, shape.ax, shape.az, shape.bx, shape.bz, q);
    const dx = px - q.x;
    const dz = pz - q.z;
    const minDist = radius + shape.radius;
    const distSq = dx * dx + dz * dz;
    if (distSq >= minDist * minDist) return null;
    let dist = Math.sqrt(distSq);
    let nx: number;
    let nz: number;
    if (dist < 1e-8) {
      nx = 1;
      nz = 0;
      dist = 0;
    } else {
      nx = dx / dist;
      nz = dz / dist;
    }
    res.nx = nx;
    res.nz = nz;
    res.penetration = minDist - dist;
    res.cx = px - nx * radius;
    res.cz = pz - nz * radius;
    return res;
  }
  // OBB
  const sinY = Math.sin(shape.yaw);
  const cosY = Math.cos(shape.yaw);
  const dx = px - shape.x;
  const dz = pz - shape.z;
  const localF = dx * sinY + dz * cosY;
  const localR = dx * cosY - dz * sinY;
  const nearF = clampNum(localF, -shape.halfLength, shape.halfLength);
  const nearR = clampNum(localR, -shape.halfWidth, shape.halfWidth);
  const dF = localF - nearF;
  const dR = localR - nearR;
  const d2 = dF * dF + dR * dR;
  let pen: number;
  let nF: number;
  let nR: number;
  if (d2 > 1e-8) {
    const dist = Math.sqrt(d2);
    if (dist >= radius) return null;
    pen = radius - dist;
    nF = dF / dist;
    nR = dR / dist;
  } else {
    const faceF = shape.halfLength - Math.abs(localF);
    const faceR = shape.halfWidth - Math.abs(localR);
    if (faceF < faceR) {
      const sign = localF >= 0 ? 1 : -1;
      pen = faceF + radius;
      nF = sign;
      nR = 0;
    } else {
      const sign = localR >= 0 ? 1 : -1;
      pen = faceR + radius;
      nF = 0;
      nR = sign;
    }
  }
  // Rotate local normal to world.
  res.nx = nF * sinY + nR * cosY;
  res.nz = nF * cosY - nR * sinY;
  res.penetration = pen;
  res.cx = px - res.nx * radius;
  res.cz = pz - res.nz * radius;
  return res;
}

function obbAxes(obb: ObbShape): { fx: number; fz: number; rx: number; rz: number } {
  const sinY = Math.sin(obb.yaw);
  const cosY = Math.cos(obb.yaw);
  return { fx: sinY, fz: cosY, rx: cosY, rz: -sinY };
}

function projectObb(obb: ObbShape, ax: number, az: number): { min: number; max: number } {
  const axes = obbAxes(obb);
  const cf = obb.x * axes.fx + obb.z * axes.fz;
  const cr = obb.x * axes.rx + obb.z * axes.rz;
  const center = cf * (axes.fx * ax + axes.fz * az) + cr * (axes.rx * ax + axes.rz * az);
  const rF = Math.abs(axes.fx * ax + axes.fz * az) * obb.halfLength;
  const rR = Math.abs(axes.rx * ax + axes.rz * az) * obb.halfWidth;
  return { min: center - rF - rR, max: center + rF + rR };
}

export interface ObbContactResult {
  hit: boolean;
  /** Unit minimum-translation normal pointing from A toward B. */
  nx: number;
  nz: number;
  /** Minimum translation depth (> 0 on contact, m). */
  depth: number;
}

/**
 * Allocation-free 2D SAT contact for two oriented boxes given numeric poses.
 * Writes the minimum translation vector (A -> B normal + depth) into `out`.
 */
export function satObbContactNumbers(
  ax: number,
  az: number,
  ayaw: number,
  aHalfLength: number,
  aHalfWidth: number,
  bx: number,
  bz: number,
  byaw: number,
  bHalfLength: number,
  bHalfWidth: number,
  margin: number,
  out: ObbContactResult,
): boolean {
  const sinA = Math.sin(ayaw);
  const cosA = Math.cos(ayaw);
  const sinB = Math.sin(byaw);
  const cosB = Math.cos(byaw);
  // A forward/right axes and B forward/right axes.
  const aFx = sinA;
  const aFz = cosA;
  const aRx = cosA;
  const aRz = -sinA;
  const bFx = sinB;
  const bFz = cosB;
  const bRx = cosB;
  const bRz = -sinB;
  const dx = bx - ax;
  const dz = bz - az;
  const aL = aHalfLength + margin;
  const aW = aHalfWidth + margin;
  const bL = bHalfLength + margin;
  const bW = bHalfWidth + margin;

  let minOverlap = Infinity;
  let bestNx = 0;
  let bestNz = 0;

  // Axis 1: A forward.
  {
    const proj = dx * aFx + dz * aFz;
    const ra = aL;
    const rb = Math.abs(bFx * aFx + bFz * aFz) * bL + Math.abs(bRx * aFx + bRz * aFz) * bW;
    const overlap = ra + rb - Math.abs(proj);
    if (overlap <= 0) {
      out.hit = false;
      out.nx = 0;
      out.nz = 0;
      out.depth = 0;
      return false;
    }
    if (overlap < minOverlap) {
      minOverlap = overlap;
      const sgn = proj >= 0 ? 1 : -1;
      bestNx = aFx * sgn;
      bestNz = aFz * sgn;
    }
  }
  // Axis 2: A right.
  {
    const proj = dx * aRx + dz * aRz;
    const ra = aW;
    const rb = Math.abs(bFx * aRx + bFz * aRz) * bL + Math.abs(bRx * aRx + bRz * aRz) * bW;
    const overlap = ra + rb - Math.abs(proj);
    if (overlap <= 0) {
      out.hit = false;
      out.nx = 0;
      out.nz = 0;
      out.depth = 0;
      return false;
    }
    if (overlap < minOverlap) {
      minOverlap = overlap;
      const sgn = proj >= 0 ? 1 : -1;
      bestNx = aRx * sgn;
      bestNz = aRz * sgn;
    }
  }
  // Axis 3: B forward.
  {
    const proj = dx * bFx + dz * bFz;
    const ra = Math.abs(aFx * bFx + aFz * bFz) * aL + Math.abs(aRx * bFx + aRz * bFz) * aW;
    const rb = bL;
    const overlap = ra + rb - Math.abs(proj);
    if (overlap <= 0) {
      out.hit = false;
      out.nx = 0;
      out.nz = 0;
      out.depth = 0;
      return false;
    }
    if (overlap < minOverlap) {
      minOverlap = overlap;
      const sgn = proj >= 0 ? 1 : -1;
      bestNx = bFx * sgn;
      bestNz = bFz * sgn;
    }
  }
  // Axis 4: B right.
  {
    const proj = dx * bRx + dz * bRz;
    const ra = Math.abs(aFx * bRx + aFz * bRz) * aL + Math.abs(aRx * bRx + aRz * bRz) * aW;
    const rb = bW;
    const overlap = ra + rb - Math.abs(proj);
    if (overlap <= 0) {
      out.hit = false;
      out.nx = 0;
      out.nz = 0;
      out.depth = 0;
      return false;
    }
    if (overlap < minOverlap) {
      minOverlap = overlap;
      const sgn = proj >= 0 ? 1 : -1;
      bestNx = bRx * sgn;
      bestNz = bRz * sgn;
    }
  }

  out.hit = true;
  out.nx = bestNx;
  out.nz = bestNz;
  out.depth = minOverlap;
  return true;
}

/** Allocation-free numeric 2D SAT overlap (see satObbContactNumbers). */
export function satObbOverlapNumbers(
  ax: number,
  az: number,
  ayaw: number,
  aHalfLength: number,
  aHalfWidth: number,
  bx: number,
  bz: number,
  byaw: number,
  bHalfLength: number,
  bHalfWidth: number,
  margin = 0,
): boolean {
  const sinA = Math.sin(ayaw);
  const cosA = Math.cos(ayaw);
  const sinB = Math.sin(byaw);
  const cosB = Math.cos(byaw);
  const aFx = sinA;
  const aFz = cosA;
  const aRx = cosA;
  const aRz = -sinA;
  const bFx = sinB;
  const bFz = cosB;
  const bRx = cosB;
  const bRz = -sinB;
  const dx = bx - ax;
  const dz = bz - az;
  const aL = aHalfLength + margin;
  const aW = aHalfWidth + margin;
  const bL = bHalfLength + margin;
  const bW = bHalfWidth + margin;

  let proj = dx * aFx + dz * aFz;
  let ra = aL;
  let rb = Math.abs(bFx * aFx + bFz * aFz) * bL + Math.abs(bRx * aFx + bRz * aFz) * bW;
  if (Math.abs(proj) >= ra + rb) return false;

  proj = dx * aRx + dz * aRz;
  ra = aW;
  rb = Math.abs(bFx * aRx + bFz * aRz) * bL + Math.abs(bRx * aRx + bRz * aRz) * bW;
  if (Math.abs(proj) >= ra + rb) return false;

  proj = dx * bFx + dz * bFz;
  ra = Math.abs(aFx * bFx + aFz * bFz) * aL + Math.abs(aRx * bFx + aRz * bFz) * aW;
  rb = bL;
  if (Math.abs(proj) >= ra + rb) return false;

  proj = dx * bRx + dz * bRz;
  ra = Math.abs(aFx * bRx + aFz * bRz) * aL + Math.abs(aRx * bRx + aRz * bRz) * aW;
  rb = bW;
  return Math.abs(proj) < ra + rb;
}

/** 2D SAT overlap test for two oriented boxes (optionally inflated by margin). */
export function satObbOverlap(a: ObbShape, b: ObbShape, margin = 0): boolean {
  return satObbOverlapNumbers(
    a.x,
    a.z,
    a.yaw,
    a.halfLength,
    a.halfWidth,
    b.x,
    b.z,
    b.yaw,
    b.halfLength,
    b.halfWidth,
    margin,
  );
}

export function satCircleObb(cx: number, cz: number, radius: number, obb: ObbShape): boolean {
  return circleShapeContact(cx, cz, radius, obb) !== null;
}

/**
 * Conservative-advancement sweep of a circle moving from (x0,z0) by (dx,dz)
 * against a convex static shape. Returns the earliest hit fraction t in
 * [0,1], or -1 when no contact occurs. The shape itself must be evaluated in
 * the moving frame (subtract its motion from displacement before calling).
 */
export function sweepCircleShape(
  x0: number,
  z0: number,
  dx: number,
  dz: number,
  radius: number,
  shape: Shape2D,
): number {
  const speed = Math.hypot(dx, dz);
  if (speed < 1e-9) return circleShapeContact(x0, z0, radius, shape) ? 0 : -1;
  const ux = dx / speed;
  const uz = dz / speed;
  const res: ClosestResult = { x: 0, z: 0, distance: 0, inside: false };
  let t = 0;
  for (let i = 0; i < 24; i++) {
    const px = x0 + dx * t;
    const pz = z0 + dz * t;
    closestPointOnShape(px, pz, shape, res);
    if (res.inside) {
      // Inside the shape: contact now if the circle touches the boundary.
      return t;
    }
    const gap = res.distance - radius;
    if (gap <= 1e-4) {
      return t;
    }
    const step = gap / speed;
    if (step > 1e-4) {
      // Confirm the ray actually heads toward the shape; otherwise it is a miss.
      const toX = res.x - px;
      const toZ = res.z - pz;
      const closing = (toX * ux + toZ * uz) / Math.max(res.distance, 1e-9);
      if (closing <= 0 && i === 0) return -1;
    }
    t += step;
    if (t > 1) return -1;
  }
  // Fallback: test at end position.
  return circleShapeContact(x0 + dx, z0 + dz, radius, shape) ? 1 : -1;
}

/** Circle vs circle distance helper (QA / lane clearances). */
export function circleOverlap(x1: number, z1: number, r1: number, x2: number, z2: number, r2: number): boolean {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const r = r1 + r2;
  return dx * dx + dz * dz < r * r;
}

/** Shape AABB for broadphase insertion (minX,minZ,maxX,maxZ). */
export function shapeBounds(shape: Shape2D): { minX: number; minZ: number; maxX: number; maxZ: number } {
  if (shape.shape === 'circle') {
    return {
      minX: shape.x - shape.radius,
      minZ: shape.z - shape.radius,
      maxX: shape.x + shape.radius,
      maxZ: shape.z + shape.radius,
    };
  }
  if (shape.shape === 'capsule') {
    const r = shape.radius;
    return {
      minX: Math.min(shape.ax, shape.bx) - r,
      minZ: Math.min(shape.az, shape.bz) - r,
      maxX: Math.max(shape.ax, shape.bx) + r,
      maxZ: Math.max(shape.az, shape.bz) + r,
    };
  }
  const sinY = Math.sin(shape.yaw);
  const cosY = Math.cos(shape.yaw);
  const extX = Math.abs(sinY) * shape.halfLength + Math.abs(cosY) * shape.halfWidth;
  const extZ = Math.abs(cosY) * shape.halfLength + Math.abs(sinY) * shape.halfWidth;
  return {
    minX: shape.x - extX,
    minZ: shape.z - extZ,
    maxX: shape.x + extX,
    maxZ: shape.z + extZ,
  };
}

/* ------------------------------------------------------------------ */
/* Allocation-free numeric helpers (schema v2 solver / QA)             */
/* ------------------------------------------------------------------ */

/** Structural subset of a collider consumed by the numeric helpers. */
export interface ShapeSource {
  x: number;
  z: number;
  radius: number;
  shape?: 'circle' | 'capsule' | 'obb';
  halfLength?: number;
  halfWidth?: number;
  yaw?: number;
  ax?: number;
  az?: number;
  bx?: number;
  bz?: number;
}

export const SHAPE_CIRCLE = 0;
export const SHAPE_CAPSULE = 1;
export const SHAPE_OBB = 2;

/**
 * Standoff (m) the player's body keeps from thin rail capsules (`guardrail` /
 * `rail`) once a contact is resolved. The rail beam is a ~0.08-0.10 m section
 * centred on the capsule, so resting 0.04 m off the capsule leaves the body
 * 0.02-0.12 m clear of the visible rail without touching the collision skin.
 */
export const RAIL_CONTACT_SKIN = 0.04;

/**
 * Resolve the effective footprint shape of a collider-like source: explicit
 * `capsule`/`obb` shapes win, and legacy sources without `shape` that carry a
 * valid oriented box (halfLength/halfWidth/yaw) resolve as OBB. Anything else
 * (including invalid dimensions) falls back to a circle.
 */
export function shapeKindOf(c: ShapeSource): 0 | 1 | 2 {
  const shape = c.shape;
  if (shape === 'capsule') {
    if (
      typeof c.ax === 'number' &&
      typeof c.az === 'number' &&
      typeof c.bx === 'number' &&
      typeof c.bz === 'number' &&
      Number.isFinite(c.ax + c.az + c.bx + c.bz)
    ) {
      return SHAPE_CAPSULE;
    }
    return SHAPE_CIRCLE;
  }
  if (shape === 'obb' || shape === undefined) {
    if (
      typeof c.halfLength === 'number' &&
      typeof c.halfWidth === 'number' &&
      typeof c.yaw === 'number' &&
      c.halfLength > 0 &&
      c.halfWidth > 0 &&
      Number.isFinite(c.halfLength + c.halfWidth + c.yaw)
    ) {
      return SHAPE_OBB;
    }
  }
  return SHAPE_CIRCLE;
}

export interface Bounds2D {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

/** Allocation-free world AABB for a collider footprint (written to `out`). */
export function colliderBounds(c: ShapeSource, out: Bounds2D): Bounds2D {
  const kind = shapeKindOf(c);
  if (kind === SHAPE_CIRCLE) {
    const r = c.radius;
    out.minX = c.x - r;
    out.maxX = c.x + r;
    out.minZ = c.z - r;
    out.maxZ = c.z + r;
    return out;
  }
  if (kind === SHAPE_CAPSULE) {
    const ax = c.ax as number;
    const az = c.az as number;
    const bx = c.bx as number;
    const bz = c.bz as number;
    const r = c.radius;
    out.minX = (ax < bx ? ax : bx) - r;
    out.maxX = (ax > bx ? ax : bx) + r;
    out.minZ = (az < bz ? az : bz) - r;
    out.maxZ = (az > bz ? az : bz) + r;
    return out;
  }
  const sinY = Math.sin(c.yaw as number);
  const cosY = Math.cos(c.yaw as number);
  const hl = c.halfLength as number;
  const hw = c.halfWidth as number;
  const extX = Math.abs(sinY) * hl + Math.abs(cosY) * hw;
  const extZ = Math.abs(cosY) * hl + Math.abs(sinY) * hw;
  out.minX = c.x - extX;
  out.maxX = c.x + extX;
  out.minZ = c.z - extZ;
  out.maxZ = c.z + extZ;
  return out;
}

/** Distance from a point to a collider footprint outline (0 when inside). */
export function colliderPointDistance(px: number, pz: number, c: ShapeSource): number {
  const kind = shapeKindOf(c);
  if (kind === SHAPE_CIRCLE) {
    const d = Math.hypot(px - c.x, pz - c.z) - c.radius;
    return d > 0 ? d : 0;
  }
  if (kind === SHAPE_CAPSULE) {
    const ax = c.ax as number;
    const az = c.az as number;
    const bx = c.bx as number;
    const bz = c.bz as number;
    const abx = bx - ax;
    const abz = bz - az;
    const lenSq = abx * abx + abz * abz;
    let t = lenSq > 1e-12 ? ((px - ax) * abx + (pz - az) * abz) / lenSq : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = ax + abx * t;
    const qz = az + abz * t;
    const d = Math.hypot(px - qx, pz - qz) - c.radius;
    return d > 0 ? d : 0;
  }
  const sinY = Math.sin(c.yaw as number);
  const cosY = Math.cos(c.yaw as number);
  const dx = px - c.x;
  const dz = pz - c.z;
  const lf = dx * sinY + dz * cosY;
  const lr = dx * cosY - dz * sinY;
  const hl = c.halfLength as number;
  const hw = c.halfWidth as number;
  const df = Math.max(0, Math.abs(lf) - hl);
  const dr = Math.max(0, Math.abs(lr) - hw);
  return Math.hypot(df, dr);
}

/**
 * Allocation-free circle vs collider contact. Returns true on overlap and
 * writes the contact (normal pointing from the obstacle toward the circle
 * centre, overlap depth, contact point on the obstacle side) into `out`.
 */
export function colliderCircleContact(
  px: number,
  pz: number,
  radius: number,
  c: ShapeSource,
  out: CircleContact,
): boolean {
  const kind = shapeKindOf(c);
  if (kind === SHAPE_CIRCLE) {
    const dx = px - c.x;
    const dz = pz - c.z;
    const minDist = radius + c.radius;
    const distSq = dx * dx + dz * dz;
    if (distSq >= minDist * minDist) return false;
    const dist = Math.sqrt(distSq);
    let nx: number;
    let nz: number;
    if (dist < 1e-8) {
      nx = 1;
      nz = 0;
    } else {
      nx = dx / dist;
      nz = dz / dist;
    }
    out.nx = nx;
    out.nz = nz;
    out.penetration = minDist - dist;
    out.cx = px - nx * radius;
    out.cz = pz - nz * radius;
    return true;
  }
  if (kind === SHAPE_CAPSULE) {
    const ax = c.ax as number;
    const az = c.az as number;
    const bx = c.bx as number;
    const bz = c.bz as number;
    const abx = bx - ax;
    const abz = bz - az;
    const lenSq = abx * abx + abz * abz;
    let t = lenSq > 1e-12 ? ((px - ax) * abx + (pz - az) * abz) / lenSq : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = ax + abx * t;
    const qz = az + abz * t;
    const dx = px - qx;
    const dz = pz - qz;
    const minDist = radius + c.radius;
    const distSq = dx * dx + dz * dz;
    if (distSq >= minDist * minDist) return false;
    const dist = Math.sqrt(distSq);
    let nx: number;
    let nz: number;
    if (dist < 1e-8) {
      nx = 1;
      nz = 0;
    } else {
      nx = dx / dist;
      nz = dz / dist;
    }
    out.nx = nx;
    out.nz = nz;
    out.penetration = minDist - dist;
    out.cx = px - nx * radius;
    out.cz = pz - nz * radius;
    return true;
  }
  const sinY = Math.sin(c.yaw as number);
  const cosY = Math.cos(c.yaw as number);
  const dx = px - c.x;
  const dz = pz - c.z;
  const localF = dx * sinY + dz * cosY;
  const localR = dx * cosY - dz * sinY;
  const hl = c.halfLength as number;
  const hw = c.halfWidth as number;
  const nearF = localF < -hl ? -hl : localF > hl ? hl : localF;
  const nearR = localR < -hw ? -hw : localR > hw ? hw : localR;
  const dF = localF - nearF;
  const dR = localR - nearR;
  const d2 = dF * dF + dR * dR;
  let pen: number;
  let nF: number;
  let nR: number;
  if (d2 > 1e-8) {
    const dist = Math.sqrt(d2);
    if (dist >= radius) return false;
    pen = radius - dist;
    nF = dF / dist;
    nR = dR / dist;
  } else {
    const faceF = hl - Math.abs(localF);
    const faceR = hw - Math.abs(localR);
    if (faceF < faceR) {
      const sign = localF >= 0 ? 1 : -1;
      pen = faceF + radius;
      nF = sign;
      nR = 0;
    } else {
      const sign = localR >= 0 ? 1 : -1;
      pen = faceR + radius;
      nF = 0;
      nR = sign;
    }
  }
  out.nx = nF * sinY + nR * cosY;
  out.nz = nF * cosY - nR * sinY;
  out.penetration = pen;
  out.cx = px - out.nx * radius;
  out.cz = pz - out.nz * radius;
  return true;
}

export interface SweepHit {
  /** Earliest hit fraction in [0, 1] along the swept displacement. */
  t: number;
  /** Unit contact normal pointing from the obstacle toward the circle. */
  nx: number;
  nz: number;
  /** Contact point on the obstacle side at the moment of impact. */
  cx: number;
  cz: number;
}

function writeSweepHit(
  out: SweepHit,
  t: number,
  nx: number,
  nz: number,
  x0: number,
  z0: number,
  dx: number,
  dz: number,
  radius: number,
): void {
  out.t = t;
  out.nx = nx;
  out.nz = nz;
  out.cx = x0 + dx * t - nx * radius;
  out.cz = z0 + dz * t - nz * radius;
}

function sweepCircleCircleNum(
  x0: number,
  z0: number,
  dx: number,
  dz: number,
  radius: number,
  cx: number,
  cz: number,
  cr: number,
  out: SweepHit,
): boolean {
  const R = radius + cr;
  const ox = x0 - cx;
  const oz = z0 - cz;
  const distSq = ox * ox + oz * oz;
  if (distSq <= R * R) {
    let nx = 1;
    let nz = 0;
    const dist = Math.sqrt(distSq);
    if (dist > 1e-9) {
      nx = ox / dist;
      nz = oz / dist;
    } else {
      const sp = Math.hypot(dx, dz);
      if (sp > 1e-9) {
        nx = -dx / sp;
        nz = -dz / sp;
      }
    }
    writeSweepHit(out, 0, nx, nz, x0, z0, dx, dz, radius);
    return true;
  }
  const a = dx * dx + dz * dz;
  if (a < 1e-14) return false;
  const b = ox * dx + oz * dz;
  if (b >= 0) return false;
  const c = distSq - R * R;
  const disc = b * b - a * c;
  if (disc < 0) return false;
  const t = (-b - Math.sqrt(disc)) / a;
  if (t < 0 || t > 1) return false;
  let nx = (ox + dx * t) / R;
  let nz = (oz + dz * t) / R;
  const nl = Math.hypot(nx, nz);
  if (nl > 1e-9) {
    nx /= nl;
    nz /= nl;
  } else {
    nx = 1;
    nz = 0;
  }
  writeSweepHit(out, t, nx, nz, x0, z0, dx, dz, radius);
  return true;
}

function sweepCircleCapsuleNum(
  x0: number,
  z0: number,
  dx: number,
  dz: number,
  radius: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cr: number,
  out: SweepHit,
): boolean {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq < 1e-12) {
    return sweepCircleCircleNum(x0, z0, dx, dz, radius, ax, az, cr, out);
  }
  const R = radius + cr;
  // Start already inside the stadium?
  let u0 = ((x0 - ax) * abx + (z0 - az) * abz) / lenSq;
  u0 = u0 < 0 ? 0 : u0 > 1 ? 1 : u0;
  const qx0 = ax + abx * u0;
  const qz0 = az + abz * u0;
  const ox0 = x0 - qx0;
  const oz0 = z0 - qz0;
  const d0sq = ox0 * ox0 + oz0 * oz0;
  if (d0sq <= R * R) {
    let nx = 1;
    let nz = 0;
    const d0 = Math.sqrt(d0sq);
    if (d0 > 1e-9) {
      nx = ox0 / d0;
      nz = oz0 / d0;
    } else {
      const sp = Math.hypot(dx, dz);
      if (sp > 1e-9) {
        nx = -dx / sp;
        nz = -dz / sp;
      } else {
        const len0 = Math.sqrt(lenSq);
        nx = -abz / len0;
        nz = abx / len0;
      }
    }
    writeSweepHit(out, 0, nx, nz, x0, z0, dx, dz, radius);
    return true;
  }

  let bestT = 2;
  let bestNx = 0;
  let bestNz = 0;
  const a = dx * dx + dz * dz;
  if (a > 1e-14) {
    // Endpoint A cap.
    let ox = x0 - ax;
    let oz = z0 - az;
    let b = ox * dx + oz * dz;
    let c = ox * ox + oz * oz - R * R;
    let disc = b * b - a * c;
    if (disc >= 0 && b < 0) {
      const t = (-b - Math.sqrt(disc)) / a;
      if (t > 0 && t <= 1 && t < bestT) {
        const u = ((x0 + dx * t - ax) * abx + (z0 + dz * t - az) * abz) / lenSq;
        if (u <= 1e-5) {
          bestT = t;
          bestNx = (ox + dx * t) / R;
          bestNz = (oz + dz * t) / R;
        }
      }
    }
    // Endpoint B cap.
    ox = x0 - bx;
    oz = z0 - bz;
    b = ox * dx + oz * dz;
    c = ox * ox + oz * oz - R * R;
    disc = b * b - a * c;
    if (disc >= 0 && b < 0) {
      const t = (-b - Math.sqrt(disc)) / a;
      if (t > 0 && t <= 1 && t < bestT) {
        const u = ((x0 + dx * t - ax) * abx + (z0 + dz * t - az) * abz) / lenSq;
        if (u >= 1 - 1e-5) {
          bestT = t;
          bestNx = (ox + dx * t) / R;
          bestNz = (oz + dz * t) / R;
        }
      }
    }
  }
  // Side walls parallel to AB.
  const len = Math.sqrt(lenSq);
  const nx0 = -abz / len;
  const nz0 = abx / len;
  const sd = dx * nx0 + dz * nz0;
  if (Math.abs(sd) > 1e-12) {
    const s0 = (x0 - ax) * nx0 + (z0 - az) * nz0;
    const tPos = (R - s0) / sd;
    if (tPos > 0 && tPos <= 1 && tPos < bestT) {
      const u = ((x0 + dx * tPos - ax) * abx + (z0 + dz * tPos - az) * abz) / lenSq;
      if (u >= 0 && u <= 1) {
        bestT = tPos;
        bestNx = nx0;
        bestNz = nz0;
      }
    }
    const tNeg = (-R - s0) / sd;
    if (tNeg > 0 && tNeg <= 1 && tNeg < bestT) {
      const u = ((x0 + dx * tNeg - ax) * abx + (z0 + dz * tNeg - az) * abz) / lenSq;
      if (u >= 0 && u <= 1) {
        bestT = tNeg;
        bestNx = -nx0;
        bestNz = -nz0;
      }
    }
  }
  if (bestT > 1) return false;
  writeSweepHit(out, bestT, bestNx, bestNz, x0, z0, dx, dz, radius);
  return true;
}

function sweepCircleObbNum(
  x0: number,
  z0: number,
  dx: number,
  dz: number,
  radius: number,
  ox: number,
  oz: number,
  hl: number,
  hw: number,
  yaw: number,
  out: SweepHit,
): boolean {
  const sinY = Math.sin(yaw);
  const cosY = Math.cos(yaw);
  const wx0 = x0 - ox;
  const wz0 = z0 - oz;
  const f0 = wx0 * sinY + wz0 * cosY;
  const r0 = wx0 * cosY - wz0 * sinY;
  const df = dx * sinY + dz * cosY;
  const dr = dx * cosY - dz * sinY;

  // Start already touching / overlapping the rounded box?
  const cf = f0 < -hl ? -hl : f0 > hl ? hl : f0;
  const cr = r0 < -hw ? -hw : r0 > hw ? hw : r0;
  const of0 = f0 - cf;
  const or0 = r0 - cr;
  const d0sq = of0 * of0 + or0 * or0;
  if (d0sq <= radius * radius) {
    let nF: number;
    let nR: number;
    if (d0sq > 1e-12) {
      const d0 = Math.sqrt(d0sq);
      nF = of0 / d0;
      nR = or0 / d0;
    } else {
      const faceF = hl - Math.abs(f0);
      const faceR = hw - Math.abs(r0);
      if (faceF < faceR) {
        nF = f0 >= 0 ? 1 : -1;
        nR = 0;
      } else {
        nF = 0;
        nR = r0 >= 0 ? 1 : -1;
      }
    }
    const nx = nF * sinY + nR * cosY;
    const nz = nF * cosY - nR * sinY;
    writeSweepHit(out, 0, nx, nz, x0, z0, dx, dz, radius);
    return true;
  }

  const a = df * df + dr * dr;
  if (a < 1e-14) return false;
  let bestT = 2;
  let bestNF = 0;
  let bestNR = 0;

  // Flat faces (expanded by the circle radius).
  if (Math.abs(df) > 1e-12) {
    let t = (hl + radius - f0) / df;
    if (t > 0 && t <= 1 && t < bestT) {
      const rr = r0 + dr * t;
      if (rr >= -hw && rr <= hw) {
        bestT = t;
        bestNF = 1;
        bestNR = 0;
      }
    }
    t = (-hl - radius - f0) / df;
    if (t > 0 && t <= 1 && t < bestT) {
      const rr = r0 + dr * t;
      if (rr >= -hw && rr <= hw) {
        bestT = t;
        bestNF = -1;
        bestNR = 0;
      }
    }
  }
  if (Math.abs(dr) > 1e-12) {
    let t = (hw + radius - r0) / dr;
    if (t > 0 && t <= 1 && t < bestT) {
      const ff = f0 + df * t;
      if (ff >= -hl && ff <= hl) {
        bestT = t;
        bestNF = 0;
        bestNR = 1;
      }
    }
    t = (-hw - radius - r0) / dr;
    if (t > 0 && t <= 1 && t < bestT) {
      const ff = f0 + df * t;
      if (ff >= -hl && ff <= hl) {
        bestT = t;
        bestNF = 0;
        bestNR = -1;
      }
    }
  }

  // Rounded corners.
  const rSq = radius * radius;
  for (let ci = 0; ci < 4; ci++) {
    const sF = (ci & 1) === 0 ? 1 : -1;
    const sR = (ci & 2) === 0 ? 1 : -1;
    const kf = sF * hl;
    const kr = sR * hw;
    const qf = f0 - kf;
    const qr = r0 - kr;
    const b = qf * df + qr * dr;
    if (b >= 0) continue;
    const c = qf * qf + qr * qr - rSq;
    if (c <= 0) continue;
    const disc = b * b - a * c;
    if (disc < 0) continue;
    const t = (-b - Math.sqrt(disc)) / a;
    if (t <= 0 || t > 1 || t >= bestT) continue;
    const pf = f0 + df * t - kf;
    const pr = r0 + dr * t - kr;
    if (pf * sF >= -1e-6 && pr * sR >= -1e-6) {
      const pl = Math.hypot(pf, pr);
      if (pl > 1e-9) {
        bestT = t;
        bestNF = pf / pl;
        bestNR = pr / pl;
      }
    }
  }

  if (bestT > 1) return false;
  const nx = bestNF * sinY + bestNR * cosY;
  const nz = bestNF * cosY - bestNR * sinY;
  writeSweepHit(out, bestT, nx, nz, x0, z0, dx, dz, radius);
  return true;
}

/**
 * Analytic swept test of a circle moving from (x0,z0) by (dx,dz) against a
 * collider footprint. Finds the earliest time of impact t in [0,1] against the
 * Minkowski sum of the collider shape and the circle. Returns false on a miss.
 * Moving colliders should be evaluated in their own frame: subtract their
 * displacement from (dx,dz) before calling.
 */
export function sweepCircleCollider(
  x0: number,
  z0: number,
  dx: number,
  dz: number,
  radius: number,
  c: ShapeSource,
  out: SweepHit,
): boolean {
  const kind = shapeKindOf(c);
  if (kind === SHAPE_CIRCLE) {
    return sweepCircleCircleNum(x0, z0, dx, dz, radius, c.x, c.z, c.radius, out);
  }
  if (kind === SHAPE_CAPSULE) {
    return sweepCircleCapsuleNum(
      x0,
      z0,
      dx,
      dz,
      radius,
      c.ax as number,
      c.az as number,
      c.bx as number,
      c.bz as number,
      c.radius,
      out,
    );
  }
  return sweepCircleObbNum(
    x0,
    z0,
    dx,
    dz,
    radius,
    c.x,
    c.z,
    c.halfLength as number,
    c.halfWidth as number,
    c.yaw as number,
    out,
  );
}

function pointSegmentDistance(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  let t = lenSq > 1e-12 ? ((px - ax) * abx + (pz - az) * abz) / lenSq : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + abx * t), pz - (az + abz * t));
}

function segmentsProperlyIntersect(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number,
): boolean {
  const abx = bx - ax;
  const abz = bz - az;
  const cdx = dx - cx;
  const cdz = dz - cz;
  const o1 = abx * (cz - az) - abz * (cx - ax);
  const o2 = abx * (dz - az) - abz * (dx - ax);
  const o3 = cdx * (az - cz) - cdz * (ax - cx);
  const o4 = cdx * (bz - cz) - cdz * (bx - cx);
  return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
    ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
}

function segmentSegmentDistance(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number,
): number {
  if (segmentsProperlyIntersect(ax, az, bx, bz, cx, cz, dx, dz)) return 0;
  let best = pointSegmentDistance(ax, az, cx, cz, dx, dz);
  const d2 = pointSegmentDistance(bx, bz, cx, cz, dx, dz);
  if (d2 < best) best = d2;
  const d3 = pointSegmentDistance(cx, cz, ax, az, bx, bz);
  if (d3 < best) best = d3;
  const d4 = pointSegmentDistance(dx, dz, ax, az, bx, bz);
  if (d4 < best) best = d4;
  return best;
}

/** True when segment (x0,z0)-(x1,z1) touches the axis-aligned box (slab test). */
function segmentTouchesAabb(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
): boolean {
  let tMin = 0;
  let tMax = 1;
  const dx = x1 - x0;
  const dz = z1 - z0;
  /* X slab */
  if (Math.abs(dx) < 1e-12) {
    if (x0 < minX || x0 > maxX) return false;
  } else {
    let t1 = (minX - x0) / dx;
    let t2 = (maxX - x0) / dx;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }
  /* Z slab */
  if (Math.abs(dz) < 1e-12) {
    if (z0 < minZ || z0 > maxZ) return false;
  } else {
    let t1 = (minZ - z0) / dz;
    let t2 = (maxZ - z0) / dz;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }
  return true;
}

function pointBoxDistance(px: number, pz: number, halfX: number, halfZ: number): number {
  const dx = Math.abs(px) - halfX;
  const dz = Math.abs(pz) - halfZ;
  return dx > 0 || dz > 0 ? Math.hypot(dx > 0 ? dx : 0, dz > 0 ? dz : 0) : 0;
}

/**
 * Distance from the swept segment (x0,z0)-(x1,z1) to a collider footprint
 * (0 when the segment crosses or touches the shape). Allocation-free; used by
 * swept broadphase queries so only plausible TOI candidates reach narrowphase.
 */
export function segmentColliderDistance(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  c: ShapeSource,
): number {
  const kind = shapeKindOf(c);
  if (kind === SHAPE_CIRCLE) {
    const d = pointSegmentDistance(c.x, c.z, x0, z0, x1, z1) - c.radius;
    return d > 0 ? d : 0;
  }
  if (kind === SHAPE_CAPSULE) {
    const d =
      segmentSegmentDistance(
        x0,
        z0,
        x1,
        z1,
        c.ax as number,
        c.az as number,
        c.bx as number,
        c.bz as number,
      ) - c.radius;
    return d > 0 ? d : 0;
  }
  const sinY = Math.sin(c.yaw as number);
  const cosY = Math.cos(c.yaw as number);
  const dx0 = x0 - c.x;
  const dz0 = z0 - c.z;
  const lf0 = dx0 * sinY + dz0 * cosY;
  const lr0 = dx0 * cosY - dz0 * sinY;
  const dx1 = x1 - c.x;
  const dz1 = z1 - c.z;
  const lf1 = dx1 * sinY + dz1 * cosY;
  const lr1 = dx1 * cosY - dz1 * sinY;
  const hl = c.halfLength as number;
  const hw = c.halfWidth as number;
  if (segmentTouchesAabb(lf0, lr0, lf1, lr1, -hl, -hw, hl, hw)) return 0;
  let best = pointBoxDistance(lf0, lr0, hl, hw);
  const d1 = pointBoxDistance(lf1, lr1, hl, hw);
  if (d1 < best) best = d1;
  const c0 = pointSegmentDistance(-hl, -hw, lf0, lr0, lf1, lr1);
  if (c0 < best) best = c0;
  const c1 = pointSegmentDistance(hl, -hw, lf0, lr0, lf1, lr1);
  if (c1 < best) best = c1;
  const c2 = pointSegmentDistance(hl, hw, lf0, lr0, lf1, lr1);
  if (c2 < best) best = c2;
  const c3 = pointSegmentDistance(-hl, hw, lf0, lr0, lf1, lr1);
  if (c3 < best) best = c3;
  return best;
}

/** Closest point on a closed/unclosed polyline within maxDistance (for QA/road queries). */
export function closestPointOnPolyline(
  px: number,
  pz: number,
  points: readonly Point2[],
  closed: boolean,
  out: { x: number; z: number; index: number; t: number; distance: number },
): boolean {
  const n = points.length;
  if (n === 0) return false;
  const segCount = closed ? n : n - 1;
  if (segCount <= 0) {
    out.x = points[0].x;
    out.z = points[0].z;
    out.index = 0;
    out.t = 0;
    out.distance = Math.hypot(px - out.x, pz - out.z);
    return true;
  }
  let best = Infinity;
  for (let i = 0; i < segCount; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const lenSq = abx * abx + abz * abz;
    let t = lenSq > 1e-12 ? ((px - a.x) * abx + (pz - a.z) * abz) / lenSq : 0;
    t = clampNum(t, 0, 1);
    const qx = a.x + abx * t;
    const qz = a.z + abz * t;
    const d = Math.hypot(px - qx, pz - qz);
    if (d < best) {
      best = d;
      out.x = qx;
      out.z = qz;
      out.index = i;
      out.t = t;
      out.distance = d;
    }
  }
  return true;
}
