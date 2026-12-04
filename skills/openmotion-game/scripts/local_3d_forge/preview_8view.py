"""
Universal 8-View Turntable Contact Sheet Renderer (WebP + Draco + Rigged GLB Native):
Renders 8 evenly spaced turntable angles (0, 45, 90, 135, 180, 225, 270, 315 deg) in a 4x2 grid.
Supports:
  --mode textured : pure unlit albedo color (reveals true texture sharpness & seams without fake glare)
  --mode clay     : studio matcap/clay geometry view (reveals surface bumps, holes, floaters, proportions)
  --mode both     : generates BOTH textured & clay sheets (and a combined top/bottom sheet!)
"""
import argparse
import math
import sys
import tempfile
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
parser = argparse.ArgumentParser()
parser.add_argument('in_glb')
parser.add_argument('out_png')
parser.add_argument('--mode', choices=['textured', 'clay', 'both'], default='textured')
parser.add_argument('--res', type=int, default=384, help='Tile resolution per view (4x2 sheet = 4*res x 2*res)')
parser.add_argument('--elevation', type=float, default=10.0, help='Camera elevation in degrees')
parser.add_argument('--bg', default='0.93,0.93,0.92', help='Background RGB in 0..1')
args = parser.parse_args(argv)

in_glb = Path(args.in_glb)
out_png = Path(args.out_png)
bg_rgb = tuple(float(x) for x in args.bg.split(','))

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(in_glb))

meshes = [o for o in bpy.data.objects if o.type == 'MESH']
if not meshes:
    raise RuntimeError(f'No meshes in {in_glb}')

# Compute exact evaluated world-space vertex bounds across all meshes (handles rigged & static GLBs cleanly)
bpy.context.view_layer.update()
deps = bpy.context.evaluated_depsgraph_get()
all_pts = []
total_tris = 0
for m in meshes:
    eval_obj = m.evaluated_get(deps)
    eval_mesh = eval_obj.to_mesh()
    total_tris += sum(len(p.vertices) - 2 for p in eval_mesh.polygons)
    mw = eval_obj.matrix_world
    if len(eval_mesh.vertices) > 0:
        pts = np.array([(mw @ v.co)[:] for v in eval_mesh.vertices], dtype=np.float32)
        all_pts.append(pts)
    eval_obj.to_mesh_clear()

if not all_pts:
    raise RuntimeError(f'No vertices found in {in_glb}')

verts_world = np.concatenate(all_pts, axis=0)
min_arr = verts_world.min(axis=0)
max_arr = verts_world.max(axis=0)
min_v = Vector(min_arr.tolist())
max_v = Vector(max_arr.tolist())

center = (min_v + max_v) * 0.5
extent = max(max_v.x - min_v.x, max_v.y - min_v.y, max_v.z - min_v.z, 1e-4)

# Size orthographic camera to the worst-case projected silhouette across all 8 turntable angles
# and camera elevation so cube-like or wide props never clip on diagonal views.
angles_deg = [0, 45, 90, 135, 180, 225, 270, 315]
elev_rad = math.radians(args.elevation)
rel_verts = verts_world - np.array([center.x, center.y, center.z], dtype=np.float32)
max_projected_span = extent
for deg in angles_deg:
    az = math.radians(deg)
    cam_dir = np.array(
        [math.sin(az) * math.cos(elev_rad), math.cos(az) * math.cos(elev_rad), math.sin(elev_rad)],
        dtype=np.float32,
    )
    cam_right = np.array([-math.cos(az), math.sin(az), 0.0], dtype=np.float32)
    cam_up = np.cross(cam_dir, cam_right)
    proj_x = rel_verts @ cam_right
    proj_y = rel_verts @ cam_up
    span_x = float(max(abs(proj_x.min()), abs(proj_x.max())) * 2.0)
    span_y = float(max(abs(proj_y.min()), abs(proj_y.max())) * 2.0)
    max_projected_span = max(max_projected_span, span_x, span_y)
ortho_scale = max_projected_span * 1.10

scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.render.resolution_x = args.res
scene.render.resolution_y = args.res
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGB'
scene.view_settings.view_transform = 'Standard'

# Clean background for camera rays only, soft neutral ambient for clay GI (zero white blowout!)
world = bpy.data.worlds.new('PreviewWorld')
scene.world = world
world.use_nodes = True
wnt = world.node_tree
wnt.nodes.clear()
wout = wnt.nodes.new('ShaderNodeOutputWorld')
wmix = wnt.nodes.new('ShaderNodeMixShader')
wlp = wnt.nodes.new('ShaderNodeLightPath')
wbg_cam = wnt.nodes.new('ShaderNodeBackground')
wbg_cam.inputs['Color'].default_value = (*bg_rgb, 1.0)
wbg_cam.inputs['Strength'].default_value = 1.0
wbg_gi = wnt.nodes.new('ShaderNodeBackground')
wbg_gi.inputs['Color'].default_value = (0.22, 0.24, 0.28, 1.0)
wbg_gi.inputs['Strength'].default_value = 0.75
wnt.links.new(wlp.outputs['Is Camera Ray'], wmix.inputs['Fac'])
wnt.links.new(wbg_gi.outputs['Background'], wmix.inputs[1])
wnt.links.new(wbg_cam.outputs['Background'], wmix.inputs[2])
wnt.links.new(wmix.outputs['Shader'], wout.inputs['Surface'])

cam_data = bpy.data.cameras.new('TurntableCam')
cam_data.type = 'ORTHO'
cam_data.ortho_scale = ortho_scale
cam_obj = bpy.data.objects.new('TurntableCam', cam_data)
scene.collection.objects.link(cam_obj)
scene.camera = cam_obj

# Balanced studio 3-point lighting for crisp clay shading (sculpted normals pop without clipping!)
lights = []
for lname, offset, energy in [
    ('Key', Vector((2.2, 2.4, 2.8)), 1.55),
    ('Rim', Vector((-2.4, -2.2, 1.8)), 0.75),
    ('Fill', Vector((-1.8, 2.2, 0.6)), 0.35),
]:
    ld = bpy.data.lights.new(lname, type='SUN')
    ld.energy = energy
    lo = bpy.data.objects.new(lname, ld)
    lo.location = center + offset * extent
    lo.rotation_euler = (center - lo.location).to_track_quat('-Z', 'Y').to_euler()
    scene.collection.objects.link(lo)
    lights.append(lo)

# Snapshot original material assignments so we can switch between unlit textured & clay cleanly
orig_mats = {}
unlit_mats = {}
clay_mat = bpy.data.materials.new('InspectionClay')
clay_mat.use_nodes = True
cbsdf = clay_mat.node_tree.nodes.get('Principled BSDF')
cbsdf.inputs['Base Color'].default_value = (0.46, 0.48, 0.52, 1.0)
cbsdf.inputs['Roughness'].default_value = 0.62
cbsdf.inputs['Metallic'].default_value = 0.0


def find_base_color_image(mat):
    """Find the texture specifically wired to Principled BSDF Base Color (never AutoEmissive!)."""
    if not mat or not mat.use_nodes:
        return None
    nt = mat.node_tree
    bsdf = nt.nodes.get('Principled BSDF')
    if bsdf:
        bc_in = bsdf.inputs.get('Base Color')
        if bc_in and bc_in.is_linked:
            src = bc_in.links[0].from_node
            if src.type == 'TEX_IMAGE' and src.image:
                return src.image
            # Traverse one upstream node (e.g. MixRGB/HueSat) if present
            for inp in src.inputs:
                if inp.is_linked and inp.links[0].from_node.type == 'TEX_IMAGE' and inp.links[0].from_node.image:
                    return inp.links[0].from_node.image
    # Fallback: prefer any TEX_IMAGE whose name does not contain 'emissive'
    imgs = [n.image for n in nt.nodes if n.type == 'TEX_IMAGE' and n.image]
    for img in imgs:
        if 'emissive' not in img.name.lower():
            return img
    return imgs[0] if imgs else None


for m in meshes:
    orig_mats[m.name] = list(m.data.materials)
    u_list = []
    for mat in m.data.materials:
        um = bpy.data.materials.new(f'Unlit_{mat.name if mat else "None"}')
        um.use_nodes = True
        unt = um.node_tree
        unt.nodes.clear()
        uout = unt.nodes.new('ShaderNodeOutputMaterial')
        uemit = unt.nodes.new('ShaderNodeEmission')
        uemit.inputs['Strength'].default_value = 1.0
        tex_img = find_base_color_image(mat)
        if tex_img:
            tn = unt.nodes.new('ShaderNodeTexImage')
            tn.image = tex_img
            unt.links.new(tn.outputs['Color'], uemit.inputs['Color'])
        else:
            uemit.inputs['Color'].default_value = (0.55, 0.55, 0.60, 1.0)
        unt.links.new(uemit.outputs['Emission'], uout.inputs['Surface'])
        u_list.append(um)
    unlit_mats[m.name] = u_list


def render_sheet(mode_name: str, dest: Path):
    if mode_name == 'textured':
        scene.cycles.samples = 4
        for lo in lights:
            lo.hide_render = True
        for m in meshes:
            m.data.materials.clear()
            for um in unlit_mats[m.name]:
                m.data.materials.append(um)
    else:
        scene.cycles.samples = 16
        for lo in lights:
            lo.hide_render = False
        for m in meshes:
            m.data.materials.clear()
            for _ in orig_mats[m.name] or [None]:
                m.data.materials.append(clay_mat)

    dist = max(extent, max_projected_span) * 3.0
    tiles = []

    with tempfile.TemporaryDirectory() as tmpd:
        for idx, deg in enumerate(angles_deg):
            # 0 deg = +Y (front in Blender Z-up), rotating clockwise around Z
            az = math.radians(deg)
            horiz = math.cos(elev_rad) * dist
            cx = center.x + math.sin(az) * horiz
            cy = center.y + math.cos(az) * horiz
            cz = center.z + math.sin(elev_rad) * dist
            cam_obj.location = Vector((cx, cy, cz))
            cam_obj.rotation_euler = (center - cam_obj.location).to_track_quat('-Z', 'Y').to_euler()

            tile_path = Path(tmpd) / f'tile_{idx}.png'
            scene.render.filepath = str(tile_path)
            bpy.ops.render.render(write_still=True)

            img = bpy.data.images.load(str(tile_path))
            arr = np.array(img.pixels[:], dtype=np.float32).reshape((args.res, args.res, 4))
            tiles.append(arr)
            bpy.data.images.remove(img)

    # Assemble 4x2 grid (row 0 = top: 0, 45, 90, 135; row 1 = bottom: 180, 225, 270, 315)
    # Note: Blender image pixels are stored bottom-to-top, so row 1 goes at lower Y!
    top_row = np.concatenate(tiles[0:4], axis=1)
    bot_row = np.concatenate(tiles[4:8], axis=1)
    grid = np.concatenate([bot_row, top_row], axis=0)

    out_h, out_w = grid.shape[0], grid.shape[1]
    sheet_img = bpy.data.images.new(f'Sheet_{mode_name}', width=out_w, height=out_h, alpha=False)
    sheet_img.colorspace_settings.name = 'sRGB'
    sheet_img.pixels[:] = grid.ravel().tolist()
    dest.parent.mkdir(parents=True, exist_ok=True)
    sheet_img.filepath_raw = str(dest)
    sheet_img.file_format = 'PNG'
    sheet_img.save()
    bpy.data.images.remove(sheet_img)
    return grid


out_png.parent.mkdir(parents=True, exist_ok=True)
if args.mode == 'textured':
    render_sheet('textured', out_png)
    print(f"PREVIEW 8-VIEW (textured, {total_tris} tris) -> {out_png}")
elif args.mode == 'clay':
    render_sheet('clay', out_png)
    print(f"PREVIEW 8-VIEW (clay, {total_tris} tris) -> {out_png}")
else:
    tex_path = out_png.with_name(out_png.stem + '_textured.png')
    clay_path = out_png.with_name(out_png.stem + '_clay.png')
    g_tex = render_sheet('textured', tex_path)
    g_clay = render_sheet('clay', clay_path)
    # Stack textured (top) over clay (bottom) into out_png
    combined = np.concatenate([g_clay, g_tex], axis=0)
    ch, cw = combined.shape[0], combined.shape[1]
    cimg = bpy.data.images.new('Sheet_Both', width=cw, height=ch, alpha=False)
    cimg.colorspace_settings.name = 'sRGB'
    cimg.pixels[:] = combined.ravel().tolist()
    cimg.filepath_raw = str(out_png)
    cimg.file_format = 'PNG'
    cimg.save()
    bpy.data.images.remove(cimg)
    print(f"PREVIEW 8-VIEW (both, {total_tris} tris) -> {out_png} (+ {tex_path.name}, {clay_path.name})")
