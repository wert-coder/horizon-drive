"""Driver-eye cockpit builder for the HORIZON DRIVE launch fleet.

Blender coordinates: forward = -Y, car left = +X, up = +Z.
The whole cabin is one joined mesh (`Interior_Cabin`) under the `Interior`
empty, plus the steerable wheel under `Steer_Wheel` (empty) and the
`DriverEye` anchor. In the game's driver view only the `Interior` subtree is
drawn and the exterior glass/shell is hidden, so every silhouette the driver
sees — dash top, hooded binnacle, gauges, centre screen, vents, pillars,
headliner, seats, door cards, console and steering wheel — is built here.

Each car passes a `style` key in `cockpit`:
  sport   (GT)      low cowl, dual dials + centre display, stitched buckets
  compact (hatch)   tall pod binnacle, slim dash, practical console
  retro   (muscle)  chrome-ringed twin pods, chrome trim, T-bar shifter
  offroad (trail)   upright dash, chunky controls, grab handle, big screen
"""
import math

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

import car_lib
import fleet_kit as kit

TAU = math.pi * 2
RAD = math.radians


# ----------------------------------------------------------------------------
# canopy interpolation + roof lining section
# ----------------------------------------------------------------------------

def _interp_canopy(stations, y):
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


def _ceiling_section(y, wb, base, top, inset=0.030, wf=0.93, drop=0.10):
    """Roof lining cross-section: upper band of the canopy arc (roof + upper
    side rails), leaving the side glass open."""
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
        if f > f_low + 0.05 and f < 0.96:
            fs.append(f)
    left = []
    for f in fs:
        left.append((wf * wb * xf(f), y, base + f * h_i))
    left.append((0.0, y, top_i))
    right = [(-x, yy, zz) for (x, yy, zz) in reversed(left[:-1])]
    return left + right


# ----------------------------------------------------------------------------
# local mesh helpers
# ----------------------------------------------------------------------------

def _arc_tube(name, r_major, r_minor, a0, a1, major_seg, minor_seg, M):
    """Partial torus in the XY plane (rim sleeve), centred on the origin."""
    bm = bmesh.new()
    rings = []
    for i in range(major_seg + 1):
        a = a0 + (a1 - a0) * i / major_seg
        ca, sa = math.cos(a), math.sin(a)
        ring = []
        for j in range(minor_seg):
            b = TAU * j / minor_seg
            rr = r_major + r_minor * math.cos(b)
            ring.append(bm.verts.new((rr * ca, rr * sa, r_minor * math.sin(b))))
        rings.append(ring)
    for ra, rb in zip(rings, rings[1:]):
        for j in range(minor_seg):
            j2 = (j + 1) % minor_seg
            bm.faces.new((ra[j], ra[j2], rb[j2], rb[j]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = kit.obj_raw(name, bm, M)
    car_lib.shade_smooth(ob, 60)
    return ob


def _taper_box(name, xc, yc, z0, z1, w0, w1, d0, d1, M):
    """Frustum block: wider footprint at the base than at the top."""
    bm = bmesh.new()
    vs = []
    for (z, w, d) in ((z0, w0, d0), (z1, w1, d1)):
        for (sx, sy) in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            vs.append(bm.verts.new((xc + sx * w * 0.5, yc + sy * d * 0.5, z)))
    for f in ((0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1), (1, 5, 6, 2),
              (2, 6, 7, 3), (3, 7, 4, 0)):
        bm.faces.new([vs[i] for i in f])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return kit.obj_raw(name, bm, M)


def build_interior(M, body_empty, ck):
    eye_x = ck.get('eye_x', 0.0)
    eye_y = ck['eye_y']
    eye_z = ck['eye_z']
    hw = ck['hw']
    floor_z = ck['floor_z']
    door_top = ck['door_top_z']
    dash_front = ck['dash_front']
    dash_rear = ck['dash_rear']
    dash_top = ck['dash_top']
    cl_z = ck['cluster_z']
    cl_w = ck.get('cluster_w', 0.23)
    cl_h = ck.get('cluster_h', 0.068)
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
    inset = ck.get('ceiling_inset', 0.030)
    steer_x = ck.get('steer_x', eye_x)
    seat_x = ck.get('seat_x', eye_x)
    style = ck.get('style', 'sport')
    retro = style == 'retro'
    offroad = style == 'offroad'

    interior = bpy.data.objects.new('Interior', None)
    bpy.context.scene.collection.objects.link(interior)
    interior.parent = body_empty

    parts = []

    def add(ob):
        parts.append(ob)
        return ob

    def box(name, size, loc, mat, bevel=0.0, seg=1, rot=(0.0, 0.0, 0.0)):
        return add(car_lib.make_box(name, size, loc, M[mat], rot=rot,
                                    bevel_w=bevel, bevel_seg=seg, smooth=60))

    def cyl(name, r, d, loc, mat, axis='Y', verts=20, rot=(0.0, 0.0, 0.0)):
        return add(car_lib.make_cyl(name, r, d, loc, M[mat], axis=axis, verts=verts,
                                    rot_extra=rot, smooth=55))

    def torus(name, major, minor, loc, mat, axis='Y', mseg=22, nseg=6):
        return add(car_lib.make_torus(name, major, minor, loc, M[mat], axis=axis,
                                      major_seg=mseg, minor_seg=nseg))

    def beam(name, p0, p1, w, d, mat, bevel=0.0, seg=1):
        return add(kit.beam_between(name, p0, p1, w, d, M[mat], bevel_w=bevel,
                                    smooth=60, bevel_seg=seg))

    # ========================================================================
    # dashboard: sculpted cross-section sweeping the full cabin width
    # ========================================================================
    y0, y1 = dash_front, dash_rear
    L = max(0.04, y1 - y0)
    x_half = hw * 0.992
    knee_top = max(floor_z + 0.17, dash_top - 0.235)
    prof = [
        (y0, floor_z + 0.035),
        (y0, dash_top - 0.012),
        (y0 + min(0.030, L * 0.40), dash_top),
        (y1 - min(0.038, L * 0.40), dash_top),
        (y1, dash_top - min(0.028, L * 0.30)),
        (y1, knee_top),
        (y1 - min(0.055, L * 0.48), knee_top - 0.014),
        (y1 - min(0.080, L * 0.60), floor_z + 0.06),
        (y0 + 0.012, floor_z + 0.018),
    ]
    dash = add(kit.prism_x('DashBody', prof, -x_half, x_half, M['Interior']))
    car_lib.bevel(dash, 0.014, 1)
    car_lib.shade_smooth(dash, 60)

    # soft-touch top pad rolling over the rear edge (top surface = dash_top)
    pad_d = min(0.11, max(0.06, L + 0.04))
    box('DashPad', (hw * 1.88, pad_d, 0.022),
        (0.0, y1 + 0.008, dash_top - 0.011), 'Interior', bevel=0.010, seg=1)
    if not offroad:
        # contrast top-stitch line along the rear edge of the pad
        box('DashPadStitch', (hw * 1.80, 0.006, 0.005),
            (0.0, y1 + 0.008 + pad_d * 0.5 - 0.010, dash_top - 0.004),
            'InteriorAccent', bevel=0.0015)

    # satin trim band + ambient light line across the fascia
    trim_z = dash_top - 0.088
    trim_x0, trim_x1 = -hw * 0.88, hw * 0.88
    # leave a gap around the centre stack / cluster on the driver side
    box('DashTrimR', (hw * 0.86, 0.012, 0.017),
        (-hw * 0.46, y1 + 0.004, trim_z), 'InteriorAccent', bevel=0.004)
    box('DashTrimL', (hw * 0.26, 0.012, 0.017),
        (hw * 0.76, y1 + 0.004, trim_z), 'InteriorAccent', bevel=0.004)
    if retro:
        box('DashChromeLine', (hw * 1.76, 0.010, 0.007),
            (0.0, y1 + 0.005, trim_z - 0.022), 'Chrome', bevel=0.002)
    box('DashAmbient', (hw * 1.58, 0.008, 0.005),
        (0.0, y1 + 0.003, trim_z - 0.020 if not retro else trim_z - 0.034),
        'InteriorGlow')
    # lower fascia seam strip
    box('DashLowerTrim', (hw * 1.70, 0.012, 0.012),
        (0.0, y1 + 0.002, knee_top + 0.020), 'Interior', bevel=0.004)

    # passenger side inlay: dark brushed panel with an embossed bar motif
    pz = trim_z + 0.030
    box('PassInlay', (hw * 0.62, 0.010, 0.036),
        (-hw * 0.50, y1 + 0.004, pz), 'Interior', bevel=0.007)
    for i, (bx, bw) in enumerate(((-hw * 0.70, 0.050), (-hw * 0.60, 0.030),
                                  (-hw * 0.52, 0.016))):
        box(f'PassInlayBar{i}', (bw, 0.006, 0.008),
            (bx, y1 + 0.010, pz), 'InteriorAccent', bevel=0.0015)

    # ========================================================================
    # instrument binnacle + gauges + centre display
    # ========================================================================
    cl_bot = cl_z - cl_h * 0.5
    cl_top = cl_z + cl_h * 0.5
    brow_bot = cl_top + 0.007
    brow_top = brow_bot + 0.024
    y_brow_f = y1 - min(0.065, L * 0.7)
    y_brow_r = y1 + (0.072 if offroad else 0.056)

    # plinth between dash top and the pod (when the cluster sits above dash)
    if cl_bot - 0.008 > dash_top + 0.004:
        pb = cl_bot - 0.006 - dash_top
        plinth = add(_taper_box('BinnaclePlinth', steer_x, y1 - 0.028,
                                dash_top - 0.004, dash_top + pb + 0.004,
                                cl_w + 0.128, cl_w + 0.054,
                                0.132, 0.086, M['Interior']))
        car_lib.bevel(plinth, 0.009, 1)
        car_lib.shade_smooth(plinth, 60)
        box('BinnaclePlinthTrim', (cl_w + 0.022, 0.008, 0.010),
            (steer_x, y1 + 0.004, dash_top + 0.024), 'InteriorAccent', bevel=0.002)

    # arched hood over the dials (closed prism profile in y/z)
    hood = [
        (y_brow_f, brow_bot - 0.028),
        (y_brow_f, brow_bot + 0.004),
        (y_brow_f + 0.020, brow_top),
        (y_brow_r - 0.026, brow_top + 0.003),
        (y_brow_r, brow_top - 0.008),
        (y_brow_r - 0.006, brow_top - 0.020),
        (y_brow_r - 0.030, brow_bot + 0.006),
        (y_brow_f + 0.018, brow_bot - 0.006),
    ]
    hx0, hx1 = steer_x - cl_w * 0.5 - 0.050, steer_x + cl_w * 0.5 + 0.050
    brow = add(kit.prism_x('BinnacleHood', hood, hx0, hx1, M['Interior']))
    car_lib.bevel(brow, 0.005, 1)
    car_lib.shade_smooth(brow, 60)
    for sx in (1, -1):
        side_x = steer_x + sx * (cl_w * 0.5 + 0.044)
        # side cheek closing the hood into the dash
        cheek = [
            (y1 - 0.060, cl_bot - 0.004),
            (y1 - 0.060, brow_bot + 0.002),
            (y1 - 0.038, brow_top),
            (y1 + 0.014, brow_top - 0.006),
            (y1 + 0.020, brow_bot + 0.004),
            (y1 + 0.008, cl_bot - 0.004),
        ]
        ch = add(kit.prism_x(f'BinnacleCheek{sx}', cheek, side_x - 0.007, side_x + 0.007,
                             M['Interior']))
        car_lib.bevel(ch, 0.004, 1)
        car_lib.shade_smooth(ch, 60)

    # cluster face panel
    face_y = y1 + 0.016
    box('ClusterBezel', (cl_w + 0.020, 0.014, cl_h + 0.020),
        (steer_x, y1 + 0.007, cl_z), 'Interior', bevel=0.005)
    box('ClusterVisorLip', (cl_w + 0.006, 0.026, 0.008),
        (steer_x, y1 + 0.020, cl_top + 0.011), 'Interior', bevel=0.003,
        rot=(RAD(22.0), 0.0, 0.0))

    ring_mat = 'Chrome' if retro else 'InteriorAccent'
    face_mat = 'InteriorScreen' if not retro else 'Interior'

    def dial(cx, cz, r, needle_deg, ring, face, ticks=8):
        fy = face_y + 0.004
        cyl('DialFace', r * 0.94, 0.005, (cx, fy, cz), face, axis='Y', verts=22)
        torus('DialRing', r, 0.0030 * (r / 0.035), (cx, fy + 0.0035, cz), ring,
              axis='Y', mseg=22, nseg=5)
        torus('DialInner', r * 0.70, 0.0015, (cx, fy + 0.0040, cz), 'InteriorGlow',
              axis='Y', mseg=18, nseg=4)
        # tick marks (merged into one object)
        bm = bmesh.new()
        for k in range(ticks):
            a = TAU * k / ticks
            rr = r * 0.83
            c = (cx + math.sin(a) * rr, fy + 0.0052, cz + math.cos(a) * rr)
            m = (Matrix.Translation(Vector(c)) @
                 Euler((0.0, a, 0.0), 'XYZ').to_matrix().to_4x4() @
                 Matrix.Diagonal((0.0030, 0.0030, r * 0.13, 1.0)))
            bmesh.ops.create_cube(bm, size=1.0, matrix=m)
        ticks_ob = kit.obj_raw('DialTicks', bm, M['InteriorGlow'])
        car_lib.shade_smooth(ticks_ob, 60)
        add(ticks_ob)
        # needle
        ang = RAD(needle_deg)
        nl = r * 0.68
        box('DialNeedle', (0.0030, 0.0030, nl),
            (cx + math.sin(ang) * nl * 0.34, fy + 0.0068, cz + math.cos(ang) * nl * 0.34),
            'InteriorGlow', rot=(0.0, ang, 0.0))
        cyl('DialCap', r * 0.14, 0.007, (cx, fy + 0.0085, cz), ring, axis='Y', verts=12)

    g_r = min(cl_h * 0.44, 0.044 if not offroad else 0.042)
    if retro:
        dx = cl_w * 0.305
        dial(steer_x - dx, cl_z, g_r, -38.0, 'Chrome', 'Interior')
        dial(steer_x + dx, cl_z, g_r, 52.0, 'Chrome', 'Interior')
        # small centre fuel/temp gauge
        dial(steer_x, cl_z - 0.002, g_r * 0.42, 20.0, 'Chrome', 'Interior', ticks=6)
        box('ClusterTell', (0.030, 0.004, 0.005),
            (steer_x, face_y + 0.009, cl_z + g_r * 0.55), 'InteriorGlow')
    elif offroad:
        dx = cl_w * 0.325
        dial(steer_x - dx, cl_z, g_r, -30.0, 'InteriorAccent', 'InteriorScreen')
        dial(steer_x + dx, cl_z, g_r, 64.0, 'InteriorAccent', 'InteriorScreen')
        # centre off-road display (portrait-ish) between the dials
        cw = cl_w - 2.0 * (g_r * 2.0 + 0.016)
        cw = max(0.050, cw)
        box('ClusterMidBezel', (cw + 0.010, 0.008, cl_h * 0.78),
            (steer_x, face_y + 0.004, cl_z), 'InteriorAccent', bevel=0.003)
        box('ClusterMid', (cw, 0.006, cl_h * 0.62),
            (steer_x, face_y + 0.008, cl_z), 'InteriorScreen', bevel=0.002)
        box('ClusterMidBar', (cw * 0.56, 0.004, 0.006),
            (steer_x, face_y + 0.0115, cl_z + cl_h * 0.12), 'InteriorGlow')
        box('ClusterMidBar2', (cw * 0.72, 0.004, 0.004),
            (steer_x, face_y + 0.0115, cl_z - cl_h * 0.04), 'InteriorAccent')
    else:
        dx = cl_w * 0.292
        dial(steer_x - dx, cl_z, g_r, -42.0, 'InteriorAccent', 'InteriorScreen')
        dial(steer_x + dx, cl_z, g_r, 56.0, 'InteriorAccent', 'InteriorScreen')
        # centre digital readout (speed / gear)
        box('ClusterMidBezel', (cl_w * 0.25, 0.008, cl_h * 0.66),
            (steer_x, face_y + 0.002, cl_z), 'Interior', bevel=0.003)
        box('ClusterMid', (cl_w * 0.20, 0.005, cl_h * 0.46),
            (steer_x, face_y + 0.006, cl_z + 0.002), 'InteriorScreen', bevel=0.0015)
        box('ClusterMidBar', (cl_w * 0.11, 0.004, 0.005),
            (steer_x, face_y + 0.009, cl_z + 0.006), 'InteriorGlow')
        box('ClusterMidBar2', (cl_w * 0.15, 0.004, 0.004),
            (steer_x, face_y + 0.009, cl_z - 0.008), 'InteriorAccent')
        # shift / indicator telltales under the brow
        for k, (tx, mat) in enumerate(((-0.030, 'InteriorAccent'), (0.0, 'InteriorGlow'),
                                       (0.030, 'InteriorAccent'))):
            box(f'ClusterTell{k}', (0.016, 0.004, 0.004),
                (steer_x + tx, face_y + 0.010, cl_top + 0.004), mat)

    # ========================================================================
    # centre stack: screen, vents, climate controls
    # ========================================================================
    cs_z = min(cl_z - 0.020, dash_top - 0.082)
    if offroad:
        cs_z = dash_top - 0.100
        scr_w, scr_h = 0.185, 0.115
    elif retro:
        cs_z = dash_top - 0.075
        scr_w, scr_h = 0.170, 0.088
    else:
        scr_w, scr_h = 0.190, 0.105
    box('CenterBezel', (scr_w + 0.032, 0.016, scr_h + 0.026),
        (0.0, y1 + 0.007, cs_z), 'InteriorAccent' if (retro or offroad) else 'Interior',
        bevel=0.007)
    box('CenterScreen', (scr_w, scr_h, 0.008),
        (0.0, y1 + 0.0145, cs_z), 'InteriorScreen', bevel=0.003)
    sy = y1 + 0.0195
    if offroad:
        # navigation style blocks
        box('UiRoute', (scr_w * 0.30, 0.004, 0.012),
            (0.020, sy, cs_z + scr_h * 0.22), 'InteriorGlow')
        box('UiRoute2', (scr_w * 0.14, 0.004, 0.022),
            (0.050, sy, cs_z + scr_h * 0.05), 'InteriorGlow')
        box('UiPanel', (scr_w * 0.38, 0.004, scr_h * 0.42),
            (-0.050, sy, cs_z - scr_h * 0.16), 'InteriorAccent')
        box('UiLine1', (scr_w * 0.30, 0.004, 0.006),
            (-0.050, sy + 0.001, cs_z - scr_h * 0.08), 'InteriorScreen')
        box('UiLine2', (scr_w * 0.20, 0.004, 0.006),
            (-0.050, sy + 0.001, cs_z - scr_h * 0.22), 'InteriorScreen')
        box('UiDot', (0.018, 0.004, 0.018),
            (scr_w * 0.30, sy, cs_z - scr_h * 0.22), 'InteriorGlow')
    else:
        box('UiBar', (scr_w * 0.36, 0.004, 0.010),
            (-scr_w * 0.24, sy, cs_z + scr_h * 0.24), 'InteriorGlow')
        box('UiLine1', (scr_w * 0.52, 0.004, 0.006),
            (-scr_w * 0.16, sy, cs_z + scr_h * 0.07), 'InteriorAccent')
        box('UiLine2', (scr_w * 0.36, 0.004, 0.006),
            (-scr_w * 0.24, sy, cs_z - scr_h * 0.06), 'InteriorAccent')
        box('UiLine3', (scr_w * 0.24, 0.004, 0.006),
            (-scr_w * 0.30, sy, cs_z - scr_h * 0.19), 'InteriorAccent')
        box('UiDot', (0.020, 0.004, 0.020),
            (scr_w * 0.31, sy, cs_z - scr_h * 0.18), 'InteriorGlow')
        box('UiCard', (scr_w * 0.24, 0.004, scr_h * 0.40),
            (scr_w * 0.30, sy, cs_z + scr_h * 0.10), 'InteriorAccent')
        box('UiCardBar', (scr_w * 0.16, 0.004, 0.006),
            (scr_w * 0.30, sy + 0.001, cs_z + scr_h * 0.18), 'InteriorGlow')

    # climate strip under the screen: knobs / toggles + vent slots
    knob_z = cs_z - scr_h * 0.5 - 0.040
    knob_z = max(knob_z, knee_top + 0.030)
    if offroad:
        for k, kx in enumerate((-0.082, 0.0, 0.082)):
            cyl(f'ClimateKnob{k}', 0.021, 0.022, (kx, y1 + 0.013, knob_z),
                'InteriorAccent' if k != 1 else 'Interior', axis='Y', verts=18)
            cyl(f'ClimateKnobCap{k}', 0.011, 0.006, (kx, y1 + 0.026, knob_z),
                'Chrome', axis='Y', verts=12)
        # auxiliary toggle switch bank under the knobs
        for k in range(4):
            box(f'Toggle{k}', (0.024, 0.016, 0.014),
                (-0.060 + k * 0.040, y1 + 0.010, knob_z - 0.040),
                'InteriorGlow' if k == 0 else 'InteriorAccent',
                rot=(RAD(-18.0), 0, 0), bevel=0.003)
    else:
        for k, kx in enumerate((-0.066, 0.0, 0.066)):
            cyl(f'ClimateKnob{k}', 0.0155, 0.020, (kx, y1 + 0.012, knob_z),
                'Chrome' if retro else 'InteriorAccent', axis='Y', verts=16)
            cyl(f'ClimateKnobIn{k}', 0.0085, 0.006, (kx, y1 + 0.0235, knob_z),
                'Interior', axis='Y', verts=12)
        box('ClimateBar', (0.062, 0.006, 0.007),
            (0.0, y1 + 0.011, knob_z + 0.028), 'InteriorGlow')

    # slim horizontal vents flanking the centre stack, below the screen
    vent_z = cs_z - scr_h * 0.5 - 0.022
    vent_z = max(vent_z, knee_top + 0.095)
    for sx in (1, -1):
        vx = sx * 0.205
        box(f'CentreVent{sx}', (0.110, 0.012, 0.028), (vx, y1 + 0.004, vent_z),
            'InteriorAccent', bevel=0.006)
        for k in (-1, 0, 1):
            box(f'CentreVentSlat{sx}{k}', (0.094, 0.010, 0.0045),
                (vx, y1 + 0.011, vent_z + k * 0.0075), 'Interior', bevel=0.001)

    # outer dash vents (driver + passenger edge)
    out_z = dash_top - 0.070
    for sx in (1, -1):
        vx = sx * hw * 0.80
        if retro:
            # round chrome-ringed eyeball vents
            cyl(f'OuterVentRing{sx}', 0.036, 0.020, (vx, y1 + 0.009, out_z - 0.020),
                'Chrome', axis='Y', verts=20)
            cyl(f'OuterVentCore{sx}', 0.027, 0.012, (vx, y1 + 0.016, out_z - 0.020),
                'Interior', axis='Y', verts=16)
            box(f'OuterVentBar{sx}', (0.048, 0.006, 0.005),
                (vx, y1 + 0.023, out_z - 0.020), 'Chrome')
        else:
            box(f'OuterVent{sx}', (0.112, 0.012, 0.030), (vx, y1 + 0.004, out_z),
                'InteriorAccent', bevel=0.006)
            for k in (-1, 0, 1):
                box(f'OuterVentSlat{sx}{k}', (0.096, 0.010, 0.0045),
                    (vx, y1 + 0.011, out_z + k * 0.0080), 'Interior', bevel=0.001)

    # ========================================================================
    # offroad passenger grab handle + dash-top tray
    # ========================================================================
    if offroad:
        gy = y1 + 0.050
        gz = dash_top - 0.030
        beam('GrabBar', (-hw * 0.26, gy, gz), (-hw * 0.74, gy, gz), 0.030, 0.026,
             'InteriorAccent', bevel=0.008)
        for k, gx in enumerate((-hw * 0.28, -hw * 0.72)):
            beam(f'GrabFoot{k}', (gx, gy, gz), (gx, y1 - 0.010, gz - 0.006),
                 0.030, 0.026, 'Interior', bevel=0.006)
        box('DashTray', (0.52, 0.14, 0.020),
            (-hw * 0.44, dash_front + 0.16, dash_top + 0.006), 'BedLiner', bevel=0.008)

    # ========================================================================
    # A-pillars, header, sun visors, B-pillars, roof lining
    # ========================================================================
    pb = ck['pillar_base']
    pt = ck['pillar_top']
    p_w = 0.046 if offroad else 0.040
    p_d = 0.038 if offroad else 0.032
    for sx in (1, -1):
        p0 = (sx * pb[0], pb[1], pb[2])
        p1 = (sx * pt[0], pt[1], pt[2])
        beam(f'APillar{sx}', p0, p1, p_w, p_d, 'Interior', bevel=0.009)
        if not offroad:
            # tweeter pod at the mirror sail
            mid = Vector(p0).lerp(Vector(p1), 0.10)
            cyl(f'Tweeter{sx}', 0.024, 0.014, (mid.x - sx * 0.018, mid.y + 0.012, mid.z),
                'InteriorAccent', axis='X', verts=14)
            cyl(f'TweeterCore{sx}', 0.014, 0.010, (mid.x - sx * 0.024, mid.y + 0.012, mid.z),
                'Interior', axis='X', verts=12)
        else:
            # passenger grab handle along the A-pillar
            if sx < 0:
                h0 = Vector(p0).lerp(Vector(p1), 0.18) + Vector((-0.010, 0.045, 0.0))
                h1 = Vector(p0).lerp(Vector(p1), 0.74) + Vector((-0.010, 0.045, 0.0))
                beam('APillarGrab', tuple(h0), tuple(h1), 0.026, 0.024,
                     'InteriorAccent', bevel=0.008)
                beam('APillarGrabF0', tuple(h0), tuple(h0 + Vector((0.0, -0.045, 0.0))),
                     0.024, 0.024, 'Interior', bevel=0.006)
                beam('APillarGrabF1', tuple(h1), tuple(h1 + Vector((0.0, -0.045, 0.0))),
                     0.024, 0.024, 'Interior', bevel=0.006)

    # slim header bar tucked under the roof edge
    box('RoofHeader', (header_hw * 2.02, 0.036, 0.018), (0.0, header_y + 0.016, header_z - 0.004),
        'Interior', bevel=0.008)
    vis_d = 0.040
    vis_w = header_hw * 0.46
    for sx in (1, -1):
        box(f'SunVisor{sx}', (vis_w, vis_d, 0.012),
            (sx * (header_hw - vis_w * 0.5 - 0.014), header_y + 0.016 + vis_d * 0.5 + 0.004,
             header_z - 0.012), 'Interior', bevel=0.005)

    # roof lining following the canopy stations
    y0c = header_y + 0.010
    y1c = rear_y
    ys = [y0c]
    for s in canopy:
        if y0c + 0.04 < s[0] < y1c - 0.04:
            ys.append(s[0])
    ys.append(y1c)
    c_secs = []
    for y in ys:
        wb, base_c, top_c = _interp_canopy(canopy, y)
        c_secs.append(_ceiling_section(y, wb, base_c, top_c, inset=inset,
                                       wf=ck.get('ceiling_wf', 0.93),
                                       drop=ck.get('ceiling_drop', 0.10)))
    ceil = car_lib.loft('Headliner', c_secs, M['Interior'], closed=False, cap=False,
                        subsurf_levels=1, smooth=45)
    bm = bmesh.new()
    bm.from_mesh(ceil.data)
    bmesh.ops.reverse_faces(bm, faces=bm.faces)
    bm.to_mesh(ceil.data)
    bm.free()
    ceil.data.update()
    add(ceil)
    # rear courtesy lamp + overhead console strip
    box('OverheadConsole', (0.24, 0.055, 0.012),
        (0.0, header_y + 0.095, header_z - 0.009), 'Interior', bevel=0.005)
    for k, sx in enumerate((1, -1)):
        box(f'MapLens{k}', (0.040, 0.030, 0.004),
            (sx * 0.055, header_y + 0.095, header_z - 0.016), 'InteriorGlow')
    dome_y = min(rear_y - 0.16, header_y + 0.62 * (rear_y - header_y))
    wb_d, base_d, top_d = _interp_canopy(canopy, dome_y)
    box('DomeLamp', (0.14, 0.05, 0.010), (0.0, dome_y, top_d - inset - 0.012),
        'InteriorGlow', bevel=0.004)

    bp = ck['b_pillar']
    for sx in (1, -1):
        beam(f'BPillar{sx}', (sx * bp[0], bp[1], bp[2]), (sx * bp[3], bp[4], bp[5]),
             0.058, 0.044, 'Interior', bevel=0.010)
        # seat-belt sash on the B-pillar
        beam(f'BeltStrap{sx}', (sx * (bp[0] - 0.022), bp[1] + 0.030, bp[2] + 0.06),
             (sx * (bp[3] - 0.022), bp[4] + 0.030, bp[5] - 0.04), 0.030, 0.010,
             'InteriorAccent', bevel=0.003)

    # ========================================================================
    # door cards, floor, rear bulkhead
    # ========================================================================
    cabin_len = rear_y - dash_front
    cabin_cy = (rear_y + dash_front) * 0.5
    door_h = door_top - floor_z
    card_x = hw + 0.030
    for sx in (1, -1):
        box(f'DoorCard{sx}', (0.044, cabin_len, door_h),
            (sx * card_x, cabin_cy, floor_z + door_h * 0.5), 'Interior', bevel=0.014)
        # upper waist rail following the beltline
        box(f'DoorRail{sx}', (0.060, cabin_len * 0.94, 0.030),
            (sx * (card_x - 0.006), cabin_cy, door_top - 0.012), 'Interior',
            bevel=0.010)
        # stitched insert band
        box(f'DoorInsert{sx}', (0.014, cabin_len * 0.66, 0.11),
            (sx * (card_x - 0.024), cabin_cy + 0.04, door_top - 0.115),
            'Seat' if not offroad else 'InteriorAccent', bevel=0.006)
        # satin trim blade
        box(f'DoorBlade{sx}', (0.012, cabin_len * 0.56, 0.018),
            (sx * (card_x - 0.030), cabin_cy + 0.06, door_top - 0.058),
            'InteriorAccent', bevel=0.004)
        # ambient light line under the blade
        box(f'DoorGlow{sx}', (0.008, cabin_len * 0.46, 0.004),
            (sx * (card_x - 0.030), cabin_cy + 0.06, door_top - 0.074),
            'InteriorGlow')
        # armrest + padded top
        arm_y = eye_y + 0.24
        arm_len = min(0.54, cabin_len * 0.44)
        box(f'DoorArm{sx}', (0.070, arm_len, 0.046),
            (sx * (card_x - 0.040), arm_y, door_top - 0.175), 'Interior', bevel=0.016)
        box(f'DoorArmPad{sx}', (0.062, arm_len * 0.82, 0.016),
            (sx * (card_x - 0.046), arm_y, door_top - 0.146),
            'Seat' if not offroad else 'Interior', bevel=0.007)
        # pull handle + speaker
        box(f'DoorPull{sx}', (0.016, 0.11, 0.020),
            (sx * (card_x - 0.032), arm_y - arm_len * 0.36, door_top - 0.118),
            'Chrome' if retro else 'InteriorAccent', bevel=0.005)
        spk_y = max(dash_front + 0.30, arm_y - 0.46)
        spk_z = floor_z + 0.30
        cyl(f'SpeakerRing{sx}', 0.050, 0.012, (sx * (card_x - 0.026), spk_y + 0.10, spk_z),
            'InteriorAccent', axis='X', verts=18)
        cyl(f'SpeakerCone{sx}', 0.038, 0.008, (sx * (card_x - 0.033), spk_y + 0.10, spk_z),
            'Interior', axis='X', verts=16)
        cyl(f'SpeakerCap{sx}', 0.014, 0.006, (sx * (card_x - 0.038), spk_y + 0.10, spk_z),
            'Chrome' if retro else 'InteriorAccent', axis='X', verts=12)

    # carpeted floor with a raised tunnel and mats
    box('CabinFloor', (hw * 2.06, cabin_len, 0.045), (0.0, cabin_cy, floor_z - 0.020),
        'Carpet')
    box('FloorTunnel', (0.24, cabin_len * 0.96, 0.09), (0.0, cabin_cy, floor_z + 0.030),
        'Carpet', bevel=0.030)
    mat_y = eye_y - 0.36 if not offroad else eye_y - 0.30
    box('DriverMat', (0.40, 0.46, 0.012),
        (seat_x, max(dash_front + 0.30, mat_y), floor_z + 0.008), 'Carpet', bevel=0.010)
    box('PassMat', (0.40, 0.46, 0.012),
        (-seat_x, max(dash_front + 0.30, mat_y), floor_z + 0.008), 'Carpet', bevel=0.010)

    # rear bulkhead + parcel shelf / rear bench
    box('RearBulkhead', (hw * 2.06, 0.060, max(0.20, rear_top - floor_z)),
        (0.0, rear_y, floor_z + max(0.20, rear_top - floor_z) * 0.5), 'Interior',
        bevel=0.012)
    shelf_z = max(floor_z + 0.30, min(rear_top - 0.16, door_top - 0.085))
    cargo_seats = ck.get('rear_seats', 0)
    if cargo_seats > 0:
        rb_y = rear_y - 0.26
        box('RearBench', (hw * 1.62, 0.40, 0.115), (0.0, rb_y, shelf_z - 0.035),
            'Seat', bevel=0.045, seg=1)
        box('RearBenchBase', (hw * 1.58, 0.36, shelf_z - 0.04 - floor_z),
            (0.0, rb_y, floor_z + (shelf_z - 0.04 - floor_z) * 0.5), 'Interior',
            bevel=0.025)
        back_h = max(0.34, min(0.56, rear_top - shelf_z - 0.03))
        box('RearBack', (hw * 1.62, 0.13, back_h),
            (0.0, rear_y - 0.09, shelf_z + 0.045 + back_h * 0.5), 'Seat',
            rot=(RAD(-11.0), 0.0, 0.0), bevel=0.045, seg=1)
        if retro:
            box('RearBackInsert', (hw * 1.30, 0.02, back_h * 0.62),
                (0.0, rear_y - 0.155, shelf_z + 0.06 + back_h * 0.5), 'InteriorAccent',
                rot=(RAD(-11.0), 0.0, 0.0), bevel=0.010)
        for k, hx in enumerate(([-0.30, 0.30] if cargo_seats == 2 else [-0.34, 0.0, 0.34])):
            box(f'RearHead{k}', (0.21, 0.080, 0.115),
                (hx * hw / 0.8 if cargo_seats != 2 else hx, rear_y - 0.045 + back_h * 0.10,
                 min(rear_top - 0.085, shelf_z + 0.045 + back_h + 0.035)),
                'Seat', rot=(RAD(-11.0), 0.0, 0.0), bevel=0.032, seg=1)
    else:
        # parcel shelf + two folded rear seat backs
        box('ParcelShelf', (hw * 1.80, 0.30, 0.035), (0.0, rear_y - 0.14, shelf_z),
            'Interior', bevel=0.010)
        box('RearShelfTrim', (hw * 1.50, 0.24, 0.040), (0.0, rear_y - 0.14, shelf_z + 0.030),
            'Seat', bevel=0.015)

    # ========================================================================
    # front seats (bucket with bolsters, piping and headrests)
    # ========================================================================
    seat_y = eye_y + 0.27
    cushion_z = floor_z + 0.235
    seat_top = min(eye_z + 0.17, rear_top - 0.065)
    tilt = RAD(-13.0)
    back_h = max(0.38, seat_top - (cushion_z + 0.045))
    for sx, sxx in ((1, seat_x), (-1, -seat_x)):
        box(f'SeatRail{sx}', (0.36, 0.44, 0.055),
            (sx * sxx, seat_y + 0.02, floor_z + 0.045), 'Interior', bevel=0.012)
        # cushion: centre + bolsters
        box(f'SeatCushion{sx}', (0.34, 0.47, 0.105),
            (sx * sxx, seat_y, cushion_z), 'Seat', bevel=0.036, seg=1)
        for k, bx in enumerate((-0.195, 0.195)):
            box(f'SeatCushBol{sx}{k}', (0.075, 0.45, 0.135),
                (sx * sxx + bx, seat_y, cushion_z + 0.022), 'Seat',
                bevel=0.032, seg=1)
            box(f'SeatCushPipe{sx}{k}', (0.006, 0.40, 0.012),
                (sx * sxx + bx * 0.62, seat_y, cushion_z + 0.056), 'InteriorAccent',
                bevel=0.002)
        # backrest
        back_cy = seat_y + 0.245 + math.sin(-tilt) * back_h * 0.5
        back_cz = cushion_z + 0.050 + math.cos(tilt) * back_h * 0.5
        box(f'SeatBack{sx}', (0.32, 0.115, back_h),
            (sx * sxx, back_cy, back_cz), 'Seat', rot=(tilt, 0.0, 0.0),
            bevel=0.040, seg=1)
        for k, bx in enumerate((-0.188, 0.188)):
            box(f'SeatBackBol{sx}{k}', (0.082, 0.155, back_h * 0.84),
                (sx * sxx + bx, back_cy - 0.016, back_cz - 0.012), 'Seat',
                rot=(tilt, 0.0, 0.0), bevel=0.038, seg=1)
            box(f'SeatBackPipe{sx}{k}', (0.007, 0.014, back_h * 0.74),
                (sx * sxx + bx * 0.60, back_cy - 0.066, back_cz - 0.010),
                'InteriorAccent', rot=(tilt, 0.0, 0.0), bevel=0.002)
        # shoulder height insert (retro / sport contrast panel)
        if retro:
            box(f'SeatBackPanel{sx}', (0.30, 0.022, back_h * 0.30),
                (sx * sxx, back_cy - 0.062, back_cz + back_h * 0.20), 'InteriorAccent',
                rot=(tilt, 0.0, 0.0), bevel=0.010)
        # headrest
        hr_y = seat_y + 0.265 + math.sin(-tilt) * (back_h + 0.055)
        hr_z = cushion_z + 0.045 + math.cos(tilt) * (back_h + 0.030)
        box(f'Headrest{sx}', (0.250, 0.085, 0.135), (sx * sxx, hr_y, min(hr_z, seat_top + 0.035)),
            'Seat', rot=(tilt, 0.0, 0.0), bevel=0.036, seg=1)

    # ========================================================================
    # centre console, armrest, shifter, cupholders, handbrake
    # ========================================================================
    cons_y0 = y1 - 0.020
    cons_y1 = seat_y + 0.10
    cons_len = max(0.34, cons_y1 - cons_y0)
    cons_cy = (cons_y0 + cons_y1) * 0.5
    cons_h = ck['console_top'] - floor_z
    box('Console', (0.21, cons_len, cons_h), (0.0, cons_cy, floor_z + cons_h * 0.5),
        'Interior', bevel=0.024, seg=1)
    # satin console side rails / top trim plate
    top_c = ck['console_top']
    box('ConsolePlate', (0.15, cons_len * 0.50, 0.012),
        (0.0, cons_y0 + cons_len * 0.27, top_c + 0.004), 'InteriorAccent', bevel=0.005)
    # armrest with padded leather lid
    arm_len = min(0.30, cons_len * 0.42)
    arm_cy = cons_y1 - arm_len * 0.5
    box('ConsoleArmBase', (0.19, arm_len, 0.040), (0.0, arm_cy, top_c + 0.014),
        'Interior', bevel=0.016)
    box('ConsoleArmPad', (0.175, arm_len * 0.90, 0.018), (0.0, arm_cy, top_c + 0.042),
        'Seat', bevel=0.008)
    # cupholders
    for k, cy in enumerate((cons_y0 + cons_len * 0.44, cons_y0 + cons_len * 0.56)):
        cyl(f'Cupholder{k}', 0.034, 0.008, (0.0, cy, top_c + 0.009), 'Interior',
            axis='Z', verts=16)
        torus(f'CupholderRing{k}', 0.034, 0.004, (0.0, cy, top_c + 0.010),
              'Chrome' if retro else 'InteriorAccent', axis='Z', mseg=18, nseg=5)
    # shifter
    sh_y = cons_y0 + cons_len * 0.22
    if retro:
        cyl('ShifterLever', 0.010, 0.13, (0.0, sh_y, top_c + 0.070), 'Chrome',
            axis='Z', verts=12)
        box('ShifterT', (0.115, 0.030, 0.026), (0.0, sh_y, top_c + 0.140),
            'Chrome', bevel=0.010, seg=1)
        box('ShifterBoot', (0.085, 0.085, 0.018), (0.0, sh_y, top_c + 0.012),
            'Interior', bevel=0.006)
    else:
        cyl('ShifterBoot', 0.050, 0.060, (0.0, sh_y, top_c + 0.032), 'Interior',
            axis='Z', verts=16)
        cyl('ShifterShaft', 0.011, 0.060, (0.0, sh_y, top_c + 0.080),
            'Chrome' if not offroad else 'Interior', axis='Z', verts=12)
        knob = car_lib.make_box('ShifterKnob', (0.046, 0.056, 0.062), (0.0, sh_y, top_c + 0.126),
                                M['InteriorAccent' if not offroad else 'Interior'],
                                bevel_w=0.020, bevel_seg=2, smooth=60)
        add(knob)
        if offroad:
            # transfer-case lever beside the main shifter
            cyl('TransferLever', 0.008, 0.075, (0.062, sh_y + 0.03, top_c + 0.050),
                'InteriorAccent', axis='Z', verts=10)
            cyl('TransferKnob', 0.017, 0.030, (0.062, sh_y + 0.03, top_c + 0.095),
                'Interior', axis='Z', verts=12)
    # drive-mode / start button row
    for k in range(3):
        box(f'ConsoleBtn{k}', (0.020, 0.026, 0.008),
            (-0.052 + k * 0.052, cons_y0 + cons_len * 0.10, top_c + 0.009),
            'InteriorGlow' if k == 1 else 'InteriorAccent', bevel=0.002)
    # handbrake lever on the driver side of the console
    beam('Handbrake', (0.118, cons_y0 + cons_len * 0.30, top_c - 0.030),
         (0.118, cons_y0 + cons_len * 0.54, top_c + 0.028), 0.026, 0.022,
         'Interior', bevel=0.007)
    cyl('HandbrakeTip', 0.016, 0.030, (0.118, cons_y0 + cons_len * 0.56, top_c + 0.034),
        'Chrome' if retro else 'InteriorAccent', axis='Y', verts=12)

    joined = car_lib.join_objects(parts, 'Interior_Cabin')
    joined.parent = interior

    # ========================================================================
    # steering wheel: own node, local +Z = steering axis (rotates in game)
    # ========================================================================
    sw_empty = bpy.data.objects.new('Steer_Wheel', None)
    bpy.context.scene.collection.objects.link(sw_empty)
    sw_empty.parent = interior
    sw_empty.location = (steer_x, wheel_y, wheel_z)
    sw_empty.rotation_euler = (wheel_tilt, 0.0, 0.0)

    wr = wheel_r
    sw = []
    rim_minor = 0.0195 if offroad else (0.0170 if retro else 0.0160)
    rim_mseg = 40
    rim_nseg = 8
    sw.append(car_lib.make_torus('SW_Rim', wr, rim_minor, (0, 0, 0), M['Interior'],
                                 axis='Z', major_seg=rim_mseg, minor_seg=rim_nseg))
    # hub (padded boss) + badge
    hub_z = 0.030
    sw.append(car_lib.make_cyl('SW_Hub', 0.060, 0.050, (0, 0, hub_z), M['Interior'],
                               axis='Z', verts=24))
    sw.append(car_lib.make_torus('SW_HubRing', 0.052, 0.005, (0, 0, hub_z + 0.024),
                                 M['InteriorAccent'], axis='Z', major_seg=24, minor_seg=5))
    sw.append(car_lib.make_cyl('SW_Badge', 0.024, 0.010, (0, 0, hub_z + 0.030),
                               M['Chrome'], axis='Z', verts=18))
    sw.append(car_lib.make_torus('SW_BadgeRing', 0.033, 0.0035, (0, 0, hub_z + 0.027),
                                 M['Chrome' if retro else 'InteriorAccent'], axis='Z',
                                 major_seg=22, minor_seg=5))
    # spokes: left, right, bottom (3-spoke), sloping from hub to rim
    spoke_mat = 'Interior'
    trim_mat = 'Chrome' if retro else 'InteriorAccent'
    for sx in (1, -1):
        p_hub = (sx * 0.050, 0.0, hub_z - 0.006)
        p_rim = (sx * (wr - 0.014), 0.0, 0.0)
        sw.append(kit.beam_between(f'SW_Spoke{sx}', p_hub, p_rim, 0.036, 0.018,
                                   M[spoke_mat], bevel_w=0.006, smooth=60))
        # bright insert strip on the front face of the spoke
        a = Vector(p_hub)
        b = Vector(p_rim)
        mid = a.lerp(b, 0.56) + Vector((0.0, 0.0, 0.012))
        sw.append(kit.beam_between(f'SW_SpokeTrim{sx}', tuple(mid.lerp(a, 0.40)),
                                   tuple(mid.lerp(b, 0.50)), 0.012, 0.006,
                                   M[trim_mat], bevel_w=0.002, smooth=60))
        # shift paddle tucked behind the wheel
        if not offroad and not retro:
            sw.append(car_lib.make_box(
                f'SW_Paddle{sx}', (0.050, 0.024, 0.006),
                (sx * 0.092, 0.020, -0.034), M['InteriorAccent'],
                rot=(0.0, 0.0, RAD(-sx * 12.0)), bevel_w=0.004, smooth=60))
    sw.append(kit.beam_between('SW_SpokeB', (0.0, 0.048, hub_z - 0.008),
                               (0.0, wr - 0.010, -0.002), 0.040, 0.018,
                               M[spoke_mat], bevel_w=0.006, smooth=60))
    bmid = Vector((0.0, 0.048, hub_z - 0.008)).lerp(Vector((0.0, wr - 0.010, -0.002)), 0.54)
    bmid.z += 0.012
    sw.append(kit.beam_between('SW_SpokeBTrim', (0.0, bmid.y - 0.035, bmid.z),
                               (0.0, bmid.y + 0.040, bmid.z - 0.003), 0.012, 0.006,
                               M[trim_mat], bevel_w=0.002, smooth=60))
    # 12-o'clock centring band (top is local -Y) + glowing marker
    sw.append(_arc_tube('SW_TopBand', wr, rim_minor + 0.0035,
                        RAD(-90.0 - 9.0), RAD(-90.0 + 9.0), 6, 8, M['InteriorAccent']))
    sw.append(car_lib.make_box('SW_Marker', (0.013, 0.008, 0.008),
                               (0.0, -wr, rim_minor + 0.0055), M['InteriorGlow'],
                               bevel_w=0.002, bevel_seg=1, smooth=60))
    # column shroud + stalks
    sw.append(car_lib.make_cyl('SW_Column', 0.044, 0.13, (0, 0, hub_z - 0.090), M['Interior'],
                               axis='Z', verts=18, smooth=55))
    sw.append(car_lib.make_cyl('SW_ColumnLower', 0.032, 0.15, (0, 0, hub_z - 0.200),
                               M['Interior'], axis='Z', verts=14, smooth=55))
    for sx, py in ((1, 0.030), (-1, 0.052)):
        sw.append(kit.beam_between(f'SW_Stalk{sx}', (sx * 0.036, py * 0.4, hub_z - 0.088),
                                   (sx * 0.118, py, hub_z - 0.080), 0.014, 0.012,
                                   M['Interior'], bevel_w=0.003, smooth=60))
        sw.append(car_lib.make_cyl(f'SW_StalkTip{sx}', 0.010, 0.020,
                                   (sx * 0.120, py, hub_z - 0.080), M['InteriorAccent'],
                                   axis='X', verts=10, smooth=55))
    sw_mesh = car_lib.join_objects(sw, 'SteerWheel_Mesh')
    sw_mesh.parent = sw_empty
    sw_mesh.location = (0.0, 0.0, 0.0)

    eye = bpy.data.objects.new('DriverEye', None)
    bpy.context.scene.collection.objects.link(eye)
    eye.parent = body_empty
    eye.location = (eye_x, eye_y, eye_z)
    return interior, sw_empty, eye
