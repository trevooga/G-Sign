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
  coaching: ["Тренируемся вместе.", "Тренеры, спортсмены и совместные планы."],
  profile: ["Ваш профиль.", "Каждый шаг имеет значение."],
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
  if (text === "Закрыть") {
    b.textContent = "×";
    b.classList.add("dialog-close");
    b.setAttribute("aria-label", "Закрыть");
  }
  b.addEventListener("click", (e) => {
    const dialog = b.closest("dialog");
    if (text === "Закрыть" && dialog)
      GSignMotion.close(dialog, () => action(e));
    else action(e);
  });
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
  grid.children[0].classList.add("metric-link");
  grid.children[0].tabIndex = 0;
  grid.children[0].setAttribute("role", "button");
  const showSteps = () =>
    openMetric("Шаги за доступную историю", () =>
      api("profile").then((p) => ({
        kind: "trend",
        title: "Шаги",
        start: Date.parse(p.year + "-01-01T00:00:00Z") / 1000,
        duration: 366 * 86400,
        series: [
          {
            id: "steps",
            name: "Шаги",
            unit: "шагов",
            color: "#4c8f0b",
            points: p.days
              .filter((d) => d.steps != null)
              .map((d) => ({
                x:
                  (Date.parse(d.date + "T00:00:00Z") -
                    Date.parse(p.year + "-01-01T00:00:00Z")) /
                  1000,
                y: d.steps,
              })),
          },
        ],
        notes: ["Дневные значения, доступные после синхронизации."],
      })),
    );
  grid.children[0].addEventListener("click", showSteps);
  grid.children[0].addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      showSteps();
    }
  });
  const heart = grid.children[1];
  heart.classList.add("metric-link");
  heart.tabIndex = 0;
  heart.setAttribute("role", "button");
  const showHeart = () =>
    openMetric("ЧСС сегодня", () => api("days/" + data.today_date + "/detail"));
  heart.addEventListener("click", showHeart);
  heart.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      showHeart();
    }
  });
  grid.children[2].classList.add("metric-link");
  grid.children[2].tabIndex = 0;
  grid.children[2].setAttribute("role", "button");
  const showSleep = () => {
    sleepDate = last?.date || data.today_date;
    switchTab("sleep");
  };
  grid.children[2].addEventListener("click", showSleep);
  grid.children[2].addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      showSleep();
    }
  });
  for (const [index, key, title, unit, color] of [
    [3, "body_battery", "Body Battery", "/100", "#4c8f0b"],
    [4, "calories", "Калории", "ккал", "#b85c00"],
    [5, "resting_hr", "ЧСС в покое", "уд/мин", "#d33f3f"],
  ]) {
    const c = grid.children[index],
      open = () =>
        openMetric(title + " · по дням", async () => {
          const history = await api("dashboard?days=30"),
            start =
              Date.parse(history.today_date + "T00:00:00Z") / 1000 - 29 * 86400;
          return {
            kind: "trend",
            title,
            start,
            duration: 29 * 86400,
            series: [
              {
                id: key,
                name: title,
                unit,
                color,
                points: history.days
                  .filter((d) => d[key] != null)
                  .map((d) => ({
                    x: Date.parse(d.date + "T00:00:00Z") / 1000 - start,
                    y: d[key],
                  })),
              },
            ],
            notes: [
              "Дневные значения за последние 30 дней. Данные без измерений пропускаются.",
            ],
          };
        });
    c.classList.add("metric-link");
    c.tabIndex = 0;
    c.setAttribute("role", "button");
    c.addEventListener("click", open);
    c.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        open();
      }
    });
  }
  root.append(grid);
  const columns = el("div", "overview-columns"),
    mainColumn = el("div", "overview-main"),
    calendarColumn = el("div", "overview-aside"),
    upcoming = card("Предстоящие тренировки");
  upcoming.classList.add("upcoming-highlight");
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
  mainColumn.append(upcoming);

  if (last) {
    const c = card("Последняя ночь", last.date);
    c.classList.add("last-night-card");
    c.append(
      row("Оценка сна", "", fmt(last.sleep_score) + " / 100"),
      row("Ночной HRV", "", fmt(last.hrv) + " мс"),
      button("Подробности сна", () => {
        sleepDate = last.date;
        period = 1;
        switchTab("sleep");
      }),
    );
    mainColumn.append(c);
  }
  GSignSocial.calendar(calendarColumn, {
    api,
    today: data.today_date,
    activity: openActivity,
  });
  columns.append(mainColumn, calendarColumn);
  root.append(columns);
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
      if (detail.metrics?.length) {
        const metrics = el("div", "activity-summary");
        for (const m of detail.metrics)
          metrics.append(row(m.name, "", fmt(m.value, 2) + " " + m.unit));
        container.prepend(metrics);
      }
      if (detail.kind === "activity") GSignMaps.route(container, detail.route);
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
  const stages = card("Гипнограмма", date),
    stageGraph = el("div");
  stages.classList.add("section-gap");
  stages.append(stageGraph);
  root.append(stages);
  if (data.watch_delivery?.connected || data.status.demo) {
    mountDetail(stageGraph, "sleep/" + date + "/stages", "stages:" + date);
    stageGraph.sleepSummary = summaryFor;
  } else
    stageGraph.append(
      button("Подключить Garmin Connect", () => switchTab("settings")),
    );
  const detail = card("Ночные измерения", date);
  detail.classList.add("section-gap");
  const graph = el("div");
  graph.sleepSummary = summaryFor;
  detail.append(graph);
  root.append(detail);
  const phases = card("Фазы сна — суммарно", date);
  phases.classList.add("section-gap");
  const phasesBody = el("div");
  phases.append(phasesBody);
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
  stageGraph.sleepSummary = graph.sleepSummary;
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
  const grid = el("div", "grid");
  root.append(el("p", "eyebrow", "ПОСЛЕДНИЕ 20 ТРЕНИРОВОК"), grid);
  grid.append(el("p", "status loading", "Загрузка статистики…"));
  api("training-summary")
    .then((s) => {
      if (!grid.isConnected) return;
      grid.replaceChildren(
        metric("Тренировок", fmt(s.activities), "", "Последние записи", true),
        metric(
          "Дистанция",
          fmt(s.distance / 1000, 1),
          "км",
          "По последним 20 записям",
        ),
        metric(
          "Длительность",
          fmt(s.training_seconds / 60),
          "мин",
          "По последним 20 записям",
        ),
        metric(
          "Средняя ЧСС",
          fmt(s.training_hr),
          "уд/мин",
          "Взвешена по длительности",
        ),
      );
    })
    .catch((e) => {
      if (grid.isConnected) grid.replaceChildren(el("p", "error", e.message));
    });
  const planner = el("article", "card section-gap");
  root.append(planner);
  const history = card("История тренировок");
  history.classList.add("section-gap");
  historyPanel(history);
  GSignPlanner.mount(planner, {
    historyRoot: history,
    onActivity: openActivity,
    plans: data.plans,
    delivery: data.watch_delivery,
    published: data.published_plans || {},
    coaches: data.coaches || {},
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
  const publications = el("details", "card section-gap");
  publications.append(el("summary", "", "Публикации Garmin"));
  const pub = el("div");
  publications.append(pub);
  let pubLoaded = false;
  publications.addEventListener("toggle", () => {
    if (publications.open && !pubLoaded) {
      pubLoaded = true;
      GSignConnect.publications(pub, {
        api,
        connected: data.watch_delivery?.connected,
        onChange: () => load(),
        onError: showError,
        onNotice: (message) => tg?.showAlert?.(message),
      });
    }
  });
  root.append(publications);
  root.append(history);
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
function openActivity(a, detailPath, readOnly = false) {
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
  const summary = el("div", "activity-summary");
  for (const [name, value] of [
    ["Время", hours(a.seconds)],
    ["Дистанция", fmt(a.meters / 1000, 2) + " км"],
    ["Средняя ЧСС", fmt(a.average_hr) + " уд/мин"],
    ["Максимальная ЧСС", fmt(a.max_hr) + " уд/мин"],
  ])
    summary.append(row(name, "", value));
  dialog.append(GSignSocial.badge(a.type), summary);
  if (!data.status.demo && /^\d+$/.test(a.id)) {
    const original = el(
      "a",
      "button-link",
      "Открыть запись и фото в Garmin Connect ↗",
    );
    original.href = "https://connect.garmin.com/modern/activity/" + a.id;
    original.target = "_blank";
    original.rel = "noopener noreferrer";
    dialog.append(original);
  }

  if (!readOnly) {
    const feedback = el("form", "feedback-form"),
      comment = labelInput(
        feedback,
        "Как прошла тренировка? Комментарий увидят ваши тренеры",
        "feedback-comment",
        "textarea",
      ),
      rating = el("fieldset", "effort-rating"),
      save = el("button", "primary", "Сохранить отзыв");
    let selectedEffort = 5;
    rating.append(el("legend", "", "Нагрузка · от лёгкой до максимальной"));
    const choices = el("div", "effort-choices");
    function selectEffort(value) {
      selectedEffort = value;
      choices.querySelectorAll("button").forEach((b, i) => b.setAttribute("aria-pressed", String(i + 1 === value)));
    }
    for (let n = 1; n <= 10; n++) {
      const b = el("button", "effort-choice", String(n));
      b.type = "button";
      b.setAttribute("aria-label", "Нагрузка " + n + " из 10");
      b.style.setProperty("--effort-hue", String(220 - (n - 1) * 220 / 9));
      b.addEventListener("click", () => selectEffort(n));
      choices.append(b);
    }
    rating.append(choices);
    feedback.append(rating);
    selectEffort(5);
    comment.maxLength = 2000;
    save.type = "submit";
    feedback.append(save);
    dialog.append(feedback);
    save.disabled = true;
    api("feedback")
      .then((items) => {
        const f = items.find((f) => f.activity_id === a.id);
        if (f) {
          comment.value = f.comment;
          selectEffort(f.effort);
        }
        save.disabled = false;
      })
      .catch((e) => {
        showError(e.message);
      });
    feedback.addEventListener("submit", (e) => {
      e.preventDefault();
      guarded(save, async () => {
        await api(
          "activities/" + encodeURIComponent(a.id) + "/feedback",
          "PUT",
          {
            activity_id: a.id,
            comment: comment.value,
            effort: selectedEffort,
          },
        );
        save.textContent = "Отзыв сохранён";
      });
    });
  }
  const graph = el("div");
  dialog.append(graph);
  const feedbackForm = dialog.querySelector(".feedback-form");
  if (feedbackForm) dialog.append(feedbackForm);
  document.body.append(dialog);
  dialog.addEventListener("close", () => {
    disposeCharts(dialog);
    dialog.remove();
  });
  dialog.showModal();
  mountDetail(
    graph,
    detailPath || "activities/" + a.id + "/detail",
    detailPath || "activity:" + a.id,
  );
}
function historyPanel(root) {
  const controls = el("div", "section-title"),
    range = el("select"),
    rows = el("div"),
    pager = el("div", "pager");
  for (const n of [30, 90, "all"]) {
    const o = el(
      "option",
      "",
      n === "all" ? "Вся загруженная история" : `За ${n} дней`,
    );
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
      const item = row(
        a.name || a.type,
        a.date + " · ЧСС " + fmt(a.average_hr) + " уд/мин",
        right,
      );
      item.classList.add(
        "activity-history-row",
        "history-" + GSignSocial.sport(a.type),
      );
      item.firstElementChild.prepend(GSignSocial.badge(a.type));
      rows.append(item);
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
    historyState.days = range.value === "all" ? "all" : Number(range.value);
    historyState.page = 0;
    fetchHistory();
  });
  if (historyState.items) draw();
  else fetchHistory();
}

function openMetric(title, fetchDetail) {
  const d = el("dialog", "detail-dialog"),
    content = el("div");
  d.append(
    el("h2", "", title),
    button("Закрыть", () => d.close()),
    content,
  );
  content.append(el("p", "status loading", "Загрузка измерений…"));
  d.addEventListener("close", () => {
    disposeCharts(d);
    d.remove();
  });
  document.body.append(d);
  d.showModal();
  fetchDetail()
    .then((detail) => {
      if (content.isConnected)
        content.replaceChildren(
          GSignCharts.create(detail, { timezone: data.settings.timezone }),
        );
    })
    .catch((e) => {
      if (content.isConnected)
        content.replaceChildren(el("p", "error", e.message));
    });
}
function profile(root) {
  GSignSocial.profile(root, {
    api,
    settings: () => switchTab("settings"),
    fmt,
    hours,
    error: showError,
  });
}
function coaching(root) {
  GSignCoaching.mount(root, {
    api,
    today: data.today_date,
    timezone: data.settings.timezone,
    delivery: data.watch_delivery,
    error: showError,
    change: load,
    activity: openActivity,
    workouts: () => switchTab("workouts"),
  });
}
function settings(root) {
  root.classList.add("settings-page");
  root.append(button("← Профиль", () => switchTab("profile")));
  const mode = card("Режим аккаунта"),
    toggle = el("input"),
    label = el("label", "check");
  toggle.type = "checkbox";
  toggle.disabled = true;
  label.append(
    toggle,
    document.createTextNode("Я тренер · показывать моих спортсменов"),
  );
  mode.append(
    label,
    el(
      "p",
      "note",
      "Вы можете одновременно быть тренером и заниматься у других тренеров. Переключение меняет вид раздела и не отзывает существующие разрешения.",
    ),
  );
  root.append(mode);
  api("coaching")
    .then((x) => {
      toggle.checked = x.profile.trainer;
      toggle.disabled = false;
    })
    .catch((e) => showError(e.message));
  toggle.addEventListener("change", () =>
    guarded(toggle, async () => {
      try {
        await api("profile/mode", "PUT", { trainer: toggle.checked });
      } catch (e) {
        toggle.checked = !toggle.checked;
        throw e;
      }
    }),
  );
  const consent = card("Вход на сайте Garmin");
  const official = el(
    "a",
    "button-link",
    "Открыть официальный Garmin Connect ↗",
  );
  official.href = "https://connect.garmin.com/app/settings/personalApiToken";
  official.target = "_blank";
  official.rel = "noopener noreferrer";
  consent.append(
    el(
      "p",
      "note",
      "Для текущего Personal API войдите на сайте Garmin и создайте ключ. Вход с автоматическим возвратом требует доступа приложения к Garmin Developer Program. После его получения можно будет подключать Garmin без ввода пароля здесь.",
    ),
    official,
  );
  root.append(consent);

  const history = card("Загрузить старую историю"),
    hf = el("form"),
    from = labelInput(
      hf,
      "С какой даты вы пользуетесь Garmin?",
      "history-start",
      "date",
    );
  from.min = "2000-01-01";
  from.max = data.today_date;
  from.required = true;
  const backfill = el("button", "primary", "Загрузить историю с этой даты");
  backfill.type = "submit";
  backfill.disabled =
    data.status.demo || data.status.running || !data.status.connected;
  hf.append(backfill);
  history.append(
    el(
      "p",
      "note",
      "Для статистики за всё время выберите дату начала использования Garmin. Загрузка идёт по месяцам и может занять несколько синхронизаций. При лимите Garmin прогресс сохраняется; следующее обновление продолжит загрузку.",
    ),
    hf,
  );
  hf.addEventListener("submit", (e) => {
    e.preventDefault();
    guarded(backfill, async () => {
      await api("history", "POST", { start_date: from.value });
      await load();
    });
  });
  root.append(history);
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
  GSignConnect.settings(root, {
    status: data.watch_delivery,
    api,
    load,
    onError: showError,
    demo: data.status.demo,
  });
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
  $("#period").hidden = tab !== "sleep";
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
  document.querySelectorAll(".fab-wrap").forEach((n) => n.remove());
  const view = el("div", "page-view page-" + tab);
  content.replaceChildren(view);
  ({ overview, sleep: sleepPage, workouts, coaching, profile, settings })[tab](
    view,
  );
  content.classList.remove("tab-enter");
  void content.offsetWidth;
  content.classList.add("tab-enter");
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
  $("#sync").classList.toggle("is-syncing", s.running);
  $("#sync").setAttribute("aria-busy", String(s.running));
  $("#sync").textContent = s.running ? "↻ Синхронизация…" : "↻ Обновить";
  $("#status").classList.toggle("loading", s.running);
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
      (tab === "settings" ||
        tab === "coaching" ||
        (tab === "workouts" && GSignPlanner.isEditing()))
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
