# Third-party notices

Supplydrop is under the [MIT License](LICENSE). It includes or builds on the work below, which keeps its own license.

## Included in the source and the app

- **Khronos Fox** (`mesh/creature/fox.npz`: skeleton, coarse skin and three clips, converted to NumPy arrays). Model by PixelMannen, [CC0](https://creativecommons.org/publicdomain/zero/1.0/). Rig and animation by tomkranis, glTF conversion by AsoboStudio and scurest, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). [Source](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Fox). Creatures made from it need the same credit, which is saved with each one.
- **Oligarchy theme** palette by Alexander Busse, MIT. Its license is in `web/src/components/soleone/theme/oligarchy.LICENSE`.
- **shadcn/ui** components (`web/src/components/ui`), copyright shadcn, [MIT](https://github.com/shadcn-ui/ui/blob/main/LICENSE.md).
- **Sample catalog** for the web demo: original work, [CC0](docs/showcase.md#sample-asset-provenance).

## Included in the app

- The web page's packages: `web/dist/licenses.md`, written by each build.
- **Geist** font, SIL Open Font License 1.1: `web/dist/geist-license.txt`.
- The server's packages: a license file in each folder of `node_modules`.
- Node.js: `NODE-LICENSE.txt`.

## Downloaded when a model is installed on Windows

[Libraries we built for Windows](mesh/windows/README.md): CoACD, CuMesh with cuBVH, FlexGEMM, o_voxel from TRELLIS.2, NATTEN, Kimodo and SOMA-X. Their licenses, and those of the code inside them, are in `licenses.zip` beside [the files](https://github.com/Soleone/supplydrop/releases/tag/windows-wheels-1).

## Not included

AI models, Blender, ffmpeg, Unreal Engine and Fab content are separate downloads under their own licenses. See the model licenses for [images and meshes](mesh/README.md#licenses), [motion](motion/README.md) and [sound](audio/README.md#model-licenses).
