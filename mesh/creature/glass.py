"""Makes the wings of an insect see-through."""
import bpy, numpy as np
SUFFIX = '_Wings'

def dark_lines(color):
    """How much darker each pixel is than what is around it, 0 to 1: the veins of a wing."""
    light = color @ np.array([0.3, 0.6, 0.1])
    r = max(len(light) // 170, 2)
    total = np.pad(light, r, 'wrap').cumsum(0).cumsum(1)
    total = np.pad(total, ((1, 0), (1, 0)))
    n = 2 * r + 1
    around = (total[n:, n:] - total[:-n, n:] - total[n:, :-n] + total[:-n, :-n]) / n ** 2
    around = around[:light.shape[0], :light.shape[1]]
    return np.clip((around - light) / (0.25 * around + 0.02), 0, 1)

def see_through(body, triangles):
    """Gives those triangles a material of their own, whose skin lets light through and whose veins hardly do."""
    solid = body.data.materials[0]
    glass = solid.copy()
    glass.name = solid.name + SUFFIX
    nodes, links = glass.node_tree.nodes, glass.node_tree.links
    bsdf = next(x for x in nodes if x.type == 'BSDF_PRINCIPLED')
    picture = bsdf.inputs['Base Color'].links[0].from_node
    image = picture.image
    pixels = np.empty(len(image.pixels), np.float32)
    image.pixels.foreach_get(pixels)
    pixels = pixels.reshape(image.size[1], image.size[0], 4)
    pixels[..., 3] = 0.38 + 0.55 * dark_lines(pixels[..., :3])
    # The picture came without room for alpha. The rest of the body shares the new one and ignores its alpha.
    clear = bpy.data.images.new('clear', *image.size, alpha=True)
    clear.alpha_mode = 'CHANNEL_PACKED'
    clear.pixels.foreach_set(pixels.ravel())
    clear.pack()
    name = image.name
    image.user_remap(clear)
    bpy.data.images.remove(image)
    clear.name = name
    links.new(picture.outputs['Alpha'], bsdf.inputs['Alpha'])
    body.data.materials.append(glass)
    slot = len(body.data.materials) - 1
    for i in np.flatnonzero(triangles):
        body.data.polygons[i].material_index = slot
