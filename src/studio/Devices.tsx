import { useState } from "react";
import { budget, ids, knee, wrap } from "./samples.ts";
import type { Setup, Sample } from "./samples.ts";
import type { Tr, Player } from "./analysis.tsx";
import { sensorText, fmt } from "./analysis.tsx";
import { serialHost, modbus, decodeField } from "./connect.ts";
import { kernel } from "./kernel.ts";

export function Field({
  title,
  values,
  value,
  change,
  id,
  disabled = false,
}: {
  title: string;
  values: (number | string | [string, string])[];
  value: string | number;
  change: (v: string) => void;
  id: string;
  disabled?: boolean;
}) {
  return (
    <label className="vk3-field">
      {title}
      <select
        id={id}
        disabled={disabled}
        value={value}
        onChange={(e) => change(e.target.value)}
      >
        {values.map((it) => (
          <option
            key={Array.isArray(it) ? it[0] : it}
            value={Array.isArray(it) ? it[0] : it}
          >
            {Array.isArray(it) ? it[1] : it}
          </option>
        ))}
      </select>
    </label>
  );
}
export type PortMode = "udp" | "imu" | "bus";
type Props = {
  player: Player;
  change: (v: Partial<Setup>) => void;
  mode: PortMode;
  setMode: (m: PortMode) => void;
  session: boolean;
  connect: (add?: boolean) => void;
  pending: boolean;
  device: string;
  ports: number;
  live: boolean;
  version: string;
  profiles: Record<string, string>;
  save: () => void;
};
export function Devices({
  player,
  change,
  mode,
  setMode,
  session,
  connect,
  pending,
  device,
  ports,
  live,
  version,
  profiles,
  save,
}: Props) {
  const { t, setup, ts, study } = player;
  const left = knee(study, "left", ts, setup),
    right = knee(study, "right", ts, setup);
  const needs = Math.max(...budget(setup).map((b) => b.bits));
  const suggest = [
    9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600,
  ].find((v) => v * 0.8 >= needs);
  const rows = study.tracks.get("bus")?.rows;
  return (
    <div className="vk3-devices">
      <section className="vk3-card">
        <div className="vk3-between">
          <h3>{t("接入设备", "Connections")}</h3>
          <span className="vk3-flag">{device}</span>
        </div>
        <div className="vk3-fields">
          <Field
            id="studio-mode"
            disabled={pending || live}
            title={t("只读数据源", "Read-only source")}
            change={(x) => setMode(x as PortMode)}
            value={mode}
            values={[
              ["udp", t("本机 UDP · 9751", "Local UDP · 9751")],
              ["imu", t("串口 · JSON 行", "Serial · JSONL")],
              ["bus", t("串口 / RS-485 · HEX", "Serial / RS-485 · HEX")],
            ]}
          />
          <Field
            id="studio-baud"
            disabled={live || pending}
            title={t("串口波特率 · 8N1", "Baud · 8N1")}
            value={setup.baud}
            values={[9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600]}
            change={(v) => change({ baud: +v })}
          />
        </div>
        <div className="vk3-controls">
          <button
            id="studio-connect"
            className="major"
            disabled={pending || (!live && mode !== "udp" && !serialHost)}
            onClick={() => connect()}
          >
            {pending
              ? t("处理中…", "Working…")
              : live
                ? t("断开并回放", "Disconnect & review")
                : mode === "udp"
                  ? t("监听本机 UDP", "Listen locally")
                  : t("选择串口", "Choose port")}
          </button>
          {live && mode === "imu" && ports < 3 && (
            <button
              id="studio-add"
              onClick={() => connect(true)}
              disabled={pending}
            >
              {t("添加串口", "Add port")}
            </button>
          )}
          {ports > 0 && (
            <small>
              {ports} {t("路串口", "ports")}
            </small>
          )}
        </div>
        <p>
          {mode === "udp"
            ? t(
                "Windows / Ubuntu 安装版可接收 127.0.0.1:9751 的单帧 JSON。Ubuntu 可另开终端运行 vekiro-ros start --studio。",
                "Installed desktop versions receive JSON datagrams at 127.0.0.1:9751. On Ubuntu run vekiro-ros start --studio.",
              )
            : serialHost
              ? t(
                  "逐个选择 ESP32 串口。只接收，打开端口可能复位开发板。请先在台架上断开执行器动力。",
                  "Choose ESP32 ports individually. Opening a port may reset the board. Use an unpowered actuator bench.",
                )
              : t(
                  "当前浏览器不支持 Web Serial，请使用桌面 Chrome 或 Edge。",
                  "Use desktop Chrome or Edge with Web Serial.",
                )}
        </p>
        <div className="vk3-between">
          <h3>{t("五路 IMU 绑定", "Five IMU routes")}</h3>
          <small>
            {session
              ? t("跟随当前工程", "Current project")
              : t("新模板默认值", "New template defaults")}
          </small>
        </div>
        <div className="vk3-route-list">
          {ids.map((id) => (
            <div key={id}>
              <span>{sensorText(id, t)}</span>
              <small>
                {id === "back" && setup.side === "udp"
                  ? "UDP"
                  : (id === "back" ? setup.side : id.split("_")[0]) === "left"
                    ? t("左侧", "LEFT") : t("右侧", "RIGHT")}
              </small>
              <code>
                {profiles[id] ??
                  (session
                    ? t("未启用", "Not mapped")
                    : "/t1/imu/" + id + "/data_raw")}
              </code>
            </div>
          ))}
        </div>
        <div className="vk3-controls">
          <button
            onClick={save}
            id="studio-gateway"
            disabled={session && !Object.keys(profiles).length}
          >
            {t("下载网关配置", "Gateway JSON")}
          </button>
          <small>ROS 2　{version}</small>
        </div>
      </section>
      <section className="vk3-card">
        <h3>{t("串口带宽预算", "Serial bandwidth")}</h3>
        <div className="vk3-fields">
          <Field
            id="studio-side"
            title={t("背部九轴", "Back IMU")}
            values={[
              ["left", t("左侧 ESP32", "Left ESP32")],
              ["right", t("右侧 ESP32", "Right ESP32")],
              ["udp", t("独立 UDP", "Separate UDP")],
            ]}
            value={setup.side}
            change={(x) => change({ side: x as Setup["side"] })}
          />
          <Field
            id="studio-hz"
            title={t("每路采样率 · Hz", "Per sensor · Hz")}
            value={setup.hz}
            values={[10, 25, 50, 100, 200, 400]}
            change={(v) => change({ hz: +v })}
          />
        </div>
        <Field
          id="studio-format"
          title={t("帧长示例", "Frame example")}
          value={setup.format}
          values={[
            ["short", t("紧凑 JSON 示例", "Short JSON")],
            ["sample", t("四位小数示例", "Four decimal example")],
            [
              "timed",
              t("四位小数 + 序号、微秒时间", "Four decimals + seq, µs"),
            ],
          ]}
          change={(x) => change({ format: x as Setup["format"] })}
        />
        {budget(setup).map((b) => (
          <div className="vk3-budget" key={b.side}>
            <div className="vk3-between">
              <b>
                {b.side === "left" ? t("左", "Left") : t("右", "Right")} ESP32
              </b>
              <strong className={b.load > 0.8 ? "warn" : "good"}>
                {b.load > 1
                  ? t("超载 · ", "Overload · ")
                  : b.load > 0.8
                    ? t("余量低 · ", "Low margin · ")
                    : ""}
                {fmt(b.load * 100, 1, "%")}
              </strong>
            </div>
            <div className="vk3-bar">
              <div
                style={{
                  width: Math.min(100, b.load * 100) + "%",
                  background: b.load > 0.8 ? "var(--signal)" : "var(--vk-teal)",
                }}
              />
            </div>
            <small>
              {b.bytes} B × {setup.hz} Hz　{b.bits / 1000} kbit/s　
              {t("上限", "Max")} {b.limit} Hz
            </small>
          </div>
        ))}
        <p>
          {t(
            "按 8N1 与示例 JSON 计算，预留 20% 作为建议余量。修改设置不会改变板端固件。",
            "Estimate from example JSON at 8N1 with a suggested 20% margin. Settings never modify firmware.",
          )}
        </p>
        {suggest ? (
          <button
            disabled={pending || live || suggest === setup.baud}
            id="studio-suggest"
            onClick={() => change({ baud: suggest })}
          >
            {t("采用建议值", "Use estimate")} · {suggest}
          </button>
        ) : (
          <span className="warn">
            {t(
              "超出当前方案，请降低采样率或拆分通道",
              "Reduce rate or split channels",
            )}
          </span>
        )}
      </section>
      <section className="vk3-card">
        <h3>{t("倾角标定", "Tilt calibration")}</h3>
        <div className="vk3-fields">
          <Field
            id="studio-axis"
            title={t("转动轴", "Axis")}
            values={["x", "y", "z"]}
            value={setup.axis}
            change={(v) =>
              change({ axis: v as Setup["axis"], leftZero: 0, rightZero: 0 })
            }
          />
          <Field
            id="studio-sign"
            title={t("屈膝方向", "Flexion sign")}
            values={[1, -1]}
            value={setup.sign}
            change={(v) => change({ sign: +v, leftZero: 0, rightZero: 0 })}
          />
          <Field
            id="studio-gap"
            title={t("超时 · ms", "Timeout · ms")}
            values={[20, 50, 100, 200, 500, 1000, 2000]}
            value={setup.gapMs}
            change={(v) => change({ gapMs: +v })}
          />
          <div className="vk3-field">
            {t("左右零点", "Left / right zero")}
            <code>
              {fmt(setup.leftZero)}° / {fmt(setup.rightZero)}°
            </code>
          </div>
        </div>
        <div className="vk3-controls">
          <button
            disabled={left == null || right == null}
            id="studio-zero"
            onClick={() =>
              change({
                leftZero: wrap(left! + setup.leftZero),
                rightZero: wrap(right! + setup.rightZero),
              })
            }
          >
            {t("当前帧设为零点", "Zero at cursor")}
          </button>
          <button onClick={() => change({ leftZero: 0, rightZero: 0 })}>
            {t("清除零点", "Clear zero")}
          </button>
        </div>
        <p>
          {t(
            "仅适用于同向安装、静止中立姿态的平面倾角估算。轴切换将重置零点。不估算绝对航向，不用于人体控制。",
            "Planar estimates assume aligned mounts and a static reference. Changing axes resets offsets. No absolute heading or actuator control.",
          )}
        </p>
      </section>
      <Bus rows={rows} t={t} />
    </div>
  );
}
function Bus({ rows, t }: { rows?: Sample[]; t: Tr }) {
  const [text, input] = useState("01 03 00 00 00 02"),
    [type, setType] = useState("i16"),
    [order, endian] = useState("LE"),
    [offset, start] = useState(2),
    [scale, factor] = useState(0.01),
    [bias, zero] = useState(0);
  const result = decodeField(text, offset, type, order === "LE", scale, bias);
  return (
    <section className="vk3-card">
      <h3>{t("字节解析 · 离线", "Byte inspector · offline")}</h3>
      <label className="vk3-field">
        HEX
        <input
          id="studio-hex"
          maxLength={762}
          value={text}
          onChange={(e) => input(e.target.value)}
        />
      </label>
      <div className="vk3-fields">
        <Field
          title={t("字段", "Field")}
          id="studio-field"
          value={type}
          values={["u8", "i16", "u16", "i32", "f32"]}
          change={setType}
        />
        <Field
          title={t("字节序", "Byte order")}
          id="studio-endian"
          value={order}
          values={["LE", "BE"]}
          change={endian}
        />
        <label className="vk3-field">
          {t("偏移 · 字节", "Byte offset")}
          <input
            type="number"
            min={0}
            max={253}
            value={offset}
            onChange={(e) => start(e.target.valueAsNumber)}
          />
        </label>
        <label className="vk3-field">
          {t("倍率", "Scale")}
          <input
            type="number"
            step="any"
            defaultValue={scale}
            onChange={(e) => factor(e.target.valueAsNumber)}
          />
        </label>
        <label className="vk3-field">
          {t("偏置", "Bias")}
          <input
            type="number"
            step="any"
            defaultValue={bias}
            onChange={(e) => zero(e.target.valueAsNumber)}
          />
        </label>
        <div className="vk3-field">
          {t("解析值", "Decoded")}
          <code>{modbus(text) ? fmt(result, 4) : "—"}</code>
        </div>
      </div>
      <p>Modbus RTU + CRC16</p>
      <code className="vk3-hex" id="studio-crc">
        {modbus(text) || t("请输入有效十六进制字节", "Enter valid hex bytes")}
      </code>
      {!!rows?.length && (
        <div className="vk3-log">
          <p>
            {t(
              "接收块可能包含半帧。点选载入解析。",
              "Chunks are not necessarily complete frames. Select to inspect.",
            )}
          </p>
          {rows
            .slice(-5)
            .reverse()
            .map((r, i) => (
              <button key={i} onClick={() => input(r.hex!)}>
                {r.hex}
              </button>
            ))}
        </div>
      )}
    </section>
  );
}
export function Planner({
  t,
  build,
  initial,
}: {
  t: Tr;
  build: (kind: string, dims: number[]) => void;
  initial: number[];
}) {
  const [dims, setDims] = useState(initial),
    [mass, setMass] = useState(3),
    [support, setSupport] = useState(50),
    [angle, setAngle] = useState(30);
  const moment = kernel.gravity_moment(
    mass,
    (dims[1] / 1000) * Math.sin((angle * Math.PI) / 180),
    support / 100,
  );
  return (
    <section className="vk3-card vk3-plan">
      <h3>{t("下肢几何与附加载荷", "Lower limb geometry & extra load")}</h3>
      {[
        [t("大腿", "Thigh"), 220, 620],
        [t("小腿", "Shank"), 220, 620],
        [t("髋间距", "Hip spacing"), 180, 500],
      ].map(([name, min, max], i) => (
        <label key={i} className="vk3-field">
          {name} · {dims[i]} mm
          <input
            aria-label={String(name)}
            type="range"
            value={dims[i]}
            min={min}
            max={max}
            onChange={(e) =>
              setDims(
                dims.map((d, k) => (k === i ? e.target.valueAsNumber : d)),
              )
            }
          />
        </label>
      ))}
      <label className="vk3-field">
        {t("末端负载", "End load")} · {mass} kg
        <input
          type="range"
          value={mass}
          min={0}
          max={25}
          step={0.1}
          onChange={(e) => setMass(e.target.valueAsNumber)}
        />
      </label>
      <label className="vk3-field">
        {t("单侧负担比例", "Load share")} · {support}%
        <input
          type="range"
          min={0}
          max={100}
          value={support}
          onChange={(e) => setSupport(e.target.valueAsNumber)}
        />
      </label>
      <label className="vk3-field">
        {t("小腿与竖直夹角", "Shank to vertical")} · {angle}°
        <input
          type="range"
          value={angle}
          min={0}
          max={90}
          onChange={(e) => setAngle(e.target.valueAsNumber)}
        />
      </label>
      <div className="vk3-between">
        <b>{t("附加静态膝力矩", "Additional static moment")}</b>
        <strong id="studio-moment">{fmt(moment, 2, " N·m")}</strong>
      </div>
      <p>
        {t(
          "仅估算末端附加重力矩，未计人体、结构自重或动态冲击。只有三项尺寸写入新模型。",
          "Extra gravitational moment only. Excludes body mass, structure and dynamics. Only dimensions enter the new model.",
        )}
      </p>
      <button
        id="studio-build"
        className="major"
        onClick={() => build("exo", dims)}
      >
        {t("生成五路 IMU 外骨骼", "Build five-IMU model")} ↗
      </button>
    </section>
  );
}
