"""From apps/web run node art/table/prints.mjs, then blender -b -P art/table/studio.py."""
from math import cos, sin, pi, radians
from pathlib import Path
import random
import shutil
import sys

import bpy
from mathutils import Vector

HERE = Path(__file__).resolve().parent
OUT = HERE.parents[1] / "public" / "table"
preview = "--preview" in sys.argv
movie = "--turntable" in sys.argv
random.seed(74)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.samples = 6 if preview else 44
scene.cycles.max_bounces = 5
scene.cycles.use_denoising = True
scene.render.resolution_percentage = 100
scene.view_settings.view_transform = 'AgX'
scene.view_settings.look = 'AgX - Very High Contrast'
scene.world = bpy.data.worlds.new("Evening")
scene.world.color = (.025, .037, .052)


def finish(name, rgb, rough=.35, metal=0, print_file=None, fibres=0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    link = mat.node_tree.links.new
    p = nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (*rgb, 1)
    p.inputs["Roughness"].default_value = rough
    p.inputs["Metallic"].default_value = metal
    if print_file:
        tex = nodes.new("ShaderNodeTexImage")
        tex.image = bpy.data.images.load(str(HERE / (print_file + ".png")))
        link(tex.outputs[0], p.inputs["Base Color"])
        p.inputs["Coat Weight"].default_value = .045
        if print_file == "crest":
            sep = nodes.new("ShaderNodeSeparateColor")
            link(tex.outputs[0], sep.inputs[0])
            link(sep.outputs[0], p.inputs["Metallic"])
    if fibres:
        noise = nodes.new("ShaderNodeTexNoise")
        link(nodes.new("ShaderNodeTexCoord").outputs["Object"], noise.inputs["Vector"])
        noise.inputs["Scale"].default_value = fibres
        noise.inputs["Detail"].default_value = 3
        bump = nodes.new("ShaderNodeBump")
        bump.inputs["Distance"].default_value = .016
        bump.inputs["Strength"].default_value = .45
        link(noise.outputs[0], bump.inputs["Height"])
        link(bump.outputs[0], p.inputs["Normal"])
        if not print_file:
            tint = nodes.new("ShaderNodeValToRGB")
            for elem, weight in zip(tint.color_ramp.elements, [.22, 1.45]):
                elem.color = (*(v * weight for v in rgb), 1)
            link(noise.outputs[0], tint.inputs[0])
            link(tint.outputs[0], p.inputs["Base Color"])
    return mat


brass = finish("Satin brass", (.89, .47, .13), .23, .9)
oak = finish("Rosewood", (.091, .028, .008), .26)
paper = finish("Ivory", (.84, .75, .58), .53)
felt = finish("Baize", (.005, .085, .070), .84, fibres=65)
ink = finish("Table print", (.45, .28, .09), .5, .46)
black = finish("Lacquer", (.006, .022, .019), .19)
amber = finish("Bulb", (1, .6, .31))
lamp = amber.node_tree.nodes["Principled BSDF"]
lamp.inputs["Emission Color"].default_value = (1, .52, .18, 1)
lamp.inputs["Emission Strength"].default_value = 6


def assign(mat, bevel=0):
    obj = bpy.context.object
    obj.data.materials.append(mat)
    if bevel:
        mod = obj.modifiers.new("Round", "BEVEL")
        mod.width, mod.segments = bevel, 4
        obj.modifiers.new("Normals", "WEIGHTED_NORMAL")
    return obj


def disk(x, y, z, r, h, mat, bevel=.01):
    bpy.ops.mesh.primitive_cylinder_add(vertices=128, radius=r, depth=h, location=(x, y, z))
    return assign(mat, bevel)


def ring(x, y, z, r, tube, mat):
    bpy.ops.mesh.primitive_torus_add(major_segments=256, minor_segments=12, major_radius=r,
                                    minor_radius=tube, location=(x, y, z))
    assign(mat)


def aim(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat('-Z', 'Y').to_euler()


def softbox(x, y, z, width, height, power, rgb):
    bpy.ops.object.light_add(type='AREA', location=(x, y, z))
    light = bpy.context.object
    light.data.shape = 'RECTANGLE'
    light.data.size, light.data.size_y = width, height
    light.data.color, light.data.energy = rgb, power
    aim(light, (0, 0, 0))


disk(0, 0, -.2, 6.4, .4, felt)
ring(0, 0, .04, 6.65, .39, oak)
ring(0, 0, .41, 6.63, .04, brass)
ring(0, 0, .08, 6.25, .038, brass)
for r, w in [(5.83, .009), (5.77, .015), (3.78, .009), (3.84, .009)]:
    ring(0, 0, -.002, r, w, ink)
for i in range(48):
    t = pi * i / 24
    x, y = cos(t) * 5.55, sin(t) * 5.55
    bpy.ops.mesh.primitive_cube_add(size=1, location=(x, y, 0), rotation=(0, 0, t + pi / 4))
    obj = assign(ink)
    obj.scale = (.092, .092, .002)

# Pool of warm light, cool window and a narrow strip reflected in the lacquer.
softbox(-5, -3, 5, 3.5, 2.2, 515, (1, .8, .56))
softbox(5, -2, 4, 2.5, 3.8, 290, (.62, .84, 1))
softbox(-4, 5, 2, 4, .65, 190, (1, .7, .35))
for i in range(16):
    angle = 2 * pi * i / 16
    x, y = 10 * cos(angle), 10 * sin(angle)
    disk(x, y, 2.7, .34, 8, oak, .09)
    disk(x * .94, y * .94, 3, .19, 2.4, amber, .07)
    for z in (1.74, 4.26):
        disk(x * .94, y * .94, z, .23, .22, brass)
for x, y in [(-4.23, 2.7), (4.19, 3.12)]:
    for z, r, h, mat in [(.08, .84, .16, brass), (.19, .78, .16, black), (.28, .68, .07, brass),
                         (.41, .53, .24, brass), (.98, .49, .94, amber), (1.49, .54, .1, brass),
                         (1.59, .39, .13, black), (1.71, .12, .15, brass)]:
        disk(x, y, z, r, h, mat, .04)
    for i in range(42):
        a = i * pi / 21
        disk(x + .496 * cos(a), y + .496 * sin(a), 1, .01, .92, brass, 0)

bpy.ops.object.camera_add(location=(0, 0, .32))
camera = scene.camera = bpy.context.object
if not preview and not movie:
    camera.data.type = 'PANO'
    camera.data.panorama_type = 'EQUIRECTANGULAR'
    camera.rotation_euler.x = pi / 2
    scene.render.resolution_x, scene.render.resolution_y = 512, 256
    scene.render.image_settings.file_format = 'HDR'
    scene.render.filepath = str(OUT / "lounge.hdr")
    bpy.ops.render.render(write_still=True)


def card(name, x, y, z, degrees, face):
    outline = []
    for i, (cx, cy) in enumerate([(.86, 1.26), (-.86, 1.26), (-.86, -1.26), (.86, -1.26)]):
        for j in range(11):
            a = pi * (i + j / 10) / 2
            outline.append((cx + .14 * cos(a), cy + .14 * sin(a)))
    n = len(outline)
    verts = [(a, b, h) for h in [0, .014] for a, b in outline]
    faces = [(i, (i+1) % n, (i+1) % n+n, i+n) for i in range(n)]
    faces.extend([tuple(reversed(range(n))), tuple(range(n, n*2))])
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    obj.location = (x, y, z)
    obj.rotation_euler.z = radians(degrees)
    mesh.materials.append(paper)
    mesh.materials.append(face)
    mesh.polygons[-1].material_index = 1
    uv = mesh.uv_layers.new()
    for loop in mesh.loops:
        u, v, _ = verts[loop.vertex_index]
        uv.data[loop.index].uv = (.5 + u/2, .5 + v/2.8)
    mod = obj.modifiers.new("Paper edge", "BEVEL")
    mod.width, mod.segments = .003, 2
    obj.modifiers.new("Normals", "WEIGHTED_NORMAL")
    return obj


crest = finish("Crest", (1, 1, 1), .36, print_file="crest", fibres=128)
for i in range(48):
    card("Deck", -2.17 + random.uniform(-.012, .012), -.05, .0142 * i, 14 + random.uniform(-.6, .6), crest)
fan = []
for i, (name, x, y, angle) in enumerate([
    ("green",  .15, .33, 13), ("yellow", .84, .31, 0), ("blue", 1.44, .08, -12), ("red", 2.06, -.46, -28)
]):
    obj = card(name, x, y, .016 * i, angle, finish(name, (1, 1, 1), .4, print_file=name, fibres=100))
    fan.append((obj, obj.location.copy(), obj.rotation_euler.z))

camera.data.type = 'PERSP'
camera.data.lens = 49
camera.location = (0, -8.1, 7.8)
aim(camera, (0, .77, .24))
camera.data.dof.use_dof = True
camera.data.dof.focus_distance = (camera.location - Vector((0, -.24, .3))).length
camera.data.dof.aperture_fstop = .32
scene.render.resolution_x, scene.render.resolution_y = (850, 640) if preview else (1700, 1280)
scene.render.image_settings.file_format = 'WEBP'
scene.render.image_settings.quality = 91
if movie:
    # Start and end at the still camera. Lift from the top card down, settle in reverse.
    frames = Path(sys.argv[sys.argv.index("--turntable") + 1])
    frames.mkdir(parents=True, exist_ok=True)
    scene.render.resolution_x, scene.render.resolution_y = 1020, 768
    scene.cycles.samples = 8
    scene.cycles.max_bounces = 3
    scene.render.use_persistent_data = True
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.compression = 12
    # The second half retraces the orbit. Reuse the same samples to avoid a change in grain.
    for frame in range(37):
        t = frame / 72
        swing = sin(pi * t) ** 2
        phi = radians(15) * swing
        camera.location = (8.1 * sin(phi), -8.1 * cos(phi), 7.8 + .8 * swing)
        aim(camera, (0, .77, .24))
        for i, (obj, rest, angle) in enumerate(fan):
            delay = .06 * (3 - i)
            u = max(0, min(1, (t - delay) / (1 - 2 * delay)))
            lift = sin(pi * u) ** 2
            obj.location = rest + Vector(((i - 1.5) * .18, .14, .18 + .27 * i)) * lift
            obj.rotation_euler = (radians(4) * lift, radians(-4) * lift, angle + radians(2 - i * 3) * lift)
        scene.render.filepath = str(frames / f"{frame:03d}.png")
        bpy.ops.render.render(write_still=True)
        if frame < 36:
            shutil.copyfile(scene.render.filepath, frames / f"{72 - frame:03d}.png")
else:
    scene.render.filepath = str(HERE / "preview.webp" if preview else OUT / "deck.webp")
    bpy.ops.render.render(write_still=True)
