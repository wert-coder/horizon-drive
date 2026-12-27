"""HORIZON DRIVE fleet builder library — sculpted bodies, multi-spoke wheels,
analytic greenhouses, cockpit hookup and export for the launch roster.

Blender coordinates: -Y = forward, +X = car left, +Z = up.
After glTF Y-up export: +Z = forward, +Y = up, +X = car left.
"""
import math

import bpy
import bmesh
from mathutils import Vector, Matrix, Euler

import car_lib
import fleet_kit as kit
from fleet_kit import (Greenhouse, RAD, TAU, beam_between, boxes_mesh, cyls_mesh,
                       torus_mesh, revolve_x, grid_surface, lerp, clamp,
                       smoothstep, linspace, surf, surf_ok, top_z, top_blister,
                       arch_flare)

# Materials that may appear on direct children of Body and keep their own
# joined mesh (anything else is folded into Trim by join_by_material).
FLEET_MATS = {
    'Paint', 'Glass', 'Trim', 'Carbon', 'Chrome', 'DarkTrim', 'Tire', 'Rubber',
    'Rim', 'RimDark', 'Headlight', 'Taillight', 'HighMount', 'ReverseLight',
    'BoostGlow', 'Caliper', 'BrakeDisc', 'Amber', 'Interior', 'InteriorAccent',
    'InteriorScreen', 'InteriorGlow', 'Seat', 'Carpet', 'Mirror', 'Plate',
    'BedLiner',
}


# ----------------------------------------------------------------------------
# materials
# ----------------------------------------------------------------------------

def make_fleet_materials():
    M = car_lib.make_materials()
    # Dark, low-gloss cabin materials so the windshield stays the bright focus.
    M['Interior'] = car_lib.mat('Interior', (0.030, 0.032, 0.038), metallic=0.0, rough=0.84)
    M['InteriorAccent'] = car_lib.mat('InteriorAccent', (0.150, 0.160, 0.185),
                                      metallic=0.80, rough=0.34)
    M['InteriorScreen'] = car_lib.mat('InteriorScreen', (0.008, 0.010, 0.014),
                                      metallic=0.25, rough=0.12,
                                      emission=(0.06, 0.20, 0.34), strength=0.38)
    M['InteriorGlow'] = car_lib.mat('InteriorGlow', (0.50, 0.19, 0.04),
                                    metallic=0.1, rough=0.3,
                                    emission=(1.0, 0.45, 0.12), strength=1.8)
    M['Seat'] = car_lib.mat('Seat', (0.070, 0.036, 0.028), metallic=0.0, rough=0.62)
    M['Carpet'] = car_lib.mat('Carpet', (0.018, 0.019, 0.022), metallic=0.0, rough=0.95)
    M['BedLiner'] = car_lib.mat('BedLiner', (0.024, 0.025, 0.028), metallic=0.0, rough=0.88)
    M['Mirror'] = car_lib.mat('Mirror', (0.14, 0.16, 0.20), metallic=1.0, rough=0.04)
    M['DarkTrim'] = car_lib.mat('DarkTrim', (0.010, 0.011, 0.013), metallic=0.45,
                                rough=0.26, coat=0.7, coat_rough=0.04)
    M['HighMount'] = car_lib.mat('HighMount', (0.30, 0.004, 0.006), metallic=0.2,
                                 rough=0.14, emission=(1.0, 0.03, 0.015), strength=2.0)
    M['BrakeDisc'] = car_lib.mat('BrakeDisc', (0.34, 0.35, 0.37), metallic=1.0, rough=0.36)
    return M


# ----------------------------------------------------------------------------
# body + wheel wells
# ----------------------------------------------------------------------------

def build_fleet_body(M, cfg):
    """Loft the paint shell from cfg['stations'] and cut wheel arches."""
    stations = cfg['stations']
    sections = [car_lib.body_section(*s) for s in stations]
    body = car_lib.loft('BodyShell', sections, M['Paint'], closed=True, cap=True,
                        subsurf_levels=cfg.get('body_subsurf', 1), smooth=32)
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
    car_lib.shade_smooth(body, 32)

    # dark wheel-well cups
    wells = []
    wheel_x = cfg['track'] * 0.5
    out_face = cfg['half_w'] - 0.012
    for sx in (1, -1):
        for axle_y, r in ((cfg['front_axle_y'], cfg['arch_f']),
                          (cfg['rear_axle_y'], cfg['arch_r'])):
            rw = r + 0.024
            x_in = sx * (wheel_x - 0.30)
            x_out = sx * out_face
            segs = 36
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

def _spoke(bm, ang0, ang1, r0, r1, w0, w1, x_base, d0, d1, side, crest=0.72):
    """Tapered chamfered spoke prism from (r0, ang0) to (r1, ang1); side=+-1
    mirrors it across the wheel mid-plane. Angle 0 points to +Z, positive
    angles rotate toward +Y."""
    def ring(r, ang, w, d):
        c = min(w, d) * 0.30
        sec = [(-w / 2, 0.0), (w / 2, 0.0), (w / 2 - c, d * crest),
               (w / 2 - c * 1.55, d), (-w / 2 + c * 1.55, d),
               (-w / 2 + c, d * crest)]
        s, co = math.sin(ang), math.cos(ang)
        return [Vector((side * (x_base + u), r * s + t * co, r * co - t * s))
                for (t, u) in sec]
    va = [bm.verts.new(p) for p in ring(r0, ang0, w0, d0)]
    vb = [bm.verts.new(p) for p in ring(r1, ang1, w1, d1)]
    n = 6
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((va[i], va[j], vb[j], vb[i]))
    bm.faces.new(list(reversed(va)))
    bm.faces.new(vb)


def _add_spokes(bm, style, s, rim_r, side):
    r0 = 0.060 * s
    r1 = rim_r - 0.012 * s
    xb = 0.046 * s
    if style == 'twin5':
        for k in range(5):
            base = TAU * k / 5.0 + RAD(18.0)
            for sp in (-1, 1):
                _spoke(bm, base + sp * RAD(3.2), base + sp * RAD(7.6), r0, r1,
                       0.030 * s, 0.021 * s, xb, 0.040 * s, 0.024 * s, side)
    elif style == 'blade5':
        for k in range(5):
            base = TAU * k / 5.0 + RAD(18.0)
            _spoke(bm, base, base, r0, r1, 0.084 * s, 0.064 * s, xb,
                   0.044 * s, 0.026 * s, side, crest=0.80)
    elif style == 'mag5':
        for k in range(5):
            base = TAU * k / 5.0
            _spoke(bm, base, base, r0, r1, 0.056 * s, 0.082 * s, xb,
                   0.042 * s, 0.028 * s, side, crest=0.64)
    elif style == 'six':
        for k in range(6):
            base = TAU * k / 6.0
            _spoke(bm, base, base, r0, r1, 0.068 * s, 0.056 * s, xb,
                   0.048 * s, 0.030 * s, side, crest=0.74)


def _add_dark_spokes(bm, style, s, rim_r, side):
    """Secondary contrasting spokes (between the bright blades)."""
    r0 = 0.060 * s
    r1 = rim_r - 0.014 * s
    xb = 0.040 * s
    if style == 'blade5':
        for k in range(5):
            base = TAU * k / 5.0 + RAD(18.0 + 36.0)
            _spoke(bm, base, base, r0, r1, 0.036 * s, 0.028 * s, xb,
                   0.032 * s, 0.020 * s, side, crest=0.74)
    elif style == 'twin5':
        for k in range(5):
            base = TAU * k / 5.0 + RAD(18.0)
            _spoke(bm, base, base, r0 + 0.012 * s, r1 - 0.02 * s, 0.014 * s, 0.012 * s,
                   xb + 0.006 * s, 0.030 * s, 0.018 * s, side, crest=0.74)


def build_wheel_mesh(M, cfg, name, width):
    """Symmetric deep-dish wheel (tyre + rim + spokes + disc) centred on the
    origin with the axle along X. Because the mesh is mirror-symmetric across
    its mid-plane the same data serves both sides of the car (deterministic
    spin direction, one glTF mesh for FL/FR)."""
    R = cfg['wheel_radius']
    s = R / 0.36
    hw = width / 2.0
    segs = cfg.get('wheel_segs', 44)
    style = cfg.get('wheel_style', 'twin5')
    rim_frac = cfg.get('rim_frac', 0.70)
    rim_r = R * rim_frac
    sd = R - rim_r
    parts = []

    # --- tyre: sidewall bulge, rounded shoulders, circumferential grooves ---
    half = [
        (0.860, rim_r - 0.004 * s),
        (0.930, rim_r + 0.12 * sd),
        (0.985, rim_r + 0.44 * sd),
        (1.000, rim_r + 0.72 * sd),
        (0.958, rim_r + 0.90 * sd),
        (0.895, R - 0.050 * sd - 0.004 * s),
        (0.810, R - 0.014 * s),
        (0.700, R - 0.002 * s),
        (0.600, R - 0.008 * s),
        (0.520, R - 0.001 * s),
        (0.420, R - 0.008 * s),
        (0.250, R - 0.001 * s),
        (0.150, R - 0.008 * s),
        (0.085, R - 0.001 * s),
    ]
    prof = [(x * hw, r) for (x, r) in half] + [(-x * hw, r) for (x, r) in reversed(half)]
    prof += [(-0.86 * hw, rim_r - 0.032 * s), (0.86 * hw, rim_r - 0.032 * s)]
    amp = (0.0055 if style == 'six' else 0.0032) * s
    tread_min = R - 0.0025 * s
    n_half = len(half)

    def tread_mod(j, k, x, r):
        if r >= tread_min - 1e-9 and 0.30 * hw < abs(x) < 0.90 * hw:
            return amp if (j // 2) % 2 == 0 else -amp
        if style == 'six' and k in (5, 6, 27 - 6, 27 - 5) and abs(x) > 0.3 * hw:
            return amp * 0.9 if (j // 2) % 2 == 0 else 0.0
        return 0.0

    parts.append(revolve_x(name + '_tire', prof, M['Tire'], segments=segs, mod=tread_mod))

    # --- dark inner barrel + bright lips on both faces ---
    barrel = [(-0.80 * hw, rim_r - 0.036 * s), (0.80 * hw, rim_r - 0.036 * s),
              (0.80 * hw, rim_r - 0.012 * s), (-0.80 * hw, rim_r - 0.012 * s)]
    parts.append(revolve_x(name + '_barrel', barrel, M['RimDark'], segments=segs))
    lip = [(0.76 * hw, rim_r - 0.046 * s), (0.84 * hw, rim_r - 0.036 * s),
           (0.905 * hw, rim_r - 0.016 * s), (0.950 * hw, rim_r - 0.004 * s),
           (0.926 * hw, rim_r - 0.028 * s), (0.74 * hw, rim_r - 0.052 * s)]
    parts.append(revolve_x(name + '_lipA', lip, M['Rim'], segments=segs))
    part_lip = [(-0.76 * hw, rim_r - 0.046 * s), (-0.93 * hw, rim_r - 0.006 * s),
                (-0.926 * hw, rim_r - 0.030 * s), (-0.74 * hw, rim_r - 0.052 * s)]
    parts.append(revolve_x(name + '_lipB', part_lip, M['Rim'], segments=segs))

    # --- spokes ---
    bm = bmesh.new()
    for side in (1, -1):
        _add_spokes(bm, style, s, rim_r, side)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    sp = kit.obj_raw(name + '_spokes', bm, M['Rim'])
    car_lib.shade_smooth(sp, 30)
    parts.append(sp)
    if style in ('blade5', 'twin5'):
        bm = bmesh.new()
        for side in (1, -1):
            _add_dark_spokes(bm, style, s, rim_r, side)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        dsp = kit.obj_raw(name + '_darkspokes', bm, M['RimDark'])
        car_lib.shade_smooth(dsp, 30)
        parts.append(dsp)

    # --- hub, centre caps, lug nuts ---
    parts.append(car_lib.make_cyl(name + '_hub', 0.074 * s, 0.172 * s, (0, 0, 0),
                                  M['Rim'], axis='X', verts=14, smooth=55))
    parts.append(cyls_mesh(name + '_caps',
                           [(0.048 * s, 0.018 * s, (0.090 * s, 0, 0), 'X'),
                            (0.048 * s, 0.018 * s, (-0.090 * s, 0, 0), 'X')],
                           M['RimDark'], verts=12))
    parts.append(cyls_mesh(name + '_badges',
                           [(0.024 * s, 0.010 * s, (0.0995 * s, 0, 0), 'X'),
                            (0.024 * s, 0.010 * s, (-0.0995 * s, 0, 0), 'X')],
                           M['Chrome'], verts=12))
    nl = 6 if style == 'six' else 5
    lugs = []
    for side in (1, -1):
        for k in range(nl):
            a = TAU * k / nl + (RAD(36.0) if nl == 5 else RAD(30.0))
            lugs.append((0.0105 * s, 0.018 * s,
                         (side * 0.093 * s, 0.052 * s * math.cos(a), 0.052 * s * math.sin(a)), 'X'))
    parts.append(cyls_mesh(name + '_lugs', lugs, M['Chrome'], verts=6))

    # --- brake disc + hat ---
    disc_r = rim_r - 0.046 * s
    dp = [(-0.014 * s, 0.070 * s), (-0.014 * s, disc_r - 0.004 * s),
          (-0.010 * s, disc_r), (0.010 * s, disc_r), (0.014 * s, disc_r - 0.004 * s),
          (0.014 * s, 0.070 * s)]
    parts.append(revolve_x(name + '_disc', dp, M['BrakeDisc'], segments=24))
    parts.append(car_lib.make_cyl(name + '_hat', 0.084 * s, 0.052 * s, (0, 0, 0),
                                  M['RimDark'], axis='X', verts=12, smooth=55))

    # --- beadlock bolts for the off-road wheel ---
    if style == 'six':
        bolts = []
        for side in (1, -1):
            for k in range(10):
                a = TAU * k / 10.0 + RAD(18.0)
                rr = rim_r - 0.026 * s
                bolts.append((0.0085 * s, 0.016 * s,
                              (side * 0.905 * hw, rr * math.cos(a), rr * math.sin(a)), 'X'))
        parts.append(cyls_mesh(name + '_beadbolts', bolts, M['Chrome'], verts=6))

    return car_lib.join_objects(parts, name)


def build_fleet_wheels(M, cfg):
    """Create Wheel_FL/FR/RL/RR empties at spec track/wheelbase/radius.
    One symmetric wheel mesh serves all four corners, so the exporter writes
    the wheel geometry once per vehicle."""
    wx = cfg['track'] * 0.5
    fy = cfg['front_axle_y']
    ry = cfg['rear_axle_y']
    z = cfg['wheel_radius']
    width = cfg.get('tire', cfg.get('tire_f', 0.26))
    proto = build_wheel_mesh(M, cfg, 'Wheel', width)

    def place(name, x, y):
        ob = proto.copy()
        ob.data = proto.data
        ob.name = name + '_mesh'
        bpy.context.scene.collection.objects.link(ob)
        empty = bpy.data.objects.new(name, None)
        bpy.context.scene.collection.objects.link(empty)
        empty.location = (x, y, z)
        ob.parent = empty
        ob.location = (0, 0, 0)
        return empty

    empties = [
        place('Wheel_FL', wx, fy),
        place('Wheel_FR', -wx, fy),
        place('Wheel_RL', wx, ry),
        place('Wheel_RR', -wx, ry),
    ]
    bpy.data.objects.remove(proto, do_unlink=True)
    return empties


def build_fleet_calipers(M, body_empty, cfg):
    """Fixed calipers in the Body group, tucked between brake disc and spokes."""
    s = cfg['wheel_radius'] / 0.36
    wx = cfg['track'] * 0.5
    R = cfg['wheel_radius']
    rim_r = R * cfg.get('rim_frac', 0.70)
    disc_r = rim_r - 0.046 * s
    r_in, r_out = disc_r - 0.070 * s, disc_r + 0.012 * s
    objs = []
    for side in (1, -1):
        for axle_y, centre_deg in ((cfg['front_axle_y'], cfg.get('caliper_f', 38.0)),
                                   (cfg['rear_axle_y'], cfg.get('caliper_r', 44.0))):
            a0 = RAD(centre_deg - 31.0)
            a1 = RAD(centre_deg + 31.0)
            segs = 10
            xc = side * (wx + 0.029 * s)
            dx = 0.017 * s
            bm = bmesh.new()
            rings = []
            for i in range(segs + 1):
                a = a0 + (a1 - a0) * i / segs
                ca, sa = math.cos(a), math.sin(a)
                dx_i = dx * (0.62 + 0.38 * math.sin(math.pi * i / segs))
                rings.append([
                    bm.verts.new((xc - dx_i, axle_y + r_in * ca, R + r_in * sa)),
                    bm.verts.new((xc + dx_i, axle_y + r_in * ca, R + r_in * sa)),
                    bm.verts.new((xc + dx_i, axle_y + r_out * ca, R + r_out * sa)),
                    bm.verts.new((xc - dx_i, axle_y + r_out * ca, R + r_out * sa)),
                ])
            for ra, rb in zip(rings, rings[1:]):
                for j in range(4):
                    j2 = (j + 1) % 4
                    bm.faces.new((ra[j], ra[j2], rb[j2], rb[j]))
            bm.faces.new(list(reversed(rings[0])))
            bm.faces.new(rings[-1])
            cal = car_lib.obj_from_bm(f'caliper_{side}_{axle_y}', bm, M['Caliper'])
            car_lib.bevel(cal, 0.006 * s, 1)
            car_lib.shade_smooth(cal, 55)
            cal.parent = body_empty
            objs.append(cal)
    return objs


# ----------------------------------------------------------------------------
# greenhouse (analytic glass shell + roof skin + pillars + window trim)
# ----------------------------------------------------------------------------

def build_fleet_canopy(M, body_empty, cfg):
    """Glass greenhouse, painted roof panel, dark pillars / headers and a
    beltline strip. Per-car pillar paths come from cfg['gh_trim']."""
    gh = Greenhouse(cfg['canopy'])
    cfg['_gh'] = gh
    parts = []

    def add(ob):
        ob.parent = body_empty
        parts.append(ob)
        return ob

    glass = gh.glass_sheet('GlassCanopy', M['Glass'], ny=cfg.get('glass_ny', 32))
    add(glass)
    rf, rr, te = cfg['roof']
    roof = gh.patch('RoofPanel', rf, rr, cfg.get('roof_ny', 14), -te, te, 11,
                    M['Paint'], offset=0.004, thickness=0.008)
    add(roof)

    ghc = cfg['gh_trim']
    dark = M['DarkTrim']

    # windscreen / rear window header bands
    if ghc.get('header', True):
        hw = ghc.get('header_w', 0.050)
        add(gh.patch('WindscreenHeader', rf - hw, rf + 0.014, 3,
                     -(te + 0.035), te + 0.035, 11, dark, offset=0.006, thickness=0.010))
    if ghc.get('rear_header', True):
        hw = ghc.get('rear_header_w', 0.056)
        add(gh.patch('RearWindowHeader', rr - 0.014, rr + hw, 3,
                     -(te + 0.035), te + 0.035, 11, dark, offset=0.006, thickness=0.010))

    def add_pair(name, path, half_w, thick, mat, offset=0.005, width_fn=None,
                 n=12, taper_ends=0.0):
        for sx in (1, -1):
            p = [(y, sx * t) for (y, t) in path]
            add(gh.ribbon(f'{name}{sx}', p, half_w, thick, mat, offset=offset, n=n,
                          width_fn=width_fn, taper_ends=taper_ends))

    for spec in ghc.get('pillars', []):
        add_pair(spec['name'], spec['path'], spec['w'], spec.get('thick', 0.012),
                 M[spec.get('mat', 'DarkTrim')], offset=spec.get('offset', 0.005),
                 n=spec.get('n', 12), taper_ends=spec.get('taper', 0.0))

    bl = ghc.get('belt')
    if bl:
        ya = gh.y0 + bl.get('y0_pad', 0.02)
        yb = gh.y1 - bl.get('y1_pad', 0.02)
        add_pair('BeltlineTrim', [(ya, 4.92), ((ya + yb) * 0.5, 4.92), (yb, 4.92)],
                 0.018, 0.013, M[bl.get('mat', 'Chrome')], offset=0.003, n=18)

    # optional roof drip rails (thin paint strips along the roof edge)
    if ghc.get('drip'):
        css = ghc['drip']
        ml = css.get('mat', 'Paint')
        add_pair('DripRail', [(rf, te + 0.02), ((rf + rr) * 0.5, te + 0.02), (rr, te + 0.02)],
                 css.get('w', 0.016), 0.014, M[ml], offset=0.002, n=10)

    return dict(glass=glass, roof=roof, gh=gh, parts=parts)


# ----------------------------------------------------------------------------
# cockpit hookup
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


def build_interior(M, body_empty, ck):
    import fleet_interior
    return fleet_interior.build_interior(M, body_empty, ck)


def finalize_vehicle(path, body_empty):
    """Join exterior parts into Body_<Material> meshes and export the GLB."""
    car_lib.join_by_material(body_empty, keep=FLEET_MATS)
    car_lib.export_car(path)
    return path
