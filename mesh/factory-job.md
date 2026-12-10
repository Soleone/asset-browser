# Generate meshes into an asset-browser pack

## Request

<!-- Replace this comment: what to make, props or characters, how many, the pack name, and any style to match.
Example: 6 props for a ruined crypt (urns, a broken coffin, candles on a stand, a bone pile, a cracked grave marker,
an iron brazier), in the pack "Crypt Props", worn dark stone and iron, low fantasy. -->

## How

You run on the machine with the GPU. Nothing in this repository changes: make no commits and open no pull request.
`asset-browser` on the PATH writes into the user's catalog.

1. Create the pack if `asset-browser packs custom` doesn't list it: `asset-browser packs create "<pack>"`.
2. Write one description per asset: one object or one character, what it is made of and its condition, no scene, no
   background, no camera words. For a prop, also decide its real height in meters.
3. For each asset, draw references: `asset-browser generate "<description>" --kind prop|character --takes 4`. Look at
   every image it lists and pick the one that matches best with the whole object in view and nothing cut off. If none
   fits, change the description once and draw again.
4. Build the pick: `asset-browser generate "<description>" --kind prop|character --pack "<pack>" --image <picked>`,
   plus `--height <m>` for a prop. A prop takes about 6 minutes, a character about 13; run one build at a time. Look
   at the render it saves next to the GLB (`<name>-preview.png` in the pack). If it is clearly broken (missing parts,
   a flat slab, holes through it), build once more from your next best take and say in the result which one to delete.
5. Report progress with `factory step "<asset>" --done N --of M`, and each reference you picked for the user with
   `factory ask "<asset>: picked <image> because <why>" --assume "keep it"`.
6. Finish with `factory result`: the pack, what was made, what failed and why, and
   `--unverified "not imported into a project or seen in Unreal"`.
