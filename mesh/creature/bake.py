"""Skin the textured mesh, bake the clips and write rigged.glb, rigged.fbx, rigged-preview.png and rigged.json at its real size.
blender -b -P bake.py -- folder 1.6, the length of its longest side in meters"""
import bpy, bmesh, sys, json, numpy as np
from pathlib import Path
from mathutils import Matrix
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).parent))
import contact_sheet
from glass import SUFFIX
folder, longest = sys.argv[sys.argv.index('--') + 1:]
folder = Path(folder)
bpy.ops.wm.open_mainfile(filepath=str(folder / 'mouth.blend'))
report = json.loads((folder / 'clips.json').read_text())
d = np.load(folder / 'rigged.npz')
names = [str(n) for n in d['names']]
par = d['parents']
# The later steps worked at one length for every creature. Its longest side becomes what was asked for.
size = float(longest) / float(np.ptp(d['skin_v'], 0).max())
bind = d['bind'].astype(float)
bind[:, :3, 3] *= size
S = bpy.context.scene
S.render.fps = 24
body = bpy.data.objects['Creature']
body.data.transform(Matrix.Scale(size, 4))
arm = bpy.data.armatures.new('Rig')
rig = bpy.data.objects.new('Rig', arm)
S.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
for n in names:
    arm.edit_bones.new(n)
for i, n in enumerate(names):
    b = arm.edit_bones[n]
    kid = [k for k in range(len(names)) if par[k] == i]
    l = np.linalg.norm(bind[kid[0], :3, 3] - bind[i, :3, 3]) if kid else 0.05 * size
    b.head = (0, 0, 0)
    b.tail = (0, max(l, 0.02 * size), 0)
    M = bind[i].astype(float)
    u, _, vt = np.linalg.svd(M[:3, :3])
    M[:3, :3] = u @ vt
    b.matrix = Matrix(M.tolist())
    b.parent = arm.edit_bones[names[par[i]]] if par[i] >= 0 else None
cut = {tuple(sorted(t)) for t in d['fused'].tolist()}
bm = bmesh.new()
bm.from_mesh(body.data)
if cut:
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.delete(bm, geom=[x for x in bm.faces if tuple(sorted((v.index for v in x.verts))) in cut],
        context='FACES_ONLY')
bm.to_mesh(body.data)
bm.free()
bpy.ops.object.mode_set(mode='POSE')
W = d['skin_w']
for i, n in enumerate(names):
    g = body.vertex_groups.new(name=n)
    for v in np.flatnonzero(W[:, i] > 0):
        g.add([int(v)], float(W[v, i]), 'REPLACE')
body.parent = rig
body.modifiers.new('Armature', 'ARMATURE').object = rig
S.collection.objects.link(body) if body.name not in S.collection.objects else 0
R = [np.array(b.matrix_local) for b in arm.bones]
ix = [arm.bones.find(n) for n in names]
rig.animation_data_create()
for clip, facts in report.items():
    M = np.load(folder / f'{clip}.npz')['M'].astype(float)
    M[..., :3, 3] *= size
    M = M @ np.linalg.inv(bind) @ np.array([R[k] for k in ix])
    act = bpy.data.actions.new(clip)
    rig.animation_data.action = act
    n = len(M)
    # a gait ends on its first frame; Idle and Eat already do
    for f in range(n + (facts['metres_per_second'] > 0)):
        for i, nm in enumerate(names):
            pb = rig.pose.bones[nm]
            r = R[ix[i]]
            if par[i] >= 0:
                rest = np.linalg.inv(R[ix[par[i]]]) @ r
                L = np.linalg.inv(rest) @ np.linalg.inv(M[f % n][par[i]]) @ M[f % n][i]
            else:
                L = np.linalg.inv(r) @ M[f % n][i]
            pb.rotation_mode = 'QUATERNION'
            pb.matrix_basis = Matrix(L.tolist())
            pb.keyframe_insert('rotation_quaternion', frame=f)
            pb.keyframe_insert('location', frame=f)
    track = rig.animation_data.nla_tracks.new()
    track.name = clip
    track.strips.new(clip, 0, act)
    rig.animation_data.action = None
    track.mute = True
tracks = rig.animation_data.nla_tracks
for clip, facts in report.items():
    tracks[clip].mute = False
    want = np.load(folder / f'{clip}.npz')['P'] * size
    facts['working'] = {k: facts[k] for k in ('metres_per_second', 'lowest_mm', 'slip_mm')}
    facts['metres_per_second'] = round(facts['metres_per_second'] * size, 3)
    # Measure every final pose before rounding, including any grafted skin.
    facts['lowest_mm'] = round(float(want[..., 2].min()) * 1000, 1)
    facts['slip_mm'] = round(facts['slip_mm'] * size, 2)
    # plant.slide measures per-frame stance travel error. Leg solvers report
    # distance to the requested foot target. Slithering measures lateral travel.
    if 'crouch' in facts:
        facts['slip_kind'] = 'stance_drift'
    elif 'Slither' in report:
        facts['slip_kind'] = 'lateral_drift' if clip in ('Slither', 'Dash') else None
    else:
        facts['slip_kind'] = 'target_miss'
    for f in (0, len(want) // 2):
        S.frame_set(f)
        e = body.evaluated_get(bpy.context.evaluated_depsgraph_get())
        off = abs(np.array([e.matrix_world @ v.co for v in e.data.vertices]) - want[f]).max()
        if off > 0.001 * size:
            raise ValueError(f'{clip} came out {off * 1000:.1f} mm off its plan')
    tracks[clip].mute = True
tracks['Idle'].mute = False
S.frame_set(0)
sides = np.ptp(np.load(folder / 'Idle.npz')['P'][0], 0) * size
contact_sheet.use_cycles(64)
contact_sheet.render_preview(body, folder / 'rigged-preview.png', sides)
for track in tracks:
    track.mute = False
bpy.ops.export_scene.gltf(filepath=str(folder / 'rigged.glb'), export_animation_mode='NLA_TRACKS',
    export_force_sampling=True, export_optimize_animation_size=False)

def fbx_maps(material):
    """FBX can't read the packed maps of a GLB, and Unreal only finds a map as a PNG named after its channel."""
    nodes, links = material.node_tree.nodes, material.node_tree.links
    bsdf = next(x for x in nodes if x.type == 'BSDF_PRINCIPLED')
    images = {x.image for x in nodes if x.type == 'TEX_IMAGE' and x.image}
    stem = next(i.name for i in images if i.name.endswith('_BaseColor')).removesuffix('_BaseColor')
    # the GLB export joins the names of the maps it packs into one image
    packed = next(i for i in images if '-T_' in i.name)
    pixels = np.empty(len(packed.pixels), np.float32)
    packed.pixels.foreach_get(pixels)
    pixels = pixels.reshape(-1, 4)
    pixels[:, 2] = 0  # nothing on an animal is metal
    image = bpy.data.images.new(f'{stem}_ORM', *packed.size)
    image.colorspace_settings.name = 'Non-Color'
    image.pixels.foreach_set(pixels.ravel())
    node = nodes.new('ShaderNodeTexImage')
    node.image = image
    # FBX has no slot for a packed map, and only textures in a slot are embedded. The importer goes by the names.
    links.new(node.outputs['Color'], bsdf.inputs['Roughness'])
    for link in bsdf.inputs['Metallic'].links:
        links.remove(link)
    images.add(image)
    for image in images - {packed}:
        image.filepath_raw = str(folder / f'{image.name}.png')
        image.file_format = 'PNG'
        image.save()
        if image.packed_file:
            image.unpack(method='REMOVE')
bpy.ops.object.mode_set(mode='OBJECT')
for material in body.data.materials:
    if material.name.endswith(SUFFIX):
        # The importer makes its own see-through material. FBX would add the picture a second time.
        for link in list(material.node_tree.links):
            if link.to_socket.name == 'Alpha':
                material.node_tree.links.remove(link)
fbx_maps(body.data.materials[0])
bpy.ops.export_scene.fbx(filepath=str(folder / 'rigged.fbx'), object_types={'ARMATURE', 'MESH'},
    apply_scale_options='FBX_SCALE_UNITS', axis_forward='-Y', axis_up='Z', mesh_smooth_type='FACE', path_mode='COPY',
    embed_textures=True, add_leaf_bones=False, bake_anim_use_all_actions=False, bake_anim_simplify_factor=0)
triangles = sum(len(p.vertices) - 2 for p in body.data.polygons)
(folder / 'rigged.json').write_text(json.dumps(dict(clips=report, triangles=triangles,
    size_m=[round(float(x), 4) for x in np.ptp(d['skin_v'], 0) * size])))
