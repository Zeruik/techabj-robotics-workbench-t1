"""Run the installed gateway using two pseudo-terminals, UDP and synthetic video."""
import json
import os
from pathlib import Path
import pty
import signal
import socket
import subprocess
import tempfile
import time

import cv2
import numpy as np
import rclpy
from rclpy.qos import qos_profile_sensor_data
from sensor_msgs.msg import CompressedImage, Imu, MagneticField, JointState, NavSatFix
from std_msgs.msg import Float64, String

rclpy.init()
node = rclpy.create_node("gateway_probe")
received = {}
cfg = json.loads((Path.home() / ".config/techabj-t1/sensors.json").read_text())


cfg["imu_topics"] = {"back": "/isolated/back"}
stamps = set()
metadata = set()
node.create_subscription(String, "/t1/timing", lambda msg: metadata.add(json.loads(msg.data)["host_ns"]), qos_profile_sensor_data)


def listen(topic, kind):
    def record(msg):
        received[topic] = msg
        if topic == "imu/back/data_raw":
            stamps.add(str(msg.header.stamp.sec * 10**9 + msg.header.stamp.nanosec))
    route = "/isolated/back" if topic == "imu/back/data_raw" else "/t1/" + topic
    node.create_subscription(kind, route, record, qos_profile_sensor_data)


for name in cfg["imus"]:
    listen("imu/" + name + "/data_raw", Imu)
listen("imu/back/mag", MagneticField)
listen("camera/image_raw/compressed", CompressedImage)
listen("motor/left_knee/state", JointState)
listen("motor/left_knee/current_a", Float64)
listen("terrain", String)
listen("gps/fix", NavSatFix)
with tempfile.TemporaryDirectory() as tmp:
    cfg["video"] = tmp + "/camera.avi"
    video = cv2.VideoWriter(cfg["video"], cv2.VideoWriter_fourcc(*"MJPG"), 20, (96, 64))
    for _ in range(100):
        video.write(np.full((64, 96, 3), 130, dtype=np.uint8))
    video.release()
    ports = [pty.openpty(), pty.openpty()]
    gps, slave_gps = pty.openpty()
    cfg["gps"] = os.ttyname(slave_gps)
    cfg["serial"] = [os.ttyname(slave) for master, slave in ports]
    path = Path(tmp, "config.json")
    path.write_text(json.dumps(cfg))
    proc = subprocess.Popen(["techabj-ros", "start", "--config", str(path)])
    udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    target = ("127.0.0.1", cfg["port"])
    try:
        deadline = time.monotonic() + 30
        while (len(received) < 11 or not stamps.intersection(metadata)) and time.monotonic() < deadline:
            os.write(gps, b"$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47\r\n")
            assert proc.poll() is None
            udp.sendto(b'{"id":"back","gyro":[0,0,NaN],"accel":[0,0,0]}', target)
            udp.sendto(b'{"id":"terrain","label":"stairs"}', target)
            udp.sendto(b'{"id":"left_knee","torque_nm":3,"angle_rad":0.2,"absolute_rad":1,"current_a":2,"voltage_v":24}', target)
            for i, key in enumerate(cfg["imus"]):
                sample = dict(id=key, gyro=[i, 0, 0], accel=[0, 0, 9.81])
                if i:
                    os.write(ports[(i-1)//2][0], (json.dumps(sample) + "\n").encode())
                else:
                    udp.sendto(json.dumps(dict(sample, mag=[0, 0, 1e-5])).encode(), target)
            until = time.monotonic() + 0.1
            while time.monotonic() < until:
                rclpy.spin_once(node, timeout_sec=0.01)
        print("Received", sorted(received))
        assert stamps.intersection(metadata)
        for i, key in enumerate(cfg["imus"]):
            msg = received["imu/" + key + "/data_raw"]
            assert msg.header.frame_id == "imu_" + key
            assert msg.header.stamp.sec > 0
            assert msg.angular_velocity.x == i and msg.orientation_covariance[0] == -1
        assert received["imu/back/mag"].magnetic_field.z == 1e-5
        assert received["terrain"].data == "stairs"
        assert abs(received["gps/fix"].latitude - 48.1173) < 1e-6
        assert abs(received["gps/fix"].altitude - 592.3) < 1e-6
        assert received["motor/left_knee/state"].effort[0] == 3
        assert received["motor/left_knee/current_a"].data == 2
        image = cv2.imdecode(np.frombuffer(received["camera/image_raw/compressed"].data, np.uint8), 1)
        assert image.shape == (64, 96, 3)
    finally:
        proc.send_signal(signal.SIGINT)
        proc.wait(timeout=10)
        node.destroy_node()
        rclpy.shutdown()
