// All dimensions are in metres. Illustrative rigid bodies, no hardware plugins.
export const templates = {
  exo: [
    ["大腿长", "Thigh", 420, 220, 620],
    ["小腿长", "Shank", 410, 220, 620],
    ["髋间距", "Hip spacing", 320, 180, 500],
  ],
  rover: [
    ["轮半径", "Wheel radius", 90, 40, 180],
    ["轮距", "Track", 420, 240, 800],
    ["底盘长", "Chassis length", 500, 260, 1000],
  ],
  rig: [
    ["相机高度", "Camera height", 360, 160, 850],
    ["双目基线", "Stereo baseline", 120, 70, 350],
    ["雷达高度", "Lidar height", 490, 240, 1050],
  ],
};
export function makeTemplate(kind, mm) {
  const schema = Object.hasOwn(templates, kind) && templates[kind];
  if (
    !schema ||
    !Array.isArray(mm) ||
    mm.length !== 3 ||
    schema.some(
      ([, , , lo, hi], i) =>
        !Number.isInteger(mm[i]) || mm[i] < lo || mm[i] > hi,
    )
  )
    throw Error("Invalid template dimensions");
  const [a, b, c] = mm.map((x) => x / 1000);
  if (kind === "rig" && mm[2] - mm[0] < 90)
    throw Error("雷达需高于相机至少 90 mm / Allow 90 mm above cameras");
  if (kind === "rover" && c < 2 * a + 0.06)
    throw Error("底盘长度至少为轮直径 + 60 mm / Allow wheel clearance");
  let xml = '<robot name="lab_' + kind + '">';
  const blue = ".19 .48 .77",
    dark = ".2 .27 .36",
    gold = ".96 .55 .17",
    mint = ".21 .75 .65";
  const vec = (x) => x.join(" ");
  function body(id, d, m, color, pos = [0, 0, 0], wheel = false) {
    const [x, y, z] = d;
    const [i, j, k] = wheel
      ? [
          (m * (3 * x * x + y * y)) / 12,
          (m * x * x) / 2,
          (m * (3 * x * x + y * y)) / 12,
        ]
      : [
          (m * (y * y + z * z)) / 12,
          (m * (x * x + z * z)) / 12,
          (m * (x * x + y * y)) / 12,
        ];
    const geo = wheel
      ? '<cylinder radius="' + x + '" length="' + y + '"/>'
      : '<box size="' + vec(d) + '"/>';
    const origin = '<origin xyz="' + vec(pos) + '"/>';
    const shape =
      '<origin xyz="' +
      vec(pos) +
      '" rpy="' +
      (wheel ? "1.57079632679 0 0" : "0 0 0") +
      '"/><geometry>' +
      geo +
      "</geometry>";
    xml +=
      '<link name="' +
      id +
      '"><inertial>' +
      origin +
      '<mass value="' +
      m +
      '"/><inertia ixx="' +
      i +
      '" iyy="' +
      j +
      '" izz="' +
      k +
      '" ixy="0" ixz="0" iyz="0"/></inertial><visual>' +
      shape +
      '<material name="' +
      id +
      '_mat"><color rgba="' +
      color +
      ' 1"/></material></visual><collision>' +
      shape +
      "</collision></link>";
  }
  function connect(
    parent,
    child,
    xyz,
    type = "fixed",
    range = "",
    rpy = "0 0 0",
  ) {
    xml +=
      '<joint name="' +
      child +
      '_joint" type="' +
      type +
      '"><parent link="' +
      parent +
      '"/><child link="' +
      child +
      '"/><origin xyz="' +
      vec(xyz) +
      '" rpy="' +
      rpy +
      '"/>';
    if (type !== "fixed")
      xml +=
        '<axis xyz="0 1 0"/><limit ' +
        range +
        ' effort="10" velocity="' +
        (type === "continuous" ? 8 : 1) +
        '"/>';
    xml += "</joint>";
  }
  function sensor(parent, id, xyz, d = [0.04, 0.035, 0.025]) {
    body(id, d, 0.05, mint);
    connect(parent, id, xyz);
    if (id.includes("camera")) {
      const optical = id + "_optical_frame";
      xml += '<link name="' + optical + '"/>';
      connect(
        id,
        optical,
        [0, 0, 0],
        "fixed",
        "",
        "-1.57079632679 0 -1.57079632679",
      );
    }
  }
  if (kind === "exo") {
    body("pelvis", [0.1, c + 0.06, 0.075], 1.6, dark);
    sensor("pelvis", "imu_back", [-0.075, 0, 0.052]);
    for (const s of [1, -1]) {
      const p = s > 0 ? "left_" : "right_";
      body(p + "thigh", [0.053, 0.052, a - 0.045], 0.8, blue, [0, 0, -a / 2]);
      connect(
        "pelvis",
        p + "thigh",
        [0, (s * c) / 2, -0.04],
        "revolute",
        'lower="-1" upper=".6"',
      );
      body(p + "shank", [0.043, 0.044, b - 0.045], 0.55, gold, [0, 0, -b / 2]);
      connect(
        p + "thigh",
        p + "shank",
        [0, 0, -a],
        "revolute",
        'lower="0" upper="1.6"',
      );
      body(p + "foot", [0.22, 0.085, 0.04], 0.3, dark, [0.055, 0, -0.02]);
      connect(
        p + "shank",
        p + "foot",
        [0, 0, -b],
        "revolute",
        'lower="-.35" upper=".35"',
      );
      sensor(p + "thigh", "imu_" + p + "thigh", [0.05, 0, -a * 0.45]);
      sensor(p + "shank", "imu_" + p + "shin", [0.044, 0, -b * 0.4]);
    }
  } else if (kind === "rover") {
    body("base_link", [c, b - 0.08, 0.08], 5, blue);
    for (const s of [1, -1]) {
      const id = (s > 0 ? "left" : "right") + "_wheel";
      body(id, [a, 0.05, a], 0.65, dark, undefined, true);
      connect("base_link", id, [0, (s * b) / 2, -0.035], "continuous");
    }
    for (const s of [1, -1]) {
      const id = s > 0 ? "front_skid" : "rear_skid";
      body(id, [0.04, 0.04, a - 0.005], 0.12, gold);
      connect("base_link", id, [
        s * (c / 2 - 0.04),
        0,
        -0.04 - (a - 0.005) / 2,
      ]);
    }
    sensor("base_link", "imu_link", [0, 0, 0.055]);
    sensor(
      "base_link",
      "laser_link",
      [-0.065, 0, 0.068],
      [0.075, 0.075, 0.055],
    );
    sensor("base_link", "camera_link", [c / 2 - 0.02, 0, 0.06]);
  } else {
    body("base_link", [0.25, 0.25, 0.05], 2, dark, [0, 0, 0.025]);
    body("mast", [0.035, 0.035, c - 0.09], 0.6, blue, [0, 0, (c - 0.09) / 2]);
    connect("base_link", "mast", [0, 0, 0.05]);
    body("stereo_bar", [0.035, b + 0.06, 0.04], 0.24, gold);
    connect("base_link", "stereo_bar", [0.036, 0, a]);
    for (const s of [1, -1])
      sensor("stereo_bar", s > 0 ? "left_camera" : "right_camera", [
        0.038,
        (s * b) / 2,
        0,
      ]);
    sensor("base_link", "imu_link", [0.08, 0, 0.064]);
    sensor("mast", "laser_link", [0, 0, c - 0.05], [0.1, 0.1, 0.08]);
  }
  return xml + "</robot>";
}
