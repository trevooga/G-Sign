"use strict";
const tg = window.Telegram?.WebApp;
tg?.ready();
tg?.expand();
if (tg?.isVersionAtLeast?.("7.7")) tg.disableVerticalSwipes?.();
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const scroller = document.querySelector("#app-scroll");
const scrollPositions = {};
let sleepDate = null;
const historyState = { days: 90, items: null, page: 0, version: 0 };
let tab = "overview",
  period = 1,
  data = null,
  poll = null,
  requestVersion = 0;
const fmt = (v, d = 0) =>
  v == null
    ? "—"
    : Number(v).toLocaleString("ru-RU", { maximumFractionDigits: d });
const hours = (v) =>
  v == null
    ? "—"
    : `${Math.floor(Math.round(v / 60) / 60)} ч ${Math.round(v / 60) % 60} мин`;
const titles = {
  overview: ["Ваш ритм.", "Активность, сон и восстановление в одном месте."],
  sleep: ["Время восстановиться.", "Продолжительность, фазы и динамика сна."],
  workouts: [
    "Движение вперёд.",
    "История активности и ваши следующие тренировки.",
  ],
  analytics: [
    "Смотрите шире.",
    "Средние показатели и история за выбранный период.",
  ],
  settings: ["Всё под вас.", "Подключение Garmin и расписание отчётов."],
};
function showError(message) {
  $("#error").textContent = message;
  $("#error").hidden = !message;
}
async function api(path, method = "GET", body) {
  const headers = {
    "X-Telegram-Init-Data": tg?.initData || "",
    "X-GSign-Request": "1",
  };
  if (method !== "GET") headers["Content-Type"] = "application/json";
  const r = await fetch("/api/" + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  if (r.status === 204) return null;
  const result = await r.json();
  if (!r.ok) throw Error(result.error || "Ошибка запроса");
  return result;
}
function button(text, action, cls = "") {
  const b = el("button", cls, text);
  b.type = "button";
  b.addEventListener("click", action);
  return b;
}
async function guarded(btn, fn) {
  btn.disabled = true;
  showError("");
  try {
    await fn();
  } catch (e) {
    showError(e.message);
  } finally {
    btn.disabled =
      btn.id === "sync" && data
        ? data.status.running || (!data.status.connected && !data.status.demo)
        : false;
  }
}
function metric(label, value, unit, hint, accent = false) {
  const c = el("article", "card metric" + (accent ? " accent" : ""));
  c.append(el("span", "label", label));
  const v = el("span", "value", value);
  if (unit) v.append(el("span", "unit", unit));
  c.append(v, el("span", "hint", hint));
  return c;
}
function row(title, detail, right) {
  const r = el("div", "row"),
    left = el("div");
  left.append(el("strong", "", title));
  if (detail) left.append(el("div", "details", detail));
  r.append(left);
  if (right instanceof Node) r.append(right);
  else if (right) r.append(el("div", "right", right));
  return r;
}
function card(title, tag) {
  const c = el("article", "card"),
    head = el("div", "section-title");
  head.append(el("h2", "", title));
  if (tag) head.append(el("span", "pill", tag));
  c.append(head);
  return c;
}
function chart(days, key, kind = "") {
  const wrap = el("div");
  const entries = days.filter((d) => d[key] != null);
  if (!entries.length) {
    wrap.append(el("p", "empty", "Пока нет измерений за этот период"));
    return wrap;
  }
  const ns = "http://www.w3.org/2000/svg",
    svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 640 215");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Показатели по дням");
  svg.classList.add("chart");
  if (kind) svg.classList.add(kind);
  const max = Math.max(...entries.map((d) => d[key]), 1),
    width = 590 / Math.max(days.length, 1);
  days.forEach((d, i) => {
    const x = 28 + i * width;
    if (d[key] != null) {
      const h = (d[key] / max) * 145,
        b = document.createElementNS(ns, "rect");
      b.setAttribute("x", x + width * 0.18);
      b.setAttribute("y", 167 - h);
      b.setAttribute("width", Math.max(3, width * 0.64));
      b.setAttribute("height", Math.max(2, h));
      b.setAttribute("rx", Math.min(5, width * 0.2));
      b.setAttribute("class", "bar");
      const title = document.createElementNS(ns, "title");
      title.textContent = `${d.date}: ${key === "sleep_seconds" ? hours(d[key]) : fmt(d[key])}`;
      b.append(title);
      svg.append(b);
    }
    if (days.length < 10 || i % 5 === 0 || i === days.length - 1) {
      const t = document.createElementNS(ns, "text");
      t.setAttribute("x", x + width / 2);
      t.setAttribute("y", "192");
      t.setAttribute("text-anchor", "middle");
      t.textContent = d.date.slice(8) + "." + d.date.slice(5, 7);
      svg.append(t);
    }
  });
  wrap.append(svg);
  return wrap;
}
function chartDays() {
  const ds = new Map(data.days.map((d) => [d.date, d]));
  const now = new Date(),
    date = new Intl.DateTimeFormat("sv-SE", {
      timeZone: data.settings.timezone,
    }).format(now);
  const end = new Date(date + "T12:00:00Z");
  return Array.from({ length: period }, (_, i) => {
    const d = new Date(end);
    d.setUTCDate(d.getUTCDate() - period + 1 + i);
    const iso = d.toISOString().slice(0, 10);
    return ds.get(iso) || { date: iso };
  });
}
function activityRows(c, activities, limit = 100) {
  if (!activities.length)
    c.append(el("p", "empty", "Тренировок за этот период пока нет"));
  activities.slice(0, limit).forEach((a) => {
    let pace = "";
    if (a.meters > 0 && a.seconds > 0 && a.type.includes("running")) {
      const sec = Math.round(a.seconds / (a.meters / 1000));
      pace = ` · ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")} мин/км`;
    }
    c.append(
      row(
        a.name || a.type,
        `${a.date} · ${fmt(a.seconds / 60)} мин${pace}`,
        `${fmt(a.meters / 1000, 1)} км · ${fmt(a.average_hr)} уд/мин`,
      ),
    );
  });
  if (activities.length > limit)
    c.append(el("p", "note", `Показаны ${limit} из ${activities.length}.`));
}
function overview(root) {
  const today = data.today,
    last = data.last_sleep,
    grid = el("div", "grid");
  grid.append(
    metric("Шаги сегодня", fmt(today?.steps), "", data.today_date, true),
    metric(
      "Средняя ЧСС сегодня",
      fmt(today?.average_hr),
      "уд/мин",
      "По дневным измерениям",
    ),
    metric(
      "Последний сон",
      hours(last?.sleep_seconds),
      "",
      last?.date || "Нет данных",
    ),
    metric(
      "Body Battery",
      fmt(today?.body_battery),
      "/ 100",
      "Последнее измерение сегодня",
    ),
    metric("Калории сегодня", fmt(today?.calories), "ккал", data.today_date),
    metric("ЧСС в покое", fmt(today?.resting_hr), "уд/мин", "За сегодня"),
  );
  root.append(grid);
  const upcoming = card("Предстоящие тренировки");
  upcoming.classList.add("section-gap");
  const plans = data.upcoming_plans || [];
  if (!plans.length)
    upcoming.append(el("p", "empty", "Предстоящих тренировок пока нет"));
  plans.forEach((p) => {
    const desc = p.date === data.today_date ? "Сегодня" : p.date;
    upcoming.append(
      row(
        p.title,
        desc +
          (p.time ? " · " + p.time : "") +
          (p.workout ? " · по шагам" : " · " + p.minutes + " мин"),
      ),
    );
  });
  const open = button("Открыть календарь", () => switchTab("workouts"));
  upcoming.append(open);
  root.append(upcoming);
  if (last) {
    const c = card("Последняя ночь", last.date);
    c.classList.add("section-gap");
    c.append(
      row("Оценка сна", "", fmt(last.sleep_score) + " / 100"),
      row("Ночной HRV", "", fmt(last.hrv) + " мс"),
      button("Подробности сна", () => {
        sleepDate = last.date;
        period = 1;
        switchTab("sleep");
      }),
    );
    root.append(c);
  }
}
function disposeCharts(node) {
  node.querySelectorAll(".interactive-chart").forEach((c) => c.dispose?.());
}
function mountDetail(container, path, key) {
  disposeCharts(container);
  container.replaceChildren(
    el("p", "status", "Загрузка подробных измерений Garmin…"),
  );
  const task = ++detailRequest;
  container.dataset.request = String(task);
  api(path)
    .then((detail) => {
      if (!container.isConnected || container.dataset.request !== String(task))
        return;
      container.replaceChildren(
        GSignCharts.create(detail, { key, timezone: data.settings.timezone }),
      );
      if (detail.day && container.sleepSummary)
        container.sleepSummary(detail.day);
    })
    .catch((e) => {
      if (!container.isConnected || container.dataset.request !== String(task))
        return;
      const retry = button("Повторить загрузку", () =>
        mountDetail(container, path, key),
      );
      container.replaceChildren(el("p", "error", e.message), retry);
    });
}
let detailRequest = 0;
function sleepPage(root) {
  const date = sleepDate || data.last_sleep?.date || data.today_date;
  if (period !== 1) {
    const grid = el("div", "grid");
    grid.append(
      metric(
        "Сон в среднем",
        hours(data.summary.sleep_seconds),
        "",
        "За выбранный период",
      ),
      metric("Ночной HRV", fmt(data.summary.hrv), "мс", "По доступным ночам"),
    );
    root.append(grid);
    const c = card("Продолжительность сна", `${period} дней`);
    c.classList.add("section-gap");
    c.append(chart(chartDays(), "sleep_seconds", "sleep"));
    root.append(c);
    return;
  }
  const chooser = el("div", "sleep-date-picker"),
    label = el("label", "", "Дата ночи"),
    input = el("input");
  input.type = "date";
  input.value = date;
  input.max = data.today_date;
  label.append(input);
  chooser.append(label);
  root.append(chooser);
  const metricRoot = el("div", "grid");
  const summaryFor = (day) => {
    metricRoot.replaceChildren(
      metric("Сон", hours(day?.sleep_seconds), "", date),
      metric("Оценка сна", fmt(day?.sleep_score), "/ 100", date),
      metric("Глубокий сон", hours(day?.deep_seconds), "", date),
      metric("REM", hours(day?.rem_seconds), "", date),
    );
  };
  const summary =
    date === data.last_sleep?.date
      ? data.last_sleep
      : data.days.find((d) => d.date === date);
  summaryFor(summary);
  root.append(metricRoot);
  const detail = card("Ночные измерения", date);
  detail.classList.add("section-gap");
  const graph = el("div");
  graph.sleepSummary = summaryFor;
  detail.append(graph);
  root.append(detail);
  const phases = card("Фазы сна — суммарно", date);
  phases.classList.add("section-gap");
  const phasesBody = el("div");
  phases.append(
    phasesBody,
    el(
      "p",
      "note",
      "Garmin Personal API не предоставляет время начала и конца каждой фазы. Эти суммы не являются гипнограммой.",
    ),
  );
  root.append(phases);
  function phaseRows(d) {
    phasesBody.replaceChildren();
    [
      ["Лёгкий сон", "light_seconds"],
      ["Глубокий сон", "deep_seconds"],
      ["REM", "rem_seconds"],
      ["Бодрствование", "awake_seconds"],
    ].forEach(([name, k]) => phasesBody.append(row(name, "", hours(d?.[k]))));
  }
  phaseRows(summary);
  graph.sleepSummary = (d) => {
    summaryFor(d);
    phaseRows(d);
  };
  mountDetail(graph, "sleep/" + date + "/detail", "sleep:" + date);
  input.addEventListener("change", () => {
    if (input.value) {
      sleepDate = input.value;
      render();
    }
  });
}
function labelInput(form, label, name, type = "text", value = "") {
  const id = "input-" + name;
  const l = el("label", "", label);
  l.htmlFor = id;
  const input = el(type === "textarea" ? "textarea" : "input");
  if (type !== "textarea") input.type = type;
  input.id = id;
  input.name = name;
  input.value = value;
  form.append(l, input);
  return input;
}
function workouts(root) {
 GSignConnect.publications(root,{api,connected:data.watch_delivery?.connected,onChange:()=>load(),onError:showError,onNotice:message=>tg?.showAlert?.(message)});
  const s = data.summary,
    grid = el("div", "grid");
  grid.append(
    metric("Тренировок", fmt(s.activities), "", "За выбранный период", true),
    metric("Дистанция", fmt(s.distance / 1000, 1), "км", "Всего за период"),
    metric(
      "Длительность",
      fmt(s.training_seconds / 60),
      "мин",
      "Всего за период",
    ),
    metric(
      "Пульс тренировок",
      fmt(s.training_hr),
      "уд/мин",
      "Взвешен по длительности",
    ),
  );
  root.append(grid);
  const history = card("История тренировок");
  history.classList.add("section-gap");
  historyPanel(history);
  root.append(history);
  const planner = card("Планы и интервалы");
  planner.classList.add("section-gap");
  root.append(planner);
  GSignPlanner.mount(planner, {
    plans: data.plans,
    delivery: data.watch_delivery,
    published: data.published_plans || {},
    timezone: data.settings.timezone,
    today: data.today_date,
    api,
    onError: showError,
    onChange: () => load(),
    onExport: downloadPlan,
    onSendFile: data.status.demo
      ? null
      : async (p) => {
          await api("plans/" + p.id + "/fit-message", "POST", {});
          const notice = el(
            "p",
            "banner",
            "FIT-файл отправлен в личный чат с ботом.",
          );
          planner.prepend(notice);
        },
  });
}
async function downloadPlan(p) {
  const response = await fetch("/api/plans/" + p.id + "/fit", {
    headers: { "X-Telegram-Init-Data": tg?.initData || "" },
    cache: "no-store",
  });
  if (!response.ok) {
    const result = await response.json();
    throw Error(result.error || "Не удалось скачать FIT");
  }
  const blob = await response.blob(),
    url = URL.createObjectURL(blob),
    a = el("a");
  a.href = url;
  a.download = "g-sign-" + p.id + ".fit";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function openActivity(a) {
  const dialog = el("dialog", "detail-dialog"),
    heading = el("div", "section-title");
  heading.append(
    el("h2", "", a.name || "Тренировка"),
    button("Закрыть", () => dialog.close()),
  );
  dialog.append(
    heading,
    el("p", "note", a.date + " · время графика включает паузы записи"),
  );
  const graph = el("div");
  dialog.append(graph);
  document.body.append(dialog);
  dialog.addEventListener("close", () => {
    disposeCharts(dialog);
    dialog.remove();
  });
  dialog.showModal();
  mountDetail(graph, "activities/" + a.id + "/detail", "activity:" + a.id);
}
function historyPanel(root) {
  const controls = el("div", "section-title"),
    range = el("select"),
    rows = el("div"),
    pager = el("div", "pager");
  for (const n of [30, 90]) {
    const o = el("option", "", `За ${n} дней`);
    o.value = n;
    o.selected = historyState.days === n;
    range.append(o);
  }
  range.setAttribute("aria-label", "Период истории тренировок");
  controls.append(el("span", "note", "Записанные активности Garmin"), range);
  root.append(controls, rows, pager);
  function draw() {
    rows.replaceChildren();
    pager.replaceChildren();
    if (!historyState.items) {
      rows.append(el("p", "status", "Загрузка истории…"));
      return;
    }
    if (!historyState.items.length) {
      rows.append(el("p", "empty", "За этот период записанных тренировок нет"));
      return;
    }
    const total = historyState.items.length;
    historyState.page = Math.min(
      historyState.page,
      Math.max(0, Math.ceil(total / 10) - 1),
    );
    const current = historyState.items.slice(
      historyState.page * 10,
      historyState.page * 10 + 10,
    );
    for (const a of current) {
      const open = button("Графики", () => openActivity(a));
      const right = el("div", "right");
      right.append(
        el(
          "p",
          "",
          `${fmt(a.meters / 1000, 1)} км · ${fmt(a.seconds / 60)} мин`,
        ),
        open,
      );
      rows.append(
        row(
          a.name || a.type,
          a.date + " · ЧСС " + fmt(a.average_hr) + " уд/мин",
          right,
        ),
      );
    }
    if (total > 10) {
      const prev = button("← Назад", () => {
          historyState.page--;
          draw();
        }),
        next = button("Вперёд →", () => {
          historyState.page++;
          draw();
        });
      prev.disabled = historyState.page === 0;
      next.disabled = (historyState.page + 1) * 10 >= total;
      pager.append(
        prev,
        el("span", "", `${historyState.page + 1} / ${Math.ceil(total / 10)}`),
        next,
      );
    }
  }
  function fetchHistory() {
    historyState.items = null;
    const version = ++historyState.version;
    draw();
    api("activities?days=" + historyState.days)
      .then((items) => {
        if (version !== historyState.version) return;
        historyState.items = items;
        if (rows.isConnected) draw();
      })
      .catch((e) => {
        if (rows.isConnected)
          rows.replaceChildren(
            el("p", "error", e.message),
            button("Повторить", fetchHistory),
          );
      });
  }
  range.addEventListener("change", () => {
    historyState.days = Number(range.value);
    historyState.page = 0;
    fetchHistory();
  });
  if (historyState.items) draw();
  else fetchHistory();
}

function trendDetail() {
  const days = chartDays();
  const config = [
    ["resting_hr", "ЧСС в покое", "уд/мин", "#ff958d"],
    ["average_hr", "Средняя ЧСС", "уд/мин", "#83d9db"],
    ["steps", "Шаги", "шагов", "#d5fa66"],
    ["sleep_seconds", "Сон", "ч", "#c3b4ff"],
    ["hrv", "HRV", "мс", "#ffca80"],
    ["stress", "Стресс", "/100", "#87afff"],
    ["body_battery", "Body Battery", "/100", "#d5fa66"],
    ["calories", "Калории", "ккал", "#ffca80"],
  ];
  return {
    kind: "trend",
    title: "Динамика показателей",
    start: Date.parse(days[0].date + "T00:00:00Z") / 1000,
    duration: Math.max(1, (days.length - 1) * 86400),
    series: config.map(([id, name, unit, color]) => ({
      id,
      name,
      unit,
      color,
      points: days.flatMap((d, i) =>
        d[id] == null
          ? []
          : [
              {
                x: i * 86400,
                y: id === "sleep_seconds" ? d[id] / 3600 : d[id],
              },
            ],
      ),
    })),
    notes: [
      "ЧСС и HRV — дневные значения; шаги и калории — за каждый день; сон — длительность ночи. У каждого ряда своя шкала.",
    ],
  };
}

function analytics(root) {
  const s = data.summary,
    grid = el("div", "grid");
  grid.append(
    metric(
      "Пульс в покое",
      fmt(s.resting_hr),
      "уд/мин",
      "Среднее дневных значений",
    ),
    metric(
      "Пульс за день",
      fmt(s.average_hr),
      "уд/мин",
      "Среднее дневных измерений",
    ),
    metric(
      "Пульс тренировок",
      fmt(s.training_hr),
      "уд/мин",
      "Взвешен по длительности",
    ),
    metric("Сон", hours(s.sleep_seconds), "", "Среднее по измеренным ночам"),
  );
  root.append(grid);
  const c = card("Динамика показателей", `${period} дн.`);
  c.classList.add("section-gap");
  if (period === 1)
    c.append(el("p", "note", "Для сравнения дней выберите неделю или месяц."));
  else
    c.append(
      GSignCharts.create(trendDetail(), {
        key: "trend:" + period,
        timezone: data.settings.timezone,
      }),
    );
  root.append(c);
  const history = card("День за днём");
  history.classList.add("section-gap");
  const scroll = el("div", "table-scroll"),
    table = el("table"),
    thead = el("thead"),
    tr = el("tr");
  [
    "Дата",
    "Шаги",
    "Покой, уд/мин",
    "За день, уд/мин",
    "Сон",
    "HRV, мс",
    "Стресс",
  ].forEach((v) => tr.append(el("th", "", v)));
  thead.append(tr);
  const tbody = el("tbody");
  [...data.days].reverse().forEach((d) => {
    const r = el("tr");
    [
      d.date,
      fmt(d.steps),
      fmt(d.resting_hr),
      fmt(d.average_hr),
      hours(d.sleep_seconds),
      fmt(d.hrv),
      fmt(d.stress),
    ].forEach((v) => r.append(el("td", "", v)));
    tbody.append(r);
  });
  table.append(thead, tbody);
  scroll.append(table);
  history.append(
    scroll,
    el(
      "p",
      "note",
      "«—» означает отсутствие измерений. Пульс за день рассчитан по доступным отсчётам Garmin; за период усредняются дневные значения.",
    ),
  );
  root.append(history);
}
function settings(root) {
  const grid = el("div", "settings-grid"),
    connection = card(
      "Garmin Connect",
      data.status.connected ? "подключён" : "не подключён",
    );
  connection.append(
    el(
      "p",
      "",
      data.status.demo
        ? "Демонстрационные данные. Ключи в этом режиме не принимаются."
        : "Введите Personal API Key из настроек Garmin Connect. Ключ проверяется и хранится в зашифрованном виде.",
    ),
  );
  const f = el("form"),
    key = labelInput(f, "Personal API Key", "garmin-key", "password");
  key.autocomplete = "off";
  key.required = true;
  key.maxLength = 4096;
  key.disabled = data.status.demo;
  const save = el("button", "primary", "Подключить Garmin");
  save.type = "submit";
  save.disabled = data.status.demo || data.status.running;
  const actions = el("div", "form-actions");
  actions.append(save);
  if (data.status.connected) {
    const remove = button(
      "Отключить",
      () => {
        if (
          !window.confirm(
            "Отключить Garmin и удалить загруженную историю? Календарь тренировок сохранится.",
          )
        )
          return;
        guarded(remove, async () => {
          await api("garmin-key", "DELETE");
          await load();
        });
      },
      "danger",
    );
    remove.disabled = data.status.running;
    actions.append(remove);
  }
  f.append(actions);
  f.addEventListener("submit", (e) => {
    e.preventDefault();
    guarded(save, async () => {
      try {
        await api("garmin-key", "PUT", { key: key.value });
        await load();
      } finally {
        key.value = "";
      }
    });
  });
  const link = el("a", "", "Получить ключ в Garmin Connect ↗");
  link.href = "https://connect.garmin.com/app/settings/personalApiToken";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  connection.append(
    f,
    el(
      "p",
      "note",
      "При подключении или замене ключа загружаются последние 90 дней. Замена удаляет историю предыдущего подключения.",
    ),
    link,
  );
  const schedule = card("Ваше расписание"),
    sf = el("form"),
    tz = labelInput(
      sf,
      "Часовой пояс IANA",
      "timezone",
      "text",
      data.settings.timezone,
    );
  tz.required = true;
  tz.maxLength = 100;
  const checkLabel = el("label", "check"),
    check = el("input");
  check.type = "checkbox";
  check.checked = data.settings.notifications;
  checkLabel.append(
    check,
    document.createTextNode("Присылать отчёты в Telegram"),
  );
  sf.append(checkLabel);
  const update = el("button", "primary", "Сохранить настройки");
  update.type = "submit";
  const sa = el("div", "form-actions");
  sa.append(update);
  sf.append(sa);
  sf.addEventListener("submit", (e) => {
    e.preventDefault();
    guarded(update, async () => {
      await api("settings", "PUT", {
        timezone: tz.value,
        notifications: check.checked,
      });
      await load();
    });
  });
  schedule.append(
    sf,
    row("10:00", "Сон, восстановление и план дня", "☀"),
    row("23:00", "Активность, тренировки и итоги", "☾"),
    el(
      "p",
      "note",
      "Данные обновляются по расписанию даже при отключённых уведомлениях. В деморежиме внешние запросы и отправка сообщений отключены.",
    ),
  );
  grid.append(connection, schedule);
  root.append(grid);
 GSignConnect.settings(root,{status:data.watch_delivery,api,load,onError:showError,demo:data.status.demo});
}
function render() {
  if (!data) return;
  const [title, subtitle] = titles[tab];
  $("#page-title").textContent = title;
  $("#subtitle").textContent = subtitle;
  $("#date-label").textContent = new Intl.DateTimeFormat("ru-RU", {
    timeZone: data.settings.timezone,
    day: "numeric",
    month: "long",
    year: "numeric",
  })
    .format(new Date())
    .toUpperCase();
  $("#period").hidden = tab === "settings" || tab === "overview";
  document.querySelectorAll("[data-tab]").forEach((b) => {
    if (b.dataset.tab === tab) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  document
    .querySelectorAll("[data-days]")
    .forEach((b) =>
      b.setAttribute("aria-pressed", String(Number(b.dataset.days) === period)),
    );
  $("#banner").hidden = !data.status.demo;
  $("#banner").textContent =
    "ДЕМО · Это пример данных, а не показатели вашего Garmin. Подключение будет доступно после настройки бота.";
  const content = $("#content"),
    oldScroll = scroller.scrollTop;
  disposeCharts(content);
  content.replaceChildren();
  ({ overview, sleep: sleepPage, workouts, analytics, settings })[tab](content);
  updateStatus(data.status);
  scroller.scrollTop = oldScroll;
}
function updateStatus(s) {
  data.status = s;
  $("#status").textContent = s.running
    ? s.progress || "Синхронизация…"
    : s.error
      ? "Ошибка синхронизации: " + s.error
      : s.last_sync
        ? "Обновлено " +
          new Intl.DateTimeFormat("ru-RU", {
            dateStyle: "short",
            timeStyle: "short",
            timeZone: data.settings.timezone,
          }).format(new Date(s.last_sync)) +
          " · " +
          data.settings.timezone
        : "Подключите Garmin в настройках, чтобы загрузить историю.";
  $("#sync").disabled = s.running || (!s.connected && !s.demo);
  if (s.running && !poll) poll = setTimeout(pollStatus, 1500);
}
async function pollStatus() {
  poll = null;
  try {
    const s = await api("status");
    if (!s.running) {
      historyState.items = null;
      await load({ background: true });
    } else updateStatus(s);
  } catch (e) {
    showError(e.message);
  }
}
async function load(options = {}) {
  const version = ++requestVersion;
  try {
    const result = await api("dashboard?days=" + period);
    if (version !== requestVersion) return;
    data = result;
    showError("");
    if (
      options.background &&
      (tab === "settings" || (tab === "workouts" && GSignPlanner.isEditing()))
    )
      updateStatus(data.status);
    else render();
  } catch (e) {
    showError(e.message);
    $("#status").textContent = "Не удалось загрузить данные";
  }
}
function switchTab(next) {
  if (next === tab) return;
  scrollPositions[tab] = scroller.scrollTop;
  tab = next;
  render();
  scroller.scrollTop = scrollPositions[tab] || 0;
}
$("#nav").addEventListener("click", (e) => {
  const b = e.target.closest("[data-tab]");
  if (b) switchTab(b.dataset.tab);
});
$("#period").addEventListener("click", (e) => {
  const b = e.target.closest("[data-days]");
  if (!b) return;
  period = Number(b.dataset.days);
  load();
});
$("#sync").addEventListener("click", () =>
  guarded($("#sync"), async () => {
    await api("sync", "POST", {});
    await load();
  }),
);
load();
