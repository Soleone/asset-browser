"""Getting a generated mesh in and out of Blender."""
import bmesh, bpy, numpy as np
from mathutils import Matrix, Vector
from mathutils.kdtree import KDTree

def load(src):
    """The largest mesh of a GLB, alone in the scene as Creature, with its vertices and triangles in world space. A .blend is opened as it is."""
    if str(src).endswith('.blend'):
        bpy.ops.wm.open_mainfile(filepath=str(src))
        body = bpy.data.objects['Creature']
        return (body, *arrays(body))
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
        near = [i for i in loose if min(tree.find(x)[2] for x in v[piece == i]) < 0.02 * size]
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

def marked(tree, on, v, f):
    """The triangles that belong to the marked points."""
    return np.array([on[[i for _, i, _ in tree.find_n(x, 5)]].mean() > 0.5 for x in v])[f].all(1)

def cut(body, gone, more):
    """Moves these triangles of the body into an object of their own, called Wings, and removes more of them. Closes the holes. Returns what is left."""
    other = body.copy()
    other.data = body.data.copy()
    other.name = 'Wings'
    bpy.context.scene.collection.objects.link(other)
    for thing, drop in ((body, gone | more), (other, ~gone)):
        bm = bmesh.new()
        bm.from_mesh(thing.data)
        bmesh.ops.triangulate(bm, faces=bm.faces)
        bm.faces.ensure_lookup_table()
        lost = [bm.faces[i] for i in np.flatnonzero(drop)]
        if thing is body:
            # the mesh is split along the seams of its texture, which are no holes
            bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
            lost = [x for x in lost if x.is_valid]
        rim = {v for x in lost for v in x.verts}
        bmesh.ops.delete(bm, geom=lost, context='FACES')
        if thing is body:
            close(bm, {v for v in rim if v.is_valid})
        bm.to_mesh(thing.data)
        bm.free()
    return arrays(body)

def close(bm, rim):
    """Closes the holes between these points with skin of the same color, and evens out their ragged edges."""
    open_ = lambda: [e for e in {e for v in rim for e in v.link_edges} if e.is_boundary and rim.issuperset(e.verts)]
    new = set(bmesh.ops.triangulate(bm, faces=bmesh.ops.holes_fill(bm, edges=open_())['faces'])['faces'])
    # what is not a clean ring gets a point in its middle
    left = set(open_())
    while left:
        ring, todo = [], [left.pop()]
        while todo:
            e = todo.pop()
            ring.append(e)
            more = {x for v in e.verts for x in v.link_edges} & left
            left -= more
            todo += more
        verts = {v for e in ring for v in e.verts}
        middle = bm.verts.new(sum((v.co for v in verts), Vector()) / len(verts))
        for e in ring:
            loop = e.link_loops[0]
            new.add(bm.faces.new((loop.link_loop_next.vert, loop.vert, middle)))
        rim.add(middle)
    uv = bm.loops.layers.uv.active
    for face in new:
        face.smooth = True
        # one color each: its corners are far apart on the texture
        spot = next((l[uv].uv.copy() for loop in face.loops for l in loop.vert.link_loops if l.face not in new), None)
        if spot:
            for loop in face.loops:
                loop[uv].uv = spot
    around = set(rim)
    for _ in range(3):
        around |= {e.other_vert(v) for v in around for e in v.link_edges}
    for verts in [list(around)] * 16 + [list(rim)] * 8:
        bmesh.ops.smooth_vert(bm, verts=verts, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)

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
