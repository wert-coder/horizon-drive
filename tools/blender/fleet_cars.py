"""Vehicle roster definitions for the HORIZON DRIVE Blender fleet builder.

Blender coordinates: -Y = forward, +X = car left, +Z = up.
Every config mirrors `src/shared/vehicle-specs.ts` (mass/geometry/camera pins)
so exported GLBs match the physics footprint within a few millimetres.
"""
import math

import bmesh
import bpy
from mathutils import Vector

import car_lib
import fleet_lib as fl
from car_lib import (box_on, make_box, make_cyl, make_plate, panel_on, surf,
                     surface_strip_side, surface_strip_top)

TAU = math.pi * 2
R = math.radians


# ----------------------------------------------------------------------------
# vehicle configs
# ----------------------------------------------------------------------------

# GT: retuned hero coupe. Canopy slightly taller/longer at the front than the
# v0.5 car so the spec driver eye (0, 1.16, 0.12) sits under the roof with a
# readable header, while the roof stays inside the 1.28 m spec height.
GT_CANOPY = [
    (-0.98, 0.735, 0.852, 0.870),
    (-0.92, 0.740, 0.854, 0.965),
    (-0.84, 0.746, 0.856, 1.075),
    (-0.74, 0.752, 0.858, 1.165),
    (-0.62, 0.758, 0.861, 1.225),
    (-0.48, 0.764, 0.864, 1.255),
    (-0.30, 0.768, 0.868, 1.262),
    (0.00, 0.770, 0.874, 1.262),
    (0.42, 0.770, 0.880, 1.258),
    (0.72, 0.765, 0.882, 1.246),
    (1.00, 0.758, 0.884, 1.222),
    (1.26, 0.752, 0.886, 1.180),
    (1.46, 0.746, 0.888, 1.122),
    (1.62, 0.740, 0.888, 1.046),
    (1.72, 0.735, 0.888, 0.978),
]

HATCH_STATIONS = [
    (-1.90, 0.680, 0.270, 0.480, 0.600, 0.575),
    (-1.87, 0.745, 0.225, 0.510, 0.635, 0.605),
    (-1.80, 0.795, 0.190, 0.545, 0.675, 0.640),
    (-1.66, 0.832, 0.170, 0.575, 0.715, 0.675),
    (-1.46, 0.850, 0.160, 0.600, 0.752, 0.710),
    (-1.20, 0.858, 0.160, 0.625, 0.780, 0.740),
    (-0.90, 0.860, 0.160, 0.650, 0.800, 0.768),
    (-0.62, 0.858, 0.160, 0.672, 0.812, 0.785),
    (-0.25, 0.855, 0.160, 0.700, 0.828, 0.815),
    (0.20, 0.855, 0.165, 0.725, 0.845, 0.835),
    (0.70, 0.855, 0.175, 0.760, 0.860, 0.850),
    (1.15, 0.848, 0.190, 0.800, 0.870, 0.862),
    (1.50, 0.832, 0.220, 0.835, 0.878, 0.872),
    (1.74, 0.800, 0.260, 0.850, 0.878, 0.870),
    (1.86, 0.750, 0.300, 0.845, 0.868, 0.862),
    (1.90, 0.680, 0.360, 0.800, 0.830, 0.825),
]

HATCH_CANOPY = [
    (-0.74, 0.715, 0.790, 0.805),
    (-0.66, 0.727, 0.792, 0.970),
    (-0.56, 0.738, 0.795, 1.150),
    (-0.45, 0.746, 0.798, 1.290),
    (-0.32, 0.750, 0.802, 1.375),
    (-0.12, 0.752, 0.805, 1.400),
    (0.15, 0.752, 0.808, 1.415),
    (0.50, 0.750, 0.812, 1.415),
    (0.85, 0.744, 0.817, 1.405),
    (1.10, 0.738, 0.822, 1.375),
    (1.30, 0.730, 0.826, 1.270),
    (1.50, 0.720, 0.830, 1.100),
    (1.68, 0.708, 0.834, 0.930),
    (1.80, 0.695, 0.836, 0.860),
]

MUSCLE_STATIONS = [
    (-2.375, 0.800, 0.300, 0.470, 0.620, 0.590),
    (-2.345, 0.870, 0.250, 0.505, 0.680, 0.645),
    (-2.240, 0.925, 0.210, 0.545, 0.740, 0.705),
    (-2.050, 0.955, 0.190, 0.580, 0.790, 0.755),
    (-1.800, 0.970, 0.180, 0.605, 0.820, 0.785),
    (-1.500, 0.972, 0.180, 0.615, 0.840, 0.800),
    (-1.150, 0.968, 0.180, 0.625, 0.852, 0.815),
    (-0.980, 0.965, 0.180, 0.632, 0.860, 0.830),
    (-0.550, 0.960, 0.180, 0.642, 0.870, 0.845),
    (0.000, 0.965, 0.180, 0.660, 0.880, 0.862),
    (0.550, 0.975, 0.190, 0.680, 0.892, 0.880),
    (1.100, 0.982, 0.200, 0.700, 0.900, 0.892),
    (1.450, 0.985, 0.210, 0.720, 0.905, 0.895),
    (1.850, 0.960, 0.230, 0.760, 0.890, 0.882),
    (2.180, 0.915, 0.270, 0.790, 0.862, 0.852),
    (2.320, 0.860, 0.310, 0.780, 0.822, 0.812),
    (2.375, 0.780, 0.350, 0.740, 0.780, 0.770),
]

MUSCLE_CANOPY = [
    (-0.98, 0.740, 0.832, 0.850),
    (-0.90, 0.752, 0.833, 0.960),
    (-0.80, 0.764, 0.835, 1.085),
    (-0.68, 0.776, 0.838, 1.190),
    (-0.54, 0.786, 0.842, 1.262),
    (-0.38, 0.792, 0.846, 1.296),
    (-0.18, 0.792, 0.850, 1.302),
    (0.12, 0.788, 0.855, 1.300),
    (0.42, 0.780, 0.860, 1.296),
    (0.68, 0.768, 0.865, 1.276),
    (0.94, 0.752, 0.870, 1.220),
    (1.22, 0.738, 0.875, 1.130),
    (1.50, 0.720, 0.880, 1.030),
    (1.72, 0.700, 0.885, 0.940),
    (1.86, 0.685, 0.885, 0.875),
]

TRAIL_STATIONS = [
    (-2.45, 0.860, 0.500, 0.800, 0.960, 0.940),
    (-2.42, 0.900, 0.460, 0.820, 0.990, 0.970),
    (-2.32, 0.950, 0.420, 0.850, 1.030, 1.005),
    (-2.12, 0.985, 0.400, 0.880, 1.070, 1.040),
    (-1.82, 1.000, 0.380, 0.900, 1.105, 1.075),
    (-1.50, 1.000, 0.380, 0.910, 1.130, 1.100),
    (-1.15, 0.995, 0.380, 0.920, 1.160, 1.130),
    (-0.90, 0.990, 0.380, 0.930, 1.185, 1.160),
    (-0.45, 0.990, 0.380, 0.940, 1.200, 1.175),
    (0.05, 0.995, 0.380, 0.945, 1.205, 1.180),
    (0.52, 1.000, 0.380, 0.950, 1.200, 1.170),
    (0.68, 1.000, 0.380, 0.945, 1.160, 1.110),
    (0.74, 1.000, 0.380, 0.880, 0.990, 0.960),
    (0.82, 1.000, 0.380, 0.800, 0.930, 0.925),
    (1.10, 1.000, 0.380, 0.800, 0.935, 0.930),
    (1.50, 1.000, 0.390, 0.800, 0.940, 0.935),
    (1.95, 0.990, 0.400, 0.800, 0.940, 0.935),
    (2.25, 0.965, 0.430, 0.810, 0.950, 0.945),
    (2.38, 0.920, 0.470, 0.810, 0.960, 0.955),
    (2.45, 0.860, 0.530, 0.800, 0.930, 0.925),
]

TRAIL_CANOPY = [
    (-0.90, 0.860, 1.205, 1.225),
    (-0.84, 0.872, 1.205, 1.360),
    (-0.76, 0.880, 1.206, 1.530),
    (-0.68, 0.885, 1.208, 1.680),
    (-0.60, 0.886, 1.210, 1.780),
    (-0.52, 0.886, 1.212, 1.835),
    (-0.42, 0.884, 1.214, 1.850),
    (-0.24, 0.880, 1.216, 1.850),
    (-0.02, 0.876, 1.218, 1.850),
    (0.22, 0.872, 1.220, 1.846),
    (0.44, 0.866, 1.222, 1.832),
    (0.56, 0.860, 1.224, 1.760),
    (0.64, 0.854, 1.224, 1.560),
    (0.72, 0.848, 1.224, 1.300),
    (0.78, 0.842, 1.224, 1.160),
]


def resolve_cockpit(raw, canopy, roof_zone, inset=0.028):
    """Derive pillars / header / roof lining from the canopy stations so the
    cockpit always fits under the greenhouse, and scale the steering wheel
    position from the driver eye."""
    cy = fl._interp_canopy
    header_y = roof_zone[0] + 0.015
    wb_h, base_h, top_h = cy(canopy, header_y)
    # Thin header flush with the roof lining: clears the forward sightline
    # from the moved-forward driver eye (no dark band across the windscreen).
    header_z = top_h - inset - 0.010
    header_hw = wb_h * 0.93 - 0.022
    cowl_y = canopy[0][0]
    yb = cowl_y + 0.025
    wb_b, base_b, _ = cy(canopy, yb)
    ap_base = (wb_b * 0.94, yb, base_b + 0.03)
    ap_top = (header_hw - 0.004, header_y + 0.010, header_z + 0.004)
    by = raw['b_pillar_y']
    wb_bp, base_bp, top_bp = cy(canopy, by)
    bp = (wb_bp * 0.94, by, raw['door_top_z'] - 0.02,
          wb_bp * 0.91, by + 0.03, top_bp - inset - 0.04)
    rear_y = raw['cabin_rear_y']
    rear_top = cy(canopy, rear_y)[2] - inset - 0.005
    mirror_y = raw.get('mirror_y', header_y + raw.get('mirror_dy', 0.052))
    mirror_z = raw.get('mirror_z', header_z - raw.get('mirror_dz', 0.007))
    mirror_x = raw.get('mirror_x', raw.get('eye_x', 0.0) - 0.15)
    ck = dict(raw)
    ck.update(
        wheel_y=raw['eye_y'] - raw['wheel_dist'],
        wheel_z=raw['eye_z'] - raw['wheel_drop'],
        wheel_tilt=R(raw['wheel_tilt_deg']) - math.pi / 2,
        header_y=header_y, header_z=header_z, header_hw=header_hw,
        pillar_base=ap_base, pillar_top=ap_top, b_pillar=bp,
        mirror_x=mirror_x, mirror_y=mirror_y, mirror_z=mirror_z,
        mirror_mount_y=header_y + 0.024, mirror_mount_z=header_z - 0.004,
        # Off by default: the old hanging slab sat in the windscreen sightline.
        mirror_show=raw.get('mirror_show', False),
        headliner_y0=header_y, headliner_y1=rear_y,
        ceiling_stations=canopy, ceiling_inset=raw.get('ceiling_inset', inset),
        cabin_rear_y=rear_y, rear_wall_top=rear_top,
    )
    return ck


VEHICLES = {
    'gt': dict(
        stations=car_lib.STATIONS, canopy=GT_CANOPY, roof_zone=(-0.44, 1.06, 0.60, 0.20),
        half_w=1.045, front_axle_y=-1.35, rear_axle_y=1.35, track=1.71,
        wheel_radius=0.36, arch_f=0.405, arch_r=0.415, tire_f=0.285, tire_r=0.315,
        wheel_segs=56, wheel_detail=2,
        cockpit=dict(
            eye_x=0.36, eye_y=-0.18, eye_z=1.065, hw=0.80, floor_z=0.22,
            dash_front=-0.885, dash_rear=-0.83, dash_top=0.94,
            cluster_z=0.90, cluster_w=0.235, cluster_h=0.066,
            wheel_dist=0.52, wheel_drop=0.335, wheel_r=0.168, wheel_tilt_deg=22,
            seat_x=0.36, console_top=0.57, door_top_z=0.885,
            b_pillar_y=0.60, cabin_rear_y=1.34,
            ceiling_inset=0.028, ceiling_drop=0.09,
        ),
    ),
    'hatch': dict(
        stations=HATCH_STATIONS, canopy=HATCH_CANOPY, roof_zone=(0.04, 1.14, 0.58, 0.22),
        half_w=0.86, front_axle_y=-1.25, rear_axle_y=1.25, track=1.56,
        wheel_radius=0.31, arch_f=0.395, arch_r=0.395, tire_f=0.20, tire_r=0.20,
        wheel_segs=44, wheel_detail=1,
        cockpit=dict(
            eye_x=0.35, eye_y=-0.05, eye_z=1.11, hw=0.78, floor_z=0.22,
            dash_front=-0.695, dash_rear=-0.605, dash_top=0.862,
            cluster_z=0.955, cluster_w=0.225, cluster_h=0.062,
            hood_depth=0.075, hood_raise=0.021, hood_rot=-2.0,
            wheel_dist=0.50, wheel_drop=0.35, wheel_r=0.165, wheel_tilt_deg=24,
            seat_x=0.35, console_top=0.56, door_top_z=0.835,
            b_pillar_y=0.48, cabin_rear_y=1.42,
            mirror_show=False,
            ceiling_drop=0.09,
        ),
    ),
    'muscle': dict(
        stations=MUSCLE_STATIONS, canopy=MUSCLE_CANOPY, roof_zone=(-0.46, 0.90, 0.60, 0.20),
        half_w=0.985, front_axle_y=-1.425, rear_axle_y=1.425, track=1.66,
        wheel_radius=0.36, arch_f=0.43, arch_r=0.44, tire_f=0.25, tire_r=0.31,
        wheel_segs=48, wheel_detail=1,
        cockpit=dict(
            eye_x=0.37, eye_y=-0.18, eye_z=1.075, hw=0.82, floor_z=0.23,
            dash_front=-0.90, dash_rear=-0.78, dash_top=0.885,
            cluster_z=0.925, cluster_w=0.245, cluster_h=0.068,
            hood_raise=0.021,
            wheel_dist=0.50, wheel_drop=0.375, wheel_r=0.172, wheel_tilt_deg=20,
            seat_x=0.37, console_top=0.60, door_top_z=0.865,
            b_pillar_y=0.74, cabin_rear_y=1.42,
            ceiling_inset=0.028, ceiling_drop=0.09,
        ),
    ),
    'trail': dict(
        stations=TRAIL_STATIONS, canopy=TRAIL_CANOPY, roof_zone=(-0.55, 0.56, 0.64, 0.20),
        half_w=1.0, front_axle_y=-1.50, rear_axle_y=1.50, track=1.72,
        wheel_radius=0.40, arch_f=0.49, arch_r=0.49, tire_f=0.28, tire_r=0.28,
        wheel_segs=44, wheel_detail=1,
        cockpit=dict(
            eye_x=0.40, eye_y=-0.20, eye_z=1.55, hw=0.88, floor_z=0.58,
            dash_front=-0.875, dash_rear=-0.79, dash_top=1.24,
            cluster_z=1.345, cluster_w=0.245, cluster_h=0.068,
            hood_depth=0.085, hood_raise=0.008,
            wheel_dist=0.52, wheel_drop=0.425, wheel_r=0.18, wheel_tilt_deg=20,
            seat_x=0.40, console_top=0.98, door_top_z=1.215,
            b_pillar_y=0.42, cabin_rear_y=0.70,
            ceiling_drop=0.10,
        ),
    ),
}

for _name, _cfg in VEHICLES.items():
    _cfg['cockpit'] = resolve_cockpit(_cfg['cockpit'], _cfg['canopy'], _cfg['roof_zone'])


# ----------------------------------------------------------------------------
# GT details: reuse the v0.5 coupe kit, nudged onto the revised canopy
# ----------------------------------------------------------------------------

def details_gt(M, be, body):
    parts = car_lib.build_details(M, be, body)
    for ob in parts:
        if ob.name.startswith('SharkFin'):
            ob.location.z += 0.03
        elif ob.name.startswith('Wiper'):
            ob.location.z = 0.945
    return parts


# ----------------------------------------------------------------------------
# Pulse Hatch details
# ----------------------------------------------------------------------------

def details_hatch(M, be, body):
    parts = []

    def add(ob):
        ob.parent = be
        parts.append(ob)
        return ob

    def fbox(name, x, z, size, mat, offset=0.0, **kw):
        loc, nrm = surf(body, (x, -4.0, z), (0, 1, 0))
        return add(box_on(name, size, loc, nrm, mat, offset=offset, **kw))

    def rbox(name, x, z, size, mat, offset=0.0, **kw):
        loc, nrm = surf(body, (x, 4.0, z), (0, -1, 0))
        return add(box_on(name, size, loc, nrm, mat, offset=offset, **kw))

    def sbox(name, sx, y, z, size, mat, offset=0.0, **kw):
        loc, nrm = surf(body, (sx * 2.5, y, z), (-sx, 0, 0))
        return add(box_on(name, size, loc, nrm, mat, offset=offset, **kw))

    # ---- front fascia ----
    add(make_box('UpperGrille', (0.44, 0.05, 0.070), (0, -1.888, 0.505), M['Trim'],
                 bevel_w=0.020))
    add(make_box('GrilleBar', (0.42, 0.018, 0.012), (0, -1.918, 0.510), M['Chrome'],
                 bevel_w=0.003))
    add(make_cyl('NoseBadge', 0.040, 0.012, (0, -1.925, 0.505), M['Chrome'],
                 axis='Y', verts=24))
    add(make_box('LowerIntake', (0.90, 0.06, 0.115), (0, -1.876, 0.360), M['Trim'],
                 rot=(R(-8), 0, 0), bevel_w=0.020))
    for k in (-1, 1):
        add(make_box(f'LowerIntakeFin{k}', (0.016, 0.05, 0.10),
                     (k * 0.27, -1.898, 0.360), M['Carbon'],
                     rot=(R(-8), 0, 0), bevel_w=0.004))
    add(make_plate('FrontLip', [
        (0.0, -1.925), (0.40, -1.91), (0.70, -1.845), (0.80, -1.70),
        (0.62, -1.72), (0.0, -1.76), (-0.62, -1.72), (-0.80, -1.70),
        (-0.70, -1.845), (-0.40, -1.91),
    ], 0.205, 0.035, M['Carbon'], 0.005))
    for sx in (1, -1):
        fbox(f'HeadHousing{sx}', sx * 0.56, 0.525, (0.30, 0.10, 0.045), M['Trim'],
             offset=-0.004, spin=R(-sx * 5), bevel_w=0.016)
        fbox(f'HeadLED{sx}', sx * 0.56, 0.532, (0.23, 0.03, 0.012), M['Headlight'],
             offset=0.018, spin=R(-sx * 5), bevel_w=0.004)
        fbox(f'HeadAmber{sx}', sx * 0.715, 0.512, (0.06, 0.065, 0.014), M['Amber'],
             offset=0.012, spin=R(-sx * 12), bevel_w=0.005)
        fbox(f'FogLamp{sx}', sx * 0.60, 0.36, (0.11, 0.045, 0.014), M['Headlight'],
             offset=0.012, bevel_w=0.006)

    # ---- side details ----
    for sx in (1, -1):
        add(make_box(f'SideSkirt{sx}', (0.040, 1.82, 0.055), (sx * 0.845, 0.02, 0.185),
                     M['Carbon'], bevel_w=0.010))
        add(make_box(f'MirrorStalk{sx}', (0.13, 0.034, 0.026),
                     (sx * 0.80, -0.655, 0.835), M['Trim'],
                     rot=(0, R(sx * 8), 0), bevel_w=0.008))
        add(make_box(f'MirrorPod{sx}', (0.15, 0.085, 0.075),
                     (sx * 0.89, -0.635, 0.878), M['Paint'],
                     rot=(0, R(-sx * 5), R(sx * 4)), bevel_w=0.024, bevel_seg=2))
        add(make_box(f'MirrorGlass{sx}', (0.105, 0.006, 0.055),
                     (sx * 0.89, -0.592, 0.878), M['Mirror'],
                     rot=(0, R(-sx * 5), R(sx * 4)), bevel_w=0.005))
        sbox(f'DoorHandleF{sx}', sx, 0.02, 0.69, (0.15, 0.028, 0.014), M['Chrome'],
             offset=0.004, bevel_w=0.004)
        sbox(f'DoorHandleR{sx}', sx, 0.78, 0.69, (0.15, 0.028, 0.014), M['Chrome'],
             offset=0.004, bevel_w=0.004)
        for i, y in enumerate((-0.50, 0.30, 0.98)):
            add(surface_strip_side(f'DoorSeam{sx}_{i}', body, sx,
                                   [(y, 0.27), (y, 0.42), (y, 0.56), (y, 0.70), (y, 0.80)],
                                   0.005, M['Trim']))
    cap_loc, cap_nrm = surf(body, (-2.5, 1.05, 0.72), (1, 0, 0))
    add(make_cyl('FuelCap', 0.045, 0.008, tuple(cap_loc + cap_nrm * 0.002),
                 M['Chrome'], axis='X', verts=24))

    # ---- roof: hatch spoiler, high-mount brake light, wiper ----
    add(make_box('RoofSpoiler', (1.30, 0.22, 0.040), (0, 1.10, 1.398), M['Paint'],
                 rot=(R(-6), 0, 0), bevel_w=0.018, bevel_seg=2))
    add(make_box('SpoilerLight', (0.46, 0.03, 0.016), (0, 1.205, 1.392),
                 M['Taillight'], rot=(R(-6), 0, 0), bevel_w=0.004))
    add(make_box('Wiper', (0.50, 0.012, 0.008), (0, -0.705, 0.818), M['Trim'],
                 rot=(R(10), 0, R(4)), bevel_w=0.003))

    # ---- rear fascia ----
    for sx in (1, -1):
        rbox(f'TailHousing{sx}', sx * 0.56, 0.775, (0.24, 0.19, 0.045), M['Trim'],
             offset=0.0, spin=R(-sx * 4), bevel_w=0.016)
        rbox(f'TailLens{sx}', sx * 0.56, 0.79, (0.185, 0.115, 0.016), M['Taillight'],
             offset=0.024, spin=R(-sx * 4), bevel_w=0.006)
        rbox(f'ReverseLamp{sx}', sx * 0.56, 0.70, (0.14, 0.034, 0.014),
             M['ReverseLight'], offset=0.022, spin=R(-sx * 4), bevel_w=0.004)
        rbox(f'RearReflector{sx}', sx * 0.58, 0.355, (0.11, 0.026, 0.014), M['Amber'],
             offset=0.012, bevel_w=0.004)
    rbox('PlateFrame', 0.0, 0.48, (0.41, 0.14, 0.022), M['Trim'], offset=0.0,
         bevel_w=0.008)
    rbox('PlateRear', 0.0, 0.48, (0.35, 0.105, 0.012), M['Plate'], offset=0.018,
         bevel_w=0.003)
    rbox('TailgateHandle', 0.0, 0.735, (0.50, 0.032, 0.022), M['Trim'], offset=0.006,
         bevel_w=0.008)
    add(make_box('RearValance', (1.36, 0.12, 0.11), (0, 1.845, 0.305), M['Trim'],
                 bevel_w=0.020))
    for k in (-1, 0, 1):
        add(make_box(f'DiffuserFin{k}', (0.020, 0.15, 0.085), (k * 0.30, 1.86, 0.29),
                     M['Carbon'], bevel_w=0.003))
    add(make_cyl('Exhaust', 0.042, 0.15, (-0.46, 1.895, 0.29), M['Chrome'],
                 axis='Y', verts=24))
    add(make_cyl('ExhaustInner', 0.034, 0.11, (-0.46, 1.925, 0.29), M['Trim'],
                 axis='Y', verts=20))
    add(make_cyl('ExhaustGlow', 0.035, 0.008, (-0.46, 1.955, 0.29), M['BoostGlow'],
                 axis='Y', verts=20))

    # ---- hood shutlines ----
    for sx in (1, -1):
        add(surface_strip_top(f'HoodSeam{sx}', body,
                              [(sx * 0.48, -1.80), (sx * 0.52, -1.40),
                               (sx * 0.54, -0.98), (sx * 0.55, -0.78)],
                              0.005, M['Trim']))
    return parts


# ----------------------------------------------------------------------------
# Vanishing Point muscle coupe details
# ----------------------------------------------------------------------------

def _surf_helpers(body, be, parts):
    def add(ob):
        ob.parent = be
        parts.append(ob)
        return ob

    def fbox(name, x, z, size, mat, offset=0.0, **kw):
        loc, nrm = surf(body, (x, -5.0, z), (0, 1, 0))
        return add(box_on(name, size, loc, nrm, mat, offset=offset, **kw))

    def rbox(name, x, z, size, mat, offset=0.0, **kw):
        loc, nrm = surf(body, (x, 5.0, z), (0, -1, 0))
        return add(box_on(name, size, loc, nrm, mat, offset=offset, **kw))

    def sbox(name, sx, y, z, size, mat, offset=0.0, **kw):
        loc, nrm = surf(body, (sx * 2.6, y, z), (-sx, 0, 0))
        return add(box_on(name, size, loc, nrm, mat, offset=offset, **kw))

    def tbox(name, x, y, size, mat, offset=0.0, **kw):
        loc, nrm = surf(body, (x, y, 4.0), (0, 0, -1))
        return add(box_on(name, size, loc, nrm, mat, offset=offset, **kw))

    return add, fbox, rbox, sbox, tbox


def _wheel_cyl(name, x, y, z, radius, depth, mat, axis='Y', verts=28):
    return make_cyl(name, radius, depth, (x, y, z), mat, axis=axis, verts=verts)


def details_muscle(M, be, body):
    parts = []
    add, fbox, rbox, sbox, tbox = _surf_helpers(body, be, parts)

    # ---- front fascia: grille, chrome frame + slats, quad round lamps ----
    add(make_box('GrilleRecess', (1.16, 0.06, 0.215), (0, -2.345, 0.695), M['Trim'],
                 bevel_w=0.022, bevel_seg=2))
    for i, z in enumerate((0.615, 0.655, 0.695, 0.735, 0.775)):
        add(make_box(f'GrilleSlat{i}', (1.10, 0.028, 0.016), (0, -2.383, z), M['Chrome'],
                     bevel_w=0.004))
    for sz in (-1, 1):
        add(make_box(f'GrilleFrameH{sz}', (1.24, 0.036, 0.026), (0, -2.378, 0.695 + sz * 0.112),
                     M['Chrome'], bevel_w=0.006))
    for sx in (-1, 1):
        add(make_box(f'GrilleFrameV{sx}', (0.030, 0.036, 0.25), (sx * 0.612, -2.378, 0.695),
                     M['Chrome'], bevel_w=0.006))
    # quad round headlights in chrome bezels
    for sx in (-1, 1):
        for k, lx in enumerate((sx * 0.745, sx * 0.885)):
            loc, _n = surf(body, (lx, -5.0, 0.70), (0, 1, 0))
            add(make_cyl(f'LampBezel{sx}{k}', 0.079, 0.05, (lx, loc.y - 0.008, 0.70),
                         M['Chrome'], axis='Y', verts=28))
            add(make_cyl(f'LampLens{sx}{k}', 0.063, 0.03, (lx, loc.y - 0.026, 0.70),
                         M['Headlight'], axis='Y', verts=28))
            add(make_cyl(f'LampReflector{sx}{k}', 0.030, 0.02, (lx, loc.y - 0.046, 0.70),
                         M['Chrome'], axis='Y', verts=20))
        fbox(f'Indicator{sx}', sx * 0.62, 0.50, (0.11, 0.045, 0.024), M['Amber'],
             offset=0.012, bevel_w=0.006)
    # chin spoiler + corner winglets
    add(make_plate('ChinSpoiler', [
        (0.0, -2.40), (0.56, -2.385), (0.86, -2.28), (0.94, -2.08),
        (0.74, -2.10), (0.0, -2.13), (-0.74, -2.10), (-0.94, -2.08),
        (-0.86, -2.28), (-0.56, -2.385),
    ], 0.235, 0.038, M['Carbon'], 0.004))
    for sx in (-1, 1):
        add(make_box(f'Canard{sx}', (0.032, 0.20, 0.075), (sx * 0.935, -2.14, 0.33),
                     M['Carbon'], rot=(0, 0, R(sx * 12)), bevel_w=0.006))

    # ---- long hood: shaker scoop, intake, pins, twin stripes ----
    add(make_box('Scoop', (0.50, 0.66, 0.115), (0, -1.50, 0.878), M['Paint'],
                 rot=(R(2.5), 0, 0), bevel_w=0.035, bevel_seg=2))
    add(make_box('ScoopTop', (0.42, 0.56, 0.030), (0, -1.50, 0.940), M['Paint'],
                 rot=(R(2.5), 0, 0), bevel_w=0.018, bevel_seg=2))
    add(make_box('ScoopMouth', (0.39, 0.055, 0.070), (0, -1.848, 0.888), M['Trim'],
                 rot=(R(2.5), 0, 0), bevel_w=0.014))
    add(make_box('ScoopMouthBar', (0.40, 0.02, 0.012), (0, -1.882, 0.890), M['Chrome'],
                 bevel_w=0.003))
    for sx in (-1, 1):
        add(make_cyl(f'HoodPin{sx}', 0.030, 0.022, (sx * 0.585, -2.03, 0.708), M['Chrome'],
                     axis='Z', verts=16))
        # twin racing stripes (hood + deck)
        add(surface_strip_top(f'HoodStripe{sx}', body,
                              [(sx * 0.31, -2.33), (sx * 0.315, -2.10), (sx * 0.32, -1.84),
                               (sx * 0.325, -1.40), (sx * 0.33, -1.06)], 0.15, M['Carbon'], 0.006))
        add(surface_strip_top(f'DeckStripe{sx}', body,
                              [(sx * 0.31, 1.70), (sx * 0.31, 1.92), (sx * 0.30, 2.14),
                               (sx * 0.29, 2.28)], 0.15, M['Carbon'], 0.006))
        add(surface_strip_top(f'ScoopStripe{sx}', body,
                              [(sx * 0.31, -0.84), (sx * 0.33, -0.62), (sx * 0.34, -0.50)],
                              0.15, M['Carbon'], 0.006))
        add(surface_strip_top(f'RoofStripe{sx}', body,
                              [(sx * 0.31, 1.86), (sx * 0.31, 2.02)], 0.15, M['Carbon'], 0.006))
    # hood shutlines
    for sx in (-1, 1):
        add(surface_strip_top(f'HoodSeam{sx}', body,
                              [(sx * 0.58, -2.26), (sx * 0.61, -1.80), (sx * 0.63, -1.30),
                               (sx * 0.64, -1.04)], 0.006, M['Trim'], 0.004))

    # ---- sides: rockers, handles, seams, mirrors, markers, fuel cap ----
    for sx in (1, -1):
        sbox(f'Rocker{sx}', sx, 0.0, 0.195, (1.86, 0.070, 0.055), M['Carbon'],
             offset=0.004, bevel_w=0.012)
        sbox(f'DoorHandle{sx}', sx, 0.28, 0.745, (0.17, 0.030, 0.016), M['Chrome'],
             offset=0.006, bevel_w=0.004)
        for i, y in enumerate((-0.36, 0.42, 1.12)):
            add(surface_strip_side(f'DoorSeam{sx}_{i}', body, sx,
                                   [(y, 0.25), (y, 0.44), (y, 0.62), (y, 0.76), (y, 0.86)],
                                   0.005, M['Trim']))
        add(make_box(f'MirrorStalk{sx}', (0.11, 0.032, 0.026), (sx * 0.955, -0.80, 0.905),
                     M['Trim'], rot=(0, R(sx * 10), 0), bevel_w=0.008))
        add(make_box(f'MirrorPod{sx}', (0.14, 0.09, 0.07), (sx * 1.03, -0.775, 0.945),
                     M['Paint'], rot=(0, R(-sx * 6), R(sx * 4)), bevel_w=0.026, bevel_seg=2))
        add(make_box(f'MirrorGlass{sx}', (0.10, 0.006, 0.05), (sx * 1.03, -0.728, 0.945),
                     M['Mirror'], rot=(0, R(-sx * 6), R(sx * 4)), bevel_w=0.005))
        sbox(f'SideMarkerF{sx}', sx, -1.86, 0.58, (0.10, 0.028, 0.012), M['Amber'],
             offset=0.006, bevel_w=0.004)
        sbox(f'SideMarkerR{sx}', sx, 1.92, 0.60, (0.10, 0.028, 0.012), M['Taillight'],
             offset=0.006, bevel_w=0.004)
    cap_loc, cap_nrm = surf(body, (-2.6, 1.05, 0.76), (1, 0, 0))
    add(make_cyl('FuelCap', 0.052, 0.012, tuple(cap_loc + cap_nrm * 0.004),
                 M['Chrome'], axis='X', verts=24))

    # ---- rear: full-width tail bar, ducktail, diffuser, quad pipes ----
    rbox('TailBarFrame', 0.0, 0.70, (1.50, 0.135, 0.045), M['Trim'], offset=0.0,
         bevel_w=0.016)
    rbox('TailBarLens', 0.0, 0.70, (1.42, 0.095, 0.018), M['Taillight'], offset=0.028,
         bevel_w=0.006)
    for sx in (-1, 1):
        rbox(f'TailDivider{sx}', sx * 0.52, 0.70, (0.03, 0.115, 0.024), M['Trim'],
             offset=0.032, bevel_w=0.004)
        rbox(f'ReverseLamp{sx}', sx * 0.22, 0.655, (0.12, 0.032, 0.014),
             M['ReverseLight'], offset=0.030, bevel_w=0.004)
        rbox(f'RearReflector{sx}', sx * 0.66, 0.37, (0.12, 0.028, 0.014), M['Amber'],
             offset=0.012, bevel_w=0.004)
    rbox('PlateFrame', 0.0, 0.50, (0.44, 0.15, 0.022), M['Trim'], offset=0.0, bevel_w=0.008)
    rbox('PlateRear', 0.0, 0.50, (0.37, 0.105, 0.012), M['Plate'], offset=0.020, bevel_w=0.003)
    add(make_box('Ducktail', (1.46, 0.36, 0.045), (0, 2.10, 0.938), M['Paint'],
                 rot=(R(10), 0, 0), bevel_w=0.02, bevel_seg=2))
    for sx in (-1, 1):
        add(make_box(f'DucktailEnd{sx}', (0.022, 0.33, 0.085), (sx * 0.742, 2.105, 0.952),
                     M['Carbon'], rot=(R(10), 0, 0), bevel_w=0.006))
    add(make_box('RearValance', (1.52, 0.10, 0.135), (0, 2.335, 0.335), M['Trim'],
                 bevel_w=0.022, bevel_seg=2))
    for k in (-1, 0, 1):
        add(make_box(f'DiffuserFin{k}', (0.022, 0.16, 0.10), (k * 0.22, 2.385, 0.31),
                     M['Carbon'], bevel_w=0.003))
    for k, ex in enumerate((-0.56, -0.40, 0.40, 0.56)):
        add(make_cyl(f'Exhaust{k}', 0.045, 0.17, (ex, 2.40, 0.315), M['Chrome'],
                     axis='Y', verts=24))
        add(make_cyl(f'ExhaustInner{k}', 0.036, 0.12, (ex, 2.435, 0.315), M['Trim'],
                     axis='Y', verts=20))
    for sx in (-1, 1):
        add(make_cyl(f'ExhaustGlow{sx}', 0.034, 0.008, (sx * 0.48, 2.468, 0.315),
                     M['BoostGlow'], axis='Y', verts=18))
    return parts


# ----------------------------------------------------------------------------
# Ridgeline Trail pickup details
# ----------------------------------------------------------------------------

def details_trail(M, be, body):
    parts = []
    add, fbox, rbox, sbox, tbox = _surf_helpers(body, be, parts)

    # ---- front: grille, badge, rectangular lamps, steel bumper, bull bar ----
    fbox('GrillePanel', 0.0, 0.925, (0.88, 0.255, 0.055), M['Trim'], offset=0.012,
         bevel_w=0.022, bevel_seg=2)
    for i, gz in enumerate((0.865, 0.925, 0.985)):
        fbox(f'GrilleBar{i}', 0.0, gz, (0.82, 0.024, 0.030), M['Chrome'], offset=0.044,
             bevel_w=0.006)
    gloc, _gn = surf(body, (0.0, -5.0, 0.93), (0, 1, 0))
    add(make_cyl('GrilleBadgeRing', 0.085, 0.03, (0.0, gloc.y - 0.050, 0.94), M['Chrome'],
                 axis='Y', verts=28))
    add(make_cyl('GrilleBadgeCore', 0.060, 0.024, (0.0, gloc.y - 0.062, 0.94), M['Trim'],
                 axis='Y', verts=24))
    for sx in (1, -1):
        fbox(f'HeadHousing{sx}', sx * 0.71, 0.93, (0.31, 0.125, 0.055), M['Trim'],
             offset=0.004, bevel_w=0.018, bevel_seg=2)
        fbox(f'HeadLens{sx}', sx * 0.68, 0.93, (0.21, 0.085, 0.022), M['Headlight'],
             offset=0.020, bevel_w=0.008)
        fbox(f'HeadAmber{sx}', sx * 0.845, 0.93, (0.055, 0.095, 0.020), M['Amber'],
             offset=0.018, bevel_w=0.006)
        fbox(f'FogLamp{sx}', sx * 0.55, 0.62, (0.13, 0.070, 0.020), M['Headlight'],
             offset=0.018, bevel_w=0.008)

    # steel bumper + chrome strip + tow hooks
    blo, _bn = surf(body, (0.0, -5.0, 0.62), (0, 1, 0))
    add(make_box('FrontBumper', (1.94, 0.17, 0.17), (0.0, blo.y - 0.035, 0.62), M['Trim'],
                 bevel_w=0.03, bevel_seg=2))
    add(make_box('BumperStrip', (1.30, 0.02, 0.035), (0.0, blo.y - 0.125, 0.655), M['Chrome'],
                 bevel_w=0.006))
    for sx in (1, -1):
        add(make_cyl(f'TowHook{sx}', 0.030, 0.10, (sx * 0.38, blo.y - 0.16, 0.57), M['Chrome'],
                     axis='Y', verts=16))
        add(make_box(f'BumperEnd{sx}', (0.10, 0.20, 0.19), (sx * 0.93, blo.y - 0.02, 0.62), M['Trim'],
                     bevel_w=0.025))

    # bull bar: chrome tube hoop, cross bars, four rally lamps, skid plate
    by = blo.y - 0.135
    for sx in (1, -1):
        add(make_cyl(f'BullVert{sx}', 0.042, 0.66, (sx * 0.44, by, 0.95), M['Chrome'],
                     axis='Z', verts=20))
        add(fl.beam_between(f'BullStay{sx}', (sx * 0.44, by, 1.23), (sx * 0.44, blo.y - 0.02, 1.16),
                         0.07, 0.07, M['Chrome'], bevel_w=0.012))
        add(fl.beam_between(f'BullFoot{sx}', (sx * 0.44, by, 0.66), (sx * 0.44, blo.y - 0.02, 0.56),
                         0.075, 0.075, M['Chrome'], bevel_w=0.012))
    for k, bz in enumerate((0.80, 1.04, 1.27)):
        add(make_cyl(f'BullCross{k}', 0.040, 0.94, (0.0, by, bz), M['Chrome'], axis='X', verts=20))
    add(make_box('BullSkid', (0.86, 0.045, 0.22), (0.0, by + 0.015, 0.55), M['Chrome'],
                 rot=(R(-14), 0, 0), bevel_w=0.012))
    for i, lx in enumerate((-0.33, -0.11, 0.11, 0.33)):
        add(make_cyl(f'RallyPod{i}', 0.068, 0.11, (lx, by - 0.005, 1.375), M['Trim'],
                     axis='Y', verts=22))
        add(make_cyl(f'RallyLens{i}', 0.056, 0.02, (lx, by - 0.068, 1.375), M['Headlight'],
                     axis='Y', verts=22))
    add(fl.beam_between('RallyMount', (-0.40, by, 1.30), (0.40, by, 1.30),
                     0.05, 0.045, M['Trim'], bevel_w=0.008))

    # ---- hood bulge + vents + wiper ----
    add(make_box('HoodBulge', (0.70, 0.86, 0.07), (0.0, -1.55, 1.132), M['Paint'],
                 rot=(R(1.5), 0, 0), bevel_w=0.032, bevel_seg=2))
    add(make_box('HoodBulgeVent', (0.44, 0.05, 0.035), (0.0, -1.99, 1.118), M['Trim'],
                 bevel_w=0.010))
    for sx in (1, -1):
        for i, vy in enumerate((-1.64, -1.50, -1.36)):
            tbox(f'HoodVent{sx}_{i}', sx * 0.55, vy, (0.20, 0.036, 0.022), M['Trim'],
                 offset=0.004, bevel_w=0.006)
        add(surface_strip_top(f'HoodSeam{sx}', body,
                              [(sx * 0.52, -2.22), (sx * 0.52, -1.80), (sx * 0.52, -1.30),
                               (sx * 0.51, -0.96)], 0.006, M['Trim'], 0.004))
    add(make_box('WiperL', (0.58, 0.014, 0.010), (0.24, -0.85, 1.292), M['Trim'],
                 rot=(R(59), 0, R(5)), bevel_w=0.003))
    add(make_box('WiperR', (0.50, 0.014, 0.010), (-0.30, -0.875, 1.250), M['Trim'],
                 rot=(R(59), 0, R(-3)), bevel_w=0.003))

    # ---- arch flares, running boards, mirrors, handles, seams, snorkel ----
    for sx in (1, -1):
        add(fl.arch_flare(f'ArchF{sx}', sx, 0.86, -1.50, 0.40, 0.535, 0.995, M['Trim'],
                          width=0.13, depth=0.075))
        add(fl.arch_flare(f'ArchR{sx}', sx, 0.86, 1.50, 0.40, 0.535, 0.995, M['Trim'],
                          width=0.13, depth=0.075))
        add(make_box(f'RunningBoard{sx}', (0.19, 2.22, 0.060), (sx * 0.945, 0.0, 0.435),
                     M['Trim'], bevel_w=0.022, bevel_seg=2))
        add(make_box(f'BoardPad{sx}', (0.15, 1.90, 0.016), (sx * 0.960, 0.0, 0.470),
                     M['BedLiner'], bevel_w=0.006))
        for k, byy in enumerate((-0.78, 0.78)):
            add(make_box(f'BoardBracket{sx}{k}', (0.16, 0.07, 0.05), (sx * 0.87, byy, 0.41),
                         M['Trim'], bevel_w=0.012))
        # big tow mirror on two arms
        add(fl.beam_between(f'MirrorArmT{sx}', (sx * 0.925, -0.80, 1.27), (sx * 1.065, -0.775, 1.36),
                         0.035, 0.035, M['Trim'], bevel_w=0.008))
        add(fl.beam_between(f'MirrorArmB{sx}', (sx * 0.925, -0.80, 1.10), (sx * 1.065, -0.775, 1.19),
                         0.035, 0.035, M['Trim'], bevel_w=0.008))
        add(make_box(f'MirrorPod{sx}', (0.11, 0.055, 0.27), (sx * 1.075, -0.775, 1.27), M['Trim'],
                     bevel_w=0.022, bevel_seg=2))
        add(make_box(f'MirrorGlass{sx}', (0.09, 0.008, 0.235), (sx * 1.075, -0.744, 1.27),
                     M['Mirror'], bevel_w=0.006))
        add(make_box(f'DoorHandle{sx}', (0.17, 0.032, 0.022), (sx * 0.998, 0.48, 1.115),
                     M['Trim'], bevel_w=0.008))
        add(sbox(f'FenderBadge{sx}', sx, -0.92, 0.995, (0.22, 0.042, 0.014), M['Chrome'],
                 offset=0.006, bevel_w=0.004))
        add(sbox(f'SideMarkerF{sx}', sx, -2.06, 0.80, (0.11, 0.032, 0.014), M['Amber'],
                 offset=0.006, bevel_w=0.004))
        for i, sy in enumerate((-0.70, 0.10, 0.70)):
            add(surface_strip_side(f'DoorSeam{sx}_{i}', body, sx,
                                   [(sy, 0.44), (sy, 0.60), (sy, 0.76), (sy, 0.90), (sy, 1.02)],
                                   0.006, M['Trim'], 0.003))
    # snorkel up the right A-pillar
    add(fl.beam_between('SnorkelBody', (-0.905, -0.80, 1.25), (-0.878, -0.61, 1.86), 0.085, 0.085,
                     M['Trim'], bevel_w=0.014))
    add(make_box('SnorkelHead', (0.13, 0.19, 0.11), (-0.878, -0.645, 1.905), M['Trim'],
                 rot=(R(8), 0, 0), bevel_w=0.028, bevel_seg=2))
    add(make_box('SnorkelFace', (0.095, 0.016, 0.075), (-0.878, -0.742, 1.905), M['BedLiner'],
                 bevel_w=0.01))
    add(make_box('SnorkelFoot', (0.10, 0.20, 0.10), (-0.906, -0.84, 1.22), M['Trim'],
                 bevel_w=0.022))
    cap_loc, cap_nrm = surf(body, (2.6, 0.72, 0.86), (-1, 0, 0))
    add(make_cyl('FuelCap', 0.058, 0.014, tuple(cap_loc + cap_nrm * 0.004), M['Chrome'],
                 axis='X', verts=24))

    # ---- roof rails + cross bars (kept at the spec roof height) ----
    for sx in (1, -1):
        add(fl.beam_between(f'RoofRail{sx}', (sx * 0.62, -0.28, 1.798), (sx * 0.62, 0.36, 1.798),
                         0.038, 0.032, M['Trim'], bevel_w=0.008))
        for k, fy in enumerate((-0.24, 0.32)):
            add(make_box(f'RoofFoot{sx}{k}', (0.05, 0.09, 0.05), (sx * 0.62, fy, 1.782), M['Trim'],
                         bevel_w=0.012))
    for k, cyy in enumerate((-0.22, 0.30)):
        add(fl.beam_between(f'RoofCross{k}', (-0.66, cyy, 1.832), (0.66, cyy, 1.832),
                         0.04, 0.03, M['Trim'], bevel_w=0.008))

    # ---- cargo bed: walls, rails, bedliner floor, wheel humps, sport bar ----
    for sx in (1, -1):
        add(make_box(f'BedWall{sx}', (0.105, 1.66, 0.275), (sx * 0.945, 1.605, 1.068), M['Paint'],
                     bevel_w=0.024, bevel_seg=2))
        add(make_box(f'BedRail{sx}', (0.135, 1.68, 0.030), (sx * 0.945, 1.605, 1.214), M['Trim'],
                     bevel_w=0.012, bevel_seg=2))
        add(make_box(f'BedHump{sx}', (0.17, 0.80, 0.21), (sx * 0.80, 1.50, 1.025), M['BedLiner'],
                     bevel_w=0.03, bevel_seg=2))
        add(make_box(f'BedTie{sx}', (0.03, 0.07, 0.035), (sx * 0.865, 1.10, 1.232), M['Chrome'],
                     bevel_w=0.008))
    add(make_box('BedFloor', (1.80, 1.62, 0.03), (0.0, 1.60, 0.935), M['BedLiner']))
    add(make_box('BedFront', (1.80, 0.075, 0.275), (0.0, 0.795, 1.068), M['Paint'],
                 bevel_w=0.02))
    # sport bar behind the cab
    for sx in (1, -1):
        add(fl.beam_between(f'SportVert{sx}', (sx * 0.80, 0.95, 1.21), (sx * 0.78, 1.00, 1.69),
                         0.068, 0.068, M['Trim'], bevel_w=0.014))
        add(fl.beam_between(f'SportBrace{sx}', (sx * 0.78, 1.00, 1.63), (sx * 0.80, 1.46, 1.22),
                         0.058, 0.058, M['Trim'], bevel_w=0.012))
        add(make_box(f'SportFoot{sx}', (0.10, 0.14, 0.045), (sx * 0.80, 1.20, 1.225), M['Trim'],
                     bevel_w=0.012))
    add(fl.beam_between('SportTop', (-0.83, 1.00, 1.69), (0.83, 1.00, 1.69), 0.068, 0.068,
                     M['Trim'], bevel_w=0.014))
    add(make_box('SportLamp', (0.30, 0.035, 0.045), (0.0, 0.962, 1.69), M['Taillight'],
                 bevel_w=0.012))

    # ---- tailgate, embossed HORIZON bar, vertical lamps, step bumper, hitch ----
    add(make_box('Tailgate', (1.80, 0.075, 0.275), (0.0, 2.425, 1.068), M['Paint'],
                 bevel_w=0.022, bevel_seg=2))
    add(make_box('TailgateCap', (1.82, 0.105, 0.032), (0.0, 2.425, 1.214), M['Trim'],
                 bevel_w=0.012, bevel_seg=2))
    add(make_box('TailgateHandle', (0.40, 0.035, 0.045), (0.0, 2.468, 1.115), M['Trim'],
                 bevel_w=0.012))
    for i in range(7):
        add(make_box(f'TailLetter{i}', (0.050, 0.016, 0.060), ((i - 3) * 0.068, 2.466, 1.045),
                     M['Chrome'], bevel_w=0.004))
    for sx in (1, -1):
        add(make_box(f'TailFrame{sx}', (0.115, 0.045, 0.30), (sx * 0.935, 2.452, 1.03), M['Trim'],
                     bevel_w=0.016, bevel_seg=2))
        add(make_box(f'TailLens{sx}', (0.075, 0.030, 0.21), (sx * 0.935, 2.474, 1.055), M['Taillight'],
                     bevel_w=0.010, bevel_seg=2))
        add(make_box(f'ReverseLamp{sx}', (0.070, 0.030, 0.055), (sx * 0.935, 2.474, 0.925),
                     M['ReverseLight'], bevel_w=0.008))
        add(make_box(f'RearReflector{sx}', (0.13, 0.028, 0.035), (sx * 0.64, 2.545, 0.62),
                     M['Amber'], bevel_w=0.008))
    add(make_box('RearBumper', (1.96, 0.17, 0.165), (0.0, 2.495, 0.625), M['Trim'],
                 bevel_w=0.03, bevel_seg=2))
    for sx in (1, -1):
        add(make_box(f'StepPad{sx}', (0.44, 0.125, 0.020), (sx * 0.56, 2.495, 0.710), M['Chrome'],
                     bevel_w=0.008))
        add(make_box(f'BumperEndR{sx}', (0.10, 0.20, 0.18), (sx * 0.945, 2.47, 0.625), M['Trim'],
                     bevel_w=0.025))
    add(make_box('HitchReceiver', (0.095, 0.20, 0.095), (0.0, 2.565, 0.495), M['Trim'],
                 bevel_w=0.016))
    add(make_box('HitchMount', (0.065, 0.065, 0.14), (0.0, 2.655, 0.555), M['Trim'],
                 bevel_w=0.012))
    add(make_cyl('HitchPin', 0.028, 0.115, (0.0, 2.665, 0.60), M['Chrome'], axis='Y', verts=16))
    add(make_cyl('Exhaust', 0.042, 0.22, (-0.62, 2.53, 0.455), M['Chrome'], axis='Y', verts=24))
    add(make_cyl('ExhaustInner', 0.035, 0.16, (-0.62, 2.575, 0.455), M['Trim'], axis='Y', verts=20))
    return parts


DETAIL_BUILDERS = {
    'gt': details_gt,
    'hatch': details_hatch,
    'muscle': details_muscle,
    'trail': details_trail,
}


# ----------------------------------------------------------------------------
# top-level build
# ----------------------------------------------------------------------------

def build_vehicle(name, M):
    cfg = VEHICLES[name]
    body, wells = fl.build_fleet_body(M, cfg)
    body_empty = bpy.data.objects.new('Body', None)
    bpy.context.scene.collection.objects.link(body_empty)
    for ob in [body] + wells:
        ob.parent = body_empty
    fl.build_fleet_wheels(M, cfg)
    fl.build_fleet_calipers(M, body_empty, cfg)
    fl.build_fleet_canopy(M, body_empty, cfg)
    DETAIL_BUILDERS[name](M, body_empty, body)
    fl.build_interior(M, body_empty, cfg['cockpit'])
    return body_empty
