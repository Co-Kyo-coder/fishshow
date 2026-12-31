"""The two views through the studio windows. Z up, camera facing +Y."""
from math import cos, pi, sin, tau
from random import Random

import bpy
from mathutils import Color


def rgb(hex_color):
    return tuple(Color(tuple(c / 255 for c in bytes.fromhex(hex_color))).from_srgb_to_scene_linear()) + (1,)


def paint(name, color, glow=0.35):
    material = bpy.data.materials.new("Bay · " + name)
    material.use_nodes = True
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = rgb(color)
    shader.inputs["Roughness"].default_value = 0.83
    shader.inputs["Emission Color"].default_value = rgb(color)
    shader.inputs["Emission Strength"].default_value = glow
    return material


def mesh(name, material, vertices, faces):
    data = bpy.data.meshes.new(name)
    data.from_pydata(vertices, [], faces)
    data.materials.append(material)
    data.update()
    obj = bpy.data.objects.new("Bay · " + name, data)
    bpy.context.collection.objects.link(obj)
    return obj


def tiers(name, material, x, y, levels, aspect=1, sides=10):
    """A stack of elliptical rings, specified as (height, radius) pairs."""
    vertices = [(x + r * cos(tau * i / sides), y + r * aspect * sin(tau * i / sides), z)
                for z, r in levels for i in range(sides)]
    faces = [tuple(reversed(range(sides))), tuple(range(len(vertices) - sides, len(vertices)))]
    for row in range(len(levels) - 1):
        for i in range(sides):
            a, b = row * sides + i, row * sides + (i + 1) % sides
            faces.append((a, b, b + sides, a + sides))
    return mesh(name, material, vertices, faces)


def at(u, v, depth):
    """Place distant details from the 1280 × 720 composition guide."""
    return ((u - 640) * depth / 1000, depth - 10, 2.68 + (360 - v) * depth / 1000)


def horizon(dusk):
    # The sea runs from 12 m to 340 m on Z=0. Continue its colour over the
    # final few pixels to the horizon and under the window sill.
    colors = (("302960", "654189", "CC678B", "FF9260", "FFD683", "995783", "545494", "284677")
              if dusk else
              ("2565CF", "359FFF", "6AD9FF", "B5EEFF", "FFF3BE", "187AAA", "079CC3", "33DABD"))
    bands = [(v, 350) for v in (-100, 100, 220, 312, 360, 360)]
    bands.extend((360 + 2680 / d, d) for d in (350, 86, 22))
    bands.append((510, 22))
    vertices = [at(u, v, depth) for v, depth in bands for u in (-130, 1410)]
    faces = [(i, i + 2, i + 3, i + 1) for i in range(0, len(vertices) - 2, 2) if i != 8]
    material = bpy.data.materials.new("Bay · Sky and sea")
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    color = nodes.new("ShaderNodeVertexColor")
    color.layer_name = "Horizon"
    emit = nodes.new("ShaderNodeEmission")
    emit.inputs["Strength"].default_value = 1.3 if dusk else 1.7
    links.new(color.outputs["Color"], emit.inputs["Color"])
    links.new(emit.outputs[0], nodes.get("Material Output").inputs["Surface"])
    obj = mesh("Sea to sky", material, vertices, faces)
    obj.visible_shadow = obj.visible_diffuse = False
    gradient = obj.data.color_attributes.new(name="Horizon", type='FLOAT_COLOR', domain='POINT')
    for index, value in enumerate(colors[:6] + colors[5:] + colors[-1:]):
        for side in range(2):
            gradient.data[2 * index + side].color = rgb(value)


def distance(dusk):
    sun = paint("Sun", "FFCA66" if dusk else "FFF9BB", 6)
    cx, cy = (1228, 304) if dusk else (1228, 263)
    mesh("Sun", sun, [at(cx + 27 * cos(tau * i / 24), cy - 27 * sin(tau * i / 24), 320)
                      for i in range(24)], [tuple(range(24))])

    cloud = paint("Sunlit cloud", "FFB590" if dusk else "FFFEF3", 1)
    for u, v, scale in [(21, 169, 1), (125, 219, .72), (1170, 197, .93), (1268, 141, .7)]:
        for dx, r in [(-30, 12), (-14, 21), (7, 31), (30, 17), (45, 8)]:
            x, y, z = at(u + dx * scale, v, 80)
            r *= .08 * scale
            tiers("Cumulus", cloud, x, y, [(z, r * .78), (z + r * .33, r),
                  (z + r * .79, r * .72), (z + r, r * .33)], .56, 8)

    ridge = paint("Hazy peaks", "81649C" if dusk else "6AC4DA", .65)
    hill = paint("Cliffs", "493C77" if dusk else "267D98", .55)
    peaks = [(-18, 314, 99), (56, 343, 60), (152, 308, 97),
             (1142, 304, 100), (1200, 340, 63), (1313, 317, 76)]
    cliffs = [(3, 341, 74), (109, 335, 77), (1146, 332, 78), (1289, 345, 66)]
    for layer, material, depth in [(peaks, ridge, 260), (cliffs, hill, 175)]:
        for u, v, width in layer:
            x, y, z = at(u, v, depth)
            w = width * depth / 1000
            tiers("Headland", material, x, y, [(-.2, w), (.71 * z, .31 * w), (z, .1 * w)], .38, 7)


def lighthouse(dusk):
    x, y = -34.5, 50
    stone = paint("Basalt", "364865")
    sand = paint("Shore", "FFC575")
    grass = paint("Meadow", "71B953")
    pine = paint("Pine", "146753")
    red = paint("Vermilion", "EE392B", .52)
    white = paint("Ivory", "FFF3D7", .56)
    navy = paint("Ironwork", "172945")
    beacon = paint("Beacon", "FFDB67", 7 if dusk else 3)
    tiers("Islet", stone, x, y, [(-.15, 4), (.35, 3.42)], .67)
    tiers("Beach", sand, x, y, [(.35, 3.42), (.56, 3.02)], .67)
    tiers("Grass", grass, x, y, [(.56, 3.02), (.71, 2.72)], .67)
    for dx, dy, height in [(-2.35, .5, 1.7), (-1.71, .35, 2.5), (1.81, .6, 1.8), (2.26, -.21, 1.2)]:
        for base in (.58, .58 + height * .33):
            tiers("Fir", pine, x + dx, y + dy, [(base, height * .27), (base + height * .68, .015)], 1, 6)

    tiers("Plinth", navy, x, y, [(.67, 1.15), (.99, 1.15)])
    for i, color in enumerate([white, red, white, red, white]):
        levels = [(.99 + k * 1.13, 1 - k * .07) for k in (i, i + 1)]
        tiers("Tower", color, x, y, levels)
    for z, radius in [(1, .97), (3.58, .83), (5.85, .69)]:
        tiers("Window", navy, x + .5 * radius, y - .86 * radius,
              [(z, .15), (z + (.91 if z == 1 else .45), .15)], 1, 8)
    tiers("Gallery", navy, x, y, [(6.64, .69), (6.93, 1.15), (7.11, 1.15)])
    tiers("Lantern", beacon, x, y, [(7.11, .66), (8.24, .66)])
    for i in range(6):
        angle = i * pi / 3
        tiers("Frame", navy, x + .69 * cos(angle), y + .69 * sin(angle),
              [(7.11, .055), (8.28, .055)], 1, 5)
    tiers("Eaves", navy, x, y, [(8.24, .98), (8.38, .98)])
    tiers("Roof", red, x, y, [(8.38, .98), (9.1, .11)])
    tiers("Finial", navy, x, y, [(9.09, .075), (9.53, .075)])


def sailboat():
    navy = paint("Keel", "153254")
    coral = paint("Pennant", "FA5035", .7)
    canvas = paint("Canvas", "FFF6D9", .95)
    x, y, _ = at(1204, 360, 42)
    tiers("Hull", navy, x, y, [(-.08, .87), (.31, 1.48)], .23)
    tiers("Gunwale", coral, x, y, [(.31, 1.48), (.4, 1.51)], .23)
    tiers("Mast", navy, x, y, [(.37, .045), (4.04, .045)], 1, 6)
    mesh("Flag", coral, [(x, y, 4.04), (x - .67, y, 3.91), (x, y, 3.77)], [(0, 1, 2)])
    for side, h, w in [(-1, 3.65, 1.28), (1, 3.12, 1.38)]:
        # Fold the sail along its belly to catch the light on both panels.
        vertices = [(x + side * dx, y + dy, z) for dx, dy, z in
                    [(.09, 0, h), (.09, 0, .58), (.47 * w, -.26, .52), (w, 0, .58)]]
        faces = [(0, 1, 2), (0, 2, 3)] if side > 0 else [(0, 2, 1), (0, 3, 2)]
        mesh("Sail", canvas, vertices, faces)


def ripples(dusk):
    sea = paint("Foam", "A588C3" if dusk else "A6F8FF", .92)
    gold = paint("Sun path", "FFA551" if dusk else "FFF7BE", 1.7)
    rng = Random(328)
    for center, count, color in [(65, 50, sea), (1215, 50, sea), (1228, 35, gold)]:
        vertices, faces = [], []
        for _ in range(count):
            v = rng.uniform(369, 480)
            width = 8 + (v - 365) * .21 if color == gold else 78
            u = center + rng.uniform(-width, width)
            d = 2660 / (v - 360)
            r = rng.uniform(.14, .52) * 1000 / d
            s = len(vertices)
            # The reflected streaks sit two centimetres above the surface.
            vertices.extend(at(u + dx * r, v + dy, 2660 / (v + dy - 360)) for dx, dy in
                            [(-1, 0), (-.2, .65), (1, 0), (.15, -.65)])
            faces.append((s, s + 1, s + 2, s + 3))
        mesh("Glints", color, vertices, faces)


def build(dusk: bool):
    horizon(dusk)
    distance(dusk)
    lighthouse(dusk)
    sailboat()
    ripples(dusk)
