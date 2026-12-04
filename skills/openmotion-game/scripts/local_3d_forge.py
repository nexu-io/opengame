#!/usr/bin/env python3
"""
Unified cross-platform CLI for OpenGame Local 3D Asset Forge.

Subcommands:
  doctor     Read-only environment check (TripoSR runtime, weights, Blender). Never downloads.
  generate   Offline TripoSR image-to-GLB wrapper (refuses silent downloads if weights missing).
  optimize   HD mesh cleanup, tight UV bake, matte cel defaults, optional mirror/ground/emissive.
  guides     Render calibrated orthographic clay + binary mask guides (back/left/right/front).
  check-iou  Verify pixel-locked silhouette alignment (IoU gate >= 0.98) + optional halo snap.
  fuse       BVHTree occlusion-aware multi-view texture fusion (back/left/right/front).
  preview    Universal 8-view turntable contact sheet (textured, clay, or both).
  repair     Spatial-weld GLB inspection (--inspect) and targeted local repair operations.
  rig        Smooth Top-3 Gaussian skinning + starter Idle/Run/Attack animation baking.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

SCRIPT_DIR = Path(__file__).resolve().parent
WORKER_DIR = SCRIPT_DIR / 'local_3d_forge'
CONFIG_HOME = Path(os.environ.get('XDG_CONFIG_HOME') or (Path.home() / '.config'))
CACHE_HOME = Path(os.environ.get('XDG_CACHE_HOME') or (Path.home() / '.cache'))

FIRST_TIME_DOWNLOAD_NOTICE = (
    'Local TripoSR runtime or model weights are not installed on this machine.\n'
    'First-time installation downloads approximately 2.7 GB of files:\n'
    '  - TripoSR checkpoint (model.ckpt, includes embedded DINO ViT-B/16): 1.68 GB\n'
    '  - Python + PyTorch virtual environment dependencies: ~1.0 GB\n'
    '  - Blender (if not already installed): ~300 MB installer (~789 MB unpacked)\n'
    'Ask the user for explicit confirmation before downloading these files.\n'
    'Note: optimize, guides, check-iou, fuse, preview, repair, and rig require 0 MB of AI weights.'
)


def _read_first_line(path: Path) -> str:
    try:
        for line in path.read_text(encoding='utf-8').splitlines():
            stripped = line.strip()
            if stripped:
                return stripped
    except OSError:
        pass
    return ''


def _python_in_runtime(root: Path) -> Path | None:
    for rel in ('.venv/bin/python', '.venv/Scripts/python.exe'):
        candidate = root / rel
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate
    return None


def resolve_triposr_runtime() -> tuple[Path | None, Path | None]:
    """Return (runtime_root, python_executable) if a local TripoSR runtime is configured."""
    candidates: list[Path] = []
    env_root = os.environ.get('TRIPOSR_ROOT', '').strip()
    if env_root:
        candidates.append(Path(env_root).expanduser())
    for cfg in (
        CONFIG_HOME / 'local-3d-asset-forge' / 'runtime-root',
        CONFIG_HOME / 'local-image-to-glb' / 'runtime-root',
    ):
        val = _read_first_line(cfg)
        if val:
            candidates.append(Path(val).expanduser())
    candidates.append(CACHE_HOME / 'local-image-to-glb')

    for root in candidates:
        py = _python_in_runtime(root)
        if py is not None:
            return root, py
    return None, None


def resolve_blender() -> Path | None:
    """Discover Blender executable from env, user config, PATH, or standard OS install paths."""
    env_bin = os.environ.get('BLENDER_BIN', '').strip()
    if env_bin:
        p = Path(env_bin).expanduser()
        if p.is_file() and os.access(p, os.X_OK):
            return p

    cfg_bin = _read_first_line(CONFIG_HOME / 'local-3d-asset-forge' / 'blender-bin')
    if cfg_bin:
        p = Path(cfg_bin).expanduser()
        if p.is_file() and os.access(p, os.X_OK):
            return p

    which = shutil.which('blender')
    if which:
        return Path(which)

    for fallback in (
        Path('/Applications/Blender.app/Contents/MacOS/Blender'),
        Path('/usr/bin/blender'),
        Path('/usr/local/bin/blender'),
    ):
        if fallback.is_file() and os.access(fallback, os.X_OK):
            return fallback
    return None


def resolve_triposr_runner() -> Path | None:
    """Locate local-image-to-glb/scripts/run.sh if installed in common host skill directories."""
    env_runner = os.environ.get('TRIPOSR_RUNNER', '').strip()
    if env_runner:
        p = Path(env_runner).expanduser()
        if p.is_file():
            return p
    for candidate in (
        Path.home() / '.agents' / 'skills' / 'local-image-to-glb' / 'scripts' / 'run.sh',
        Path.home() / '.gemini' / 'config' / 'skills' / 'local-image-to-glb' / 'scripts' / 'run.sh',
        Path.home() / '.codex' / 'skills' / 'local-image-to-glb' / 'scripts' / 'run.sh',
    ):
        if candidate.is_file():
            return candidate
    return None


def _python_has_image_deps(py_exec: str | Path) -> bool:
    """Return True when the given Python interpreter can import both numpy and Pillow."""
    try:
        res = subprocess.run(
            [str(py_exec), '-c', 'import numpy, PIL'],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        return res.returncode == 0
    except OSError:
        return False


def inspect_environment() -> dict:
    runtime_root, runtime_py = resolve_triposr_runtime()
    weights_path = (runtime_root / 'weights' / 'triposr' / 'model.ckpt') if runtime_root else None
    weights_ok = bool(weights_path and weights_path.is_file() and weights_path.stat().st_size > 100_000_000)
    blender = resolve_blender()
    runner = resolve_triposr_runner()
    py_image_deps = bool(
        (runtime_py and _python_has_image_deps(runtime_py))
        or _python_has_image_deps(sys.executable)
    )
    return {
        'triposr_ready': bool(runtime_root and runtime_py and weights_ok and runner),
        'postprocess_ready': bool(blender),
        'check_iou_ready': bool(py_image_deps or blender),
        'python_image_deps': py_image_deps,
        'triposr_runtime': str(runtime_root) if runtime_root else None,
        'triposr_weights': str(weights_path) if weights_ok else None,
        'triposr_weights_bytes': weights_path.stat().st_size if weights_ok else 0,
        'triposr_runner': str(runner) if runner else None,
        'blender': str(blender) if blender else None,
        'first_time_download_gb': 2.7,
        'download_consent_required': not (runtime_root and weights_ok),
    }


def _check_input_safe(raw_path: str) -> Path:
    p = Path(raw_path)
    if p.is_symlink():
        raise SystemExit(f'Refusing symlink input path: {raw_path}')
    if not p.exists():
        raise SystemExit(f'Input path does not exist: {raw_path}')
    return p.resolve()


def _run_blender(worker_name: str, extra_args: list[str]) -> int:
    blender = resolve_blender()
    if not blender:
        sys.stderr.write(
            'Error: Blender executable not found.\n'
            'Install Blender or set BLENDER_BIN / ~/.config/local-3d-asset-forge/blender-bin.\n'
        )
        return 1
    worker = WORKER_DIR / worker_name
    if not worker.is_file():
        sys.stderr.write(f'Error: Missing worker script {worker}\n')
        return 1
    cmd = [str(blender), '-b', '--factory-startup', '--python', str(worker), '--', *extra_args]
    return subprocess.run(cmd, check=False).returncode


def print_usage() -> None:
    print(
        'Usage: python3 scripts/local_3d_forge.py <command> [args...]\n\n'
        'Commands:\n'
        '  doctor [--json]                        Read-only check for TripoSR runtime, weights, and Blender\n'
        '  generate <ref.png> <out_raw.glb>       Run offline TripoSR reconstruction (never downloads silently)\n'
        '  optimize <in.glb> <out.glb> [opts]     HD mesh cleanup, tight UV bake (1024px WebP, CSP-safe)\n'
        '  guides   <in.glb> <out_dir> [opts]     Render calibrated ortho clay + binary mask guides\n'
        '  check-iou <painted.png> <mask.png>     Verify silhouette IoU (>= 0.98) with optional --snap-out\n'
        '  fuse     <in.glb> <out.glb> [opts]     BVHTree occlusion-aware multi-view texture fusion\n'
        '  preview  <in.glb> <out.png> [opts]     Render 8-view turntable sheet (textured, clay, or both)\n'
        '  repair   <in.glb> [out.glb] [opts]     Inspect GLB (--inspect) or apply targeted local repairs\n'
        '  rig      <in.glb> <out.glb> [opts]     Smooth Gaussian auto-rigging + Idle/Run/Attack clips'
    )


def main(argv: list[str]) -> int:
    if not argv or argv[0] in ('-h', '--help', 'help'):
        print_usage()
        return 0

    cmd = argv[0]
    rest = argv[1:]

    if cmd == 'doctor':
        info = inspect_environment()
        if '--json' in rest:
            print(json.dumps(info, indent=2))
            return 0
        print('=== OpenGame Local 3D Asset Forge Environment Check ===')
        print(f"TripoSR runtime : {info['triposr_runtime'] or 'MISSING'}")
        print(
            f"TripoSR weights : {info['triposr_weights']} ({info['triposr_weights_bytes'] / (1024**3):.2f} GB)"
            if info['triposr_weights']
            else 'TripoSR weights : MISSING (1.68 GB checkpoint + ~1.0 GB venv; ask user confirmation before download)'
        )
        print(f"TripoSR runner  : {info['triposr_runner'] or 'MISSING'}")
        print(f"Blender binary  : {info['blender'] or 'MISSING'}")
        print(f"Check-IoU OK    : {info['check_iou_ready']} (uses Python numpy+Pillow or Blender fallback)")
        print(f"Post-process OK : {info['postprocess_ready']} (0 MB AI weights needed)")
        print(f"Generate OK     : {info['triposr_ready']}")
        return 0

    if cmd == 'generate':
        if len(rest) < 2:
            sys.stderr.write('Usage: local_3d_forge.py generate <ref.png> <out_raw.glb> [--resolution 192]\n')
            return 1
        _check_input_safe(rest[0])
        info = inspect_environment()
        if not info['triposr_ready']:
            sys.stderr.write(FIRST_TIME_DOWNLOAD_NOTICE + '\n')
            return 2
        env = os.environ.copy()
        env['TRIPOSR_ROOT'] = info['triposr_runtime']
        env['HF_HUB_OFFLINE'] = '1'
        env['TRANSFORMERS_OFFLINE'] = '1'
        return subprocess.run(['sh', info['triposr_runner'], *rest], env=env, check=False).returncode

    if cmd == 'check-iou':
        if len(rest) < 2:
            sys.stderr.write('Usage: local_3d_forge.py check-iou <painted.png> <mask.png> [--min-iou 0.98] [--snap-out out.png]\n')
            return 1
        _check_input_safe(rest[0])
        _check_input_safe(rest[1])
        _, runtime_py = resolve_triposr_runtime()
        if runtime_py and _python_has_image_deps(runtime_py):
            return subprocess.run([str(runtime_py), str(WORKER_DIR / 'verify_silhouette_iou.py'), *rest], check=False).returncode
        if _python_has_image_deps(sys.executable):
            return subprocess.run([sys.executable, str(WORKER_DIR / 'verify_silhouette_iou.py'), *rest], check=False).returncode
        if resolve_blender():
            return _run_blender('verify_silhouette_iou.py', rest)
        sys.stderr.write(
            'Error: check-iou requires either Blender (uses built-in bpy + numpy) '
            'or Python with numpy and Pillow installed.\n'
        )
        return 1

    blender_map = {
        'optimize': 'optimize_glb.py',
        'guides': 'render_ortho_guides.py',
        'fuse': 'fuse_multiview_texture.py',
        'preview': 'preview_8view.py',
        'repair': 'repair_glb.py',
        'rig': 'auto_rig_glb.py',
    }
    if cmd in blender_map:
        if not rest:
            sys.stderr.write(f'Missing arguments for "{cmd}". Run with --help.\n')
            return 1
        if rest[0] not in ('-h', '--help'):
            _check_input_safe(rest[0])
        return _run_blender(blender_map[cmd], rest)

    sys.stderr.write(f'Unknown command: {cmd}\n')
    print_usage()
    return 1


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
