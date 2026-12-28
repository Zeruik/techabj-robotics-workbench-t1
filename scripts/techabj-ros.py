#!/usr/bin/python3 -s
"""Read-only sensor gateway for Ubuntu. No actuator commands."""
import argparse
import hashlib
import ipaddress
import json
import math
import os
from pathlib import Path
import platform
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request

sys.path.insert(0, "/usr/share/techabj-t1")
import t1_io
from vekiro_stream import Capture, Timing, validate_routes

SYSTEMS = {
    "22.04": ("humble", "jammy", "110b9a462d55252decb8b7c816f61c2ba0d9890ce5fb93ac504e97cae5860d76"),
    "24.04": ("jazzy", "noble", "f31d84adf5054c7d60ded0e82c0f776a77ea33af53d08f40b9ad7c94cca55296"),
}
OS = platform.freedesktop_os_release()
DISTRO, SUITE, DIGEST = SYSTEMS.get(OS.get("VERSION_ID"), ("", "", ""))
CONFIG = Path.home() / ".config/techabj-t1/sensors.json"
IMUS = ["back", "left_thigh", "left_shin", "right_thigh", "right_shin"]
DEFAULT = dict(bind="127.0.0.1", port=9750, serial=[], baud=115200, video="", gps="", gps_baud=9600,
               namespace="t1", imus=IMUS, imu_topics={}, motors=["left_knee", "right_knee"],
               watch=["/scan", "/terrain", "/camera/image_raw"])
FIELDS = ("torque_nm", "current_a", "voltage_v", "angle_rad", "absolute_rad")
PACKAGES = ["ros-" + DISTRO + "-" + p for p in
            ("ros-base", "sensor-msgs", "ros2bag", "rosbag2-storage-default-plugins", "rosbag2-storage-mcap",
             "robot-state-publisher", "joint-state-publisher")] + ["python3-opencv", "python3-serial"]


def doctor():
    board = Path("/proc/device-tree/model")
    print(OS["PRETTY_NAME"], platform.machine(), board.read_text().strip("\0") if board.exists() else platform.processor())
    print("ROS 2:", DISTRO or "unsupported", "active:", os.getenv("ROS_DISTRO", "-"))
    print("Installed:", [p.parent.name for p in Path("/opt/ros").glob("*/setup.bash")])
    for pattern in ("serial/by-id/*", "ttyUSB*", "ttyACM*", "video*", "i2c-*", "spi*"):
        for device in sorted(Path("/dev").glob(pattern)):
            print(device, "readable" if os.access(device, os.R_OK) else "permission denied")
    print("CAN:", [p.name for p in Path("/sys/class/net").glob("*can*")])
    print("4G:", t1_io.modem())
    print("Config:", CONFIG, "exists" if CONFIG.exists() else "defaults")
    print("Missing:", [p for p in PACKAGES if subprocess.run(
        ["dpkg-query", "-W", "-f=" + "$" + "{Status}", p], capture_output=True,
        text=True).stdout != "install ok installed"])


def setup(yes):
    apt = ([] if os.geteuid() == 0 else ["sudo"]) + ["apt-get", "-o", "Acquire::Retries=3"]
    print("Install via apt:", *PACKAGES)
    add = not Path("/opt/ros", DISTRO, "setup.bash").exists() and not any(
        "packages.ros.org/ros2" in p.read_text(errors="replace")
        for p in Path("/etc/apt/sources.list.d").glob("*") if p.suffix in (".list", ".sources"))
    if add:
        print("Add official ROS 2 apt source 1.3.0:", SUITE)
    if not yes and input("继续安装？[y/N] ").strip().lower() != "y":
        return
    if add:
        name = f"ros2-apt-source_1.3.0.{SUITE}_all.deb"
        url = "https://github.com/ros-infrastructure/ros-apt-source/releases/download/1.3.0/" + name
        with tempfile.TemporaryDirectory() as folder:
            package = Path(folder, name)
            with urllib.request.urlopen(url, timeout=45) as response:
                data = response.read(2000000)
            if hashlib.sha256(data).hexdigest() != DIGEST:
                raise SystemExit("ROS apt source checksum mismatch")
            package.write_bytes(data)
            subprocess.run(apt + ["install", "--no-remove", "-y", str(package)], check=True)
    subprocess.run(apt + ["update"], check=True)
    subprocess.run(apt + ["install", "--no-remove", "-y", *PACKAGES], check=True)


def numbers(values, size):
    if not isinstance(values, list) or len(values) != size or any(
            type(x) not in (int, float) or not math.isfinite(x) or abs(x) > 1e9 for x in values):
        raise ValueError("invalid sample")
    return list(map(float, values))


def gateway(cfg, demo):
    import rclpy
    import rclpy.time
    from rclpy.qos import qos_profile_sensor_data
    from sensor_msgs.msg import Imu, MagneticField, CompressedImage, JointState
    from sensor_msgs.msg import NavSatFix, NavSatStatus
    from std_msgs.msg import Float64, String

    rclpy.init(args=[])
    node = rclpy.create_node("techabj_demo" if demo else "techabj_gateway")
    prefix = "/t1_demo/" if demo else "/" + cfg["namespace"] + "/"
    publishers = {}
    last = {}
    errors = 0
    frames = Capture()
    timing = Timing()
    mirror = socket.socket(socket.AF_INET, socket.SOCK_DGRAM) if cfg.get("studio") else None

    def send(topic, msg, frame):
        if hasattr(msg, "header"):
            msg.header.stamp = stamp
            msg.header.frame_id = frame
        if topic not in publishers:
            route = prefix + topic
            if not demo and topic.endswith("/data_raw"):
                route = cfg["imu_topics"].get(topic.split("/")[1], route)
            publishers[topic] = node.create_publisher(type(msg), route, qos_profile_sensor_data)
        publishers[topic].publish(msg)
        last[topic] = time.monotonic()

    def publish(d):
        key = d["id"]
        if not isinstance(key, str) or key not in cfg["imus"] + cfg["motors"] + ["terrain"]:
            raise ValueError("Unknown id")
        for k, limit in (("seq", 2**32), ("t_us", 2**53)):
            if k in d and (type(d[k]) is not int or not 0 <= d[k] < limit):
                raise ValueError("Invalid timestamp")
        if key in cfg["imus"]:
            imu = Imu()
            imu.orientation_covariance[0] = -1.0
            imu.angular_velocity.x, imu.angular_velocity.y, imu.angular_velocity.z = numbers(d["gyro"], 3)
            imu.linear_acceleration.x, imu.linear_acceleration.y, imu.linear_acceleration.z = numbers(d["accel"], 3)
            if "mag" in d:
                mag = MagneticField()
                mag.magnetic_field.x, mag.magnetic_field.y, mag.magnetic_field.z = numbers(d["mag"], 3)
                send("imu/" + key + "/mag", mag, "imu_" + key)
            send("imu/" + key + "/data_raw", imu, "imu_" + key)
        elif key in cfg["motors"]:
            values = numbers([d[k] for k in FIELDS], len(FIELDS))
            for name, value in zip(FIELDS, values):
                send("motor/" + key + "/" + name, Float64(data=value), key)
            send("motor/" + key + "/state", JointState(name=[key], position=[values[3]], effort=[values[0]]), key)
        elif key == "terrain" and isinstance(d["label"], str) and len(d["label"]) <= 100:
            send("terrain", String(data=d["label"]), key)
        else:
            raise ValueError("unknown id")
        info = timing.observe(d, host_ns)
        fields = ("gyro", "accel", "mag") if key in cfg["imus"] else FIELDS if key in cfg["motors"] else ("label",)
        clean = {k: d[k] for k in ("id", "seq", "t_us", *fields) if k in d}
        clean["ts"] = host_ns // 1000000
        if mirror:
            try:
                mirror.sendto(json.dumps(clean, allow_nan=False).encode(), ("127.0.0.1", 9751))
            except (OSError, ValueError):
                pass
        send("timing", String(data=json.dumps(info)), key)
        if key in cfg["motors"]:
            send("motor/" + key + "/sample", String(data=json.dumps(clean)), key)

    def reader(source):
        while rclpy.ok():
            handle = None
            try:
                if source == "video":
                    import cv2
                    video = cfg["video"]
                    handle = cv2.VideoCapture(int(video) if video.isdecimal() else video)
                    while rclpy.ok():
                        ok, image = handle.read()
                        captured = time.time_ns()
                        if not ok:
                            break
                        ok, buf = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 80])
                        if ok:
                            frames.put("video", buf.tobytes(), captured)
                        time.sleep(0.03)
                else:
                    import serial
                    gps = source == cfg["gps"]
                    handle = serial.Serial(source, cfg["gps_baud"] if gps else cfg["baud"], timeout=1, exclusive=True)
                    while rclpy.ok():
                        line = handle.read_until(size=4096)
                        if line.endswith(b"\n"):
                            if gps:
                                if line[3:6] == b"GGA":
                                    frames.put("gps", line)
                            else:
                                frames.put("serial", line.decode("utf8", "replace"))
            except Exception as exc:
                print("Input retry:", type(exc).__name__, flush=True)
            finally:
                if handle is not None:
                    handle.release() if source == "video" else handle.close()
            time.sleep(2)

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    if not demo:
        sock.bind((str(ipaddress.IPv4Address(cfg["bind"])), cfg["port"]))
        sock.setblocking(False)
        for device in cfg["serial"] + ([cfg["gps"]] if cfg["gps"] else []) + (["video"] if cfg["video"] else []):
            threading.Thread(target=reader, args=(device,), daemon=True).start()
    print("Publishing", prefix, "Ctrl+C to stop", flush=True)
    report = 0
    try:
        while rclpy.ok():
            rclpy.spin_once(node, timeout_sec=0.05 if demo else 0.002)
            if demo:
                for key in cfg["imus"]:
                    host_ns = time.time_ns()
                    stamp = rclpy.time.Time(nanoseconds=host_ns).to_msg()
                    publish(dict(id=key, gyro=[0, 0, 0], accel=[0, 0, 9.81],
                                 **({"mag": [0.00002, 0, 0]} if key == "back" else {})))
            else:
                for _ in range(32):
                    try:
                        data = sock.recv(4097)
                    except BlockingIOError:
                        break
                    if len(data) <= 4096:
                        frames.put("udp", data.decode("utf8", "replace"))
                    else:
                        errors += 1
                for kind, host_ns, item in frames.drain():
                    stamp = rclpy.time.Time(nanoseconds=host_ns).to_msg()
                    try:
                        if kind == "gps":
                            fix = t1_io.gga(item.decode("ascii"))
                            msg = NavSatFix()
                            msg.status.status = NavSatStatus.STATUS_FIX if fix else NavSatStatus.STATUS_NO_FIX
                            msg.latitude, msg.longitude, msg.altitude = fix or (math.nan,) * 3
                            send("gps/fix", msg, "gps_link")
                        elif isinstance(item, bytes):
                            send("camera/image_raw/compressed", CompressedImage(format="jpeg", data=item), "camera_optical")
                        else:
                            publish(json.loads(item))
                    except (KeyError, TypeError, ValueError, RecursionError, OverflowError, AssertionError):
                        errors += 1
            now = time.monotonic()
            if now >= report:
                missing = [key for key in cfg["imus"] if now - last.get("imu/" + key + "/data_raw", -10) > 2]
                print("IMU missing (>2s):", missing, "invalid:", errors, "drops:", dict(frames.drops),
                      "seq gaps:", dict(timing.loss), "clock/order:", dict(timing.resets), flush=True)
                report = now + 3
    except KeyboardInterrupt:
        pass
    finally:
        sock.close()
        if mirror:
            mirror.close()
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()


def configure(path):
    cfg = DEFAULT.copy()
    if path.exists():
        cfg.update(json.loads(path.read_text()))
    devices = sorted(Path("/dev/serial/by-id").glob("*"))
    known = {d.resolve() for d in devices}
    devices.extend(d for mask in ("ttyACM*", "ttyUSB*") for d in sorted(Path("/dev").glob(mask)) if d not in known)
    for i, port in enumerate(devices, 1):
        print(i, port)
    answer = input("ESP32 串口编号，用空格分隔，0 清空，回车保留 > ").split()
    if answer:
        if answer == ["0"]:
            cfg["serial"] = []
        elif all(s.isdecimal() and 1 <= int(s) <= len(devices) for s in answer):
            cfg["serial"] = list(dict.fromkeys(str(devices[int(s)-1]) for s in answer))
        else:
            raise ValueError("串口编号无效")
    gps = input("GPS NMEA 串口编号，0 清空，回车保留 > ").strip()
    if gps:
        if not gps.isdecimal() or int(gps) > len(devices):
            raise ValueError("GPS 串口编号无效")
        cfg["gps"] = str(devices[int(gps)-1]) if int(gps) else ""
        if cfg["gps"]:
            cfg["gps_baud"] = int(input("GPS 波特率，回车使用 9600 > ") or 9600)
    if cfg["gps"] in cfg["serial"]:
        raise ValueError("GPS 与 ESP32 不能共用同一个串口")
    print("视频设备", *sorted(Path("/dev").glob("video*")))
    video = input("K230 视频 URL 或相机序号，- 清空，回车保留 > ").strip()
    if video:
        cfg["video"] = "" if video == "-" else video
    host = input("UDP 本机 IPv4 地址，回车保留 " + cfg["bind"] + " > ").strip()
    if host:
        addr = ipaddress.IPv4Address(host)
        if addr.is_unspecified or addr.is_multicast:
            raise ValueError("请选择具体网卡地址")
        cfg["bind"] = str(addr)
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as f:
        json.dump(cfg, f, indent=2)
    os.replace(f.name, path)
    print(path, "已保存。运行 vekiro-ros start")


def main():
    import re
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["doctor", "init", "configure", "setup", "demo", "start", "watch", "record"], nargs="?", default="doctor")
    parser.add_argument("--yes", action="store_true")
    parser.add_argument("--studio", action="store_true", help="Mirror validated sensor samples to local Studio UDP 9751")
    parser.add_argument("--mcap", action="store_true", help="Record an MCAP bag")
    parser.add_argument("--config", type=Path, default=CONFIG)
    args = parser.parse_args()
    if args.action == "doctor":
        return doctor()
    if args.action == "configure":
        return configure(args.config)
    if args.action == "init":
        args.config.parent.mkdir(parents=True, exist_ok=True)
        with open(args.config, "x", opener=lambda path, flags: os.open(path, flags, 0o600)) as f:
            json.dump(DEFAULT, f, indent=2)
        print(args.config)
        return
    if OS["ID"] != "ubuntu" or not DISTRO or platform.machine() not in ("x86_64", "aarch64"):
        raise SystemExit("Requires Ubuntu 22.04/24.04 amd64 or arm64")
    if args.action == "setup":
        return setup(args.yes)
    if os.getenv("ROS_DISTRO") not in (None, DISTRO):
        raise SystemExit("Close the active ROS environment and use a fresh terminal")
    if not os.getenv("ROS_DISTRO") or not shutil.which("ros2"):
        script = Path("/opt/ros", DISTRO, "setup.bash")
        if not script.exists() or os.getenv("T1_SOURCED"):
            raise SystemExit("Run vekiro-ros setup first")
        os.environ["T1_SOURCED"] = "1"
        os.execv("/bin/bash", ["bash", "-c", 'source "$1" && shift && exec "$@"', "t1", str(script),
                               "/usr/bin/python3", "-s", *sys.argv])
    cfg = DEFAULT.copy()
    if args.config.exists():
        user = json.loads(args.config.read_text())
        if user.keys() - cfg.keys():
            raise ValueError("Unknown config key")
        cfg.update(user)
    elif args.config != CONFIG:
        raise ValueError("Missing config")
    names = cfg["imus"] + cfg["motors"] + ["terrain"]
    if len(set(names)) != len(names) or not all(re.fullmatch("[A-Za-z_][A-Za-z0-9_]*", k) for k in names + [cfg["namespace"]]):
        raise ValueError("Invalid/duplicate sensor or namespace")
    validate_routes(cfg)
    cfg["studio"] = args.studio
    devices = cfg["serial"] + ([cfg["gps"]] if cfg["gps"] else [])
    if len({Path(s).resolve() for s in devices}) != len(devices):
        raise ValueError("Duplicate serial device")
    if not all(re.fullmatch(r"/dev/(pts/\d+|tty(USB|ACM|S|AMA)\d+|serial/by-id/[^/]+)", s) for s in devices):
        raise ValueError("Invalid serial device")
    if args.action in ("watch", "record"):
        topics = ["/" + cfg["namespace"] + "/.*", *cfg["watch"], *cfg["imu_topics"].values()]
        if not all(re.fullmatch("/[A-Za-z0-9_/]+", s) for s in cfg["watch"]):
            raise ValueError("Invalid topic")
        if args.action == "record":
            storage = ["-s", "mcap"] if args.mcap else []
            os.execvp("ros2", ["ros2", "bag", "record", *storage, "-e", "^(" + "|".join(topics) + ")$"])
        os.execvp("ros2", ["ros2", "topic", "list", "-t"])
    gateway(cfg, args.action == "demo")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, TypeError, KeyError, AttributeError, subprocess.CalledProcessError) as exc:
        sys.exit(str(exc))
