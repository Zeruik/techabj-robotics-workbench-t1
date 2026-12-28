import { useMemo } from "react";
import { atTime, knee, metrics, ids } from "./samples.ts";
import type { Study, Setup, Sample, Side } from "./samples.ts";
export type Tr = (a: string, b: string) => string;
export type Player = {
  study: Study;
  ts: number;
  setup: Setup;
  t: Tr;
  seek: (n: number) => void;
};
export function fmt(n: number | undefined, d = 1, suffix = "") {
  return n != null && Number.isFinite(n) ? n.toFixed(d) + suffix : "—";
}
export function fmtTime(ms: number) {
  return (ms / 1000).toFixed(2) + " s";
}
export function sensorText(id: string, t: Tr) {
  return (
    (
      {
        back: t("背部", "Back"),
        left_thigh: t("左大腿", "Left thigh"),
        left_shin: t("左小腿", "Left shin"),
        right_thigh: t("右大腿", "Right thigh"),
        right_shin: t("右小腿", "Right shin"),
        left_knee: t("左膝电机", "Left motor"),
        right_knee: t("右膝电机", "Right motor"),
        terrain: t("地形", "Terrain"),
        camera: t("相机", "Camera"),
        gps: "GPS",
        scan: "LaserScan",
        bus: t("原始字节", "Raw bytes"),
      } as Record<string, string>
    )[id] || id
  );
}
const sides = ["left", "right"] as const;
export function values(study: Study, setup: Setup, ts: number, side: Side) {
  const m = atTime(study, side + "_knee", ts, setup.gapMs);
  const q = knee(study, side, ts, setup);
  return [
    q,
    m?.angle_rad != null ? (m.angle_rad * 180) / Math.PI : undefined,
    m?.current_a,
    m?.torque_nm,
    m?.voltage_v,
    m?.absolute_rad != null ? (m.absolute_rad * 180) / Math.PI : undefined,
  ];
}
export function HeaderValues({ study, setup, ts, t }: Player) {
  return (
    <div className="vk3-readouts">
      <div className="vk3-readrow">
        <b>{t("当前样本", "Readings")}</b>
        <span>{t("左侧", "Left")}</span>
        <span>{t("右侧", "Right")}</span>
      </div>
      {[
        t("膝角估计", "Knee estimate"),
        t("编码器", "Encoder"),
        t("电流", "Current"),
        t("力矩", "Torque"),
        t("电压", "Voltage"),
        t("绝对角度", "Absolute angle"),
      ].map((name, i) => (
        <div className="vk3-readrow" key={i}>
          <span>{name}</span>
          {sides.map((side) => (
            <output key={side} data-field={side + i}>
              {fmt(
                values(study, setup, ts, side)[i],
                i === 2 || i === 3 ? 2 : 1,
                ["°", "°", " A", " Nm", " V", "°"][i],
              )}
            </output>
          ))}
        </div>
      ))}
    </div>
  );
}
export function SensorList({ study, ts, setup, t }: Player) {
  return (
    <div className="vk3-sensors">
      {ids.map((id) => {
        const a = atTime(study, id, ts, setup.gapMs),
          tr = study.tracks.get(id);
        return (
          <div key={id} className="vk3-sensor">
            <span className={a ? "good" : "quiet"}>{a ? "●" : "○"}</span>
            <span>{sensorText(id, t)}</span>
            <small>
              {a
                ? fmt(a.tilt, 1, "°")
                : tr
                  ? t("缺测", "Gap")
                  : t("未接入", "Absent")}
            </small>
            <small>{tr ? fmt(tr.hz, 0, " Hz") : "—"}</small>
          </div>
        );
      })}
    </div>
  );
}
export function Trace({ study, setup, ts, t, seek }: Player) {
  const ranges = useMemo(() => {
    const traces = sides.map((side) =>
      Array.from({ length: 701 }, (_, i) => {
        const time = study.first + (study.span * i) / 700;
        return values(study, setup, time, side);
      }),
    );
    return [0, 2].map((index) => {
      const data = traces.flatMap((row) =>
        row.map((s) => s[index]).filter((v): v is number => v != null),
      );
      const max = Math.max(1, ...data),
        min = Math.min(0, ...data);
      return {
        max,
        min,
        paths: traces.map((row) => {
          let start = true,
            path = "";
          row.forEach((s, i) => {
            const v = s[index];
            if (v == null) {
              start = true;
              return;
            }
            path +=
              (start ? "M" : "L") +
              i +
              " " +
              (44 - ((v - min) / (max - min)) * 38).toFixed(2);
            start = false;
          });
          return path;
        }),
      };
    });
  }, [study, setup]);
  return (
    <div className="vk3-lines">
      <div className="vk3-between">
        <strong>{t("时间轴", "Timeline")}</strong>
        <small className="vk3-legend">
          <i />
          {t("左侧", "Left")}
          <i />
          {t("右侧", "Right")}
        </small>
        <output>
          {fmtTime(ts - study.first)}　/　{fmtTime(study.span)}
        </output>
      </div>
      {ranges.map(({ max, min, paths }, i) => (
        <div className="vk3-series" key={i}>
          <small>
            {i ? t("电流 · A", "Current · A") : t("膝角 · °", "Knee · °")}
            <br />
            {fmt(min)} – {fmt(max)}
          </small>
          <svg
            viewBox="0 0 700 50"
            preserveAspectRatio="none"
            role="img"
            aria-label={i ? "A" : "°"}
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              seek(
                study.first + (study.span * (e.clientX - box.left)) / box.width,
              );
            }}
          >
            <path
              className="vk3-grid"
              d="M0 25H700M0 49H700M175 0V50M350 0V50M525 0V50"
            />
            {paths.map((d, j) => (
              <path
                key={j}
                d={d}
                stroke={j ? "var(--vk-teal)" : "var(--signal)"}
                strokeWidth="1.8"
                vectorEffect="non-scaling-stroke"
                fill="none"
              />
            ))}
            <path
              d={
                "M" +
                Math.max(
                  0,
                  Math.min(
                    700,
                    ((ts - study.first) / Math.max(1, study.span)) * 700,
                  ),
                ) +
                " 0V50"
              }
              stroke="var(--ink)"
              strokeWidth="1.2"
            />
          </svg>
        </div>
      ))}
      <label className="vk3-seek">
        <small>{t("回放位置", "Position")}</small>
        <input
          aria-label={t("时间轴", "Timeline")}
          type="range"
          id="studio-time"
          step="any"
          value={Math.min(study.span, Math.max(0, ts - study.first))}
          min={0}
          max={study.span || 1}
          onChange={(e) => seek(study.first + e.target.valueAsNumber)}
        />
      </label>
    </div>
  );
}
export function report(
  study: Study,
  setup: Setup,
  source: string,
  invalid: number,
  drops: number,
  skipped: number,
) {
  return {
    format: "Vekiro report 1",
    source,
    span_ms: study.span,
    invalid,
    bridgeDrops: drops,
    skipped,
    setup,
    units: {
      energy: "Wh",
      covered: "ms",
      peak: "A",
      peakTs: "ms relative",
      rmse: "degrees",
      maxGap: "ms",
      hz: "Hz",
    },
    tracks: [...study.tracks].map(([id, a]) => ({
      id,
      count: a.rows.length,
      hz: a.hz,
      missing: a.hasCounter ? a.missing : null,
      resets: a.resets,
      duplicates: a.duplicates,
      maxGap: a.maxGap,
      clockSamples: a.rows.filter((s) => s.t_us != null).length,
    })),
    knees: sides.map((side) => {
      const m = metrics(study, setup, side);
      return {
        side,
        ...m,
        peakTs: m.peak == null ? null : m.peakTs - study.first,
      };
    }),
  };
}
export function csv(study: Study, setup: Setup) {
  const lines = [
    "ms,left_deg,left_encoder_deg,left_A,left_Nm,left_V,left_absolute_deg,right_deg,right_encoder_deg,right_A,right_Nm,right_V,right_absolute_deg",
  ];
  const time = new Set<number>();
  for (const id of [...ids, "left_knee", "right_knee"])
    for (const s of study.tracks.get(id)?.rows || []) time.add(s.ts);
  for (const ts of [...time].sort((a, b) => a - b)) {
    lines.push(
      [
        ts - study.first,
        ...sides.flatMap((side) => values(study, setup, ts, side)),
      ]
        .map((n) => (n == null ? "" : n.toFixed(5)))
        .join(","),
    );
  }
  return lines.join("\r\n") + "\r\n";
}
export function Review({
  player,
  go,
  stats,
}: {
  player: Player;
  go: (n: number) => void;
  stats: ReturnType<typeof report>;
}) {
  const { t, study } = player;
  return (
    <div className="vk3-review">
      <div className="vk3-card">
        <div className="vk3-between">
          <h3>{t("通道质量", "Channel quality")}</h3>
          <small>
            {t("无效帧", "Invalid")} {stats.invalid}　{t("桥接丢弃", "Dropped")}{" "}
            {stats.bridgeDrops}　{t("跳过", "Skipped")} {stats.skipped}
          </small>
        </div>
        <div className="vk3-scroll">
          <table>
            <thead>
              <tr>
                {[
                  t("通道", "Channel"),
                  t("帧数", "Frames"),
                  "Hz",
                  t("序号缺口", "Seq gaps"),
                  t("乱序 / 回退", "Reset/order"),
                  t("重复", "Duplicate"),
                  t("最长间隔", "Max gap"),
                  t("设备时钟", "Device clock"),
                ].map((x) => (
                  <th key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {stats.tracks.map((row) => (
                <tr key={row.id}>
                  <td>{sensorText(row.id, t)}</td>
                  <td>{row.count}</td>
                  <td>{row.count > 1 ? fmt(row.hz) : "—"}</td>
                  <td className={row.missing ? "warn" : ""}>
                    {row.missing ?? "—"}
                  </td>
                  <td>{row.resets}</td>
                  <td>{row.duplicates}</td>
                  <td>{fmt(row.maxGap, 1, " ms")}</td>
                  <td>
                    {row.clockSamples}/{row.count}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          {t(
            "频率按首末帧间隔估算。无序号时不推断漏帧，序号跳变也可能来自重启或乱序。",
            "Rate uses first and last timestamps. A sequence gap can also indicate a reset or reordering. No counter means unknown loss.",
          )}
        </p>
      </div>
      <div className="vk3-split">
        {stats.knees.map((m) => (
          <section key={m.side} className="vk3-card">
            <h3>{sensorText(m.side + "_knee", t)}</h3>
            <div className="vk3-between">
              <span>{t("峰值电流", "Peak current")}</span>
              <b>{fmt(m.peak, 2, " A")}</b>
              {m.peakTs != null && (
                <button onClick={() => go(study.first + m.peakTs!)}>
                  {fmtTime(m.peakTs)} ↗
                </button>
              )}
            </div>
            <div className="vk3-between">
              <span>{t("有功电能估计", "Signed energy estimate")}</span>
              <b>{fmt(m.energy, 4, " Wh")}</b>
              <small>{fmtTime(m.covered)}</small>
            </div>
            <div className="vk3-between">
              <span>{t("膝角与编码器 RMSE", "Knee vs encoder RMSE")}</span>
              <b>{fmt(m.rmse, 2, "°")}</b>
              <small>n = {m.count}</small>
            </div>
          </section>
        ))}
      </div>
      <div className="vk3-card">
        <h3>{t("缺测定位", "Sensor interruptions")}</h3>
        {ids.every((id) => !study.tracks.get(id)?.gaps.length) ? (
          <small>
            {t(
              "未发现超过阈值的帧间隔",
              "No observed frame gaps above threshold",
            )}
          </small>
        ) : (
          ids.map((id) =>
            study.tracks
              .get(id)
              ?.gaps.slice(0, 8)
              .map(([a, b]) => (
                <button key={id + a} onClick={() => go((a + b) / 2)}>
                  {sensorText(id, t)} · {fmtTime(a - study.first)} –{" "}
                  {fmtTime(b - study.first)} ↗
                </button>
              )),
          )
        )}
        <p>
          {t(
            "每通道列前 8 段。电能对有效、相邻的电压和电流样本积分，跳过缺测。编码器按弧度读取，角度比较前请确认两侧零位、轴向及时间基准。",
            "Up to eight gaps per stream. Energy integrates adjacent valid samples. Check clock alignment, zero and axes before comparing encoder and tilt.",
          )}
        </p>
      </div>
    </div>
  );
}
