"""The C worker transport must preserve camera exposures and the Python sensor API."""
import unittest
from unittest.mock import Mock

from simulation import DEFAULTS, Simulation
from user_controller import UserController


class CameraTransportTests(unittest.TestCase):
    def test_native_pixels_repeat_change_and_reset(self):
        controller = UserController.__new__(UserController)
        controller.kind = 'c'
        controller.step_timeout = .1
        controller._call = Mock(return_value={})
        controller.reset(DEFAULTS)

        image = [24] * 4800
        sensors = dict(frame_new=1, camera_gray=image)
        controller.step(sensors)
        self.assertEqual(controller._call.call_args.args[1]['camera_gray'], bytes(image))
        controller.step(sensors)
        self.assertEqual(controller._call.call_args.args[1], dict(frame_new=1, camera_gray=None))
        self.assertIs(sensors['camera_gray'], image)

        # A reused, mutable caller buffer can change even with frame_new clear.
        image[0] = 240
        sensors['frame_new'] = 0
        controller.step(sensors)
        self.assertEqual(controller._call.call_args.args[1]['camera_gray'], bytes(image))
        controller.reset(DEFAULTS)
        controller.step(sensors)
        self.assertEqual(controller._call.call_args.args[1]['camera_gray'], bytes(image))

    def test_python_sensor_image_stays_a_list(self):
        sim = Simulation()
        self.addCleanup(sim.close)
        sim.user_controller = Mock(kind='python')
        sim.capture_camera()
        pixels = sim.camera_queue[-1][1]['mask']
        self.assertIsInstance(pixels, list)
        self.assertEqual(pixels, sim.camera_mask.ravel().tolist())


if __name__ == '__main__':
    unittest.main()
