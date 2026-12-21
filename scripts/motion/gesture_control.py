"""Timed Manny benchmark. Author local digit shapes, optionally solve the reaching arm."""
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


def quiet_turn(bones, poses, strength, axis='world'):
    """Reduce shoulder-line yaw relative to frame zero, keeping the head facing as before."""
    if not 0 <= strength <= 1:
        raise ValueError('Expected turn reduction between zero and one')
    if axis not in ('world', 'local'):
        raise ValueError('Expected quietTurnAxis to be world or local')
    chain = ['spine_01', 'spine_02', 'spine_03', 'neck_01']
    for index, (_, _, rotations) in enumerate(poses):
        world = {}
        for key in ['pelvis', *chain, 'clavicle_l', 'clavicle_r']:
            bone = bones[key]
            parent = bone.parent
            while parent and parent.name not in world:
                parent = parent.parent
            bind = bone.matrix_local.to_quaternion()
            rotation = bind @ rotations[key] @ bind.inverted()
            world[key] = world[parent.name] @ rotation if parent else rotation

        line = world['spine_03'] @ (bones['clavicle_l'].head_local - bones['clavicle_r'].head_local)
        for side, sign in [('l', 1), ('r', -1)]:
            clavicle = f'clavicle_{side}'
            offset = bones[f'upperarm_{side}'].head_local - bones[clavicle].head_local
            line += (world[clavicle] @ offset) * sign
        yaw = math.atan2(line.y, line.x)
        if index == 0:
            initial = yaw
        correction = strength * math.remainder(initial - yaw, math.tau)
        # Share the turn across the spine, then cancel it at the neck.
        parent = world['pelvis']
        for key, fraction in zip(chain, (1/3, 2/3, 1, 0)):
            bind = bones[key].matrix_local.to_quaternion()
            turn = Quaternion(UP, correction * fraction)
            goal = world[key] @ turn if axis == 'local' else turn @ world[key]
            rotations[key] = bind.inverted() @ parent.inverted() @ goal @ bind
            parent = goal


def damp_roll(bones, poses, strength, chain=('spine_01', 'spine_02', 'spine_03', 'neck_01', 'head')):
    """Reduce world lateral roll around forward/back Y on spine, neck, and head."""
    if not 0 <= strength <= 1:
        raise ValueError('Expected rollDamp between zero and one')
    if strength == 0:
        return
    forward = Vector((0, 1, 0))
    chains = {key: [b for b in reversed(bones[key].parent_recursive)] for key in chain}
    def world_delta(key, rotations):
        parent = Quaternion()
        for bone in chains[key]:
            if bone.name in rotations:
                b_bind = bone.matrix_local.to_quaternion()
                parent = parent @ b_bind @ rotations[bone.name] @ b_bind.inverted()
        bind = bones[key].matrix_local.to_quaternion()
        return parent, bind, parent @ bind @ rotations[key] @ bind.inverted()

    for _, _, rotations in poses:
        # Target each bone's damped fraction of its ORIGINAL world roll, so
        # damping a parent never amplifies an oppositely-rolled child (S-curve).
        target_rolls = {}
        for key in chain:
            if key not in rotations:
                continue
            _, _, orig = world_delta(key, rotations)
            orig_up = orig @ UP
            target_rolls[key] = (1.0 - strength) * math.atan2(orig_up.x, orig_up.z)
        for key in chain:
            if key not in target_rolls:
                continue
            parent, bind, cur = world_delta(key, rotations)
            up = cur @ UP
            theta = math.atan2(up.x, up.z)
            goal = Quaternion(forward, target_rolls[key] - theta) @ cur
            rotations[key] = bind.inverted() @ parent.inverted() @ goal @ bind


def limit_clavicle(bones, poses, side, max_deg):
    """Soft-cap excessive upward clavicle elevation relative to rest, keeping depression and protraction."""
    if max_deg <= 0:
        raise ValueError('Expected positive clavicleMaxElev in degrees')
    clav_key = f'clavicle_{side}'
    upper_key = f'upperarm_{side}'
    bind = bones[clav_key].matrix_local.to_quaternion()
    rest_vec = bones[upper_key].head_local - bones[clav_key].head_local
    rest_elev = math.atan2(rest_vec.z, math.hypot(rest_vec.x, rest_vec.y))
    limit = math.radians(max_deg)
    for _, _, rotations in poses:
        rel = bind @ rotations[clav_key] @ bind.inverted()
        cur = rel @ rest_vec
        horiz = math.hypot(cur.x, cur.y)
        elev = math.atan2(cur.z, horiz) - rest_elev
        if elev <= 0:
            continue
        target_elev = rest_elev + limit * math.tanh(elev / limit)
        scale = math.cos(target_elev) * cur.length / max(horiz, 1e-6)
        goal = Vector((cur.x * scale, cur.y * scale, math.sin(target_elev) * cur.length))
        new_rel = cur.rotation_difference(goal) @ rel
        rotations[clav_key] = bind.inverted() @ new_rel @ bind


def clear_off_hand(bones, poses, side, degrees):
    """Swing the resting non-acting arm outward from the shoulder around the chest forward/back axis."""
    if not 0 <= degrees <= 30:
        raise ValueError('Expected offHandClear between 0 and 30 degrees')
    if degrees == 0:
        return
    other = 'l' if side == 'r' else 'r'
    upper_key = f'upperarm_{other}'
    bind = bones[upper_key].matrix_local.to_quaternion()
    angle = math.radians(-degrees if other == 'l' else degrees)
    chain = [b for b in reversed(bones[upper_key].parent_recursive)]
    for _, _, rotations in poses:
        parent = Quaternion()
        spine = Quaternion()
        for bone in chain:
            if bone.name in rotations:
                b_bind = bone.matrix_local.to_quaternion()
                parent = parent @ b_bind @ rotations[bone.name] @ b_bind.inverted()
                if bone.name == 'spine_03':
                    spine = parent.copy()
        axis = spine @ Vector((0, 1, 0))
        cur = parent @ bind @ rotations[upper_key] @ bind.inverted()
        goal = Quaternion(axis, angle) @ cur
        rotations[upper_key] = bind.inverted() @ parent.inverted() @ goal @ bind


def planted_stance(bones, poses, width):
    """Stationary full Manny only. Keep the opening shoe angles and the animated spine in world space."""
    def rest(key):
        return bones[key].head_local

    def basis(key):
        return bones[key].matrix_local.to_quaternion()

    def delta(key, rotations):
        bind = basis(key)
        return bind @ rotations[key] @ bind.inverted()

    def set_delta(key, rotation):
        bind = basis(key)
        rotations[key] = bind.inverted() @ rotation @ bind

    first = poses[0][2]
    shoes = {}
    for side in ('r', 'l'):
        shoes[side] = (delta('pelvis', first) @ delta('thigh_' + side, first)
                       @ delta('calf_' + side, first) @ delta('foot_' + side, first))

    # Full Manny's opening shoe pitch leaves 86.5 mm from sole to ankle.
    ankle_height = .0865
    for root, shift, rotations in poses:
        # Retain a little sway without carrying the pelvis onto one leg.
        sway = (root + shift) * .15
        root.zero()
        shift[:] = (sway.x, sway.y, ankle_height + .8715 - rest('pelvis').z)
        set_delta('spine_01', delta('pelvis', rotations) @ delta('spine_01', rotations))
        rotations['pelvis'] = Quaternion()
        for side, sign in [('r', -1), ('l', 1)]:
            thigh, calf, foot = [part + '_' + side for part in ('thigh', 'calf', 'foot')]
            upper = rest(calf) - rest(thigh)
            lower = rest(foot) - rest(calf)
            ankle = Vector((sign * width / 2, .01, ankle_height)) - rest(thigh) - shift
            knee = elbow_offset(ankle.normalized(), Vector((sign * .15, -1, 0)),
                                upper.length, lower.length, ankle.length)
            femur = upper.rotation_difference(knee)
            shin = lower.rotation_difference(ankle - knee)
            set_delta(thigh, femur)
            set_delta(calf, femur.inverted() @ shin)
            set_delta(foot, shin.inverted() @ shoes[side])


DEFAULT_CONTROLS = {
    'quietTurnAxis': 'local',
    'rollDamp': 0.75,
    'clavicleMaxElev': 14,
    'offHandClear': 8,
}


def resolve_controls(plan, path):
    """Resolve posture controls: good defaults by default, or legacy M26-M28 parity via profile='legacy'."""
    profile = plan.get('profile', 'default')
    if profile not in ('default', 'legacy'):
        raise ValueError('Expected profile to be default or legacy')
    if profile == 'legacy':
        return {
            'quietTurnAxis': plan.get('quietTurnAxis', 'world'),
            'rollDamp': plan.get('rollDamp', 0),
            'clavicleMaxElev': plan.get('clavicleMaxElev'),
            'offHandClear': plan.get('offHandClear', 0),
        }
    # Cap clavicle shrug only when authored wrist targets stay at or below shoulder height (drop >= 0).
    chest_height = all(drop >= 0 for _, drop in path[1:])
    default_clav = DEFAULT_CONTROLS['clavicleMaxElev'] if chest_height else None
    return {
        'quietTurnAxis': plan.get('quietTurnAxis', DEFAULT_CONTROLS['quietTurnAxis']),
        'rollDamp': plan.get('rollDamp', DEFAULT_CONTROLS['rollDamp']),
        'clavicleMaxElev': plan['clavicleMaxElev'] if 'clavicleMaxElev' in plan else default_clav,
        'offHandClear': plan.get('offHandClear', DEFAULT_CONTROLS['offHandClear']),
    }


def apply(rig, poses, plan, trial, targeted):
    keys = plan['keys']
    side, labels = plan[trial]['side'], plan[trial]['poses']
    direction = Vector(plan['target'])
    if (side not in ('l', 'r') or len(keys) != len(labels) or keys[0] != 0 or keys[-1] != len(poses) - 1
            or any(a >= b for a, b in zip(keys, keys[1:])) or labels[0] != 'source'
            or not set(labels[1:]) <= {'point', 'stop', 'fist', 'offer', 'draw'} or direction.length < .001 or abs(direction.z) > .001):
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
            forward = (axis + thumbward * (spread if label in ('stop', 'offer') else 0)).normalized()
            angles = (63, 151, 46) if curl else (0, 0, 0)
            if label == 'offer':
                angles = (6, 17, 6)
            elif label == 'draw':
                angles = (59, 123, 26)
            parent = Quaternion()
            for i, degrees in enumerate(angles[:2], 1):
                part = f'{finger}_0{i}'
                segment = rest(f'{finger}_0{i+1}') - rest(part)
                angle = math.radians(degrees)
                goal = forward * math.cos(angle) + normal * math.sin(angle)
                delta = segment.rotation_difference(goal)
                result[name(part)] = local(part, parent, delta)
                parent = delta
            # Terminal bone axes are not fingertip positions on this imported rig.
            fold = Quaternion(forward.cross(normal), math.radians(angles[2]))
            result[name(f'{finger}_03')] = local(f'{finger}_03', parent, fold @ parent)
        parent = Quaternion()
        for i in (1, 2):
            part = f'thumb_0{i}'
            segment = rest(f'thumb_0{i+1}') - rest(part)
            if label in ('stop', 'offer', 'draw'):
                goal = axis * .7 + thumbward * .65 + normal * .12
            else:
                goal = axis * .65 + normal * .8 if i == 1 else axis * .3 - thumbward * .85 + normal * .2
            delta = segment.rotation_difference(goal)
            result[name(part)] = local(part, parent, delta)
            parent = delta
        return result

    upper = rest('lowerarm') - rest('upperarm')
    lower = rest('hand') - rest('lowerarm')
    pole = direction.cross(UP) * sign * plan.get('elbowOut', 1) - UP * 1.8
    # Shoulder-relative forward reach and drop, both in fractions of arm length.
    path = plan.get('wrist', [(.945, 0)] * len(keys))
    if len(path) != len(keys):
        raise ValueError('Expected one wrist offset per pose key')
    controls = resolve_controls(plan, path)
    if targeted and 'quietTurn' in plan:
        quiet_turn(bones, poses, plan['quietTurn'], controls['quietTurnAxis'])
    if targeted and controls['rollDamp']:
        damp_roll(bones, poses, controls['rollDamp'])
    if targeted and controls['clavicleMaxElev'] is not None:
        limit_clavicle(bones, poses, side, controls['clavicleMaxElev'])
    targets = [None]
    shoulders = [None]
    for label, (reach, drop) in zip(labels[1:], path[1:]):
        target = fingers(label)
        if targeted:
            wrist = (direction * reach - UP * drop) * (upper.length + lower.length)
            elbow = elbow_offset(wrist.normalized(), pole, upper.length, lower.length, wrist.length)
            shoulder_rot = upper.rotation_difference(elbow)
            shoulders.append(shoulder_rot)
            # Rotate the forearm with the palm instead of dumping all axial twist into the wrist.
            hand_side = UP.cross(direction) * sign
            if label in ('offer', 'draw'):
                hand_side = -hand_side
                tilt = math.radians(26 if label == 'draw' else 6)
                palm = frame(direction * math.cos(tilt) + UP * math.sin(tilt), UP)
            else:
                palm = frame(UP, direction) if label == 'stop' else frame(direction, -UP)
            forearm_rot = frame(wrist - elbow, hand_side) @ frame(lower, thumbward).inverted()
            hand_rot = palm @ palm_bind.inverted()
            target[name('lowerarm')] = local('lowerarm', shoulder_rot, forearm_rot)
            target[name('hand')] = local('hand', forearm_rot, hand_rot)
        targets.append(target)

    for index, (_, _, rotations) in enumerate(poses):
        end = next(i for i in range(1, len(keys)) if index <= keys[i])
        t = (index - keys[end-1]) / (keys[end] - keys[end-1])
        weight = t*t*(3 - 2*t)
        start = targets[end-1] or rotations
        for key, goal in targets[end].items():
            rotations[key] = start.get(key, Quaternion()).slerp(goal, weight)
        if targeted:
            parent = Quaternion()
            for bone in reversed(bones[name('upperarm')].parent_recursive):
                if bone.name in rotations:
                    bind = bone.matrix_local.to_quaternion()
                    parent = parent @ bind @ rotations[bone.name] @ bind.inverted()
            key = name('upperarm')
            shoulder = shoulders[end] if end == 1 else shoulders[end-1].slerp(shoulders[end], weight)
            goal = local('upperarm', parent, shoulder)
            rotations[key] = rotations[key].slerp(goal, weight if end == 1 else 1)
    if targeted and controls['offHandClear']:
        clear_off_hand(bones, poses, side, controls['offHandClear'])
    if targeted and 'stanceWidth' in plan:
        planted_stance(bones, poses, plan['stanceWidth'])
