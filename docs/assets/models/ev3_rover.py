"""Starter program for ev3_rover.ldr.

Made by generate_pybricks_stub. It needs the Pybricks firmware (https://pybricks.com), not LEGO's own.
For the first run, hold the robot with its wheels off the ground.
"""

from pybricks.hubs import EV3Brick
from pybricks.ev3devices import ColorSensor, Motor
from pybricks.parameters import Direction, Port, Stop
from pybricks.robotics import DriveBase
from pybricks.tools import wait

hub = EV3Brick()

# Drive motors. If the robot turns on the spot instead of driving straight, change CLOCKWISE to
# COUNTERCLOCKWISE (or back) for one motor. If it drives backwards, change both.
left_motor = Motor(Port.B, Direction.CLOCKWISE)
right_motor = Motor(Port.C, Direction.CLOCKWISE)

WHEEL_DIAMETER = 43.2  # mm. Drives too far? Make it a little larger.
AXLE_TRACK = 112  # mm between the middles of the wheels. Turns too far? Smaller.
MAX_SPEED = 200  # mm/s
robot = DriveBase(left_motor, right_motor, WHEEL_DIAMETER, AXLE_TRACK)
robot.settings(straight_speed=MAX_SPEED)

# Attachment motors. Before you start the program, put each attachment in the middle of its travel:
# that position is 0 degrees.
ATTACHMENT_LIMIT = 50  # degrees each way. More can break the attachment.
ATTACHMENT_SPEED = 200  # degrees per second
attachment_1 = Motor(Port.A)  # Motor, Medium, EV3 with White Case
attachment_1.reset_angle(0)


def move_to(motor, angle):
    """Turn an attachment motor to an angle within the limit. Lets go if it gets stuck."""
    angle = max(-ATTACHMENT_LIMIT, min(ATTACHMENT_LIMIT, angle))
    motor.run_target(ATTACHMENT_SPEED, angle, Stop.HOLD, wait=False)
    while not motor.done():
        if motor.stalled():
            motor.stop()
            print("Attachment is stuck at", motor.angle(), "degrees")
            return False
        wait(10)
    return True


color_sensor = ColorSensor(Port.S1)  # Sensor, Colour, EV3 with White Case

# --- Your program starts here ---
hub.speaker.beep()
print("color_sensor:", color_sensor.reflection())
robot.straight(300)  # 30 cm forward
# robot.turn(90)  # Turn right
# move_to(attachment_1, 45)
