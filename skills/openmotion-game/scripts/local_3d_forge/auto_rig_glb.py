"""
Automatic Anatomical Rigging & Animation Baking for Generated GLBs (local-3d-asset-forge):
- Mode 'humanoid':
    1. Measures actual mesh cross-sections to place a tailored 20-bone humanoid skeleton inside
       the mesh's exact shoulders, elbows, wrists, hips, knees, ankles, and head.
    2. Binds vertices with Smooth Top-3 Segment-Distance Gaussian Skinning + strict Left/Right
       anatomical limb isolation (works reliably on non-manifold/TripoSR meshes where Blender
       heat-diffusion ARMATURE_AUTO often fails!).
    3. Bakes clean procedural athletic humanoid 'Idle', 'Run', and 'Attack' skeletal clips.
- Mode 'quadruped':
    1. Places Body + 4 quadrant leg chains (FL, FR, BL, BR) from actual mesh geometry.
    2. Skins with Smooth Gaussian Skinning + bakes alternating scuttling 'Idle', 'Run', 'Attack'.
"""
import argparse
import math
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Euler, Matrix, Quaternion, Vector

argv = sys.argv[sys.argv.index('--') + 1:]
parser = argparse.ArgumentParser()
parser.add_argument('in_glb')
parser.add_argument('out_glb')
parser.add_argument('--mode', choices=['humanoid', 'quadruped'], default='humanoid')
parser.add_argument('--image-format', choices=['WEBP', 'JPEG', 'AUTO'], default='WEBP')
parser.add_argument('--draco', action='store_true', help='Enable Draco compression (omit for OpenGame worker-src none CSP)')
args = parser.parse_args(argv)

in_glb = Path(args.in_glb)
out_glb = Path(args.out_glb)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(in_glb))

meshes = [o for o in bpy.data.objects if o.type == 'MESH']
if not meshes:
    raise RuntimeError(f'No mesh in {in_glb}')
bpy.ops.object.select_all(action='DESELECT')
for m in meshes:
    m.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
if len(meshes) > 1:
    bpy.ops.object.join()
mesh_obj = bpy.context.view_layer.objects.active
mesh_obj.name = 'CharacterMesh'
bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
for o in list(bpy.data.objects):
    if o != mesh_obj:
        bpy.data.objects.remove(o, do_unlink=True)

verts = np.array([[v.co.x, v.co.y, v.co.z] for v in mesh_obj.data.vertices], dtype=np.float32)
xs, ys, zs = verts[:, 0], verts[:, 1], verts[:, 2]
z_min, z_max = float(zs.min()), float(zs.max())
h = max(1e-4, z_max - z_min)
x_span = float(xs.max() - xs.min())


def band_stats(z0_frac, z1_frac, x_filter=None):
    mask = (zs >= z_min + z0_frac * h) & (zs <= z_min + z1_frac * h)
    if x_filter is not None:
        mask = mask & x_filter
    pts = verts[mask]
    if len(pts) < 5:
        return 0.0, 0.0, z_min + 0.5 * (z0_frac + z1_frac) * h, 0.1
    return float(pts[:, 0].mean()), float(pts[:, 1].mean()), float(pts[:, 2].mean()), float(np.percentile(np.abs(pts[:, 0]), 90))


arm_data = bpy.data.armatures.new('Rig')
arm_obj = bpy.data.objects.new('Rig', arm_data)
bpy.context.collection.objects.link(arm_obj)
bpy.ops.object.select_all(action='DESELECT')
arm_obj.select_set(True)
bpy.context.view_layer.objects.active = arm_obj
bpy.ops.object.mode_set(mode='EDIT')
eb = arm_data.edit_bones


def add_bone(name, head, tail, parent_name=None, connect=False):
    b = eb.new(name)
    b.head = Vector(head)
    t = Vector(tail)
    if (t - b.head).length < 0.008:
        t = b.head + Vector((0, 0, 0.02))
    b.tail = t
    if parent_name and parent_name in eb:
        b.parent = eb[parent_name]
        b.use_connect = connect
    return b


if args.mode == 'humanoid':
    _, cy_hip, _, _ = band_stats(0.42, 0.54)
    _, cy_chest, _, _ = band_stats(0.62, 0.78)
    _, cy_head, _, _ = band_stats(0.84, 0.96)

    # Measure arm tip & leg span from actual mesh vertices
    arm_mask_l = (zs >= z_min + 0.44 * h) & (zs <= z_min + 0.80 * h) & (xs > 0.10 * x_span)
    arm_mask_r = (zs >= z_min + 0.44 * h) & (zs <= z_min + 0.80 * h) & (xs < -0.10 * x_span)
    if arm_mask_l.sum() > 20 and arm_mask_r.sum() > 20:
        l_pts = verts[arm_mask_l]
        r_pts = verts[arm_mask_r]
        hand_x = 0.5 * (float(np.percentile(l_pts[:, 0], 96)) + float(np.percentile(-r_pts[:, 0], 96)))
        hand_z = 0.5 * (float(l_pts[np.argmax(l_pts[:, 0]), 2]) + float(r_pts[np.argmin(r_pts[:, 0]), 2]))
        sh_x = max(0.08 * h, min(0.24 * h, hand_x * 0.42))
    else:
        hand_x = 0.36 * h
        hand_z = z_min + 0.52 * h
        sh_x = 0.14 * h

    sh_z = z_min + 0.75 * h
    elb_x = sh_x + (hand_x - sh_x) * 0.52
    elb_z = sh_z + (hand_z - sh_z) * 0.52

    leg_l = verts[(zs >= z_min + 0.04 * h) & (zs <= z_min + 0.38 * h) & (xs > 0.01)]
    leg_r = verts[(zs >= z_min + 0.04 * h) & (zs <= z_min + 0.38 * h) & (xs < -0.01)]
    hip_x = 0.5 * (float(np.median(leg_l[:, 0])) + float(np.median(-leg_r[:, 0]))) if (len(leg_l) > 20 and len(leg_r) > 20) else 0.09 * h
    hip_x = max(0.05 * h, min(0.18 * h, hip_x))

    z_hip = z_min + 0.49 * h
    z_sp = z_min + 0.57 * h
    z_sp1 = z_min + 0.66 * h
    z_sp2 = z_min + 0.76 * h
    z_neck = z_min + 0.83 * h
    z_head = z_min + 0.90 * h
    z_knee = z_min + 0.26 * h
    z_foot = z_min + 0.05 * h

    add_bone('Hips', (0, cy_hip, z_hip), (0, cy_hip, z_sp))
    add_bone('Spine', (0, cy_hip, z_sp), (0, cy_chest, z_sp1), 'Hips', True)
    add_bone('Spine1', (0, cy_chest, z_sp1), (0, cy_chest, z_sp2), 'Spine', True)
    add_bone('Spine2', (0, cy_chest, z_sp2), (0, cy_head, z_neck), 'Spine1', True)
    add_bone('Neck', (0, cy_head, z_neck), (0, cy_head, z_head), 'Spine2', True)
    add_bone('Head', (0, cy_head, z_head), (0, cy_head, z_max), 'Neck', True)

    for side, sx in [('Left', 1.0), ('Right', -1.0)]:
        add_bone(f'{side}Shoulder', (sx * 0.03 * h, cy_chest, sh_z), (sx * sh_x, cy_chest, sh_z), 'Spine2')
        add_bone(f'{side}Arm', (sx * sh_x, cy_chest, sh_z), (sx * elb_x, cy_chest, elb_z), f'{side}Shoulder', True)
        add_bone(f'{side}ForeArm', (sx * elb_x, cy_chest, elb_z), (sx * hand_x, cy_chest, hand_z), f'{side}Arm', True)
        add_bone(f'{side}Hand', (sx * hand_x, cy_chest, hand_z), (sx * (hand_x + 0.06 * h), cy_chest, hand_z - 0.03 * h), f'{side}ForeArm', True)

        add_bone(f'{side}UpLeg', (sx * hip_x, cy_hip, z_hip), (sx * hip_x, cy_hip, z_knee), 'Hips')
        add_bone(f'{side}Leg', (sx * hip_x, cy_hip, z_knee), (sx * hip_x, cy_hip, z_foot), f'{side}UpLeg', True)
        add_bone(f'{side}Foot', (sx * hip_x, cy_hip, z_foot), (sx * hip_x, cy_hip + 0.09 * h, z_min + 0.01 * h), f'{side}Leg', True)
else:
    # Quadruped 9-bone rig: Root + 4 two-segment legs (FL, FR, BL, BR)
    body_z = z_min + 0.56 * h
    add_bone('Body', (0, -0.12 * h, body_z), (0, 0.20 * h, body_z))
    for lname, sx, sy in [('FL', 1, 1), ('FR', -1, 1), ('BL', 1, -1), ('BR', -1, -1)]:
        q = verts[(xs * sx > 0.02) & (ys * sy > 0.02)]
        if len(q) > 20:
            tip_x = float(np.percentile(q[:, 0] * sx, 92)) * sx
            tip_y = float(np.percentile(q[:, 1] * sy, 92)) * sy
        else:
            tip_x, tip_y = sx * 0.45 * h, sy * 0.40 * h
        hip_p = (sx * 0.14 * h, sy * 0.14 * h, body_z)
        knee_p = (tip_x * 0.72, tip_y * 0.72, z_min + 0.48 * h)
        foot_p = (tip_x, tip_y, z_min + 0.03 * h)
        add_bone(f'Leg_{lname}_Up', hip_p, knee_p, 'Body')
        add_bone(f'Leg_{lname}_Lo', knee_p, foot_p, f'Leg_{lname}_Up', True)

bpy.ops.object.mode_set(mode='OBJECT')

# Smooth Top-3 Segment-Distance Gaussian Skinning with strict anatomical left/right limb isolation
mesh_obj.parent = arm_obj
arm_mod = mesh_obj.modifiers.new('Armature', 'ARMATURE')
arm_mod.object = arm_obj

bone_segs = []
for b in arm_obj.data.bones:
    mesh_obj.vertex_groups.new(name=b.name)
    bone_segs.append((b.name, b.head_local.copy(), b.tail_local.copy()))

sigma = max(0.045, 0.075 * h)
inv_2s2 = 1.0 / (2.0 * sigma * sigma)


def seg_dist_sq(p, a, b):
    ab = b - a
    ab_len2 = ab.length_squared
    if ab_len2 < 1e-8:
        return (p - a).length_squared
    t = max(0.0, min(1.0, (p - a).dot(ab) / ab_len2))
    proj = a + ab * t
    return (p - proj).length_squared


for vi, v in enumerate(mesh_obj.data.vertices):
    co = v.co
    scored = []
    for bname, head, tail in bone_segs:
        # Strict left/right anatomical separation prevents thigh-to-thigh or hand-to-hip mesh tearing
        if args.mode == 'humanoid':
            if bname.startswith('Left') and co.x < -0.02 * h:
                continue
            if bname.startswith('Right') and co.x > 0.02 * h:
                continue
            if ('Arm' in bname or 'Hand' in bname) and co.z < z_min + 0.36 * h:
                continue
            if ('Leg' in bname or 'Foot' in bname) and co.z > z_min + 0.56 * h:
                continue
        d2 = seg_dist_sq(co, head, tail)
        w = math.exp(-d2 * inv_2s2)
        scored.append((w, bname))
    scored.sort(reverse=True)
    top = scored[:3]
    wsum = sum(w for w, _ in top)
    if wsum < 1e-9:
        mesh_obj.vertex_groups[top[0][1]].add([vi], 1.0, 'REPLACE')
    else:
        for w, bname in top:
            nw = w / wsum
            if nw > 0.02:
                mesh_obj.vertex_groups[bname].add([vi], nw, 'REPLACE')

print(f"Smooth Gaussian-skinned {len(mesh_obj.data.vertices)} vertices across {len(bone_segs)} bones")

# Bake clean procedural Idle / Run / Attack animations (zero external dependency!)
arm_obj.animation_data_create()
bpy.ops.object.select_all(action='DESELECT')
arm_obj.select_set(True)
bpy.context.view_layer.objects.active = arm_obj
bpy.ops.object.mode_set(mode='POSE')


def reset_pose():
    for pb in arm_obj.pose.bones:
        pb.rotation_mode = 'XYZ'
        pb.location = (0, 0, 0)
        pb.rotation_euler = (0, 0, 0)
        pb.scale = (1, 1, 1)


def set_euler(bname, rx, ry, rz):
    pb = arm_obj.pose.bones.get(bname)
    if pb:
        pb.rotation_mode = 'XYZ'
        pb.rotation_euler = (rx, ry, rz)


def bake_clip(name, frames, pose_fn):
    act = bpy.data.actions.new(name=name)
    arm_obj.animation_data.action = act
    for f in range(frames + 1):
        t = (f / float(frames)) * math.pi * 2.0
        reset_pose()
        pose_fn(t, f / float(frames))
        for pb in arm_obj.pose.bones:
            pb.keyframe_insert('rotation_euler', frame=f + 1)
            if pb.name in ('Hips', 'Body'):
                pb.keyframe_insert('location', frame=f + 1)
    track = arm_obj.animation_data.nla_tracks.new()
    track.name = name
    track.strips.new(name, 1, act)
    track.mute = True


if args.mode == 'humanoid':
    def pose_idle(t, _u):
        s = math.sin(t)
        arm_obj.pose.bones['Hips'].location = (0, 0, s * 0.012 * h)
        set_euler('Spine', 0.05 + s * 0.03, 0, 0)
        set_euler('Spine1', 0.04 + s * 0.025, 0, 0)
        set_euler('Head', -0.04 - s * 0.02, math.sin(t * 0.5) * 0.05, 0)
        set_euler('LeftArm', 0.12, 0, -0.35 - s * 0.04)
        set_euler('RightArm', 0.12, 0, 0.35 + s * 0.04)
        set_euler('LeftForeArm', 0.28, 0, -0.15)
        set_euler('RightForeArm', 0.28, 0, 0.15)

    def pose_run(t, _u):
        s = math.sin(t)
        c = math.cos(t)
        arm_obj.pose.bones['Hips'].location = (0, 0, abs(s) * 0.045 * h - 0.02 * h)
        set_euler('Hips', 0.12, s * 0.12, -s * 0.06)
        set_euler('Spine', 0.14, -s * 0.10, 0)
        set_euler('Spine2', 0.06, -s * 0.12, 0)
        set_euler('LeftUpLeg', s * 0.68, 0, 0)
        set_euler('LeftLeg', max(0.0, -c) * 0.85, 0, 0)
        set_euler('RightUpLeg', -s * 0.68, 0, 0)
        set_euler('RightLeg', max(0.0, c) * 0.85, 0, 0)
        set_euler('LeftArm', -s * 0.65, 0, -0.45)
        set_euler('LeftForeArm', 0.55 + max(0.0, -s) * 0.35, 0, 0)
        set_euler('RightArm', s * 0.65, 0, 0.45)
        set_euler('RightForeArm', 0.55 + max(0.0, s) * 0.35, 0, 0)

    def pose_attack(_t, u):
        # Windup (0..0.38) -> Heavy forward slash/slam (0.38..0.68) -> Follow-through recovery (0.68..1.0)
        if u < 0.38:
            k = u / 0.38
            set_euler('Spine', -0.18 * k, -0.45 * k, 0)
            set_euler('RightArm', -1.25 * k, 0, 0.55 * k)
            set_euler('RightForeArm', 0.65 * k, 0, 0)
            set_euler('LeftArm', 0.35 * k, 0, -0.35)
        elif u < 0.68:
            k = (u - 0.38) / 0.30
            set_euler('Spine', -0.18 + 0.54 * k, -0.45 + 1.05 * k, 0)
            set_euler('RightArm', -1.25 + 2.35 * k, 0, 0.55 - 0.95 * k)
            set_euler('RightForeArm', 0.65 - 0.35 * k, 0, 0)
            set_euler('LeftArm', 0.35 - 0.75 * k, 0, -0.45)
        else:
            k = (u - 0.68) / 0.32
            inv = 1.0 - k
            set_euler('Spine', 0.36 * inv, 0.60 * inv, 0)
            set_euler('RightArm', 1.10 * inv, 0, -0.40 * inv + 0.35 * k)
            set_euler('RightForeArm', 0.30 * inv, 0, 0)
            set_euler('LeftArm', -0.40 * inv, 0, -0.35)

    bake_clip('Idle', 30, pose_idle)
    bake_clip('Run', 24, pose_run)
    bake_clip('Attack', 24, pose_attack)
else:
    def q_idle(t, _u):
        s = math.sin(t)
        arm_obj.pose.bones['Body'].location = (0, 0, s * 0.025 * h)
        for ln in ('FL', 'FR', 'BL', 'BR'):
            set_euler(f'Leg_{ln}_Up', s * 0.06, 0, 0)

    def q_run(t, _u):
        arm_obj.pose.bones['Body'].location = (0, 0, abs(math.sin(t * 2)) * 0.04 * h)
        set_euler('Body', 0, math.sin(t) * 0.08, 0)
        for ln, phase in [('FL', 0.0), ('BR', 0.0), ('FR', math.pi), ('BL', math.pi)]:
            s = math.sin(t + phase)
            c = math.cos(t + phase)
            set_euler(f'Leg_{ln}_Up', s * 0.42, 0, c * 0.32)
            set_euler(f'Leg_{ln}_Lo', max(0.0, c) * 0.48, 0, 0)

    def q_attack(_t, u):
        pounce = math.sin(u * math.pi)
        arm_obj.pose.bones['Body'].location = (0, pounce * 0.14 * h, pounce * 0.12 * h)
        set_euler('Body', -pounce * 0.35, 0, 0)
        for ln in ('FL', 'FR'):
            set_euler(f'Leg_{ln}_Up', -pounce * 0.75, 0, 0)

    bake_clip('Idle', 24, q_idle)
    bake_clip('Run', 18, q_run)
    bake_clip('Attack', 20, q_attack)

arm_obj.animation_data.action = None
bpy.ops.object.mode_set(mode='OBJECT')

out_glb.parent.mkdir(parents=True, exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=str(out_glb),
    export_format='GLB',
    export_yup=True,
    export_texcoords=True,
    export_normals=True,
    export_materials='EXPORT',
    export_animations=True,
    export_skins=True,
    export_nla_strips=True,
    export_image_format=args.image_format,
    export_image_quality=92,
    export_draco_mesh_compression_enable=args.draco,
    export_draco_mesh_compression_level=6,
)
print(
    f"RIGGED & ANIMATED ({args.mode}) {in_glb.name} -> {out_glb.name}: "
    f"{[a.name for a in bpy.data.actions]}, {out_glb.stat().st_size/1024:.1f} KB"
)
