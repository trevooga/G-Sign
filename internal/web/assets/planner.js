(function (scope) {
  "use strict";
  const state = { draft: null, page: 0, showPast: false, selected: null };
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const step = () => ({
    kind: "active",
    name: "",
    duration: { type: "time", value: 300 },
    target: { type: "open" },
    repeat: { type: "count", value: 5 },
    notes: "",
    equipment: "none",
  });
  const repeat = () => ({
    ...step(),
    kind: "repeat",
    name: "Повторить интервалы",
    steps: [
      step(),
      { ...step(), kind: "recovery", duration: { type: "time", value: 120 } },
    ],
  });
  const kinds = {
    warmup: "Разминка",
    active: "Работа",
    interval: "Интервал",
    recovery: "Восстановление",
    rest: "Отдых",
    cooldown: "Заминка",
    repeat: "Блок повторений",
  };
  const sports = {
    running: "Бег",
    cycling: "Велосипед",
    swimming: "Плавание",
    training: "Силовая",
    walking: "Ходьба",
    generic: "Другая",
  };
  const criteria = {
    time: "По времени",
    distance: "По расстоянию",
    lap: "До нажатия LAP",
    calories: "По калориям",
    hr_below: "Пока ЧСС не опустится ниже",
    hr_above: "Пока ЧСС не поднимется выше",
    power_below: "Пока мощность не опустится ниже",
    power_above: "Пока мощность не поднимется выше",
    reps: "Количество повторений",
  };
  const targets = {
    open: "Без цели",
    hr_zone: "Зона ЧСС",
    hr_bpm: "Диапазон ЧСС",
    hr_percent: "% максимальной ЧСС",
    pace: "Темп бега",
    speed: "Скорость",
    cadence: "Каденс",
    power_watts: "Мощность, Вт",
    power_zone: "Зона мощности",
    power_percent: "% FTP",
    swim_stroke: "Стиль плавания",
  };
  const units = {
    time: "мин",
    distance: "м",
    calories: "ккал",
    hr_below: "уд/мин",
    hr_above: "уд/мин",
    power_below: "Вт",
    power_above: "Вт",
    reps: "раз",
    count: "раз",
  };
  const names = {
    freestyle: "Кроль",
    backstroke: "На спине",
    breaststroke: "Брасс",
    butterfly: "Баттерфляй",
    drill: "Упражнение",
    mixed: "Смешанный",
    im: "Комплекс",
  };
  const pace = (v) =>
    `${Math.floor(v / 60)}:${String(Math.round(v % 60)).padStart(2, "0")}`;
  function parsePace(s) {
    const m = /^(\d{1,2}):([0-5]\d)$/.exec(s.trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
  }
  function durationText(c) {
    return c.type === "lap"
      ? "До LAP"
      : `${c.type === "time" ? +(c.value / 60).toFixed(2) : c.value} ${units[c.type] || ""}${c.type === "hr_below" || c.type === "power_below" ? " ↓" : ""}${c.type === "hr_above" || c.type === "power_above" ? " ↑" : ""}`;
  }
  function targetText(t = { type: "open" }) {
    if (t.type === "open" || !t.type) return "Без цели";
    if (t.type.endsWith("_zone")) return `${targets[t.type]} ${t.zone}`;
    if (t.type === "swim_stroke")
      return Object.values(names)[t.zone] || "Плавание";
    if (t.type === "pace") return `${pace(t.low)}–${pace(t.high)} мин/км`;
    return `${targets[t.type]}: ${t.low}–${t.high}`;
  }
  function count(steps) {
    return (steps || []).reduce(
      (n, s) => n + 1 + (s.kind === "repeat" ? count(s.steps) : 0),
      0,
    );
  }
  function estimate(steps) {
    let total = 0;
    for (const s of steps || []) {
      if (s.kind === "repeat") {
        if (s.repeat.type !== "count") return null;
        const t = estimate(s.steps);
        if (t == null) return null;
        total += t * s.repeat.value;
      } else {
        if (s.duration.type !== "time") return null;
        total += s.duration.value;
      }
    }
    return total;
  }
  function mount(root, options) {
    const E = (tag, cls, text) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text !== undefined) e.textContent = text;
      return e;
    };
    const btn = (text, fn, cls = "") => {
      const b = E("button", cls, text);
      b.type = "button";
      b.addEventListener("click", fn);
      return b;
    };
    const field = (parent, label, input) => {
      const l = E("label", "field-label");
      l.append(E("span", "", label), input);
      parent.append(l);
      return input;
    };
    const text = (value, onChange, type = "text") => {
      const i = E("input");
      i.type = type;
      i.value = value ?? "";
      i.addEventListener("input", () =>
        onChange(type === "number" ? Number(i.value) || 0 : i.value),
      );
      return i;
    };
    const select = (value, values, onChange) => {
      const s = E("select");
      for (const [v, label] of Object.entries(values)) {
        const o = E("option", "", label);
        o.value = v;
        o.selected = String(value) === v;
        s.append(o);
      }
      s.addEventListener("change", () => onChange(s.value));
      return s;
    };
    const editor = E("div", "planner-editor"),
      list = E("div", "planner-list");
    root.append(editor, list);
    function newPlan() {
      return {
        date: options.today,
        time: "",
        title: "",
        minutes: 0,
        notes: "",
        workout: {
          sport: "running",
          pool_length: 0,
          steps: [
            {
              ...step(),
              kind: "warmup",
              duration: { type: "time", value: 600 },
            },
            repeat(),
            {
              ...step(),
              kind: "cooldown",
              duration: { type: "time", value: 300 },
            },
          ],
        },
      };
    }
    function drawEditor() {
      editor.querySelectorAll(".forecast-card").forEach(n=>n.dispose?.());
 editor.replaceChildren();
      if (!state.draft) {
        editor.append(
          btn(
            "＋ Создать тренировку",
            () => {
              state.draft = newPlan();
              drawEditor();
            },
            "primary",
          ),
        );
        return;
      }
      const draft = state.draft,
        form = E("form"),
        header = E("div", "section-title");
      header.append(
        E("h2", "", draft.id ? "Редактировать тренировку" : "Новая тренировка"),
        btn("Закрыть", () => {
          if (window.confirm("Закрыть редактор без сохранения?")) {
            state.draft = null;
            drawEditor();
          }
        }),
      );
      form.append(header);
      const top = E("div", "form-grid");
      const title = field(
        top,
        "Название",
        text(draft.title, (v) => (draft.title = v)),
      );
      title.required = true;
      title.maxLength = 120;
      field(
        top,
        "Дата",
        text(draft.date, (v) => (draft.date = v), "date"),
      ).required = true;
      field(
        top,
        "Время (необязательно)",
        text(draft.time, (v) => (draft.time = v), "time"),
      );
      field(
        top,
        "Вид спорта",
        select(draft.workout.sport, sports, (v) => {
          draft.workout.sport = v;
          drawEditor();
        }),
      );
      if (draft.workout.sport === "swimming") {
        const pool = field(
          top,
          "Длина бассейна, м",
          text(
            draft.workout.pool_length || 25,
            (v) => (draft.workout.pool_length = v),
            "number",
          ),
        );
        pool.min = 1;
        pool.max = 150;
      }
      const minutes = field(
        top,
        "Ожидаемая длительность, мин (необязательно)",
        text(draft.minutes || "", (v) => (draft.minutes = v), "number"),
      );
      minutes.min = 0;
      minutes.max = 1440;
      form.append(top);
      const templates = E("div", "form-actions");
      templates.append(
        E("span", "note", "Примеры:"),
        btn("200 м легко / 400 м быстро", () => {
          draft.workout.sport = "running";
          draft.title = draft.title || "Интервалы 200 / 400";
          draft.workout.steps = [
            {
              ...step(),
              kind: "warmup",
              duration: { type: "time", value: 600 },
            },
            {
              ...repeat(),
              repeat: { type: "count", value: 6 },
              steps: [
                {
                  ...step(),
                  name: "Легко",
                  duration: { type: "distance", value: 200 },
                  target: { type: "hr_zone", zone: 2 },
                },
                {
                  ...step(),
                  kind: "interval",
                  name: "Ускорение",
                  duration: { type: "distance", value: 400 },
                  target: { type: "pace", low: 240, high: 270 },
                },
              ],
            },
            {
              ...step(),
              kind: "cooldown",
              duration: { type: "time", value: 600 },
            },
          ];
          drawEditor();
        }),
        btn("Ровный бег в зоне 2", () => {
          draft.workout.sport = "running";
          draft.workout.steps = [
            {
              ...step(),
              duration: { type: "time", value: 2400 },
              target: { type: "hr_zone", zone: 2 },
            },
          ];
          drawEditor();
        }),
      );
      form.append(templates);
      let estimateView=null;
      const routeRoot=E("div"), boxes=new Map();
      form.append(routeRoot);
      const quick=E("div","phase-quick-add");
      for(const kind of ["warmup","active","recovery","cooldown"]){const b=btn("＋ "+kinds[kind],()=>{const s={...step(),kind};if(kind==="warmup"||kind==="cooldown")s.duration.value=600;draft.workout.steps.push(s);state.selected=s;drawSteps();boxes.get(s)?.scrollIntoView({block:"nearest",behavior:"smooth"});});b.dataset.kind=kind;quick.append(b);}
      quick.append(btn("↻ Повторить группу",()=>{const s=repeat();draft.workout.steps.push(s);state.selected=s;drawSteps();}));form.append(quick);
      const stepRoot = E("div", "steps-list"),
        summary = E("p", "note");
      form.append(stepRoot, summary);
      function summaryUpdate() {
        const seconds = estimate(draft.workout.steps);
        summary.textContent = `Этапов: ${count(draft.workout.steps)} / 100${seconds == null ? " · длительность зависит от расстояния или условий" : ` · по времени ${Math.round(seconds / 60)} мин`}`;
        routeRoot.replaceChildren(GSignRoute.create(draft.workout,{durationText,targetText,selected:state.selected,onSelect:s=>{state.selected=s;const selected=boxes.get(s);for(const box of boxes.values())box.open=box===selected||box.contains(selected);selected?.scrollIntoView({block:"nearest",behavior:"smooth"});}}));
        estimateView?.refresh(clone(draft));
      }
      function criterionFields(parent, c, isRepeat) {
        const choices = isRepeat
          ? {
              count: "Количество кругов",
              time: "Повторять до времени",
              distance: "Повторять до расстояния",
              calories: "Повторять до калорий",
              hr_below: "Повторять до снижения ЧСС",
              hr_above: "Повторять до повышения ЧСС",
              power_below: "Повторять до снижения мощности",
              power_above: "Повторять до повышения мощности",
            }
          : criteria;
        field(
          parent,
          isRepeat ? "Условие блока" : "Когда закончить этап?",
          select(c.type, choices, (v) => {
            c.type = v;
            c.value =
              v === "count"
                ? 5
                : v === "time"
                  ? 300
                  : v === "distance"
                    ? 400
                    : v.startsWith("hr_")
                      ? 140
                      : v.startsWith("power_")
                        ? 200
                        : v === "calories"
                          ? 100
                          : 10;
            drawSteps();
          }),
        );
        if (c.type !== "lap") {
          const input = field(
            parent,
            units[c.type] || "Значение",
            text(
              c.type === "time" ? +(c.value / 60).toFixed(4) : c.value,
              (v) => {
                c.value = c.type === "time" ? v * 60 : v;
                summaryUpdate();
              },
              "number",
            ),
          );
          input.step = c.type === "time" ? "any" : "1";
          input.min = c.type === "time" ? 0.016 : 1;
          input.required = true;
        }
      }
      function targetFields(parent, s) {
        const t = s.target || { type: "open" };
        s.target = t;
        let choices = { ...targets };
        if (draft.workout.sport !== "swimming") delete choices.swim_stroke;
        field(
          parent,
          "Что удерживать?",
          select(t.type || "open", choices, (v) => {
            s.target = {
              type: v,
              zone: 2,
              low:
                v === "pace"
                  ? 300
                  : v === "hr_bpm"
                    ? 130
                    : v === "speed"
                      ? 9
                      : 50,
              high:
                v === "pace"
                  ? 360
                  : v === "hr_bpm"
                    ? 150
                    : v === "speed"
                      ? 12
                      : 80,
            };
            drawSteps();
          }),
        );
        if (t.type.endsWith("_zone")) {
          const values = {};
          for (let n = 1; n <= (t.type === "hr_zone" ? 5 : 7); n++)
            values[n] = "Зона " + n;
          field(
            parent,
            "Зона",
            select(t.zone || 2, values, (v) => (t.zone = Number(v))),
          );
        } else if (t.type === "swim_stroke") {
          field(
            parent,
            "Стиль",
            select(
              t.zone || 0,
              Object.fromEntries(Object.values(names).map((v, i) => [i, v])),
              (v) => (t.zone = Number(v)),
            ),
          );
        } else if (t.type && t.type !== "open") {
          const unit =
            t.type === "pace"
              ? "мин/км"
              : t.type === "speed"
                ? "км/ч"
                : t.type === "hr_bpm"
                  ? "уд/мин"
                  : t.type.includes("percent")
                    ? "%"
                    : t.type === "power_watts"
                      ? "Вт"
                      : "1/мин";
          for (const [prop, label] of [
            ["low", "От"],
            ["high", "До"],
          ]) {
            const input = field(
              parent,
              `${label}, ${unit}`,
              text(
                t.type === "pace" ? pace(t[prop]) : t[prop],
                (v) => {
                  t[prop] = t.type === "pace" ? parsePace(v) : v;
                },
                t.type === "pace" ? "text" : "number",
              ),
            );
            input.required = true;
            if (t.type === "pace") {
              input.placeholder = "05:30";
              input.pattern = "[0-9]{1,2}:[0-5][0-9]";
            } else {
              input.min = 0.1;
              input.step = "any";
            }
          }
        }
      }
      function drawSteps() {
        stepRoot.replaceChildren();boxes.clear();
        const contains=(ss,s)=>ss.some(x=>x===s||(x.steps&&contains(x.steps,s)));
        if(!contains(draft.workout.steps,state.selected))state.selected=draft.workout.steps[0]||null;
        renderArray(draft.workout.steps, stepRoot, 0);
        summaryUpdate();
      }
      function renderArray(steps, parent, depth) {
        steps.forEach((s, index) => {
          const box = E("details", "workout-step"),
            head = E("summary", "step-heading");
          boxes.set(s,box);box.dataset.kind=s.kind;box.open=state.selected===s;
          box.addEventListener("toggle",()=>{if(box.open&&state.selected!==s){state.selected=s;summaryUpdate();}});
          head.append(
            E(
              "strong",
              "",
              s.kind === "repeat"
                ? "↻ Блок повторений"
                : `${index + 1}. ${kinds[s.kind] || "Шаг"}`,
            ),
          );
          const hint=E("small","muted",s.kind==="repeat"?"↻ "+durationText(s.repeat):durationText(s.duration)+" · "+targetText(s.target));head.append(hint);
          const actions = E("div", "step-actions");
          const move = (offset) => {
            [steps[index], steps[index + offset]] = [
              steps[index + offset],
              steps[index],
            ];
            drawSteps();
          };
          const up = btn("↑", () => move(-1)),
            down = btn("↓", () => move(1));
          up.disabled = index === 0;
          down.disabled = index === steps.length - 1;
          up.setAttribute("aria-label", "Переместить шаг вверх");
          down.setAttribute("aria-label", "Переместить шаг вниз");
          actions.append(
            up,
            down,
            btn("Копия", () => {
              steps.splice(index + 1, 0, clone(s));
              drawSteps();
            }),
            btn(
              "×",
              () => {
                steps.splice(index, 1);
                drawSteps();
              },
              "danger",
            ),
          );
          head.append(actions);
          box.append(head);
          const fields = E("div", "step-fields");
          field(
            fields,
            "Тип",
            select(
              s.kind,
              depth < 4
                ? kinds
                : Object.fromEntries(
                    Object.entries(kinds).filter(([k]) => k !== "repeat"),
                  ),
              (v) => {
                if (v === "repeat" && s.kind !== "repeat") {
                  s.steps = [{ ...clone(s), kind: "active" }];
                  s.repeat = { type: "count", value: 5 };
                } else if (v !== "repeat") {
                  delete s.steps;
                  s.duration = s.duration || { type: "time", value: 300 };
                  s.target = s.target || { type: "open" };
                }
                s.kind = v;
                drawSteps();
              },
            ),
          );
          const name = field(
            fields,
            "Название шага",
            text(s.name, (v) => (s.name = v)),
          );
          name.maxLength = 80;
          if (s.kind === "repeat") criterionFields(fields, s.repeat, true);
          else {
            criterionFields(fields, s.duration, false);
            targetFields(fields, s);
          }
          box.append(fields);
          const note = E("textarea");
          note.value = s.notes || "";
          note.maxLength = 500;
          note.rows = 2;
          note.addEventListener("input", () => (s.notes = note.value));
          field(box, "Инструкция на шаге", note);
          if (draft.workout.sport === "swimming" && s.kind !== "repeat")
            field(
              box,
              "Оборудование",
              select(
                s.equipment || "none",
                {
                  none: "Без оборудования",
                  swim_fins: "Ласты",
                  swim_kickboard: "Доска",
                  swim_paddles: "Лопатки",
                  swim_pull_buoy: "Колобашка",
                  swim_snorkel: "Трубка",
                },
                (v) => (s.equipment = v),
              ),
            );
          if (s.kind === "repeat") {
            const children = E("div", "repeat-children");
            if (depth < 4) renderArray(s.steps, children, depth + 1);
            else
              children.append(
                E("p", "note", "Достигнута максимальная глубина вложения."),
              );
            box.append(children);
          }
          if(state.selected&&boxes.get(state.selected)&&box.contains(boxes.get(state.selected)))box.open=true;
 parent.append(box);
        });
        const actions = E("div", "form-actions");
        actions.append(
          btn("＋ Шаг", () => {
            steps.push(step());
            drawSteps();
          }),
        );
        if (depth < 4)
          actions.append(
            btn("＋ Повторение", () => {
              steps.push(repeat());
              drawSteps();
            }),
          );
        parent.append(actions);
      }
      drawSteps();
      estimateView=GSignForecast.mount(form,{api:options.api,today:options.today,timezone:options.timezone});
      estimateView.refresh(clone(draft));
      form.addEventListener("input",()=>summaryUpdate());form.addEventListener("change",()=>summaryUpdate());
      const notes = E("textarea");
      notes.value = draft.notes || "";
      notes.maxLength = 2000;
      notes.addEventListener("input", () => (draft.notes = notes.value));
      field(form, "Заметки к тренировке", notes);
      const submit = E(
        "button",
        "primary",
        draft.id ? "Сохранить изменения" : "Сохранить тренировку",
      );
      submit.type = "submit";
      const actions = E("div", "form-actions");
      actions.append(submit);
      form.append(
        actions,
        E(
          "p",
          "note",
          "Поддержка отдельных целей и условий зависит от модели часов. План можно сохранить, экспортировать в FIT или отправить через отдельно подключённый Garmin Connect.",
        ),
      );
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        submit.disabled = true;
        options.onError("");
        try {
          const p = clone(draft);
          if (!p.minutes) {
            const seconds = estimate(p.workout.steps);
            p.minutes =
              seconds == null ? 0 : Math.min(1440, Math.ceil(seconds / 60));
          }
          await options.api(
            "plans" + (p.id ? "/" + p.id : ""),
            p.id ? "PUT" : "POST",
            p,
          );
          state.draft = null;
          await options.onChange();
        } catch (e) {
          options.onError(e.message);
        } finally {
          submit.disabled = false;
        }
      });
      editor.append(form);
    }
    async function completePlan(p){
      const activities=await options.api("activities?days=90"),dialog=E("dialog","completion-dialog");
      dialog.append(E("h2","","План выполнен"),E("p","note","Свяжите план с записью Garmin: её фактическое время поможет оценивать будущие похожие тренировки."));
      const list=E("select");list.setAttribute("aria-label","Выполненная активность Garmin");const empty=E("option","","Без связи с записью");empty.value="";list.append(empty);
      for(const a of activities.filter(a=>a.date<=options.today)){const option=E("option","",`${a.date} · ${a.name||a.type} · ${Math.round(a.seconds/60)} мин`);option.value=a.id;list.append(option);}dialog.append(list);
      const save=btn("Сохранить выполнение",async()=>{save.disabled=true;try{await options.api("plans/"+p.id+"/completion","PUT",{completed:true,activity_id:list.value});dialog.close();dialog.remove();await options.onChange();}catch(e){options.onError(e.message);save.disabled=false;}});
      dialog.append(save,btn("Отмена",()=>{dialog.close();dialog.remove();}));dialog.addEventListener("close",()=>dialog.remove(),{once:true});document.body.append(dialog);dialog.showModal();
    }
    function describeSteps(parent, steps) {
      for (const s of steps || []) {
        const node = E("div", "plan-step-summary");
        node.append(
          E("strong", "", s.name || kinds[s.kind] || "Шаг"),
          E(
            "span",
            "",
            s.kind === "repeat"
              ? `↻ ${durationText(s.repeat)}`
              : `${durationText(s.duration)} · ${targetText(s.target)}`,
          ),
        );
        if (s.notes) node.append(E("small", "muted", s.notes));
        if (s.kind === "repeat") {
          const child = E("div", "repeat-children");
          describeSteps(child, s.steps);
          node.append(child);
        }
        parent.append(node);
      }
    }
    function drawList() {
      list.replaceChildren();
      const head = E("div", "section-title");
      head.append(E("h2", "", "Календарь тренировок"));
      const toggle = E("label", "check"),
        check = E("input");
      check.type = "checkbox";
      check.checked = state.showPast;
      check.addEventListener("change", () => {
        state.showPast = check.checked;
        state.page = 0;
        drawList();
      });
      toggle.append(check, document.createTextNode("Показывать прошлые и выполненные"));
      list.append(head, toggle);
      const plans = (options.plans || [])
        .filter((p) => state.showPast || (!p.completed && p.date >= options.today))
        .sort(
          (a, b) =>
            (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")) ||
            a.id - b.id,
        );
      state.page = Math.max(
        0,
        Math.min(state.page, Math.ceil(plans.length / 10) - 1),
      );
      if (!plans.length)
        list.append(
          E(
            "p",
            "empty",
            "Предстоящих тренировок пока нет. Создайте план с шагами и целями.",
          ),
        );
      for (const p of plans.slice(state.page * 10, state.page * 10 + 10)) {
        const item = E("details", "plan-item"),
          summary = E("summary");
        summary.append(
          E("strong", "", p.title),
          E(
            "span",
            "muted",
            `${p.date}${p.time ? " · " + p.time : ""} · ${p.workout ? sports[p.workout.sport] || p.workout.sport : p.minutes + " мин"}`,
          ),
        );
        item.append(summary);
        if(p.completed)summary.append(E("span","completed-label","✓ Выполнена"));
        if(p.workout)item.append(GSignRoute.create(p.workout,{durationText,targetText}));
        const prediction=E("div");item.append(prediction);let forecastView=null;
        item.addEventListener("toggle",()=>{if(item.open&&!p.completed&&p.date>=options.today){if(!forecastView)forecastView=GSignForecast.mount(prediction,{api:options.api,today:options.today,timezone:options.timezone});forecastView.refresh(p);}});
        if (p.notes) item.append(E("p", "note", p.notes));
        const actions = E("div", "form-actions");
        actions.append(
          btn("Редактировать", () => {
            state.draft = clone(p);
            if (!state.draft.workout)
              state.draft.workout = {
                sport: "running",
                steps: [
                  {
                    ...step(),
                    duration: { type: "time", value: p.minutes * 60 },
                  },
                ],
              };
            drawEditor();
            editor.scrollIntoView({ block: "start" });
          }),
          btn("Дублировать", () => {
            state.draft = clone(p);
            delete state.draft.id;delete state.draft.completed;delete state.draft.completed_activity_id;
            state.draft.date = options.today;
            state.draft.title = p.title + " — копия";
            if (!state.draft.workout)
              state.draft.workout = {
                sport: "running",
                steps: [
                  {
                    ...step(),
                    duration: { type: "time", value: p.minutes * 60 },
                  },
                ],
              };
            drawEditor();
            editor.scrollIntoView({ block: "start" });
          }),
        );
        const addRemoteDelete=()=>{if(actions.querySelector("[data-delete-garmin]"))return;const remove=btn("Удалить из Garmin",async()=>{
          if(!window.confirm("Удалить этот план из библиотеки и календаря Garmin? Локальный план останется. Копия на часах может потребовать ручного удаления."))return;
          try{await options.api("plans/"+p.id+"/garmin","DELETE");await options.onChange();}catch(e){options.onError(e.message);}
        },"danger");remove.dataset.deleteGarmin="1";actions.append(remove);};

        if (p.workout) {
          if (options.delivery?.connected) GSignConnect.delivery(item,p,{...options,onPublished:()=>{options.published[p.id]=true;addRemoteDelete();}});
          actions.append(
            btn("Скачать FIT", async () => {
              try {
                await options.onExport(p);
              } catch (e) {
                options.onError(e.message);
              }
            }),
          );
          if (options.onSendFile)
            actions.append(
              btn("FIT в Telegram", async () => {
                try {
                  await options.onSendFile(p);
                } catch (e) {
                  options.onError(e.message);
                }
              }),
            );
        }
        if(options.delivery?.connected&&options.published?.[p.id])addRemoteDelete();
        actions.append(btn(p.completed?"Вернуть в планы":"Отметить выполненной",async()=>{
          try{if(p.completed){await options.api("plans/"+p.id+"/completion","PUT",{completed:false,activity_id:""});await options.onChange();return;}await completePlan(p);}catch(e){options.onError(e.message);}
        }));
        actions.append(
          btn(
            "Удалить план G-Sign",
            async () => {
              if (!window.confirm(options.published?.[p.id]?"Удалить только план G-Sign? Его публикация останется в Garmin. Удаление Garmin доступно в разделе «Публикации Garmin».":"Удалить этот план из G-Sign?"))
                return;
              try {
                await options.api("plans/" + p.id, "DELETE");
                await options.onChange();
              } catch (e) {
                options.onError(e.message);
              }
            },
            "danger",
          ),
        );
        item.append(actions);
        list.append(item);
      }
      if (plans.length > 10) {
        const pager = E("div", "pager"),
          prev = btn("← Назад", () => {
            state.page--;
            drawList();
          }),
          next = btn("Вперёд →", () => {
            state.page++;
            drawList();
          });
        prev.disabled = state.page === 0;
        next.disabled = (state.page + 1) * 10 >= plans.length;
        pager.append(
          prev,
          E("span", "", `${state.page + 1} / ${Math.ceil(plans.length / 10)}`),
          next,
        );
        list.append(pager);
      }
      list.append(
        E(
          "p",
          "note",
          options.delivery?.connected ? "Garmin Connect подключён. Откройте план и нажмите «Выбрать часы». Удаление плана здесь не удаляет опубликованную тренировку из Garmin." : "Для отправки на часы подключите аккаунт Garmin Connect в Настройках → Отправка тренировок. Personal API Key используется для чтения показателей.",
        ),
      );
    }
    drawEditor();
    drawList();
  }
  scope.GSignPlanner = { mount, isEditing: () => !!state.draft };
})(window);
