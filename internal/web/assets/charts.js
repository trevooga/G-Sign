/* Shared time-series chart. Full-resolution data is retained for zoom and inspection. */
(function (scope) {
  "use strict";
  const memories = new Map();
  const lower = (a, x) => {
    let l = 0,
      r = a.length;
    while (l < r) {
      const m = (l + r) >>> 1;
      if (a[m].x < x) l = m + 1;
      else r = m;
    }
    return l;
  };
  function clock(t) {
    t = Math.max(0, Math.round(t));
    return `${String(Math.floor(t / 3600)).padStart(2, "0")}:${String(Math.floor(t / 60) % 60).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
  }
  function parseClock(s) {
    if (!/^\d{1,5}:[0-5]\d(?::[0-5]\d)?$/.test(s.trim())) return null;
    const p = s.trim().split(":").map(Number);
    return p[0] * 3600 + p[1] * 60 + (p[2] || 0);
  }
  function clampWindow(a, b, total) {
    total = Math.max(1, total);
    let span = Math.min(total, Math.max(Math.min(5, total), b - a));
    a = Math.max(0, Math.min(total - span, a));
    return [a, a + span];
  }
  function extent(points, a, b) {
    let min = Infinity,
      max = -Infinity;
    for (let i = lower(points, a); i < points.length && points[i].x <= b; i++) {
      if (points[i].break) continue;
      min = Math.min(min, points[i].y);
      max = Math.max(max, points[i].y);
    }
    if (!Number.isFinite(min)) return null;
    const pad = Math.max((max - min) * 0.08, Math.abs(max) * 0.005, 0.1);
    return [min - pad, max + pad];
  }
  function gapLimit(points) {
    const deltas = [];
    for (let i = 1; i < points.length && deltas.length < 501; i++) {
      const d = points[i].x - points[i - 1].x;
      if (d > 0) deltas.push(d);
    }
    deltas.sort((a, b) => a - b);
    return Math.max(60, (deltas[Math.floor(deltas.length / 2)] || 30) * 4);
  }
  // Min/max buckets preserve narrow peaks; null separators preserve recording gaps.
  function sample(points, a, b, width, gap = Infinity) {
    if (!points.length) return [];
    const first = Math.max(0, lower(points, a) - 1),
      last = Math.min(points.length, lower(points, b) + 1),
      out = [];
    let bucket = -1,
      group = [];
    const flush = () => {
      if (!group.length) return;
      let lo = group[0],
        hi = group[0];
      for (const p of group) {
        if (p.y < lo.y) lo = p;
        if (p.y > hi.y) hi = p;
      }
      const chosen = [group[0], lo, hi, group.at(-1)].sort((x, y) => x.x - y.x);
      for (const p of chosen) if (out.at(-1) !== p) out.push(p);
      group = [];
    };
    for (let i = first; i < last; i++) {
      const p = points[i];
      if (p.break) {
        flush();
        out.push(null);
        bucket = -1;
        continue;
      }
      if (i > first && p.x - points[i - 1].x > gap) {
        flush();
        out.push(null);
        bucket = -1;
      }
      const k = Math.floor(
        ((p.x - a) / Math.max(1, b - a)) * Math.max(1, width),
      );
      if (k !== bucket) {
        flush();
        bucket = k;
      }
      group.push(p);
    }
    flush();
    return out;
  }
  function create(detail, options = {}) {
    const E = (tag, cls, text) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text !== undefined) e.textContent = text;
      return e;
    };
    const root = E("div", "interactive-chart"),
      series = (detail.series || []).filter((s) => s.points?.length);
    if (!series.length) {
      root.append(
        E("p", "empty", "Для этой записи нет доступных временных рядов."),
      );
      (detail.notes || []).forEach((n) => root.append(E("p", "note", n)));
      return root;
    }
    const total = Math.max(
        1,
        Number(detail.duration) ||
          Math.max(...series.map((s) => s.points.at(-1).x)),
      ),
      key = options.key || detail.kind + ":" + detail.start;
    const saved = memories.get(key);
    let range = saved
        ? clampWindow(saved.range[0], saved.range[1], total)
        : [0, total],
      selected = new Set(
        saved?.selected || series.slice(0, 2).map((s) => s.id),
      ),
      hover = null,
      raf = 0,
      pinch = null,
      rect = null,
      reveal =
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ===
        false
          ? 0
          : 1,
      revealStart = null;
    selected = new Set(
      [...selected].filter((id) => series.some((s) => s.id === id)),
    );
    if (!selected.size) selected.add(series[0].id);
    const controls = E("div", "chart-controls"),
      legend = E("div", "chart-legend"),
      canvas = E("canvas", "timeline-canvas"),
      readout = E("div", "chart-readout"),
      rangeLabel = E("p", "chart-range"),
      message = E("p", "note");
    canvas.setAttribute("role", "img");
    canvas.setAttribute(
      "aria-label",
      detail.title +
        " — один палец показывает значения, два изменяют масштаб и перемещают график",
    );
    canvas.tabIndex = 0;
    const button = (text, action) => {
      const b = E("button", "", text);
      b.type = "button";
      b.addEventListener("click", action);
      return b;
    };
    const setRange = (a, b) => {
      range = clampWindow(a, b, total);
      remember();
      schedule();
    };
    function zoom(factor, anchor = (range[0] + range[1]) / 2, ratio = 0.5) {
      const span = (range[1] - range[0]) * factor;
      setRange(anchor - span * ratio, anchor + span * (1 - ratio));
    }
    for (const [icon, label, action] of [
      ["＋", "Приблизить", () => zoom(0.5)],
      ["−", "Отдалить", () => zoom(2)],
      ["⛶", "Показать весь график", () => setRange(0, total)],
    ]) {
      const b = button(icon, action);
      b.className = "glass-control";
      b.setAttribute("aria-label", label);
      b.title = label;
      controls.append(b);
    }
    const scaleLabels = new Map();
    series.forEach((s, i) => {
      const label = E("label", "chart-series series-" + s.id),
        input = E("input");
      input.type = "checkbox";
      input.setAttribute("aria-label", s.name + " · " + s.unit);
      input.checked = selected.has(s.id);
      input.addEventListener("change", () => {
        if (input.checked) selected.add(s.id);
        else selected.delete(s.id);
        remember();
        reveal =
          window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ===
          false
            ? 0
            : 1;
        revealStart = null;
        schedule();
      });
      const scale = E("small", "series-scale");
      scaleLabels.set(s.id, scale);
      label.append(
        input,
        document.createTextNode(s.name + " · " + s.unit),
        scale,
      );
      legend.append(label);
    });
    legend.hidden = series.length === 1;
    const exact = E("form", "chart-exact"),
      from = E("input"),
      to = E("input");
    from.type = to.type = "text";
    from.inputMode = to.inputMode = "text";
    from.setAttribute("aria-label", "Начало участка, часы:минуты:секунды");
    to.setAttribute("aria-label", "Конец участка, часы:минуты:секунды");
    from.placeholder = to.placeholder = "01:40:00";
    const apply = E("button", "", "Показать участок");
    apply.type = "submit";
    exact.append(
      E("label", "", "От начала записи:"),
      from,
      E("span", "", "—"),
      to,
      apply,
    );
    exact.addEventListener("submit", (e) => {
      e.preventDefault();
      const a = parseClock(from.value),
        b = parseClock(to.value);
      if (a == null || b == null || a < 0 || b <= a || b > total) {
        message.textContent =
          "Укажите начало и конец в формате ЧЧ:ММ:СС, в пределах записи.";
        return;
      }
      message.textContent = "";
      setRange(a, b);
    });
    if (detail.kind === "trend") exact.hidden = true;
    const stage = E("div", "chart-stage");
    stage.append(canvas, readout);
    root.append(legend, controls, rangeLabel, stage, exact, message);
    const importantNotes = (detail.notes || []).filter((n) =>
      /демонстрац|ограничена|нет временных|недоступ|ошиб|не вернул/i.test(n),
    );
    importantNotes.forEach((n) => root.append(E("p", "note", n)));
    const gapById = new Map(
      series.map((s) => [
        s.id,
        s.step
          ? Infinity
          : detail.kind === "trend"
            ? 86400 * 1.5
            : gapLimit(s.points),
      ]),
    );
    function remember() {
      memories.set(key, { range: [...range], selected: [...selected] });
      if (memories.size > 100) memories.delete(memories.keys().next().value);
    }
    function formatTime(t) {
      if (
        detail.kind === "sleep" ||
        detail.kind === "day" ||
        detail.kind === "trend"
      ) {
        return new Intl.DateTimeFormat(
          "ru-RU",
          detail.kind === "trend"
            ? { timeZone: "UTC", day: "2-digit", month: "2-digit" }
            : {
                timeZone: options.timezone || "Europe/Moscow",
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              },
        ).format(new Date((detail.start + t) * 1000));
      }
      return clock(t);
    }
    const number = (v) =>
      Number(v).toLocaleString("ru-RU", { maximumFractionDigits: 2 });
    function inspect(t) {
      readout.replaceChildren();
      if (t == null) {
        return;
      }
      readout.append(E("strong", "", formatTime(t)));
      for (const s of series) {
        if (!selected.has(s.id)) continue;
        const i = lower(s.points, t),
          choices = [s.points[i - 1], s.points[i]]
            .filter(Boolean)
            .sort((a, b) => Math.abs(a.x - t) - Math.abs(b.x - t)),
          p = s.step
            ? s.points[i]?.x === t
              ? s.points[i]
              : s.points[i - 1]
            : choices[0],
          value =
            p && !p.break && Math.abs(p.x - t) <= gapById.get(s.id) / 2
              ? (s.value_labels?.[p.y] || number(p.y)) +
                " " +
                s.unit +
                " (" +
                formatTime(p.x) +
                ")"
              : "нет измерения";
        readout.append(E("span", "", s.name + ": " + value));
      }
    }
    function schedule() {
      if (!raf) raf = requestAnimationFrame(draw);
    }
    let plotKey = "";
    const plots = new Map();
    function plot(s) {
      const key = range[0] + ":" + range[1] + ":" + rect.width;
      if (key !== plotKey) {
        plots.clear();
        plotKey = key;
      }
      if (!plots.has(s.id))
        plots.set(s.id, {
          limits: s.value_labels
            ? [0.5, 4.5]
            : extent(s.points, range[0], range[1]),
          points: sample(
            s.points,
            range[0],
            range[1],
            rect.width,
            gapById.get(s.id),
          ),
        });
      return plots.get(s.id);
    }
    function draw(timestamp) {
      raf = 0;
      if (reveal < 1) {
        if (revealStart === null) revealStart = timestamp;
        reveal = Math.min(1, Math.max(0, (timestamp - revealStart) / 550));
      }
      if (!root.isConnected) return;
      const w = Math.max(250, canvas.getBoundingClientRect().width),
        h = 290,
        dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(w * dpr))
        canvas.width = Math.round(w * dpr);
      if (canvas.height !== Math.round(h * dpr))
        canvas.height = Math.round(h * dpr);
      const ctx = canvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const categorical = series.some((s) => s.value_labels);
      ctx.font = '10px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      let labelRoom = 0;
      if (!categorical) {
        const first = series.find((s) => selected.has(s.id)),
          limits = first ? extent(first.points, range[0], range[1]) : null;
        if (limits) {
          for (let tick = 0; tick <= 4; tick++) {
            const value = limits[1] - ((limits[1] - limits[0]) * tick) / 4;
            labelRoom = Math.max(
              labelRoom,
              ctx.measureText?.(number(value))?.width || 0,
            );
          }
        }
      }
      const leftPad = categorical
        ? 92
        : Math.max(48, Math.ceil(labelRoom) + 14);
      rect = {
        left: leftPad,
        top: 18,
        width: Math.max(100, w - leftPad - (categorical ? 30 : 50)),
        height: 226,
      };
      const { left, top, width, height } = rect,
        x = (t) => left + ((t - range[0]) / (range[1] - range[0])) * width;
      ctx.lineWidth = 1;
      ctx.strokeStyle = "#e4e4e9";
      ctx.fillStyle = "#5c5c63";
      for (let i = 0; i < 5; i++) {
        const y = top + (height * i) / 4;
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(left + width, y);
        ctx.stroke();
      }
      const ticks = width < 300 ? 2 : 4;
      for (let i = 0; i <= ticks; i++) {
        const t = range[0] + ((range[1] - range[0]) * i) / ticks;
        ctx.textAlign = "center";
        ctx.fillText(formatTime(t), x(t), top + height + 23);
      }
      let axis = 0;
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, top, width, height);
      ctx.clip();
      for (const s of series) {
        if (!selected.has(s.id)) continue;
        const limits = plot(s).limits;
        if (!limits) continue;
        const y = (v) =>
          top + height - ((v - limits[0]) / (limits[1] - limits[0])) * height;
        ctx.strokeStyle =
          s.color ||
          ["#d33f3f", "#4c8f0b", "#6b4fd8", "#0d7f88", "#b85c00", "#2f5fd0"][
            axis % 6
          ];
        ctx.lineWidth = 1.6;
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top, width * (1 - Math.pow(1 - reveal, 3)), height);
        ctx.clip();
        ctx.beginPath();
        let drawing = false,
          previousY = null;
        for (const p of plot(s).points) {
          if (p === null) {
            drawing = false;
            continue;
          }
          if (!drawing) {
            ctx.moveTo(x(p.x), y(p.y));
            drawing = true;
          } else {
            if (s.step) ctx.lineTo(x(p.x), previousY);
            ctx.lineTo(x(p.x), y(p.y));
          }
          previousY = y(p.y);
        }
        ctx.stroke();
        if (s.points.length === 1) {
          const p = s.points[0];
          ctx.beginPath();
          ctx.arc(x(p.x), y(p.y), 3, 0, Math.PI * 2);
          ctx.fillStyle = s.color;
          ctx.fill();
        }
        ctx.restore();
        axis++;
      }
      if (hover != null && hover >= range[0] && hover <= range[1]) {
        ctx.strokeStyle = "#1d1d1f";
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x(hover), top);
        ctx.lineTo(x(hover), top + height);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
      axis = 0;
      for (const s of series) {
        const scaleLabel = scaleLabels.get(s.id);
        if (!selected.has(s.id)) {
          scaleLabel.textContent = "";
          continue;
        }
        const limits = plot(s).limits;
        if (!limits) {
          scaleLabel.textContent = "Нет данных на участке";
          continue;
        }
        scaleLabel.textContent =
          "Ось Y · " +
          s.name +
          ": " +
          number(limits[0]) +
          "–" +
          number(limits[1]) +
          " " +
          s.unit;
        if (axis < 2) {
          ctx.fillStyle = s.color;
          ctx.textAlign = axis === 0 ? "right" : "left";
          const ax = axis === 0 ? left - 6 : left + width + 6;
          if (s.value_labels) {
            for (const [v, label] of Object.entries(s.value_labels))
              ctx.fillText(
                label,
                ax,
                top +
                  height -
                  ((Number(v) - limits[0]) / (limits[1] - limits[0])) * height,
              );
          } else
            for (let tick = 0; tick <= 4; tick++) {
              const value = limits[1] - ((limits[1] - limits[0]) * tick) / 4;
              ctx.fillText(
                number(value),
                ax,
                top + Math.max(9, (height * tick) / 4),
              );
            }
        }
        axis++;
      }
      ctx.textAlign = "center";
      ctx.fillStyle = "#5c5c63";
      ctx.fillText(
        detail.kind === "activity"
          ? "Время с начала записи · ЧЧ:ММ:СС"
          : detail.kind === "trend"
            ? "Дата · ДД.ММ"
            : "Время суток · ЧЧ:ММ:СС",
        left + width / 2,
        h - 4,
      );
      rangeLabel.textContent = `${formatTime(range[0])} — ${formatTime(range[1])} · участок ${clock(range[1] - range[0])}`;
      if (document.activeElement !== from) from.value = clock(range[0]);
      if (document.activeElement !== to) to.value = clock(range[1]);
      if (reveal < 1) schedule();
      inspect(hover);
      readout.classList.toggle("is-inspecting", hover != null);
      if (hover != null)
        readout.style.left =
          Math.max(rect.left + 10, Math.min(w - 25, x(hover))) + "px";
      if (hover != null)
        readout.dataset.side =
          (hover - range[0]) / (range[1] - range[0]) > 0.5 ? "left" : "right";
    }
    function coords(e) {
      const b = canvas.getBoundingClientRect();
      return {
        x: Math.max(
          rect?.left || 0,
          Math.min(
            (rect?.left || 0) + (rect?.width || b.width),
            e.clientX - b.left,
          ),
        ),
        y: e.clientY - b.top,
      };
    }
    function at(x, windowRange = range) {
      return (
        windowRange[0] +
        ((x - rect.left) / rect.width) * (windowRange[1] - windowRange[0])
      );
    }
    const pointers = new Map();
    canvas.addEventListener("pointerdown", (e) => {
      if (!rect) return;
      const p = coords(e);
      pointers.set(e.pointerId, p);
      canvas.setPointerCapture(e.pointerId);
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = {
          distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
          range: [...range],
          anchor: at((a.x + b.x) / 2),
        };
      } else if (pointers.size === 1) {
        hover = at(p.x);
      }
      schedule();
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!rect) return;
      const p = coords(e);
      if (e.pointerType === "touch" && !pointers.has(e.pointerId)) return;
      hover = at(p.x);
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
      if (pointers.size === 2 && pinch) {
        const [a, b] = [...pointers.values()],
          span =
            ((pinch.range[1] - pinch.range[0]) * pinch.distance) /
            Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
          ratio = ((a.x + b.x) / 2 - rect.left) / rect.width;
        setRange(
          pinch.anchor - span * ratio,
          pinch.anchor + span * (1 - ratio),
        );
      }
      schedule();
    });
    function up(e) {
      pointers.delete(e.pointerId);
      pinch = null;
      hover = null;
      schedule();
    }
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointerleave", () => { hover = null; schedule(); });
    canvas.addEventListener("pointercancel", (e) => {
      pointers.delete(e.pointerId);
      pinch = null;
      hover = null;
      schedule();
    });
    canvas.addEventListener(
      "wheel",
      (e) => {
        if (!rect) return;
        e.preventDefault();
        const p = coords(e),
          ratio = (p.x - rect.left) / rect.width;
        zoom(e.deltaY > 0 ? 1.25 : 0.8, at(p.x), ratio);
      },
      { passive: false },
    );
    canvas.addEventListener("keydown", (e) => {
      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        zoom(0.5);
      }
      if (e.key === "-") {
        e.preventDefault();
        zoom(2);
      }
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        const shift =
          (range[1] - range[0]) * 0.2 * (e.key === "ArrowRight" ? 1 : -1);
        setRange(range[0] + shift, range[1] + shift);
      }
    });
    const observer = new ResizeObserver(() => schedule());
    observer.observe(root);
    root.dispose = () => {
      observer.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
    schedule();
    return root;
  }
  const api = { create, clock, parseClock, clampWindow, sample, extent, lower };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else scope.GSignCharts = api;
})(typeof window === "undefined" ? globalThis : window);
