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
