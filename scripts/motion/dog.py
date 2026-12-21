"""Create the guided hound or an independent short-legged terrier (metres, -Y forward)."""
import json
import sys
from pathlib import Path

import bpy
import bmesh
from mathutils import Matrix, Vector

out = Path(sys.argv[-1])
out.mkdir()
bpy.ops.wm.read_factory_settings(use_empty=True)
mesh = bmesh.new()


def oval(center, radii, tilt=0):
    transform = Matrix.Translation(center) @ Matrix.Rotation(tilt, 4, 'X') @ Matrix.Diagonal((*radii, 1))
    bmesh.ops.create_uvsphere(mesh, u_segments=24, v_segments=16, radius=1, matrix=transform)


def link(a, b, width, depth):
    a, b = Vector(a), Vector(b)
    transform = Matrix.Translation((a + b) / 2) @ (b - a).to_track_quat('Z', 'Y').to_matrix().to_4x4()
    bmesh.ops.create_cone(mesh, cap_ends=True, segments=20, radius1=width, radius2=depth,
                         depth=(a - b).length, matrix=transform)
    for p, r in ((a, width), (b, depth)):
        oval(p, (r, r, r))


def terrier():
    # Long trunk, low clearance, upright ears and a raised tail. No rig input.
    link((0, -.19, .245), (0, .19, .245), .104, .09)
    oval((0, -.14, .23), (.107, .15, .117))
    link((0, -.20, .25), (0, -.29, .36), .084, .064)
    oval((0, -.325, .37), (.086, .091, .085))
    link((0, -.36, .345), (0, -.46, .34), .057, .032)
    link((0, .245, .265), (0, .332, .338), .025, .017)
    link((0, .332, .338), (0, .365, .443), .017, .009)
    for side in (-1, 1):
        x = side * .065
        link((x * .8, -.302, .405), (x * 1.25, -.28, .495), .038, .009)
        oval((x, -.185, .2), (.048, .064, .098))
        link((x, -.177, .13), (x, -.2, .03), .036, .023)
        oval((x, .171, .202), (.055, .079, .107), -.32)
        link((x, .143, .137), (x, .217, .075), .046, .023)
        link((x, .217, .075), (x, .198, .026), .023, .019)
        for y in (-.22, .179):
            oval((x, y, .023), (.032, .048, .025))


def hound():
    oval((0, .06, .49), (.132, .362, .137))
    oval((0, -.145, .475), (.149, .183, .172))
    oval((0, .292, .482), (.123, .14, .134))
    link((0, -.2, .505), (0, -.36, .625), .135, .094)
    oval((0, -.391, .634), (.112, .123, .114))
    oval((0, -.49, .602), (.076, .104, .062))
    oval((0, -.579, .62), (.05, .028, .032))
    link((0, .387, .526), (0, .501, .445), .044, .033)
    link((0, .501, .445), (0, .664, .315), .033, .015)
    for side in (-1, 1):
        oval((side * .104, -.364, .634), (.036, .072, .105), -.36)
        x = side * .084
        oval((x, -.172, .392), (.065, .085, .156))
        link((x, -.168, .305), (x, -.178, .056), .046, .029)
        oval((x, .284, .397), (.069, .101, .153), -.18)
        link((x, .269, .312), (x, .379, .159), .06, .031)
        link((x, .379, .159), (x, .335, .048), .031, .024)
        for y in (-.20, .317):
            oval((x, y, .034), (.042, .064, .035))


if '--terrier' in sys.argv:
    terrier()
else:
    hound()

body = bpy.data.objects.new('Hound', bpy.data.meshes.new('Hound'))
bpy.context.collection.objects.link(body)
bpy.context.view_layer.objects.active = body
mesh.to_mesh(body.data)
mesh.free()
body.data.remesh_voxel_size = .009
bpy.ops.object.voxel_remesh()
for kind in ('SMOOTH', 'DECIMATE'):
    mod = body.modifiers.new(kind, kind)
    if kind == 'SMOOTH':
        mod.iterations = 5
    else:
        mod.ratio = 3600 / (2 * len(body.data.polygons))
        mod.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier=mod.name)
mesh = bmesh.new()
mesh.from_mesh(body.data)
assert all(e.is_manifold for e in mesh.edges)
assert len(mesh.verts) - len(mesh.edges) + len(mesh.faces) == 2
vertices = [(v.co.x, v.co.z, -v.co.y) for v in mesh.verts]
faces = [p.vertices[:] for p in body.data.polygons]
assert all(len(f) == 3 for f in faces)
(out / 'hound.json').write_text(json.dumps(dict(vertices=vertices, faces=faces)))
print(len(vertices), len(faces))
