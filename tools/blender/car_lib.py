"""HORIZON DRIVE hero car — procedural Blender build library."""
import bpy
import bmesh
import math
from mathutils import Vector, Matrix, Euler

TAU = math.pi * 2

# ----------------------------------------------------------------------------
# scene helpers
# ----------------------------------------------------------------------------

def reset_scene():
    # Remove the startup objects/data without reloading factory prefs (keeps
    # the live Blender session and the MCP add-on intact).
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    for coll in list(bpy.data.collections):
        bpy.data.collections.remove(coll)
    for block in (bpy.data.meshes, bpy.data.materials, bpy.data.cameras,
                  bpy.data.lights, bpy.data.curves, bpy.data.images):
        for item in list(block):
            if item.users == 0:
                block.remove(item)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.samples = 64
    sc.cycles.device = 'CPU'
    sc.unit_settings.system = 'METRIC'
    sc.unit_settings.scale_length = 1.0
    if sc.world is None:
        sc.world = bpy.data.worlds.new('World')
    sc.world.use_nodes = True
    bg = sc.world.node_tree.nodes.get('Background')
    if bg:
        bg.inputs[0].default_value = (0.02, 0.025, 0.035, 1)
        bg.inputs[1].default_value = 0.7
    return sc


def mat(name, color, metallic=0.0, rough=0.5, emission=None, strength=0.0,
        coat=0.0, coat_rough=0.03):
    m = bpy.data.materials.get(name)
    if m is None:
        m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Base Color'].default_value = (*color, 1.0)
    bsdf.inputs['Metallic'].default_value = metallic
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Coat Weight'].default_value = coat
    bsdf.inputs['Coat Roughness'].default_value = coat_rough
    if emission is not None:
        bsdf.inputs['Emission Color'].default_value = (*emission, 1.0)
        bsdf.inputs['Emission Strength'].default_value = strength
    m.diffuse_color = (*color, 1.0)
    return m


def make_materials():
    M = {}
    M['Paint'] = mat('Paint', (0.42, 0.006, 0.010), metallic=0.85, rough=0.22,
                     coat=1.0, coat_rough=0.025)
    M['Carbon'] = mat('Carbon', (0.012, 0.013, 0.016), metallic=0.40, rough=0.36,
                      coat=0.6, coat_rough=0.06)
    M['Glass'] = mat('Glass', (0.008, 0.014, 0.024), metallic=0.45, rough=0.03,
                     coat=1.0, coat_rough=0.01)
    M['Trim'] = mat('Trim', (0.012, 0.013, 0.015), metallic=0.15, rough=0.55)
    M['Chrome'] = mat('Chrome', (0.78, 0.80, 0.84), metallic=1.0, rough=0.06)
    M['Rim'] = mat('Rim', (0.62, 0.64, 0.68), metallic=1.0, rough=0.16)
    M['RimDark'] = mat('RimDark', (0.040, 0.042, 0.050), metallic=0.85, rough=0.30)
    M['Tire'] = mat('Tire', (0.010, 0.010, 0.012), metallic=0.0, rough=0.82)
    M['Headlight'] = mat('Headlight', (0.9, 0.93, 1.0), metallic=0.1, rough=0.08,
                         emission=(1.0, 0.93, 0.78), strength=3.0)
    M['Taillight'] = mat('Taillight', (0.35, 0.005, 0.008), metallic=0.2, rough=0.12,
                         emission=(1.0, 0.015, 0.02), strength=3.0)
    M['ReverseLight'] = mat('ReverseLight', (0.8, 0.82, 0.85), metallic=0.1, rough=0.1,
                            emission=(0.9, 0.95, 1.0), strength=0.15)
    M['Amber'] = mat('Amber', (0.6, 0.2, 0.01), metallic=0.1, rough=0.12,
                     emission=(1.0, 0.35, 0.02), strength=1.2)
    M['BoostGlow'] = mat('BoostGlow', (0.15, 0.02, 0.0), metallic=0.2, rough=0.3,
                         emission=(1.0, 0.25, 0.03), strength=0.0)
    M['Caliper'] = mat('Caliper', (0.42, 0.008, 0.012), metallic=0.35, rough=0.25,
                       coat=0.8, coat_rough=0.05)
    M['BrakeDisc'] = mat('BrakeDisc', (0.30, 0.31, 0.33), metallic=1.0, rough=0.42)
    M['Interior'] = mat('Interior', (0.012, 0.012, 0.015), metallic=0.0, rough=0.75)
    M['Plate'] = mat('Plate', (0.75, 0.76, 0.78), metallic=0.0, rough=0.4)
    return M


def link(ob):
    bpy.context.scene.collection.objects.link(ob)
    return ob


def obj_from_bm(name, bm, material=None, coll=None):
    me = bpy.data.meshes.new(name)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    (coll or bpy.context.scene.collection).objects.link(ob)
    if material:
        me.materials.append(material)
    return ob


def shade_smooth(ob, angle_deg=32.0):
    me = ob.data
    for p in me.polygons:
        p.use_smooth = True
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.normal_update()
    limit = math.radians(angle_deg)
    for e in bm.edges:
        if len(e.link_faces) == 2:
            try:
                e.smooth = e.calc_face_angle() < limit
            except ValueError:
                e.smooth = True
        else:
            e.smooth = False
    bm.to_mesh(me)
    bm.free()
    me.update()


def apply_modifiers(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(dg)
    me = bpy.data.meshes.new_from_object(ev)
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    if old.users == 0:
        bpy.data.meshes.remove(old)
    return ob


def bevel(ob, width=0.01, segments=2, angle=40):
    m = ob.modifiers.new('bevel', 'BEVEL')
    m.width = width
    m.segments = segments
    m.limit_method = 'ANGLE'
    m.angle_limit = math.radians(angle)
    apply_modifiers(ob)
    return ob


def subsurf(ob, levels=2):
    m = ob.modifiers.new('subsurf', 'SUBSURF')
    m.levels = levels
    m.render_levels = levels
    apply_modifiers(ob)
    return ob


def transform_bm(bm, loc=(0, 0, 0), rot=(0, 0, 0), scale=(1, 1, 1)):
    m = (Matrix.Translation(Vector(loc)) @
         Euler(rot, 'XYZ').to_matrix().to_4x4() @
         Matrix.Diagonal((*scale, 1.0)))
    bmesh.ops.transform(bm, matrix=m, verts=bm.verts)


def make_box(name, size, loc, M, rot=(0, 0, 0), bevel_w=0.0, bevel_seg=2,
             smooth=30):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    transform_bm(bm, loc=loc, rot=rot, scale=size)
    ob = obj_from_bm(name, bm, M)
    if bevel_w > 0:
        bevel(ob, bevel_w, bevel_seg)
    shade_smooth(ob, smooth)
    return ob


def make_cyl(name, radius, depth, loc, M, axis='Z', verts=40, rot_extra=(0, 0, 0),
             smooth=30):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=verts,
                          radius1=radius, radius2=radius, depth=depth)
    base_rot = {'X': (0, math.pi / 2, 0), 'Y': (math.pi / 2, 0, 0), 'Z': (0, 0, 0)}[axis]
    m = Matrix.Translation(Vector(loc)) @ Euler(rot_extra, 'XYZ').to_matrix().to_4x4() @ \
        Euler(base_rot, 'XYZ').to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=m, verts=bm.verts)
    ob = obj_from_bm(name, bm, M)
    shade_smooth(ob, smooth)
    return ob


def make_torus(name, major, minor, loc, M, axis='Z', major_seg=48, minor_seg=12):
    bm = bmesh.new()
    verts = []
    for i in range(major_seg):
        u = TAU * i / major_seg
        ring = []
        for j in range(minor_seg):
            v = TAU * j / minor_seg
            r = major + minor * math.cos(v)
            ring.append(bm.verts.new((r * math.cos(u), r * math.sin(u), minor * math.sin(v))))
        verts.append(ring)
    for i in range(major_seg):
        a = verts[i]
        b = verts[(i + 1) % major_seg]
        for j in range(minor_seg):
            j2 = (j + 1) % minor_seg
            bm.faces.new((a[j], a[j2], b[j2], b[j]))
    base_rot = {'X': (0, math.pi / 2, 0), 'Y': (math.pi / 2, 0, 0), 'Z': (0, 0, 0)}[axis]
    bmesh.ops.transform(bm, matrix=Matrix.Translation(Vector(loc)) @
                        Euler(base_rot, 'XYZ').to_matrix().to_4x4(), verts=bm.verts)
    ob = obj_from_bm(name, bm, M)
    shade_smooth(ob, 60)
    return ob


def make_revolve(name, profile, M, loc=(0, 0, 0), segments=64):
    """Revolve (x, radius) profile around the X axis."""
    bm = bmesh.new()
    rings = []
    for (x, r) in profile:
        ring = []
        for j in range(segments):
            a = TAU * j / segments
            ring.append(bm.verts.new((x, r * math.cos(a), r * math.sin(a))))
        rings.append(ring)
    for i in range(len(rings) - 1):
        a, b = rings[i], rings[i + 1]
        for j in range(segments):
            j2 = (j + 1) % segments
            bm.faces.new((a[j], a[j2], b[j2], b[j]))
    bmesh.ops.transform(bm, matrix=Matrix.Translation(Vector(loc)), verts=bm.verts)
    ob = obj_from_bm(name, bm, M)
    shade_smooth(ob, 55)
    return ob


def loft(name, sections, M, closed=True, cap=True, subsurf_levels=2,
         smooth=32):
    bm = bmesh.new()
    rings = [[bm.verts.new(p) for p in sec] for sec in sections]
    n = len(sections[0])
    for a, b in zip(rings, rings[1:]):
        count = n if closed else n - 1
        for i in range(count):
            j = (i + 1) % n
            bm.faces.new((a[i], a[j], b[j], b[i]))
    if closed and cap:
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])
    ob = obj_from_bm(name, bm, M)
    if subsurf_levels:
        subsurf(ob, subsurf_levels)
    shade_smooth(ob, smooth)
    return ob


# ----------------------------------------------------------------------------
# body
# ----------------------------------------------------------------------------

# (y, half-width, bottom z, widest-belt z, fender-peak z, centre-hood z)
STATIONS = [
    (-2.340, 0.700, 0.195, 0.345, 0.485, 0.465),
    (-2.325, 0.760, 0.180, 0.370, 0.510, 0.492),
    (-2.290, 0.815, 0.168, 0.395, 0.545, 0.525),
    (-2.230, 0.865, 0.158, 0.425, 0.590, 0.565),
    (-2.140, 0.910, 0.150, 0.450, 0.640, 0.612),
    (-2.020, 0.950, 0.145, 0.470, 0.685, 0.658),
    (-1.870, 0.985, 0.140, 0.492, 0.732, 0.700),
    (-1.680, 1.008, 0.140, 0.510, 0.780, 0.738),
    (-1.450, 1.020, 0.140, 0.525, 0.825, 0.775),
    (-1.200, 1.025, 0.140, 0.535, 0.858, 0.802),
    (-0.980, 1.015, 0.140, 0.540, 0.878, 0.828),
    (-0.800, 1.000, 0.140, 0.545, 0.890, 0.855),
    (-0.500, 0.976, 0.140, 0.550, 0.905, 0.875),
    (-0.200, 0.958, 0.140, 0.552, 0.910, 0.880),
    (0.100, 0.952, 0.140, 0.552, 0.912, 0.882),
    (0.400, 0.962, 0.140, 0.552, 0.915, 0.885),
    (0.700, 0.985, 0.140, 0.552, 0.920, 0.888),
    (0.950, 1.010, 0.142, 0.552, 0.925, 0.892),
    (1.200, 1.035, 0.146, 0.552, 0.932, 0.898),
    (1.420, 1.045, 0.150, 0.552, 0.938, 0.905),
    (1.620, 1.035, 0.158, 0.550, 0.940, 0.910),
    (1.820, 1.010, 0.168, 0.545, 0.936, 0.905),
    (2.000, 0.985, 0.182, 0.540, 0.925, 0.893),
    (2.150, 0.955, 0.202, 0.530, 0.905, 0.870),
    (2.260, 0.920, 0.232, 0.510, 0.870, 0.835),
    (2.320, 0.860, 0.268, 0.480, 0.815, 0.780),
    (2.345, 0.740, 0.310, 0.445, 0.750, 0.720),
]

WHEEL_R = 0.360
WHEEL_Z = WHEEL_R
WHEEL_X = 0.855
ARCH_F = 0.405
ARCH_R = 0.415


def body_section(y, w, zb, belt, fender, hood, crown=0.012):
    left = [
        (0.0, y, zb),
        (0.46 * w, y, zb),
        (0.80 * w, y, zb + 0.015),
        (0.925 * w, y, zb + 0.090),
        (0.980 * w, y, belt - 0.140),
        (1.000 * w, y, belt),
        (0.988 * w, y, belt + 0.060),
        (0.955 * w, y, fender - 0.030),
        (0.880 * w, y, fender),
        (0.760 * w, y, fender - 0.012),
        (0.560 * w, y, hood - 0.004),
        (0.300 * w, y, hood + 0.45 * crown),
        (0.0, y, hood + crown),
    ]
    right = [(-x, yy, zz) for (x, yy, zz) in reversed(left[1:-1])]
    return left + right


def build_body(M):
    sections = [body_section(*s) for s in STATIONS]
    body = loft('BodyShell', sections, M['Paint'], closed=True, cap=True,
                subsurf_levels=2, smooth=30)
    body.name = 'BodyShell'
    # wheel arch cutouts
    cutters = []
    for x in (0.98, -0.98):
        for y, r in ((-1.35, ARCH_F), (1.35, ARCH_R)):
            bm = bmesh.new()
            bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=64,
                                  radius1=r, radius2=r, depth=0.90)
            bmesh.ops.transform(
                bm, matrix=Matrix.Translation(Vector((x, y, WHEEL_Z))) @
                Euler((0, math.pi / 2, 0), 'XYZ').to_matrix().to_4x4(),
                verts=bm.verts)
            cut = obj_from_bm(f'arch_cut_{x}_{y}', bm)
            cutters.append(cut)
            mod = body.modifiers.new('arch', 'BOOLEAN')
            mod.operation = 'DIFFERENCE'
            mod.solver = 'EXACT'
            mod.object = cut
            apply_modifiers(body)
    for cut in cutters:
        bpy.data.objects.remove(cut, do_unlink=True)
    shade_smooth(body, 30)
    # dark wheel-well cups
    wells = []
    for x in (WHEEL_X, -WHEEL_X):
        for y, r in ((-1.35, ARCH_F + 0.022), (1.35, ARCH_R + 0.022)):
            outward = 1 if x > 0 else -1
            x_in = x - outward * 0.30
            x_out = x + outward * 0.175
            segs = 48
            bm = bmesh.new()
            rings = []
            for xx in (x_in, x_out):
                ring = []
                for j in range(segs + 1):
                    a = math.pi * j / segs
                    ring.append(bm.verts.new((xx, y + r * math.cos(a), WHEEL_Z + r * math.sin(a))))
                rings.append(ring)
            a, b = rings
            for j in range(segs):
                bm.faces.new((a[j], a[j + 1], b[j + 1], b[j]))
            # inner cap fan
            center = bm.verts.new((x_in, y, WHEEL_Z))
            for j in range(segs):
                bm.faces.new((a[j + 1], a[j], center))
            # rim lip ring (outer edge) is open
            well = obj_from_bm(f'wheel_well_{x}_{y}', bm, M['Trim'])
            shade_smooth(well, 40)
            wells.append(well)
    return body, wells


# ----------------------------------------------------------------------------
# viewport / studio
# ----------------------------------------------------------------------------

def setup_view(dist=7.2, loc=(0, 0, 0.55), direction=(0.9, -1.0, 0.42)):
    for scr in bpy.data.screens:
        for area in scr.areas:
            if area.type != 'VIEW_3D':
                continue
            space = area.spaces[0]
            space.shading.type = 'MATERIAL'
            space.shading.use_scene_lights = True
            space.shading.use_scene_world = False
            space.overlay.show_overlays = False
            space.show_gizmo = False
            r3d = space.region_3d
            r3d.view_perspective = 'PERSP'
            r3d.view_location = Vector(loc)
            r3d.view_distance = dist
            d = Vector(direction).normalized()
            r3d.view_rotation = (-d).to_track_quat('-Z', 'Y')
    # studio floor
    if 'StudioFloor' not in bpy.data.objects:
        bm = bmesh.new()
        bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=12.0)
        bmesh.ops.transform(bm, matrix=Matrix.Translation((0, 0, -0.002)), verts=bm.verts)
        floor = obj_from_bm('StudioFloor', bm, mat('StudioFloor', (0.035, 0.038, 0.045), 0.0, 0.32))
        floor.hide_render = False


def look_now():
    pass


# ----------------------------------------------------------------------------
# wheels
# ----------------------------------------------------------------------------

def join_objects(parts, name):
    for o in bpy.context.selected_objects:
        o.select_set(False)
    for o in parts:
        o.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.name = name
    ob.select_set(False)
    return ob


def build_wheel_proto(M, width, name, r_out=WHEEL_R):
    hw = width / 2.0
    parts = []
    # --- tire (revolved profile, axis X) ---
    tp = [
        (-hw * 0.78, 0.256), (-hw * 0.96, 0.286), (-hw, 0.312),
        (-hw * 0.95, 0.334), (-hw * 0.74, 0.348), (-hw * 0.34, 0.356),
        (0, 0.360), (hw * 0.34, 0.356), (hw * 0.74, 0.348),
        (hw * 0.95, 0.334), (hw, 0.312), (hw * 0.96, 0.286),
        (hw * 0.78, 0.256),
    ]
    tire = make_revolve(name + '_tire', tp, M['Tire'], segments=64)
    parts.append(tire)
    # --- rim barrel ---
    bp = [
        (-0.105, 0.256), (-0.108, 0.265), (0.100, 0.265), (0.118, 0.256),
        (0.114, 0.242), (-0.098, 0.242), (-0.105, 0.256),
    ]
    barrel = make_revolve(name + '_barrel', bp, M['RimDark'], segments=64)
    parts.append(barrel)
    lip = make_torus(name + '_lip', 0.259, 0.011, (0.118, 0, 0), M['Rim'], axis='X',
                     major_seg=64, minor_seg=10)
    parts.append(lip)
    # --- twin 5-spoke forged wheel ---
    bm = bmesh.new()
    for k in range(5):
        for s in (-1, 1):
            ang = TAU * k / 5 + math.radians(4.0 * s)
            # spoke prism from hub to rim, dished outward
            x0, r0, hw0, t0 = 0.012, 0.060, 0.028, 0.040
            x1, r1, hw1, t1 = 0.090, 0.262, 0.020, 0.026
            vs = []
            for (x, r, hwid, t) in ((x0, r0, hw0, t0), (x1, r1, hw1, t1)):
                # local spoke at angle 0 points along +Z, tangential = Y, axial = X
                pts = [
                    (x - t / 2, -hwid, r), (x + t / 2, -hwid, r),
                    (x + t / 2, hwid, r), (x - t / 2, hwid, r),
                ]
                vs.append([Vector((p[0], p[1] * math.cos(ang) - p[2] * math.sin(ang),
                                   p[1] * math.sin(ang) + p[2] * math.cos(ang))) for p in pts])
            a, b = vs
            verts_a = [bm.verts.new(p) for p in a]
            verts_b = [bm.verts.new(p) for p in b]
            faces = [
                (verts_a[0], verts_a[1], verts_a[2], verts_a[3]),
                (verts_b[3], verts_b[2], verts_b[1], verts_b[0]),
                (verts_a[0], verts_b[0], verts_b[1], verts_a[1]),
                (verts_a[1], verts_b[1], verts_b[2], verts_a[2]),
                (verts_a[2], verts_b[2], verts_b[3], verts_a[3]),
                (verts_a[3], verts_b[3], verts_b[0], verts_a[0]),
            ]
            for f in faces:
                bm.faces.new(f)
    spokes = obj_from_bm(name + '_spokes', bm, M['Rim'])
    bevel(spokes, 0.005, 2)
    shade_smooth(spokes, 38)
    parts.append(spokes)
    # hub + centre cap + lug nuts
    parts.append(make_cyl(name + '_hub', 0.070, 0.058, (0.042, 0, 0), M['Rim'],
                          axis='X', verts=32))
    parts.append(make_cyl(name + '_cap', 0.038, 0.022, (0.076, 0, 0), M['RimDark'],
                          axis='X', verts=28))
    parts.append(make_cyl(name + '_capdot', 0.015, 0.026, (0.080, 0, 0), M['Rim'],
                          axis='X', verts=20))
    for k in range(5):
        ang = TAU * k / 5
        parts.append(make_cyl(name + f'_lug{k}', 0.011, 0.022,
                              (0.070, 0.050 * math.cos(ang), 0.050 * math.sin(ang)),
                              M['Chrome'], axis='X', verts=6))
    # brake disc + hat
    parts.append(make_cyl(name + '_disc', 0.212, 0.024, (0.004, 0, 0), M['BrakeDisc'],
                          axis='X', verts=48))
    parts.append(make_cyl(name + '_hat', 0.076, 0.052, (0.018, 0, 0), M['RimDark'],
                          axis='X', verts=32))
    wheel = join_objects(parts, name)
    return wheel


def build_wheels(M):
    wheel_empty = bpy.data.objects.new('WheelsRoot', None)
    wheel_empty.name = 'WheelsRoot'
    # (name, x, y, width, proto)
    proto_f = build_wheel_proto(M, 0.285, 'WheelFront')
    proto_f.location = (0, 0, 0)
    # duplicate for rear with slightly wider tire
    proto_r = build_wheel_proto(M, 0.315, 'WheelRear')

    def place(proto, name, x, y, z, flip):
        ob = proto.copy()
        ob.data = proto.data.copy()
        ob.name = name + '_mesh'
        bpy.context.scene.collection.objects.link(ob)
        if flip:
            m = Euler((0, 0, math.pi), 'XYZ').to_matrix().to_4x4()
            ob.data.transform(m)
            ob.data.update()
        empty = bpy.data.objects.new(name, None)
        bpy.context.scene.collection.objects.link(empty)
        empty.location = (x, y, z)
        ob.parent = empty
        ob.location = (0, 0, 0)
        return empty

    z = WHEEL_Z
    empties = [
        place(proto_f, 'Wheel_FL', WHEEL_X, -1.35, z, False),
        place(proto_f, 'Wheel_FR', -WHEEL_X, -1.35, z, True),
        place(proto_r, 'Wheel_RL', WHEEL_X, 1.35, z, False),
        place(proto_r, 'Wheel_RR', -WHEEL_X, 1.35, z, True),
    ]
    bpy.data.objects.remove(proto_f, do_unlink=True)
    bpy.data.objects.remove(proto_r, do_unlink=True)
    bpy.data.objects.remove(wheel_empty, do_unlink=True)
    return empties


def build_calipers(M, body_empty):
    """Fixed red brake calipers visible through the spokes (Body group)."""
    objs = []
    for x in (WHEEL_X, -WHEEL_X):
        outward = 1 if x > 0 else -1
        for y, centre_deg in ((-1.35, 132.0), (1.35, 48.0)):
            a0 = math.radians(centre_deg - 32)
            a1 = math.radians(centre_deg + 32)
            segs = 12
            r_in, r_out = 0.142, 0.220
            xc = x + outward * 0.020
            dx = 0.032
            bm = bmesh.new()
            rings = []
            for a_i in range(segs + 1):
                a = a0 + (a1 - a0) * a_i / segs
                ca, sa = math.cos(a), math.sin(a)
                rings.append([
                    bm.verts.new((xc - dx, y + r_in * ca, WHEEL_Z + r_in * sa)),
                    bm.verts.new((xc + dx, y + r_in * ca, WHEEL_Z + r_in * sa)),
                    bm.verts.new((xc + dx, y + r_out * ca, WHEEL_Z + r_out * sa)),
                    bm.verts.new((xc - dx, y + r_out * ca, WHEEL_Z + r_out * sa)),
                ])
            for ra, rb in zip(rings, rings[1:]):
                for j in range(4):
                    j2 = (j + 1) % 4
                    bm.faces.new((ra[j], ra[j2], rb[j2], rb[j]))
            bm.faces.new(list(reversed(rings[0])))
            bm.faces.new(rings[-1])
            cal = obj_from_bm(f'caliper_{x}_{y}', bm, M['Caliper'])
            bevel(cal, 0.006, 2)
            shade_smooth(cal, 35)
            cal.parent = body_empty
            objs.append(cal)
    return objs


# ----------------------------------------------------------------------------
# greenhouse
# ----------------------------------------------------------------------------

CANOPY = [
    (-0.980, 0.720, 0.856, 0.905),
    (-0.860, 0.730, 0.860, 0.980),
    (-0.650, 0.745, 0.866, 1.075),
    (-0.400, 0.755, 0.872, 1.150),
    (-0.100, 0.760, 0.876, 1.205),
    (0.200, 0.765, 0.880, 1.222),
    (0.500, 0.765, 0.882, 1.224),
    (0.800, 0.760, 0.884, 1.212),
    (1.050, 0.755, 0.886, 1.182),
    (1.280, 0.750, 0.887, 1.142),
    (1.480, 0.745, 0.888, 1.092),
    (1.630, 0.740, 0.888, 1.032),
    (1.720, 0.735, 0.888, 0.978),
]


def canopy_section(y, wb, base, top):
    h = top - base
    left = [
        (wb, y, base),
        (0.988 * wb, y, base + 0.10 * h),
        (0.955 * wb, y, base + 0.52 * h),
        (0.880 * wb, y, base + 0.86 * h),
        (0.620 * wb, y, base + 0.985 * h),
        (0.0, y, top),
    ]
    right = [(-x, yy, zz) for (x, yy, zz) in reversed(left[:-1])]
    return left + right


def build_canopy(M, body_empty):
    sections = [canopy_section(*s) for s in CANOPY]
    canopy = loft('GlassCanopy', sections, M['Glass'], closed=False, cap=False,
                  subsurf_levels=2, smooth=40)
    canopy.parent = body_empty
    # painted roof panel: duplicate the upper faces and solidify outward
    bm = bmesh.new()
    bm.from_mesh(canopy.data)
    bm.normal_update()
    keep = []
    for f in bm.faces:
        c = f.calc_center_median()
        if f.normal.z > 0.22 and -0.25 < c.y < 1.00 and abs(c.x) < 0.60:
            keep.append(f)
    drop = [f for f in bm.faces if f not in keep]
    bmesh.ops.delete(bm, geom=drop, context='FACES')
    roof = obj_from_bm('RoofPanel', bm, M['Paint'])
    sol = roof.modifiers.new('sol', 'SOLIDIFY')
    sol.thickness = 0.012
    sol.offset = 1.0
    apply_modifiers(roof)
    shade_smooth(roof, 40)
    roof.parent = body_empty
    # dark beltline trim along both base edges
    bm = bmesh.new()
    for sign in (1, -1):
        rows = []
        for (y, wb, base, top) in CANOPY:
            x = sign * (wb + 0.004)
            rows.append([
                bm.verts.new((x, y, base + 0.014)),
                bm.verts.new((x, y, base - 0.010)),
            ])
        for a, b in zip(rows, rows[1:]):
            bm.faces.new((a[0], a[1], b[1], b[0]))
    trim = obj_from_bm('BeltlineTrim', bm, M['Trim'])
    shade_smooth(trim, 40)
    trim.parent = body_empty
    return canopy, roof, trim


# ----------------------------------------------------------------------------
# details
# ----------------------------------------------------------------------------

def make_plate(name, pts, z0, thickness, M, bevel_w=0.0):
    bm = bmesh.new()
    top = [bm.verts.new((x, y, z0 + thickness)) for (x, y) in pts]
    bot = [bm.verts.new((x, y, z0)) for (x, y) in pts]
    n = len(pts)
    bm.faces.new(top)
    bm.faces.new(list(reversed(bot)))
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((top[i], top[j], bot[j], bot[i]))
    ob = obj_from_bm(name, bm, M)
    if bevel_w > 0:
        bevel(ob, bevel_w, 2)
    shade_smooth(ob, 32)
    return ob


def surf(body, origin, direction):
    ok, loc, nrm, _ = body.ray_cast(Vector(origin), Vector(direction).normalized())
    if not ok:
        raise RuntimeError(f"ray missed at {tuple(round(v, 2) for v in origin)}")
    return loc, nrm


def frame_from_normal(n, up=Vector((0, 0, 1))):
    z = Vector(n).normalized()
    x = up.cross(z)
    if x.length < 1e-5:
        x = Vector((1, 0, 0))
    x.normalize()
    y = z.cross(x).normalized()
    return Matrix((x, y, z)).transposed().to_4x4()


def box_on(name, size, loc, normal, M, offset=0.0, spin=0.0, shift=(0.0, 0.0),
           bevel_w=0.0, bevel_seg=2, smooth=30):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    transform_bm(bm, scale=size)
    R = frame_from_normal(normal) @ Euler((0, 0, spin), 'XYZ').to_matrix().to_4x4()
    base = (Vector(loc) + R.to_3x3() @ Vector((shift[0], shift[1], 0.0)) +
            Vector(normal).normalized() * offset)
    bmesh.ops.transform(bm, matrix=Matrix.Translation(base) @ R, verts=bm.verts)
    ob = obj_from_bm(name, bm, M)
    if bevel_w > 0:
        bevel(ob, bevel_w, bevel_seg)
    shade_smooth(ob, smooth)
    return ob


def panel_on(name, outline, loc, normal, M, thickness=0.02, offset=0.0,
             spin=0.0, shift=(0.0, 0.0), bevel_w=0.0):
    R = frame_from_normal(normal) @ Euler((0, 0, spin), 'XYZ').to_matrix().to_4x4()
    bm = bmesh.new()
    top = [bm.verts.new((u, v, thickness)) for (u, v) in outline]
    bot = [bm.verts.new((u, v, 0.0)) for (u, v) in outline]
    n = len(outline)
    bm.faces.new(top)
    bm.faces.new(list(reversed(bot)))
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((top[i], top[j], bot[j], bot[i]))
    base = (Vector(loc) + R.to_3x3() @ Vector((shift[0], shift[1], 0.0)) +
            Vector(normal).normalized() * offset)
    bmesh.ops.transform(bm, matrix=Matrix.Translation(base) @ R, verts=bm.verts)
    ob = obj_from_bm(name, bm, M)
    if bevel_w > 0:
        bevel(ob, bevel_w, 2)
    shade_smooth(ob, 32)
    return ob


def surface_strip_side(name, body, side, pts, width, M, offset=0.0025):
    hits = []
    for (y, z) in pts:
        hits.append(surf(body, (side * 2.5, y, z), (-side, 0, 0)))
    bm = bmesh.new()
    rows = []
    for i, (loc, nrm) in enumerate(hits):
        if i == 0:
            t = hits[1][0] - loc
        elif i == len(hits) - 1:
            t = loc - hits[-2][0]
        else:
            t = hits[i + 1][0] - hits[i - 1][0]
        t.normalize()
        w = nrm.cross(t).normalized() * (width / 2)
        base = loc + nrm * offset
        rows.append([bm.verts.new(base - w), bm.verts.new(base + w)])
    for a, b in zip(rows, rows[1:]):
        bm.faces.new((a[0], a[1], b[1], b[0]))
    ob = obj_from_bm(name, bm, M)
    shade_smooth(ob, 50)
    return ob


def surface_strip_top(name, body, pts, width, M, offset=0.0025):
    hits = []
    for (x, y) in pts:
        hits.append(surf(body, (x, y, 3.0), (0, 0, -1)))
    bm = bmesh.new()
    rows = []
    for i, (loc, nrm) in enumerate(hits):
        if i == 0:
            t = hits[1][0] - loc
        elif i == len(hits) - 1:
            t = loc - hits[-2][0]
        else:
            t = hits[i + 1][0] - hits[i - 1][0]
        t.normalize()
        w = nrm.cross(t).normalized() * (width / 2)
        base = loc + nrm * offset
        rows.append([bm.verts.new(base - w), bm.verts.new(base + w)])
    for a, b in zip(rows, rows[1:]):
        bm.faces.new((a[0], a[1], b[1], b[0]))
    ob = obj_from_bm(name, bm, M)
    shade_smooth(ob, 50)
    return ob


def build_details(M, body_empty, body):
    parts = []

    def add(ob):
        ob.parent = body_empty
        parts.append(ob)
        return ob

    # ---- front splitter ----
    outline = [
        (0.0, -2.44), (0.40, -2.43), (0.68, -2.38), (0.88, -2.28),
        (0.955, -2.14), (0.955, -2.02), (0.60, -2.04), (0.0, -2.05),
        (-0.60, -2.04), (-0.955, -2.02), (-0.955, -2.14), (-0.88, -2.28),
        (-0.68, -2.38), (-0.40, -2.43),
    ]
    add(make_plate('FrontSplitter', outline, 0.150, 0.040, M['Carbon'], 0.006))
    for sx in (1, -1):
        add(make_box(f'SplitterFence{sx}', (0.014, 0.25, 0.075),
                     (sx * 0.925, -2.14, 0.185), M['Carbon'], bevel_w=0.004))

    # ---- front grille + intakes + badge ----
    add(make_box('GrilleBack', (0.72, 0.06, 0.21), (0, -2.318, 0.335),
                 M['Trim'], rot=(math.radians(-10), 0, 0), bevel_w=0.022))
    for k in range(3):
        add(make_box(f'GrilleSlat{k}', (0.66, 0.020, 0.014),
                     (0, -2.352, 0.275 + k * 0.058), M['Chrome'],
                     rot=(math.radians(-10), 0, 0), bevel_w=0.003))
    for sx in (1, -1):
        add(make_box(f'FrontIntake{sx}', (0.24, 0.05, 0.13),
                     (sx * 0.545, -2.318, 0.300), M['Trim'],
                     rot=(math.radians(-8), 0, math.radians(-sx * 8)),
                     bevel_w=0.014))
        add(make_box(f'FrontIntakeBlade{sx}', (0.20, 0.05, 0.016),
                     (sx * 0.545, -2.334, 0.335), M['Carbon'],
                     rot=(math.radians(-8), 0, math.radians(-sx * 8)),
                     bevel_w=0.004))
    add(make_cyl('NoseBadge', 0.034, 0.010, (0, -2.355, 0.445), M['Chrome'],
                 axis='Y', verts=24))
    add(make_box('LowerIntake', (1.04, 0.06, 0.10), (0, -2.322, 0.245),
                 M['Trim'], rot=(math.radians(-8), 0, 0), bevel_w=0.018))
    for k in (-1, 1):
        add(make_box(f'LowerIntakeFin{k}', (0.018, 0.05, 0.09),
                     (k * 0.30, -2.336, 0.245), M['Carbon'],
                     rot=(math.radians(-8), 0, 0), bevel_w=0.003))

    # ---- headlights (surface-mounted on the nose corners) ----
    for sx in (1, -1):
        loc, nrm = surf(body, (sx * 0.60, -4.0, 0.455), (0, 1, 0))
        spin = math.radians(-sx * 7)
        add(box_on(f'HeadHousing{sx}', (0.46, 0.105, 0.040), loc, nrm,
                   M['Trim'], offset=-0.004, spin=spin, bevel_w=0.018,
                   bevel_seg=3))
        add(box_on(f'HeadLED{sx}', (0.27, 0.020, 0.010), loc, nrm,
                   M['Headlight'], offset=0.018, spin=spin,
                   shift=(-sx * 0.060, 0.020), bevel_w=0.004))
        add(box_on(f'HeadLED2{sx}', (0.11, 0.014, 0.008), loc, nrm,
                   M['Headlight'], offset=0.018, spin=spin,
                   shift=(-sx * 0.075, -0.018), bevel_w=0.003))
        add(box_on(f'HeadFang{sx}', (0.016, 0.082, 0.010), loc, nrm,
                   M['Headlight'], offset=0.018, spin=spin,
                   shift=(sx * 0.195, -0.004), bevel_w=0.003))
        add(box_on(f'HeadAmber{sx}', (0.030, 0.026, 0.008), loc, nrm,
                   M['Amber'], offset=0.018, spin=spin,
                   shift=(sx * 0.140, 0.030), bevel_w=0.002))

    # ---- hood vents ----
    for sx in (1, -1):
        for k in range(3):
            y = -1.30 - k * 0.052
            loc, nrm = surf(body, (sx * 0.29, y, 3.0), (0, 0, -1))
            add(box_on(f'HoodVent{sx}_{k}', (0.24, 0.020, 0.007), loc, nrm,
                       M['Trim'], offset=0.002, spin=math.radians(-sx * 4),
                       bevel_w=0.003))
    # hood shutlines along the fender edges
    for sx in (1, -1):
        pts = [(sx * 0.60, -2.14), (sx * 0.64, -1.80), (sx * 0.67, -1.40),
               (sx * 0.69, -1.06)]
        add(surface_strip_top(f'HoodSeam{sx}', body, pts, 0.005, M['Trim']))
    add(surface_strip_top('HoodFrontSeam', body,
                          [(-0.66, -2.19), (-0.33, -2.21), (0.0, -2.22),
                           (0.33, -2.21), (0.66, -2.19)], 0.005, M['Trim']))

    # ---- side skirts, intakes, fender vents, handles, mirrors ----
    for sx in (1, -1):
        add(make_box(f'SideSkirt{sx}', (0.040, 1.80, 0.060),
                     (sx * 0.900, 0.02, 0.180), M['Carbon'],
                     rot=(0, math.radians(sx * 1.0), 0), bevel_w=0.010))
        add(make_box(f'SkirtFin{sx}', (0.036, 0.14, 0.085),
                     (sx * 0.900, 0.90, 0.215), M['Carbon'],
                     rot=(math.radians(-10), 0, 0), bevel_w=0.008))
        # sculpted side intake ahead of the rear wheel
        iloc, inrm = surf(body, (sx * 2.5, 0.60, 0.585), (-sx, 0, 0))
        outline = [(sx * u, v) for (u, v) in [
            (-0.15, -0.040), (-0.115, 0.060), (0.135, 0.048), (0.105, -0.068),
        ]]
        add(panel_on(f'SideIntake{sx}', outline, iloc, inrm, M['Trim'],
                     thickness=0.010, offset=0.000, spin=math.radians(-4),
                     bevel_w=0.006))
        add(box_on(f'SideIntakeBlade{sx}', (0.25, 0.014, 0.012), iloc, inrm,
                   M['Carbon'], offset=0.014, spin=math.radians(-4),
                   bevel_w=0.003))
        # front fender vent behind the wheel
        floc, fnrm = surf(body, (sx * 2.5, -0.98, 0.60), (-sx, 0, 0))
        add(box_on(f'FenderVent{sx}', (0.115, 0.115, 0.010), floc, fnrm,
                   M['Trim'], offset=0.0, spin=0, bevel_w=0.008))
        for k in range(2):
            add(box_on(f'FenderVentBlade{sx}_{k}', (0.095, 0.010, 0.008),
                       floc, fnrm, M['Carbon'], offset=0.008, spin=0,
                       shift=(0, (k - 0.5) * 0.038), bevel_w=0.002))
        # flush door handle
        hloc, hnrm = surf(body, (sx * 2.5, 0.02, 0.78), (-sx, 0, 0))
        add(box_on(f'DoorHandle{sx}', (0.15, 0.028, 0.014), hloc, hnrm,
                   M['Chrome'], offset=0.004, spin=0, bevel_w=0.004))
        # mirror: stalk, painted pod, glass face
        add(make_box(f'MirrorStalk{sx}', (0.13, 0.032, 0.026),
                     (sx * 0.905, -0.72, 0.885), M['Trim'],
                     rot=(0, math.radians(sx * -7), 0), bevel_w=0.008))
        add(make_box(f'MirrorPod{sx}', (0.155, 0.085, 0.060),
                     (sx * 0.995, -0.705, 0.925), M['Paint'],
                     rot=(0, math.radians(sx * -4), math.radians(sx * 3)),
                     bevel_w=0.024, bevel_seg=3))
        add(make_box(f'MirrorGlass{sx}', (0.110, 0.006, 0.045),
                     (sx * 0.995, -0.660, 0.923), M['Glass'],
                     rot=(0, math.radians(sx * -4), math.radians(sx * 3)),
                     bevel_w=0.005))
        # door shutlines
        front = [(-0.90, 0.25), (-0.89, 0.40), (-0.88, 0.56), (-0.87, 0.70),
                 (-0.85, 0.83)]
        rear = [(0.50, 0.25), (0.51, 0.40), (0.53, 0.56), (0.55, 0.70),
                (0.57, 0.83)]
        add(surface_strip_side(f'DoorSeamF{sx}', body, sx, front, 0.005, M['Trim']))
        add(surface_strip_side(f'DoorSeamR{sx}', body, sx, rear, 0.005, M['Trim']))
    cap_loc, cap_nrm = surf(body, (2.5, 0.98, 0.80), (-1, 0, 0))
    add(make_cyl('FuelCap', 0.036, 0.006,
                 tuple(cap_loc + cap_nrm * 0.001), M['Chrome'],
                 axis='X', verts=28))

    # ---- rear: light bar, diffuser, exhausts, wing, deck ----
    tloc, tnrm = surf(body, (0.0, 4.0, 0.615), (0, -1, 0))
    add(box_on('TailHousing', (1.46, 0.075, 0.035), tloc, tnrm, M['Trim'],
               offset=0.0, spin=0, bevel_w=0.014))
    add(box_on('TailBar', (1.40, 0.026, 0.012), tloc, tnrm, M['Taillight'],
               offset=0.030, spin=0, bevel_w=0.006))
    add(box_on('ReverseBar', (0.17, 0.018, 0.010), tloc + Vector((0, 0, -0.075)),
               tnrm, M['ReverseLight'], offset=0.024, spin=0, bevel_w=0.004))
    add(box_on('RearValance', (1.34, 0.26, 0.018), tloc, tnrm, M['Trim'],
               offset=0.002, spin=0, shift=(0, -0.16), bevel_w=0.010))
    for sx in (1, -1):
        add(box_on(f'RearReflector{sx}', (0.10, 0.024, 0.010),
                   tloc + Vector((sx * 0.62, 0, -0.20)), tnrm, M['Amber'],
                   offset=0.026, spin=0, bevel_w=0.003))
    # rear plate + badge
    add(make_box('PlateFrame', (0.38, 0.010, 0.125), (0, 2.374, 0.425),
                 M['Trim'], rot=(math.radians(4), 0, 0), bevel_w=0.006))
    add(make_box('PlateRear', (0.34, 0.008, 0.105), (0, 2.380, 0.425),
                 M['Plate'], rot=(math.radians(4), 0, 0), bevel_w=0.004))
    add(make_cyl('RearBadge', 0.030, 0.008, (0, 2.381, 0.535), M['Chrome'],
                 axis='Y', verts=24))
    # diffuser
    add(make_box('RearDiffuser', (1.46, 0.36, 0.075), (0, 2.16, 0.235),
                 M['Carbon'], rot=(math.radians(10), 0, 0), bevel_w=0.012))
    for k in range(5):
        x = -0.56 + k * 0.28
        add(make_box(f'DiffuserFin{k}', (0.020, 0.32, 0.10), (x, 2.16, 0.225),
                     M['Carbon'], rot=(math.radians(10), 0, 0), bevel_w=0.003))
    # quad exhausts
    for sx in (1, -1):
        for k in range(2):
            x = sx * (0.30 + k * 0.145)
            add(make_cyl(f'Exhaust{sx}_{k}', 0.047, 0.15, (x, 2.355, 0.315),
                         M['Chrome'], axis='Y', verts=24))
            add(make_cyl(f'ExhaustInner{sx}_{k}', 0.038, 0.10, (x, 2.385, 0.315),
                         M['Trim'], axis='Y', verts=20))
            add(make_cyl(f'ExhaustGlow{sx}_{k}', 0.040, 0.008, (x, 2.432, 0.315),
                         M['BoostGlow'], axis='Y', verts=20))
    # rear deck vents
    for k in range(4):
        y = 1.62 + k * 0.085
        loc, nrm = surf(body, (0.0, y, 3.0), (0, 0, -1))
        add(box_on(f'DeckVent{k}', (0.64, 0.030, 0.008), loc, nrm, M['Trim'],
                   offset=0.002, spin=0, bevel_w=0.003))
    # swan-neck wing
    for sx in (1, -1):
        add(make_box(f'WingPost{sx}', (0.040, 0.10, 0.20),
                     (sx * 0.53, 2.03, 1.000), M['Carbon'],
                     rot=(math.radians(-6), 0, 0), bevel_w=0.008))
        add(make_box(f'WingArm{sx}', (0.040, 0.20, 0.034),
                     (sx * 0.53, 2.10, 1.085), M['Carbon'],
                     rot=(math.radians(-4), 0, 0), bevel_w=0.006))
        add(make_box(f'WingEndplate{sx}', (0.014, 0.30, 0.115),
                     (sx * 0.955, 2.115, 1.100), M['Carbon'],
                     rot=(math.radians(-9), 0, 0), bevel_w=0.005))
    add(make_box('WingBlade', (1.93, 0.30, 0.036), (0, 2.115, 1.100),
                 M['Carbon'], rot=(math.radians(-9), 0, 0), bevel_w=0.012,
                 bevel_seg=3))
    # roof fin + wiper
    add(make_box('SharkFin', (0.032, 0.15, 0.050), (0, 0.95, 1.235),
                 M['Trim'], rot=(math.radians(-10), 0, 0), bevel_w=0.010))
    add(make_box('Wiper', (0.56, 0.012, 0.008), (0, -0.925, 0.900),
                 M['Trim'], rot=(math.radians(8), 0, math.radians(3)),
                 bevel_w=0.003))
    # engine-cover shutlines
    add(surface_strip_top('DeckSeam', body,
                          [(-0.62, 1.80), (0.0, 1.79), (0.62, 1.80)],
                          0.005, M['Trim']))
    return parts


# ----------------------------------------------------------------------------
# studio + render
# ----------------------------------------------------------------------------

def setup_studio():
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = 64
    sc.cycles.use_denoising = True
    sc.render.resolution_x = 1200
    sc.render.resolution_y = 675
    sc.render.resolution_percentage = 100
    try:
        sc.view_settings.view_transform = 'AgX'
        sc.view_settings.look = 'AgX - Medium High Contrast'
    except Exception:
        pass
    w = sc.world
    if w is None:
        w = bpy.data.worlds.new('World')
        sc.world = w
    w.use_nodes = True
    bg = w.node_tree.nodes.get('Background')
    if bg:
        bg.inputs[0].default_value = (0.010, 0.012, 0.018, 1)
        bg.inputs[1].default_value = 0.30
    for name in ('StudioCam', 'StudioKey', 'StudioFill', 'StudioRim',
                 'StudioTarget', 'StudioFloor'):
        ob = bpy.data.objects.get(name)
        if ob:
            bpy.data.objects.remove(ob, do_unlink=True)
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=20.0)
    obj_from_bm('StudioFloor', bm, mat('StudioFloor', (0.030, 0.032, 0.038),
                                       0.0, 0.32))

    def area(name, loc, size, energy, color, target=(0, 0, 0.6)):
        ld = bpy.data.lights.new(name, 'AREA')
        ld.energy = energy
        ld.size = size
        ld.color = color
        ob = bpy.data.objects.new(name, ld)
        bpy.context.scene.collection.objects.link(ob)
        ob.location = loc
        d = Vector(target) - Vector(loc)
        ob.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
        return ob

    area('StudioKey', (3.8, -4.4, 4.4), 3.2, 1100, (1.0, 0.93, 0.84))
    area('StudioFill', (-4.6, -2.6, 2.4), 4.5, 300, (0.70, 0.80, 1.0))
    area('StudioRim', (0.0, 4.8, 3.6), 3.0, 800, (1.0, 0.86, 0.74))
    cd = bpy.data.cameras.new('StudioCam')
    cd.lens = 52
    cam = bpy.data.objects.new('StudioCam', cd)
    bpy.context.scene.collection.objects.link(cam)
    cam.location = (4.6, -5.4, 1.9)
    tgt = bpy.data.objects.new('StudioTarget', None)
    bpy.context.scene.collection.objects.link(tgt)
    tgt.location = (0, 0, 0.58)
    con = cam.constraints.new('TRACK_TO')
    con.target = tgt
    con.track_axis = 'TRACK_NEGATIVE_Z'
    con.up_axis = 'UP_Y'
    sc.camera = cam
    return cam


def render_shot(path, cam_loc=None, lens=None, res=(1000, 563), samples=48):
    sc = bpy.context.scene
    cam = sc.camera
    if cam is None:
        cam = setup_studio()
    if cam_loc:
        cam.location = cam_loc
    if lens:
        cam.data.lens = lens
    sc.render.resolution_x, sc.render.resolution_y = res
    sc.cycles.samples = samples
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)
    return path


# ----------------------------------------------------------------------------
# export
# ----------------------------------------------------------------------------

def join_by_material(body_empty, keep=None):
    """Collapse the ~120 body parts into one mesh per material."""
    if keep is None:
        keep = {'Paint', 'Glass', 'Trim', 'Carbon', 'Chrome', 'Tire', 'Rim',
                'RimDark', 'Headlight', 'Taillight', 'ReverseLight', 'BoostGlow',
                'Caliper', 'BrakeDisc', 'Amber', 'Interior', 'Plate'}
    groups = {}
    for ob in list(body_empty.children):
        if ob.type != 'MESH':
            continue
        name = ob.data.materials[0].name if ob.data.materials else 'Trim'
        if name not in keep:
            name = 'Trim'
        groups.setdefault(name, []).append(ob)
    joined = []
    for name, obs in groups.items():
        bpy.ops.object.select_all(action='DESELECT')
        for ob in obs:
            ob.select_set(True)
        bpy.context.view_layer.objects.active = obs[0]
        if len(obs) > 1:
            bpy.ops.object.join()
        target = bpy.context.view_layer.objects.active
        target.name = f'Body_{name}'
        target.data.name = f'Body_{name}'
        target.parent = body_empty
        joined.append(target)
    return joined


def export_car(path):
    bpy.ops.object.select_all(action='DESELECT')
    roots = []
    body = bpy.data.objects.get('Body')
    if body:
        roots.append(body)
        body.select_set(True)
        for ob in body.children_recursive:
            ob.select_set(True)
    for name in ('Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR'):
        empty = bpy.data.objects.get(name)
        if empty:
            roots.append(empty)
            empty.select_set(True)
            for ob in empty.children_recursive:
                ob.select_set(True)
    if body:
        bpy.context.view_layer.objects.active = body
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format='GLB',
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_animations=False,
        export_cameras=False,
        export_lights=False,
        export_extras=False,
        export_materials='EXPORT',
        export_image_format='NONE',
        export_texcoords=False,
        export_normals=True,
    )
    return path
