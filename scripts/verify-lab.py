"""Smoke-test portable exports on ROS 2 with synthetic IMU and image messages."""
import json
import os
import signal
import subprocess
import sys
import time
import tempfile
from pathlib import Path

import rclpy
from ament_index_python.packages import get_package_share_directory
from rclpy.qos import qos_profile_sensor_data
from rosidl_runtime_py.utilities import get_message
from sensor_msgs.msg import JointState
from tf2_msgs.msg import TFMessage


def stop(proc):
    if proc.poll() is None:
        proc.send_signal(signal.SIGINT)
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
            raise


def exercise(kind, count):
    name = "lab_" + kind + "_description"
    root = Path(get_package_share_directory(name))
    tool = root / "tools/inspect.py3"
    subprocess.run([sys.executable, tool, "check"], check=True)
    frames = json.loads((root / "config/frames.json").read_text())
    expected = {e["child"] for e in frames["edges"]} | {frames["root"]}
    received, joints = set(), set()
    node = rclpy.create_node("check_" + kind)
    from rclpy.qos import QoSProfile, DurabilityPolicy
    latched = QoSProfile(depth=1, durability=DurabilityPolicy.TRANSIENT_LOCAL)
    for topic in ("/tf", "/tf_static"):
        node.create_subscription(TFMessage, topic,
            lambda msg: received.update(t.child_frame_id for t in msg.transforms),
            20 if topic == "/tf" else latched)
    node.create_subscription(JointState, "/joint_states", lambda msg: joints.update(msg.name), 10)
    launch = subprocess.Popen(["ros2", "launch", name, "display.launch.py", "rviz:=false"],
                              start_new_session=True)
    try:
        end = time.monotonic() + 45
        while time.monotonic() < end:
            assert launch.poll() is None
            rclpy.spin_once(node, timeout_sec=0.2)
            if expected <= received and len(joints) == count:
                break
        else:
            raise RuntimeError((name, expected-received, joints))
        print(name, "TF and joint state OK", flush=True)
        topics = json.loads((root / "config/topics.json").read_text())["topics"]
        assert len(topics) == {"exo": 5, "rover": 5, "rig": 6}[kind]
        if kind == "exo":
            cfg = json.loads((root / "config/gateway.json").read_text())
            assert set(cfg["imus"]) == {"back", "left_thigh", "left_shin", "right_thigh", "right_shin"}
            assert {(row["topic"],row["frame"]) for row in topics} == {
                ("/t1/imu/" + key + "/data_raw", "imu_" + key) for key in cfg["imus"]}
            assert all(t["frame"] in expected for t in topics)
        pubs = [(node.create_publisher(get_message(t["type"]), t["topic"], qos_profile_sensor_data),
                 get_message(t["type"])(), t["frame"]) for t in topics]
        watch = subprocess.Popen([sys.executable, tool, "watch", "--seconds", "4"])
        try:
            deadline = time.monotonic()+20
            while watch.poll() is None and time.monotonic()<deadline:
                for pub, msg, frame in pubs:
                    msg.header.stamp = node.get_clock().now().to_msg()
                    msg.header.frame_id = frame
                    pub.publish(msg)
                time.sleep(.05)
            assert watch.wait(timeout=3) == 0
        finally:
            stop(watch)
        if kind == "exo":
            with tempfile.TemporaryDirectory() as tmp:
                bag = Path(tmp) / "session"
                record = subprocess.Popen([sys.executable, tool, "record", "--output", str(bag)],
                                          start_new_session=True)
                try:
                    deadline = time.monotonic() + 14
                    while time.monotonic() < deadline:
                        assert record.poll() is None
                        for pub, msg, frame in pubs:
                            msg.header.stamp = node.get_clock().now().to_msg()
                            msg.header.frame_id = frame
                            pub.publish(msg)
                        if all(pub.get_subscription_count() for pub, _, _ in pubs):
                            time.sleep(1)
                            break
                        time.sleep(.1)
                finally:
                    if record.poll() is None:
                        os.killpg(record.pid, signal.SIGINT)
                        record.wait(timeout=15)
                import yaml
                meta = yaml.safe_load((bag / "metadata.yaml").read_text())["rosbag2_bagfile_information"]
                captured = {t["topic_metadata"]["name"] for t in meta["topics_with_message_count"]
                            if t["message_count"] > 0}
                assert {r["topic"] for r in topics} <= captured, captured
                print("rosbag2 captured all five IMUs", flush=True)
    finally:
        stop(launch)
        node.destroy_node()


for domain, (kind, count) in enumerate([("exo", 6), ("rover", 2), ("rig", 0)], 31):
    os.environ["ROS_DOMAIN_ID"] = str(domain)
    rclpy.init()
    try:
        exercise(kind, count)
    finally:
        rclpy.shutdown()
