"""Shared procedural geometry helpers for the HORIZON DRIVE fleet builder.

Blender coordinates: -Y = forward, +X = car left, +Z = up.
Pure-bmesh builders only (no heavy modifiers), deterministic, tuned for low
vertex counts so the exported GLBs stay inside the byte budget.
"""
import math

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

import car_lib

TAU = math.pi * 2
RAD = math.radians


# ----------------------------------------------------------------------------
# numeric helpers
# ----------------------------------------------------------------------------

def lerp(a, b, t):
    return a + (b - a) * t


def clamp(v, lo, hi):
    return lo if v < lo else hi if v > hi else v


def smoothstep(e0, e1, x):
    if e1 == e0:
        return 0.0 if x < e0 else 1.0
    t = clamp((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def linspace(a, b, n):
    if n <= 1:
        return [a]
    return [a + (b - a) * i / (n - 1.0) for i in range(n)]


class Curve1D:
    """Cubic Hermite interpolation (Catmull-Rom tangents) through sorted
    (t, value) points. `value` may be a scalar or a tuple of scalars."""

    def __init__(self, pts):
        self.ts = [float(p[0]) for p in pts]
        vs = [p[1] for p in pts]
        self.tup = isinstance(vs[0], (tuple, list, Vector))
        self.vs = [tuple(v) if self.tup else (float(v),) for v in vs]
        n = len(self.ts)
        self.ms = []
        for i in range(n):
            if n == 1:
                self.ms.append(tuple(0.0 for _ in self.vs[0]))
            elif i == 0:
                dt = self.ts[1] - self.ts[0]
                self.ms.append(tuple((self.vs[1][k] - self.vs[0][k]) / dt for k in range(len(self.vs[0]))))
            elif i == n - 1:
                dt = self.ts[-1] - self.ts[-2]
                self.ms.append(tuple((self.vs[-1][k] - self.vs[-2][k]) / dt for k in range(len(self.vs[0]))))
            else:
                dt = self.ts[i + 1] - self.ts[i - 1]
                self.ms.append(tuple((self.vs[i + 1][k] - self.vs[i - 1][k]) / dt for k in range(len(self.vs[0]))))

    def eval(self, t):
        ts = self.ts
        n = len(ts)
        if t <= ts[0]:
            v = self.vs[0]
            return v if self.tup else v[0]
        if t >= ts[-1]:
            v = self.vs[-1]
            return v if self.tup else v[0]
        lo, hi = 0, n - 1
        while hi - lo > 1:
            mid = (lo + hi) // 2
            if ts[mid] <= t:
                lo = mid
            else:
                hi = mid
        h = ts[hi] - ts[lo]
        s = (t - ts[lo]) / h
        s2, s3 = s * s, s * s * s
        h00 = 2 * s3 - 3 * s2 + 1
        h10 = s3 - 2 * s2 + s
        h01 = -2 * s3 + 3 * s2
        h11 = s3 - s2
        out = []
        for k in range(len(self.vs[0])):
            out.append(h00 * self.vs[lo][k] + h10 * h * self.ms[lo][k] +
                       h01 * self.vs[hi][k] + h11 * h * self.ms[hi][k])
        return tuple(out) if self.tup else out[0]


# ----------------------------------------------------------------------------
# raw mesh helpers
# ----------------------------------------------------------------------------

def obj_raw(name, bm, M=None):
    """Mesh object from bmesh without touching face winding."""
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    if M is not None:
        me.materials.append(M)
    return ob


def grid_surface(name, rows, M, thickness=0.0, smooth=60, recalc=False):
    """Quad surface through rows (list of rows of Vector). With thickness > 0
    the grid is extruded along -normal into a closed slab. Winding is kept
    as given (rows i, cols j); pass reverse=True to flip."""
    ni = len(rows)
    nj = len(rows[0])
    bm = bmesh.new()
    top = [[bm.verts.new(Vector(p)) for p in row] for row in rows]
    for i in range(ni - 1):
        for j in range(nj - 1):
            bm.faces.new((top[i][j], top[i][j + 1], top[i + 1][j + 1], top[i + 1][j]))
    if thickness > 0.0:
        nrms = _grid_vertex_normals(rows)
        bot = []
        for i in range(ni):
            row = []
            for j in range(nj):
                row.append(bm.verts.new(rows[i][j] - nrms[i][j] * thickness))
            bot.append(row)
        for i in range(ni - 1):
            for j in range(nj - 1):
                bm.faces.new((bot[i][j], bot[i + 1][j], bot[i + 1][j + 1], bot[i][j + 1]))
        for j in range(nj - 1):
            bm.faces.new((top[0][j], bot[0][j], bot[0][j + 1], top[0][j + 1]))
            bm.faces.new((top[ni - 1][j], top[ni - 1][j + 1], bot[ni - 1][j + 1], bot[ni - 1][j]))
        for i in range(ni - 1):
            bm.faces.new((top[i][0], top[i + 1][0], bot[i + 1][0], bot[i][0]))
            bm.faces.new((top[i][nj - 1], bot[i][nj - 1], bot[i + 1][nj - 1], top[i + 1][nj - 1]))
    if recalc:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = obj_raw(name, bm, M)
    if smooth:
        car_lib.shade_smooth(ob, smooth)
    return ob


def _grid_vertex_normals(rows):
    ni = len(rows)
    nj = len(rows[0])
    nrms = [[Vector((0, 0, 0)) for _ in range(nj)] for _ in range(ni)]
    for i in range(ni - 1):
        for j in range(nj - 1):
            p00 = Vector(rows[i][j])
            p01 = Vector(rows[i][j + 1])
            p10 = Vector(rows[i + 1][j])
            p11 = Vector(rows[i + 1][j + 1])
            n = (p01 - p00).cross(p10 - p00) + (p11 - p01).cross(p10 - p11) * -1.0
            n = (p11 - p00).cross(p10 - p01)
            if n.length < 1e-12:
                n = (p01 - p00).cross(p10 - p00)
            if n.length < 1e-12:
                continue
            n.normalize()
            nrms[i][j] += n
            nrms[i][j + 1] += n
            nrms[i + 1][j] += n
            nrms[i + 1][j + 1] += n
    for i in range(ni):
        for j in range(nj):
            n = nrms[i][j]
            nrms[i][j] = n.normalized() if n.length > 1e-9 else Vector((0, 0, 1))
    return nrms


def revolve_x(name, profile, M, segments=40, loc=(0.0, 0.0, 0.0), mod=None,
              smooth=55, closed=True, recalc=True):
    """Revolve (x, r) profile rings around the local X axis. `closed` wraps
    the last profile ring back to the first. mod(j, k, x, r) -> dr lets
    callers add tread-block modulation."""
    bm = bmesh.new()
    rings = []
    for k, (x, r) in enumerate(profile):
        ring = []
        for j in range(segments):
            a = TAU * j / segments
            rr = r + (mod(j, k, x, r) if mod else 0.0)
            ring.append(bm.verts.new((loc[0] + x, loc[1] + rr * math.cos(a),
                                      loc[2] + rr * math.sin(a))))
        rings.append(ring)
    pairs = list(zip(rings, rings[1:]))
    if closed:
        pairs.append((rings[-1], rings[0]))
    for a, b in pairs:
        for j in range(segments):
            j2 = (j + 1) % segments
            bm.faces.new((a[j], b[j], b[j2], a[j2]))
    if recalc:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = obj_raw(name, bm, M)
    car_lib.shade_smooth(ob, smooth)
    return ob


# ----------------------------------------------------------------------------
# multi-primitive builders (one object, many parts, cheap)
# ----------------------------------------------------------------------------

AXIS_ROT = {'X': (0.0, math.pi / 2, 0.0), 'Y': (math.pi / 2, 0.0, 0.0),
            'Z': (0.0, 0.0, 0.0)}


def boxes_mesh(name, boxes, M, smooth=35):
    """Many boxes in one mesh: boxes = [(size, loc, rot), ...] or
    (size, loc) or (size, loc, rot, axis) where axis in 'XYZ' replaces rot."""
    bm = bmesh.new()
    for item in boxes:
        size, loc = item[0], item[1]
        rot = item[2] if len(item) > 2 else (0.0, 0.0, 0.0)
        if len(item) > 3 and item[3] is not None:
            rot = AXIS_ROT[item[3]]
        m = (Matrix.Translation(Vector(loc)) @
             Euler(rot, 'XYZ').to_matrix().to_4x4() @
             Matrix.Diagonal((size[0], size[1], size[2], 1.0)))
        bmesh.ops.create_cube(bm, size=1.0, matrix=m)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = obj_raw(name, bm, M)
    if smooth:
        car_lib.shade_smooth(ob, smooth)
    return ob


def cyls_mesh(name, items, M, verts=12, smooth=40):
    """Many cylinders in one mesh: items = [(radius, depth, loc, axis), ...]"""
    bm = bmesh.new()
    for (radius, depth, loc, axis) in items:
        m = (Matrix.Translation(Vector(loc)) @
             Euler(AXIS_ROT[axis], 'XYZ').to_matrix().to_4x4())
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=verts,
                              radius1=radius, radius2=radius, depth=depth, matrix=m)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = obj_raw(name, bm, M)
    if smooth:
        car_lib.shade_smooth(ob, smooth)
    return ob


def torus_mesh(name, items, M, axis='Y', major_seg=24, minor_seg=6, smooth=60):
    """Many tori in one mesh: items = [(major, minor, loc), ...]"""
    bm = bmesh.new()
    rot = Euler(AXIS_ROT[axis], 'XYZ').to_matrix().to_4x4()
    for (major, minor, loc) in items:
        mat = Matrix.Translation(Vector(loc)) @ rot
        rings = []
        for i in range(major_seg):
            u = TAU * i / major_seg
            ring = []
            for j in range(minor_seg):
                v = TAU * j / minor_seg
                rr = major + minor * math.cos(v)
                p = Vector((rr * math.cos(u), rr * math.sin(u), minor * math.sin(v)))
                ring.append(bm.verts.new(mat @ p))
            rings.append(ring)
        for i in range(major_seg):
            a = rings[i]
            b = rings[(i + 1) % major_seg]
            for j in range(minor_seg):
                j2 = (j + 1) % minor_seg
                bm.faces.new((a[j], a[j2], b[j2], b[j]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = obj_raw(name, bm, M)
    if smooth:
        car_lib.shade_smooth(ob, smooth)
    return ob


def beam_between(name, p0, p1, w, d, M, bevel_w=0.0, smooth=55, bevel_seg=1):
    """Box beam of cross-section w x d running from p0 to p1."""
    p0 = Vector(p0)
    p1 = Vector(p1)
    axis = p1 - p0
    length = axis.length
    z = axis.normalized()
    ref = Vector((0.0, 0.0, 1.0)) if abs(z.z) < 0.9 else Vector((0.0, 1.0, 0.0))
    x = ref.cross(z)
    x.normalize()
    y = z.cross(x)
    y.normalize()
    rot = Matrix((x, y, z)).transposed().to_4x4()
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.transform(bm, matrix=Matrix.Diagonal((w, d, length, 1.0)), verts=bm.verts)
    mid = (p0 + p1) * 0.5
    bmesh.ops.transform(bm, matrix=Matrix.Translation(mid) @ rot, verts=bm.verts)
    ob = car_lib.obj_from_bm(name, bm, M)
    if bevel_w > 0:
        car_lib.bevel(ob, bevel_w, bevel_seg)
    car_lib.shade_smooth(ob, smooth)
    return ob


def prism_x(name, pts_yz, x0, x1, M, smooth=35):
    """Extruded (y, z) polygon between x0 and x1."""
    bm = bmesh.new()
    n = len(pts_yz)
    a = [bm.verts.new((x0, y, z)) for (y, z) in pts_yz]
    b = [bm.verts.new((x1, y, z)) for (y, z) in pts_yz]
    bm.faces.new(a)
    bm.faces.new(list(reversed(b)))
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((a[i], a[j], b[j], b[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = obj_raw(name, bm, M)
    if smooth:
        car_lib.shade_smooth(ob, smooth)
    return ob


def prism_y(name, pts_xz, y0, y1, M, smooth=35):
    """Extruded (x, z) polygon between y0 and y1."""
    bm = bmesh.new()
    n = len(pts_xz)
    a = [bm.verts.new((x, y0, z)) for (x, z) in pts_xz]
    b = [bm.verts.new((x, y1, z)) for (x, z) in pts_xz]
    bm.faces.new(a)
    bm.faces.new(list(reversed(b)))
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((a[i], a[j], b[j], b[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = obj_raw(name, bm, M)
    if smooth:
        car_lib.shade_smooth(ob, smooth)
    return ob


def arch_prism_y(name, centre, r0, r1, a0, a1, y0, y1, M, segs=10):
    """Annular sector (y, z) polygon extruded along Y (useful for arch
    liners, mud flaps, grab handles, gauge bezels)."""
    pts = []
    for i in range(segs + 1):
        a = a0 + (a1 - a0) * i / segs
        pts.append((centre[0] + r1 * math.cos(a), centre[1] + r1 * math.sin(a)))
    for i in range(segs, -1, -1):
        a = a0 + (a1 - a0) * i / segs
        pts.append((centre[0] + r0 * math.cos(a), centre[1] + r0 * math.sin(a)))
    return prism_y(name, pts, y0, y1, M)


# ----------------------------------------------------------------------------
# analytic greenhouse surface
# ----------------------------------------------------------------------------

# section control points (index k, x-fraction s, height-fraction f)
SECTION = [(0.0, 1.0), (0.62, 0.985), (0.88, 0.86), (0.955, 0.52),
           (0.988, 0.10), (1.0, 0.0)]
T_BELT = 5.0


class Greenhouse:
    """Smooth car greenhouse: stations (y, half_base_width, base_z, top_z)
    interpolated with splines across y, dome section interpolated in t in
    [-5, 5] (0 = roof centreline, +-5 = beltline)."""

    def __init__(self, stations):
        self.stations = [tuple(s) for s in stations]
        self.y0 = self.stations[0][0]
        self.y1 = self.stations[-1][0]
        self.curve = Curve1D([(s[0], (s[1], s[2], s[3])) for s in self.stations])
        self.sec = Curve1D([(float(i), (s, f)) for i, (s, f) in enumerate(SECTION)])

    def params(self, y):
        return self.curve.eval(clamp(y, self.y0, self.y1))

    def _pt(self, y, t):
        wb, base, top = self.params(y)
        tt = clamp(abs(t), 0.0, 5.0)
        s, f = self.sec.eval(tt)
        s = clamp(s, 0.0, 1.0)
        f = max(0.0, f)
        x = (wb * s) if t >= 0.0 else -(wb * s)
        return Vector((x, y, base + (top - base) * f))

    def nrm(self, y, t):
        sgn = 1.0 if t >= 0.0 else -1.0
        tt = abs(t)
        e = 0.05
        hi = clamp(tt + e, 0.0, 5.0)
        lo = clamp(tt - e, 0.0, 5.0)
        ds = self._pt(y, sgn * hi) - self._pt(y, sgn * lo)
        tc = sgn * clamp(tt, 0.02, 4.95)
        yc = clamp(y, self.y0 + 0.02, self.y1 - 0.02)
        dy = self._pt(min(yc + 0.02, self.y1), tc) - self._pt(max(yc - 0.02, self.y0), tc)
        n = ds.cross(dy) * sgn
        if n.length < 1e-9:
            return Vector((0.0, 0.0, 1.0))
        n.normalize()
        return n

    def pt(self, y, t, offset=0.0):
        p = self._pt(y, t)
        if offset:
            p = p + self.nrm(y, t) * offset
        return p

    def x_at(self, y, t):
        return self._pt(y, t).x

    def top_at(self, y):
        return self._pt(y, 0.0).z

    # -- builders ---------------------------------------------------------
    def glass_sheet(self, name, M, ny=34, ts=None, skirt=0.03, smooth=60):
        if ts is None:
            ts = [-5.0, -4.3, -3.4, -2.5, -1.7, -0.85, 0.0, 0.85, 1.7, 2.5, 3.4, 4.3, 5.0]
        ys = linspace(self.y0, self.y1, ny)
        rows = []
        for y in ys:
            row = []
            for t in ts:
                p = self._pt(y, t)
                if abs(t) >= 4.999 and skirt:
                    p = Vector((p.x * 1.004, p.y, p.z - skirt))
                row.append(p)
            rows.append(row)
        return grid_surface(name, rows, M, smooth=smooth)

    def patch(self, name, y0, y1, ny, t_lo, t_hi, nt, M, offset=0.0,
              thickness=0.006, smooth=60, rise=None):
        """Solid raised panel (roof skin, sunroof, bonnet-style panel).
        t_lo / t_hi may be callables of y; rise(y, t) adds extra height."""
        ys = linspace(y0, y1, ny)
        bm = bmesh.new()
        top, bot = [], []
        for y in ys:
            a = t_lo(y) if callable(t_lo) else t_lo
            b = t_hi(y) if callable(t_hi) else t_hi
            rt, rb = [], []
            for t in linspace(a, b, nt):
                n = self.nrm(y, t)
                p = self._pt(y, t)
                off = offset + (rise(y, t) if rise else 0.0)
                rt.append(bm.verts.new(p + n * off))
                rb.append(bm.verts.new(p + n * (off - thickness)))
            top.append(rt)
            bot.append(rb)
        for i in range(ny - 1):
            for j in range(nt - 1):
                bm.faces.new((top[i][j], top[i][j + 1], top[i + 1][j + 1], top[i + 1][j]))
                bm.faces.new((bot[i][j], bot[i + 1][j], bot[i + 1][j + 1], bot[i][j + 1]))
        for i in range(ny - 1):
            bm.faces.new((top[i][0], top[i + 1][0], bot[i + 1][0], bot[i][0]))
            bm.faces.new((top[i][nt - 1], bot[i][nt - 1], bot[i + 1][nt - 1], top[i + 1][nt - 1]))
        for j in range(nt - 1):
            bm.faces.new((top[0][j], bot[0][j], bot[0][j + 1], top[0][j + 1]))
            bm.faces.new((top[ny - 1][j], top[ny - 1][j + 1], bot[ny - 1][j + 1], bot[ny - 1][j]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        ob = obj_raw(name, bm, M)
        if smooth:
            car_lib.shade_smooth(ob, smooth)
        return ob

    def ribbon(self, name, path, half_w, thickness, M, offset=0.0, n=12,
               profile=None, taper_ends=0.0, smooth=55, width_fn=None):
        """Trim / pillar ribbon following a path in (y, t) parameter space.
        half_w & thickness are metres; width_fn(u) scales half_w along the
        ribbon (u in 0..1). The profile is a closed cross-section loop:
        (lateral fraction in -1..1, height fraction * thickness) where
        negative heights sink into the shell."""
        if profile is None:
            profile = [(-1.0, -0.30), (-1.0, 0.02), (-0.80, 0.60), (-0.40, 0.92),
                       (0.0, 1.0), (0.40, 0.92), (0.80, 0.60), (1.0, 0.02),
                       (1.0, -0.30)]
        ys = [p[0] for p in path]
        ts = [p[1] for p in path]
        cy = Curve1D([(i, ys[i]) for i in range(len(ys))])
        ct = Curve1D([(i, ts[i]) for i in range(len(ts))])
        us = linspace(0.0, len(ys) - 1.0, n)
        pts, nrms = [], []
        for u in us:
            y = clamp(cy.eval(u), self.y0, self.y1)
            t = clamp(ct.eval(u), -5.0, 5.0)
            pts.append(self._pt(y, t))
            nrms.append(self.nrm(y, t))
        prof = [(a, b * thickness) for (a, b) in profile]
        bm = bmesh.new()
        rings = []
        npts = len(pts)
        for i in range(npts):
            if i == 0:
                T = pts[1] - pts[0]
            elif i == npts - 1:
                T = pts[-1] - pts[-2]
            else:
                T = pts[i + 1] - pts[i - 1]
            if T.length < 1e-7:
                T = Vector((0.0, 1.0, 0.0))
            T.normalize()
            N = nrms[i]
            L = N.cross(T)
            if L.length < 1e-6:
                L = Vector((1.0, 0.0, 0.0))
            L.normalize()
            hw = half_w
            uu = i / max(1.0, npts - 1.0)
            if width_fn is not None:
                hw *= width_fn(uu)
            if taper_ends > 0.0:
                tt = min(i, npts - 1 - i) / max(1.0, taper_ends * (npts - 1))
                hw *= clamp(tt, 0.35, 1.0)
            ring = []
            for (a, h) in prof:
                ring.append(bm.verts.new(pts[i] + N * offset + L * (a * hw) + N * h))
            rings.append(ring)
        m = len(prof)
        for a, b in zip(rings, rings[1:]):
            for j in range(m):
                j2 = (j + 1) % m
                bm.faces.new((a[j], a[j2], b[j2], b[j]))
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        ob = obj_raw(name, bm, M)
        car_lib.shade_smooth(ob, smooth)
        return ob


# ----------------------------------------------------------------------------
# surface helpers on the painted body
# ----------------------------------------------------------------------------

def surf(body, origin, direction):
    ok, loc, nrm, _ = body.ray_cast(Vector(origin), Vector(direction).normalized())
    if not ok:
        raise RuntimeError(f'ray missed at {tuple(round(v, 3) for v in origin)} dir {direction}')
    return loc, nrm


def surf_ok(body, origin, direction):
    ok, loc, nrm, _ = body.ray_cast(Vector(origin), Vector(direction).normalized())
    return (loc, nrm) if ok else None


def top_z(body, x, y, z0=4.0):
    loc, nrm = surf(body, (x, y, z0), (0.0, 0.0, -1.0))
    return loc.z


def top_blister(name, body, x0, x1, y0, y1, nx, ny, height, M, edge=0.2,
                offset=0.0015, shape='dome', smooth=60, z_fn=None):
    """Raised paint blister following the body top surface (power dome,
    spine crease, fender bulge). Height falls to zero at the patch border so
    it blends into the shell without a seam."""
    rows = []
    for i in range(ny + 1):
        v = i / ny
        y = lerp(y0, y1, v)
        row = []
        for j in range(nx + 1):
            u = j / nx
            x = lerp(x0, x1, u)
            d = min(u, 1.0 - u, v, 1.0 - v)
            if shape == 'plateau':
                k = smoothstep(0.0, edge * 0.55, d)
            elif shape == 'ridge':
                k = smoothstep(0.0, edge, min(u, 1.0 - u)) * smoothstep(0.0, edge, min(v, 1.0 - v))
            else:
                k = smoothstep(0.0, edge, d)
            k = k * k * (3.0 - 2.0 * k) if shape == 'plateau' else k
            z = top_z(body, x, y) if z_fn is None else z_fn(x, y)
            row.append(Vector((x, y, z + offset + height * k)))
        rows.append(row)
    # winding: rows i -> +y, cols j -> +x  => (i,j),(i,j+1),(i+1,j+1),(i+1,j) faces up
    return grid_surface(name, rows, M, thickness=0.0, smooth=smooth, recalc=False)


def arch_flare(name, body, sx, axle_y, wheel_z, radius, M, radial=0.07,
               proud=0.03, a0=-0.06, a1=math.pi + 0.06, segs=22,
               profile=None, x_fallback=None, smooth=50):
    """Body-hugging fender flare around a wheel cut-out. Profile entries are
    (dr, dx): radial offset from the cut edge (m) and outward X offset (m)."""
    if profile is None:
        profile = [(-0.030, -0.006), (-0.016, proud * 0.62), (0.006, proud),
                   (radial * 0.42, proud * 0.84), (radial * 0.80, proud * 0.36),
                   (radial * 1.04, -0.006)]
    if x_fallback is None:
        x_fallback = abs(surf(body, (sx * 3.0, axle_y, wheel_z + radius + radial * 0.9), (-sx, 0, 0))[0].x)
    bm = bmesh.new()
    rings = []
    for i in range(segs + 1):
        a = a0 + (a1 - a0) * i / segs
        ca, sa = math.cos(a), math.sin(a)
        # sample the painted shell just outside the cut edge at this angle
        r_s = radius + max(0.014, radial * 0.55)
        ok = surf_ok(body, (sx * 3.0, axle_y - r_s * ca, wheel_z + r_s * sa), (-sx, 0, 0))
        xb = abs(ok[0].x) if ok else x_fallback
        ring = []
        for (dr, dx) in profile:
            r = radius + dr
            y = axle_y - r * ca
            z = wheel_z + r * sa
            ring.append(bm.verts.new((sx * (xb + dx), y, z)))
        rings.append(ring)
    m = len(profile)
    for r0, r1 in zip(rings, rings[1:]):
        for j in range(m - 1):
            bm.faces.new((r0[j], r0[j + 1], r1[j + 1], r1[j]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = obj_raw(name, bm, M)
    car_lib.shade_smooth(ob, smooth)
    return ob
