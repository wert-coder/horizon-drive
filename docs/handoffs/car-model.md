# Hero car — Blender build & GLB contract

Wave 3 replaces the boxy procedural stand-in with a hand-built sports coupe
modelled in Blender and exported to `public/models/car.glb`.

## Reproduce

```sh
blender -b -P tools/blender/build_car.py -- public/models/car.glb
```

`tools/blender/car_lib.py` is the build library (no external assets, no
textures): lofted body stations, boolean wheel arches, greenhouse, twin
five-spoke forged wheels, brakes, and the aero/detail kit. `build_car.py`
assembles it, collapses the body to one mesh per material and exports.

## Contract (`src/vehicle/car-model.ts`)

- Orientation: **+Z forward, +Y up**, origin on the ground under the car centre.
- Nodes: `Body`, `Wheel_FL`, `Wheel_FR`, `Wheel_RL`, `Wheel_RR`.
  Wheel origins sit at the wheel centres, so three.js can spin them on `.x`.
- Materials: `Paint`, `Glass`, `Trim`, `Carbon`, `Chrome`, `Tire`, `Rim`,
  `RimDark`, `Headlight`, `Taillight`, `ReverseLight`, `BoostGlow`,
  `Caliper`, `BrakeDisc`, `Amber`, `Interior`, `Plate`.
- Emissive materials use `KHR_materials_emissive_strength`; paint/glass use
  `KHR_materials_clearcoat`. The loader tunes glass and paint for the scene
  IBL and clones the mutable materials per instance.

## Dimensions

| | |
| --- | --- |
| Length | 4.69 m |
| Width | 2.03 m (mirrors 2.15 m) |
| Height | 1.27 m |
| Wheelbase | 2.70 m |
| Track | 1.71 m |
| Wheels | r 0.360 m, 0.285 F / 0.315 R |
| Draw calls | 12 body meshes + 4 wheel meshes |

## Look

- Deep candy paint with clearcoat; dark glass canopy with a painted roof;
  carbon splitter, skirts, diffuser and swan-neck wing.
- Surface-mounted headlight units (dark housing + LED blades + amber
  repeater), full-width tail bar, reverse bar, quad exhausts with boost glow,
  brake discs and red calipers behind the spokes.
- Details are ray-cast onto the body surface so nothing floats: hood and door
  shutlines, fender vents, quarter vents, mirrors, plate recess.

## Notes

- Body parts are joined per material before export; geometry is shared by all
  instances (player + traffic) and disposed once by the template owner.
- Blender front is `-Y`; the glTF exporter maps it to `+Z`.
- The scene is wiped with `reset_scene()` rather than factory-reset so the
  live Blender session and MCP add-on stay alive.
