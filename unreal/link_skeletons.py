"""Lets a project's characters play clips that came with another copy of their skeleton.

fetch sends this file with a call to link_skeletons(character, others) appended, all package names. Runs inside the
project's editor through MCP, after the clips were copied.
"""
import math

import unreal


def rest_turns(skeleton):
    pose = unreal.AnimPoseExtensions.get_reference_pose(skeleton)
    turns = {}
    for bone in pose.get_bone_names():
        q = pose.get_bone_pose(bone, unreal.AnimPoseSpaces.LOCAL).rotation
        turns[str(bone)] = (q.x, q.y, q.z, q.w)
    return turns


def rests_alike(wanted, found):
    """Unreal links any two skeletons, but a clip only looks right on one with the same bones at rest: the arms and
    fingers of the UE4 mannequin rest up to 38 degrees away from those of UE5, and need retargeting instead."""
    return all(bone in found and 2 * math.degrees(math.acos(min(1, abs(sum(a * b for a, b in zip(turn, found[bone])))))) < 1
               for bone, turn in wanted.items())


def link_skeletons(character, others):
    skeleton = unreal.load_asset(character)
    if not isinstance(skeleton, unreal.Skeleton):
        raise RuntimeError(f"characterSkeleton {character} is not a skeleton in the project")
    wanted = rest_turns(skeleton)
    linked, warnings = [], []
    for other in others:
        found = unreal.load_asset(other)
        if not isinstance(found, unreal.Skeleton):
            warnings.append(f"Could not load the skeleton {other}")
        elif rests_alike(wanted, rest_turns(found)):
            linked.append(found)
        else:
            warnings.append(f"Clips on {other} need retargeting to play on your characters: its bones differ from {character}")
    if linked:
        # Saving would also save what someone is in the middle of changing.
        dirty = unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages()
        unsaved = character in [package.get_name() for package in dirty]
        skeleton.modify()
        skeleton.set_editor_property("compatible_skeletons", [*skeleton.get_editor_property("compatible_skeletons"), *linked])
        if unsaved or not unreal.EditorAssetLibrary.save_loaded_asset(skeleton):
            warnings.append(f"Save {character} in Unreal to keep its new compatible skeletons")
    return {"linked": [found.get_package().get_name() for found in linked], "warnings": warnings}
