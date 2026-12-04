"""Deterministic regression checks for OpenGame Local 3D Asset Forge.

Run with: python3 -I tests/test_local_3d_forge.py
"""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / 'skills/openmotion-game/scripts/local_3d_forge.py'
WORKER_DIR = ROOT / 'skills/openmotion-game/scripts/local_3d_forge'
DOC = ROOT / 'skills/openmotion-game/references/game-local-3d-forge.md'


class Local3DForgeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.tmp = Path(self.temp.name).resolve()

    def _clean_env(self):
        """Return an isolated environment with no pre-installed TripoSR or Blender paths."""
        env = {
            'PATH': os.environ.get('PATH', '/usr/bin:/bin'),
            'HOME': str(self.tmp / 'empty_home'),
            'XDG_CONFIG_HOME': str(self.tmp / 'empty_cfg'),
            'XDG_CACHE_HOME': str(self.tmp / 'empty_cache'),
            'TRIPOSR_ROOT': '',
            'TRIPOSR_RUNNER': '',
            'BLENDER_BIN': '',
        }
        return env

    def test_help_lists_all_subcommands(self):
        res = subprocess.run([sys.executable, '-I', str(CLI), '--help'], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0)
        for cmd in ('doctor', 'generate', 'optimize', 'guides', 'check-iou', 'fuse', 'preview', 'repair', 'rig'):
            self.assertIn(cmd, res.stdout)

    def test_doctor_json_never_downloads_when_missing(self):
        env = self._clean_env()
        res = subprocess.run([sys.executable, '-I', str(CLI), 'doctor', '--json'], env=env, capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr)
        data = json.loads(res.stdout)
        self.assertFalse(data['triposr_ready'])
        self.assertIn('check_iou_ready', data)
        self.assertIn('python_image_deps', data)
        self.assertTrue(data['download_consent_required'])
        self.assertGreaterEqual(data['first_time_download_gb'], 2.5)
        self.assertFalse((self.tmp / 'empty_cache').exists())

    def test_generate_refuses_silent_download_and_mentions_consent(self):
        ref = self.tmp / 'front.png'
        ref.write_bytes(b'\x89PNG\r\n\x1a\n')
        out = self.tmp / 'out.glb'
        res = subprocess.run(
            [sys.executable, '-I', str(CLI), 'generate', str(ref), str(out)],
            env=self._clean_env(),
            capture_output=True,
            text=True,
        )
        self.assertEqual(res.returncode, 2)
        self.assertIn('2.7 GB', res.stderr)
        self.assertIn('confirmation', res.stderr.lower())
        self.assertFalse(out.exists())

    def test_refuses_symlink_input(self):
        real_file = self.tmp / 'real.glb'
        real_file.write_bytes(b'glTF')
        link_file = self.tmp / 'link.glb'
        try:
            link_file.symlink_to(real_file)
        except OSError:
            self.skipTest('host does not permit symlinks')
        res = subprocess.run(
            [sys.executable, '-I', str(CLI), 'repair', str(link_file), '--inspect'],
            env=self._clean_env(),
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(res.returncode, 0)
        self.assertIn('symlink', res.stderr.lower())

    def test_worker_scripts_compile_and_default_csp_safe_no_draco(self):
        expected_workers = [
            'optimize_glb.py',
            'render_ortho_guides.py',
            'verify_silhouette_iou.py',
            'fuse_multiview_texture.py',
            'preview_8view.py',
            'repair_glb.py',
            'auto_rig_glb.py',
        ]
        for name in expected_workers:
            path = WORKER_DIR / name
            self.assertTrue(path.is_file(), f'Missing worker: {name}')
            source = path.read_text(encoding='utf-8')
            compile(source, str(path), 'exec')
            if 'export_draco_mesh_compression_enable' in source:
                self.assertIn('export_draco_mesh_compression_enable=args.draco', source,
                              f'{name} must keep Draco opt-in for OpenGame worker-src none CSP')

    def test_reference_doc_includes_mandatory_download_consent(self):
        text = DOC.read_text(encoding='utf-8')
        self.assertIn('1.68 GB', text)
        self.assertIn('2.7 GB', text)
        self.assertIn('confirmation', text.lower())
        self.assertIn('doctor', text)
        self.assertNotIn('skills/openmotion-game/scripts/local_3d_forge.py', text)
        self.assertNotIn('openmotion_asset_manage(action:"present_asset"', text)

    def test_auto_rig_does_not_expose_unimplemented_source_rig(self):
        source = (WORKER_DIR / 'auto_rig_glb.py').read_text(encoding='utf-8')
        self.assertNotIn('--source-rig', source)

    def test_repair_guards_rigged_geometry_edits(self):
        source = (WORKER_DIR / 'repair_glb.py').read_text(encoding='utf-8')
        self.assertIn('rig_unsafe_flags', source)
        self.assertIn('if arms and rig_unsafe_flags:', source)

    def test_preview_sizes_ortho_camera_to_projected_silhouette(self):
        source = (WORKER_DIR / 'preview_8view.py').read_text(encoding='utf-8')
        self.assertIn('max_projected_span', source)
        self.assertIn('cam_data.ortho_scale = ortho_scale', source)


if __name__ == '__main__':
    unittest.main()
