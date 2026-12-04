# Local 3D Asset Forge (Offline Generation, Multi-View Fusion, 8-View Inspection & Repair)

Use this workflow on a filesystem-capable host when the user asks to:
- Generate 3D `.glb` models locally from a reference image (zero cloud credits, Apple Silicon MPS / CUDA / CPU),
- Fix blurry single-view backs/sides via **multi-view occlusion-aware texture fusion** (calibrated orthographic guides + silhouette IoU gate + BVHTree projection),
- Render an **8-view turntable inspection sheet** (textured albedo + studio clay geometry side-by-side) for any local or cloud-generated GLB,
- Run targeted **local GLB repairs** (remove floating stray islands, flatten uneven bases, fix tilt/orientation, remove glossy specular mismatch on stylized games, extract emissive runes/visiors, or patch one localized angle), or
- Auto-rig a generated character/creature with smooth Gaussian skinning and starter `Idle`/`Run`/`Attack` clips.

All commands run through [local_3d_forge.py](../scripts/local_3d_forge.py) (pure Python 3 stdlib entry point). The commands below assume the `openmotion-game` Skill directory is the working directory. Export defaults are **OpenGame CSP-safe** (`EXT_texture_webp` without Draco worker compression, matching `worker-src 'none'`; pass `--draco` only for external engines that support Draco WASM).

---

## 1. Mandatory First-Time Download Consent Gate (Read First)

**NEVER download model weights, create a Python/PyTorch virtual environment, or install Blender silently.**

1. Always run the read-only environment check first (zero network calls):
   ```sh
   python3 scripts/local_3d_forge.py doctor
   ```
2. **If TripoSR runtime or weights are missing and the user needs local image-to-3D generation (`generate`):**
   - Stop before downloading anything and **explicitly ask the user for confirmation**, stating the exact first-time download size:
     - **TripoSR model checkpoint (`model.ckpt`)**: **1.68 GB** (`1,677,246,742` bytes, includes embedded DINO ViT-B/16 weights) + `config.yaml` (987 B) and Hugging Face `facebook/dino-vitb16/config.json` (~1 KB).
     - **Python + PyTorch `.venv` dependencies**: **~1.0 GB**.
     - **Total first-time local AI runtime download**: **~2.7 GB** (plus Blender **~300 MB installer / ~789 MB unpacked** if Blender is not already installed on the host).
   - Proceed with runtime/weight setup **only after the user explicitly agrees** to download those files.
3. **Zero-weight post-processing:** `optimize`, `guides`, `check-iou`, `fuse`, `preview`, `repair`, and `rig` require **0 MB of AI model weights** — they work immediately on any existing, catalog-sourced, or cloud-generated `.glb` as long as Blender is available (`check-iou` uses Python `numpy` + `Pillow` when present and falls back to Blender's bundled `bpy` + `numpy`).

### Runtime & Blender Auto-Discovery Order
- **TripoSR runtime root**: `$TRIPOSR_ROOT` -> `~/.config/local-3d-asset-forge/runtime-root` -> `~/.config/local-image-to-glb/runtime-root` -> `${XDG_CACHE_HOME:-$HOME/.cache}/local-image-to-glb`
- **Blender binary**: `$BLENDER_BIN` -> `~/.config/local-3d-asset-forge/blender-bin` -> `blender` on `PATH` -> `/Applications/Blender.app/Contents/MacOS/Blender`

---

## 2. Reference Image Rules (For Clean 3D Geometry & Style Parity)

- **Canvas**: pure solid `#FFFFFF` background with ~15% clean margin on all four sides, no floor, no cast shadow, no detached floating sparks/particles.
- **Camera & silhouette**: orthographic eye-level straight-on front view, single connected solid silhouette.
- **Humanoid pose**: symmetrical standing **A-pose**, empty hands, arms angled 35–45 degrees away from torso with clear pure-white gaps under both armpits and between both legs.
- **Stylized / cel-shaded / comic-ink games**: generate **flat matte cel-shaded** reference art with **zero white studio specular highlights** or glossy reflections; baked photographic speculars look greasy/plastic inside stylized games.

---

## 3. End-to-End Local 3D Pipeline

### Stage A — Local Mesh Generation & HD Baking

1. Generate the raw mesh locally (requires user-approved TripoSR runtime):
   ```sh
   python3 scripts/local_3d_forge.py generate \
     work/front_ref.png work/asset_raw.glb --resolution 192
   ```
2. Clean floating debris, decimate cleanly (`10k–14k` tris), tightly Smart-UV pack (`margin=0.004`), and bake a crisp `1024px` WebP albedo:
   ```sh
   # Asymmetric characters / creatures (keep original front+back for Stage B multi-view fusion)
   python3 scripts/local_3d_forge.py optimize \
     work/asset_raw.glb work/asset_hd.glb --tris 12000 --tex 1024 --flat-source --clean-islands 0.02

   # Front-to-back symmetric weapons / props / architecture (mirror sharp front onto back)
   python3 scripts/local_3d_forge.py optimize \
     work/prop_raw.glb out/prop.glb --tris 10000 --tex 1024 --flat-source --mirror-front --bottom-cut 0.02 --extract-emissive
   ```
   - Omit `--flat-source` when optimizing photorealistic references so chalky white studio glare is automatically suppressed.
   - Outputs are uncompressed mesh + `EXT_texture_webp` by default so OpenGame Studio's `GLTFLoader` decodes them natively under `worker-src 'none'`.

### Stage B — Multi-View Occlusion-Aware Texture Fusion (Fixing Blurry Backs & Sides)

Single-image TripoSR projects sharp detail onto the front and falls back to low-resolution neural colors on the back. For asymmetric characters and creatures, fuse calibrated HD rear/side artwork onto the mesh:

1. Render calibrated orthographic clay guides and exact binary silhouette masks (`--views back` or `back,left,right`):
   ```sh
   python3 scripts/local_3d_forge.py guides \
     work/asset_hd.glb work/guides --views back --ortho-scale 1.25 --center-z 0.50 --size 1024
   ```
2. Paint the rear/side view strictly inside the exact silhouette of `*_back_clay.png` / `*_back_mask.png` on a pure `#FFFFFF` background, matching the front reference's palette and flat shading.
3. Gate alignment with the silhouette IoU check (require `IoU >= 0.98`; use `--snap-out` to strip 1–2 px exterior border halo):
   ```sh
   python3 scripts/local_3d_forge.py check-iou \
     work/ref_back.png work/guides/asset_hd_back_mask.png --min-iou 0.98 --snap-out work/ref_back_clean.png
   ```
4. Project and fuse via BVHTree occlusion ray-casting + bilinear sampling + smooth normal-incidence weighting:
   ```sh
   python3 scripts/local_3d_forge.py fuse \
     work/asset_hd.glb work/asset_fused.glb --back work/ref_back_clean.png --ortho-scale 1.25 --center-z 0.50
   ```
   Supports `--back`, `--left`, `--right`, and `--front` simultaneously in a single pass.

### Stage C — 8-View Turntable Inspection & OpenGame Pre-Integration Gate

1. Render a `4×2` 8-view turntable contact sheet (`0°, 45°, 90°, 135°, 180°, 225°, 270°, 315°`) in textured-only or combined textured + clay mode:
   ```sh
   python3 scripts/local_3d_forge.py preview \
     work/asset_fused.glb work/asset_8view_both.png --mode both --res 320
   ```
2. Inspect the contact sheet visually:
   - **Defect in BOTH clay and textured** -> geometry issue (floaters, fused limbs, uneven base, tilt).
   - **Clean clay, defect ONLY in textured** -> albedo/projection issue (blurry back, glare, side seam).
3. Run both the spatial-weld Blender inspector and OpenGame's zero-dependency GLB gate before integrating into a game:
   ```sh
   python3 scripts/local_3d_forge.py repair work/asset_fused.glb --inspect
   # From the OpenGame checkout root:
   node scripts/game-glb-inspect.mjs work/asset_fused.glb
   ```
4. When delivering a standalone verified GLB in Studio chat, import it into workspace assets and open the Studio preview following the game Skill's chat preview instructions (in Kernel v2: `opendesign_asset_write(action="import", sourcePath)` followed by `opendesign_present(target="artifact", assetId, versionId)`).

### Stage D — Targeted Local Repair

Combine only the flags needed for the observed defect:

| Defect | Targeted Command |
|---|---|
| Floating disconnected specks (`tiny_islands_under_2pct > 0`) | `repair in.glb out.glb --clean-islands 0.02` (spatial-weld aware; preserves UV seams) |
| Uneven or floating base | `repair in.glb out.glb --bottom-cut 0.025 --reground` |
| Tilted or backwards facing | `repair in.glb out.glb --pitch <deg> --yaw <deg> --reground` |
| Glossy/plastic reflections in stylized game | `repair in.glb out.glb --matte` (sets roughness `0.95`, metallic `0.0`) |
| Slightly soft albedo details | `repair in.glb out.glb --unsharp 0.45` |
| Dull eyes / runes / energy cores in dark scenes | `repair in.glb out.glb --extract-emissive` |
| One dirty angle/spot (e.g. right flank `90°`) | `repair in.glb out.glb --patch-image patch.png --patch-az 90 --ortho-scale 1.25 --center-z 0.50` |

### Stage E — Optional Smooth Gaussian Auto-Rigging

For animated creatures/characters when cloud `rig_retarget` is not used (note: for P0 cloud-generated humanoids, prefer `operation:"rig_retarget"` with `HumanoidRigController.js` per the `animation` workflow section):

```sh
# 20-bone humanoid with Smooth Top-3 Gaussian skinning + strict L/R limb isolation + Idle/Run/Attack
python3 scripts/local_3d_forge.py rig work/asset_fused.glb out/actor.glb --mode humanoid

# 9-bone quadruped with alternating scuttle/pounce clips
python3 scripts/local_3d_forge.py rig work/crawler_hd.glb out/crawler.glb --mode quadruped
```

> Coordinate note: TripoSR meshes face `+Y` in Blender Z-up (`-Z` in glTF Y-up). Normalize facing in Three.js via `prepareModel(..., { forwardAxis: ForwardAxis.POSITIVE_Z })` or by rotating the wrapper node by `Math.PI` around Y.
