import base64
import math
import tempfile
import unittest

import numpy as np

from editor_course import EditorMaps
from editor_preview import DraftCamera, DraftSurface
from simulation import Simulation


def oval():
    return dict(name='标线测试', start=[0., 0., 0.], road_width=.45, primitives=[
        dict(kind='line', a=[0., 0.], b=[3., 0.], element='直道'),
        dict(kind='arc', centre=[3., 1.], radius=1., start_deg=-90, end_deg=90, element='左弯'),
        dict(kind='line', a=[3., 2.], b=[0., 2.], element='直道'),
        dict(kind='arc', centre=[0., 1.], radius=1., start_deg=90, end_deg=270, element='左弯')],
        objects=[dict(kind='zebra', primitive=0, along=.9), dict(kind='zebra', primitive=2, along=1.2)])


class ZebraStartTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.maps = EditorMaps(folder.name)
        self.sim = Simulation(editor_maps=self.maps)
        self.addCleanup(self.sim.close)

    def test_three_launch_choices_survive_save_reload_and_reset(self):
        cases = [({}, [.5, 0., 0.]),
                 ({'launch': {'mode':'road'}}, [0., 0., 0.]),
                 ({'launch': {'mode':'zebra','object':1}, 'start':[1.8, 2., -math.pi]}, [1.8, 2., -math.pi])]
        ids = set()
        for updates, expected in cases:
            with self.subTest(updates=updates):
                key, _ = self.maps.save({**oval(), **updates})
                ids.add(key)
                self.assertEqual(self.maps.save(self.maps.load(key))[0], key)
                self.sim.reset({'course':key})
                np.testing.assert_allclose([self.sim.x,self.sim.y], expected[:2], atol=1e-10)
                self.assertAlmostEqual(math.remainder(self.sim.yaw-expected[2], 2*math.pi), 0.)
                self.assertEqual(self.sim.progress, self.sim.start_progress)
        self.assertEqual(len(ids), len(cases))

    def test_preview_and_replay_frames_show_all_nine_strips(self):
        track = oval()
        key, _ = self.maps.save(track)
        sim = self.sim
        sim.reset({'course':key})
        plain, _ = self.maps.save({**track,'objects':[]})
        pose = (sim.x, sim.y, sim.yaw)
        mask, _ = sim.render_camera()
        dx, dy = sim.camera_ground[:,:,0], sim.camera_ground[:,:,1]
        expected_ink = np.zeros_like(mask, dtype=bool)
        for n in range(-4,5):
            stripe = (np.abs(dx-.40)<.05) & (np.abs(dy-.05*n)<.0125)
            self.assertTrue(stripe.any())
            expected_ink |= stripe
        batch = sim.step(8, 0, replay_frames=True)
        bits = base64.b64decode(batch['camera_frames'][-1]['camera_bits'])
        np.testing.assert_array_equal(np.unpackbits(np.frombuffer(bits, dtype='u1')).reshape(mask.shape), mask>128)
        sim.reset({'course':plain})
        plain_mask, _ = sim.render_camera(pose)
        np.testing.assert_array_equal(mask!=plain_mask, expected_ink)
        preview = DraftCamera(DraftSurface(track), {}, 1.)
        preview.camera_geometry()
        np.testing.assert_array_equal(preview.render_camera(pose)[0], mask)


if __name__ == '__main__':
    unittest.main()
