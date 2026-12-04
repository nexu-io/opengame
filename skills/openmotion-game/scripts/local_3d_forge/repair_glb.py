"""
Local Inspection & Targeted Repair Toolbox for GLB Assets:
1. --inspect : Prints structured JSON health diagnostics (tris, islands, bounding box,
               grounded Z, materials/roughness/metallic, textures, armature bones & actions).
2. Targeted local repair operations (can be combined in one pass):
   - --clean-islands <ratio> : Deletes floating stray mesh islands (< ratio of total verts)
   - --pitch / --yaw / --roll <deg> : Corrects tilted or misoriented meshes & re-grounds at Z=0
   - --bottom-cut <z_frac>   : Slices uneven bottom flat and re-grounds
   - --matte                 : Sets cel/comic-friendly matte PBR (roughness=0.95, metallic=0.0)
   - --roughness / --metallic: Explicit PBR roughness/metallic override
   - --unsharp <amount>      : Applies localized texture unsharp mask in-place
   - --extract-emissive      : Extracts high-saturation glowing runes/visiors into emissiveTexture
   - --patch-image <png> --patch-az <deg> : Projects a localized patch PNG from arbitrary azimuth
       onto visible unoccluded triangles (BVHTree ray-cast) to fix one dirty angle/spot cleanly!
"""
import argparse
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index('--') + 1:]
parser = argparse.ArgumentParser()
parser.add_argument('in_glb')
parser.add_argument('out_glb', nargs='?', default='')
parser.add_argument('--inspect', action='store_true', help='Print JSON health report and exit')
parser.add_argument('--clean-islands', type=float, default=0.0, help='Delete islands smaller than ratio (e.g. 0.02)')
parser.add_argument('--pitch', type=float, default=0.0)
parser.add_argument('--yaw', type=float, default=0.0)
parser.add_argument('--roll', type=float, default=0.0)
parser.add_argument('--bottom-cut', type=float, default=0.0)
parser.add_argument('--reground', action='store_true', help='Re-center X/Y and ground min Z to 0.0')
parser.add_argument('--matte', action='store_true', help='Set matte comic/cel PBR (roughness=0.95, metallic=0.0)')
parser.add_argument('--roughness', type=float, default=None)
parser.add_argument('--metallic', type=float, default=None)
parser.add_argument('--unsharp', type=float, default=0.0)
parser.add_argument('--extract-emissive', action='store_true')
parser.add_argument('--patch-image', default='', help='Local repair PNG (pure white bg) to project from --patch-az')
parser.add_argument('--patch-az', type=float, default=180.0, help='Camera azimuth in deg (0=front +Y, 90=right +X, 180=back -Y, 270=left -X)')
parser.add_argument('--ortho-scale', type=float, default=1.25)
parser.add_argument('--center-z', type=float, default=0.50)
parser.add_argument('--image-format', choices=['WEBP', 'JPEG', 'AUTO'], default='WEBP')
parser.add_argument('--draco', action='store_true', help='Enable Draco compression (omit for OpenGame worker-src none CSP)')
args = parser.parse_args(argv)

in_glb = Path(args.in_glb)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(in_glb))
bpy.context.view_layer.update()

meshes = [o for o in bpy.data.objects if o.type == 'MESH']
arms = [o for o in bpy.data.objects if o.type == 'ARMATURE']


def find_spatial_islands(mesh_obj, weld_eps=1e-4):
    """Compute true 3D geometric connected components across UV/normal seam splits."""
    bm = bmesh.new()
    bm.from_mesh(mesh_obj.data)
    bm.verts.ensure_lookup_table()

    # Map quantized 3D coordinates to all coincident (UV-split) vertex indices
    inv = 1.0 / weld_eps
    pos_buckets = {}
    for v in bm.verts:
        key = (int(round(v.co.x * inv)), int(round(v.co.y * inv)), int(round(v.co.z * inv)))
        pos_buckets.setdefault(key, []).append(v.index)

    visited = set()
    islands = []
    for v in bm.verts:
        if v.index in visited:
            continue
        comp = []
        stack = [v.index]
        visited.add(v.index)
        while stack:
            ci = stack.pop()
            cv = bm.verts[ci]
            comp.append(ci)
            # Traverse mesh edges
            for e in cv.link_edges:
                oi = e.other_vert(cv).index
                if oi not in visited:
                    visited.add(oi)
                    stack.append(oi)
            # Traverse coincident vertices across UV/normal seams
            key = (int(round(cv.co.x * inv)), int(round(cv.co.y * inv)), int(round(cv.co.z * inv)))
            for oi in pos_buckets.get(key, ()):
                if oi not in visited:
                    visited.add(oi)
                    stack.append(oi)
        islands.append(comp)
    bm.free()
    islands.sort(key=len, reverse=True)
    return islands


def analyze_islands(mesh_obj):
    return [len(c) for c in find_spatial_islands(mesh_obj)]


if args.inspect or not args.out_glb:
    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    mesh_reports = []
    for m in meshes:
        for c in m.bound_box:
            wc = m.matrix_world @ Vector(c)
            min_v.x, min_v.y, min_v.z = min(min_v.x, wc.x), min(min_v.y, wc.y), min(min_v.z, wc.z)
            max_v.x, max_v.y, max_v.z = max(max_v.x, wc.x), max(max_v.y, wc.y), max(max_v.z, wc.z)
        isl = analyze_islands(m)
        mesh_reports.append({
            'name': m.name,
            'verts': len(m.data.vertices),
            'tris': sum(len(p.vertices) - 2 for p in m.data.polygons),
            'uv_layers': len(m.data.uv_layers),
            'island_count': len(isl),
            'top_islands': isl[:5],
            'tiny_islands_under_2pct': sum(1 for s in isl if s < max(30, len(m.data.vertices) * 0.02)),
        })
    mat_reports = []
    for mat in bpy.data.materials:
        info = {'name': mat.name, 'textures': []}
        if mat.use_nodes:
            bsdf = mat.node_tree.nodes.get('Principled BSDF')
            if bsdf:
                info['roughness'] = round(float(bsdf.inputs['Roughness'].default_value), 3)
                info['metallic'] = round(float(bsdf.inputs['Metallic'].default_value), 3)
            for n in mat.node_tree.nodes:
                if n.type == 'TEX_IMAGE' and n.image:
                    info['textures'].append({'name': n.image.name, 'size': list(n.image.size)})
        mat_reports.append(info)

    report = {
        'file': str(in_glb),
        'size_kb': round(in_glb.stat().st_size / 1024.0, 1),
        'meshes': mesh_reports,
        'bounds_world_zup': {
            'min': [round(min_v.x, 4), round(min_v.y, 4), round(min_v.z, 4)],
            'max': [round(max_v.x, 4), round(max_v.y, 4), round(max_v.z, 4)],
            'size': [round(max_v.x - min_v.x, 4), round(max_v.y - min_v.y, 4), round(max_v.z - min_v.z, 4)],
        },
        'materials': mat_reports,
        'armatures': [{'name': a.name, 'bones': len(a.data.bones)} for a in arms],
        'actions': [act.name for act in bpy.data.actions],
    }
    print(json.dumps(report, indent=2))
    sys.exit(0)

if not meshes:
    raise RuntimeError(f'No meshes in {in_glb}')

# Refuse mesh-only spatial transforms or world-space patch projection on rigged meshes
# because moving/slicing mesh vertices without transforming the armature desyncs skinning.
rig_unsafe_flags = []
if abs(args.pitch) > 1e-3:
    rig_unsafe_flags.append('--pitch')
if abs(args.yaw) > 1e-3:
    rig_unsafe_flags.append('--yaw')
if abs(args.roll) > 1e-3:
    rig_unsafe_flags.append('--roll')
if args.bottom_cut > 0.0:
    rig_unsafe_flags.append('--bottom-cut')
if args.reground:
    rig_unsafe_flags.append('--reground')
if args.patch_image:
    rig_unsafe_flags.append('--patch-image')

if arms and rig_unsafe_flags:
    flags_str = ', '.join(rig_unsafe_flags)
    sys.stderr.write(
        f'Error: Refusing {flags_str} on rigged GLB ({len(arms)} armature(s) detected). '
        'Transforming or slicing mesh vertices without transforming the armature desynchronizes skinning. '
        'Run geometry repairs before rigging, or use material/texture-only flags (--matte, --unsharp, --extract-emissive).\n'
    )
    sys.exit(2)

# For geometry-modifying operations on static meshes, apply world transform cleanly
geom_edit = any([
    args.clean_islands > 0.0,
    abs(args.pitch) > 1e-3,
    abs(args.yaw) > 1e-3,
    abs(args.roll) > 1e-3,
    args.bottom_cut > 0.0,
    args.reground,
    bool(args.patch_image),
])
if geom_edit and not arms:
    bpy.ops.object.select_all(action='DESELECT')
    for m in meshes:
        m.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    target_mesh = bpy.context.view_layer.objects.active
    bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    for o in list(bpy.data.objects):
        if o != target_mesh:
            bpy.data.objects.remove(o, do_unlink=True)
    meshes = [target_mesh]


def reground_mesh(obj):
    vs = obj.data.vertices
    xs = [v.co.x for v in vs]
    ys = [v.co.y for v in vs]
    zs = [v.co.z for v in vs]
    cx = 0.5 * (min(xs) + max(xs))
    cy = 0.5 * (min(ys) + max(ys))
    z0 = min(zs)
    obj.data.transform(Matrix.Translation(Vector((-cx, -cy, -z0))))
    obj.data.update()


# 1. Clean floating islands (spatial-weld aware so UV seams never get split!)
removed_total = 0
if args.clean_islands > 0.0:
    for m in meshes:
        islands = find_spatial_islands(m)
        if len(islands) > 1:
            thresh = max(30, int(len(m.data.vertices) * args.clean_islands))
            del_indices = set()
            for comp in islands[1:]:  # always preserve largest main body
                if len(comp) < thresh:
                    removed_total += 1
                    del_indices.update(comp)
            if del_indices:
                bm = bmesh.new()
                bm.from_mesh(m.data)
                bm.verts.ensure_lookup_table()
                to_del = [bm.verts[i] for i in del_indices]
                bmesh.ops.delete(bm, geom=to_del, context='VERTS')
                bm.to_mesh(m.data)
                bm.free()
                m.data.update()

# 2. Reorient & bottom cut
if abs(args.pitch) > 1e-3 or abs(args.yaw) > 1e-3 or abs(args.roll) > 1e-3:
    rot = Euler((math.radians(args.pitch), math.radians(args.roll), math.radians(args.yaw)), 'XYZ').to_matrix().to_4x4()
    for m in meshes:
        m.data.transform(rot)
        m.data.update()
        reground_mesh(m)

if args.bottom_cut > 0.0:
    for m in meshes:
        zs = [v.co.z for v in m.data.vertices]
        z_cut = min(zs) + (max(zs) - min(zs)) * args.bottom_cut
        bm = bmesh.new()
        bm.from_mesh(m.data)
        bmesh.ops.bisect_plane(
            bm,
            geom=bm.verts[:] + bm.edges[:] + bm.faces[:],
            plane_co=Vector((0.0, 0.0, z_cut)),
            plane_no=Vector((0.0, 0.0, 1.0)),
            clear_inner=True,
            clear_outer=False,
        )
        bm.to_mesh(m.data)
        bm.free()
        m.data.update()
        reground_mesh(m)

if args.reground:
    for m in meshes:
        reground_mesh(m)

# 3. Localized single-angle patch projection (fix one dirty side/back/face without rebaking whole mesh!)
patch_hits = 0
if args.patch_image:
    m = meshes[0]
    mat = m.data.materials[0]
    nt = mat.node_tree
    bsdf_src = nt.nodes.get('Principled BSDF')
    base_node = None
    if bsdf_src and bsdf_src.inputs.get('Base Color') and bsdf_src.inputs['Base Color'].is_linked:
        src_n = bsdf_src.inputs['Base Color'].links[0].from_node
        if src_n.type == 'TEX_IMAGE':
            base_node = src_n
    if base_node is None:
        base_node = next(n for n in nt.nodes if n.type == 'TEX_IMAGE' and n.image and 'emissive' not in n.image.name.lower())
    base_img = base_node.image
    tw, th = base_img.size[0], base_img.size[1]
    base_px = np.array(base_img.pixels[:], dtype=np.float32).reshape((th, tw, 4))

    pimg = bpy.data.images.load(args.patch_image)
    pw, ph = pimg.size[0], pimg.size[1]
    ppx = np.array(pimg.pixels[:], dtype=np.float32).reshape((ph, pw, 4))
    pfg = (ppx[:, :, 0] < 0.96) | (ppx[:, :, 1] < 0.96) | (ppx[:, :, 2] < 0.96)

    az = math.radians(args.patch_az)
    cam_dir = Vector((math.sin(az), math.cos(az), 0.0)).normalized()
    # Camera right vector when looking from cam_dir toward origin with Up=+Z:
    # forward = -cam_dir; right = forward x (0,0,1) = (-cam_dir.y, cam_dir.x, 0)
    right_v = Vector((-cam_dir.y, cam_dir.x, 0.0)).normalized()

    bm = bmesh.new()
    bm.from_mesh(m.data)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.faces.ensure_lookup_table()
    bvh = BVHTree.FromBMesh(bm)
    uv_layer = bm.loops.layers.uv.active
    half_s = args.ortho_scale * 0.5
    cz = args.center_z
    fused = base_px[:, :, :3].copy()

    for f in bm.faces:
        if f.normal.dot(cam_dir) < -0.1:
            continue
        loops = f.loops
        u0, v0 = loops[0][uv_layer].uv.x * tw, loops[0][uv_layer].uv.y * th
        u1, v1 = loops[1][uv_layer].uv.x * tw, loops[1][uv_layer].uv.y * th
        u2, v2 = loops[2][uv_layer].uv.x * tw, loops[2][uv_layer].uv.y * th
        min_u, max_u = max(0, int(min(u0, u1, u2)) - 1), min(tw - 1, int(max(u0, u1, u2)) + 1)
        min_v, max_v = max(0, int(min(v0, v1, v2)) - 1), min(th - 1, int(max(v0, v1, v2)) + 1)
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
                ndot = nrm.dot(cam_dir)
                if ndot <= 0.12:
                    continue
                hit, _, _, _ = bvh.ray_cast(pos + cam_dir * 0.004, cam_dir, 4.0)
                if hit is not None:
                    continue
                bu = int(round(((pos.dot(right_v) / half_s) * 0.5 + 0.5) * (pw - 1)))
                bv = int(round((((pos.z - cz) / half_s) * 0.5 + 0.5) * (ph - 1)))
                if 0 <= bu < pw and 0 <= bv < ph and pfg[bv, bu]:
                    t = min(1.0, max(0.0, (ndot - 0.12) / 0.36))
                    blend = t * t * (3.0 - 2.0 * t)
                    fused[py, px_i] = fused[py, px_i] * (1.0 - blend) + ppx[bv, bu, :3] * blend
                    patch_hits += 1

    bm.free()
    base_px[:, :, :3] = np.clip(fused, 0.0, 1.0)
    base_img.pixels[:] = base_px.ravel().tolist()
    base_img.pack()
    bpy.data.images.remove(pimg)

# 4. Material matte / unsharp / auto-emissive polish
for mat in bpy.data.materials:
    if not mat.use_nodes:
        continue
    nt = mat.node_tree
    bsdf = nt.nodes.get('Principled BSDF')
    if bsdf:
        if args.matte:
            bsdf.inputs['Roughness'].default_value = 0.95
            bsdf.inputs['Metallic'].default_value = 0.0
            if 'Specular IOR Level' in bsdf.inputs:
                bsdf.inputs['Specular IOR Level'].default_value = 0.05
        if args.roughness is not None:
            bsdf.inputs['Roughness'].default_value = args.roughness
        if args.metallic is not None:
            bsdf.inputs['Metallic'].default_value = args.metallic

    tex_node = None
    if bsdf and bsdf.inputs.get('Base Color') and bsdf.inputs['Base Color'].is_linked:
        src_n = bsdf.inputs['Base Color'].links[0].from_node
        if src_n.type == 'TEX_IMAGE' and src_n.image:
            tex_node = src_n
    if tex_node is None:
        tex_node = next((n for n in nt.nodes if n.type == 'TEX_IMAGE' and n.image and 'emissive' not in n.image.name.lower()), None)
    if tex_node and (args.unsharp > 0.0 or args.extract_emissive):
        img = tex_node.image
        w, h = img.size[0], img.size[1]
        px = np.array(img.pixels[:], dtype=np.float32).reshape((h, w, 4))
        rgb = np.clip(px[:, :, :3], 0.0, 1.0)
        if args.unsharp > 0.0:
            blur = (
                rgb * 4.0
                + np.roll(rgb, 1, axis=0) + np.roll(rgb, -1, axis=0)
                + np.roll(rgb, 1, axis=1) + np.roll(rgb, -1, axis=1)
            ) / 8.0
            rgb = np.clip(rgb + (rgb - blur) * args.unsharp, 0.0, 1.0)
            px[:, :, :3] = rgb
            img.pixels[:] = px.ravel().tolist()
            img.pack()
        if args.extract_emissive and bsdf:
            cmax = rgb.max(axis=2, keepdims=True)
            cmin = rgb.min(axis=2, keepdims=True)
            sat = np.where(cmax > 1e-4, (cmax - cmin) / np.maximum(cmax, 1e-4), 0.0)
            emit_mask = np.clip((sat - 0.55) / 0.25, 0.0, 1.0) * np.clip((cmax - 0.50) / 0.28, 0.0, 1.0)
            emit_px = np.ones((h, w, 4), dtype=np.float32)
            emit_px[:, :, :3] = rgb * emit_mask
            eimg = bpy.data.images.new('AutoEmissive', width=w, height=h, alpha=False)
            eimg.colorspace_settings.name = 'sRGB'
            eimg.pixels[:] = emit_px.ravel().tolist()
            eimg.pack()
            enode = nt.nodes.new('ShaderNodeTexImage')
            enode.image = eimg
            if 'Emission Color' in bsdf.inputs:
                nt.links.new(enode.outputs['Color'], bsdf.inputs['Emission Color'])
                bsdf.inputs['Emission Strength'].default_value = 1.4
            elif 'Emission' in bsdf.inputs:
                nt.links.new(enode.outputs['Color'], bsdf.inputs['Emission'])
                bsdf.inputs['Emission Strength'].default_value = 1.4

out_glb = Path(args.out_glb)
out_glb.parent.mkdir(parents=True, exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=str(out_glb),
    export_format='GLB',
    export_yup=True,
    export_texcoords=True,
    export_normals=True,
    export_materials='EXPORT',
    export_animations=bool(arms),
    export_skins=bool(arms),
    export_image_format=args.image_format,
    export_image_quality=92,
    export_draco_mesh_compression_enable=args.draco,
    export_draco_mesh_compression_level=6,
)
print(
    f"REPAIRED {in_glb.name} -> {out_glb.name} "
    f"(removed_islands={removed_total}, patch_hits={patch_hits}, {out_glb.stat().st_size/1024:.1f} KB)"
)
