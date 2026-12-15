/* Shared profile, calendar and sport presentation. No provider-specific DTOs. */
(function (scope) {
  "use strict";
  const E = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const B = (text, action, cls = "") => {
    const b = E("button", cls, text);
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
  };
  const sports = {
    running: ["Бег", "🏃"],
    cycling: ["Велосипед", "🚴"],
    swimming: ["Плавание", "🏊"],
    training: ["Силовая", "🏋️"],
    walking: ["Ходьба", "🚶"],
    generic: ["Другой спорт", "◇"],
  };
  function sport(type = "") {
    type = type.toLowerCase();
    if (type.includes("running")) return "running";
    if (type.includes("cycling") || type.includes("biking")) return "cycling";
    if (type.includes("swimming")) return "swimming";
    if (type.includes("walking") || type.includes("hiking")) return "walking";
    if (type.includes("strength") || type.includes("training"))
      return "training";
    return "generic";
  }
  function badge(type, kind) {
    const key = sport(type),
      v = sports[key];
    return E(
      "span",
      "sport-badge sport-" + key + (kind === "race" ? " race-badge" : ""),
      (kind === "race" ? "🏅 " : v[1] + " ") + v[0],
    );
  }
  function identity(p) {
    const box = E("div", "identity"),
      avatar = E(
        "div",
        "avatar",
        (p?.name || p?.username || "G").slice(0, 1).toUpperCase(),
      );
    if (p?.avatar) {
      const img = E("img");
      img.src = p.avatar;
      img.alt = "Аватар " + (p.username || p.name || "");
      img.referrerPolicy = "no-referrer";
      img.addEventListener("error", () => img.remove());
      avatar.append(img);
    }
    box.append(
      avatar,
      E(
        "strong",
        "",
        p?.username ? "@" + p.username : p?.name || "Участник Telegram",
      ),
    );
    return box;
  }
  function fab(root, items) {
    const wrap = E("div", "fab-wrap"),
      menu = E("div", "fab-menu"),
      b = B(
        "+",
        () => {
          menu.hidden = !menu.hidden;
          b.setAttribute("aria-expanded", String(!menu.hidden));
          wrap.classList.toggle("is-open", !menu.hidden);
        },
        "fab",
      );
    b.replaceChildren(E("span", "fab-symbol"));
    b.setAttribute("aria-label", "Добавить");
    b.setAttribute("aria-expanded", "false");
    menu.hidden = true;
    for (const [name, fn] of items)
      menu.append(
        B(name, () => {
          menu.hidden = true;
          b.setAttribute("aria-expanded", "false");
          wrap.classList.remove("is-open");
          fn();
        }),
      );
    wrap.append(menu, b);
    document.querySelectorAll(".fab-wrap").forEach((n) => n.remove());
    if (root.isConnected) document.body.append(wrap);
  }
  function notice(root, text) {
    root.replaceChildren(E("p", "status loading", text));
  }
  async function profile(root, o) {
    notice(root, "Загружаем профиль…");
    try {
      const result = await o.api("profile");
      if (!root.isConnected) return;
      root.replaceChildren();
      const head = E("div", "profile-heading"),
        gear = B("⚙", o.settings, "gear");
      gear.setAttribute("aria-label", "Настройки");
      head.append(identity(result.profile), gear);
      root.append(head, E("p", "profile-id", "Ваш ID · " + result.profile.id));
      root.append(
        B("Скопировать ID", async () => {
          try {
            await navigator.clipboard.writeText(result.profile.id);
          } catch {
            const d = E("dialog");
            d.append(
              E("p", "", result.profile.id),
              B("Закрыть", () => d.close()),
            );
            d.addEventListener("close", () => d.remove());
            document.body.append(d);
            d.showModal();
          }
        }),
      );
      const grid = E("div", "grid section-gap");
      const stat = (label, value, hint) => {
        const c = E("article", "card metric");
        c.append(
          E("span", "label", label),
          E("strong", "value", value),
          E("span", "hint", hint),
        );
        return c;
      };
      grid.append(
        stat("Всего шагов", o.fmt(result.steps), ""),
        stat(
          "Пройдено пешком",
          o.fmt(result.walking_meters / 1000, 1) + " км",
          "Записанные ходьба и походы",
        ),
        stat("Тренировок", o.fmt(result.activities), ""),
        stat(
          "Самая длинная",
          result.longest.seconds ? o.hours(result.longest.seconds) : "—",
          result.longest.name || "Пока нет записей",
        ),
      );
      root.append(grid);
      const heat = E("article", "card section-gap"),
        head2 = E("div", "section-title"),
        years = E("select");
      years.setAttribute("aria-label", "Год активности");
      for (let y = new Date().getFullYear(); y >= 2000; y--) {
        const item = E("option", "", y);
        item.value = y;
        years.append(item);
      }
      head2.append(E("h2", "", "Шаг за шагом"), years);
      heat.append(head2);
      const view = E("div", "heatmap-viewport"),
        tooltip = E("div", "heatmap-tooltip"),
        ns = "http://www.w3.org/2000/svg",
        cells = document.createElementNS(ns, "svg"),
        controls = E("div", "heatmap-controls");
      cells.classList.add("heatmap-fit");
      cells.setAttribute("aria-label", "Календарь шагов");
      cells.setAttribute("preserveAspectRatio", "none");
      tooltip.setAttribute("role", "tooltip");
      tooltip.hidden = true;
      view.append(cells, tooltip);
      heat.append(view, controls);
      root.append(heat);
      let zoom = 1,
        pan = { x: 0, y: 0 },
        pinch = null;
      const pointers = new Map();
      function transform() {
        cells.style.transform = `translate(${pan.x}px,${pan.y}px) scale(${zoom})`;
      }
      function scale(value) {
        zoom = Math.max(1, Math.min(5, value));
        if (zoom === 1) pan = { x: 0, y: 0 };
        tooltip.hidden = true;
        transform();
      }
      for (const [icon, label, action] of [
        ["+", "Приблизить календарь", () => scale(zoom * 1.5)],
        ["−", "Отдалить календарь", () => scale(zoom / 1.5)],
        ["⛶", "Показать весь год", () => scale(1)],
      ]) {
        const b = B(icon, action, "glass-control");
        b.setAttribute("aria-label", label);
        controls.append(b);
      }
      function inspect(e) {
        const target = (
          document.elementFromPoint(e.clientX, e.clientY) || e.target
        ).closest?.("[data-date]");
        if (!target || pointers.size > 1) {
          tooltip.hidden = true;
          return;
        }
        tooltip.textContent = target.dataset.label;
        tooltip.hidden = false;
        const r = view.getBoundingClientRect();
        tooltip.style.left =
          Math.max(4, Math.min(r.width - 180, e.clientX - r.left - 80)) + "px";
        tooltip.style.top = Math.max(0, e.clientY - r.top - 48) + "px";
      }
      view.addEventListener("pointerdown", (e) => {
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        view.setPointerCapture?.(e.pointerId);
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()];
          pinch = {
            distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
            zoom,
            pan: { ...pan },
            x: (a.x + b.x) / 2,
            y: (a.y + b.y) / 2,
          };
          tooltip.hidden = true;
        } else inspect(e);
      });
      view.addEventListener("pointermove", (e) => {
        if (pointers.has(e.pointerId))
          pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pointers.size === 2 && pinch) {
          const [a, b] = [...pointers.values()];
          zoom = Math.max(
            1,
            Math.min(
              5,
              (pinch.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.distance,
            ),
          );
          const r = view.getBoundingClientRect();
          pan = {
            x: Math.max(
              (-r.width * (zoom - 1)) / 2,
              Math.min(
                (r.width * (zoom - 1)) / 2,
                pinch.pan.x + (a.x + b.x) / 2 - pinch.x,
              ),
            ),
            y: Math.max(
              (-r.height * (zoom - 1)) / 2,
              Math.min(
                (r.height * (zoom - 1)) / 2,
                pinch.pan.y + (a.y + b.y) / 2 - pinch.y,
              ),
            ),
          };
          transform();
        } else inspect(e);
      });
      for (const event of ["pointerup", "pointercancel"])
        view.addEventListener(event, (e) => {
          pointers.delete(e.pointerId);
          pinch = null;
          tooltip.hidden = true;
        });
      view.addEventListener("pointerleave", () => (tooltip.hidden = true));
      function draw(ds, year) {
        scale(1);
        cells.replaceChildren();
        const start = new Date(Date.UTC(year, 0, 1)),
          end = new Date(Date.UTC(year + 1, 0, 1)),
          offset = (start.getUTCDay() + 6) % 7,
          total = (end - start) / 86400000,
          columns = Math.ceil((total + offset) / 7),
          width = columns * 14;
        cells.setAttribute("viewBox", `0 0 ${width} 112`);
        const map = new Map(ds.map((d) => [d.date, d.steps]));
        for (let i = 0; i < total; i++) {
          const day = new Date(start);
          day.setUTCDate(day.getUTCDate() + i);
          const date = day.toISOString().slice(0, 10),
            steps = map.get(date),
            level =
              steps == null
                ? 0
                : steps === 0
                  ? 1
                  : steps < 5000
                    ? 2
                    : steps < 10000
                      ? 3
                      : steps < 20000
                        ? 4
                        : 5,
            index = i + offset,
            x = Math.floor(index / 7) * 14,
            y = (index % 7) * 14 + 14,
            label =
              date +
              " · " +
              (steps == null ? "нет данных" : o.fmt(steps) + " шагов"),
            r = document.createElementNS(ns, "rect");
          r.setAttribute("x", x);
          r.setAttribute("y", y);
          r.setAttribute("width", 11);
          r.setAttribute("height", 11);
          r.setAttribute("rx", 2);
          r.setAttribute("class", "heat-" + level);
          r.dataset.date = date;
          r.dataset.label = label;
          const title = document.createElementNS(ns, "title");
          title.textContent = label;
          r.append(title);
          cells.append(r);
          if (day.getUTCDate() === 1) {
            const text = document.createElementNS(ns, "text");
            text.setAttribute("x", x);
            text.setAttribute("y", 9);
            text.textContent = new Intl.DateTimeFormat("ru-RU", {
              month: "short",
              timeZone: "UTC",
            })
              .format(day)
              .replace(".", "");
            cells.append(text);
          }
        }
      }
      draw(result.days, result.year);
      years.addEventListener("change", async () => {
        years.disabled = true;
        try {
          const next = await o.api("profile?year=" + years.value);
          if (heat.isConnected) draw(next.days, next.year);
        } catch (e) {
          o.error(e.message);
        } finally {
          years.disabled = false;
        }
      });
    } catch (e) {
      o.error(e.message);
      root.replaceChildren(
        E("p", "empty", "Не удалось загрузить профиль"),
        B("Повторить", () => profile(root, o)),
      );
    }
  }
  const iso = (d) => d.toISOString().slice(0, 10),
    date = (raw) => new Date(raw + "T12:00:00Z"),
    shift = (d, n) => new Date(d.getTime() + n * 86400000);
  function calendar(root, o) {
    const box = E("article", "card section-gap"),
      head = E("div", "section-title"),
      tabs = E("div", "period"),
      body = E("div"),
      caption = E("strong"),
      monthPicker = E("input", "calendar-month-picker"),
      navigation = E("div", "calendar-navigation");
    let mode = "week",
      anchor = date(o.today),
      version = 0;
    head.append(E("h2", "", "Календарь движения"));
    for (const [key, label] of [
      ["week", "Неделя"],
      ["month", "Месяц"],
    ]) {
      const b = B(label, () => {
        mode = key;
        draw();
      });
      b.dataset.mode = key;
      tabs.append(b);
    }
    monthPicker.type = "month";
    monthPicker.setAttribute("aria-label", "Выбрать месяц");
    monthPicker.hidden = true;
    monthPicker.addEventListener("change", () => {
      if (/^\d{4}-\d{2}$/.test(monthPicker.value)) {
        anchor = date(monthPicker.value + "-01");
        draw();
      }
    });
    navigation.append(
      B("‹", () => move(-1)),
      caption,
      monthPicker,
      B("›", () => move(1)),
      B("Сегодня", () => {
        anchor = date(o.today);
        draw();
      }),
    );
    box.append(head, tabs, navigation, body);
    root.append(box);
    let swipe = null,
      ignoreClickUntil = 0;
    body.addEventListener("pointerdown", (e) => {
      if (e.isPrimary === false) {
        swipe = null;
        return;
      }
      swipe = { id: e.pointerId, x: e.clientX, y: e.clientY };
    });
    body.addEventListener("pointerup", (e) => {
      if (!swipe || swipe.id !== e.pointerId) return;
      const dx = e.clientX - swipe.x,
        dy = e.clientY - swipe.y;
      swipe = null;
      if (Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        ignoreClickUntil = Date.now() + 350;
        move(dx < 0 ? 1 : -1);
      }
    });
    body.addEventListener("pointercancel", () => (swipe = null));
    body.addEventListener(
      "click",
      (e) => {
        if (Date.now() < ignoreClickUntil) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      true,
    );
    body.classList.add("calendar-swipe");
    function move(n) {
      if (mode === "week") anchor = shift(anchor, n * 7);
      else if (mode === "month")
        anchor = new Date(
          Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + n, 1, 12),
        );
      else anchor = new Date(Date.UTC(anchor.getUTCFullYear() + n, 0, 1, 12));
      draw();
    }
    async function draw() {
      const request = ++version;
      tabs
        .querySelectorAll("button")
        .forEach((b) =>
          b.setAttribute("aria-pressed", String(b.dataset.mode === mode)),
        );
      monthPicker.hidden = mode !== "month";
      caption.hidden = mode === "month";
      monthPicker.value = anchor.toISOString().slice(0, 7);
      let from, to;
      const year = anchor.getUTCFullYear(),
        month = anchor.getUTCMonth();
      if (mode === "week") {
        from = shift(anchor, -(anchor.getUTCDay() + 6) % 7);
        to = shift(from, 6);
      } else if (mode === "month") {
        from = new Date(Date.UTC(year, month, 1, 12));
        to = new Date(Date.UTC(year, month + 1, 0, 12));
      } else {
        from = new Date(Date.UTC(year, 0, 1, 12));
        to = new Date(Date.UTC(year, 11, 31, 12));
      }
      caption.textContent =
        mode === "year"
          ? String(year)
          : mode === "month"
            ? new Intl.DateTimeFormat("ru-RU", {
                month: "long",
                year: "numeric",
                timeZone: "UTC",
              }).format(anchor)
            : iso(from) + " — " + iso(to);
      if (!body.children.length) notice(body, "Загружаем календарь…");
      body.setAttribute("aria-busy", "true");
      try {
        const result = await o.api(
          "calendar?from=" + iso(from) + "&to=" + iso(to),
        );
        if (request !== version || !box.isConnected) return;
        body.replaceChildren();
        body.setAttribute("aria-busy", "false");
        const byDate = new Map();
        for (const p of result.plans) {
          const list = byDate.get(p.date) || [];
          list.push({ ...p, eventType: "plan" });
          byDate.set(p.date, list);
        }
        const linked = new Set(
          result.plans
            .filter((p) => p.completed_activity_id)
            .map((p) => p.completed_activity_id),
        );
        for (const a of result.activities) {
          if (linked.has(a.id)) continue;
          const list = byDate.get(a.date) || [];
          list.push({ ...a, eventType: "activity" });
          byDate.set(a.date, list);
        }
        function dayGrid(start, end, compact) {
          const grid = E(
            "div",
            "calendar-grid" + (compact ? " compact-calendar" : ""),
          );
          ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].forEach((t) =>
            grid.append(E("span", "weekday", t)),
          );
          if (mode !== "week")
            for (let n = 0; n < (start.getUTCDay() + 6) % 7; n++)
              grid.append(E("span"));
          for (let d = new Date(start); d <= end; d = shift(d, 1)) {
            const key = iso(d),
              items = byDate.get(key) || [],
              b = B(
                String(d.getUTCDate()),
                () => {
                  if (Date.now() >= ignoreClickUntil) openDay(key, items);
                },
                "calendar-day" +
                  (key === o.today ? " is-today" : "") +
                  (key < o.today ? " is-past" : ""),
              );
            b.setAttribute("aria-label", key + " · событий: " + items.length);
            for (const item of items.slice(0, compact ? 3 : 5)) {
              const marker = badge(item.workout?.sport || item.type, item.kind);
              marker.title = item.title || item.name || "Тренировка";
              if (compact)
                marker.textContent = item.kind === "race" ? "🏅" : "●";
              b.append(marker);
            }
            grid.append(b);
          }
          return grid;
        }
        body.append(dayGrid(from, to, false));
        body.animate?.(
          [
            { opacity: 0, transform: "translateX(10px)" },
            { opacity: 1, transform: "translateX(0)" },
          ],
          { duration: 280, easing: "cubic-bezier(.2,.8,.2,1)" },
        );
      } catch (e) {
        if (request === version)
          body.replaceChildren(
            E("p", "error", e.message),
            B("Повторить", draw),
          );
      }
    }
    function openDay(key, items) {
      const d = E("dialog", "detail-dialog");
      d.append(
        E("h2", "", key),
        B("Закрыть", () => d.close()),
      );
      if (!items.length)
        d.append(E("p", "empty", "В этот день нет тренировок"));
      for (const item of items) {
        const row = E("div", "calendar-event");
        row.append(
          badge(item.workout?.sport || item.type, item.kind),
          E("strong", "", item.title || item.name),
          E(
            "span",
            "note",
            item.eventType === "activity"
              ? "Выполнена"
              : item.completed
                ? "Выполнена"
                : "Запланирована",
          ),
        );
        if (item.eventType === "activity")
          row.append(
            B("Графики", () => {
              d.close();
              o.activity(item);
            }),
          );
        d.append(row);
      }
      d.addEventListener("close", () => d.remove());
      document.body.append(d);
      d.showModal();
    }
    draw();
  }
  scope.GSignSocial = {
    profile,
    calendar,
    identity,
    badge,
    sport,
    sports,
    fab,
  };
})(window);
