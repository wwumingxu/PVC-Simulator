"""Longitudinal and lateral contact forces for the bicycle model (SI units)."""
from math import copysign, cos, hypot, sin, sqrt, tan

G = 9.81
# Fixed motor force assumptions, matched to the old cap at a nominal 1 kg.
# Changing the simulated mass must not silently change the motor.
MOTOR_GAIN_KG = 1.0
DRIVE_N = 5.0
BRAKE_N = 8.0


def signed_limit(value, bound):
    return copysign(min(abs(value), bound), value)


class GroundContact:
    def __init__(self, config):
        self.mass = config['vehicle_mass_kg']
        self.normal = self.mass * G
        self.mu, self.crr = config['ground_mu'], config['rolling_crr']
        self.grip = self.mu * self.normal
        self.roll_cap = min(self.crr * self.normal, self.grip)
        self.tau = config['motor_time_ms'] / 1000.
        self.wheelbase = config['wheelbase']
        self.fx = self.fy = self.rolling = 0.
        self.limited = False
        self.pitch = 0.
        self.grade_force = 0.

    def _side(self, speed, target, enabled, dt):
        # Each side represents half of the vehicle's mass and normal load.
        half = self.mass / 2
        error = target - speed
        motor_cap = (BRAKE_N if speed * error < 0 else DRIVE_N) / 2
        motor = signed_limit(error * MOTOR_GAIN_KG / (2*self.tau),
                             min(motor_cap, half*abs(error)/dt)) if enabled else 0.
        # Rolling loss opposes motion and cannot reverse a stationary wheel.
        # Using the free-step momentum also prevents chatter when coming to rest.
        free_force = half * speed / dt + motor + self.grade_force/2
        roll = -signed_limit(free_force, self.roll_cap/2)
        wanted = motor + roll
        fx = signed_limit(wanted, self.grip/2)
        return speed + dt*(fx+self.grade_force/2)/half, fx, roll*(fx/wanted if wanted else 1.), abs(wanted) > self.grip/2 + 1e-10

    def step(self, left, right, target_l, target_r, steer, enabled, dt, pitch=0.):
        if pitch != self.pitch:
            self.pitch = pitch
            self.normal = self.mass * G * cos(pitch)
            self.grip = self.mu * self.normal
            self.roll_cap = min(self.crr * self.normal, self.grip)
            self.grade_force = -self.mass * G * sin(pitch)
        l, fl, rl, sat_l = self._side(left, target_l, enabled, dt)
        r, fr, rr, sat_r = self._side(right, target_r, enabled, dt)
        v = (left + right + l + r) / 4  # signed midpoint velocity
        wanted_y = self.mass * v*v * tan(steer) / self.wheelbase
        # Longitudinal demand is allocated first. Each side can use the
        # remainder of its force circle for turning; yaw follows delivered force.
        side_sq = (self.grip/2)**2
        avail_l = sqrt(max(0., side_sq - fl*fl))
        avail_r = sqrt(max(0., side_sq - fr*fr))
        self.fy = signed_limit(wanted_y/2, avail_l) + signed_limit(wanted_y/2, avail_r)
        self.fx, self.rolling = fl+fr, rl+rr
        self.limited = sat_l or sat_r or abs(self.fy) + 1e-10 < abs(wanted_y)
        yaw_rate = self.fy / (self.mass*v) if abs(v)>1e-12 else 0.
        return l, r, v, yaw_rate

    def telemetry(self):
        return dict(vehicle_mass_kg=self.mass, ground_mu=self.mu, rolling_crr=self.crr,
                    normal_force_n=round(self.normal,5), grip_limit_n=round(self.grip,5),
                    ground_force_n=round(hypot(self.fx,self.fy),5),
                    ground_fx_n=round(self.fx,5), ground_fy_n=round(self.fy,5),
                    rolling_force_n=round(self.rolling,5), grip_limited=int(self.limited))
