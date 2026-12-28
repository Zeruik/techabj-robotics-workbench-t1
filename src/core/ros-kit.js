export const systems = {
  humble: "Ubuntu 22.04 · ROS 2 Humble",
  jazzy: "Ubuntu 24.04 · ROS 2 Jazzy",
};
export function channels(model) {
  const topics = [];
  const add = (topic, type, frame) => topics.push({ topic, type, frame });
  for (const { name } of model.links) {
    const key = name.toLowerCase();
    const ns = "/" + key.replace(/[^a-z0-9_]/g, "_");
    if (/^imu_(back|(left|right)_(thigh|shin))$/.test(name))
      add("/t1/imu/" + name.slice(4) + "/data_raw", "sensor_msgs/msg/Imu", name);
    else if (/(^|_)imu(_|$)/.test(key))
      add(ns + "/data", "sensor_msgs/msg/Imu", name);
    if (/(laser|lidar)/.test(key))
      add(ns + "/scan", "sensor_msgs/msg/LaserScan", name);
    if (/camera.*optical/.test(key)) {
      const cam = ns.replace(/_optical(_frame)?$/, "");
      add(cam + "/image_raw", "sensor_msgs/msg/Image", name);
      add(cam + "/camera_info", "sensor_msgs/msg/CameraInfo", name);
    }
  }
  if (
    model.joints.some((j) => j.type === "continuous" && /wheel/i.test(j.name))
  )
    add("/odom", "nav_msgs/msg/Odometry", "odom");
  return topics;
}
export function jointRows(model, pose) {
  return model.joints
    .filter((j) => j.type !== "fixed")
    .map((j) => {
      const q = pose?.[j.name]?.[0] ?? null;
      const bounded =
        j.type !== "continuous" && j.lower != null && j.upper != null;
      return {
        name: j.name,
        type: j.type,
        unit: j.type === "prismatic" ? "m" : "rad",
        position: q,
        lower: j.lower,
        upper: j.upper,
        margin:
          bounded && Number.isFinite(q)
            ? Math.min(q - j.lower, j.upper - q)
            : null,
        velocity: j.velocity,
        effort: j.effort,
        mimic: j.mimic,
      };
    });
}
export function checkTopics(rows) {
  const seen = new Set([
    "/tf",
    "/tf_static",
    "/joint_states",
    "/robot_description",
    "/clock",
  ]);
  for (const { topic,frame,type } of rows) {
    if (type==="sensor_msgs/msg/Imu" && /^imu_(back|(left|right)_(thigh|shin))$/.test(frame) &&
        /^\/t1\/(timing$|gps\/fix$|terrain$|camera\/image_raw\/compressed$|motor\/|imu\/[^/]+\/mag$)/.test(topic))
      throw Error("网关话题已保留 / Reserved gateway topic: " + topic);
    if (
      !/^([/][a-zA-Z_][a-zA-Z0-9_]*)+$/.test(topic) ||
      topic.length > 180 ||
      topic.includes("__") ||
      seen.has(topic)
    )
      throw Error("重复或无效话题 / Invalid or duplicate topic: " + topic);
    seen.add(topic);
  }
  return rows;
}
export function addKit(add, name, model, report, target, topics, setup) {
  if (!Object.hasOwn(systems, target)) throw Error("Invalid ROS distribution");
  checkTopics(topics);
  const bindings = topics.filter(t => /^imu_(back|(left|right)_(thigh|shin))$/.test(t.frame) && t.type === "sensor_msgs/msg/Imu");
  if (bindings.length) {
    add("config/gateway.json", JSON.stringify({
      imus: bindings.map(t => t.frame.slice(4)),
      imu_topics: Object.fromEntries(bindings.map(t => [t.frame.slice(4),t.topic])),
      ...(setup ? {baud: setup.baud} : {}),
    }, null, 2) + "\n");
  }
  const rows = jointRows(model, report.pose);
  const cols = [
    "name",
    "type",
    "unit",
    "position",
    "lower",
    "upper",
    "margin",
    "velocity",
    "effort",
    "mimic",
  ];
  const escape = (v) => '"' + String(v ?? "").replaceAll('"', '""') + '"';
  add(
    "config/joints.csv",
    "\uFEFF" +
      [
        cols.join(","),
        ...rows.map((row) => cols.map((k) => escape(row[k])).join(",")),
      ].join("\r\n") +
      "\r\n",
  );
  add(
    "config/topics.json",
    JSON.stringify(
      {
        target,
        topics,
        preview: ["/tf", "/tf_static", "/joint_states", "/robot_description"],
      },
      null,
      2,
    ) + "\n",
  );
  add(
    "config/frames.json",
    JSON.stringify(
      {
        root: model.root,
        edges: model.joints.map(
          ({ parent, child, name, type, xyz, rpy, axis }) => ({
            parent,
            child,
            name,
            type,
            xyz,
            rpy,
            axis,
          }),
        ),
      },
      null,
      2,
    ) + "\n",
  );
  add(
    "tools/preview.bash",
    [
      "#!/usr/bin/env bash",
      "set -eo pipefail",
      'pkg=$(cd "$(dirname "$0")/.." && pwd)',
      'distro="${ROS_DISTRO:-' + target + '}"',
      'case "$distro" in humble|jazzy) ;; *) echo "Expected humble or jazzy" >&2; exit 2;; esac',
      'setup="/opt/ros/$distro/setup.bash"',
      '[[ -r "$setup" ]] || { echo "Missing $setup" >&2; exit 2; }',
      'source "$setup"',
      'command -v colcon >/dev/null || { echo "Missing colcon" >&2; exit 2; }',
      'python3 "$pkg/tools/inspect.py3" check',
      "ws=$(mktemp -d)",
      "trap 'rm -rf -- \"$ws\"' EXIT",
      'cd "$ws"',
      'colcon build --base-paths "$pkg" --packages-select ' + name,
      "source install/setup.bash",
      "export ROS_LOCALHOST_ONLY=1",
      "ros2 launch " + name + ' display.launch.py "$@"',
      "",
    ].join("\n"),
  );
  add("tools/inspect.py3", inspector);
}
const inspector = String.raw`"""Read-only model checks and optional ROS sensor diagnostics."""
import argparse
import json
from pathlib import Path
import subprocess
import time
import xml.etree.ElementTree as ET

pkg = Path(__file__).resolve().parents[1]
cfg = json.loads((pkg / "config/topics.json").read_text(encoding="utf8"))
robot = ET.parse(pkg / "urdf/robot.urdf").getroot()
pose = json.loads((pkg / "config/pose.json").read_text(encoding="utf8"))
parser = argparse.ArgumentParser()
parser.add_argument("action", choices=["check", "watch", "record"])
parser.add_argument("--seconds", type=float, default=8)
parser.add_argument("--output", default="session")
args = parser.parse_args()


def check():
    links = {n.get("name") for n in robot.findall("link")}
    parents = {}
    for j in robot.findall("joint"):
        p, c = (j.find(t).attrib["link"] for t in ("parent", "child"))
        if p not in links or c not in links or c in parents:
            raise SystemExit("Invalid edge " + c)
        parents[c] = p
        if j.get("type") in ("revolute", "prismatic"):
            lim = j.find("limit").attrib
            value = pose.get(j.get("name"))
            if value is not None and not float(lim["lower"])-1e-9 <= value <= float(lim["upper"])+1e-9:
                raise SystemExit("Outside limits " + j.get("name"))
    roots = links - parents.keys()
    if len(roots) != 1:
        raise SystemExit("Expected a single root")
    for link in links:
        seen = set()
        while link in parents:
            if link in seen:
                raise SystemExit("TF cycle " + link)
            seen.add(link)
            link = parents[link]
    prefix = "package://" + ET.parse(pkg / "package.xml").findtext("name") + "/"
    for n in robot.findall(".//mesh") + robot.findall(".//texture"):
        uri = n.attrib["filename"]
        path = (pkg / uri.removeprefix(prefix)).resolve()
        if not uri.startswith(prefix) or not path.is_relative_to(pkg) or not path.is_file() or not path.stat().st_size:
            raise SystemExit("Missing or external asset")
    print("Model OK", len(links), "links, root", next(iter(roots)), flush=True)


def watch():
    import rclpy
    from rclpy.qos import qos_profile_sensor_data
    from rosidl_runtime_py.utilities import get_message
    if not cfg["topics"] or not 0 < args.seconds <= 600:
        raise SystemExit("Select sensor topics and a duration in (0, 600]")
    rclpy.init()
    node = rclpy.create_node("workbench_topic_check")
    counts = {}
    def subscribe(row):
        name = row["topic"]
        state = counts[name] = dict(count=0, wrong_frame=0, backwards=0, last=None, first_rx=None, last_rx=None)
        def receive(msg):
            header = msg.header
            stamp = header.stamp.sec * 1000000000 + header.stamp.nanosec
            state["wrong_frame"] += int(header.frame_id != row["frame"])
            state["backwards"] += int(state["last"] is not None and stamp < state["last"])
            state["last"] = stamp
            state["last_rx"] = time.monotonic()
            if state["first_rx"] is None:
                state["first_rx"] = state["last_rx"]
            state["count"] += 1
        node.create_subscription(get_message(row["type"]), name, receive, qos_profile_sensor_data)
    try:
        for row in cfg["topics"]:
            subscribe(row)
        end = time.monotonic() + args.seconds
        while time.monotonic() < end:
            rclpy.spin_once(node, timeout_sec=0.1)
        failed = False
        for topic, state in counts.items():
            span = (state["last_rx"] or 0) - (state["first_rx"] or 0)
            hz = round((state["count"]-1)/span, 2) if span else None
            failed |= not state["count"] or bool(state["wrong_frame"] or state["backwards"])
            print(topic, "Hz", hz, {k:state[k] for k in ("count", "wrong_frame", "backwards")})
        if failed:
            raise SystemExit(1)
    finally:
        node.destroy_node()
        rclpy.shutdown()


check()
if args.action == "watch":
    watch()
elif args.action == "record":
    target = Path(args.output).resolve()
    if target.exists():
        raise SystemExit("Output already exists")
    names = cfg["preview"] + [r["topic"] for r in cfg["topics"]]
    print("Recording to", target, names, flush=True)
    raise SystemExit(subprocess.call(["ros2", "bag", "record", "-o", str(target), *names]))
`;
