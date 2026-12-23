"""Getting a generated mesh in and out of Blender."""
import bpy, numpy as np
from mathutils import Matrix

def load(src):
    """The largest mesh of a GLB, alone in the scene as Creature, with its vertices and triangles in world space."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(src))
    body = max((o for o in bpy.data.objects if o.type == 'MESH' and not o.name.startswith('UCX')),
        key=lambda o: len(o.data.polygons))
    body.data.transform(body.matrix_world)
    body.parent = None
    body.matrix_world = Matrix()
    for o in list(bpy.data.objects):
        if o is not body:
            bpy.data.objects.remove(o, do_unlink=True)
    body.name = 'Creature'
    return (body, *arrays(body))

def arrays(body):
    body.data.calc_loop_triangles()
    return (np.array([x.co for x in body.data.vertices]), np.array([t.vertices[:] for t in body.data.loop_triangles]))

def save(body, v, file):
    """Moves the vertices to v and saves the scene with its textures inside."""
    body.data.vertices.foreach_set('co', v.astype(np.float32).ravel())
    body.data.update()
    # shortcut: the mesh model paints fur as metal, which renders black. Armour loses its shine too, until parts are told apart.
    for m in body.data.materials:
        links = m.node_tree.links
        metal = next(x for x in m.node_tree.nodes if x.type == 'BSDF_PRINCIPLED').inputs['Metallic']
        for l in list(metal.links):
            links.remove(l)
        metal.default_value = 0
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=str(file))
