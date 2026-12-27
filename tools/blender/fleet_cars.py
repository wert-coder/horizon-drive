"""Vehicle roster definitions for the HORIZON DRIVE Blender fleet builder.

Blender coordinates: -Y = forward, +X = car left, +Z = up.
Every config mirrors `src/shared/vehicle-specs.ts` (mass/geometry/camera pins)
so exported GLBs match the physics footprint within a few millimetres.
"""
import math

import bpy
from mathutils import Vector

import car_lib
import fleet_kit as kit
import fleet_lib as fl
from car_lib import (box_on, make_box, make_cyl, make_plate, make_torus, surf,
                     surface_strip_side, surface_strip_top)
from fleet_kit import beam_between, boxes_mesh, cyls_mesh, torus_mesh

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
        wheel_radius=0.36, arch_f=0.405, arch_r=0.415, tire=0.285,
        wheel_segs=40, wheel_style='twin5', rim_frac=0.72,
        caliper_f=38.0, caliper_r=42.0, body_subsurf=2,
        roof=(-0.56, 1.32, 1.40), roof_ny=14, glass_ny=32,
        gh_trim=dict(
            header_w=0.048, rear_header_w=0.052,
            pillars=[
                dict(name='APillar', w=0.034, thick=0.014, mat='Paint', offset=0.006,
                     path=[(-0.955, 4.90), (-0.88, 4.55), (-0.75, 3.75), (-0.64, 2.70),
                           (-0.57, 1.72), (-0.555, 1.44)], n=12, taper=0.6),
                dict(name='BPillar', w=0.019, thick=0.010, mat='DarkTrim', offset=0.005,
                     path=[(0.63, 4.86), (0.61, 3.0), (0.58, 1.38)], n=8),
                dict(name='CPillar', w=0.052, thick=0.016, mat='Paint', offset=0.006,
                     path=[(1.33, 1.44), (1.42, 1.95), (1.55, 2.85), (1.66, 3.95),
                           (1.715, 4.88)], n=12, taper=0.9),
            ],
            belt=dict(mat='Chrome', y0_pad=0.02, y1_pad=0.06),
            drip=dict(mat='Chrome', w=0.009),
        ),
        cockpit=dict(
            style='sport', rear_seats=2,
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
        wheel_radius=0.31, arch_f=0.395, arch_r=0.395, tire=0.20,
        wheel_segs=36, wheel_style='blade5', rim_frac=0.70,
        caliper_f=40.0, caliper_r=46.0,
        body_subsurf=2,
        roof=(-0.24, 1.10, 1.50), roof_ny=14, glass_ny=32,
        gh_trim=dict(
            header_w=0.050, rear_header_w=0.060,
            pillars=[
                dict(name='APillar', w=0.036, thick=0.014, mat='Paint', offset=0.006,
                     path=[(-0.72, 4.90), (-0.63, 4.35), (-0.50, 3.45), (-0.37, 2.45),
                           (-0.255, 1.55)], n=12, taper=0.6),
                dict(name='BPillar', w=0.048, thick=0.014, mat='DarkTrim', offset=0.005,
                     path=[(0.52, 4.86), (0.50, 3.1), (0.48, 1.36)], n=8),
                dict(name='CPillar', w=0.036, thick=0.014, mat='Paint', offset=0.006,
                     path=[(1.11, 1.45), (1.26, 1.92), (1.50, 2.72), (1.70, 3.72),
                           (1.79, 4.82)], n=12, taper=0.7),
            ],
            belt=dict(mat='Trim', y0_pad=0.02, y1_pad=0.04),
            drip=dict(mat='DarkTrim', w=0.014),
        ),
        cockpit=dict(
            style='compact', rear_seats=3,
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
        wheel_radius=0.36, arch_f=0.43, arch_r=0.44, tire=0.26,
        wheel_segs=40, wheel_style='mag5', rim_frac=0.68,
        caliper_f=42.0, caliper_r=40.0,
        body_subsurf=2,
        roof=(-0.60, 0.76, 1.45), roof_ny=14, glass_ny=32,
        gh_trim=dict(
            header_w=0.052, rear_header_w=0.058,
            pillars=[
                dict(name='APillar', w=0.036, thick=0.014, mat='Paint', offset=0.006,
                     path=[(-0.945, 4.90), (-0.86, 4.42), (-0.74, 3.50), (-0.635, 2.45),
                           (-0.59, 1.56)], n=12, taper=0.6),
                dict(name='CPillar', w=0.060, thick=0.018, mat='Paint', offset=0.007,
                     path=[(0.80, 1.46), (0.98, 2.05), (1.26, 2.95), (1.56, 3.90),
                           (1.82, 4.86)], n=14, taper=1.0),
            ],
            belt=dict(mat='Chrome', y0_pad=0.02, y1_pad=0.05),
        ),
        cockpit=dict(
            style='retro', rear_seats=2,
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
        wheel_radius=0.40, arch_f=0.49, arch_r=0.49, tire=0.285,
        wheel_segs=36, wheel_style='six', rim_frac=0.66,
        caliper_f=34.0, caliper_r=38.0,
        body_subsurf=2,
        roof=(-0.64, 0.54, 1.55), roof_ny=14, glass_ny=32,
        gh_trim=dict(
            header_w=0.056, rear_header_w=0.056,
            pillars=[
                dict(name='APillar', w=0.040, thick=0.016, mat='Paint', offset=0.007,
                     path=[(-0.875, 4.90), (-0.80, 4.30), (-0.70, 3.35), (-0.63, 2.35),
                           (-0.605, 1.60)], n=12, taper=0.6),
                dict(name='BPillar', w=0.050, thick=0.016, mat='DarkTrim', offset=0.006,
                     path=[(0.10, 4.86), (0.09, 3.0), (0.07, 1.36)], n=8),
                dict(name='CPillar', w=0.046, thick=0.018, mat='Paint', offset=0.007,
                     path=[(0.555, 1.56), (0.60, 2.1), (0.68, 3.2), (0.745, 4.2),
                           (0.775, 4.84)], n=10, taper=0.8),
            ],
            belt=dict(mat='Trim', y0_pad=0.02, y1_pad=0.03),
            drip=dict(mat='DarkTrim', w=0.020),
        ),
        cockpit=dict(
            style='offroad', rear_seats=0,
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
# shared detail helpers
# ----------------------------------------------------------------------------

def _env(M, body, be, parts):
    """Builder helpers that parent every part under Body and accumulate it in
    `parts`. Box helpers place beveled boxes directly on raycast surfaces."""
    def add(ob):
        ob.parent = be
        parts.append(ob)
        return ob

    def box(name, size, loc, mat, rot=(0.0, 0.0, 0.0), bevel=0.0, seg=1):
        return add(make_box(name, size, loc, M[mat], rot=rot, bevel_w=bevel,
                            bevel_seg=seg, smooth=60))

    def fbox(name, x, z, size, mat, offset=0.008, bevel=0.0, **kw):
        loc, nrm = surf(body, (x, -6.0, z), (0.0, 1.0, 0.0))
        return add(box_on(name, size, loc, nrm, M[mat], offset=offset,
                          bevel_w=bevel, smooth=60, bevel_seg=1, **kw))

    def rbox(name, x, z, size, mat, offset=0.008, bevel=0.0, **kw):
        loc, nrm = surf(body, (x, 6.0, z), (0.0, -1.0, 0.0))
        return add(box_on(name, size, loc, nrm, M[mat], offset=offset,
                          bevel_w=bevel, smooth=60, bevel_seg=1, **kw))

    def sbox(name, sx, y, z, size, mat, offset=0.006, bevel=0.0, **kw):
        loc, nrm = surf(body, (sx * 3.0, y, z), (-sx, 0.0, 0.0))
        return add(box_on(name, size, loc, nrm, M[mat], offset=offset,
                          bevel_w=bevel, smooth=60, bevel_seg=1, **kw))

    def tbox(name, x, y, size, mat, offset=0.006, bevel=0.0, **kw):
        loc, nrm = surf(body, (x, y, 4.0), (0.0, 0.0, -1.0))
        return add(box_on(name, size, loc, nrm, M[mat], offset=offset,
                          bevel_w=bevel, smooth=60, bevel_seg=1, **kw))

    return add, box, fbox, rbox, sbox, tbox


def _side_cyl(name, body, sx, y, z, r, depth, mat, verts=18, offset=0.002,
              axis='X'):
    """Round part (fuel door) mounted flush on the body side."""
    loc, nrm = surf(body, (sx * 3.0, y, z), (-sx, 0.0, 0.0))
    ctr = loc + nrm * offset
    return make_cyl(name, r, depth, tuple(ctr), mat, axis=axis, verts=verts,
                    smooth=50)


def _side_torus(name, body, sx, y, z, major, minor, mat, offset=0.004,
                mseg=20, nseg=5):
    loc, nrm = surf(body, (sx * 3.0, y, z), (-sx, 0.0, 0.0))
    ctr = loc + nrm * offset
    return make_torus(name, major, minor, tuple(ctr), mat, axis='X',
                      major_seg=mseg, minor_seg=nseg)


def _mirror(M, add, sx, a, b, pod_loc, pod_size, glass_size, pod_rot_z=5.0,
            mat='Paint', arm_mat='DarkTrim', glass_offset=0.036, bevel=0.020,
            arm_w=0.030, arm_d=0.024):
    add(beam_between(f'MirrorArm{sx}', a, b, arm_w, arm_d, M[arm_mat],
                     bevel_w=0.007, smooth=60))
    add(make_box(f'MirrorPod{sx}', pod_size, pod_loc, M[mat],
                 rot=(0.0, 0.0, R(sx * pod_rot_z)), bevel_w=bevel, bevel_seg=1,
                 smooth=60))
    # glass sits on the rear face of the pod (+Y)
    gx, gy, gz = pod_loc
    add(make_box(f'MirrorGlass{sx}', glass_size,
                 (gx, gy + pod_size[1] * 0.5 - glass_offset + 0.004, gz),
                 M['Mirror'], rot=(0.0, 0.0, R(sx * pod_rot_z)),
                 bevel_w=0.004, bevel_seg=1, smooth=60))


def _wiper(add, M, gh, name, y, t0, t1, offset=0.014, w=0.016, d=0.011,
           mat='DarkTrim'):
    p0 = gh.pt(y, t0, offset)
    p1 = gh.pt(y, t1, offset)
    p0.z -= 0.004
    p1.z -= 0.004
    return add(beam_between(name, tuple(p0), tuple(p1), w, d, M[mat],
                            bevel_w=0.003, smooth=60))


def _fin(add, M, gh, y, h=0.05, length=0.13, mat='DarkTrim'):
    z = gh.top_at(y)
    return add(make_box('SharkFin', (0.026, length, h), (0.0, y, z + h * 0.36),
                        M[mat], rot=(R(-14.0), 0.0, 0.0), bevel_w=0.009,
                        bevel_seg=1, smooth=60))


def _exhaust(M, add, name, x, y, z, r=0.044, depth=0.16, glow=True,
             verts=16):
    add(make_cyl(name, r, depth, (x, y, z), M['Chrome'], axis='Y', verts=verts,
                 smooth=55))
    add(make_cyl(name + 'Inner', r * 0.80, depth * 0.62, (x, y + depth * 0.22, z),
                 M['DarkTrim'], axis='Y', verts=verts, smooth=55))
    if glow:
        add(make_cyl(name + 'Glow', r * 0.76, 0.012, (x, y + depth * 0.50 + 0.004, z),
                     M['BoostGlow'], axis='Y', verts=verts, smooth=55))


def _stripe_top(name, body, x0, x1, y0, y1, M, height=0.004, ny=10, edge=0.07,
                offset=0.0016, mat='Carbon'):
    return kit.top_blister(name, body, x0, x1, y0, y1, 2, ny, height, M[mat],
                           edge=edge, offset=offset, shape='plateau', smooth=60)


# ----------------------------------------------------------------------------
# GT details: mid-engine super coupe, clean aero, carbon accents
# ----------------------------------------------------------------------------

def details_gt(M, be, body, cfg):
    parts = []
    add, box, fbox, rbox, sbox, tbox = _env(M, body, be, parts)
    gh = cfg['_gh']

    # ---- front splitter + corner canards ----
    add(make_plate('FrontSplitter', [
        (0.0, -2.415), (0.52, -2.40), (0.84, -2.32), (0.975, -2.16),
        (0.90, -2.075), (0.58, -2.11), (0.0, -2.14), (-0.58, -2.11),
        (-0.90, -2.075), (-0.975, -2.16), (-0.84, -2.32), (-0.52, -2.40),
    ], 0.142, 0.028, M['Carbon'], 0.005))
    for sx in (1, -1):
        add(make_box(f'SplitterCanard{sx}', (0.026, 0.15, 0.085),
                     (sx * 0.955, -2.10, 0.215), M['Carbon'],
                     rot=(0.0, 0.0, R(sx * 10.0)), bevel_w=0.006, smooth=60))

    # ---- front fascia: wide low intake, slim LED lamps, badge ----
    fbox('MainIntake', 0.0, 0.345, (0.74, 0.150, 0.050), 'DarkTrim', offset=-0.012,
         bevel=0.022)
    fbox('LowerLipIntake', 0.0, 0.235, (0.94, 0.045, 0.040), 'DarkTrim',
         offset=-0.004, bevel=0.014)
    add(boxes_mesh('IntakeBlades', [
        ((0.018, 0.030, 0.132), (-0.24, -2.332, 0.345), (R(-12.0), 0, 0)),
        ((0.018, 0.030, 0.132), (0.24, -2.332, 0.345), (R(-12.0), 0, 0)),
        ((0.66, 0.012, 0.012), (0.0, -2.360, 0.378)),
        ((0.66, 0.012, 0.012), (0.0, -2.352, 0.342)),
    ], M['Carbon'], smooth=60))
    add(make_cyl('NoseBadge', 0.036, 0.014, (0.0, -2.372, 0.360), M['Chrome'],
                 axis='Y', verts=18, smooth=55))
    add(make_cyl('NoseBadgeCore', 0.024, 0.010, (0.0, -2.378, 0.360), M['DarkTrim'],
                 axis='Y', verts=14, smooth=55))

    for sx in (1, -1):
        # side intakes feeding the rear brakes
        fbox(f'BrakeDuct{sx}', sx * 0.645, 0.305, (0.30, 0.155, 0.050),
             'DarkTrim', offset=-0.012, bevel=0.020, spin=R(-sx * 8.0))
        fbox(f'BrakeDuctFinA{sx}', sx * 0.645, 0.305, (0.016, 0.132, 0.014),
             'Carbon', offset=0.016, spin=R(-sx * 8.0), bevel=0.004)
        fbox(f'BrakeDuctFinB{sx}', sx * 0.585, 0.298, (0.016, 0.120, 0.012),
             'Carbon', offset=0.014, spin=R(-sx * 8.0), bevel=0.004)
        fbox(f'BrakeDuctFinC{sx}', sx * 0.705, 0.298, (0.016, 0.120, 0.012),
             'Carbon', offset=0.014, spin=R(-sx * 8.0), bevel=0.004)
        # slim swept headlamps with twin projector blocks + DRL blade
        fbox(f'HeadHousing{sx}', sx * 0.665, 0.492, (0.36, 0.078, 0.070),
             'DarkTrim', offset=-0.008, spin=R(-sx * 7.0), bevel=0.020)
        fbox(f'HeadDRL{sx}', sx * 0.665, 0.506, (0.32, 0.022, 0.020),
             'Headlight', offset=0.016, spin=R(-sx * 7.0), bevel=0.006)
        fbox(f'HeadProjA{sx}', sx * 0.600, 0.482, (0.060, 0.032, 0.020),
             'Headlight', offset=0.018, spin=R(-sx * 7.0), bevel=0.008)
        fbox(f'HeadProjB{sx}', sx * 0.680, 0.480, (0.060, 0.032, 0.020),
             'Headlight', offset=0.018, spin=R(-sx * 7.0), bevel=0.008)
        fbox(f'HeadAmber{sx}', sx * 0.845, 0.470, (0.050, 0.060, 0.030),
             'Amber', offset=0.006, spin=R(-sx * 16.0), bevel=0.006)

    # ---- hood: centre power dome, twin extractor vents, shutlines, wipers ----
    kit.top_blister('HoodDome', body, -0.20, 0.20, -2.22, -1.02, 4, 10, 0.020,
                    M['Paint'], edge=0.55, offset=0.0015, shape='dome')
    for sx in (1, -1):
        kit.top_blister(f'HoodCrease{sx}', body, sx * 0.30, sx * 0.42, -2.05,
                        -1.12, 2, 8, 0.010, M['Paint'], edge=0.6, offset=0.001,
                        shape='dome')
        tbox(f'HoodVent{sx}', sx * 0.355, -1.52, (0.175, 0.40, 0.020), 'DarkTrim',
             offset=0.002, bevel=0.010)
        tbox(f'HoodVentRibA{sx}', sx * 0.355, -1.45, (0.135, 0.022, 0.012),
             'Carbon', offset=0.021, bevel=0.004)
        tbox(f'HoodVentRibB{sx}', sx * 0.355, -1.53, (0.135, 0.022, 0.012),
             'Carbon', offset=0.021, bevel=0.004)
        tbox(f'HoodVentRibC{sx}', sx * 0.355, -1.61, (0.135, 0.022, 0.012),
             'Carbon', offset=0.021, bevel=0.004)
        add(surface_strip_top(f'HoodSeam{sx}', body,
                              [(sx * 0.60, -2.24), (sx * 0.64, -1.86),
                               (sx * 0.69, -1.40), (sx * 0.72, -1.03)],
                              0.006, M['Trim'], 0.004))
    _wiper(add, M, gh, 'WiperPass', -0.955, 0.7, 3.7, offset=0.016)
    _wiper(add, M, gh, 'WiperDrv', -0.965, 0.5, 3.3, offset=0.024)

    # ---- sides: skirts, vents, mirrors, handles, seams, markers, fuel door ----
    for sx in (1, -1):
        add(make_box(f'SideSkirt{sx}', (0.050, 1.72, 0.062), (sx * 0.965, 0.0, 0.168),
                     M['Carbon'], bevel_w=0.016, smooth=60))
        add(make_box(f'SkirtWinglet{sx}', (0.022, 0.26, 0.085),
                     (sx * 1.005, 0.88, 0.205), M['Carbon'],
                     rot=(0.0, 0.0, R(sx * 8.0)), bevel_w=0.006, smooth=60))
        # fender exit vent behind the front wheel
        sbox(f'FenderVent{sx}', sx, -0.82, 0.615, (0.26, 0.070, 0.022),
             'DarkTrim', offset=0.002, bevel=0.008)
        sbox(f'FenderVentBlade{sx}', sx, -0.82, 0.615, (0.21, 0.018, 0.014),
             'Chrome', offset=0.018, bevel=0.004)
        _mirror(M, add, sx,
                (sx * 0.905, -0.765, 0.905), (sx * 0.975, -0.745, 0.940),
                (sx * 0.985, -0.725, 0.952), (0.155, 0.075, 0.064),
                (0.120, 0.006, 0.046), pod_rot_z=7.0, glass_offset=0.011,
                bevel=0.021)
        sbox(f'DoorHandle{sx}', sx, 0.16, 0.745, (0.155, 0.026, 0.016),
             'Chrome', offset=0.004, bevel=0.004)
        for i, y in enumerate((-0.60, 0.74)):
            add(surface_strip_side(f'DoorSeam{sx}_{i}', body, sx,
                                   [(y, 0.27), (y, 0.44), (y, 0.63), (y, 0.80),
                                    (y, 0.84)], 0.006, M['Trim'], 0.004))
        sbox(f'SideMarkerF{sx}', sx, -1.72, 0.40, (0.10, 0.026, 0.014),
             'Amber', offset=0.004, bevel=0.004)
        sbox(f'SideMarkerR{sx}', sx, 1.74, 0.44, (0.10, 0.026, 0.014),
             'Taillight', offset=0.004, bevel=0.004)
    add(_side_cyl('FuelDoor', body, 1, 1.12, 0.74, 0.060, 0.010, M['Paint'],
                  verts=20, offset=0.001))
    add(_side_torus('FuelDoorRing', body, 1, 1.12, 0.74, 0.060, 0.005, M['Chrome'],
                    offset=0.006, mseg=20, nseg=5))

    # ---- roof: shark fin + high-mount brake strip on rear glass header ----
    _fin(add, M, gh, 1.12, h=0.050, length=0.14)
    add(gh.patch('HighMount', 1.255, 1.295, 2, -1.0, 1.0, 8, M['HighMount'],
                 offset=0.009, thickness=0.006))

    # ---- rear: deck vents, ducktail + swan-neck wing, light bar, aero ----
    for sx in (1, -1):
        tbox(f'DeckVent{sx}', sx * 0.30, 1.90, (0.28, 0.26, 0.016), 'DarkTrim',
             offset=0.002, bevel=0.008)
        add(boxes_mesh(f'DeckVentRib{sx}', [
            ((0.22, 0.018, 0.010), (sx * 0.30, 1.83, 0.908)),
            ((0.22, 0.018, 0.010), (sx * 0.30, 1.90, 0.903)),
            ((0.22, 0.018, 0.010), (sx * 0.30, 1.97, 0.896)),
        ], M['Carbon'], smooth=60))
    # ducktail lip
    add(make_box('Ducktail', (1.40, 0.16, 0.030), (0.0, 2.20, 0.888),
                 M['Paint'], rot=(R(9.0), 0.0, 0.0), bevel_w=0.012, smooth=60))
    # swan-neck wing
    for sx in (1, -1):
        add(beam_between(f'WingPost{sx}', (sx * 0.50, 2.13, 0.878),
                         (sx * 0.50, 2.05, 1.055), 0.036, 0.022, M['Carbon'],
                         bevel_w=0.008, smooth=60))
        add(beam_between(f'WingArm{sx}', (sx * 0.50, 2.05, 1.055),
                         (sx * 0.50, 2.18, 1.070), 0.034, 0.020, M['Carbon'],
                         bevel_w=0.007, smooth=60))
        add(make_box(f'WingEnd{sx}', (0.016, 0.30, 0.105), (sx * 0.855, 2.17, 1.085),
                     M['Carbon'], rot=(R(-8.0), 0.0, 0.0), bevel_w=0.005,
                     smooth=60))
    add(make_box('WingBlade', (1.71, 0.29, 0.032), (0.0, 2.175, 1.078),
                 M['Carbon'], rot=(R(-8.0), 0.0, 0.0), bevel_w=0.012, smooth=60))

    rbox('TailFrame', 0.0, 0.695, (1.58, 0.060, 0.048), 'DarkTrim', offset=-0.004,
         bevel=0.012)
    rbox('TailLens', 0.0, 0.700, (1.48, 0.034, 0.020), 'Taillight', offset=0.016,
         bevel=0.006)
    for k, x in enumerate((-0.48, -0.16, 0.16, 0.48)):
        rbox(f'TailDivider{k}', x, 0.700, (0.024, 0.044, 0.018), 'DarkTrim',
             offset=0.024, bevel=0.004)
    for sx in (1, -1):
        rbox(f'ReverseLamp{sx}', sx * 0.64, 0.655, (0.12, 0.024, 0.014),
             'ReverseLight', offset=0.016, bevel=0.004)
        rbox(f'RearReflector{sx}', sx * 0.62, 0.385, (0.12, 0.028, 0.014),
             'Amber', offset=0.008, bevel=0.004)
    add(make_box('RearValance', (1.52, 0.085, 0.135), (0.0, 2.335, 0.300),
                 M['DarkTrim'], bevel_w=0.020, smooth=60))
    add(boxes_mesh('DiffuserFins', [
        ((0.022, 0.15, 0.10), (x, 2.372, 0.275)) for x in (-0.46, -0.16, 0.16, 0.46)
    ], M['Carbon'], smooth=60))
    for sx in (1, -1):
        _exhaust(M, add, f'ExhaustIn{sx}', sx * 0.335, 2.375, 0.302, r=0.042,
                 depth=0.15, verts=16)
        _exhaust(M, add, f'ExhaustOut{sx}', sx * 0.452, 2.375, 0.302, r=0.042,
                 depth=0.15, verts=16)
    rbox('PlateFrame', 0.0, 0.545, (0.42, 0.14, 0.022), 'DarkTrim', offset=-0.004,
         bevel=0.006)
    rbox('PlateRear', 0.0, 0.545, (0.35, 0.105, 0.012), 'Plate', offset=0.012,
         bevel=0.003)
    rbox('RearBadge', 0.0, 0.800, (0.13, 0.030, 0.012), 'Chrome', offset=0.004,
         bevel=0.003)
    return parts


# ----------------------------------------------------------------------------
# Pulse Hatch details: compact five-door hot hatch
# ----------------------------------------------------------------------------

def details_hatch(M, be, body, cfg):
    parts = []
    add, box, fbox, rbox, sbox, tbox = _env(M, body, be, parts)
    gh = cfg['_gh']

    # ---- front fascia ----
    box('UpperGrille', (0.54, 0.050, 0.054), (0.0, -1.888, 0.512), 'DarkTrim',
        bevel=0.015)
    box('GrilleBar', (0.50, 0.016, 0.014), (0.0, -1.918, 0.512), 'Chrome',
        bevel=0.004)
    add(make_cyl('NoseBadge', 0.042, 0.014, (0.0, -1.922, 0.512), M['Chrome'],
                 axis='Y', verts=18, smooth=55))
    add(make_cyl('NoseBadgeCore', 0.027, 0.010, (0.0, -1.929, 0.512), M['DarkTrim'],
                 axis='Y', verts=14, smooth=55))
    box('LowerIntake', (0.98, 0.050, 0.118), (0.0, -1.865, 0.326), 'DarkTrim',
        rot=(R(-8.0), 0.0, 0.0), bevel=0.020)
    add(boxes_mesh('LowerIntakeFins', [
        ((0.016, 0.050, 0.100), (-0.30, -1.893, 0.326), (R(-8.0), 0, 0)),
        ((0.016, 0.050, 0.100), (0.0, -1.893, 0.326), (R(-8.0), 0, 0)),
        ((0.016, 0.050, 0.100), (0.30, -1.893, 0.326), (R(-8.0), 0, 0)),
    ], M['Carbon'], smooth=60))
    add(make_plate('FrontLip', [
        (0.0, -1.955), (0.46, -1.935), (0.75, -1.855), (0.845, -1.72),
        (0.72, -1.705), (0.0, -1.755), (-0.72, -1.705), (-0.845, -1.72),
        (-0.75, -1.855), (-0.46, -1.935),
    ], 0.156, 0.034, M['Carbon'], 0.005))
    for sx in (1, -1):
        fbox(f'CornerIntake{sx}', sx * 0.635, 0.325, (0.20, 0.110, 0.046),
             'DarkTrim', offset=-0.008, bevel=0.015, spin=R(-sx * 10.0))
        fbox(f'FogLamp{sx}', sx * 0.635, 0.335, (0.115, 0.022, 0.016),
             'Headlight', offset=0.018, spin=R(-sx * 10.0), bevel=0.005)
        fbox(f'HeadHousing{sx}', sx * 0.60, 0.578, (0.34, 0.078, 0.062),
             'DarkTrim', offset=-0.008, spin=R(-sx * 11.0), bevel=0.018)
        fbox(f'HeadLens{sx}', sx * 0.60, 0.592, (0.29, 0.026, 0.018),
             'Headlight', offset=0.015, spin=R(-sx * 11.0), bevel=0.006)
        fbox(f'HeadProj{sx}', sx * 0.515, 0.570, (0.070, 0.034, 0.018),
             'Headlight', offset=0.018, spin=R(-sx * 11.0), bevel=0.007)
        fbox(f'HeadAmber{sx}', sx * 0.785, 0.560, (0.055, 0.060, 0.030),
             'Amber', offset=0.004, spin=R(-sx * 20.0), bevel=0.006)

    # ---- hood creases, shutlines, cowl, wipers ----
    for sx in (1, -1):
        kit.top_blister(f'HoodCrease{sx}', body, sx * 0.15, sx * 0.30, -1.76,
                        -0.86, 2, 8, 0.015, M['Paint'], edge=0.55, offset=0.001,
                        shape='dome')
        add(surface_strip_top(f'HoodSeam{sx}', body,
                              [(sx * 0.50, -1.82), (sx * 0.55, -1.40),
                               (sx * 0.59, -0.96), (sx * 0.61, -0.80)],
                              0.005, M['Trim'], 0.003))
    _wiper(add, M, gh, 'WiperPass', -0.705, 0.6, 3.5, offset=0.016)
    _wiper(add, M, gh, 'WiperDrv', -0.715, 0.8, 3.7, offset=0.023)

    # ---- sides ----
    for sx in (1, -1):
        add(make_box(f'SideSkirt{sx}', (0.042, 1.60, 0.052), (sx * 0.822, 0.0, 0.166),
                     M['Carbon'], bevel_w=0.012, smooth=60))
        _mirror(M, add, sx,
                (sx * 0.790, -0.660, 0.832), (sx * 0.862, -0.640, 0.862),
                (sx * 0.905, -0.625, 0.884), (0.150, 0.074, 0.068),
                (0.114, 0.006, 0.050), pod_rot_z=6.0, glass_offset=0.013,
                bevel=0.022)
        sbox(f'DoorHandleF{sx}', sx, -0.04, 0.708, (0.15, 0.028, 0.016),
             'Chrome', offset=0.004, bevel=0.004)
        sbox(f'DoorHandleR{sx}', sx, 0.76, 0.708, (0.15, 0.028, 0.016),
             'Chrome', offset=0.004, bevel=0.004)
        for i, y in enumerate((-0.63, 0.44, 1.16)):
            add(surface_strip_side(f'DoorSeam{sx}_{i}', body, sx,
                                   [(y, 0.235), (y, 0.40), (y, 0.55), (y, 0.69),
                                    (y, 0.80)], 0.005, M['Trim'], 0.003))
        sbox(f'SideMarkerF{sx}', sx, -1.58, 0.425, (0.10, 0.024, 0.014),
             'Amber', offset=0.004, bevel=0.004)
        sbox(f'SideMarkerR{sx}', sx, 1.60, 0.44, (0.10, 0.024, 0.014),
             'Taillight', offset=0.004, bevel=0.004)
    add(_side_cyl('FuelDoor', body, -1, 1.30, 0.72, 0.052, 0.010, M['Paint'],
                  verts=18, offset=0.001))
    add(_side_torus('FuelDoorRing', body, -1, 1.30, 0.72, 0.052, 0.005, M['Chrome'],
                    offset=0.006, mseg=18, nseg=5))

    # ---- roof: rear spoiler with high-mount light, fin ----
    top_r = gh.top_at(1.20)
    add(make_box('RoofSpoiler', (1.28, 0.24, 0.036), (0.0, 1.195, top_r + 0.022),
                 M['Paint'], rot=(R(-9.0), 0.0, 0.0), bevel_w=0.014, smooth=60))
    add(make_box('SpoilerLight', (0.44, 0.020, 0.012), (0.0, 1.305, top_r + 0.006),
                 M['HighMount'], rot=(R(-9.0), 0.0, 0.0), bevel_w=0.004,
                 smooth=60))
    _fin(add, M, gh, 0.92, h=0.042, length=0.11)

    # ---- rear fascia ----
    for sx in (1, -1):
        rbox(f'TailHousing{sx}', sx * 0.575, 0.772, (0.28, 0.132, 0.046),
             'DarkTrim', offset=-0.004, spin=R(-sx * 4.0), bevel=0.016)
        rbox(f'TailLens{sx}', sx * 0.575, 0.782, (0.225, 0.086, 0.018),
             'Taillight', offset=0.018, spin=R(-sx * 4.0), bevel=0.006)
        rbox(f'ReverseLamp{sx}', sx * 0.575, 0.722, (0.150, 0.030, 0.014),
             'ReverseLight', offset=0.016, spin=R(-sx * 4.0), bevel=0.004)
        rbox(f'RearReflector{sx}', sx * 0.60, 0.360, (0.10, 0.026, 0.014),
             'Amber', offset=0.006, bevel=0.004)
    rbox('PlateFrame', 0.0, 0.555, (0.43, 0.145, 0.022), 'DarkTrim', offset=-0.002,
         bevel=0.008)
    rbox('PlateRear', 0.0, 0.555, (0.355, 0.105, 0.012), 'Plate', offset=0.014,
         bevel=0.003)
    rbox('TailgateHandle', 0.0, 0.785, (0.50, 0.034, 0.022), 'DarkTrim',
         offset=0.006, bevel=0.008)
    bloc, _bn = surf(body, (0.0, 6.0, 0.845), (0.0, -1.0, 0.0))
    add(make_cyl('TailBadge', 0.034, 0.012, (0.0, bloc.y - 0.004, 0.845),
                 M['Chrome'], axis='Y', verts=18, smooth=55))
    add(make_cyl('TailBadgeCore', 0.022, 0.008, (0.0, bloc.y - 0.011, 0.845),
                 M['DarkTrim'], axis='Y', verts=14, smooth=55))
    box('RearValance', (1.36, 0.10, 0.115), (0.0, 1.858, 0.252), 'DarkTrim',
        bevel=0.020)
    add(boxes_mesh('DiffuserFins', [
        ((0.020, 0.14, 0.086), (-0.36, 1.892, 0.242)),
        ((0.020, 0.14, 0.086), (0.0, 1.892, 0.242)),
        ((0.020, 0.14, 0.086), (0.36, 1.892, 0.242)),
    ], M['Carbon'], smooth=60))
    _exhaust(M, add, 'Exhaust', -0.44, 1.915, 0.250, r=0.040, depth=0.14, verts=16)
    # rear wiper on the tailgate glass
    p0 = gh.pt(1.735, 0.5, 0.014)
    p1 = gh.pt(1.700, 2.5, 0.018)
    add(beam_between('WiperRear', tuple(p0), tuple(p1), 0.014, 0.011,
                     M['DarkTrim'], bevel_w=0.003, smooth=60))
    return parts


# ----------------------------------------------------------------------------
# Vanishing Point muscle coupe details
# ----------------------------------------------------------------------------

def details_muscle(M, be, body, cfg):
    parts = []
    add, box, fbox, rbox, sbox, tbox = _env(M, body, be, parts)
    gh = cfg['_gh']

    # ---- front fascia: recessed grille, chrome frame + slats, quad lamps ----
    box('GrilleRecess', (1.10, 0.055, 0.205), (0.0, -2.368, 0.520), 'DarkTrim',
        bevel=0.018)
    add(boxes_mesh('GrilleSlats', [
        ((1.045, 0.018, 0.014), (0.0, -2.398, z)) for z in (0.455, 0.487, 0.520, 0.553, 0.585)
    ], M['Chrome'], smooth=60))
    for sz in (-1, 1):
        box(f'GrilleFrameH{sz}', (1.17, 0.026, 0.022), (0.0, -2.396, 0.520 + sz * 0.108),
            'Chrome', bevel=0.006)
    for sx in (-1, 1):
        box(f'GrilleFrameV{sx}', (0.026, 0.026, 0.236), (sx * 0.572, -2.396, 0.520),
            'Chrome', bevel=0.006)
    add(make_cyl('GrilleBadge', 0.050, 0.018, (0.0, -2.408, 0.520), M['Chrome'],
                 axis='Y', verts=20, smooth=55))
    add(make_cyl('GrilleBadgeCore', 0.034, 0.012, (0.0, -2.420, 0.520), M['DarkTrim'],
                 axis='Y', verts=16, smooth=55))
    # quad round headlamps in chrome bezels
    for sx in (-1, 1):
        for k, lx in enumerate((sx * 0.675, sx * 0.838)):
            ok = kit.surf_ok(body, (lx, -6.0, 0.522), (0.0, 1.0, 0.0))
            ly = ok[0].y if ok else -2.33
            add(make_cyl(f'LampBezel{sx}{k}', 0.070, 0.050, (lx, ly - 0.004, 0.522),
                         M['Chrome'], axis='Y', verts=20, smooth=55))
            add(make_cyl(f'LampLens{sx}{k}', 0.056, 0.028, (lx, ly - 0.026, 0.522),
                         M['Headlight'], axis='Y', verts=20, smooth=55))
            add(make_cyl(f'LampDot{sx}{k}', 0.024, 0.016, (lx, ly - 0.043, 0.522),
                         M['Chrome'], axis='Y', verts=12, smooth=55))
        fbox(f'Indicator{sx}', sx * 0.62, 0.392, (0.12, 0.036, 0.022), 'Amber',
             offset=0.010, bevel=0.005)
    add(make_plate('ChinSpoiler', [
        (0.0, -2.47), (0.56, -2.455), (0.88, -2.36), (0.955, -2.16),
        (0.80, -2.10), (0.0, -2.16), (-0.80, -2.10), (-0.955, -2.16),
        (-0.88, -2.36), (-0.56, -2.455),
    ], 0.168, 0.036, M['Carbon'], 0.005))
    for sx in (-1, 1):
        add(make_box(f'Canard{sx}', (0.030, 0.17, 0.072), (sx * 0.93, -2.19, 0.248),
                     M['Carbon'], rot=(0.0, 0.0, R(sx * 10.0)), bevel_w=0.006,
                     smooth=60))

    # ---- long hood: shaker scoop, racing stripes, pins, shutlines, wipers ----
    kit.top_blister('HoodScoop', body, -0.27, 0.27, -1.86, -1.14, 6, 10, 0.074,
                    M['Paint'], edge=0.30, offset=0.002, shape='plateau')
    ok = kit.surf_ok(body, (0.0, -1.80, 4.0), (0.0, 0.0, -1.0))
    sz = ok[0].z if ok else 0.80
    box('ScoopMouth', (0.38, 0.052, 0.056), (0.0, -1.812, sz + 0.052), 'DarkTrim',
        rot=(R(-6.0), 0.0, 0.0), bevel=0.012)
    box('ScoopMouthLip', (0.40, 0.016, 0.012), (0.0, -1.842, sz + 0.074), 'Chrome',
        rot=(R(-6.0), 0.0, 0.0), bevel=0.004)
    for sx in (-1, 1):
        pz = kit.top_z(body, sx * 0.615, -2.05)
        add(make_cyl(f'HoodPin{sx}', 0.028, 0.020, (sx * 0.615, -2.05, pz + 0.010),
                     M['Chrome'], axis='Z', verts=14, smooth=55))
        _stripe_top(f'HoodStripe{sx}', body, sx * 0.195, sx * 0.425, -2.30,
                    -1.02, M, height=0.004, ny=12, edge=0.06)
        _stripe_top(f'DeckStripe{sx}', body, sx * 0.195, sx * 0.425, 1.83, 2.02,
                    M, height=0.004, ny=6, edge=0.06)
        add(surface_strip_top(f'HoodSeam{sx}', body,
                              [(sx * 0.60, -2.27), (sx * 0.62, -1.80),
                               (sx * 0.64, -1.30), (sx * 0.65, -1.05)],
                              0.006, M['Trim'], 0.004))
    # roof stripes above the painted roof panel
    rf, rr, te = cfg['roof']
    for sx in (1, -1):
        add(gh.patch(f'RoofStripe{sx}', rf + 0.02, rr - 0.02, 10,
                     sx * 0.40, sx * 0.80, 2, M['Carbon'], offset=0.007,
                     thickness=0.004))
    _wiper(add, M, gh, 'WiperPass', -0.955, 0.6, 3.6, offset=0.016)
    _wiper(add, M, gh, 'WiperDrv', -0.965, 0.7, 3.4, offset=0.024)

    # ---- sides: rockers, mirrors, handles, vents, seams, markers, fuel cap ----
    for sx in (1, -1):
        add(make_box(f'Rocker{sx}', (0.060, 1.70, 0.056), (sx * 0.945, 0.0, 0.186),
                     M['Carbon'], bevel_w=0.014, smooth=60))
        _mirror(M, add, sx,
                (sx * 0.930, -0.825, 0.905), (sx * 1.000, -0.802, 0.940),
                (sx * 1.035, -0.778, 0.952), (0.150, 0.080, 0.070),
                (0.114, 0.006, 0.052), pod_rot_z=6.0, glass_offset=0.013,
                bevel=0.022)
        sbox(f'DoorHandle{sx}', sx, 0.30, 0.738, (0.17, 0.030, 0.016),
             'Chrome', offset=0.005, bevel=0.004)
        sbox(f'FenderVent{sx}', sx, -0.86, 0.660, (0.26, 0.055, 0.018),
             'DarkTrim', offset=0.002, bevel=0.008)
        sbox(f'FenderVentBlade{sx}', sx, -0.86, 0.660, (0.22, 0.016, 0.012),
             'Chrome', offset=0.016, bevel=0.004)
        for i, y in enumerate((-0.44, 0.46, 1.20)):
            add(surface_strip_side(f'DoorSeam{sx}_{i}', body, sx,
                                   [(y, 0.27), (y, 0.44), (y, 0.61), (y, 0.76),
                                    (y, 0.84)], 0.005, M['Trim'], 0.003))
        sbox(f'SideMarkerF{sx}', sx, -1.90, 0.580, (0.10, 0.026, 0.014),
             'Amber', offset=0.005, bevel=0.004)
        sbox(f'SideMarkerR{sx}', sx, 1.92, 0.600, (0.10, 0.026, 0.014),
             'Taillight', offset=0.005, bevel=0.004)
    add(_side_cyl('FuelCap', body, 1, 1.12, 0.740, 0.058, 0.020, M['Chrome'],
                  verts=20, offset=0.004))
    add(_side_cyl('FuelCapCore', body, 1, 1.12, 0.740, 0.040, 0.010, M['DarkTrim'],
                  verts=16, offset=0.016))

    # ---- rear: full-width tail bar, ducktail, diffuser, quad pipes ----
    add(gh.patch('HighMount', 0.690, 0.724, 2, -1.0, 1.0, 8, M['HighMount'],
                 offset=0.009, thickness=0.006))
    rbox('TailBarFrame', 0.0, 0.700, (1.50, 0.130, 0.046), 'DarkTrim',
         offset=0.0, bevel=0.014)
    rbox('TailBarLens', 0.0, 0.700, (1.42, 0.090, 0.018), 'Taillight',
         offset=0.026, bevel=0.006)
    for sx in (-1, 1):
        rbox(f'TailDividerA{sx}', sx * 0.235, 0.700, (0.022, 0.104, 0.022),
             'DarkTrim', offset=0.030, bevel=0.004)
        rbox(f'TailDividerB{sx}', sx * 0.470, 0.700, (0.022, 0.104, 0.022),
             'DarkTrim', offset=0.030, bevel=0.004)
        rbox(f'ReverseLamp{sx}', sx * 0.520, 0.625, (0.11, 0.026, 0.014),
             'ReverseLight', offset=0.008, bevel=0.004)
        rbox(f'RearReflector{sx}', sx * 0.66, 0.380, (0.12, 0.028, 0.014),
             'Amber', offset=0.008, bevel=0.004)
    rbox('PlateFrame', 0.0, 0.510, (0.44, 0.150, 0.020), 'DarkTrim', offset=-0.002,
         bevel=0.008)
    rbox('PlateRear', 0.0, 0.510, (0.37, 0.105, 0.012), 'Plate', offset=0.014,
         bevel=0.003)
    rbox('RearBadge', 0.0, 0.800, (0.20, 0.034, 0.012), 'Chrome', offset=0.004,
         bevel=0.003)
    add(make_box('Ducktail', (1.48, 0.34, 0.045), (0.0, 2.155, 0.878), M['Paint'],
                 rot=(R(9.0), 0.0, 0.0), bevel_w=0.018, smooth=60))
    for sx in (-1, 1):
        add(make_box(f'DucktailEnd{sx}', (0.020, 0.32, 0.078),
                     (sx * 0.745, 2.160, 0.888), M['Carbon'],
                     rot=(R(9.0), 0.0, 0.0), bevel_w=0.006, smooth=60))
    box('RearValance', (1.52, 0.10, 0.135), (0.0, 2.345, 0.300), 'DarkTrim',
        bevel=0.020)
    add(boxes_mesh('DiffuserFins', [
        ((0.022, 0.16, 0.10), (x, 2.385, 0.275)) for x in (-0.24, 0.0, 0.24)
    ], M['Carbon'], smooth=60))
    for sx in (-1, 1):
        _exhaust(M, add, f'ExhaustIn{sx}', sx * 0.385, 2.378, 0.300, r=0.042,
                 depth=0.15, verts=16)
        _exhaust(M, add, f'ExhaustOut{sx}', sx * 0.525, 2.378, 0.300, r=0.042,
                 depth=0.15, verts=16)
    return parts


# ----------------------------------------------------------------------------
# Ridgeline Trail pickup details
# ----------------------------------------------------------------------------

def details_trail(M, be, body, cfg):
    parts = []
    add, box, fbox, rbox, sbox, tbox = _env(M, body, be, parts)
    gh = cfg['_gh']

    # ---- front: grille, badge, rectangular lamps, steel bumper, bull bar ----
    fbox('GrillePanel', 0.0, 0.905, (0.86, 0.255, 0.055), 'DarkTrim', offset=0.010,
         bevel=0.022)
    for i, gz in enumerate((0.835, 0.905, 0.975)):
        fbox(f'GrilleBar{i}', 0.0, gz, (0.78, 0.032, 0.028), 'Chrome', offset=0.042,
             bevel=0.006)
    add(make_cyl('GrilleBadge', 0.086, 0.026, (0.0, -2.500, 0.905), M['Chrome'],
                 axis='Y', verts=22, smooth=55))
    add(make_cyl('GrilleBadgeCore', 0.060, 0.016, (0.0, -2.516, 0.905), M['DarkTrim'],
                 axis='Y', verts=16, smooth=55))
    for sx in (1, -1):
        fbox(f'HeadHousing{sx}', sx * 0.695, 0.935, (0.30, 0.118, 0.050),
             'DarkTrim', offset=0.004, bevel=0.016)
        fbox(f'HeadLens{sx}', sx * 0.680, 0.935, (0.21, 0.076, 0.022),
             'Headlight', offset=0.020, bevel=0.008)
        fbox(f'HeadAmber{sx}', sx * 0.815, 0.935, (0.052, 0.088, 0.020),
             'Amber', offset=0.016, bevel=0.006)
        fbox(f'FogLamp{sx}', sx * 0.56, 0.620, (0.13, 0.070, 0.020),
             'Headlight', offset=0.012, bevel=0.008)

    # steel bumper, chrome strip, tow hooks, bumper ends
    box('FrontBumper', (1.94, 0.17, 0.17), (0.0, -2.485, 0.615), 'DarkTrim',
        bevel=0.030)
    box('BumperStrip', (1.16, 0.020, 0.034), (0.0, -2.578, 0.652), 'Chrome',
        bevel=0.006)
    for sx in (1, -1):
        add(make_cyl(f'TowHook{sx}', 0.030, 0.10, (sx * 0.38, -2.605, 0.570),
                     M['Chrome'], axis='Y', verts=12, smooth=55))
        box(f'BumperEnd{sx}', (0.11, 0.21, 0.19), (sx * 0.935, -2.455, 0.615),
            'DarkTrim', bevel=0.024)

    # bull bar: chrome tube hoop, cross bars, stay bars, four rally lamps, skid
    by = -2.665
    for sx in (1, -1):
        add(make_cyl(f'BullVert{sx}', 0.040, 0.66, (sx * 0.42, by, 0.945),
                     M['Chrome'], axis='Z', verts=14, smooth=55))
        add(beam_between(f'BullStay{sx}', (sx * 0.42, by, 1.245),
                         (sx * 0.46, -2.470, 1.080), 0.060, 0.060, M['Chrome'],
                         bevel_w=0.010, smooth=60))
        add(beam_between(f'BullFoot{sx}', (sx * 0.42, by, 0.650),
                         (sx * 0.46, -2.490, 0.590), 0.066, 0.066, M['Chrome'],
                         bevel_w=0.010, smooth=60))
    for k, bz in enumerate((0.775, 1.010, 1.245)):
        add(make_cyl(f'BullCross{k}', 0.036, 0.88, (0.0, by, bz), M['Chrome'],
                     axis='X', verts=14, smooth=55))
    box('BullSkid', (0.86, 0.045, 0.22), (0.0, -2.650, 0.530), 'Chrome',
        rot=(R(-14.0), 0.0, 0.0), bevel=0.012)
    box('RallyMount', (0.76, 0.050, 0.040), (0.0, by, 1.290), 'DarkTrim',
        bevel=0.010)
    for i, lx in enumerate((-0.30, -0.10, 0.10, 0.30)):
        add(make_cyl(f'RallyPod{i}', 0.066, 0.10, (lx, by - 0.005, 1.360),
                     M['DarkTrim'], axis='Y', verts=18, smooth=55))
        add(make_cyl(f'RallyLens{i}', 0.054, 0.020, (lx, by - 0.062, 1.360),
                     M['Headlight'], axis='Y', verts=18, smooth=55))

    # ---- arch flares, running boards, mirrors, handles, seams, markers ----
    flare_profile = [(-0.030, -0.004), (-0.016, 0.026), (0.006, 0.045),
                     (0.085 * 0.44, 0.038), (0.085 * 0.82, 0.016),
                     (0.085 * 1.04, -0.006)]
    for sx in (1, -1):
        for axle_y, tag in ((cfg['front_axle_y'], 'F'), (cfg['rear_axle_y'], 'R')):
            add(kit.arch_flare(f'ArchFlare{tag}{sx}', body, sx, axle_y,
                               cfg['wheel_radius'], cfg['arch_f'] if tag == 'F' else cfg['arch_r'],
                               M['Trim'], radial=0.085, proud=0.045, a0=-0.09,
                               a1=math.pi + 0.09, segs=20, profile=flare_profile,
                               x_fallback=0.985, smooth=55))
        add(make_box(f'RunningBoard{sx}', (0.20, 1.92, 0.056), (sx * 0.952, 0.0, 0.435),
                     M['DarkTrim'], bevel_w=0.020, smooth=60))
        add(make_box(f'BoardPad{sx}', (0.15, 1.70, 0.016), (sx * 0.952, 0.0, 0.469),
                     M['BedLiner'], bevel_w=0.006, smooth=60))
        for k, byy in enumerate((-0.46, 0.46)):
            add(make_box(f'BoardBracket{sx}{k}', (0.16, 0.06, 0.05),
                         (sx * 0.880, byy, 0.405), M['DarkTrim'], bevel_w=0.010,
                         smooth=60))
        add(beam_between(f'MirrorArmT{sx}', (sx * 0.925, -0.820, 1.270),
                         (sx * 1.050, -0.790, 1.345), 0.032, 0.032, M['DarkTrim'],
                         bevel_w=0.008, smooth=60))
        add(beam_between(f'MirrorArmB{sx}', (sx * 0.925, -0.820, 1.120),
                         (sx * 1.050, -0.790, 1.200), 0.032, 0.032, M['DarkTrim'],
                         bevel_w=0.008, smooth=60))
        add(make_box(f'MirrorPod{sx}', (0.110, 0.055, 0.265),
                     (sx * 1.065, -0.785, 1.270), M['DarkTrim'], bevel_w=0.020,
                     bevel_seg=1, smooth=60))
        add(make_box(f'MirrorGlass{sx}', (0.090, 0.008, 0.230),
                     (sx * 1.065, -0.753, 1.270), M['Mirror'], bevel_w=0.006,
                     smooth=60))
        sbox(f'DoorHandle{sx}', sx, 0.44, 1.040, (0.17, 0.032, 0.022), 'DarkTrim',
             offset=0.006, bevel=0.008)
        sbox(f'FenderBadge{sx}', sx, -0.94, 1.005, (0.22, 0.042, 0.014), 'Chrome',
             offset=0.006, bevel=0.004)
        sbox(f'SideMarkerF{sx}', sx, -2.06, 0.800, (0.11, 0.032, 0.014), 'Amber',
             offset=0.006, bevel=0.004)
        for i, sy in enumerate((-0.70, 0.26)):
            add(surface_strip_side(f'DoorSeam{sx}_{i}', body, sx,
                                   [(sy, 0.45), (sy, 0.60), (sy, 0.76), (sy, 0.90),
                                    (sy, 1.02)], 0.006, M['Trim'], 0.003))
    add(_side_cyl('FuelCap', body, 1, 0.68, 0.790, 0.055, 0.014, M['Chrome'],
                  verts=18, offset=0.004))

    # ---- hood bulge, vents, seams, wipers ----
    kit.top_blister('HoodBulge', body, -0.34, 0.34, -2.18, -1.14, 6, 10, 0.044,
                    M['Paint'], edge=0.35, offset=0.002, shape='plateau')
    hz = kit.top_z(body, 0.0, -2.12) + 0.044
    box('HoodBulgeVent', (0.36, 0.045, 0.024), (0.0, -2.120, hz + 0.002),
        'DarkTrim', rot=(R(8.0), 0.0, 0.0), bevel=0.008)
    for sx in (1, -1):
        for i, vy in enumerate((-1.94, -1.82, -1.70)):
            tbox(f'HoodVent{sx}_{i}', sx * 0.575, vy, (0.20, 0.034, 0.020),
                 'DarkTrim', offset=0.003, bevel=0.006)
        add(surface_strip_top(f'HoodSeam{sx}', body,
                              [(sx * 0.56, -2.28), (sx * 0.58, -1.80),
                               (sx * 0.59, -1.30), (sx * 0.60, -0.97)],
                              0.006, M['Trim'], 0.004))
    _wiper(add, M, gh, 'WiperPass', -0.870, 0.6, 3.6, offset=0.016)
    _wiper(add, M, gh, 'WiperDrv', -0.880, 0.6, 3.3, offset=0.024)

    # ---- snorkel up the right A-pillar ----
    add(beam_between('SnorkelBody', (-0.905, -0.875, 1.160), (-0.875, -0.660, 1.800),
                     0.076, 0.076, M['DarkTrim'], bevel_w=0.014, smooth=60))
    add(make_box('SnorkelFoot', (0.105, 0.16, 0.095), (-0.905, -0.890, 1.150),
                 M['DarkTrim'], bevel_w=0.020, smooth=60))
    add(make_box('SnorkelHead', (0.120, 0.170, 0.095), (-0.875, -0.690, 1.848),
                 M['DarkTrim'], rot=(R(8.0), 0.0, 0.0), bevel_w=0.024, smooth=60))
    add(make_box('SnorkelFace', (0.086, 0.014, 0.066), (-0.875, -0.774, 1.848),
                 M['BedLiner'], bevel_w=0.006, smooth=60))

    # ---- roof rails + cross bars + clearance lamps ----
    y_a, y_b = -0.34, 0.38
    for sx in (1, -1):
        pa = gh.pt(y_a, sx * 1.42, 0.030)
        pb = gh.pt(y_b, sx * 1.42, 0.030)
        add(kit.beam_between(f'RoofRail{sx}', tuple(pa), tuple(pb), 0.036, 0.032,
                             M['DarkTrim'], bevel_w=0.008, smooth=60))
        for k, fy in enumerate((y_a + 0.06, y_b - 0.06)):
            pf = gh.pt(fy, sx * 1.42, 0.006)
            add(make_box(f'RoofFoot{sx}{k}', (0.046, 0.085, 0.052),
                         (pf.x, fy, pf.z + 0.026), M['DarkTrim'], bevel_w=0.010,
                         smooth=60))
    for k, cyy in enumerate((y_a + 0.10, y_b - 0.10)):
        pa = gh.pt(cyy, 1.42, 0.030)
        add(kit.beam_between(f'RoofCross{k}', (-abs(pa.x) - 0.04, cyy, pa.z + 0.036),
                             (abs(pa.x) + 0.04, cyy, pa.z + 0.036), 0.038, 0.028,
                             M['DarkTrim'], bevel_w=0.008, smooth=60))
    for k, lx in enumerate((-0.22, 0.0, 0.22)):
        pz = gh.top_at(-0.57) + 0.020
        add(make_box(f'RoofLamp{k}', (0.052, 0.030, 0.020), (lx, -0.575, pz),
                     M['Amber'], bevel_w=0.006, smooth=60))

    # ---- cargo bed: walls, rails, liner, humps, sport bar ----
    for sx in (1, -1):
        add(make_box(f'BedWall{sx}', (0.105, 1.64, 0.265), (sx * 0.945, 1.620, 1.072),
                     M['Paint'], bevel_w=0.022, smooth=60))
        add(make_box(f'BedRail{sx}', (0.135, 1.66, 0.030), (sx * 0.945, 1.620, 1.215),
                     M['DarkTrim'], bevel_w=0.010, smooth=60))
        add(make_box(f'BedHump{sx}', (0.17, 0.76, 0.185), (sx * 0.790, 1.500, 1.035),
                     M['BedLiner'], bevel_w=0.028, smooth=60))
        add(make_box(f'BedTie{sx}', (0.030, 0.075, 0.030),
                     (sx * 0.998, 1.200, 1.140), M['Chrome'], bevel_w=0.006,
                     smooth=60))
    add(make_box('BedFloor', (1.66, 1.56, 0.022), (0.0, 1.600, 0.952), M['BedLiner']))
    add(make_box('BedFront', (1.79, 0.070, 0.265), (0.0, 0.845, 1.072), M['Paint'],
                 bevel_w=0.018, smooth=60))
    # sport bar behind the cab
    for sx in (1, -1):
        add(beam_between(f'SportVert{sx}', (sx * 0.78, 1.02, 1.190),
                         (sx * 0.76, 1.06, 1.680), 0.065, 0.065, M['DarkTrim'],
                         bevel_w=0.014, smooth=60))
        add(beam_between(f'SportBrace{sx}', (sx * 0.76, 1.06, 1.630),
                         (sx * 0.78, 1.48, 1.200), 0.055, 0.055, M['DarkTrim'],
                         bevel_w=0.012, smooth=60))
        add(make_box(f'SportFoot{sx}', (0.10, 0.14, 0.045), (sx * 0.78, 1.14, 1.215),
                     M['DarkTrim'], bevel_w=0.012, smooth=60))
    add(beam_between('SportTop', (-0.81, 1.06, 1.680), (0.81, 1.06, 1.680), 0.065, 0.065,
                     M['DarkTrim'], bevel_w=0.014, smooth=60))
    add(make_box('SportLamp', (0.30, 0.035, 0.045), (0.0, 1.022, 1.680),
                 M['HighMount'], bevel_w=0.010, smooth=60))

    # ---- tailgate, vertical lamps, step bumper, hitch, exhaust ----
    add(make_box('Tailgate', (1.79, 0.075, 0.265), (0.0, 2.435, 1.072), M['Paint'],
                 bevel_w=0.020, smooth=60))
    add(make_box('TailgateCap', (1.81, 0.100, 0.030), (0.0, 2.435, 1.215),
                 M['DarkTrim'], bevel_w=0.010, smooth=60))
    add(make_box('TailgateHandle', (0.40, 0.035, 0.045), (0.0, 2.478, 1.115),
                 M['DarkTrim'], bevel_w=0.010, smooth=60))
    add(make_box('TailgateApplique', (1.10, 0.020, 0.072), (0.0, 2.472, 1.040),
                 M['DarkTrim'], bevel_w=0.008, smooth=60))
    add(make_box('TailgateStrip', (1.00, 0.010, 0.014), (0.0, 2.484, 1.040),
                 M['Chrome'], bevel_w=0.004, smooth=60))
    add(make_cyl('TailgateBadge', 0.034, 0.014, (0.0, 2.487, 1.040), M['Chrome'],
                 axis='Y', verts=18, smooth=55))
    add(make_cyl('TailgateBadgeCore', 0.022, 0.008, (0.0, 2.496, 1.040),
                 M['DarkTrim'], axis='Y', verts=14, smooth=55))
    for sx in (1, -1):
        add(make_box(f'TailFrame{sx}', (0.115, 0.045, 0.30), (sx * 0.935, 2.452, 1.030),
                     M['DarkTrim'], bevel_w=0.014, smooth=60))
        add(make_box(f'TailLens{sx}', (0.075, 0.030, 0.20), (sx * 0.935, 2.478, 1.055),
                     M['Taillight'], bevel_w=0.010, smooth=60))
        add(make_box(f'ReverseLamp{sx}', (0.070, 0.030, 0.055), (sx * 0.935, 2.478, 0.925),
                     M['ReverseLight'], bevel_w=0.008, smooth=60))
        add(make_box(f'RearReflector{sx}', (0.12, 0.026, 0.035), (sx * 0.66, 2.588, 0.560),
                     M['Amber'], bevel_w=0.006, smooth=60))
    add(make_box('RearBumper', (1.96, 0.17, 0.165), (0.0, 2.500, 0.630), M['DarkTrim'],
                 bevel_w=0.028, smooth=60))
    for sx in (1, -1):
        add(make_box(f'StepPad{sx}', (0.44, 0.125, 0.020), (sx * 0.56, 2.500, 0.718),
                     M['Chrome'], bevel_w=0.006, smooth=60))
        add(make_box(f'BumperEndR{sx}', (0.10, 0.20, 0.18), (sx * 0.945, 2.475, 0.630),
                     M['DarkTrim'], bevel_w=0.022, smooth=60))
    add(make_box('HitchReceiver', (0.095, 0.18, 0.095), (0.0, 2.565, 0.500),
                 M['DarkTrim'], bevel_w=0.014, smooth=60))
    add(make_box('HitchMount', (0.065, 0.060, 0.130), (0.0, 2.620, 0.560),
                 M['DarkTrim'], bevel_w=0.010, smooth=60))
    add(make_cyl('HitchPin', 0.026, 0.110, (0.0, 2.635, 0.600), M['Chrome'],
                 axis='X', verts=10, smooth=55))
    _exhaust(M, add, 'Exhaust', -0.62, 2.535, 0.460, r=0.040, depth=0.19, verts=16)
    add(gh.patch('HighMount', 0.498, 0.534, 2, -1.0, 1.0, 8, M['HighMount'],
                 offset=0.010, thickness=0.006))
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
    DETAIL_BUILDERS[name](M, body_empty, body, cfg)
    fl.build_interior(M, body_empty, cfg['cockpit'])
    return body_empty
