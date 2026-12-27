"""Validate an installed Go2 description package exported by the Windows app."""

import json
import math
import os
import signal
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path

import rclpy
import yaml
from ament_index_python.packages import get_package_share_directory
from rclpy.qos import DurabilityPolicy, QoSProfile
from sensor_msgs.msg import JointState
from std_msgs.msg import String
from tf2_msgs.msg import TFMessage


def check_install():
    share = Path(get_package_share_directory("go2_description"))
    text = (share / "urdf/robot.urdf").read_text(encoding="utf-8")
    robot = ET.fromstring(text)
    assert len(robot.findall("link")) == 42
    assert len(robot.findall("joint")) == 41
    meshes = set()
    prefix = "package://go2_description/"
    for mesh in robot.findall(".//mesh"):
        uri = mesh.attrib["filename"]
        assert uri.startswith(prefix)
        file = (share / uri[len(prefix):]).resolve()
        assert file.is_relative_to(share.resolve()) and file.stat().st_size > 0
        meshes.add(file)
    assert len(meshes) == 7
    config = yaml.safe_load((share / "rviz/model.rviz").read_text())
    assert config["Visualization Manager"]["Global Options"]["Fixed Frame"] == "base"
    report = json.loads((share / "workbench.json").read_text(encoding="utf-8"))
    assert report["ros2"]["errors"] == []
    assert report["ros2"]["root"] == "base"
    assert report["ros2"]["previewRoot"] == "workbench_root"
    assert len(report["analysis"]["ranges"]) == 12
    for leg in ("FL", "FR", "RL", "RR"):
        assert len(report["analysis"]["workspace"]["bounds"][leg + "_foot"]) == 6
    print("Installed package OK. 42 links, 41 joints, 7 unique meshes, root base.", flush=True)
    pose = json.loads((share / "config/pose.json").read_text())
    assert len(pose) == 12 and all(report["pose"][k] == [v] for k, v in pose.items())
    return robot, pose


def verify_topics(robot, pose, with_rviz):
    expected = {"/tf_static": set(), "/tf": set()}
    limits = {}
    for joint in robot.findall("joint"):
        fixed = joint.attrib["type"] == "fixed"
        if not fixed:
            limit = joint.find("limit")
            limits[joint.attrib["name"]] = tuple(float(limit.attrib[k]) for k in ("lower", "upper"))
        expected["/tf_static" if fixed else "/tf"].add(
            (joint.find("parent").attrib["link"], joint.find("child").attrib["link"])
        )
    assert len(limits) == 12
    expected["/tf_static"].add(("workbench_root", "base"))
    received = {"/tf_static": set(), "/tf": set()}
    names = set()
    description = []
    rclpy.init()
    node = rclpy.create_node("verify_workbench_output")
    latched = QoSProfile(depth=1, durability=DurabilityPolicy.TRANSIENT_LOCAL)

    def check_joints(msg):
        assert len(msg.name) == len(msg.position) == len(limits)
        for name, value in zip(msg.name, msg.position):
            lo, hi = limits[name]
            assert lo <= value <= hi, (name, value, lo, hi)
            assert math.isclose(pose[name], value, abs_tol=1e-7), (name, value, pose[name])
            names.add(name)

    def check_tf(msg, topic):
        for tf in msg.transforms:
            t, q = tf.transform.translation, tf.transform.rotation
            assert all(math.isfinite(v) for v in (t.x, t.y, t.z, q.x, q.y, q.z, q.w))
            assert math.isclose(math.hypot(q.x, q.y, q.z, q.w), 1.0, abs_tol=1e-5)
            received[topic].add((tf.header.frame_id, tf.child_frame_id))

    node.create_subscription(JointState, "/joint_states", check_joints, 10)
    node.create_subscription(String, "/robot_description", lambda m: description.append(m.data), latched)
    node.create_subscription(TFMessage, "/tf", lambda m: check_tf(m, "/tf"), 50)
    node.create_subscription(TFMessage, "/tf_static", lambda m: check_tf(m, "/tf_static"), latched)
    launch = subprocess.Popen(
        ["ros2", "launch", "go2_description", "display.launch.py",
         "rviz:=" + str(with_rviz).lower()],
        start_new_session=True,
    )
    try:
        deadline = time.monotonic() + 90
        rviz_ready = None
        while time.monotonic() < deadline:
            assert launch.poll() is None, "ROS 2 launch stopped unexpectedly"
            rclpy.spin_once(node, timeout_sec=0.25)
            if description and names == set(limits) and received == expected:
                parsed = ET.fromstring(description[-1])
                assert parsed.get("name") == robot.get("name") and len(parsed.findall("link")) == 43
                if with_rviz:
                    listeners = node.get_subscriptions_info_by_topic("/robot_description")
                    if not any("rviz" in sub.node_name for sub in listeners):
                        continue
                    if not rviz_ready:
                        rviz_ready = time.monotonic()
                    if time.monotonic() - rviz_ready < 6:
                        continue
                    subprocess.run(["scrot", "-o", "/output/rviz.png"], check=True)
                    print("RViz subscribed to the description. Saved the Xvfb view.", flush=True)
                print("ROS 2 " + os.environ["ROS_DISTRO"] + " launch OK. /robot_description, /joint_states (12 match exported pose), "
                      "/tf (12) and /tf_static (29 + KDL mount) match the exported model.", flush=True)
                return
        raise RuntimeError(f"Missing ROS messages. Description={bool(description)}, joints={len(names)}, "
                           f"dynamic={len(received['/tf'])}, static={len(received['/tf_static'])}")
    finally:
        if launch.poll() is None:
            # Let ros2 launch deliver one interrupt to each node.
            launch.send_signal(signal.SIGINT)
            try:
                launch.wait(timeout=15)
            except subprocess.TimeoutExpired:
                os.killpg(launch.pid, signal.SIGKILL)
                launch.wait()
                raise
        node.destroy_node()
        rclpy.shutdown()


if __name__ == "__main__":
    verify_topics(*check_install(), with_rviz="--rviz" in sys.argv)
