"""Build the HORIZON DRIVE launch fleet GLBs from Blender.

Usage (Blender 4.2+ / 5.x, headless):

    blender -b -P tools/blender/build_fleet.py -- [out_dir] [--only gt,hatch]
            [--render preview_dir]

Outputs one GLB per vehicle (`hatch.glb`, `gt.glb`, `muscle.glb`, `trail.glb`)
plus `car.glb` (byte-identical copy of `gt.glb`, the traffic/hero coupe URL).
Export contract consumed by `src/vehicle/car-model.ts`:
  +Z forward, +Y up, origin on the ground under the car centre.
  Nodes: Body (children: Body_<Material> meshes, Interior ->
         SteerWheel_Mesh + Steer_Wheel empty, DriverEye empty),
         Wheel_FL, Wheel_FR, Wheel_RL, Wheel_RR.
"""
import math
import os
import shutil
import sys
import time

import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import car_lib  # noqa: E402
import fleet_cars  # noqa: E402
import fleet_lib as fl  # noqa: E402

# Spec cockpit field of view (three.js vertical FOV, degrees).
COCKPIT_FOV = {'hatch': 68.0, 'gt': 68.0, 'muscle': 66.0, 'trail': 68.0}
# Spec hood anchors, three.js coords [x, up, forward].
HOOD_OFFSET = {
    'hatch': (0.0, 1.16, 0.72),
    'gt': (0.0, 1.24, 0.82),
    'muscle': (0.0, 1.30, 0.90),
    'trail': (0.0, 1.62, 0.95),
}
# Preview-only paint swatches (linear RGB) approximating the in-game garage
# palette; the GLB keeps the neutral studio paint and the game recolours it.
PREVIEW_PAINT = {
    'gt': (0.55, 0.007, 0.014),
    'hatch': (0.69, 0.72, 0.76),
    'muscle': (0.69, 0.35, 0.012),
    'trail': (0.010, 0.070, 0.048),
}


def parse_args():
    argv = sys.argv
    rest = argv[argv.index('--') + 1:] if '--' in argv else []
    out_dir = os.path.abspath('public/models')
    only = None
    render_dir = None
    i = 0
    while i < len(rest):
        a = rest[i]
        if a == '--only' and i + 1 < len(rest):
            only = [s.strip() for s in rest[i + 1].split(',') if s.strip()]
            i += 2
        elif a == '--render' and i + 1 < len(rest):
            render_dir = os.path.abspath(rest[i + 1])
            i += 2
        else:
            out_dir = os.path.abspath(a)
            i += 1
    return out_dir, only, render_dir


def main():
    out_dir, only, render_dir = parse_args()
    os.makedirs(out_dir, exist_ok=True)
    names = only or ['gt', 'hatch', 'muscle', 'trail']
    for name in names:
        t0 = time.time()
        car_lib.reset_scene()
        M = fl.make_fleet_materials()
        body_empty = fleet_cars.build_vehicle(name, M)
        out = os.path.join(out_dir, f'{name}.glb')
        fl.finalize_vehicle(out, body_empty)
        if name == 'gt':
            shutil.copyfile(out, os.path.join(out_dir, 'car.glb'))
        kb = os.path.getsize(out) / 1024.0
        print(f'[fleet] {name}: {out} ({kb:.0f} KB, {time.time() - t0:.1f}s)')
        if render_dir:
            os.makedirs(render_dir, exist_ok=True)
            render_previews(name, render_dir)
    print('[fleet] done')


# ----------------------------------------------------------------------------
# preview renders (outside the GLB export contract)
# ----------------------------------------------------------------------------

def set_interior_visible(visible):
    root = bpy.data.objects.get('Interior')
    if root is None:
        return
    root.hide_render = not visible
    for ob in root.children_recursive:
        ob.hide_render = not visible


def _hide_exterior():
    """Game driver view draws only the Interior / Steer_Wheel subtrees, so
    hide every mesh outside them (shell, canopy, glass, detail parts, wheels)
    while keeping the studio floor as the outside ground."""
    hidden = []
    root = bpy.data.objects.get('Interior')
    keep = set()
    if root is not None:
        keep.add(root)
        keep.update(root.children_recursive)
    for ob in bpy.context.scene.objects:
        if ob.type != 'MESH' or ob.name == 'StudioFloor':
            continue
        if ob not in keep and not ob.hide_render:
            ob.hide_render = True
            hidden.append(ob)
    return hidden


def _add_area(name, loc, energy, size, color, target):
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


def render_previews(name, render_dir):
    """Exterior 3/4 front, 3/4 rear, side, hood and driver-eye cockpit."""
    cfg = fleet_cars.VEHICLES[name]
    stations = cfg['stations']
    length = stations[-1][0] - stations[0][0]
    width = 2.0 * max(s[1] for s in stations)
    top = max(s[3] for s in cfg['canopy'])
    tz = 0.40 * top + 0.14                       # studio aim height
    rad = 1.72 * length + 0.9 * (width - 1.9) + 0.75 * max(0.0, top - 1.3)

    set_interior_visible(False)
    cam = car_lib.setup_studio()
    paint = bpy.data.materials.get('Paint')
    if paint and paint.use_nodes:
        pb = next((n for n in paint.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        if pb is not None:
            pb.inputs['Base Color'].default_value = (*PREVIEW_PAINT[name], 1.0)
    tgt = bpy.data.objects.get('StudioTarget')
    if tgt is not None:
        tgt.location = (0.0, 0.0, tz)
    cam.data.lens = 52

    shots = (
        ('front', (0.60 * rad, -0.77 * rad, tz + 0.175 * rad), 52, 20),
        ('rear', (-0.60 * rad, 0.77 * rad, tz + 0.195 * rad), 52, 20),
        ('side', (1.72 * length + 0.35, 0.02, tz + 0.72), 52, 20),
    )
    for tag, loc, lens, samples in shots:
        car_lib.render_shot(os.path.join(render_dir, f'{name}_{tag}.png'),
                            cam_loc=loc, lens=lens, res=(720, 405), samples=samples)

    # ---- hood camera: matches rigHood forward reach, lifted clear of the
    # painted bonnet so the preview shows the bonnet surface, not its inside
    hx, hup, hfwd = HOOD_OFFSET[name]
    hood_y = -(hfwd + 0.10)
    ride = {'hatch': 0.58, 'gt': 0.62, 'muscle': 0.60, 'trail': 0.76}[name]
    hood_up = max(0.4, min(1.5, hup - 0.52 - max(0.0, ride - 0.62) * 0.25))
    cam_z = max(hood_up, cfg['canopy'][0][2]) + 0.24
    cd = bpy.data.cameras.new('HoodCam')
    cd.sensor_fit = 'VERTICAL'
    cd.angle = math.radians(66.0)
    cd.clip_start = 0.05
    cd.clip_end = 300.0
    hcam = bpy.data.objects.new('HoodCam', cd)
    bpy.context.scene.collection.objects.link(hcam)
    hcam.location = (hx, hood_y, cam_z)
    htgt = bpy.data.objects.new('HoodTarget', None)
    bpy.context.scene.collection.objects.link(htgt)
    htgt.location = (hx, hood_y - 12.0, tz - 0.10)
    con = hcam.constraints.new('TRACK_TO')
    con.target = htgt
    con.track_axis = 'TRACK_NEGATIVE_Z'
    con.up_axis = 'UP_Y'
    sc = bpy.context.scene
    sc.camera = hcam
    sc.render.resolution_x, sc.render.resolution_y = 720, 405
    sc.cycles.samples = 20
    sc.render.filepath = os.path.join(render_dir, f'{name}_hood.png')
    bpy.ops.render.render(write_still=True)

    # ---- driver-eye cockpit: hide exterior meshes like the game's driver
    # view, keep the interior + steering wheel, daylight world + cabin fill.
    hidden = _hide_exterior()
    set_interior_visible(True)
    bg = sc.world.node_tree.nodes.get('Background') if sc.world else None
    if bg is not None:
        bg.inputs[0].default_value = (0.50, 0.64, 0.86, 1.0)
        bg.inputs[1].default_value = 0.42
    # studio lights are outside the car shell; dim them a little so the
    # dashboard reads through reflections instead of blowing out
    for nm, factor in (('StudioKey', 0.45), ('StudioFill', 0.30), ('StudioRim', 0.45)):
        ob = bpy.data.objects.get(nm)
        if ob is not None and ob.type == 'LIGHT':
            ob.data.energy *= factor

    eye = bpy.data.objects.get('DriverEye')
    ex, ey, ez = eye.location.x, eye.location.y, eye.location.z
    ccd = bpy.data.cameras.new('CockpitCam')
    ccd.sensor_fit = 'VERTICAL'
    ccd.angle = math.radians(COCKPIT_FOV[name])
    ccd.clip_start = 0.05
    ccd.clip_end = 300.0
    ccam = bpy.data.objects.new('CockpitCam', ccd)
    sc.collection.objects.link(ccam)
    ccam.location = (ex, ey, ez)
    ctgt = bpy.data.objects.new('CockpitTarget', None)
    sc.collection.objects.link(ctgt)
    ctgt.location = (ex, ey - 10.0, ez - 10.0 * math.tan(math.radians(2.0)))
    con = ccam.constraints.new('TRACK_TO')
    con.target = ctgt
    con.track_axis = 'TRACK_NEGATIVE_Z'
    con.up_axis = 'UP_Y'
    sc.camera = ccam

    # soft cabin fill: sky through the windscreen + roof bounce + instrument
    # wash so dials and console read without flattening the shadows
    _add_area('CockpitSky', (ex, ey - 0.85, ez + 0.52), 14.0, 0.85,
              (0.92, 0.96, 1.0), (ex, ey - 0.55, ez - 0.28))
    _add_area('CockpitFill', (ex - 0.55, ey + 0.18, ez + 0.10), 2.4, 0.70,
              (1.0, 0.95, 0.90), (ex, ey - 0.55, ez - 0.26))
    _add_area('CockpitWash', (ex, ey - 0.18, ez + 0.16), 1.2, 0.55,
              (1.0, 0.93, 0.86), (ex, ey - 1.0, ez - 0.30))

    sc.render.resolution_x, sc.render.resolution_y = 720, 405
    sc.cycles.samples = 28
    sc.view_settings.exposure = -0.35
    sc.render.filepath = os.path.join(render_dir, f'{name}_cockpit.png')
    bpy.ops.render.render(write_still=True)
    sc.view_settings.exposure = 0.0

    # restore exterior visibility for any later work on this scene
    for ob in hidden:
        ob.hide_render = False


if __name__ == '__main__':
    main()
