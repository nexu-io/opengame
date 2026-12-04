"""
Silhouette IoU Gatekeeper for Pixel-Locked Multi-View Painting:
Compares a painted back/side view PNG against the calibrated guide mask/clay PNG.
- Prints exact IoU, mismatch pixels, foreground coverage, and passes/fails against --min-iou (default 0.98).
- Optional --snap-out <out.png> cleans stray near-white halo pixels outside the exact silhouette mask
  while preserving 100% of interior painted pixels.
- Supports both standalone Python (numpy + Pillow) and Blender's bundled Python (bpy + numpy)
  so post-processing requires zero extra packages when Blender is installed.
"""
import argparse
import sys
from pathlib import Path

import numpy as np

try:
    import bpy  # type: ignore
except ImportError:
    bpy = None

try:
    from PIL import Image  # type: ignore
except ImportError:
    Image = None


def _parse_argv() -> list[str]:
    if '--' in sys.argv:
        return sys.argv[sys.argv.index('--') + 1:]
    return sys.argv[1:]


def _load_rgb_pil(path: Path, target_size=None):
    img = Image.open(path).convert('RGB')
    if target_size and img.size != target_size:
        img = img.resize(target_size, Image.Resampling.LANCZOS)
    return img.size, np.asarray(img, dtype=np.uint8)


def _load_rgb_bpy(path: Path, target_size=None):
    img = bpy.data.images.load(str(path), check_existing=False)
    try:
        if target_size and (img.size[0], img.size[1]) != target_size:
            img.scale(target_size[0], target_size[1])
        w, h = img.size[0], img.size[1]
        px = np.array(img.pixels[:], dtype=np.float32).reshape((h, w, 4))
        rgb = np.clip(np.rint(px[:, :, :3] * 255.0), 0, 255).astype(np.uint8)
        return (w, h), rgb
    finally:
        bpy.data.images.remove(img)


def _save_rgb_bpy(rgb: np.ndarray, out_path: Path) -> None:
    h, w = rgb.shape[:2]
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[:, :, :3] = rgb.astype(np.float32) / 255.0
    out_img = bpy.data.images.new('SnappedSilhouette', width=w, height=h, alpha=False)
    try:
        out_img.colorspace_settings.name = 'sRGB'
        out_img.pixels[:] = rgba.ravel().tolist()
        out_img.filepath_raw = str(out_path)
        out_img.file_format = 'PNG'
        out_img.save()
    finally:
        bpy.data.images.remove(out_img)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('painted_png', help='Painted view PNG (pure white background)')
    parser.add_argument('guide_png', help='Guide mask or clay PNG from render_ortho_guides.py')
    parser.add_argument('--threshold', type=int, default=245, help='RGB threshold below which a pixel counts as foreground')
    parser.add_argument('--min-iou', type=float, default=0.98)
    parser.add_argument('--snap-out', default='', help='Optional output PNG path with outside-mask halo snapped to #FFFFFF')
    args = parser.parse_args(_parse_argv())

    use_pil = Image is not None
    if not use_pil and bpy is None:
        print(
            'Error: check-iou requires either Pillow + numpy in Python or running under Blender.',
            file=sys.stderr,
        )
        sys.exit(1)

    loader = _load_rgb_pil if use_pil else _load_rgb_bpy
    guide_size, guide_arr = loader(Path(args.guide_png))
    _, paint_arr = loader(Path(args.painted_png), target_size=guide_size)

    g_fg = np.any(guide_arr < args.threshold, axis=2)
    p_fg = np.any(paint_arr < args.threshold, axis=2)

    inter = int(np.logical_and(g_fg, p_fg).sum())
    union = int(np.logical_or(g_fg, p_fg).sum())
    iou = inter / max(1, union)
    outside = int(np.logical_and(p_fg, ~g_fg).sum())
    missing = int(np.logical_and(g_fg, ~p_fg).sum())

    print(
        f"SILHOUETTE_CHECK painted={Path(args.painted_png).name} guide={Path(args.guide_png).name} "
        f"IoU={iou:.4f} inter={inter} union={union} outside_px={outside} missing_px={missing}"
    )

    if args.snap_out:
        out_arr = paint_arr.copy()
        out_arr[~g_fg] = 255
        out_path = Path(args.snap_out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        if use_pil:
            Image.fromarray(out_arr).save(out_path)
        else:
            _save_rgb_bpy(out_arr, out_path)
        print(f"SNAPPED clean mask -> {out_path}")

    if iou < args.min_iou:
        print(f"FAIL: IoU {iou:.4f} < required {args.min_iou:.4f}. Re-align or re-paint view before fusion.", file=sys.stderr)
        sys.exit(2)


if __name__ == '__main__':
    main()
