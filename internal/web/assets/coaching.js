/* Consent-based coaching. Private notes never share an assignment payload. */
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
  const field = (root, title, type = "text", value = "") => {
    const l = E("label", "field-label"),
      i = E(type === "textarea" ? "textarea" : "input");
    if (type !== "textarea") i.type = type;
    i.value = value;
    l.append(E("span", "", title), i);
    root.append(l);
    return i;
  };
  function modal(title) {
    const d = E("dialog", "detail-dialog");
    d.append(
      E("h2", "", title),
      B("Закрыть", () => d.close()),
    );
    d.addEventListener("close", () => {
      d.querySelectorAll(".interactive-chart").forEach((c) => c.dispose?.());
      d.remove();
    });
    document.body.append(d);
    d.showModal();
    return d;
  }
  async function mount(root, o) {
    clearTimeout(root.coachingPoll);
    root.replaceChildren(
      E("p", "status loading", "Загружаем тренерский раздел…"),
    );
    try {
      const result = await o.api("coaching");
      if (!root.isConnected) return;
      root.replaceChildren();
      const me = result.profile,
        trainer = me.trainer,
        byID = new Map(result.relationships.map((r) => [r.id, r]));
      const run = async (b, fn) => {
        b.disabled = true;
        try {
          await fn();
        } catch (e) {
          o.error(e.message);
        } finally {
          b.disabled = false;
        }
      };
      const heading = E("div", "section-title");
      heading.append(
        E("h2", "", trainer ? "Мои спортсмены" : "Мои тренеры"),
        E("span", "pill", trainer ? "Режим тренера" : "Режим спортсмена"),
      );
      root.append(heading, E("p", "note", "Ваш ID: " + me.id));
      const incoming = result.relationships.filter(
        (r) => r.status === "pending" && r.athlete.id === me.id,
      );
      for (const rel of incoming) {
        const c = E("article", "card section-gap");
        c.append(
          GSignSocial.identity(rel.coach),
          E(
            "p",
            "",
            "Приглашает вас тренироваться вместе. После принятия тренер увидит записанные тренировки, маршруты, планы, комментарии и оценку нагрузки, сможет назначать тренировки и отправлять их на ваши часы Garmin. Доступ можно отозвать в любой момент.",
          ),
        );
        for (const [text, accept] of [
          ["Принять приглашение", true],
          ["Отклонить", false],
        ]) {
          const b = B(text, () =>
            run(b, async () => {
              await o.api("coaching/invitations/" + rel.id, "PUT", { accept });
              await mount(root, o);
            }),
          );
          c.append(b);
        }
        root.append(c);
      }
      const visible = result.relationships.filter((r) =>
          trainer ? r.coach.id === me.id : r.athlete.id === me.id,
        ),
        people = E("div", "people-grid");
      for (const rel of visible) {
        const person = trainer ? rel.athlete : rel.coach,
          c = E("article", "card person-card");
        c.append(GSignSocial.identity(person));
        if (rel.status === "pending")
          c.append(E("p", "note", "Ожидаем принятия приглашения"));
        else {
          c.append(
            B(trainer ? "Тренировки и записи" : "О тренере", () =>
              personPage(rel, person),
            ),
          );
          if (!trainer)
            c.append(B("Предложить тренировку", () => editOffer(rel)));
        }
        const remove = B(
          rel.status === "pending"
            ? "Отозвать приглашение"
            : "Завершить сотрудничество",
          () => {
            if (
              !window.confirm(
                "Завершить сотрудничество? Доступ к тренировкам и новые назначения будут закрыты. Уже принятые планы останутся в календаре.",
              )
            )
              return;
            run(remove, async () => {
              await o.api("coaching/invitations/" + rel.id, "PUT", {
                accept: false,
              });
              await mount(root, o);
            });
          },
          "danger",
        );
        c.append(remove);
        people.append(c);
      }
      if (!visible.length)
        people.append(
          E(
            "p",
            "empty",
            trainer
              ? "Добавьте спортсмена по ID из его профиля. Он должен принять приглашение."
              : "Передайте ID из профиля своему тренеру. Здесь появится его приглашение.",
          ),
        );
      root.append(people);
      const inbox = E("section", "section-gap");
      inbox.append(E("h2", "", "Тренировки и предложения"));
      const items = [...result.assignments].sort(
        (a, b) =>
          (a.plan.date + (a.plan.time || "")).localeCompare(
            b.plan.date + (b.plan.time || ""),
          ) || a.id - b.id,
      );
      for (const item of items) {
        const rel = byID.get(item.relation_id);
        if (!rel) continue;
        const c = E("article", "card assignment section-gap"),
          sport = item.plan.workout?.sport || "generic";
        c.dataset.sport = sport;
        c.append(
          GSignSocial.badge(sport, item.plan.kind),
          E(
            "span",
            "coach-marker",
            "Тренер · @" +
              (rel.coach.username || rel.coach.name || rel.coach.id),
          ),
          E("h3", "", item.plan.title),
          E(
            "p",
            "note",
            item.plan.date +
              (item.plan.time ? " · " + item.plan.time : "") +
              (trainer
                ? " · " +
                  (rel.athlete.username
                    ? "@" + rel.athlete.username
                    : rel.athlete.name || rel.athlete.id)
                : ""),
          ),
        );
        if (item.plan.workout)
          c.append(
            GSignRoute.create(item.plan.workout, {
              durationText: (d) =>
                d.type === "time"
                  ? Math.round(d.value / 60) + " мин"
                  : d.type === "distance"
                    ? d.value + " м"
                    : d.type === "count"
                      ? d.value + " раз"
                      : "До LAP",
              targetText: (t) =>
                t?.type === "open" ? "Без цели" : t?.type || "",
            }),
          );
        if (item.plan.notes) c.append(E("p", "note", item.plan.notes));
        if (item.replaces_plan_id)
          c.append(E("p", "pill", "Изменение плана №" + item.replaces_plan_id));
        c.append(
          E(
            "p",
            "note",
            item.status === "pending"
              ? item.from_coach
                ? "Ожидает отправки"
                : "Предложение спортсмена · ожидает ответа тренера"
              : item.status === "assigned" ||
                  (item.from_coach && item.status === "accepted")
                ? "Назначена"
                : item.status === "accepted"
                  ? "Согласовано"
                  : item.status === "cancelled"
                    ? "Отменено"
                    : "Отклонено",
          ),
        );
        const recipient = item.from_coach ? rel.athlete.id : rel.coach.id;
        if (
          item.status === "pending" &&
          recipient === me.id &&
          !item.from_coach
        ) {
          for (const [label, accept] of [
            [
              item.from_coach
                ? "Принять в свой календарь"
                : "Согласовать тренировку",
              true,
            ],
            ["Отклонить", false],
          ]) {
            const b = B(
              label,
              () =>
                run(b, async () => {
                  await o.api("coaching/assignments/" + item.id, "PUT", {
                    accept,
                  });
                  await o.change();
                }),
              accept ? "primary" : "",
            );
            c.append(b);
          }
        }
        const ownAthlete = rel.athlete.id === me.id,
          isCoach = rel.coach.id === me.id;
        if (item.client_state && item.client_state !== "original")
          c.append(
            E(
              "p",
              "client-change state-" + item.client_state,
              item.client_state === "deleted"
                ? ownAthlete
                  ? "Вы удалили тренировку"
                  : "Спортсмен удалил тренировку"
                : item.client_state === "replaced"
                  ? "Заменена другим назначением"
                  : ownAthlete
                    ? "Вы изменили тренировку"
                    : "Спортсмен изменил тренировку",
            ),
          );
        else if (item.client_change)
          c.append(
            E(
              "p",
              "client-change historical",
              item.client_change === "deleted"
                ? "Спортсмен ранее удалял тренировку"
                : "Спортсмен ранее изменял тренировку",
            ),
          );
        if (item.client_changed_at)
          c.append(
            E(
              "small",
              "muted",
              new Intl.DateTimeFormat("ru-RU", {
                dateStyle: "short",
                timeStyle: "short",
                timeZone: o.timezone,
              }).format(new Date(item.client_changed_at)),
            ),
          );
        if (item.delivery?.queued_at)
          c.append(
            E(
              "p",
              "delivery-status",
              "Отправлена в очередь Garmin · " +
                new Intl.DateTimeFormat("ru-RU", {
                  dateStyle: "short",
                  timeStyle: "short",
                  timeZone: o.timezone,
                }).format(new Date(item.delivery.queued_at)),
            ),
          );
        if (item.delivery?.error)
          c.append(E("p", "error", item.delivery.error));
        if (item.completed) c.append(E("p", "completed-label", "✓ Выполнена"));
        if (
          isCoach &&
          trainer &&
          item.from_coach &&
          ["pending", "accepted", "assigned"].includes(item.status) &&
          !item.completed
        ) {
          const needsRestore = ["modified", "deleted", "replaced"].includes(
              item.client_state,
            ),
            notice = E("p", "delivery-notice");
          notice.setAttribute("role", "status");
          const send = B(
            needsRestore
              ? "Восстановить и отправить на часы"
              : item.delivery?.queued_at
                ? "Отправить повторно"
                : "Отправить на часы",
            async () => {
              if (
                needsRestore &&
                !window.confirm(
                  "Восстановить исходный вариант назначения у спортсмена и отправить его на последние использованные часы?",
                )
              )
                return;
              send.disabled = true;
              notice.className = "delivery-notice loading";
              notice.textContent = "Отправляем на часы спортсмена…";
              try {
                const response = await o.api(
                  "coaching/assignments/" + item.id + "/send",
                  "POST",
                  { restore: needsRestore },
                );
                notice.textContent = response.message;
                await mount(root, o);
              } catch (e) {
                notice.textContent = e.message;
                notice.className = "delivery-notice error";
              } finally {
                send.disabled = false;
                notice.classList.remove("loading");
              }
            },
            "primary",
          );
          c.append(send, notice);
        }
        if (
          ownAthlete &&
          item.from_coach &&
          ["accepted", "assigned"].includes(item.status) &&
          item.plan_id
        ) {
          if (!["deleted", "replaced"].includes(item.client_state))
            c.append(
              B("Предложить изменение", () =>
                editOffer(rel, { ...item.plan, id: item.plan_id }),
              ),
            );
          c.append(B("Открыть тренировки", o.workouts));
        }
        inbox.append(c);
      }
      if (!items.length)
        inbox.append(E("p", "empty", "Пока нет назначений и предложений"));
      root.append(inbox);
      if (trainer)
        GSignSocial.fab(root, [
          ["Добавить спортсмена", invite],
          ["Назначить тренировку", () => chooseAthlete()],
        ]);
      const snapshot = JSON.stringify(result);
      async function refreshState() {
        if (!root.isConnected) return;
        if (document.querySelector("dialog[open]")) {
          root.coachingPoll = setTimeout(refreshState, 10000);
          return;
        }
        try {
          const next = await o.api("coaching");
          if (!root.isConnected) return;
          if (JSON.stringify(next) !== snapshot) {
            await mount(root, o);
            return;
          }
        } catch {}
        root.coachingPoll = setTimeout(refreshState, 10000);
      }
      root.coachingPoll = setTimeout(refreshState, 10000);
      function invite() {
        const d = modal("Добавить спортсмена"),
          f = E("form"),
          id = field(f, "ID из профиля спортсмена");
        id.required = true;
        id.maxLength = 32;
        const b = E("button", "primary", "Отправить приглашение");
        b.type = "submit";
        f.append(b);
        f.addEventListener("submit", (e) => {
          e.preventDefault();
          run(b, async () => {
            await o.api("coaching/invitations", "POST", {
              id: id.value.trim(),
            });
            d.close();
            await mount(root, o);
          });
        });
        d.append(f);
      }
      function chooseAthlete() {
        const rels = result.relationships.filter(
            (r) => r.coach.id === me.id && r.status === "active",
          ),
          d = modal("Кому назначить тренировку?");
        if (!rels.length)
          d.append(
            E(
              "p",
              "empty",
              "Сначала добавьте спортсмена и дождитесь его согласия.",
            ),
          );
        for (const rel of rels)
          d.append(
            B(
              rel.athlete.username
                ? "@" + rel.athlete.username
                : rel.athlete.name || rel.athlete.id,
              () => {
                d.close();
                editOffer(rel);
              },
            ),
          );
      }
      function editOffer(rel, existing) {
        const d = modal(existing ? "Предложить изменение" : "Новая тренировка"),
          editor = E("div");
        d.append(editor);
        const draft = existing
          ? JSON.parse(JSON.stringify(existing))
          : {
              date: o.today,
              title: "",
              minutes: 30,
              notes: "",
              workout: {
                sport: "running",
                steps: [
                  {
                    kind: "active",
                    name: "Основная часть",
                    duration: { type: "time", value: 1800 },
                    target: { type: "open" },
                  },
                ],
              },
            };
        const replaces = existing?.id || 0;
        delete draft.id;
        delete draft.completed;
        delete draft.completed_activity_id;
        delete draft.coach_id;
        delete draft.assignment_id;
        GSignPlanner.mount(editor, {
          editorOnly: true,
          draft,
          plans: [],
          today: o.today,
          timezone: o.timezone,
          api: o.api,
          onError: o.error,
          onCancel: () => d.close(),
          onSave: async (plan) => {
            await o.api(
              "coaching/relationships/" + rel.id + "/assignments",
              "POST",
              { plan, replaces_plan_id: replaces },
            );
            d.close();
            await mount(root, o);
          },
        });
      }
      async function personPage(rel, person) {
        const d = modal(trainer ? "Спортсмен" : "Тренер");
        d.append(GSignSocial.identity(person));
        const link = E("a", "button-link", "Открыть личный чат Telegram ↗");
        link.href = person.username
          ? "https://t.me/" + encodeURIComponent(person.username)
          : "";
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        if (person.username) d.append(link);
        else
          d.append(
            E("p", "note", "У пользователя нет публичного Telegram-ника."),
          );
        const notes = E("form"),
          text = field(notes, "Личные заметки · видны только вам", "textarea");
        text.maxLength = 10000;
        text.rows = 5;
        const save = E("button", "", "Сохранить личные заметки");
        save.type = "submit";
        save.disabled = true;
        notes.append(save);
        d.append(notes);
        try {
          const note = await o.api(
            "coaching/relationships/" + rel.id + "/notes",
          );
          text.value = note.body;
          save.disabled = false;
        } catch (e) {
          o.error(e.message);
        }
        notes.addEventListener("submit", (e) => {
          e.preventDefault();
          run(save, async () => {
            await o.api("coaching/relationships/" + rel.id + "/notes", "PUT", {
              body: text.value,
            });
            save.textContent = "Сохранено";
          });
        });
        if (trainer) {
          d.append(
            B("Назначить тренировку", () => {
              d.close();
              editOffer(rel);
            }),
          );
          const list = E("div");
          d.append(list);
          try {
            const a = await o.api(
              "coaching/relationships/" + rel.id + "/athlete",
            );
            if (!d.isConnected) return;
            list.append(E("h3", "", "Предстоящие тренировки"));
            for (const p of a.plans.filter(
              (p) => !p.completed && p.date >= o.today,
            )) {
              list.append(
                E("p", "", p.date + " · " + p.title),
                GSignSocial.badge(p.workout?.sport, p.kind),
              );
              if (p.workout)
                list.append(
                  B("Предложить изменение", () => {
                    d.close();
                    editOffer(rel, p);
                  }),
                );
            }
            list.append(E("h3", "", "Прошедшие тренировки"));
            for (const activity of a.activities) {
              const row = E("article", "card section-gap"),
                feedback = a.feedback.find(
                  (f) => f.activity_id === activity.id,
                );
              row.append(
                GSignSocial.badge(activity.type),
                E("strong", "", activity.name || activity.type),
                E(
                  "p",
                  "note",
                  activity.date +
                    " · " +
                    Math.round(activity.seconds / 60) +
                    " мин",
                ),
              );
              if (feedback)
                row.append(
                  E(
                    "p",
                    "",
                    "Нагрузка " + feedback.effort + "/10 · " + feedback.comment,
                  ),
                );
              else row.append(E("p", "note", "Спортсмен ещё не оставил отзыв"));
              row.append(
                B("Графики", () =>
                  o.activity(
                    activity,
                    "coaching/relationships/" +
                      rel.id +
                      "/activities/" +
                      encodeURIComponent(activity.id) +
                      "/detail",
                    true,
                  ),
                ),
              );
              list.append(row);
            }
            for (const p of a.plans.filter(
              (p) => p.completed || p.date < o.today,
            ))
              list.append(
                E(
                  "p",
                  "note",
                  p.date +
                    " · " +
                    p.title +
                    " · " +
                    (p.completed ? "Выполнена" : "Прошедший план"),
                ),
              );
          } catch (e) {
            list.append(E("p", "error", e.message));
          }
        } else
          d.append(
            B("Предложить тренировку", () => {
              d.close();
              editOffer(rel);
            }),
          );
      }
    } catch (e) {
      root.replaceChildren(
        E("p", "error", e.message),
        B("Повторить", () => mount(root, o)),
      );
    }
  }
  scope.GSignCoaching = { mount };
})(window);
