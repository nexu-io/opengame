"""
HD Game-Ready GLB Optimizer for local-3d-asset-forge:
- High-definition mesh & texture retention: 10k-14k tris + 1024px/1280px WebP (q=92) + Draco
- Automatic floating stray-island cleanup (removes tiny disconnected TripoSR specks)
- Tight Smart UV packing (margin=0.004) maximizes texel density
- Light normal smoothing (1 pass, factor=0.22) removes marching-cubes micro-jitter without melting bevels
- Gentle unsharp-mask + optional white-glare suppression + matte cel-friendly PBR defaults
- Optional upright pitch/yaw, flat bottom cut (--bottom-cut), front-to-back mirror (--mirror-front),
  and automatic high-saturation emissive mask extraction (--extract-emissive)
"""
import argparse
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

argv = sys.argv[sys.argv.index('--') + 1:]
parser = argparse.ArgumentParser()
parser.add_argument('in_glb')
parser.add_argument('out_glb')
parser.add_argument('--tris', type=int, default=12000)
parser.add_argument('--tex', type=int, default=1024)
parser.add_argument('--pitch', type=float, default=0.0)
parser.add_argument('--yaw', type=float, default=0.0)
parser.add_argument('--mirror-front', action='store_true', help='Mirror crisp +Y front half onto -Y back (for symmetric props/weapons)')
parser.add_argument('--bottom-cut', type=float, default=0.0, help='Slice uneven bottom below Z fraction (e.g. 0.025) and re-ground')
parser.add_argument('--clean-islands', type=float, default=0.02, help='Delete disconnected islands smaller than this vertex ratio')
parser.add_argument('--flat-source', action='store_true', help='Skip photorealistic de-glare when source art is already flat cel/comic')
parser.add_argument('--roughness', type=float, default=0.92)
parser.add_argument('--metallic', type=float, default=0.0)
parser.add_argument('--unsharp', type=float, default=0.50)
parser.add_argument('--extract-emissive', action='store_true', help='Auto-extract vivid high-saturation runes/eyes into GLB emissiveTexture')
parser.add_argument('--image-format', choices=['WEBP', 'JPEG', 'AUTO'], default='WEBP')
parser.add_argument('--draco', action='store_true', help='Enable Draco compression (omit for OpenGame worker-src none CSP)')
args = parser.parse_args(argv)

in_glb = Path(args.in_glb)
out_glb = Path(args.out_glb)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(in_glb))

meshes = [o for o in bpy.data.objects if o.type == 'MESH']
if not meshes:
    raise RuntimeError(f'No meshes in {in_glb}')

bpy.ops.object.select_all(action='DESELECT')
for m in meshes:
    m.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
if len(meshes) > 1:
    bpy.ops.object.join()
hi = bpy.context.view_layer.objects.active
hi.name = 'HighPoly'

bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

for o in list(bpy.data.objects):
    if o != hi:
        bpy.data.objects.remove(o, do_unlink=True)

# Route source albedo textures directly to Emission so Cycles bakes pure unlit color with zero lighting bias
for mat in hi.data.materials:
    if not mat or not mat.use_nodes:
        continue
    nt = mat.node_tree
    tex = next((n for n in nt.nodes if n.type == 'TEX_IMAGE'), None)
    out = next((n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL'), None)
    if tex and out:
        emit = nt.nodes.new('ShaderNodeEmission')
        emit.inputs['Strength'].default_value = 1.0
        nt.links.new(tex.outputs['Color'], emit.inputs['Color'])
        nt.links.new(emit.outputs['Emission'], out.inputs['Surface'])

if abs(args.pitch) > 1e-3 or abs(args.yaw) > 1e-3:
    rot = Euler((math.radians(args.pitch), 0.0, math.radians(args.yaw)), 'XYZ').to_matrix().to_4x4()
    hi.data.transform(rot)
    hi.data.update()


def recenter_normalize(obj):
    vs = obj.data.vertices
    xs = [v.co.x for v in vs]
    ys = [v.co.y for v in vs]
    zs = [v.co.z for v in vs]
    cx = 0.5 * (min(xs) + max(xs))
    cy = 0.5 * (min(ys) + max(ys))
    z0 = min(zs)
    h = max(1e-4, max(zs) - z0)
    xf = Matrix.Scale(1.0 / h, 4) @ Matrix.Translation(Vector((-cx, -cy, -z0)))
    obj.data.transform(xf)
    obj.data.update()


recenter_normalize(hi)

if args.bottom_cut > 0.0:
    bm = bmesh.new()
    bm.from_mesh(hi.data)
    bmesh.ops.bisect_plane(
        bm,
        geom=bm.verts[:] + bm.edges[:] + bm.faces[:],
        plane_co=Vector((0.0, 0.0, args.bottom_cut)),
        plane_no=Vector((0.0, 0.0, 1.0)),
        clear_inner=True,
        clear_outer=False,
    )
    bm.to_mesh(hi.data)
    bm.free()
    hi.data.update()
    recenter_normalize(hi)

if args.mirror_front:
    bm = bmesh.new()
    bm.from_mesh(hi.data)
    bmesh.ops.bisect_plane(
        bm,
        geom=bm.verts[:] + bm.edges[:] + bm.faces[:],
        plane_co=Vector((0.0, 0.0, 0.0)),
        plane_no=Vector((0.0, 1.0, 0.0)),
        clear_inner=True,
        clear_outer=False,
    )
    bm.to_mesh(hi.data)
    bm.free()
    hi.data.update()

    m_mod = hi.modifiers.new(name='MirrorFrontToBack', type='MIRROR')
    m_mod.use_axis = (False, True, False)
    m_mod.use_bisect_axis = (False, False, False)
    m_mod.use_clip = False
    m_mod.merge_threshold = 0.002
    bpy.context.view_layer.objects.active = hi
    bpy.ops.object.modifier_apply(modifier=m_mod.name)
    recenter_normalize(hi)

orig_tris = sum(len(p.vertices) - 2 for p in hi.data.polygons)

lo = hi.copy()
lo.data = hi.data.copy()
lo.name = 'OptimizedMesh'
bpy.context.collection.objects.link(lo)

bpy.ops.object.select_all(action='DESELECT')
lo.select_set(True)
bpy.context.view_layer.objects.active = lo

bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.mesh.remove_doubles(threshold=1e-4)
bpy.ops.mesh.normals_make_consistent(inside=False)
bpy.ops.object.mode_set(mode='OBJECT')

# Remove disconnected floating debris islands
removed_islands = 0
if args.clean_islands > 0.0:
    bm_clean = bmesh.new()
    bm_clean.from_mesh(lo.data)
    bm_clean.verts.ensure_lookup_table()
    visited = set()
    islands = []
    for v in bm_clean.verts:
        if v.index in visited:
            continue
        comp = []
        stack = [v]
        visited.add(v.index)
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for e in cur.link_edges:
                oth = e.other_vert(cur)
                if oth.index not in visited:
                    visited.add(oth.index)
                    stack.append(oth)
        islands.append(comp)
    if len(islands) > 1:
        total_v = len(bm_clean.verts)
        thresh = max(30, int(total_v * args.clean_islands))
        to_del = []
        for comp in islands:
            if len(comp) < thresh:
                removed_islands += 1
                to_del.extend(comp)
        if to_del:
            bmesh.ops.delete(bm_clean, geom=to_del, context='VERTS')
            bm_clean.to_mesh(lo.data)
            lo.data.update()
    bm_clean.free()

if orig_tris > args.tris:
    ratio = max(0.03, min(1.0, args.tris / float(orig_tris)))
    mod = lo.modifiers.new(name='Decimate', type='DECIMATE')
    mod.decimate_type = 'COLLAPSE'
    mod.ratio = ratio
    mod.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier=mod.name)

sm = lo.modifiers.new(name='LightSmooth', type='SMOOTH')
sm.factor = 0.22
sm.iterations = 1
bpy.ops.object.modifier_apply(modifier=sm.name)

bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.mesh.normals_make_consistent(inside=False)
bpy.ops.object.mode_set(mode='OBJECT')
bpy.ops.object.shade_smooth()
final_tris = sum(len(p.vertices) - 2 for p in lo.data.polygons)

while len(lo.data.uv_layers) > 0:
    lo.data.uv_layers.remove(lo.data.uv_layers[0])
lo.data.uv_layers.new(name='UVMap')
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.uv.smart_project(angle_limit=math.radians(55), island_margin=0.004, scale_to_bounds=True)
bpy.ops.object.mode_set(mode='OBJECT')

bake_img = bpy.data.images.new('BakedBaseColor', width=args.tex, height=args.tex, alpha=False)
bake_img.colorspace_settings.name = 'sRGB'
mat = bpy.data.materials.new(name='AssetMat')
mat.use_nodes = True
nt = mat.node_tree
bsdf = nt.nodes.get('Principled BSDF')
bsdf.inputs['Roughness'].default_value = args.roughness
bsdf.inputs['Metallic'].default_value = args.metallic
if 'Specular IOR Level' in bsdf.inputs:
    bsdf.inputs['Specular IOR Level'].default_value = 0.08 if args.roughness >= 0.85 else 0.35
tex_node = nt.nodes.new('ShaderNodeTexImage')
tex_node.image = bake_img
nt.links.new(tex_node.outputs['Color'], bsdf.inputs['Base Color'])
nt.nodes.active = tex_node

lo.data.materials.clear()
lo.data.materials.append(mat)

scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = 4
scene.cycles.use_adaptive_sampling = False
scene.render.bake.use_selected_to_active = True
scene.render.bake.cage_extrusion = 0.045
scene.render.bake.max_ray_distance = 0.10
scene.render.bake.margin = 10

bpy.ops.object.select_all(action='DESELECT')
hi.select_set(True)
lo.select_set(True)
bpy.context.view_layer.objects.active = lo
bpy.ops.object.bake(type='EMIT')

w_img, h_img = bake_img.size[0], bake_img.size[1]
px = np.array(bake_img.pixels[:], dtype=np.float32).reshape((h_img, w_img, 4))
rgb = np.clip(px[:, :, :3], 0.0, 1.0)

if args.unsharp > 0.0:
    blur = (
        rgb * 4.0
        + np.roll(rgb, 1, axis=0) + np.roll(rgb, -1, axis=0)
        + np.roll(rgb, 1, axis=1) + np.roll(rgb, -1, axis=1)
    ) / 8.0
    rgb = np.clip(rgb + (rgb - blur) * args.unsharp, 0.0, 1.0)

cmax = rgb.max(axis=2, keepdims=True)
cmin = rgb.min(axis=2, keepdims=True)
sat = np.where(cmax > 1e-4, (cmax - cmin) / np.maximum(cmax, 1e-4), 0.0)
lum = 0.299 * rgb[:, :, 0:1] + 0.587 * rgb[:, :, 1:2] + 0.114 * rgb[:, :, 2:3]

if not args.flat_source:
    glare = np.clip((lum - 0.42) * 2.1, 0.0, 1.0) * np.clip(1.0 - sat * 2.5, 0.0, 1.0)
    rgb = rgb * (1.0 - glare * 0.38)

# Subtle vibrancy lift on colored accents without washing out dark outlines
lum2 = 0.299 * rgb[:, :, 0:1] + 0.587 * rgb[:, :, 1:2] + 0.114 * rgb[:, :, 2:3]
rgb = np.clip(lum2 + (rgb - lum2) * (1.0 + sat * 0.24), 0.0, 1.0)

px[:, :, :3] = rgb
bake_img.pixels[:] = px.ravel().tolist()
bake_img.pack()

# Optional automatic glowing rune/eye/furnace emissive map extraction
if args.extract_emissive:
    cmax2 = rgb.max(axis=2, keepdims=True)
    cmin2 = rgb.min(axis=2, keepdims=True)
    sat2 = np.where(cmax2 > 1e-4, (cmax2 - cmin2) / np.maximum(cmax2, 1e-4), 0.0)
    emit_mask = np.clip((sat2 - 0.55) / 0.25, 0.0, 1.0) * np.clip((cmax2 - 0.50) / 0.28, 0.0, 1.0)
    emit_px = np.ones((h_img, w_img, 4), dtype=np.float32)
    emit_px[:, :, :3] = rgb * emit_mask
    emit_img = bpy.data.images.new('AutoEmissive', width=w_img, height=h_img, alpha=False)
    emit_img.colorspace_settings.name = 'sRGB'
    emit_img.pixels[:] = emit_px.ravel().tolist()
    emit_img.pack()
    enode = nt.nodes.new('ShaderNodeTexImage')
    enode.image = emit_img
    if 'Emission Color' in bsdf.inputs:
        nt.links.new(enode.outputs['Color'], bsdf.inputs['Emission Color'])
        bsdf.inputs['Emission Strength'].default_value = 1.4
    elif 'Emission' in bsdf.inputs:
        nt.links.new(enode.outputs['Color'], bsdf.inputs['Emission'])
        bsdf.inputs['Emission Strength'].default_value = 1.4

bpy.data.objects.remove(hi, do_unlink=True)
bpy.ops.object.select_all(action='DESELECT')
lo.select_set(True)
bpy.context.view_layer.objects.active = lo

out_glb.parent.mkdir(parents=True, exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=str(out_glb),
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
sz_kb = out_glb.stat().st_size / 1024.0
print(f"OPTIMIZED {in_glb.name} -> {out_glb.name}: {orig_tris}->{final_tris} tris, removed_islands={removed_islands}, {args.tex}px {args.image_format}, {sz_kb:.1f} KB")
