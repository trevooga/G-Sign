# G-Sign project map

- `cmd/g-sign/main.go`: configuration, lifecycle, HTTP server, bot and scheduler.
- `internal/app/config.go`: environment validation, persistent encryption key.
- `internal/app/app.go`: connection state, background synchronization, 90-day history, snapshots and demo fixtures.
- `internal/garmin/client.go`: official Personal API token exchange, documented DTOs, daily samples, activity pagination, one retry after 401. Calls are serialized by App's synchronization job.
- `internal/model/model.go`: nullable daily metrics, activities, plans, aggregation.
- `internal/store/store.go`: SQLite schema, transactions, upserts, settings, plans and report delivery markers.
- `internal/security/security.go`: AES-256-GCM and Telegram HMAC validation with user/time checks.
- `internal/telegram/bot.go`: Bot API long polling, per-user private commands, reports and 10:00/23:00 schedule.
- `internal/web/server.go`: embedded Mini App, authenticated JSON API, validation and response headers.
- `frontend/`, `internal/web/frontend.go`: React/Vite Mini App, embedded production bundle, and per-response style nonce for Radix.
- `Dockerfile`, `compose.yaml`, `.env.example`: single-container deployment behind an HTTPS reverse proxy.

Demo and production use different databases. Credentials and health data stay out of version control. No orchestrator or subordinate agents were used. Production deployment is configured at https://g-sign.trevooga.ru with @trevogasignbot. Garmin is connected and live synchronization has completed. The client handles HTTP 429 with pacing, bounded retries and persistent long cooldowns; see deploy/README.md for validation limits.

- `deploy/`: installed Apache virtual hosts, activation and readiness scripts, certificate reload hook, and server operations notes.

- `internal/model/details.go`: detailed chart series and structured workout model.
- `internal/garmin/details.go`: original activity FIT and measured overnight series, bounded to actual sleep times.
- `internal/activityfit/`: bounded FIT/ZIP decoding, GPS routes and normalized session summaries in the private activity-detail cache.
- `internal/workout/`: workout validation, nested repeat encoding and FIT export.
- `internal/app/details.go`: detail cache and shared Garmin request lock.
- `frontend/src/charts.tsx`, `chart-data.ts`: ECharts metric overlays, native scales, crosshair inspection, two-pointer zoom/pan and sample readout.
- `frontend/src/workouts.tsx`, `plan-editor.tsx`: nested step editor, templates, calendar and explicit FIT actions.
- `frontend/tests/`: chart and other model tests, plus Playwright/axe against the embedded frontend.
- `docs/WORKOUTS.md`: supported planning capabilities and Garmin delivery limits.

- `internal/connect/`: pinned Python bridge protocol, safe errors and Connect workout DTO conversion.
- `internal/app/connect.go`: encrypted session/MFA, owned-device check, account-scoped publication checkpoints and queue reconciliation.
- `internal/web/connect.go`, `frontend/src/garmin.tsx`: authenticated per-user account/MFA endpoints, settings, watch delivery and publication management.
- `python/requirements.txt`: hashed Python dependencies, including garminconnect 0.3.22.
- `tests/test_connect_bridge.py`: offline recovery, queue deduplication and error-redaction checks.

- `internal/app/hub.go`, `internal/web/public.go`: authenticated tenant routing, legacy owner compatibility, per-user databases/keys, bounded cache and shared concurrency limits.
- `internal/telegram/users.go`: bounded per-user scheduling with fair rotation; one global poller routes private commands to the sender's App.
- `internal/forecast/`, `internal/app/forecast.go`: local duration ranges, linked comparable plans and guarded pre-start Body Battery correction; cached reads without upstream calls.
- `internal/web/plans.go`: forecast, verified completion links and Garmin plan deletion.
- `frontend/src/plan-editor.tsx`: responsive phase preview and debounced forecast card.
- `internal/web/public_test.go`, `internal/app/hub_test.go`: cross-user read/write/forecast isolation, independent encryption, eviction and active leases.
- `frontend/src/main.tsx`, `navigation.ts`, `ui.tsx`: Telegram insets, mobile scroll navigation and modal focus.
- `.github/workflows/check.yml`, `deploy/ci/`: tested immutable image deployment through a forced SSH gateway, consistent backups and health rollback.
- `tests/test_ci_deploy.py`: release archive rejection and SQLite WAL/key backup verification.

## Profile and coaching (2026-12-15)

- `internal/model/coaching.go`, `internal/store/coaching.go`: opaque profile IDs, verified Telegram identities, trainer mode, consent/revocation, multi-coach relationships, author-only notes, assignments, proposals and effort feedback. Shared relationship records live in the root database; health records stay in tenant databases.
- `internal/web/coaching.go`: authenticated relationship ACLs; trainers can read athlete workouts/routes only after consent. Coach assignments are imported directly into the athlete calendar within an active accepted relationship; retries are idempotent. Revocation cancels pending offers and retains already accepted athlete plans. A coach can explicitly queue their own assignment using the athlete session internally; no per-plan acceptance or credential exposure is required.
- `internal/web/profile.go`, `frontend/src/dashboard.tsx`: all-stored-history totals, recorded walking/hiking distance, steps heatmap with explicit missing days, week/month calendar, sports and competition markers.
- `internal/app/history.go`: explicit start-date history import, bounded monthly checkpoints using the existing request pacing, timeout and retry job. Automatic initial import remains 90 days. Totals describe available data, not a guaranteed complete Garmin lifetime.
- `frontend/src/coaching.tsx`: athlete/coach views, invitations, private notes, proposals, athlete history/charts/feedback, Telegram links, send/resend and client-change badges. Reuses the planner editor without a coach-history forecast.
- `internal/provider/`, `internal/app/provider.go`: provider-neutral Reader boundary for history and detail requests; normalized workout, daily metric, chart and route DTOs. Garmin remains the only connected provider; authentication and delivery still use existing Garmin adapters.
- `internal/activityfit/decode.go`, `frontend/src/charts.tsx`: bounded GPS decoding, session metrics and attributed OpenStreetMap tiles loaded on request. GPS is cached inside the private activity-detail cache and subject to trainer consent.
- `internal/web/coaching_test.go`, `internal/app/history_test.go`, `internal/activityfit/decode_test.go`: consent/isolation/revocation, two trainers, proposals and idempotent replacement, history resume and native FIT units/GPS.

Official browser OAuth requires Garmin Developer Program application credentials and approved permissions. Personal API keys do not provide an authorization-code redirect flow; existing Connect password authentication remains an optional, collapsed alternative. Photos are not imported: activity pages link to Garmin Connect for photos and original fields. Competition exports are workouts; G-Sign's medal classification is local.

- `internal/connect/sleep.go`, `internal/app/sleep.go`: separate Connect-only measured sleep-stage retrieval, UTC clipping and explicit gaps, encrypted session reuse and account-scoped cache cleared on disconnect. The ECharts hypnogram draws measured stages as a step series.
- `internal/web/coaching_delivery_test.go`, `internal/connect/sleep_test.go`, `internal/app/sleep_test.go`: malformed/file-like assignment rejection, athlete-only delivery session, measured sleep intervals and cache separation across Connect accounts.

- `internal/web/coaching_state.go`, `internal/model/plan_content.go`: assignment state/provenance checks, normalized content digest and plan-write serialization. `POST /api/coaching/assignments/{id}/send` enforces active coach/assignment ownership and supports explicitly confirmed restoration.
- `internal/store/coaching.go`, `internal/store/store.go`: per-assignment queue status, durable client edit/deletion events, idempotent restoration and new local IDs for deleted plans. No background resend.
- `internal/app/connect.go`: account-scoped last successful watch, legacy ledger recovery, own-device validation and conservative selection when history is absent.
- Редактор этапов: `frontend/src/workout-model.ts` — спортивные наборы условий/целей и начальные силовые/плавательные этапы; `internal/model/details.go` — вес, RPE, темп повторения; `internal/workout/workout.go:StepNotes` — перенос этих подсказок в FIT/Connect как текстовые инструкции. Тесты `internal/workout/workout_test.go` и `internal/connect/payload_test.go` проверяют экспорт и валидацию.

## React Liquid Glass redesign (2026-12-16, `feature/react-liquid-glass`)

- `frontend/src/liquid-glass.css`: принудительно светлая Liquid Glass-тема поверх React-приложения — токены, дрейфующий фон, стеклянные поверхности, сайдбар/мобильная навигация, шапка, кнопки, поля, строки, фолды, календарь, профиль, адаптивность и анимации. `frontend/src/main.tsx` фиксирует `data-theme="light"` и подключает тематические CSS-слои.
- `frontend/src/overview.tsx`, `overview.css`: обзор из семи виджетов с Radix-подсказками, count-up, кольцом шагов, сегментами сна, батареей, спарклайнами и мини-барами; удалены «Календарь движения», «Активность за неделю» и «Последняя ночь»; предстоящие тренировки выделены в отдельный блок с `openPlan`/`onWorkouts`.
- `frontend/src/charts.tsx`, `charts.css`: press/drag-инспекция только во время нажатия/ведения (touch или зажатая мышь), плавающий glass-tooltip, без `input[type=range]`, `chart-range`, zoom/exact-контролов и hover-подсказок; светлая палитра; `data-testid="timeline"`, `trend-bars`, `chart-tooltip`.
- `frontend/src/ui.tsx` (Modal), `sheet.css`: убраны все крестики; `.sheet-chrome` с grabber и подсказкой; swipe-up с follow-finger и пружинным возвратом, mobile bottom-sheet, overlay/Escape/focus return, вложенные Confirm.
- `frontend/src/heatmap.tsx`, `heatmap.css`: GitHub-style активность по дням — 53×7, месяцы, дни недели, 5 уровней, выбор года, плавающий tooltip, roving tabindex, мобильный горизонтальный скролл; без постоянной строки с датой и месячного фильтра.
- `frontend/src/plan-editor.tsx`, `workout.css`: «Карта тренировки» (`data-testid="workout-map"`) со всеми этапами и вложенными repeat-группами; читаемые glass-карточки шагов; светлый прогноз с зарезервированной высотой.
- `frontend/tests/browser.mjs`: Playwright-покрытие обзора, press/drag-графиков, свайп-модалок, GitHub-активности, карты этапов, плана/FIT, Garmin MFA, мобильной версии и axe WCAG AA.
- `docs/LIQUID_GLASS.md`: описание темы, жестов, файлов, проверок и галерея скриншотов.
