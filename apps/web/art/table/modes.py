"""Render the lobby's four enamel pieces. From apps/web: blender -b -P art/table/modes.py."""
from math import cos, sin, pi, radians
from pathlib import Path
import sys

import bpy
from mathutils import Euler

out = Path(__file__).resolve().parents[2] / "public" / "table"
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.samples = 32
scene.cycles.max_bounces = 5
scene.cycles.use_denoising = True
scene.render.film_transparent = True
scene.render.resolution_x = scene.render.resolution_y = 440
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'WEBP'
scene.render.image_settings.color_mode = 'RGBA'
scene.render.image_settings.quality = 94
scene.view_settings.view_transform = 'AgX'
scene.view_settings.look = 'AgX - Very High Contrast'
scene.world = bpy.data.worlds.new("Studio")
scene.world.color = (.26, .30, .36)


def enamel(name, color, metal=.35, rough=.22):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    shader = mat.node_tree.nodes['Principled BSDF']
    shader.inputs["Base Color"].default_value = (*color, 1)
    shader.inputs["Metallic"].default_value = metal
    shader.inputs["Roughness"].default_value = rough
    shader.inputs["Coat Weight"].default_value = .24
    return mat


gold = enamel("Gold", (.98, .51, .105), .92)
pale = enamel("Champagne", (1, .77, .36), .81)
jade = enamel("Emerald", (.006, .32, .16))
ice = enamel("Platinum", (.66, .86, 1), .82)
blue = enamel("Cobalt", (.012, .12, .52))
red = enamel("Vermilion", (.92, .035, .004))
violet = enamel("Amethyst", (.28, .04, .56))


def solid(material, bevel=0):
    obj = bpy.context.object
    obj.data.materials.append(material)
    if bevel:
        b = obj.modifiers.new("Burnished edge", 'BEVEL')
        b.width, b.segments = bevel, 4
        obj.modifiers.new("Face normals", 'WEIGHTED_NORMAL')
    return obj


def stamp(xy, z, depth, mat, bevel=.045):
    # The front of the piece faces +Z.
    n = len(xy)
    verts = [(x, y, h) for h in (z-depth, z) for x, y in xy]
    faces = [(i, (i+1) % n, (i+1) % n+n, i+n) for i in range(n)]
    faces.extend([tuple(reversed(range(n))), tuple(range(n, 2*n))])
    mesh = bpy.data.meshes.new(mat.name)
    mesh.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new(mat.name, mesh)
    scene.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    return solid(mat, bevel)


def gem(x, y, z, radius, mat):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=radius, location=(x,y,z))
    return solid(mat)


def ring(x, y, z, radius, thickness, mat):
    bpy.ops.mesh.primitive_torus_add(major_segments=96, minor_segments=16, major_radius=radius,
                                    minor_radius=thickness, location=(x,y,z))
    return solid(mat)


def light(x, y, z, width, height, power, rgb):
    bpy.ops.object.light_add(type='AREA', location=(x,y,z))
    light = bpy.context.object
    light.data.shape = 'RECTANGLE'
    light.data.size, light.data.size_y = width, height
    light.data.color, light.data.energy = rgb, power
    light.rotation_euler = (-light.location).to_track_quat('-Z','Y').to_euler()


light(-3, 4, 5, 5, 2.5, 640, (1, .87, .68))
light(4, 1, 3, 1, 5, 490, (.66, .85, 1))
light(-3, -4, 2, 1.6, 4, 315, (1, .54, .2))
light(0, 3, -2, 4, 2, 670, (1, .75, .42))
bpy.ops.object.camera_add(location=(0,0,9))
camera = scene.camera = bpy.context.object
camera.data.lens = 69


def render(name, angle):
    for obj in list(scene.objects):
        if obj.type in ('MESH', 'FONT'):
            obj.rotation_euler.rotate(angle)
            obj.location.rotate(angle)
    if '--' not in sys.argv or name in sys.argv:
        scene.render.filepath = str(out / ('mode-' + name + '.webp'))
        bpy.ops.render.render(write_still=True)
    for obj in list(scene.objects):
        if obj.type in ('MESH','FONT'):
            bpy.data.objects.remove(obj, do_unlink=True)


def pose(x, y, z):
    return Euler(tuple(map(radians, (x,y,z))))


def crown():
    # Tapered crown with five points, two bands and a cabochon on each panel.
    for i in range(5):
        a = i * 2*pi/5
        def panel(t, y, r):
            return (r*sin(t), y, r*cos(t))
        verts = [panel(a+t, y, r) for t,y,r in [
            (-pi/5,-.88,1.19), (pi/5,-.88,1.19), (pi/5,.06,1.47), (0,1.22,1.72), (-pi/5,.06,1.47)]]
        mesh = bpy.data.meshes.new("Point")
        mesh.from_pydata(verts, [], [(0,1,2,3,4)])
        obj = bpy.data.objects.new("Point", mesh)
        scene.collection.objects.link(obj)
        bpy.context.view_layer.objects.active = obj
        obj.modifiers.new("Thickness", 'SOLIDIFY').thickness = .14
        solid(gold, .05)
        gem(*verts[3], .14, pale)
        stone = gem(*panel(a, -.05, 1.26), .29, jade)
        stone.scale = (.83, 1.25, .63)
        stone.rotation_euler.y = a
    for y,r,d,mat in [(-.55,1.23,.085,pale),(-.76,1.22,.145,jade),(-.96,1.19,.105,gold)]:
        ring(0,y,0,r,d,mat).rotation_euler.x = pi/2
    for i in range(22):
        a = i*pi/11
        gem(1.34*sin(a),-.76,1.34*cos(a),.058,pale)


crown()
render('standard', pose(16,-12,-10))

# Opposing enamel arrows around the two gilt numerals.
for sign in (-1,1):
    outline = [(1.56,.02),(.72,.56),(1.07,.59)]
    for r, indices in [(1.2,range(3,28)),(1.54,range(27,2,-1))]:
        outline.extend((r*cos(i*pi/32),r*sin(i*pi/32)) for i in indices)
    outline.append((1.92,1.02))
    stamp([(sign*x,sign*y) for x,y in outline], -.17, .26, blue, .044)
for text,x,y in [('0',-.56,-.07),('7',.53,.06)]:
    bpy.ops.object.text_add(location=(x,y,0))
    glyph = solid(pale)
    glyph.data.body = text
    glyph.data.align_x = glyph.data.align_y = 'CENTER'
    glyph.data.size, glyph.data.extrude, glyph.data.bevel_depth = 2.1,.18,.055
    glyph.data.bevel_resolution = 4
render('zeroSeven', pose(12,-19,8))

# Dark side passing in front of the sun.
for i in range(12):
    a = i*pi/6
    stamp([(-.35+r*cos(a+b),.3+r*sin(a+b)) for r,b in [(1.05,-.18),(1.5,0),(1.05,.18)]],
          -.17, .19, gold, .035)
gem(-.35,.3,-.45,1.01,gold).scale.z = .5
ring(-.35,.3,-.18,.94,.078,pale)
moon = [(.42+1.4*cos(t),-.27+1.4*sin(t)) for t in [1.55+i*4.8/64 for i in range(65)]]
moon.extend((1+1.155*cos(t),.73+1.155*sin(t)) for t in [-.96-i*2.51/64 for i in range(65)])
stamp(moon, .47, .34, ice, .068)
for x,y,r in [(1.08,.66,.49),(1.64,.06,.24),(.55,1.41,.2)]:
    stamp([(x+r*f*cos(i*pi/4),y+r*f*sin(i*pi/4)) for i,f in enumerate([.78,.33,1,.33,.78,.33,1,.33])],.7,.18,violet,.03)
render('flip', pose(13,16,8))

# An enamel bolt framed by a fractured halo.
for i in range(12):
    a=i*pi/6
    r=1.5 if i%2==0 else 1.22
    stamp([(s*cos(a+b),s*sin(a+b)) for s,b in [(1.04,-.2),(r+.33,-.13),(r,.23),(.9,.14)]],
          -.25,.34,red if i%3 else gold,.038)
    gem(1.84*cos(a+.06),1.84*sin(a+.06),-.48,.09 if i%2 else .14, gold)
bolt = [(-.86,1.82),(.72,1.82),(.08,.43),(1.29,.43),(-.43,-1.92),(-.07,-.27),(-1.09,-.27)]
stamp(bolt[::-1],.19,.48,gold,.074)
stamp([(x*.85,y*.84+.09) for x,y in bolt[::-1]],.26,.09,pale,.03)
render('chaos', pose(16,-21,-13))
