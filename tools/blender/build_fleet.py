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


def set_interior_visible(visible):
    root = bpy.data.objects.get('Interior')
    if root is None:
        return
    root.hide_render = not visible
    for ob in root.children_recursive:
        ob.hide_render = not visible


def render_previews(name, render_dir):
    """Exterior 3/4 shot + driver-eye cockpit shot (16:9)."""
    cfg = fleet_cars.VEHICLES[name]
    set_interior_visible(False)
    car_lib.setup_studio()
    cam_loc = (4.9, -6.3, 2.0) if cfg['front_axle_y'] > -1.4 else (5.6, -7.0, 2.3)
    if name == 'trail':
        cam_loc = (5.8, -7.2, 2.6)
    car_lib.render_shot(os.path.join(render_dir, f'{name}.png'),
                        cam_loc=cam_loc, res=(720, 405), samples=16)

    # driver-eye cockpit preview: hide Glass, reveal Interior, camera at eye
    hidden = []
    for nm in ('Body_Glass', 'GlassCanopy'):
        ob = bpy.data.objects.get(nm)
        if ob is not None:
            ob.hide_render = True
            hidden.append(ob)
    set_interior_visible(True)
    eye = bpy.data.objects.get('DriverEye')
    sc = bpy.context.scene
    cd = bpy.data.cameras.new('CockpitCam')
    cd.sensor_fit = 'VERTICAL'
    cd.angle = math.radians(66.0 if name == 'muscle' else 68.0)
    cd.clip_start = 0.05
    cd.clip_end = 200.0
    cam = bpy.data.objects.new('CockpitCam', cd)
    sc.collection.objects.link(cam)
    cam.location = tuple(eye.location)
    ex = eye.location.x
    tgt = bpy.data.objects.new('CockpitTarget', None)
    sc.collection.objects.link(tgt)
    tgt.location = (ex, eye.location.y - 10.0, eye.location.z - 10.0 * math.tan(math.radians(2.0)))
    con = cam.constraints.new('TRACK_TO')
    con.target = tgt
    con.track_axis = 'TRACK_NEGATIVE_Z'
    con.up_axis = 'UP_Y'
    sc.camera = cam
    sc.render.resolution_x, sc.render.resolution_y = 720, 405
    sc.cycles.samples = 16
    # Neutralise the studio paint for the cockpit shot: its red bounce floods
    # the cabin and is not representative of the in-game daylight cockpit.
    paint = bpy.data.materials.get('Paint')
    paint_bsdf = None
    paint_old = None
    if paint and paint.use_nodes:
        paint_bsdf = next((n for n in paint.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        if paint_bsdf is not None:
            paint_old = tuple(paint_bsdf.inputs['Base Color'].default_value)
            paint_bsdf.inputs['Base Color'].default_value = (0.20, 0.21, 0.23, 1.0)
    # Soften the dark studio world and add cabin fill lights so cockpit
    # materials read in the preview (the enclosed cabin gets no studio key).
    bg = sc.world.node_tree.nodes.get('Background') if sc.world else None
    if bg:
        bg.inputs[0].default_value = (0.46, 0.58, 0.78, 1.0)
        bg.inputs[1].default_value = 1.1
    for nm, loc, energy, size, tgt in (
        ('CockpitKey', (ex + 0.18, eye.location.y - 0.42, eye.location.z + 0.02), 9.0, 0.7,
         (ex, eye.location.y - 0.55, eye.location.z - 0.24)),
        ('CockpitFill', (ex - 0.25, eye.location.y + 0.16, eye.location.z + 0.04), 3.0, 0.5,
         (ex, eye.location.y - 0.45, eye.location.z - 0.18)),
        ('CockpitDash', (ex, eye.location.y - 0.22, eye.location.z + 0.12), 2.5, 0.5,
         (ex, eye.location.y - 0.9, eye.location.z - 0.25)),
    ):
        ld = bpy.data.lights.new(nm, 'AREA')
        ld.energy = energy
        ld.size = size
        ld.color = (1.0, 0.94, 0.88)
        lob = bpy.data.objects.new(nm, ld)
        sc.collection.objects.link(lob)
        lob.location = loc
        d = Vector(tgt) - Vector(loc)
        lob.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    sc.render.filepath = os.path.join(render_dir, f'{name}_cockpit.png')
    bpy.ops.render.render(write_still=True)
    # restore glass/paint for any later work on this scene
    for ob in hidden:
        ob.hide_render = False
    if paint_bsdf is not None and paint_old is not None:
        paint_bsdf.inputs['Base Color'].default_value = paint_old


if __name__ == '__main__':
    main()
