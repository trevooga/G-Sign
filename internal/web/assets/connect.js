/* Optional Garmin Connect account and explicit workout delivery. */
(function (scope) {
  "use strict";
  const E = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  function field(form, label, type) {
    const l = E("label", "field-label"),
      i = E("input");
    i.type = type;
    l.append(E("span", "", label), i);
    form.append(l);
    return i;
  }
  function settings(root, o) {
    const box = E("section", "card section-gap"),
      s = o.status || {};
    box.append(
      E("h2", "", "Отправка тренировок"),
      E(
        "p",
        "note",
        "Вход в Garmin Connect для публикации планов и отправки на часы. Неофициальное подключение: изменения Garmin могут потребовать повторного входа. Пароль не сохраняется; сессия хранится зашифрованной.",
      ),
    );
    if (o.demo) {
      box.append(E("p", "note", "В деморежиме вход и отправка отключены."));
      root.append(box);
      return;
    }
    box.append(
      E(
        "p",
        "",
        s.connected
          ? "Garmin Connect подключён"
          : "Аккаунт для отправки не подключён",
      ),
    );
    const form = E("form"),
      email = field(form, "Email Garmin", "email"),
      password = field(form, "Пароль Garmin", "password");
    email.autocomplete = "username";
    email.maxLength = 320;
    password.autocomplete = "current-password";
    password.maxLength = 1024;
    email.required = true;
    password.required = true;
    const submit = E("button", "primary", "Войти в Garmin Connect");
    submit.type = "submit";
    form.append(submit);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      submit.disabled = true;
      submit.textContent = "Входим…";
      const secret = password.value;
      password.value = "";
      try {
        const status = await o.api("connect/login", "POST", {
          email: email.value,
          password: secret,
        });
        await o.load();
      } catch (err) {
        o.onError(err.message);
      } finally {
        submit.disabled = false;
        submit.textContent = "Войти в Garmin Connect";
      }
    });
    const legacy = E("details", "legacy-connect");
    legacy.append(
      E("summary", "", "Альтернативное подключение Garmin Connect"),
      E(
        "p",
        "note",
        "Этот способ передаёт пароль серверу G-Sign для одноразового входа. Для входа только на сайте Garmin нужен официальный OAuth-доступ приложения.",
      ),
      form,
    );
    box.append(legacy);
    const mfa = E("div");
    box.append(mfa);
    function renderMFA(status) {
      mfa.replaceChildren();
      if (!status.pending) return;
      legacy.open = true;
      const f = E("form");
      f.append(
        E(
          "p",
          "banner",
          "Garmin запросил код подтверждения. Введите его ниже в течение 15 минут.",
        ),
      );
      const code = field(f, "Код Garmin", "text");
      code.inputMode = "numeric";
      code.autocomplete = "one-time-code";
      code.pattern = "[0-9]{4,12}";
      code.required = true;
      code.maxLength = 12;
      const b = E("button", "primary", "Подтвердить код");
      b.type = "submit";
      f.append(b);
      f.addEventListener("submit", async (e) => {
        e.preventDefault();
        b.disabled = true;
        const value = code.value;
        code.value = "";
        try {
          await o.api("connect/login", "POST", { code: value });
          await o.load();
        } catch (err) {
          o.onError(err.message);
        } finally {
          b.disabled = false;
        }
      });
      mfa.append(f);
      code.focus();
    }
    renderMFA(s);
    if (s.connected || s.pending) {
      const b = E("button", "danger", "Отключить отправку тренировок");
      b.type = "button";
      b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          await o.api("connect/session", "DELETE");
          await o.load();
        } catch (err) {
          o.onError(err.message);
          b.disabled = false;
        }
      });
      box.append(
        b,
        E(
          "p",
          "note",
          "Удаляется сохранённая сессия G-Sign. История показателей, планы и уже опубликованные тренировки остаются.",
        ),
      );
    }
    root.append(box);
  }
  function delivery(item, p, o) {
    const box = E("div", "connect-delivery"),
      notice = E("p", "note"),
      select = E("select");
    select.setAttribute("aria-label", "Часы для тренировки");
    select.hidden = true;
    const get = E("button", "", "Выбрать часы"),
      send = E("button", "primary", "Сохранить в Garmin и отправить на часы");
    get.type = send.type = "button";
    send.hidden = true;
    get.addEventListener("click", async () => {
      get.disabled = true;
      notice.textContent = "Загружаем устройства…";
      try {
        const devices = await o.api("connect/devices");
        select.replaceChildren();
        for (const d of devices) {
          const opt = E("option", "", d.name);
          opt.value = d.id;
          select.append(opt);
        }
        if (!devices.length) {
          notice.textContent = "В Garmin Connect нет доступных устройств.";
          return;
        }
        select.hidden = false;
        send.hidden = false;
        notice.textContent =
          "План будет добавлен в календарь Garmin на " +
          p.date +
          ". Время суток в календарь Garmin не передаётся.";
      } catch (e) {
        o.onError(e.message);
        notice.textContent = "Не удалось загрузить устройства.";
      } finally {
        get.disabled = false;
      }
    });
    send.addEventListener("click", async () => {
      send.disabled = true;
      get.disabled = true;
      select.disabled = true;
      notice.textContent = "Сохраняем тренировку и ставим в очередь…";
      try {
        const r = await o.api("plans/" + p.id + "/send", "POST", {
          device_id: select.value,
        });
        notice.textContent = r.message;
        o.onPublished?.(r);
      } catch (e) {
        notice.textContent = e.message;
        o.onError(e.message);
      } finally {
        send.disabled = false;
        get.disabled = false;
        select.disabled = false;
      }
    });
    box.append(get, select, send, notice);
    item.append(box);
  }
  async function publications(root, o) {
    const box = E("section", "card section-gap"),
      list = E("div"),
      refresh = E("button", "", "Обновить список");
    refresh.type = "button";
    box.append(
      E("h2", "", "Публикации Garmin"),
      E(
        "p",
        "note",
        "Здесь остаются тренировки, отправленные через G-Sign, даже после удаления локального плана.",
      ),
      refresh,
      list,
    );
    root.append(box);
    async function load() {
      refresh.disabled = true;
      list.replaceChildren();
      if (!o.connected) {
        list.append(
          E(
            "p",
            "note",
            "Для удаления публикаций подключите Garmin Connect в Настройках → Отправка тренировок.",
          ),
        );
        refresh.disabled = false;
        return;
      }
      try {
        const items = await o.api("connect/publications");
        if (!items.length)
          list.append(
            E(
              "p",
              "note",
              "В этом аккаунте нет сохранённых ссылок на публикации G-Sign. Тренировки, созданные вручную в Garmin, здесь не отображаются.",
            ),
          );
        for (const p of items) {
          const row = E("div", "publication-item"),
            remove = E("button", "danger", "Удалить из Garmin");
          remove.type = "button";
          row.append(
            E("strong", "", p.title || "Тренировка Garmin"),
            E(
              "p",
              "note",
              (p.date || "Дата не назначена") +
                (p.local
                  ? " · локальный план сохранён"
                  : " · локальный план удалён") +
                (p.confirmed ? "" : " · требуется проверка публикации"),
            ),
            remove,
          );
          remove.addEventListener("click", async () => {
            if (
              !window.confirm(
                "Удалить эту публикацию из библиотеки и календаря Garmin? Локальный план останется, если он ещё существует.",
              )
            )
              return;
            remove.disabled = true;
            try {
              const result = await o.api(
                "connect/publications/" + encodeURIComponent(p.ref),
                "DELETE",
              );
              await o.onChange();
              o.onNotice?.(result.message);
            } catch (e) {
              o.onError(e.message);
              remove.disabled = false;
            }
          });
          list.append(row);
        }
      } catch (e) {
        list.append(E("p", "error", e.message));
      } finally {
        refresh.disabled = false;
      }
    }
    refresh.addEventListener("click", load);
    await load();
  }
  scope.GSignConnect = { settings, delivery, publications };
})(window);
