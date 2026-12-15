# Планирование тренировок

План сохраняет дату, время, вид спорта, название, заметки и дерево шагов. Старые планы без шагов сохраняются после миграции.

| Возможность | Поддержка G-Sign |
| --- | --- |
| Виды спорта | Бег, велосипед, плавание, ходьба, тренировка, общий |
| Фазы | Разминка, работа, интервал, восстановление, отдых, заминка |
| Окончание шага | Время, расстояние, Lap, калории, число повторений, достижение порога ЧСС или мощности |
| Цели | Без цели; ЧСС: зона 1–5, уд/мин, % максимума; темп; скорость; каденс; мощность: ватты, зона 1–7, % FTP; стиль плавания |
| Повторения блоков | Число 1–99, суммарное время/расстояние/калории или порог ЧСС/мощности; вложенность до 4 |
| Плавание | Длина бассейна и оборудование |
| Управление | Добавление, копирование, перемещение и удаление шагов; редактирование/копирование плана |
| Шаблоны | 200 м легко / 400 м быстро, ровная тренировка в зоне 2 |
| Выгрузка | FIT-файл скачать или отправить владельцу в Telegram по кнопке |

Ограничения: до 100 узлов, до 10 000 шагов после разворачивания числовых повторов. Зоны используют настройки устройства: G-Sign не вычисляет персональные границы зон. Поддержка отдельных целей и вложенных повторов зависит от модели часов. Это конструктор шагов FIT, а не полная копия всех спортивных редакторов Garmin Connect: библиотека силовых упражнений и автоматическая периодизация не реализованы.

## Доставка на часы

Personal API Key поддерживает только чтение. Отправка по кнопке реализована через отдельную авторизацию Garmin Connect и неофициальную библиотеку garminconnect 0.3.22. Официальная альтернатива — одобренный Garmin Training API. Фоновая синхронизация показателей планы не публикует. Отправка FIT в Telegram означает доставку файла пользователю, а не часам. Ручная установка FIT зависит от устройства; универсальный импорт в Garmin Connect не обещается.

## Детальные графики

Тренировка загружается из оригинального FIT по запросу и кешируется. Доступны измеренные ЧСС, скорость, высота, каденс, мощность и расстояние. Можно выбирать ряды, приближать, перемещать и задавать точные границы времени, например 01:39:00–01:41:00. Шкалы независимы, значения остаются в исходных единицах. Отсутствующие измерения не заменяются нулями.

Для ночи используются реальные границы сна и доступные ночные измерения ЧСС, Body Battery и SpO₂. Personal API возвращает суммы фаз без интервалов. При отдельном входе в Garmin Connect гипнограмма загружается из измеренных `sleepLevels` через `get_sleep_data`; неизвестные интервалы остаются пропусками, суммы фаз не превращаются в выдуманные интервалы.

## Источники

- [Garmin Training API](https://developer.garmin.com/gc-developer-program/enterprise/training-api/)
- [Garmin Personal API OpenAPI](https://developer.garmin.com/gc-developer-program/personal/swagger-docs/)
- [FIT workout file format](https://developer.garmin.com/fit/file-types/workout/)
- [Telegram Mini Apps](https://core.telegram.org/bots/webapps)

### Поддержка неофициальной отправки

Поддержаны бег, велосипед и «Другая»; вложенные повторы по числу, окончания по времени/расстоянию/LAP/калориям/повторениям; цели: открытая, зоны ЧСС/мощности, уд/мин, ватты, темп, скорость и каденс. Плавание, силовые, ходьба, процентные цели и пороговые условия требуют отдельного преобразования; сейчас для Connect отклоняются без удалённой записи, FIT остаётся доступен.

Публикация создаёт или обновляет шаблон, назначает дату и ставит сообщение в очередь выбранного устройства. Статус очереди не доказывает получение на часах. Этапы сохраняются для продолжения после частичного сбоя; создаваемая тренировка содержит ссылочную метку G-Sign в описании для восстановления после потерянного ответа. Не удаляйте метку, если хотите обновлять эту тренировку из G-Sign. Проверяются только первые 4 000 шаблонов: при превышении безопасный поиск прекращается с ошибкой.

Используется [python-garminconnect](https://pypi.org/project/garminconnect/0.3.22/), зависимости закреплены с хешами. Пароль не сохраняется; сессия и MFA-состояние зашифрованы. Отзыв сессии на стороне Garmin выполняется пользователем в Garmin; кнопка отключения удаляет локальное подключение.

## Визуальная настройка, выполнение и удаление

Редактор показывает цветную дорожку этапов. Нажмите участок для описания и настройки; быстрые кнопки добавляют типичные фазы. На телефоне дорожка переносится по строкам. Для выполненного плана можно выбрать фактическую активность Garmin — эта связь помогает прогнозам похожих будущих схем. Без явной связи приложение не угадывает, какой план был выполнен.

Прогноз использует только собственную локальную историю, пересчитывается с задержкой 550 мс при изменении полей и не вызывает Garmin во время ввода. Время/дистанции и целевые темпы дают базовую оценку; похожие связанные планы — наблюдаемое время. При отсутствии точной истории интервалов используется общий личный темп с пояснением и диапазоном. Body Battery учитывается только по достаточной истории измерений до старта; текущий уровень не переносится на будущие даты. Фиксированные временные отрезки не замедляются коэффициентом.

Можно удалить опубликованный G-Sign план из библиотеки и календаря Garmin через отдельную кнопку с подтверждением. Проверяется принадлежность текущему аккаунту и метка G-Sign; локальный план остаётся. Удаление уже скачанной копии с часов не гарантируется. Удаление записей выполненных активностей в этой версии не добавлено.

## Profile, coaching and competitions

The profile tab replaces the former settings tab; its gear opens settings. Telegram identity comes only from signed Mini App initData. The shareable ID is random and gives no access by itself. Enable trainer mode to invite athletes by ID. After an athlete accepts, the trainer can read their plans, recorded activities (including GPS), comments and effort scores. Either party can end the relationship. Each author's private notes remain visible only to that author.

After an athlete accepts the relationship, coach assignments are placed directly in the athlete calendar without per-plan acceptance. Athlete proposals become assignments when endorsed by the coach. Multiple coaches share one chronological feed with explicit coach and sport markers. Garmin delivery is a separate, explicit coach action using the athlete account; no Garmin session is exposed to the coach.

Competitions are marked with a gold medal in G-Sign. Add them with the floating + button, choose a sport, then describe distance/steps/targets in the regular editor. Export/delivery uses the same FIT/Connect workout path. It does not create a Garmin-specific race event or guarantee a gold medal in Garmin. After the event, link its recorded activity using “Отметить выполненной” to open actual statistics from the plan.

History appears after future plans and competitions. The top statistics use the latest 20 stored activity records. Profile totals use all stored records. Walking distance sums recorded walking/hiking activities, excludes running/cycling, and does not estimate distance for unrecorded daily steps. The longest workout is determined by duration.

Initial synchronization fetches 90 days. To extend it, set the start date in profile settings and start the history import. It uses monthly checkpoints, pauses under existing Garmin rate limits, and resumes on subsequent syncs. A successful import means the selected date range was queried, not that Garmin returned every day ever recorded. Missing steps remain distinct from zero steps.

Workout detail shows available session summaries and GPS from the original FIT file. The OpenStreetMap basemap loads only when requested. Photographs are not imported; a link opens the original Garmin activity. One finger/mouse pointer inspects a crosshair; two fingers pan/zoom. Icon buttons and keyboard controls also adjust the chart.

Official login entirely on Garmin with a return redirect requires Garmin Developer Program OAuth 2.0 PKCE application access. The existing Personal API uses a user-created key, and the optional Garmin Connect bridge remains an unofficial alternative for workout delivery. No OAuth credentials or additional wearable support are configured by these changes.

References checked 2026-12-15:
- https://developer.garmin.com/gc-developer-program/personal/personal-api/
- https://developerportal.garmin.com/sites/default/files/OAuth2PKCE_1.pdf
- https://developer.garmin.com/gc-developer-program/enterprise/training-api/
- https://developer.garmin.com/gc-developer-program/personal/swagger-docs/


## Interaction refinements

The profile year grid initially fits its entire width without scrolling. Pinch or icon controls zoom it explicitly; cells show tooltips and never open a day. All daily steps, including steps outside recorded workouts, remain included in the total. The overview calendar provides week/month views, horizontal swipes and a native month selector; upcoming workouts appear above it. Single-series chart legends and instructional paragraphs are hidden. Chart opening and metric selection replay a bounded canvas reveal, with reduced-motion support. Close controls use top-right crosses; sport badges also mark recorded history.

The coach uses “Отправить на часы” on their own assignment. The endpoint checks active relationship, coach role and assignment ownership, then calls the athlete application internally with its encrypted Connect session. Device choice uses the last successful queue acknowledgment for that Garmin account, with a legacy ledger fallback. A sole available device can be selected when there is no history; multiple unknown devices or a missing remembered device produce an actionable error. Queued means Garmin acknowledged the device queue; arrival requires watch synchronization. Existing Connect sport/target limits apply.

Coaching accepts only validated structured JSON, not uploaded files or executable payloads. Unknown fields/step kinds, oversized bodies and invalid numeric targets are rejected. Acceptance revalidates the stored plan; delivery validates again and constructs a known Connect DTO. FIT export is generated by the server's encoder, not copied from a coach attachment. Text stays plain text in the UI and is not evaluated as code. Regression tests cover executable-like bodies, extra script fields and session isolation.


## Coach delivery and athlete changes (2026-12-16)

Client edits/deletions in G-Sign leave durable assignment-linked events in the athlete database. Completion bookkeeping is not an edit. Coaching reads show current original/modified/deleted/replaced state, the latest client change and the last coach queue acknowledgment/error. The active coaching view polls this read-only state every ten seconds and defers repaint while a dialog is open. No read, edit, deletion or polling job sends to Garmin.

An explicit resend of a modified/deleted/replaced assignment requires confirmation in the coach UI. It restores the original assigned content, recreates a deleted local plan if needed, and queues it using the athlete's last watch. A later assignment's replacement is retained as a separate plan. Historical client-change markers remain visible after restoration. Completed plans require a new assignment. Plan writes and sends share a relationship lock to prevent a client edit racing the payload check. Ending the relationship blocks subsequent coach sends.

These change markers cover operations performed through G-Sign, including local plan deletion; direct edits made in Garmin's own app are not polled. Settings cards and the date input/send button have explicit spacing on mobile.

### Настройки этапов по видам спорта — 2026-12-16

Редактор предлагает отдельные наборы условий окончания и целей для бега,
велосипеда, плавания, силовых, ходьбы и другого спорта. Новые силовые этапы
работы по умолчанию заканчиваются после 10 повторений, блок содержит 3 подхода
с отдыхом; для плавания рабочие этапы задаются расстоянием, бассейн — 25 м.
При переключении спорта ранее выбранные условия сохраняются и остаются
доступными в списке с пометкой, чтобы не потерять данные старого плана.

`WorkoutStep.weight_kg`, `effort` (RPE), `tempo` — необязательные параметры.
Они хранятся отдельно в плане, проходят серверную валидацию и включаются
`workout.StepNotes` в инструкции FIT и описания шагов Connect. Это текстовые
подсказки, а не новые автоматические условия остановки на часах. Повторения
по-прежнему кодируются собственным условием `reps`. Ограничения отправки
Connect по поддерживаемым видам спорта остаются явными; FIT доступен для
силовых, ходьбы и плавания. Экспорт плавания задаёт `lap_swimming`.

Формат инструкций и настройки плавания сверены с
[Garmin FIT Workout](https://developer.garmin.com/fit/file-types/workout/) и
[Encoding Workout Files](https://developer.garmin.com/fit/cookbook/encoding-workout-files/).

В шапке этапа маркер раскрытия и название сгруппированы слева, кнопки — справа.
Кнопка закрытия редактора сама задаёт систему координат своему значку;
псевдоэлементы больше не рисуют крест в середине формы.
