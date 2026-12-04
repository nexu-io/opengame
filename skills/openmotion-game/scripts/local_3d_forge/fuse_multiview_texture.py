"""
Multi-View Visibility-Weighted Texture Fusion:
Projects any combination of calibrated HD orthographic views (--back, --left, --right, --front)
onto an existing HD GLB using:
  1. World-space transform normalization matching render_ortho_guides.py
  2. Exact BVHTree ray-cast occlusion testing (arms/weapons never bleed onto torso!)
  3. Bilinear anti-aliased image sampling (zero nearest-neighbor stairstepping!)
  4. Smooth normal-incidence weighting so every surface picks the sharpest unoccluded view
     and grazing seams blend smoothly with zero hard cuts!
"""
import argparse
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index('--') + 1:]
parser = argparse.ArgumentParser()
parser.add_argument('in_glb')
parser.add_argument('out_glb')
parser.add_argument('--back', default='', help='Calibrated 180-deg back view PNG (white bg)')
parser.add_argument('--front', default='', help='Optional calibrated 0-deg front view PNG (white bg)')
parser.add_argument('--right', default='', help='Optional calibrated +90-deg right view PNG (white bg)')
parser.add_argument('--left', default='', help='Optional calibrated -90-deg left view PNG (white bg)')
parser.add_argument('--ortho-scale', type=float, default=1.25)
parser.add_argument('--center-z', type=float, default=0.50)
parser.add_argument('--white-thresh', type=float, default=0.96, help='RGB threshold above which pixel is treated as background')
parser.add_argument('--feather-min', type=float, default=0.08, help='Minimum normal alignment dot product to begin blending')
parser.add_argument('--feather-full', type=float, default=0.45, help='Normal alignment dot product for full view weight')
parser.add_argument('--extract-emissive', action='store_true')
parser.add_argument('--image-format', choices=['WEBP', 'JPEG', 'AUTO'], default='WEBP')
parser.add_argument('--draco', action='store_true', help='Enable Draco compression (omit for OpenGame worker-src none CSP)')
args = parser.parse_args(argv)

view_paths = {
    'back': args.back,
    'front': args.front,
    'right': args.right,
    'left': args.left,
}
active_views = {k: Path(v) for k, v in view_paths.items() if v}
if not active_views:
    raise RuntimeError('Specify at least one view PNG via --back, --left, --right, or --front.')

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=args.in_glb)
meshes = [o for o in bpy.data.objects if o.type == 'MESH']
if not meshes:
    raise RuntimeError(f'No mesh found in {args.in_glb}')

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

mat = mesh_obj.data.materials[0]
nt = mat.node_tree
bsdf_src = nt.nodes.get('Principled BSDF')
base_tex_node = None
if bsdf_src and bsdf_src.inputs.get('Base Color') and bsdf_src.inputs['Base Color'].is_linked:
    src_n = bsdf_src.inputs['Base Color'].links[0].from_node
    if src_n.type == 'TEX_IMAGE':
        base_tex_node = src_n
if base_tex_node is None:
    base_tex_node = next(n for n in nt.nodes if n.type == 'TEX_IMAGE' and n.image and 'emissive' not in n.image.name.lower())
base_img = base_tex_node.image
tw, th = base_img.size[0], base_img.size[1]
base_px = np.array(base_img.pixels[:], dtype=np.float32).reshape((th, tw, 4))

# View camera basis vectors in Blender Z-up space (matching render_ortho_guides.py):
#   cam_dir = unit vector FROM surface TOWARD camera
#   right_v = unit vector pointing toward +U (image right)
VIEW_BASIS = {
    'back':  (Vector((0.0, -1.0, 0.0)), Vector((1.0, 0.0, 0.0))),
    'front': (Vector((0.0,  1.0, 0.0)), Vector((-1.0, 0.0, 0.0))),
    'right': (Vector((1.0,  0.0, 0.0)), Vector((0.0, 1.0, 0.0))),
    'left':  (Vector((-1.0, 0.0, 0.0)), Vector((0.0, -1.0, 0.0))),
}

loaded_views = []
for vname, vpath in active_views.items():
    img = bpy.data.images.load(str(vpath))
    vw, vh = img.size[0], img.size[1]
    vpx = np.array(img.pixels[:], dtype=np.float32).reshape((vh, vw, 4))
    fg = (
        (vpx[:, :, 0] < args.white_thresh)
        | (vpx[:, :, 1] < args.white_thresh)
        | (vpx[:, :, 2] < args.white_thresh)
    )
    cam_dir, right_v = VIEW_BASIS[vname]
    loaded_views.append((vname, img, vw, vh, vpx[:, :, :3], fg, cam_dir, right_v))


def sample_bilinear(rgb_arr, fg_arr, u_px, v_px):
    h, w = fg_arr.shape
    if u_px < 0.0 or u_px > (w - 1) or v_px < 0.0 or v_px > (h - 1):
        return None
    x0 = int(u_px)
    y0 = int(v_px)
    x1 = min(w - 1, x0 + 1)
    y1 = min(h - 1, y0 + 1)
    fx = u_px - x0
    fy = v_px - y0
    # Require center or at least 2 foreground neighbors so pure white background never bleeds onto edges
    f00, f10, f01, f11 = fg_arr[y0, x0], fg_arr[y0, x1], fg_arr[y1, x0], fg_arr[y1, x1]
    w00 = (1.0 - fx) * (1.0 - fy) * (1.0 if f00 else 0.0)
    w10 = fx * (1.0 - fy) * (1.0 if f10 else 0.0)
    w01 = (1.0 - fx) * fy * (1.0 if f01 else 0.0)
    w11 = fx * fy * (1.0 if f11 else 0.0)
    wsum = w00 + w10 + w01 + w11
    if wsum < 0.35:
        return None
    col = (
        rgb_arr[y0, x0] * w00
        + rgb_arr[y0, x1] * w10
        + rgb_arr[y1, x0] * w01
        + rgb_arr[y1, x1] * w11
    ) / wsum
    return col


bm = bmesh.new()
bm.from_mesh(mesh_obj.data)
bmesh.ops.triangulate(bm, faces=bm.faces[:])
bm.faces.ensure_lookup_table()
bvh = BVHTree.FromBMesh(bm)

uv_layer = bm.loops.layers.uv.active
half_s = args.ortho_scale * 0.5
cz = args.center_z
feather_span = max(1e-3, args.feather_full - args.feather_min)

fused_rgb = base_px[:, :, :3].copy()
view_hits = {vname: 0 for vname in active_views}

for f in bm.faces:
    fn = f.normal
    # Skip triangles that face away from ALL provided views
    if not any(fn.dot(cam_dir) > -0.15 for (_, _, _, _, _, _, cam_dir, _) in loaded_views):
        continue

    loops = f.loops
    u0, v0 = loops[0][uv_layer].uv.x * tw, loops[0][uv_layer].uv.y * th
    u1, v1 = loops[1][uv_layer].uv.x * tw, loops[1][uv_layer].uv.y * th
    u2, v2 = loops[2][uv_layer].uv.x * tw, loops[2][uv_layer].uv.y * th

    min_u = max(0, int(min(u0, u1, u2)) - 1)
    max_u = min(tw - 1, int(max(u0, u1, u2)) + 1)
    min_v = max(0, int(min(v0, v1, v2)) - 1)
    max_v = min(th - 1, int(max(v0, v1, v2)) + 1)
    denom = (v1 - v2) * (u0 - u2) + (u2 - u1) * (v0 - v2)
    if abs(denom) < 1e-6:
        continue

    p0, p1, p2 = loops[0].vert.co, loops[1].vert.co, loops[2].vert.co
    n0, n1, n2 = loops[0].vert.normal, loops[1].vert.normal, loops[2].vert.normal

    for py in range(min_v, max_v + 1):
        fy = py + 0.5
        for px_i in range(min_u, max_u + 1):
            fx = px_i + 0.5
            w0 = ((v1 - v2) * (fx - u2) + (u2 - u1) * (fy - v2)) / denom
            w1 = ((v2 - v0) * (fx - u2) + (u0 - u2) * (fy - v2)) / denom
            w2 = 1.0 - w0 - w1
            if w0 < -0.02 or w1 < -0.02 or w2 < -0.02:
                continue

            pos = p0 * w0 + p1 * w1 + p2 * w2
            nrm = (n0 * w0 + n1 * w1 + n2 * w2).normalized()

            acc_col = np.zeros(3, dtype=np.float32)
            acc_w = 0.0
            max_blend = 0.0

            for (vname, _, vw, vh, vrgb, vfg, cam_dir, right_v) in loaded_views:
                ndot = nrm.dot(cam_dir)
                if ndot <= args.feather_min:
                    continue
                hit_loc, _, _, _ = bvh.ray_cast(pos + cam_dir * 0.004, cam_dir, 4.0)
                if hit_loc is not None:
                    continue

                u_proj = pos.dot(right_v)
                bu_f = ((u_proj / half_s) * 0.5 + 0.5) * (vw - 1)
                bv_f = (((pos.z - cz) / half_s) * 0.5 + 0.5) * (vh - 1)
                col = sample_bilinear(vrgb, vfg, bu_f, bv_f)
                if col is None:
                    continue

                t = min(1.0, max(0.0, (ndot - args.feather_min) / feather_span))
                blend = t * t * (3.0 - 2.0 * t)
                # Sharp incidence priority (power 3) so the most direct camera dominates overlap zones
                vw_weight = (ndot ** 3) * blend
                acc_col += col * vw_weight
                acc_w += vw_weight
                if blend > max_blend:
                    max_blend = blend
                view_hits[vname] += 1

            if acc_w > 1e-6:
                proj_col = acc_col / acc_w
                fused_rgb[py, px_i] = fused_rgb[py, px_i] * (1.0 - max_blend) + proj_col * max_blend

bm.free()
base_px[:, :, :3] = np.clip(fused_rgb, 0.0, 1.0)
base_img.pixels[:] = base_px.ravel().tolist()
base_img.pack()

for (_, img, *_rest) in loaded_views:
    bpy.data.images.remove(img)

if args.extract_emissive:
    rgb = base_px[:, :, :3]
    cmax = rgb.max(axis=2, keepdims=True)
    cmin = rgb.min(axis=2, keepdims=True)
    sat = np.where(cmax > 1e-4, (cmax - cmin) / np.maximum(cmax, 1e-4), 0.0)
    emit_mask = np.clip((sat - 0.55) / 0.25, 0.0, 1.0) * np.clip((cmax - 0.50) / 0.28, 0.0, 1.0)
    emit_px = np.ones((th, tw, 4), dtype=np.float32)
    emit_px[:, :, :3] = rgb * emit_mask
    emit_img = bpy.data.images.new('AutoEmissive', width=tw, height=th, alpha=False)
    emit_img.colorspace_settings.name = 'sRGB'
    emit_img.pixels[:] = emit_px.ravel().tolist()
    emit_img.pack()
    bsdf = nt.nodes.get('Principled BSDF')
    if bsdf:
        enode = nt.nodes.new('ShaderNodeTexImage')
        enode.image = emit_img
        if 'Emission Color' in bsdf.inputs:
            nt.links.new(enode.outputs['Color'], bsdf.inputs['Emission Color'])
            bsdf.inputs['Emission Strength'].default_value = 1.4
        elif 'Emission' in bsdf.inputs:
            nt.links.new(enode.outputs['Color'], bsdf.inputs['Emission'])
            bsdf.inputs['Emission Strength'].default_value = 1.4

out_path = Path(args.out_glb)
out_path.parent.mkdir(parents=True, exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=str(out_path),
    export_format='GLB',
    export_yup=True,
    export_texcoords=True,
    export_normals=True,
    export_materials='EXPORT',
    export_image_format=args.image_format,
    export_image_quality=92,
    export_draco_mesh_compression_enable=args.draco,
    export_draco_mesh_compression_level=6,
)
hits_str = ', '.join(f'{k}={v}' for k, v in view_hits.items())
print(f"FUSED {Path(args.in_glb).name} -> {out_path.name} ({hits_str})")
