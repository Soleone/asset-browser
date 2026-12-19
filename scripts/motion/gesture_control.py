"""Two-beat Manny benchmark. Author local digit shapes, optionally solve the reaching arm."""
import math

from mathutils import Matrix, Quaternion, Vector

UP = Vector((0, 0, 1))


def frame(axis, normal):
    x = axis.normalized()
    y = normal.cross(x).normalized()
    return Matrix((x, y, x.cross(y))).transposed().to_quaternion()


def elbow_offset(direction, pole, a, b, distance):
    if not abs(a - b) < distance < a + b:
        raise ValueError('Wrist target outside arm reach')
    x = (a*a - b*b + distance*distance) / (2*distance)
    outward = (pole - direction * pole.dot(direction)).normalized()
    return direction * x + outward * math.sqrt(a*a - x*x)


def apply(rig, poses, plan, trial, targeted):
    keys = plan['keys']
    side, labels = plan[trial]['side'], plan[trial]['poses']
    direction = Vector(plan['target'])
    if (side not in ('l', 'r') or len(keys) != len(labels) or keys[0] != 0 or keys[-1] != len(poses) - 1
            or any(a >= b for a, b in zip(keys, keys[1:])) or labels[0] != 'source'
            or not set(labels[1:]) <= {'point', 'stop', 'fist'} or direction.length < .001 or abs(direction.z) > .001):
        raise ValueError('Expected timed hand poses and a horizontal target direction')
    direction.normalize()
    sign = 1 if side == 'r' else -1
    bones = rig.data.bones

    def name(part):
        return f'{part}_{side}'

    def rest(part):
        return bones[name(part)].head_local

    def local(part, parent, delta):
        bind = bones[name(part)].matrix_local.to_quaternion()
        return bind.inverted() @ parent.inverted() @ delta @ bind

    axis = (rest('middle_01') - rest('hand')).normalized()
    across = rest('index_01') - rest('pinky_01')
    normal = (across.cross(axis) * sign).normalized()
    thumbward = axis.cross(normal) * sign
    palm_bind = frame(axis, normal)

    def fingers(label):
        result = {}
        for finger, spread in [('index', .13), ('middle', .02), ('ring', -.08), ('pinky', -.21)]:
            curl = label == 'fist' or (label == 'point' and finger != 'index')
            forward = (axis + thumbward * (spread if label == 'stop' else 0)).normalized()
            parent = Quaternion()
            for i, degrees in enumerate((63, 151) if curl else (0, 0), 1):
                part = f'{finger}_0{i}'
                segment = rest(f'{finger}_0{i+1}') - rest(part)
                angle = math.radians(degrees)
                goal = forward * math.cos(angle) + normal * math.sin(angle)
                delta = segment.rotation_difference(goal)
                result[name(part)] = local(part, parent, delta)
                parent = delta
            # Terminal bone axes are not fingertip positions on this imported rig.
            fold = Quaternion(forward.cross(normal), math.radians(46 if curl else 0))
            result[name(f'{finger}_03')] = local(f'{finger}_03', parent, fold @ parent)
        parent = Quaternion()
        for i in (1, 2):
            part = f'thumb_0{i}'
            segment = rest(f'thumb_0{i+1}') - rest(part)
            if label == 'stop':
                goal = axis * .7 + thumbward * .65 + normal * .12
            else:
                goal = axis * .65 + normal * .8 if i == 1 else axis * .3 - thumbward * .85 + normal * .2
            delta = segment.rotation_difference(goal)
            result[name(part)] = local(part, parent, delta)
            parent = delta
        return result

    upper = rest('lowerarm') - rest('upperarm')
    lower = rest('hand') - rest('lowerarm')
    pole = direction.cross(UP) * sign - UP * 1.8
    distance = (upper.length + lower.length) * .945
    elbow = elbow_offset(direction, pole, upper.length, lower.length, distance)
    forearm = direction * distance - elbow
    shoulder_rot = upper.rotation_difference(elbow)
    # Rotate the forearm with the palm instead of dumping all axial twist into the wrist.
    hand_side = UP.cross(direction) * sign
    forearm_rot = frame(forearm, hand_side) @ frame(lower, thumbward).inverted()
    targets = {}
    for label in set(labels[1:]):
        target = fingers(label)
        if targeted:
            hand_rot = (frame(UP, direction) if label == 'stop' else frame(direction, -UP)) @ palm_bind.inverted()
            target[name('lowerarm')] = local('lowerarm', shoulder_rot, forearm_rot)
            target[name('hand')] = local('hand', forearm_rot, hand_rot)
        targets[label] = target

    for index, (_, _, rotations) in enumerate(poses):
        end = next(i for i in range(1, len(keys)) if index <= keys[i])
        t = (index - keys[end-1]) / (keys[end] - keys[end-1])
        weight = t*t*(3 - 2*t)
        start = targets.get(labels[end-1], rotations)
        for key, goal in targets[labels[end]].items():
            rotations[key] = start.get(key, Quaternion()).slerp(goal, weight)
        if targeted:
            parent = Quaternion()
            for bone in reversed(bones[name('upperarm')].parent_recursive):
                if bone.name in rotations:
                    bind = bone.matrix_local.to_quaternion()
                    parent = parent @ bind @ rotations[bone.name] @ bind.inverted()
            key = name('upperarm')
            goal = local('upperarm', parent, shoulder_rot)
            rotations[key] = rotations[key].slerp(goal, weight if end == 1 else 1)
