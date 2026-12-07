"""Check controller selection before loading any native code."""
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import ustb_controller


class PortableControllerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.bin = Path(temp.name) / 'ustb'
        for context in (
            patch.object(ustb_controller, 'BINARY_DIR', self.bin),
            patch.object(ustb_controller.sysconfig, 'get_platform', return_value='win-amd64'),
            patch.dict(os.environ, {'PVC_SIMULATOR_OFFLINE': '0'}),
        ):
            context.start()
            self.addCleanup(context.stop)

    def test_source_checkout_compiles_original_preset(self):
        with patch.object(ustb_controller, 'ustb_archive', return_value=b'zip') as archive, \
                patch.object(ustb_controller, 'prepare_project') as build:
            ustb_controller.open_ustb_controller(directory='preview')
        archive.assert_called_once_with()
        build.assert_called_once_with('ustb-reference.zip', b'zip', directory='preview')

    def test_missing_or_corrupt_offline_package_fails_without_building(self):
        with patch.dict(os.environ, {'PVC_SIMULATOR_OFFLINE':'1'}), \
                patch.object(ustb_controller, 'ustb_archive', side_effect=AssertionError):
            with self.assertRaises(ValueError):
                ustb_controller.open_ustb_controller()
            self.bin.mkdir()
            (self.bin / 'manifest.json').write_text('{}', encoding='utf-8')
            (self.bin / 'controller.dll').write_bytes(b'damaged')
            with self.assertRaises(ValueError):
                ustb_controller.open_ustb_controller()

    def test_bundled_controller_uses_only_fixed_library(self):
        self.bin.mkdir()
        library = self.bin / 'controller.dll'
        library.write_bytes(b'example')
        digest = hashlib.sha256(library.read_bytes()).hexdigest()
        meta = dict(sha256=digest, api_version=1, platform='win-amd64',
                    upstream_revision=ustb_controller.REVISION)
        (self.bin / 'manifest.json').write_text(json.dumps(meta), encoding='utf-8')
        with patch.object(ustb_controller, 'UserController') as worker, \
                patch.object(ustb_controller, 'ustb_archive', side_effect=AssertionError):
            ustb_controller.open_ustb_controller()
        args = worker.call_args.args
        self.assertEqual(args[:2], ('c', library))
        self.assertEqual(args[2]['sha256'], digest)
