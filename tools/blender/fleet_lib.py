"""HORIZON DRIVE fleet builder library — parameterized bodies, wheels and
driver-eye interiors for every vehicle in the launch roster.

Blender coordinates: -Y = forward, +X = car left, +Z = up.
After glTF Y-up export: +Z = forward, +Y = up, +X = car left.
"""
import math

import bpy
import bmesh
from mathutils import Vector, Matrix, Euler

import car_lib

TAU = math.pi * 2


# ----------------------------------------------------------------------------
# materials
# ----------------------------------------------------------------------------

def make_fleet_materials():
    M = car_lib.make_materials()
    # Brighter than pure black so cockpit shapes read in the driver POV.
    M['Interior'] = car_lib.mat('Interior', (0.065, 0.068, 0.078), metallic=0.0, rough=0.72)
    M['InteriorAccent'] = car_lib.mat('InteriorAccent', (0.27, 0.28, 0.31),
                                      metallic=0.85, rough=0.32)
    M['InteriorScreen'] = car_lib.mat('InteriorScreen', (0.012, 0.018, 0.024),
                                      metallic=0.2, rough=0.15,
                                      emission=(0.10, 0.34, 0.58), strength=1.1)
    M['InteriorGlow'] = car_lib.mat('InteriorGlow', (0.70, 0.24, 0.04),
                                    metallic=0.1, rough=0.3,
                                    emission=(1.0, 0.42, 0.08), strength=2.4)
    M['Seat'] = car_lib.mat('Seat', (0.090, 0.048, 0.038), metallic=0.0, rough=0.62)
    M['BedLiner'] = car_lib.mat('BedLiner', (0.024, 0.025, 0.028), metallic=0.0, rough=0.88)
    M['Mirror'] = car_lib.mat('Mirror', (0.14, 0.16, 0.20), metallic=1.0, rough=0.04)
    return M


# ----------------------------------------------------------------------------
# small geometry helpers
# ----------------------------------------------------------------------------

def beam_between(name, p0, p1, w, d, M, bevel_w=0.0, smooth=30):
    """Box beam of cross-section w x d running from p0 to p1 (local Z = axis)."""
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
        car_lib.bevel(ob, bevel_w, 2)
    car_lib.shade_smooth(ob, smooth)
    return ob


def arch_flare(name, sx, wheel_x, axle_y, z_c, radius, out_x, M, width=0.085,
               depth=0.055, segs=18):
    """Black wheel-arch eyebrow strip around the top half of a wheel."""
    bm = bmesh.new()
    rings = []
    for i in range(segs + 1):
        a = math.pi * i / segs
        cy = axle_y - radius * math.cos(a)
        cz = z_c + radius * math.sin(a)
        ring = []
        for (dx, dr) in ((0.0, -depth * 0.5), (width * 0.42, -depth * 0.35),
                         (width * 0.5, depth * 0.5), (-width * 0.12, depth * 0.5)):
            rr = radius + dr
            ring.append(bm.verts.new((
                sx * (out_x + dx),
                axle_y - rr * math.cos(a),
                z_c + rr * math.sin(a),
            )))
        rings.append(ring)
    for ra, rb in zip(rings, rings[1:]):
        for j in range(4):
            j2 = (j + 1) % 4
            bm.faces.new((ra[j], ra[j2], rb[j2], rb[j]))
    # end caps
    bm.faces.new(rings[0])
    bm.faces.new(list(reversed(rings[-1])))
    ob = car_lib.obj_from_bm(name, bm, M)
    car_lib.shade_smooth(ob, 38)
    return ob


# ----------------------------------------------------------------------------
# body + wheel wells
# ----------------------------------------------------------------------------

def build_fleet_body(M, cfg):
    """Loft the paint shell from cfg['stations'] and cut wheel arches."""
    stations = cfg['stations']
    sections = [car_lib.body_section(*s) for s in stations]
    body = car_lib.loft('BodyShell', sections, M['Paint'], closed=True, cap=True,
                        subsurf_levels=2, smooth=30)
    body.name = 'BodyShell'
    cuts = []
    for sx in (1, -1):
        # cutter spans [wheel_x - 0.35, wheel_x + 0.55] so the dark well cup
        # (inner cap at wheel_x - 0.30) always covers the cut's inner wall.
        cx = sx * (cfg['track'] * 0.5 + 0.10)
        for axle_y, r in ((cfg['front_axle_y'], cfg['arch_f']),
                          (cfg['rear_axle_y'], cfg['arch_r'])):
            bm = bmesh.new()
            bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=48,
                                  radius1=r, radius2=r, depth=0.90)
            bmesh.ops.transform(
                bm,
                matrix=Matrix.Translation(Vector((cx, axle_y, cfg['wheel_radius']))) @
                Euler((0, math.pi / 2, 0), 'XYZ').to_matrix().to_4x4(),
                verts=bm.verts)
            cut = car_lib.obj_from_bm(f'arch_cut_{sx}_{axle_y}', bm)
            cuts.append(cut)
            mod = body.modifiers.new('arch', 'BOOLEAN')
            mod.operation = 'DIFFERENCE'
            mod.solver = 'EXACT'
            mod.object = cut
            car_lib.apply_modifiers(body)
    for cut in cuts:
        bpy.data.objects.remove(cut, do_unlink=True)
    car_lib.shade_smooth(body, 30)

    # dark wheel-well cups
    wells = []
    wheel_x = cfg['track'] * 0.5
    out_face = cfg['half_w'] - 0.012
    for sx in (1, -1):
        for axle_y, r in ((cfg['front_axle_y'], cfg['arch_f']),
                          (cfg['rear_axle_y'], cfg['arch_r'])):
            rw = r + 0.022
            x_in = sx * (wheel_x - 0.30)
            x_out = sx * out_face
            segs = 40
            bm = bmesh.new()
            rings = []
            for xx in (x_in, x_out):
                ring = []
                for j in range(segs + 1):
                    a = math.pi * j / segs
                    ring.append(bm.verts.new((xx, axle_y + rw * math.cos(a),
                                             cfg['wheel_radius'] + rw * math.sin(a))))
                rings.append(ring)
            a, b = rings
            for j in range(segs):
                bm.faces.new((a[j], a[j + 1], b[j + 1], b[j]))
            center = bm.verts.new((x_in, axle_y, cfg['wheel_radius']))
            for j in range(segs):
                bm.faces.new((a[j + 1], a[j], center))
            well = car_lib.obj_from_bm(f'wheel_well_{sx}_{axle_y}', bm, M['Trim'])
            car_lib.shade_smooth(well, 40)
            wells.append(well)
    return body, wells


# ----------------------------------------------------------------------------
# wheels + calipers
# ----------------------------------------------------------------------------

def build_wheel_proto(M, width, name, radius=0.36, segs=48, detail=1):
    """Revolved tire + dished rim scaled from the hero coupe prototype."""
    s = radius / 0.36
    hw = width / 2.0
    parts = []
    tp = [
        (-0.78, 0.256), (-0.96, 0.286), (-1.0, 0.312),
        (-0.95, 0.334), (-0.74, 0.348), (-0.34, 0.356),
        (0.0, 0.360), (0.34, 0.356), (0.74, 0.348),
        (0.95, 0.334), (1.0, 0.312), (0.96, 0.286), (0.78, 0.256),
    ]
    tire = car_lib.make_revolve(name + '_tire', [(x * hw, r * s) for (x, r) in tp],
                                M['Tire'], segments=segs)
    parts.append(tire)
    bp = [
        (-0.105, 0.256), (-0.108, 0.265), (0.100, 0.265), (0.118, 0.256),
        (0.114, 0.242), (-0.098, 0.242), (-0.105, 0.256),
    ]
    barrel = car_lib.make_revolve(name + '_barrel', [(x, r * s) for (x, r) in bp],
                                  M['RimDark'], segments=segs)
    parts.append(barrel)
    lip = car_lib.make_torus(name + '_lip', 0.259 * s, 0.011 * s, (0.118, 0, 0),
                             M['Rim'], axis='X', major_seg=max(32, segs),
                             minor_seg=8)
    parts.append(lip)
    # twin 5-spoke wheel
    bm = bmesh.new()
    for k in range(5):
        for sp in (-1, 1):
            ang = TAU * k / 5 + math.radians(4.0 * sp)
            x0, r0, hw0, t0 = 0.012, 0.060 * s, 0.028, 0.040
            x1, r1, hw1, t1 = 0.090, 0.262 * s, 0.020, 0.026
            vs = []
            for (x, r, hwid, t) in ((x0, r0, hw0, t0), (x1, r1, hw1, t1)):
                pts = [
                    (x - t / 2, -hwid, r), (x + t / 2, -hwid, r),
                    (x + t / 2, hwid, r), (x - t / 2, hwid, r),
                ]
                vs.append([Vector((p[0], p[1] * math.cos(ang) - p[2] * math.sin(ang),
                                   p[1] * math.sin(ang) + p[2] * math.cos(ang))) for p in pts])
            va = [bm.verts.new(p) for p in vs[0]]
            vb = [bm.verts.new(p) for p in vs[1]]
            for f in (
                (va[0], va[1], va[2], va[3]), (vb[3], vb[2], vb[1], vb[0]),
                (va[0], vb[0], vb[1], va[1]), (va[1], vb[1], vb[2], va[2]),
                (va[2], vb[2], vb[3], va[3]), (va[3], vb[3], vb[0], va[0]),
            ):
                bm.faces.new(f)
    spokes = car_lib.obj_from_bm(name + '_spokes', bm, M['Rim'])
    car_lib.bevel(spokes, 0.004, max(1, detail))
    car_lib.shade_smooth(spokes, 38)
    parts.append(spokes)
    parts.append(car_lib.make_cyl(name + '_hub', 0.070 * s, 0.058, (0.042, 0, 0),
                                  M['Rim'], axis='X', verts=max(16, segs // 2)))
    parts.append(car_lib.make_cyl(name + '_cap', 0.038 * s, 0.022, (0.076, 0, 0),
                                  M['RimDark'], axis='X', verts=16))
    parts.append(car_lib.make_cyl(name + '_capdot', 0.015 * s, 0.026, (0.080, 0, 0),
                                  M['Rim'], axis='X', verts=12))
    for k in range(5):
        ang = TAU * k / 5
        parts.append(car_lib.make_cyl(
            name + f'_lug{k}', 0.011 * s, 0.022,
            (0.070, 0.050 * s * math.cos(ang), 0.050 * s * math.sin(ang)),
            M['Chrome'], axis='X', verts=6))
    parts.append(car_lib.make_cyl(name + '_disc', 0.212 * s, 0.024, (0.004, 0, 0),
                                  M['BrakeDisc'], axis='X', verts=max(24, segs // 2)))
    parts.append(car_lib.make_cyl(name + '_hat', 0.076 * s, 0.052, (0.018, 0, 0),
                                  M['RimDark'], axis='X', verts=16))
    return car_lib.join_objects(parts, name)


def build_fleet_wheels(M, cfg):
    """Create Wheel_FL/FR/RL/RR empties at spec track/wheelbase/radius."""
    wx = cfg['track'] * 0.5
    fy = cfg['front_axle_y']
    ry = cfg['rear_axle_y']
    z = cfg['wheel_radius']
    wf = cfg['tire_f']
    wr = cfg['tire_r']
    segs = cfg.get('wheel_segs', 48)
    proto_f = build_wheel_proto(M, wf, 'WheelFront', radius=z, segs=segs,
                                detail=cfg.get('wheel_detail', 1))
    proto_r = proto_f if abs(wr - wf) < 1e-6 else build_wheel_proto(
        M, wr, 'WheelRear', radius=z, segs=segs, detail=cfg.get('wheel_detail', 1))

    def place(proto, name, x, y, zz, flip, copy_mesh):
        ob = proto.copy()
        ob.data = proto.data if not copy_mesh else proto.data.copy()
        ob.name = name + '_mesh'
        bpy.context.scene.collection.objects.link(ob)
        if flip:
            m = Euler((0, 0, math.pi), 'XYZ').to_matrix().to_4x4()
            ob.data.transform(m)
            ob.data.update()
        empty = bpy.data.objects.new(name, None)
        bpy.context.scene.collection.objects.link(empty)
        empty.location = (x, y, zz)
        ob.parent = empty
        ob.location = (0, 0, 0)
        return empty

    distinct_rear = proto_r is not proto_f
    empties = [
        place(proto_f, 'Wheel_FL', wx, fy, z, False, False),
        place(proto_f, 'Wheel_FR', -wx, fy, z, True, True),
        place(proto_r, 'Wheel_RL', wx, ry, z, False, distinct_rear),
        place(proto_r, 'Wheel_RR', -wx, ry, z, True, True),
    ]
    bpy.data.objects.remove(proto_f, do_unlink=True)
    if distinct_rear:
        bpy.data.objects.remove(proto_r, do_unlink=True)
    return empties


def build_fleet_calipers(M, body_empty, cfg):
    """Fixed calipers in the Body group, aligned with spec wheel geometry."""
    s = cfg['wheel_radius'] / 0.36
    wx = cfg['track'] * 0.5
    objs = []
    for side in (1, -1):
        for axle_y, centre_deg in ((cfg['front_axle_y'], 132.0),
                                   (cfg['rear_axle_y'], 48.0)):
            a0 = math.radians(centre_deg - 30)
            a1 = math.radians(centre_deg + 30)
            segs = 10
            r_in, r_out = 0.142 * s, 0.220 * s
            xc = side * wx + side * 0.022
            dx = 0.030
            bm = bmesh.new()
            rings = []
            for i in range(segs + 1):
                a = a0 + (a1 - a0) * i / segs
                ca, sa = math.cos(a), math.sin(a)
                rings.append([
                    bm.verts.new((xc - dx, axle_y + r_in * ca, cfg['wheel_radius'] + r_in * sa)),
                    bm.verts.new((xc + dx, axle_y + r_in * ca, cfg['wheel_radius'] + r_in * sa)),
                    bm.verts.new((xc + dx, axle_y + r_out * ca, cfg['wheel_radius'] + r_out * sa)),
                    bm.verts.new((xc - dx, axle_y + r_out * ca, cfg['wheel_radius'] + r_out * sa)),
                ])
            for ra, rb in zip(rings, rings[1:]):
                for j in range(4):
                    j2 = (j + 1) % 4
                    bm.faces.new((ra[j], ra[j2], rb[j2], rb[j]))
            bm.faces.new(list(reversed(rings[0])))
            bm.faces.new(rings[-1])
            cal = car_lib.obj_from_bm(f'caliper_{side}_{axle_y}', bm, M['Caliper'])
            car_lib.bevel(cal, 0.005, 1)
            car_lib.shade_smooth(cal, 35)
            cal.parent = body_empty
            objs.append(cal)
    return objs


# ----------------------------------------------------------------------------
# greenhouse
# ----------------------------------------------------------------------------

def build_fleet_canopy(M, body_empty, cfg):
    """Glass greenhouse loft + painted roof panel + beltline trim."""
    sections = [car_lib.canopy_section(*s) for s in cfg['canopy']]
    canopy = car_lib.loft('GlassCanopy', sections, M['Glass'], closed=False, cap=False,
                          subsurf_levels=2, smooth=40)
    canopy.parent = body_empty
    rz = cfg['roof_zone']  # (y0, y1, half_x, nz_min)
    bm = bmesh.new()
    bm.from_mesh(canopy.data)
    bm.normal_update()
    keep = []
    for f in bm.faces:
        c = f.calc_center_median()
        if f.normal.z > rz[3] and rz[0] < c.y < rz[1] and abs(c.x) < rz[2]:
            keep.append(f)
    print('[canopy] roof faces kept:', len(keep), 'of', len(bm.faces))
    drop = [f for f in bm.faces if f not in keep]
    bmesh.ops.delete(bm, geom=drop, context='FACES')
    roof = car_lib.obj_from_bm('RoofPanel', bm, M['Paint'])
    sol = roof.modifiers.new('sol', 'SOLIDIFY')
    sol.thickness = 0.012
    sol.offset = 1.0
    car_lib.apply_modifiers(roof)
    car_lib.shade_smooth(roof, 40)
    roof.parent = body_empty
    # beltline trim along both base edges
    bm = bmesh.new()
    for sign in (1, -1):
        rows = []
        for (y, wb, base, top) in cfg['canopy']:
            x = sign * (wb + 0.004)
            rows.append([
                bm.verts.new((x, y, base + 0.014)),
                bm.verts.new((x, y, base - 0.010)),
            ])
        for a, b in zip(rows, rows[1:]):
            bm.faces.new((a[0], a[1], b[1], b[0]))
    trim = car_lib.obj_from_bm('BeltlineTrim', bm, M['Trim'])
    car_lib.shade_smooth(trim, 40)
    trim.parent = body_empty
    return canopy, roof, trim


# ----------------------------------------------------------------------------
# driver-eye cockpit (Interior + Steer_Wheel + DriverEye)
# ----------------------------------------------------------------------------

def _interp_canopy(stations, y):
    """Linear interpolation of (wb, base, top) along the canopy stations."""
    if y <= stations[0][0]:
        return stations[0][1], stations[0][2], stations[0][3]
    if y >= stations[-1][0]:
        return stations[-1][1], stations[-1][2], stations[-1][3]
    for a, b in zip(stations, stations[1:]):
        if a[0] <= y <= b[0]:
            t = (y - a[0]) / (b[0] - a[0]) if b[0] > a[0] else 0.0
            return (a[1] + (b[1] - a[1]) * t,
                    a[2] + (b[2] - a[2]) * t,
                    a[3] + (b[3] - a[3]) * t)
    return stations[-1][1], stations[-1][2], stations[-1][3]


def _ceiling_section(y, wb, base, top, inset=0.032, wf=0.93, drop=0.22):
    """Roof-lining cross-section: only the upper band of the canopy arc
    (the roof + upper side rails), leaving the side glass open."""
    top_i = top - inset
    h_i = max(0.04, top_i - base)
    prof_f = (0.0, 0.52, 0.86, 0.985, 1.0)
    prof_x = (1.0, 0.955, 0.88, 0.62, 0.0)
    f_low = max(0.0, 1.0 - drop / h_i)

    def xf(f):
        for i in range(len(prof_f) - 1):
            if f <= prof_f[i + 1]:
                t = (f - prof_f[i]) / (prof_f[i + 1] - prof_f[i])
                return prof_x[i] + (prof_x[i + 1] - prof_x[i]) * t
        return 0.0

    fs = [f_low]
    for f in (0.60, 0.78, 0.92):
        if f > f_low + 0.05 and f < 0.97:
            fs.append(f)
    left = []
    for f in fs:
        left.append((wf * wb * xf(f), y, base + f * h_i))
    left.append((0.0, y, top_i))
    right = [(-x, yy, zz) for (x, yy, zz) in reversed(left[:-1])]
    return left + right


def build_interior(M, body_empty, ck):
    """Cockpit readable from the spec driver eye: dash + binnacle + glowing
    cluster, A/B pillars, header, roof lining, door cards, seats, console,
    rear-view mirror and a tilted three-spoke steering wheel.

    Blender coords: forward = -Y, car left = +X, up = +Z."""
    eye_y = ck['eye_y']
    eye_z = ck['eye_z']
    hw = ck['hw']
    floor_z = ck['floor_z']
    door_top = ck['door_top_z']
    dash_front = ck['dash_front']
    dash_rear = ck['dash_rear']
    dash_top = ck['dash_top']
    cl_z = ck['cluster_z']
    cl_w = ck.get('cluster_w', 0.25)
    cl_h = ck.get('cluster_h', 0.078)
    wheel_y = ck['wheel_y']
    wheel_z = ck['wheel_z']
    wheel_r = ck['wheel_r']
    wheel_tilt = ck['wheel_tilt']
    header_y = ck['header_y']
    header_z = ck['header_z']
    header_hw = ck['header_hw']
    rear_y = ck['cabin_rear_y']
    rear_top = ck['rear_wall_top']
    canopy = ck['ceiling_stations']
    inset = ck.get('ceiling_inset', 0.032)

    interior = bpy.data.objects.new('Interior', None)
    bpy.context.scene.collection.objects.link(interior)
    interior.parent = body_empty

    parts = []

    def add(ob):
        ob.parent = interior
        parts.append(ob)
        return ob

    # ---- dashboard body + pad (runs floor-to-top so nothing shows through) ----
    dash_len = dash_rear - dash_front
    dash_cy = (dash_front + dash_rear) * 0.5
    dash_h = dash_top - floor_z
    add(car_lib.make_box('DashBody', (hw * 1.97, dash_len, dash_h),
                         (0, dash_cy, floor_z + dash_h * 0.5), M['Interior'],
                         bevel_w=0.03, bevel_seg=2))
    add(car_lib.make_box('DashPad', (hw * 1.90, dash_len + 0.055, 0.032),
                         (0, dash_cy - 0.022, dash_top + 0.014), M['Interior'],
                         bevel_w=0.014, bevel_seg=2))
    # padded lower dash + accent strip along the face
    add(car_lib.make_box('DashLower', (hw * 1.80, 0.045, 0.16),
                         (0, dash_rear + 0.012, floor_z + 0.34), M['Interior'],
                         bevel_w=0.02, bevel_seg=2))
    add(car_lib.make_box('DashTrim', (hw * 1.72, 0.014, 0.022),
                         (0, dash_rear + 0.006, cl_z - 0.125), M['InteriorAccent'],
                         bevel_w=0.005))

    # ---- instrument binnacle + glowing cluster on the dash face ----
    add(car_lib.make_box('ClusterBezel', (cl_w + 0.036, 0.016, cl_h + 0.034),
                         (0, dash_rear + 0.006, cl_z), M['InteriorAccent'], bevel_w=0.007))
    add(car_lib.make_box('ClusterScreen', (cl_w, 0.014, cl_h),
                         (0, dash_rear + 0.014, cl_z), M['InteriorScreen'], bevel_w=0.003))
    dial_dx = cl_w * 0.27
    for dx in (-dial_dx, dial_dx):
        add(car_lib.make_cyl(f'ClusterDial{dx}', cl_h * 0.36, 0.008,
                             (dx, dash_rear + 0.023, cl_z + 0.002), M['InteriorGlow'],
                             axis='Y', verts=20))
        add(car_lib.make_cyl(f'ClusterNeedle{dx}', cl_h * 0.20, 0.008,
                             (dx, dash_rear + 0.027, cl_z + 0.002), M['InteriorAccent'],
                             axis='Y', verts=16))
    add(car_lib.make_box('ClusterBar', (0.034, 0.008, 0.012),
                         (0, dash_rear + 0.024, cl_z + 0.018), M['InteriorGlow']))
    add(car_lib.make_box('ClusterBar2', (0.056, 0.008, 0.008),
                         (0, dash_rear + 0.024, cl_z - 0.014), M['InteriorAccent']))
    # hood lip over the cluster; base fills the gap up to the dash top.
    # `hood_depth` / `hood_raise` let shallow-dash cars keep the wheel rim
    # clear of the binnacle (the lip must not cover the rim top from the eye).
    hood_depth = ck.get('hood_depth', 0.16)
    hood_raise = ck.get('hood_raise', 0.034)
    hood_rot = math.radians(ck.get('hood_rot', -4.0))
    hood_z = cl_z + cl_h * 0.5 + hood_raise
    add(car_lib.make_box('ClusterHood', (cl_w + 0.15, hood_depth, 0.028),
                         (0, dash_rear + 0.012, hood_z), M['Interior'],
                         rot=(hood_rot, 0, 0), bevel_w=0.012, bevel_seg=2))
    base_top = cl_z + cl_h * 0.5 + 0.016
    if base_top - dash_top > 0.008:
        bh = base_top - dash_top
        add(car_lib.make_box('BinnacleBase', (cl_w + 0.06, dash_len * 0.55, bh),
                             (0, dash_rear - dash_len * 0.20, dash_top + bh * 0.5),
                             M['Interior'], bevel_w=0.016, bevel_seg=2))

    # ---- centre stack screen (passenger side of the wheel) + vents ----
    csx = -0.40
    add(car_lib.make_box('CenterBezel', (0.235, 0.016, 0.150),
                         (csx, dash_rear + 0.006, cl_z - 0.012), M['InteriorAccent'],
                         bevel_w=0.008))
    add(car_lib.make_box('CenterScreen', (0.205, 0.012, 0.120),
                         (csx, dash_rear + 0.012, cl_z - 0.012), M['InteriorScreen'],
                         bevel_w=0.004))
    for i, vx in enumerate((0.33, 0.56, -0.66)):
        add(car_lib.make_box(f'DashVent{i}', (0.105, 0.02, 0.044),
                             (vx, dash_rear + 0.008, dash_top - 0.065), M['InteriorAccent'],
                             bevel_w=0.01))

    # ---- A-pillars, header, sun visors, roof lining, B-pillars ----
    pb = ck['pillar_base']
    pt = ck['pillar_top']
    for sx in (1, -1):
        add(beam_between(f'APillar{sx}', (sx * pb[0], pb[1], pb[2]),
                         (sx * pt[0], pt[1], pt[2]), 0.082, 0.062, M['Interior'],
                         bevel_w=0.014))
    add(car_lib.make_box('RoofHeader', (header_hw * 2.0, 0.075, 0.055),
                         (0, header_y + 0.012, header_z), M['Interior'],
                         bevel_w=0.018, bevel_seg=2))
    for sx in (1, -1):
        add(car_lib.make_box(f'SunVisor{sx}', (header_hw * 0.62, 0.095, 0.022),
                             (sx * (header_hw * 0.62 + 0.01), header_y + 0.085, header_z - 0.028),
                             M['Interior'], rot=(math.radians(-5), 0, 0),
                             bevel_w=0.009))

    # roof lining: stations between header and rear bulkhead
    y0 = header_y + 0.005
    y1 = rear_y
    ys = [y0]
    for s in canopy:
        if y0 + 0.03 < s[0] < y1 - 0.03:
            ys.append(s[0])
    ys.append(y1)
    c_secs = []
    for y in ys:
        wb, base_c, top_c = _interp_canopy(canopy, y)
        c_secs.append(_ceiling_section(y, wb, base_c, top_c, inset=inset,
                                       wf=ck.get('ceiling_wf', 0.93), drop=ck.get('ceiling_drop', 0.22)))
    ceil = car_lib.loft('Headliner', c_secs, M['Interior'], closed=False, cap=False,
                        subsurf_levels=1, smooth=45)
    bm = bmesh.new()
    bm.from_mesh(ceil.data)
    bmesh.ops.reverse_faces(bm, faces=bm.faces)
    bm.to_mesh(ceil.data)
    bm.free()
    ceil.data.update()
    add(ceil)

    bp = ck['b_pillar']
    for sx in (1, -1):
        add(beam_between(f'BPillar{sx}', (sx * bp[0], bp[1], bp[2]),
                         (sx * bp[3], bp[4], bp[5]), 0.075, 0.06,
                         M['Interior'], bevel_w=0.012))

    # ---- door cards + armrests + floor + rear bulkhead ----
    cabin_len = rear_y - dash_front
    cabin_cy = (rear_y + dash_front) * 0.5
    door_h = door_top - floor_z
    for sx in (1, -1):
        add(car_lib.make_box(f'DoorCard{sx}', (0.05, cabin_len, door_h),
                             (sx * (hw + 0.02), cabin_cy, floor_z + door_h * 0.5),
                             M['Interior'], bevel_w=0.015))
        add(car_lib.make_box(f'DoorArm{sx}', (0.07, 0.50, 0.052),
                             (sx * (hw - 0.008), eye_y + 0.24, door_top - 0.15),
                             M['InteriorAccent'], bevel_w=0.018))
        add(car_lib.make_box(f'DoorTrim{sx}', (0.012, cabin_len * 0.8, 0.026),
                             (sx * (hw - 0.006), cabin_cy, door_top - 0.075),
                             M['InteriorAccent'], bevel_w=0.005))
    add(car_lib.make_box('CabinFloor', (hw * 2.0, cabin_len, 0.04),
                         (0, cabin_cy, floor_z - 0.02), M['Interior']))
    add(car_lib.make_box('RearBulkhead', (hw * 2.0, 0.06, rear_top - floor_z),
                         (0, rear_y, floor_z + (rear_top - floor_z) * 0.5),
                         M['Interior'], bevel_w=0.01))

    # ---- seats (driver + passenger, kept under the roof lining) ----
    seat_x = ck['seat_x']
    seat_y = eye_y + 0.27
    cushion_z = floor_z + 0.25
    seat_top = min(eye_z + 0.20, rear_top - 0.05)
    tilt = math.radians(-13)
    back_h = max(0.40, seat_top - (cushion_z + 0.05))
    for sx in (1, -1):
        add(car_lib.make_box(f'SeatCushion{sx}', (0.46, 0.50, 0.13),
                             (sx * seat_x, seat_y, cushion_z), M['Seat'],
                             bevel_w=0.045, bevel_seg=2))
        add(car_lib.make_box(f'SeatBase{sx}', (0.42, 0.44, cushion_z - floor_z),
                             (sx * seat_x, seat_y, floor_z + (cushion_z - floor_z) * 0.5),
                             M['Interior'], bevel_w=0.03))
        add(car_lib.make_box(f'SeatBolster{sx}', (0.49, 0.22, 0.20),
                             (sx * seat_x, seat_y - 0.14, cushion_z + 0.035), M['Seat'],
                             bevel_w=0.05, bevel_seg=2))
        back_cy = seat_y + 0.25 + math.sin(-tilt) * back_h * 0.5
        back_cz = cushion_z + 0.05 + math.cos(tilt) * back_h * 0.5
        add(car_lib.make_box(f'SeatBack{sx}', (0.44, 0.14, back_h),
                             (sx * seat_x, back_cy, back_cz), M['Seat'],
                             rot=(tilt, 0, 0), bevel_w=0.05, bevel_seg=2))
        hr_h = min(0.17, max(0.09, seat_top + 0.07 - seat_top))
        add(car_lib.make_box(f'Headrest{sx}', (0.25, 0.095, 0.16),
                             (sx * seat_x, seat_y + 0.33 + 0.045, seat_top - 0.03),
                             M['Seat'], rot=(tilt, 0, 0), bevel_w=0.035, bevel_seg=2))

    # ---- centre console + armrest ----
    cons_y0 = dash_rear - 0.03
    cons_y1 = seat_y + 0.16
    cons_len = max(0.30, cons_y1 - cons_y0)
    cons_h = ck['console_top'] - floor_z
    add(car_lib.make_box('Console', (0.24, cons_len, cons_h),
                         (0, (cons_y0 + cons_y1) * 0.5, floor_z + cons_h * 0.5),
                         M['Interior'], bevel_w=0.025, bevel_seg=2))
    add(car_lib.make_box('ConsoleArm', (0.22, min(0.32, cons_len * 0.6), 0.05),
                         (0, cons_y1 - 0.14, ck['console_top'] + 0.022), M['InteriorAccent'],
                         bevel_w=0.02))
    add(car_lib.make_box('ConsoleShifter', (0.035, 0.09, 0.09),
                         (0, cons_y0 + 0.17, ck['console_top'] + 0.055), M['InteriorAccent'],
                         rot=(math.radians(-10), 0, 0), bevel_w=0.015, bevel_seg=2))

    # ---- rear-view mirror hanging from the header ----
    my = ck['mirror_y']
    mz = ck['mirror_z']
    add(beam_between('MirrorStalk', (0, my - 0.03, mz + 0.075), (0, my, mz + 0.02),
                     0.024, 0.024, M['Interior'], bevel_w=0.005))
    add(car_lib.make_box('MirrorHousing', (0.185, 0.036, 0.056), (0, my, mz), M['Interior'],
                         bevel_w=0.020, bevel_seg=2))
    add(car_lib.make_box('MirrorGlass', (0.16, 0.012, 0.042), (0, my + 0.020, mz),
                         M['Mirror'], bevel_w=0.005))

    joined = car_lib.join_objects(parts, 'Interior_Cabin')
    joined.parent = interior

    # ---- steering wheel (own node; rotates about its local Z = column axis) ----
    sw_empty = bpy.data.objects.new('Steer_Wheel', None)
    bpy.context.scene.collection.objects.link(sw_empty)
    sw_empty.parent = interior
    sw_empty.location = (0, wheel_y, wheel_z)
    sw_empty.rotation_euler = (wheel_tilt, 0, 0)

    wr = wheel_r
    sw = []
    sw.append(car_lib.make_torus('SW_Rim', wr, 0.020, (0, 0, 0), M['Interior'],
                                 axis='Z', major_seg=40, minor_seg=10))
    sw.append(car_lib.make_cyl('SW_Hub', 0.058, 0.05, (0, 0, -0.015),
                               M['InteriorAccent'], axis='Z', verts=24))
    sw.append(car_lib.make_cyl('SW_Badge', 0.025, 0.014, (0, 0, 0.016),
                               M['Chrome'], axis='Z', verts=18))
    for sx in (1, -1):
        sw.append(car_lib.make_box(f'SW_Spoke{sx}', (wr * 0.84, 0.040, 0.022),
                                   (sx * wr * 0.46, 0, -0.018), M['InteriorAccent'],
                                   rot=(0, math.radians(-sx * 6), 0), bevel_w=0.008))
    sw.append(car_lib.make_box('SW_SpokeB', (0.040, wr * 0.82, 0.022),
                               (0, wr * 0.46, -0.018), M['InteriorAccent'],
                               rot=(math.radians(6), 0, 0), bevel_w=0.008))
    # 12-o'clock marker (local -Y is the top of the tilted wheel) + accent band
    sw.append(car_lib.make_box('SW_Band', (0.048, 0.018, 0.026),
                               (0, -wr, 0.016), M['InteriorAccent'], bevel_w=0.006))
    sw.append(car_lib.make_box('SW_Marker', (0.020, 0.020, 0.012),
                               (0, -wr, 0.030), M['InteriorGlow'], bevel_w=0.004))
    sw.append(car_lib.make_cyl('SW_Column', 0.032, 0.24, (0, 0, -0.155),
                               M['Interior'], axis='Z', verts=18))
    sw_mesh = car_lib.join_objects(sw, 'SteerWheel_Mesh')
    sw_mesh.parent = sw_empty
    sw_mesh.location = (0, 0, 0)

    # ---- driver eye anchor ----
    eye = bpy.data.objects.new('DriverEye', None)
    bpy.context.scene.collection.objects.link(eye)
    eye.parent = body_empty
    eye.location = (0, eye_y, eye_z)
    return interior, sw_empty, eye


def finalize_vehicle(path, body_empty):
    """Join exterior parts into Body_<Material> meshes and export the GLB."""
    car_lib.join_by_material(body_empty)
    car_lib.export_car(path)
    return path
