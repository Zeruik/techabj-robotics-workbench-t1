import React, { useMemo, useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { demo, analyze, ids, atTime } from "./samples.ts";
import type { Sample, Setup } from "./samples.ts";
import { engine } from "./kernel.ts";
import {
  HeaderValues,
  Trace,
  Review,
  report,
  csv,
  SensorList,
} from "./analysis.tsx";
import { Twin, Media } from "./twin.tsx";
import { Devices, Planner } from "./Devices.tsx";
import type { PortMode } from "./Devices.tsx";
import { openSerial, openUDP } from "./connect.ts";
import type { Stop } from "./connect.ts";
import "./studio.css";

type Bridge = {
  read: () => {
    en: boolean;
    light: boolean;
    setup: Setup;
    version: string;
    profiles: Record<string, string>;
    lengths: number[];
    exo: boolean;
    model: string;
  };
  change: (s: Setup) => void;
  build: (dims: number[]) => Promise<boolean>;
  ask: (data: string) => void;
  save: () => void;
  download: (file: string, b: unknown, type: string) => void;
};
export function mountStudio(api: Bridge) {
  const root = createRoot(document.getElementById("studio-root")!);
  const render = () => root.render(<Studio api={api} context={api.read()} />);
  render();
  return render;
}
function Studio({
  api,
  context: c,
}: {
  api: Bridge;
  context: ReturnType<Bridge["read"]>;
}) {
  const t = (a: string, b: string) => (c.en ? b : a);
  const [tab, setTab] = useState("design"),
    [rows, setRows] = useState<Sample[]>(() => []),
    [source, setSource] = useState("demo"),
    [pos, setPos] = useState(800),
    [playing, play] = useState(false),
    [speed, rate] = useState(1);
  const [mode, setMode] = useState<PortMode>("udp"),
    [pending, busy] = useState(false),
    [ports, count] = useState(0),
    [msg, notice] = useState(""),
    [gps, reveal] = useState(false);
  const input = useRef<HTMLInputElement>(null),
    stops = useRef<Stop[]>([]),
    raw = useRef<Sample[]>([]),
    errors = useRef({ invalid: 0, drops: 0, skipped: 0 }),
    unsaved = useRef(false);
  const [now, clock] = useState(0),
    live = ports > 0;
  const setup = c.setup,
    key = JSON.stringify(setup);
  const study = useMemo(() => analyze(rows, setup), [rows, key]);
  const stats = useMemo(
    () =>
      report(
        study,
        setup,
        source,
        errors.current.invalid,
        errors.current.drops,
        errors.current.skipped,
      ),
    [study, source],
  );
  const seek = (n: number) => {
    if (!live) {
      setPos(Math.max(0, Math.min(study.span, n - study.first)));
      play(false);
    }
  };
  const ts = live ? Math.max(study.last, now) : study.first + pos;
  const player = { study, setup, t, ts, seek };
  const replace = () =>
    !unsaved.current ||
    confirm(t("替换未导出的录制？", "Replace unsaved capture?"));
  function load(data: Sample[], kind: string, invalid = 0, skipped = 0) {
    errors.current = { invalid, skipped, drops: 0 };
    raw.current = [];
    unsaved.current = false;
    setRows(data);
    setSource(kind);
    setPos(kind === "demo" ? 800 : 0);
    play(false);
    reveal(false);
    notice("");
  }
  function navigate(name: string, autoDemo = true) {
    if (autoDemo && name === "replay" && !rows.length && !live)
      load(demo(), "demo");
    setTab(name);
    play(false);
    document.body.classList.toggle("studio-active", name !== "design");
    document.querySelector(".vk3-body")?.scrollTo(0, 0);
  }
  useEffect(() => {
    if (!playing) return;
    let start = performance.now(),
      initial = pos;
    const timer = setInterval(() => {
      const value = initial + (performance.now() - start) * speed;
      setPos(Math.min(value, study.span));
      if (value >= study.span) play(false);
    }, 33);
    return () => clearInterval(timer);
  }, [playing, speed, study]);
  useEffect(() => {
    const check = (e: BeforeUnloadEvent) => {
      if (unsaved.current || stops.current.length) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", check);
    return () => window.removeEventListener("beforeunload", check);
  }, []);
  function feed(s: Sample | null, drops?: number) {
    if (drops) {
      errors.current.drops += drops;
      return;
    }
    if (!s) {
      errors.current.invalid++;
      return;
    }
    if (raw.current.length >= 30000) {
      errors.current.drops++;
      return;
    }
    unsaved.current = true;
    raw.current.push(s);
  }
  const stopping = useRef(false);
  async function stop(reason = "") {
    if (stopping.current) return;
    stopping.current = true;
    busy(true);
    const current = stops.current.splice(0);
    await Promise.allSettled(current.map((fn) => fn()));
    const data = raw.current.slice();
    setRows(data);
    count(0);
    busy(false);
    stopping.current = false;
    setPos(
      data.length
        ? Math.max(...data.map((x) => x.ts)) -
            Math.min(...data.map((x) => x.ts))
        : 0,
    );
    notice(reason);
    play(false);
  }
  async function connect(add = false) {
    if (live && !add) return stop();
    if (!add && !replace()) return;
    busy(true);
    notice("");
    try {
      const lost = (s: string) => {
        if (!stopping.current) void stop(s + t(" 连接中断", " disconnected"));
      };
      if (!add) {
        raw.current = [];
        errors.current = { invalid: 0, drops: 0, skipped: 0 };
      }
      const close =
        mode === "udp"
          ? await openUDP(feed, lost)
          : await openSerial(setup.baud, mode, feed, lost);
      stops.current.push(close);
      count(stops.current.length);
      if (!add) {
        setSource(mode);
        clock(Date.now());
        setRows([]);
        setPos(0);
        reveal(false);
      }
      navigate("replay", false);
    } catch (e) {
      notice(
        t(
          "无法连接。检查端口占用、权限及安装版。",
          "Check port, permissions and installed launcher. ",
        ) + String(e).slice(0, 100),
      );
    } finally {
      busy(false);
    }
  }
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => {
      if (stopping.current) return;
      clock(Date.now());
      setRows(raw.current.slice(-3500));
      if (raw.current.length >= 30000)
        void stop(
          t(
            "已达到 30000 帧上限，采集停止，请导出。",
            "Capture stopped at 30,000 frames. Export before continuing.",
          ),
        );
    }, 180);
    return () => clearInterval(timer);
  }, [live, c.en]);
  async function recording(file?: File) {
    if (file && !replace()) return;
    if (
      !file &&
      (study.tracks.has("gps") || study.tracks.has("camera")) &&
      !confirm(
        t(
          "录制可能包含位置和影像，继续导出？",
          "Recording may include location or images. Export?",
        ),
      )
    )
      return;
    busy(true);
    play(false);
    notice("");
    const worker = new Worker(
      new URL("./recording.worker.ts", import.meta.url),
      { type: "module" },
    );
    try {
      const data = await new Promise<any>((ok, fail) => {
        worker.onmessage = ({ data }) =>
          data.error ? fail(data.error) : ok(data.result);
        worker.onerror = (e) => fail(e.message);
        worker.postMessage(
          file
            ? {
                op: "import",
                file,
                bindings: Object.fromEntries(
                  Object.entries(c.profiles).map(([id, topic]) => [topic, id]),
                ),
              }
            : { op: "export", samples: rows },
        );
      });
      if (file) {
        navigate("replay", false);
        load(data.rows, "file", data.invalid, data.skipped);
      } else {
        api.download(
          "Vekiro-" + source + ".mcap",
          data,
          "application/octet-stream",
        );
        unsaved.current = false;
      }
    } catch (e) {
      notice(
        t("录制处理失败 · ", "Recording error · ") + String(e).slice(0, 150),
      );
    } finally {
      worker.terminate();
      busy(false);
    }
  }
  const present = ids.filter((id) => atTime(study, id, ts, setup.gapMs)).length;
  const links = c.profiles;
  const saveGateway = () => {
    const keys = c.exo ? Object.keys(links) : ids;
    api.download(
      "gateway.json",
      JSON.stringify(
        { baud: setup.baud, imus: keys, imu_topics: c.exo ? links : {} },
        null,
        2,
      ),
      "application/json",
    );
  };
  const labels = [
    ["design", t("模型设计", "Design")],
    ["plan", t("外骨骼", "Exoskeleton")],
    ["devices", t("设备接入", "Devices")],
    ["replay", live ? t("实时监看", "Live") : t("实验回放", "Replay")],
    ["review", t("数据分析", "Analysis")],
  ];
  return (
    <>
      <nav className="vk3-nav" aria-label="Studio">
        {labels.map(([id, label]) => (
          <button
            key={id}
            id={"studio-" + id}
            aria-pressed={tab === id}
            onClick={() => navigate(id)}
          >
            {id === "replay" && live ? "● " : ""}
            {label}
          </button>
        ))}
        <span>STUDIO　/　03</span>
        {live && (
          <button className="major" onClick={() => void stop()}>
            {t("停止采集", "Stop")}
          </button>
        )}
      </nav>
      {tab !== "design" && (
        <main className="vk3-body">
          <header className="vk3-between">
            <div>
              <small>
                VEKIRO　 /　 {engine}　 /　 {c.model || "—"}
              </small>
              <h2>{labels.find((a) => a[0] === tab)![1]}</h2>
            </div>
            <div className="vk3-controls">
              {tab === "devices" && (
                <button onClick={api.save}>
                  {t("保存工程", "Save project")}
                </button>
              )}
              <button
                disabled={live || pending}
                id="studio-demo"
                onClick={() => {
                  if (replace()) {
                    load(demo(), "demo");
                    navigate("replay", false);
                  }
                }}
              >
                {t("载入演示", "Load demo")}
              </button>
              <button
                disabled={live || pending}
                className="major"
                id="studio-import"
                onClick={() => input.current?.click()}
              >
                {t("打开录制", "Open recording")}
              </button>
              <input
                hidden
                ref={input}
                type="file"
                id="record-picker"
                accept=".mcap,.jsonl,.ndjson"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void recording(f);
                  e.target.value = "";
                }}
              />
            </div>
          </header>
          {msg && (
            <p role="alert" className="warn">
              {msg}
            </p>
          )}
          {pending && <p role="status">{t("正在处理…", "Working…")}</p>}
          {tab === "plan" && (
            <div className="vk3-split">
              <Planner
                key={c.lengths.join()}
                t={t}
                initial={c.lengths}
                build={async (_, d) => {
                  if (await api.build(d)) navigate("design");
                  else
                    notice(
                      t(
                        "模型未替换，请先结束分析。",
                        "Model unchanged. Finish analysis first.",
                      ),
                    );
                }}
              />
              <section className="vk3-card">
                <h3>{t("安装位置 · 五个独立坐标系", "Five sensor frames")}</h3>
                {ids.map((id) => (
                  <div className="vk3-between" key={id}>
                    <code>imu_{id}</code>
                    <span>
                      {id === "back"
                        ? t("背部九轴", "Back · 9-axis")
                        : "MPU6050"}
                    </span>
                  </div>
                ))}
                <p>
                  {t(
                    "生成后可在模型设计中查看安装坐标、编辑关节并导出 ROS 2 包。模板中的安装位姿为示例，请按实物校准。",
                    "Check frames, edit joints and export ROS 2 from Design. Calibrate all example mounts against the real assembly.",
                  )}
                </p>
                <button onClick={() => navigate("devices")}>
                  {t("检查串口带宽", "Check serial bandwidth")} →
                </button>
              </section>
            </div>
          )}
          {tab === "devices" && (
            <Devices
              player={player}
              change={(v) => {
                if (source === "demo" && (v.leftZero || v.rightZero))
                  return notice(
                    t(
                      "请使用实际录制标定，演示数据不能设置零点。",
                      "Use measured data to set zero.",
                    ),
                  );
                api.change({ ...setup, ...v });
              }}
              mode={mode}
              setMode={setMode}
              session={c.exo}
              connect={connect}
              pending={pending}
              device={/Win/i.test(navigator.platform) ? "Windows" : navigator.platform}
              ports={mode === "udp" ? 0 : ports}
              live={live}
              version={c.version}
              profiles={links}
              save={saveGateway}
            />
          )}
          {(tab === "review" || tab === "replay") && (
            <>
              <div className="vk3-controls vk3-actions">
                <b className="vk3-flag">
                  {live
                    ? "LIVE"
                    : source === "demo"
                      ? t("合成数据", "SIMULATED")
                      : source.toUpperCase()}
                </b>
                <small>
                  {rows.length} {t("帧", "frames")}　
                  {live ? t("最近 3500 帧预览", "Last 3500 shown") : ""}
                </small>
                {!live && rows.length > 0 && (
                  <>
                    <button
                      id="studio-export"
                      disabled={pending}
                      onClick={() => void recording()}
                    >
                      MCAP ↓
                    </button>
                    <button
                      id="studio-csv"
                      disabled={
                        !stats.tracks.some(
                          (x) =>
                            x.id.endsWith("_knee") ||
                            ids.some((k) => k === x.id),
                        )
                      }
                      onClick={() =>
                        api.download(
                          "Vekiro-angles.csv",
                          csv(study, setup),
                          "text/csv",
                        )
                      }
                    >
                      CSV ↓
                    </button>
                    <button
                      id="studio-report"
                      onClick={() =>
                        api.download(
                          "Vekiro-report.json",
                          JSON.stringify(stats, null, 2),
                          "application/json",
                        )
                      }
                    >
                      {t("报告", "Report")} ↓
                    </button>
                    <button
                      id="studio-explain"
                      onClick={() => api.ask(JSON.stringify(stats))}
                    >
                      {t("AI 分析摘要", "AI review")}
                    </button>
                  </>
                )}
                {study.tracks.has("gps") && (
                  <label>
                    <input
                      type="checkbox"
                      checked={gps}
                      onChange={(e) => reveal(e.target.checked)}
                    />
                    {t("显示位置", "Show location")}
                  </label>
                )}
              </div>
              {tab === "review" ? (
                <Review
                  player={player}
                  stats={stats}
                  go={(n) => {
                    seek(n);
                    navigate("replay");
                  }}
                />
              ) : (
                <>
                  <div className="vk3-dashboard">
                    <section className="vk3-card">
                      <div className="vk3-between">
                        <h3>{t("传感器", "Sensors")}</h3>
                        <b id="studio-valid">{present} / 5</b>
                      </div>
                      <SensorList {...player} />
                      <div className="vk3-between">
                        <span>{t("地形", "Terrain")}</span>
                        <code>
                          {atTime(study, "terrain", ts, 500)?.label ?? "—"}
                        </code>
                      </div>
                      <button onClick={() => navigate("devices")}>
                        {t("连接设备", "Connect")} ↗
                      </button>
                    </section>
                    <Twin
                      study={study}
                      setup={setup}
                      ts={ts}
                      light={c.light}
                      lengths={c.lengths}
                      en={c.en}
                    />
                    <section className="vk3-card">
                      <HeaderValues {...player} />
                      <Media study={study} ts={ts} en={c.en} showGps={gps} />
                      <small>
                        {t(
                          "主机时间轴 · 独立设备时钟未同步",
                          "Host time · device clocks unaligned",
                        )}
                      </small>
                    </section>
                  </div>
                  <section className="vk3-card">
                    <div className="vk3-controls">
                      <button
                        className="major"
                        id="studio-play"
                        disabled={live || !study.span}
                        onClick={() => {
                          if (pos >= study.span) setPos(0);
                          play(!playing);
                        }}
                      >
                        {playing ? t("暂停", "Pause") : t("播放", "Play")}
                      </button>
                      <select
                        aria-label="Speed"
                        value={speed}
                        onChange={(e) => rate(+e.target.value)}
                      >
                        {[0.25, 0.5, 1, 2, 4].map((v) => (
                          <option value={v} key={v}>
                            {v}×
                          </option>
                        ))}
                      </select>
                      <button disabled={live} onClick={() => seek(study.first)}>
                        {t("回到起点", "Start")}
                      </button>
                      <button
                        id="studio-gap"
                        disabled={
                          live ||
                          ![...study.tracks.values()].some((r) => r.gaps.length)
                        }
                        onClick={() => {
                          const gap = [...study.tracks.values()]
                            .flatMap((r) => r.gaps)
                            .sort((a, b) => a[0] - b[0])[0];
                          if (gap) seek((gap[0] + gap[1]) / 2);
                        }}
                      >
                        {t("定位缺测", "Find gap")}
                      </button>
                    </div>
                    <Trace {...player} />
                  </section>
                </>
              )}
            </>
          )}
        </main>
      )}
    </>
  );
}
