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
- `internal/web/assets/`: responsive interface; no frontend build process.
- `Dockerfile`, `compose.yaml`, `.env.example`: single-container deployment behind an HTTPS reverse proxy.

Demo and production use different databases. Credentials and health data stay out of version control. No orchestrator or subordinate agents were used. Production deployment is configured at https://g-sign.trevooga.ru with @trevogasignbot. Garmin is connected and live synchronization has completed. The client handles HTTP 429 with pacing, bounded retries and persistent long cooldowns; see deploy/README.md for validation limits.

- `deploy/`: installed Apache virtual hosts, activation and readiness scripts, certificate reload hook, and server operations notes.

- `internal/model/details.go`: detailed chart series and structured workout model.
- `internal/garmin/details.go`: original activity FIT and measured overnight series, bounded to actual sleep times.
- `internal/activityfit/`: bounded FIT/ZIP decoding, no GPS persistence.
- `internal/workout/`: workout validation, nested repeat encoding and FIT export.
- `internal/app/details.go`: detail cache and shared Garmin request lock.
- `internal/web/assets/charts.js`: metric overlays, native scales, selection, zoom and sample readout.
- `internal/web/assets/planner.js`: nested step editor, templates, calendar and explicit FIT actions.
- `tests/charts.test.cjs`: chart range, downsampling and scale checks.
- `docs/WORKOUTS.md`: supported planning capabilities and Garmin delivery limits.

- `internal/connect/`: pinned Python bridge protocol, safe errors and Connect workout DTO conversion.
- `internal/app/connect.go`: encrypted session/MFA, owned-device check, account-scoped publication checkpoints and queue reconciliation.
- `internal/web/connect.go`, `assets/connect.js`: authenticated per-user account/MFA endpoints and explicit watch-delivery UI.
- `python/requirements.txt`: hashed Python dependencies, including garminconnect 0.3.22.
- `tests/test_connect_bridge.py`: offline recovery, queue deduplication and error-redaction checks.

- `internal/app/hub.go`, `internal/web/public.go`: authenticated tenant routing, legacy owner compatibility, per-user databases/keys, bounded cache and shared concurrency limits.
- `internal/telegram/users.go`: bounded per-user scheduling with fair rotation; one global poller routes private commands to the sender's App.
- `internal/forecast/`, `internal/app/forecast.go`: local duration ranges, linked comparable plans and guarded pre-start Body Battery correction; cached reads without upstream calls.
- `internal/web/plans.go`: forecast, verified completion links and Garmin plan deletion.
- `internal/web/assets/workout-visual.js`, `forecast.js`: responsive phase route and debounced forecast card.
- `internal/web/public_test.go`, `internal/app/hub_test.go`: cross-user read/write/forecast isolation, independent encryption, eviction and active leases.
- `internal/web/assets/keyboard.js`: focus navigation, explicit input dismissal and viewport sizing for mobile WebViews.
- `internal/app/connect.go`, `assets/connect.js`: account-bound publication list and deletion after local-plan removal.
- `.github/workflows/check.yml`, `deploy/ci/`: tested immutable image deployment through a forced SSH gateway, consistent backups and health rollback.
- `tests/test_ci_deploy.py`: release archive rejection and SQLite WAL/key backup verification.
