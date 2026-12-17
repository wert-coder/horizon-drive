"""Build and export the HORIZON DRIVE hero car from Blender.

Usage (Blender 4.2+ / 5.x, headless or with the UI open):

    blender -b -P tools/blender/build_car.py -- public/models/car.glb

The script wipes the current scene (it does not reload factory settings), then
builds the body, greenhouse, wheels, brakes and aero kit from `car_lib.py`,
collapses the body into one mesh per material, and writes a GLB.

Export contract consumed by `src/vehicle/car-model.ts`:
  +Z forward, +Y up, origin on the ground under the car centre.
  Nodes: Body, Wheel_FL, Wheel_FR, Wheel_RL, Wheel_RR.
  Materials: Paint, Glass, Trim, Carbon, Chrome, Tire, Rim, RimDark,
             Headlight, Taillight, ReverseLight, BoostGlow, Caliper,
             BrakeDisc, Amber, Interior, Plate.
"""
import os
import sys

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import car_lib  # noqa: E402


def main() -> None:
    argv = sys.argv
    out = "public/models/car.glb"
    if "--" in argv:
        rest = argv[argv.index("--") + 1:]
        if rest:
            out = rest[0]
    out = os.path.abspath(out)
    os.makedirs(os.path.dirname(out), exist_ok=True)

    car_lib.reset_scene()
    M = car_lib.make_materials()

    body, wells = car_lib.build_body(M)
    body_empty = bpy.data.objects.new("Body", None)
    bpy.context.scene.collection.objects.link(body_empty)
    for ob in [body] + wells:
        ob.parent = body_empty

    car_lib.build_wheels(M)
    car_lib.build_calipers(M, body_empty)
    car_lib.build_canopy(M, body_empty)
    car_lib.build_details(M, body_empty, body)

    car_lib.join_by_material(body_empty)
    car_lib.export_car(out)
    print("HORIZON DRIVE car written to", out)


if __name__ == "__main__":
    main()
