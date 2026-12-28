import { strToU8, zipSync } from "fflate";
import { addKit, systems } from "./ros-kit.js";
import { resolveAsset } from "./assets.js";
import { children, first, describeModel } from "./configuration.js";

export function packageName(robot) {
  const s = String(robot || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_description$/, "")
    .slice(0, 48);
  return (/^[a-z]/.test(s) ? s : "robot" + (s ? "_" + s : "")) + "_description";
}

export function inspectRos(doc, files, name) {
  const model = describeModel(doc),
    errors = [...model.validation.errors],
    warnings = [...model.validation.warnings];
  if (
    typeof name !== "string" ||
    !/^[a-z][a-z0-9_]{0,62}$/.test(name) ||
    [
      "test",
      "install",
      "all",
      "clean",
      "package",
      "help",
      "edit_cache",
      "rebuild_cache",
      "list_install_components",
      "robot_state_publisher",
      "joint_state_publisher",
      "rviz2",
      "ament_cmake",
    ].includes(name)
  )
    errors.push(
      "Package name must start with a lowercase letter and use [a-z0-9_] (1–63), avoiding reserved names.",
    );
  if (!model.robot?.trim()) errors.push("Set <robot name>.");
  for (const link of children(doc.documentElement, "link")) {
    const inertial = first(link, "inertial");
    if (inertial && (!first(inertial, "mass") || !first(inertial, "inertia")))
      errors.push(link.getAttribute("name") + " · incomplete inertial");
  }
  const isBounded = (t) => ["revolute", "prismatic"].includes(t);
  for (const j of model.joints) {
    if (["floating", "planar"].includes(j.type))
      errors.push(j.name + " · unsupported ROS preview joint: " + j.type);
    if (isBounded(j.type) && (j.lower === null || j.upper === null))
      errors.push(j.name + " · lower / upper");
    if (
      isBounded(j.type) ||
      (j.type === "continuous" && firstByJoint(doc, j.name, "limit"))
    ) {
      for (const key of ["velocity", "effort"])
        if (j[key] === null) errors.push(j.name + " · " + key);
    }
    if (
      j.type !== "fixed" &&
      (!j.axis || Math.abs(Math.hypot(...j.axis) - 1) > 1e-6)
    )
      warnings.push(j.name + " · normalize axis");
    if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(j.name))
      errors.push(j.name + " · invalid joint name");
  }
  for (const l of model.links) {
    if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(l.name))
      errors.push(l.name + " · invalid TF frame name");
    if (l.visual && !l.collision) warnings.push(l.name + " · no collision");
    if (l.visual && (!l.mass || !l.inertia))
      warnings.push(l.name + " · missing mass / inertia");
  }
  const excluded = children(doc.documentElement).filter(
    (n) => !["link", "joint", "material"].includes(n.tagName),
  );
  if (excluded.length)
    warnings.push(
      "Preview omits: " +
        [...new Set(excluded.map((n) => n.tagName))].join(", "),
    );
  const entries = assetNodes(doc);
  for (const node of entries) {
    try {
      const uri = node.getAttribute("filename") || "";
      if (
        !(
          node.tagName === "mesh" ? /\.(stl|dae|obj)$/i : /\.(png|jpe?g)$/i
        ).test(uri)
      )
        throw Error("Unsupported file type: " + node.tagName);
      resolveAsset(uri, files);
    } catch (e) {
      errors.push(e.message);
    }
  }
  const rootLink = children(doc.documentElement, "link").find(
    (n) => n.getAttribute("name") === model.root,
  );
  let previewRoot = model.root;
  if (first(rootLink, "inertial")) {
    const names = new Set([...model.links, ...model.joints].map((n) => n.name));
    previewRoot = "workbench_root";
    let suffix = 1;
    while (names.has(previewRoot) || names.has(previewRoot + "_mount"))
      previewRoot = "workbench_root_" + suffix++;
  }
  return {
    name,
    root: model.root,
    previewRoot,
    errors: [...new Set(errors)],
    warnings: [...new Set(warnings)],
    tips: model.tips,
    resources: entries.length,
  };
}
function firstByJoint(doc, name, tag) {
  return first(
    children(doc.documentElement, "joint").find(
      (j) => j.getAttribute("name") === name,
    ),
    tag,
  );
}
function assetNodes(doc) {
  const nodes = [];
  for (const el of children(doc.documentElement)) {
    if (!["link", "material"].includes(el.tagName)) continue;
    for (const node of Array.from(el.getElementsByTagName("*")))
      if (["mesh", "texture"].includes(node.tagName)) nodes.push(node);
  }
  return nodes;
}

function launchFile(name, checks) {
  const kdl = checks.previewRoot !== checks.root;
  return [
    '"""Local URDF preview. Does not launch drivers or hardware controllers."""',
    "import json",
    ...(kdl ? ["import xml.etree.ElementTree as ET"] : []),
    "from pathlib import Path",
    "",
    "from ament_index_python.packages import get_package_share_directory",
    "from launch import LaunchDescription",
    "from launch.actions import DeclareLaunchArgument",
    "from launch.conditions import IfCondition" +
      (kdl ? ", UnlessCondition" : ""),
    "from launch.substitutions import LaunchConfiguration",
    "from launch_ros.actions import Node",
    "from launch_ros.parameter_descriptions import ParameterValue",
    "",
    "",
    "def generate_launch_description():",
    '    share = Path(get_package_share_directory("' + name + '"))',
    '    xml = (share / "urdf" / "robot.urdf").read_text(encoding="utf-8")',
    ...(kdl
      ? [
          "    # KDL needs a massless root. The saved URDF and original inertia stay intact.",
          "    model = ET.fromstring(xml)",
          '    ET.SubElement(model, "link", name="' + checks.previewRoot + '")',
          '    mount = ET.SubElement(model, "joint", name="' +
            checks.previewRoot +
            '_mount", type="fixed")',
          '    ET.SubElement(mount, "parent", link="' +
            checks.previewRoot +
            '")',
          '    ET.SubElement(mount, "child", link=' +
            JSON.stringify(checks.root) +
            ")",
          '    preview_xml = ET.tostring(model, encoding="unicode")',
        ]
      : []),
    '    pose = json.loads((share / "config" / "pose.json").read_text(encoding="utf-8"))',
    '    zeros = {"zeros." + joint: float(value) for joint, value in pose.items()}',
    "    return LaunchDescription([",
    '        DeclareLaunchArgument("rviz", default_value="true", choices=["true", "false"]),',
    '        DeclareLaunchArgument("publish_joints", default_value="true", choices=["true", "false"]),',
    ...(kdl
      ? [
          '        DeclareLaunchArgument("kdl_root", default_value="true", choices=["true", "false"]),',
          '        Node(package="robot_state_publisher", executable="robot_state_publisher",',
          '             condition=IfCondition(LaunchConfiguration("kdl_root")),',
          '             parameters=[{"robot_description": ParameterValue(preview_xml, value_type=str)}], output="screen"),',
        ]
      : []),
    '        Node(package="robot_state_publisher", executable="robot_state_publisher",',
    ...(kdl
      ? [
          '             condition=UnlessCondition(LaunchConfiguration("kdl_root")),',
        ]
      : []),
    '             parameters=[{"robot_description": ParameterValue(xml, value_type=str)}], output="screen"),',
    '        Node(package="joint_state_publisher", executable="joint_state_publisher",',
    "             parameters=[zeros] if zeros else [],",
    '             condition=IfCondition(LaunchConfiguration("publish_joints")), output="screen"),',
    '        Node(package="rviz2", executable="rviz2", arguments=["-d", str(share / "rviz" / "model.rviz")],',
    '             condition=IfCondition(LaunchConfiguration("rviz")), output="screen"),',
    "    ])",
    "",
  ].join("\n");
}

export async function buildRosPackage({
  doc,
  files,
  name,
  serialize,
  readAsset,
  notices = {},
  report = {},
  target = "humble",
  topics = [],
  setup,
}) {
  const checks = inspectRos(doc, files, name);
  if (checks.errors.length) throw Error(checks.errors.join("\n"));
  const copy = doc.cloneNode(true),
    root = copy.documentElement;
  // Export only the visualization model. Never package user scripts, Xacro,
  // hardware drivers, controllers, or unreferenced files from a folder.
  for (const n of children(root))
    if (!["link", "joint", "material"].includes(n.tagName)) root.removeChild(n);
  for (const n of Array.from(root.getElementsByTagName("*")))
    if (
      ["plugin", "ros2_control", "gazebo", "transmission"].includes(n.tagName)
    )
      n.parentNode.removeChild(n);
  const entries = {},
    used = new Map();
  let total = 0;
  function add(path, content) {
    const bytes = typeof content === "string" ? strToU8(content) : content;
    total += bytes.length;
    if (total > 200 * 1024 * 1024) throw Error("ROS 2 package exceeds 200 MB");
    entries[name + "/" + path] = bytes;
  }
  for (const node of assetNodes(copy)) {
    const file = resolveAsset(node.getAttribute("filename"), files);
    if (!used.has(file)) {
      const ext = file.relativePath.split(".").at(-1).toLowerCase();
      const path =
        "meshes/asset_" + String(used.size + 1).padStart(3, "0") + "." + ext;
      const bytes = await readAsset(file);
      if (!bytes.length) throw Error("Empty resource: " + path);
      if (
        ext === "dae" &&
        /<image[\s>]|<init_from[\s>]/i.test(new TextDecoder().decode(bytes))
      )
        throw Error(
          "DAE external textures require a self-contained mesh export.",
        );
      if (
        ext === "obj" &&
        /^\s*mtllib\s/im.test(new TextDecoder().decode(bytes))
      )
        throw Error("OBJ external MTL is unsupported. Export geometry only.");
      used.set(file, path);
      add(path, bytes);
    }
    node.setAttribute("filename", "package://" + name + "/" + used.get(file));
  }
  const initial = new Map();
  addKit(add, name, describeModel(doc), report, target, topics, setup);
  for (const j of describeModel(doc).joints) {
    if (!["revolute", "prismatic", "continuous"].includes(j.type) || j.mimic)
      continue;
    const value = report.pose?.[j.name]?.[0];
    if (value === undefined) continue;
    if (
      !Number.isFinite(value) ||
      (j.type !== "continuous" &&
        (value < j.lower - 1e-10 || value > j.upper + 1e-10))
    )
      throw Error(j.name + " · pose outside URDF limits");
    initial.set(j.name, value);
  }
  add(
    "config/pose.json",
    JSON.stringify(Object.fromEntries(initial), null, 2) + "\n",
  );
  const hasNotices = !!notices.license;
  if (hasNotices) {
    add("LICENSE", notices.license);
    add("SOURCE.md", notices.source);
  }
  add(
    "urdf/robot.urdf",
    '<?xml version="1.0" encoding="UTF-8"?>\n' + serialize(root) + "\n",
  );
  add(
    "package.xml",
    [
      '<?xml version="1.0"?>',
      '<package format="3">',
      "  <name>" + name + "</name>",
      "  <version>0.1.0</version>",
      "  <description>Local robot description and RViz preview</description>",
      '  <maintainer email="maintainer@example.invalid">Local maintainer</maintainer>',
      "  <license>" +
        (hasNotices ? "BSD-3-Clause" : "Proprietary") +
        "</license>",
      "  <buildtool_depend>ament_cmake</buildtool_depend>",
      ...[
        "ament_index_python",
        "launch",
        "launch_ros",
        "ros2launch",
        "robot_state_publisher",
        "joint_state_publisher",
        "rviz2",
        "rviz_default_plugins",
        "rclpy",
        "rosidl_runtime_py",
        "sensor_msgs",
        "nav_msgs",
        "ros2bag",
      ].map((d) => "  <exec_depend>" + d + "</exec_depend>"),
      "  <export><build_type>ament_cmake</build_type></export>",
      "</package>",
      "",
    ].join("\n"),
  );
  add(
    "CMakeLists.txt",
    [
      "cmake_minimum_required(VERSION 3.16)",
      "project(" + name + ")",
      "find_package(ament_cmake REQUIRED)",
      "install(DIRECTORY urdf launch rviz config tools" +
        (used.size ? " meshes" : "") +
        " DESTINATION share/" +
        name +
        ")",
      "install(FILES README.md workbench.json" +
        (hasNotices ? " LICENSE SOURCE.md" : "") +
        " DESTINATION share/" +
        name +
        ")",
      "ament_package()",
      "",
    ].join("\n"),
  );
  add("launch/display.launch.py", launchFile(name, checks));
  add(
    "rviz/model.rviz",
    [
      "Panels:",
      "  - Class: rviz_common/Displays",
      "    Name: Displays",
      "Visualization Manager:",
      "  Global Options:",
      "    Fixed Frame: " + JSON.stringify(checks.root),
      "  Displays:",
      "    - Class: rviz_default_plugins/Grid",
      "      Name: Grid",
      "      Value: true",
      "    - Class: rviz_default_plugins/RobotModel",
      "      Name: Robot",
      "      Description Source: Topic",
      "      Description Topic:",
      "        Value: /robot_description",
      "        Durability Policy: Transient Local",
      "      Value: true",
      "    - Class: rviz_default_plugins/TF",
      "      Name: TF",
      "      Value: false",
      "  Tools:",
      "    - Class: rviz_default_plugins/MoveCamera",
      "  Views:",
      "    Current:",
      "      Class: rviz_default_plugins/Orbit",
      "      Distance: 2.5",
      "      Pitch: 0.5",
      "      Yaw: 0.8",
      "  Value: true",
      "",
    ].join("\n"),
  );
  add(
    "workbench.json",
    JSON.stringify({ ...report, ros2: checks }, null, 2) + "\n",
  );
  add(
    "README.md",
    [
      "# " + name,
      "",
      systems[target] + " · RViz 2 preview",
      "",
      "在本包目录打开终端。以下命令独立使用，预览只在本机通信，退出时清理临时构建目录。",
      "From this package folder, run individual commands as needed. Preview uses localhost and a temporary build.",
      "",
      "    python3 tools/inspect.py3 check",
      "    bash tools/preview.bash",
      "    bash tools/preview.bash rviz:=false",
      "",
      "传感器驱动需另行启动。核对 config/topics.json 中的名称、类型和 frame。新终端先加载对应 ROS 环境。",
      "Start your drivers separately. Review topics and frames. Recording includes selected streams and preview topics. Stop with Ctrl+C. Keep recordings private.",
      "",
      "    source /opt/ros/" + target + "/setup.bash",
      "    python3 tools/inspect.py3 watch --seconds 10",
      "    python3 tools/inspect.py3 record --output session_01",
      "    ros2 bag info session_01",
      "",
      "config/joints.csv 使用 rad 或 m，速度为每秒对应单位，effort 为 N·m 或 N。margin 是到最近 URDF 限位的距离，不代表人体活动范围。config/frames.json 记录零位父子变换，角度为 rad。",
      "Manual workspace build",
      "",
      "解压到空工作空间的 src/ 下，确保 src/" +
        name +
        "/package.xml 存在。在工作空间根目录运行以下命令。先安装 ROS 2、colcon 和所需依赖。首次使用 rosdep 须先完成初始化。",
      "",
      "Extract under src/ in a fresh workspace. Run from the workspace root with ROS 2, colcon and rosdep available.",
      "",
      "    source /opt/ros/" + target + "/setup.bash",
      "    rosdep install --from-paths src --ignore-src -r -y",
      "    colcon build --packages-select " + name,
      "    source install/setup.bash",
      "    ros2 launch " + name + " display.launch.py",
      "",
      "预览发布器按 config/pose.json 恢复导出时的独立关节姿态。原始 URDF 不保存当前姿态。",
      "The preview publisher reads exported joint positions from config/pose.json. Mimic joints follow their source.",
      ...(checks.previewRoot !== checks.root
        ? [
            "为兼容 KDL，启动时添加无质量固定父坐标系 " +
              checks.previewRoot +
              "。原始 URDF 与根惯量保留。需要严格沿用原树时加 kdl_root:=false。",
            "The launcher adds fixed parent " +
              checks.previewRoot +
              " for KDL. Pass kdl_root:=false to publish the original tree.",
          ]
        : []),
      "无显示器时使用 rviz:=false。已有 /joint_states 发布器时加 publish_joints:=false，避免重复发布。",
      "Use rviz:=false for headless runs. Use publish_joints:=false with an existing joint state source.",
      "Check /robot_description, /joint_states, /tf and /tf_static as applicable. RViz fixed frame: " +
        checks.root +
        ".",
      "本包仅用于模型预览，未启动驱动、控制器或 Gazebo。硬件参数和限位需实测复核。重新分发前核对许可并替换维护者占位信息。",
      "Preview only. Review all estimates, hardware limits, maintainer and model license before use or redistribution. No hardware drivers are launched.",
      "",
    ].join("\n"),
  );
  return zipSync(entries, { level: 1 });
}
