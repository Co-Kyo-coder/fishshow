"""Standalone Blender 5.1 study of the earlier indoor set.

The island stage used by the app is built with bake.mjs.

blender -b --factory-startup -P scripts/studio/stage.py -- day dusk
Append --save to keep an editable .blend of each set in release/.
"""
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
PI = math.pi


def rgb(code):
    def linear(n):
        v = n / 255
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
    return tuple(linear(x) for x in bytes.fromhex(code))


def surface(name, color, metal=0, roughness=0.42, glow=0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.diffuse_color = (*rgb(color), 1)
    inputs = mat.node_tree.nodes.get('Principled BSDF').inputs
    inputs['Base Color'].default_value = mat.diffuse_color
    inputs['Roughness'].default_value = roughness
    inputs['Metallic'].default_value = metal
    if glow:
        inputs['Emission Color'].default_value = mat.diffuse_color
        inputs['Emission Strength'].default_value = glow
    return mat


def finish(name, mat, bevel):
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    if bevel:
        edge = obj.modifiers.new('Edge', 'BEVEL')
        edge.width = bevel
        edge.segments = 3
        edge.harden_normals = True
        obj.modifiers.new('Normals', 'WEIGHTED_NORMAL')
    return obj


def box(name, pos, size, mat, bevel=0.015):
    bpy.ops.mesh.primitive_cube_add(size=1, location=pos)
    for vertex in bpy.context.object.data.vertices:
        for i in range(3):
            vertex.co[i] *= size[i]
    return finish(name, mat, bevel)


def drum(name, pos, radius, height, mat, bevel=0.009, sides=80):
    bpy.ops.mesh.primitive_cylinder_add(vertices=sides, radius=radius,
                                      depth=height, location=pos)
    return finish(name, mat, bevel)


def light(name, point, target, color, power, size):
    bpy.ops.object.light_add(type='AREA', location=point)
    obj = bpy.context.object
    obj.name = name
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat('-Z', 'Y').to_euler()
    obj.data.energy = power
    obj.data.color = rgb(color)
    obj.data.shape = 'DISK'
    obj.data.size = size


def setup(dusk, draft):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 4 if draft else 36
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 4
    scene.cycles.sample_clamp_indirect = 4
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    # Render a 2px grid without the soft reconstruction filter.
    scene.render.resolution_percentage = 50
    scene.cycles.pixel_filter_type = 'BOX'
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.look = 'AgX - Medium High Contrast'
    # 100 world centimetres per 100 image pixels on the Y=0 screen plane.
    bpy.ops.object.camera_add(location=(0, -10, 2.68), rotation=(PI/2, 0, 0))
    cam = scene.camera = bpy.context.object
    cam.name = 'FishShow 16x9'
    cam.data.lens = 1000 * cam.data.sensor_width / 1280
    cam.data.clip_end = 500
    world = scene.world = bpy.data.worlds.new('Sea light')
    world.use_nodes = True
    bg = world.node_tree.nodes['Background'].inputs
    bg[0].default_value = (*rgb('c1abef' if dusk else 'c2e9ff'), 1)
    bg[1].default_value = 0.22 if dusk else 0.5
    bpy.ops.object.light_add(type='SUN', rotation=(0.32, -0.97, -0.22))
    sun = bpy.context.object.data
    sun.angle = 0.11
    sun.color = rgb('ffab69' if dusk else 'fff1dc')
    sun.energy = 1.4 if dusk else 2.5
    light('Softbox', (-1, -3.6, 5.8), (0, 0, 0), 'ffe7d5', 270 if dusk else 460, 5)
    for sign in (-1, 1):
        light('Window', (sign*6.7, 1, 4), (sign*4, -1, 0),
              'ff974f' if dusk else 'a0ecff', 380 if dusk else 470, 3.5)
        light('Key', (sign*3.8, -2.4, 4.2), (sign*3.8, -1.4, 0),
              'ffddad', 220 if dusk else 270, 1.8)
    return scene


def studio(dusk):
    navy = surface('Marine lacquer', '132940', 0.48, 0.24)
    teal = surface('Sea green enamel', '137686', 0.35, 0.25)
    rubber = surface('Gasket', '0c1825', 0.15)
    brass = surface('Brass', 'ffac3e', 0.65, 0.27)
    shell = surface('Porcelain', 'fff1d6', 0.12, 0.29)
    white = surface('Key lights', 'ffde98', glow=5)
    led = surface('Guide lights', '39f7fa', glow=3.6)
    timber = surface('Teak rails', 'b65729', 0.08, 0.31)
    deck = [surface('Deck', code, 0.12, 0.32) for code in
            ['b36337', 'be7041', 'c17543', 'ad5a30', 'c07648']]
    box('Canopy', (0, 0.36, 6.4), (15, 0.98, 0.5), navy)
    box('Valance', (0, 0.02, 6.245), (14, 0.24, 0.19), timber)
    box('Cove', (0, -0.10, 6.18), (14, 0.03, 0.023), white)
    box('Deck substrate', (0, -1.8, -0.14), (15, 8, 0.15), rubber)
    for i in range(-18, 19):
        box('Plank', (i*0.38, -1.8, -0.04), (0.377, 8, 0.08), deck[i % 5], 0.005)
    # Suspended LED wall. The inset is filled at runtime by the live source.
    video = surface('LED wall', '10364b', roughness=0.58, glow=0.75)
    for width, height, y, depth, mat, bevel in [
        (10.45, 6.04, 0.26, 0.40, navy, 0.11),
        (10.36, 5.95, 0.074, 0.12, brass, 0.05),
        (10.31, 5.90, 0.047, 0.10, navy, 0.038),
        (10.14, 5.73, 0.016, 0.04, rubber, 0.012),
        (10.081, 5.671, 0.008, 0.016, video, 0),
    ]:
        box('Display', (0, y, 3.185), (width, depth, height), mat, bevel)
    box('Bridge', (0, 0.07, 0.10), (10.5, 0.69, 0.20), navy, 0.06)
    box('Footlight', (0, -0.274, 0.11), (10.24, 0.018, 0.026), led)
    for sign in (-1, 1):
        x = sign * 5.115
        for z in [0.86, 5.51]:
            box('Status strip', (x, -0.007, z), (0.033, 0.016, 0.92), led)
        # Wraparound window reveals and laminated beams.
        x = sign * 6.14
        for z, h, mat in [(0.53, 1.14, teal), (1.09, 0.08, brass), (1.18, 0.12, timber),
                          (5.66, 0.13, brass), (5.96, 0.55, navy), (5.7, 0.034, white)]:
            box('Window', (x, 0.85, z), (2.3, 0.43, h), mat)
        for z in [0.15, 0.95]:
            box('Panelling', (x, 0.622, z), (2.2, 0.043, 0.036), brass)
        for i in range(17):
            box('Slat', (sign*(5.3+i*0.12), 0.62, 0.56), (0.055, 0.05, 0.68), navy)
        box('Post', (sign*6.84, 0.36, 3), (0.52, 0.47, 6.3), timber)
        box('Trim', (sign*6.57, 0.36, 3), (0.04, 0.47, 6.3), brass)
        box('Running light', (sign*6.54, 0.38, 3), (0.02, 0.071, 5.4), white)
        # Pivoted studio spots hanging from the soffit.
        at = Vector((sign*5.35, -0.51, 5.5))
        drum('Suspension', at + Vector((0, 0, .49)), .038, .80, navy)
        axis = Vector((-sign*.51, -.26, -.82)).normalized()
        for distance, rad, h, mat in [
            (0, .208, .38, navy), (-.15, .216, .05, teal),
            (.16, .221, .05, brass), (.234, .206, .092, rubber),
            (.282, .175, .02, white)
        ]:
            lamp = drum('Fresnel', at + axis*distance, rad, h, mat, sides=16)
            lamp.rotation_euler = axis.to_track_quat('Z', 'Y').to_euler()
        # Stacked speaker cabinets at the edges of the screen.
        sx = sign*5.37
        box('Cabinet', (sx, -0.31, 0.51), (0.51, 0.62, 1.02), navy, 0.058)
        for z in [0.30, 0.74]:
            for y, r, mat in [(-0.621, 0.193, brass), (-0.646, 0.177, rubber),
                              (-0.674, 0.085, teal)]:
                drum('Driver', (sx, y, z), r, 0.04, mat, sides=24).rotation_euler.x = PI/2
    # The on-camera floor mark is (-3.7145, -1.5, 0.453) = image (203,622).
    px, py = -3.7145, -1.50
    for z, height, radius, mat in [
        (0.045, 0.09, 0.97, navy), (0.103, 0.028, 0.944, brass),
        (0.20, 0.17, 0.9, teal), (0.28, 0.052, 0.91, led),
        (0.35, 0.093, 0.94, navy), (0.403, 0.036, 0.932, brass),
        (0.428, 0.021, 0.90, shell), (0.439, 0.027, 0.80, teal),
        (0.451, 0.007, 0.72, led), (0.452, 0.008, 0.695, surface('Stage', '2e6583'))
    ]:
        drum('Host podium', (px, py, z), radius, height, mat)
    # All hosts share a fixed footprint. Only the contact shadows of these
    # stand-ins are baked. The visible voxel rig is animated at playback.
    for x, z, dims in [(-.058, .53, (.095,.135,.15)), (.058, .53, (.095,.135,.15)),
                       (0, .73, (.20,.16,.24)), (0, 1.04, (.41,.37,.41))]:
        proxy = box('Shadow proxy', (px+x, py, z), dims, navy)
        proxy.visible_camera = proxy.visible_glossy = False
    # Recessed studio nameplate in the lower bezel.
    box('Tally bezel', (0, -0.026, 0.265), (1.45, 0.09, 0.167), navy, 0.04)
    box('Tally', (-0.548, -0.078, 0.265), (0.13, 0.02, 0.072),
        surface('Tally lamp', 'ff3221', glow=3), 0.009)


def bake(theme, args):
    draft = '--draft' in args
    dusk = theme == 'dusk'
    scene = setup(dusk, draft)
    studio(dusk)
    if '--interior' not in args:
        import bay
        bay.build(dusk)
    dest = ROOT / 'src-tauri/target/studio-art/blender'
    dest.mkdir(parents=True, exist_ok=True)
    scene.render.filepath = str(dest / ('stage-' + theme + '.png'))
    if '--save' in args:
        path = ROOT / 'release' / ('FishShow-' + theme + '.blend')
        path.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(path), compress=True)
    bpy.ops.render.render(write_still=True)


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else []
    for theme in [s for s in args if s in ('day', 'dusk')] or ['day', 'dusk']:
        bake(theme, args)
