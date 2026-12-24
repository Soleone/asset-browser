"""Getting a generated mesh in and out of Blender."""
import bmesh, bpy, numpy as np
from mathutils import Matrix
from mathutils.kdtree import KDTree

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

def without_scraps(body):
    """Takes away small pieces of the mesh that float well clear of the rest. Returns the body, its vertices and triangles."""
    v, f = arrays(body)
    size = np.ptp(v, 0).max()
    spot = np.unique(np.round(v, 5), axis=0, return_inverse=True)[1].ravel()
    g, piece = spot[f], np.arange(spot.max() + 1)
    while True:
        joined = piece.copy()
        for k in range(3):
            np.minimum.at(joined, g[:, k], piece[g].min(1))
        joined = joined[joined]
        if (joined == piece).all():
            break
        piece = joined
    piece = piece[spot]
    area = np.linalg.norm(np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]]), axis=1)
    area = np.bincount(piece[f[:, 0]], area, len(v)) / area.sum()
    near, loose = [area.argmax()], set(np.flatnonzero(area)) - {area.argmax()}
    while near:
        tree = KDTree(int(np.isin(piece, near).sum()))
        for i in np.flatnonzero(np.isin(piece, near)):
            tree.insert(v[i], i)
        tree.balance()
        near = [i for i in loose if min(tree.find(x)[2] for x in v[piece == i]) < 0.05 * size]
        loose -= set(near)
    scraps = np.isin(piece, [i for i in loose if area[i] < 0.03])
    if scraps.any():
        b = bmesh.new()
        b.from_mesh(body.data)
        b.verts.ensure_lookup_table()
        bmesh.ops.delete(b, geom=[b.verts[i] for i in np.flatnonzero(scraps)], context='VERTS')
        b.to_mesh(body.data)
        b.free()
    return (body, *arrays(body))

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
