import data from "./draft-data.json" with { type: "json" };

// Draft Cheetah 3b03e14. SI units. Box substitute for the chamfered trunk.
export function cheetah(u, l, stance) {
  const row = data[u + "-" + l],
    a = u / 1000,
    b = l / 1000;
  const [hip, knee] = row.poses[stance],
    angles = {},
    originals = [];
  let xml = '<robot name="Draft_Cheetah_' + u + "_" + l + '">';
  const motor = ".18 .25 .34",
    blue = ".26 .58 .92",
    amber = ".98 .55 .19";
  function geom(shape, xyz, color, rpy = "0 0 0") {
    const g =
      '<origin xyz="' +
      xyz +
      '" rpy="' +
      rpy +
      '"/><geometry>' +
      shape +
      "</geometry>";
    return (
      "<visual>" +
      g +
      '<material name="rgb' +
      color.replaceAll(" ", "_") +
      '"><color rgba="' +
      color +
      ' 1"/></material></visual><collision>' +
      g +
      "</collision>"
    );
  }
  function cyl(r, h, pos, color, rotation) {
    return geom(
      '<cylinder radius="' + r + '" length="' + h + '"/>',
      pos,
      color,
      rotation,
    );
  }
  function link(name, shapes, [m, x, y, z, i, j, k] = data.base[name]) {
    originals.push([name, name]);
    xml +=
      '<link name="' +
      name +
      '"><inertial><origin xyz="' +
      [x, y, z].join(" ") +
      '"/><mass value="' +
      m +
      '"/><inertia ixx="' +
      i +
      '" iyy="' +
      j +
      '" izz="' +
      k +
      '" ixy="0" ixz="0" iyz="0"/></inertial>' +
      shapes +
      "</link>";
  }
  function joint(name, parent, child, xyz, axis, min, max, value) {
    xml +=
      '<joint name="' +
      name +
      '" type="' +
      (axis ? "revolute" : "fixed") +
      '"><parent link="' +
      parent +
      '"/><child link="' +
      child +
      '"/><origin xyz="' +
      xyz +
      '"/>';
    if (axis) {
      angles[name] = [value];
      xml +=
        '<axis xyz="' +
        axis +
        '"/><limit lower="' +
        min +
        '" upper="' +
        max +
        '" effort="72" velocity="40"/><dynamics damping="0.0127" friction="0.127"/>';
    }
    xml += "</joint>";
  }
  link(
    "torso_link",
    geom('<box size="0.52 0.296 0.18"/>', "0 0 0", ".32 .45 .62"),
  );
  const rx = "0 1.570796327 0",
    ry = "1.570796327 0 0";
  for (const tag of ["fl", "fr", "rl", "rr"]) {
    const f = tag[0] === "f" ? 1 : -1,
      s = tag[1] === "l" ? 1 : -1,
      p = tag + "_";
    const base = p + "roll_motor_link",
      roll = p + "roll_link",
      pitch = p + "pitch_link",
      up = p + "upper_leg_link",
      low = p + "lower_leg_link";
    link(base, cyl(0.063, 0.046, f * 0.023 + " 0 0", motor, rx));
    joint(p + "mount", "torso_link", base, [f * 0.26, s * 0.08, 0].join(" "));
    link(
      roll,
      cyl(0.023, 0.0163, f * 0.04915 + " 0 0", blue, rx) +
        cyl(0.063, 0.046, f * 0.1153 + " 0 0", motor, ry),
    );
    joint(p + "hip_roll", base, roll, "0 0 0", "1 0 0", -0.8, 0.8, 0);
    link(
      pitch,
      cyl(0.023, 0.041, "0 " + s * 0.0385 + " 0", blue, ry) +
        cyl(0.063, 0.046, "0 " + s * 0.077 + " 0", motor, ry),
      data["pitch-" + u][tag],
    );
    joint(
      p + "hip_pitch",
      roll,
      pitch,
      f * 0.1153 + " 0 0",
      "0 1 0",
      -2.5,
      2.5,
      hip,
    );
    link(
      up,
      cyl(0.023, a - 0.09269, "0 0 " + row.upper[3], blue) +
        cyl(0.03969, 0.046, "0 0 " + -a, motor, ry),
      row.upper,
    );
    joint(p + "bracket", pitch, up, "0 " + s * 0.077 + " 0");
    link(
      low,
      cyl(0.0184, b, "0 0 " + -b / 2, amber) +
        geom('<sphere radius="0.0276"/>', "0 0 " + -b, motor),
      row.lower,
    );
    joint(p + "knee", up, low, "0 0 " + -a, "0 1 0", -2.8, 0, knee);
  }
  return { xml: xml + "</robot>", angles, originals, row };
}
