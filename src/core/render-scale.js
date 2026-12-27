// Same WebGL path on all vendors. Observe frame cadence only during interaction.
const storageKey = "techabj-render-mode";
const options = ["auto", "quality", "fast"];
export function renderScale(renderer, request, host, tr) {
  const panel = document.createElement("div");
  panel.className = "render-scale";
  panel.dataset.noTranslate = "";
  panel.innerHTML = '<select aria-label="GPU"></select><span></span>';
  const select = panel.firstChild,
    meter = panel.lastChild;
  host.append(panel);
  function localize() {
    const labels = [
      tr("自适应", "Adaptive"),
      tr("清晰", "Quality"),
      tr("流畅", "Fast"),
    ];
    const mode = select.value || localStorage.getItem(storageKey);
    select.replaceChildren(
      ...options.map((key, i) => new Option("GPU · " + labels[i], key)),
    );
    select.value = options.includes(mode) ? mode : "auto";
    select.title = tr(
      "交互时动态调整分辨率，静止后恢复清晰",
      "Scale resolution during motion, restore detail at rest",
    );
  }
  localize();
  let last = null,
    start = 0,
    count = 0,
    scale = 1,
    deadline = 0,
    timer,
    slow = 0,
    quick = 0;
  function reset() {
    clearTimeout(timer);
    last = null;
    scale = 1;
    count = slow = quick = 0;
    deadline = 0;
    meter.textContent = "";
    request();
  }
  function sync() {
    const mode = localStorage.getItem(storageKey);
    if (options.includes(mode)) select.value = mode;
    reset();
  }
  select.onchange = () => {
    localStorage.setItem(storageKey, select.value);
    window.dispatchEvent(new Event("workbench-quality"));
  };
  window.addEventListener("workbench-quality", sync);
  function motion() {
    deadline = performance.now() + 220;
    clearTimeout(timer);
    timer = setTimeout(reset, 225);
  }
  function beforeFrame(now) {
    const active = performance.now() < deadline;
    const mode = select.value;
    if (active) {
      const delta = last === null ? 0 : now - last;
      if (!delta || delta > 300) {
        start = now;
        count = slow = quick = 0;
      } else {
        count++;
        slow = delta > 20 ? slow + 1 : Math.max(0, slow - 1);
        quick = delta < 17.6 ? quick + 1 : 0;
        if (mode === "auto" && slow >= 4) {
          scale = Math.max(0.625, scale - 0.125);
          slow = quick = 0;
        } else if (mode === "auto" && quick >= 45) {
          scale = Math.min(1, scale + 0.125);
          quick = slow = 0;
        }
        if (now - start >= 400) {
          meter.textContent =
            Math.round((count * 1000) / (now - start)) +
            " FPS · " +
            Math.round((mode === "fast" ? 0.625 : scale) * 100) +
            "%";
          start = now;
          count = 0;
        }
      }
      last = now;
    }
    const ratio =
      Math.min(devicePixelRatio, 2) *
      (active ? (mode === "fast" ? 0.625 : scale) : 1);
    if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
  }
  return {
    beforeFrame,
    motion,
    localize,
    dispose() {
      clearTimeout(timer);
      window.removeEventListener("workbench-quality", sync);
    },
  };
}
