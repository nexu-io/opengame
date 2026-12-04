"""
Calibrated Orthographic Guide Renderer for Multi-View Texture Fusion:
Renders exact orthographic clay views + pure black-on-white silhouette masks from a normalized GLB
for back (180 deg), left (-90 deg), right (+90 deg), and/or front (0 deg) views.
Saves camera_meta.json alongside the PNGs so fuse_multiview_texture.py uses 100% identical calibration!
"""
import argparse
import json
import math
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
parser = argparse.ArgumentParser()
parser.add_argument('in_glb')
parser.add_argument('out_dir')
parser.add_argument('--views', default='back', help='Comma-separated views: back,left,right,front')
parser.add_argument('--ortho-scale', type=float, default=1.25)
parser.add_argument('--center-z', type=float, default=0.50)
parser.add_argument('--size', type=int, default=1024)
args = parser.parse_args(argv)

in_glb = Path(args.in_glb)
out_dir = Path(args.out_dir)
out_dir.mkdir(parents=True, exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(in_glb))

meshes = [o for o in bpy.data.objects if o.type == 'MESH']
if not meshes:
    raise RuntimeError(f'No meshes in {in_glb}')

bpy.context.view_layer.update()
bpy.ops.object.select_all(action='DESELECT')
for m in meshes:
    m.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
if len(meshes) > 1:
    bpy.ops.object.join()
mesh_obj = bpy.context.view_layer.objects.active
bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
for o in list(bpy.data.objects):
    if o != mesh_obj:
        bpy.data.objects.remove(o, do_unlink=True)

# Neutral light-grey clay material (zero glare, clean contour shading for AI painting reference)
clay_mat = bpy.data.materials.new('ClayGuideMat')
clay_mat.use_nodes = True
bsdf = clay_mat.node_tree.nodes.get('Principled BSDF')
bsdf.inputs['Base Color'].default_value = (0.58, 0.58, 0.62, 1.0)
bsdf.inputs['Roughness'].default_value = 0.85
bsdf.inputs['Metallic'].default_value = 0.0

mask_mat = bpy.data.materials.new('MaskMat')
mask_mat.use_nodes = True
mnt = mask_mat.node_tree
mnt.nodes.clear()
mout = mnt.nodes.new('ShaderNodeOutputMaterial')
memit = mnt.nodes.new('ShaderNodeEmission')
memit.inputs['Color'].default_value = (0.0, 0.0, 0.0, 1.0)
memit.inputs['Strength'].default_value = 1.0
mnt.links.new(memit.outputs['Emission'], mout.inputs['Surface'])

scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = 16
scene.render.resolution_x = args.size
scene.render.resolution_y = args.size
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGB'
scene.view_settings.view_transform = 'Standard'

world = bpy.data.worlds.new('WhiteWorld')
scene.world = world
world.use_nodes = True
bg = world.node_tree.nodes.get('Background')
bg.inputs['Color'].default_value = (1.0, 1.0, 1.0, 1.0)
bg.inputs['Strength'].default_value = 1.0

# Soft orthographic studio key + fill lights
for name, loc, energy in [
    ('Key', (2.0, -3.0, 2.5), 3.0),
    ('Fill', (-2.5, 2.5, 1.5), 1.6),
    ('BackKey', (-2.0, -3.0, 1.8), 2.0),
]:
    ld = bpy.data.lights.new(name, type='SUN')
    ld.energy = energy
    lo = bpy.data.objects.new(name, ld)
    lo.location = loc
    direction = Vector((0.0, 0.0, args.center_z)) - Vector(loc)
    lo.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
    scene.collection.objects.link(lo)

cam_data = bpy.data.cameras.new('OrthoCam')
cam_data.type = 'ORTHO'
cam_data.ortho_scale = args.ortho_scale
cam_obj = bpy.data.objects.new('OrthoCam', cam_data)
scene.collection.objects.link(cam_obj)
scene.camera = cam_obj

# View definitions in Blender Z-up space where TripoSR Front faces +Y:
#   front: camera at (0, +2.5, cz) looking -Y
#   back:  camera at (0, -2.5, cz) looking +Y
#   right: camera at (+2.5, 0, cz) looking -X
#   left:  camera at (-2.5, 0, cz) looking +X
VIEW_CAM_POS = {
    'front': (0.0, 2.5, args.center_z),
    'back':  (0.0, -2.5, args.center_z),
    'right': (2.5, 0.0, args.center_z),
    'left':  (-2.5, 0.0, args.center_z),
}

requested = [v.strip().lower() for v in args.views.split(',') if v.strip()]
stem = in_glb.stem
meta = {
    'source_glb': str(in_glb),
    'ortho_scale': args.ortho_scale,
    'center_z': args.center_z,
    'size': args.size,
    'views': {},
}

target = Vector((0.0, 0.0, args.center_z))
for vname in requested:
    if vname not in VIEW_CAM_POS:
        raise ValueError(f'Unknown view "{vname}". Valid: front, back, left, right')
    cam_pos = Vector(VIEW_CAM_POS[vname])
    cam_obj.location = cam_pos
    cam_obj.rotation_euler = (target - cam_pos).to_track_quat('-Z', 'Y').to_euler()

    # 1. Clay shaded guide
    mesh_obj.data.materials.clear()
    mesh_obj.data.materials.append(clay_mat)
    clay_path = out_dir / f'{stem}_{vname}_clay.png'
    scene.render.filepath = str(clay_path)
    bpy.ops.render.render(write_still=True)

    # 2. Pure binary silhouette mask (black subject on pure #FFFFFF background)
    mesh_obj.data.materials.clear()
    mesh_obj.data.materials.append(mask_mat)
    scene.cycles.samples = 4
    mask_path = out_dir / f'{stem}_{vname}_mask.png'
    scene.render.filepath = str(mask_path)
    bpy.ops.render.render(write_still=True)
    scene.cycles.samples = 16

    meta['views'][vname] = {
        'clay': str(clay_path),
        'mask': str(mask_path),
        'cam_pos': list(VIEW_CAM_POS[vname]),
    }

meta_path = out_dir / f'{stem}_camera_meta.json'
meta_path.write_text(json.dumps(meta, indent=2), encoding='utf-8')
print(f"RENDERED GUIDES for {in_glb.name} ({', '.join(requested)}) -> {out_dir} (meta: {meta_path.name})")
