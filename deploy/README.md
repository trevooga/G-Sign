# G-Sign deployment — 2026-12-14

Server: `trevooga.ru` (212.237.219.218). Public URL: https://g-sign.trevooga.ru.

## Installed paths

- Source and Compose: `/opt/g-sign`, owned by root.
- Environment: `/opt/g-sign/.env`, root-only (mode 600). Do not copy this file into chat, reports, source archives or images.
- Image: `g-sign:local`.
- Container: `g-sign-g-sign-1`.
- Persistent Docker volume: `g-sign_gsign-data`.
- Backend publication: `127.0.0.1:8088` only.
- Apache virtual host: `/etc/apache2/sites-available/zz-g-sign.conf`.
- Preparation page: `/var/www/g-sign/maintenance.html` (503 while backend is unavailable).
- ACME webroot: `/var/www/g-sign-acme`.
- Certificate: `/etc/letsencrypt/live/g-sign.trevooga.ru/`, expires 2027-03-13.
- Apache configuration backup before deployment: `/opt/g-sign/backups/apache2-before-g-sign-*.tar.gz` (root-only).

The source, data and services are independent of the temporary SSH user's home directory. Removing that account will not remove G-Sign. Existing Apache virtual-host files were not edited; `view.trevooga.ru` remains the default host. Apache was initially failed from a previous port-80 conflict; configuration passed validation, ports were available and Apache was started during this deployment.

## Activate after creating the bot

On the server, as an administrator:

```bash
sudoedit /opt/g-sign/.env
```

Fill `TELEGRAM_BOT_TOKEN` and numeric `TELEGRAM_OWNER_ID`. `G_SIGN_APP_URL` is already `https://g-sign.trevooga.ru`.

```bash
sudo /opt/g-sign/deploy/activate.sh
sudo docker compose --project-directory /opt/g-sign ps
curl -fsS https://g-sign.trevooga.ru/health
```

`G_SIGN_ENCRYPTION_KEY` can remain commented out: the first successful startup generates `master.key` inside the persistent Docker volume.

Open [@trevogasignbot](https://t.me/trevogasignbot), send `/start`, use the G-Sign button and add the Garmin Personal API Key in Settings. The optional main Mini App URL in BotFather is `https://g-sign.trevooga.ru`. Do not send API keys or bot tokens in chat.

## Operation

```bash
sudo docker compose --project-directory /opt/g-sign logs --tail=100
sudo docker compose --project-directory /opt/g-sign restart
sudo docker compose --project-directory /opt/g-sign down
```

Do not use `down -v` unless you intend to delete health history and the encryption key. Back up the data volume together with `/opt/g-sign/.env`; `master.key` inside the volume is needed to decrypt the stored Garmin key.

Certbot's existing timer handles renewal. The per-certificate deploy hook `/opt/g-sign/deploy/reload-apache.sh` validates and reloads Apache after renewal. Other certificates and their renewal configurations were not changed.

## Validation and pending work

- Source copied and image built on server.
- Container smoke test: `/health`, SQLite and 30-day demo dashboard passed with a read-only root filesystem and dropped capabilities. Temporary demo container was stopped; it was never connected to the public virtual host.
- Apache `configtest`: passed. HTTP redirects to HTTPS. Public HTTPS preparation page and certificate validation passed.
- Production container started successfully with the user-provided settings. `/health` is 200 through HTTPS, and unsigned API requests are 401. The generated 32-byte encryption key is present in the persistent data volume.
- Telegram `getMe` confirmed `@trevogasignbot`; no webhook conflicts. A signed owner request to the production API passed.
- Certificate renewal dry-run succeeded, and `certbot.timer` is active.
- Owner connected Garmin through the Mini App; real data for the latest 30 days is stored.
- A synchronization failure was identified as HTTP 429. The deployed client now paces requests, respects Retry-After, retries the failed GET and preserves long cooldowns. A subsequent live sync completed without errors at 2026-12-13 20:19:01 UTC (23:19:01 Moscow).
- Health readings and keys were not printed in deployment diagnostics.

References: [Apache reverse proxy](https://httpd.apache.org/docs/2.4/howto/reverse_proxy.html), [Certbot webroot and renewal](https://eff-certbot.readthedocs.io/en/stable/using.html#webroot).

## Detailed charts and structured workouts — 2026-12-14

- Installed new `g-sign:local` image from candidate `g-sign:details-candidate`, image ID `3cac22b671ef98fd2046cc7c0a63f3c4f640df10f18fcf7ab01ac0c6d2a1653f`.
- Prior image retained as `g-sign:before-details-20261214`. SQLite online backup and encryption key copy created in root-only `/opt/g-sign/backups/before-details-*` before the plan-schema migration. Environment and persistent volume preserved.
- Added metric overlays, zoom/pan, precise elapsed-time selection, overnight charts, structured interval editor and FIT export/download or explicit Telegram file delivery. Personal API cannot publish workouts to watches; Training API access is still required.
- Overview uses today independently of the analytics range, plus last sleep and closest planned workout date. Activity history is paginated. Telegram vertical swipes disabled where supported; internal scrolling preserves position.
- Local `go test -race ./...`, `go vet ./...`, JavaScript syntax checks and all three chart tests passed. Browser checks covered mobile layout, three overlaid activity metrics, 01:39:00–01:41:00 selection, overnight overlays, plan editing/saving and FIT download. Native Telegram gestures require owner phone verification.
- Production HTTPS health and new assets returned 200; unsigned detail/history endpoints returned 401. Signed owner authentication, Telegram bot readiness and persistent encryption key passed.
- Live sleep-detail request succeeded with actual night bounds and measured HR/Body Battery series. No SpO2 series was available in that response. The actual Garmin sleep response has total phase durations but no phase intervals; no fabricated hypnogram is shown.
- Live original FIT download and decoding succeeded for one stored activity: HR, speed, altitude, cadence and distance series were present. Watch import remains unverified on the owner's device. FIT encoding was tested with fixtures; Telegram file delivery was tested against an HTTP stub, without sending an unsolicited test file.

## Unofficial Garmin Connect workout delivery — 2026-12-14

- Installed `g-sign:connect-candidate` as `g-sign:local`, image ID `eac8c952efc9261ac8b7907a1891f36fab4888e37f5cc3fa7ee257ccf29a0e1b`. Prior image retained as `g-sign:before-connect-20261214`.
- Runtime now includes Python 3.13 and garminconnect 0.3.22 with hashed dependency pins. No external Python service or public port was added. Go invokes the embedded adapter over private stdin/stdout; credentials are absent from argv, environment and diagnostics.
- Added separate account login/MFA, AES-GCM session storage, device selection, workout upsert, calendar scheduling and explicit queue action. Supported Connect conversion: running, cycling, other; count-based repeats and supported absolute/zone targets. Unsupported conversions fail before remote writes. Personal API history and key preserved.
- Database/key/Apache backups created under root-only `backups/before-connect-*`. Only Apache's G-Sign proxy timeout changed from 45 to 120 seconds to accommodate login; configtest and reload passed. Go write timeout is 120 seconds; operations are bounded to 110 seconds, individual workers to 85 seconds.
- Go race tests/vet, Python adapter tests (5), chart tests (3) and JavaScript syntax checks passed. A real offline Go→Python protocol test passed against the pinned local environment. Image import and required methods passed under runtime UID with read-only root and dropped capabilities.
- Local browser tested email/password → MFA → connected → device selection → queue feedback against an isolated stub, with no real Garmin login or upload and no console errors.
- Production HTTPS health/assets, owner authentication and Telegram readiness passed. Unsigned Connect endpoints return 401. Account for workout delivery awaits owner login in Settings; real SSO, workout publication and receipt on the owner's watch have not yet been verified. A queued status is not a delivery receipt.
- Deleting a local plan does not delete its Garmin template/calendar entry. Disconnect removes local session only; it does not revoke Garmin tokens. No background publication was enabled.

## Public accounts, visual planner and forecasts — 2026-12-14

- Installed `g-sign:public-candidate` as `g-sign:local`, config image ID `4cd199b8b92911eb68381517c88a12ce6cebf35e0443daf0443647115cdb83a4`. Rollback tag: `g-sign:before-public-20261214`.
- `G_SIGN_PUBLIC=true` is set in Compose. Telegram signature verification remains mandatory. The authenticated sender selects an isolated App/database/key; URL/body IDs cannot select another tenant. The legacy owner's original database/key/session paths are preserved.
- New users store data under `/data/users/<telegram-id>/g-sign.db`. One poller routes private commands to the sender; scheduling is per user with bounded concurrency. Resident Apps are limited to 32; imports and Python workers to two each.
- Added responsive phase route with runner, colored blocks, repeat groups, selection details, focused edit cards and quick phase buttons. Browser checked at desktop and 390×844: selection/edit/save, live duration and finish range, completion link, hiding forecast when completed and undo. No console errors.
- Forecast uses only tenant-local data, debounces input and uses compact metadata instead of decoding full activity series during editing. Comparable linked plans get priority; fallback assumptions and uncertainty are visible. Body Battery is guarded by sample quality and pre-start readings, never a fixed invented penalty. No end-to-end accuracy claim is made for this heuristic.
- Added explicit deletion of G-Sign-published workout template and known calendar entry from the current Garmin account, with marker checks and retry handling. The local plan remains. Watch copy deletion is not guaranteed. Live Garmin records were not deleted as a test; remote deletion was verified with stubs.
- Consistent SQLite/key backups created at root-only `backups/before-public-*`. Before/after counts matched: plans 0, daily rows 89, recorded activities 5. Both existing Garmin connections remained present.
- Go race/vet, cross-user read/write/forecast isolation, independent encryption, eviction/active leases, private bot recipient, forecast and deletion checks passed. Python tests: 8/8; chart tests: 3/3; real offline Go→Python protocol check passed.
- Image Python runtime and deletion methods passed under runtime UID/read-only root. Production health/assets return 200, unsigned APIs 401. Signed owner forecast passed without creating a stored plan. Container running with zero restarts; public mode verified from container settings. A second real Telegram account and native watch deletion still require user verification.

- Final UI check against an isolated stub confirmed «Удалить из Garmin» appears immediately after a successful send, without reopening the app. No real workout was published or deleted during this check.

## Mobile form and orphan publications — 2026-12-14

- Installed `g-sign:mobile-candidate` as `g-sign:local`; prior image retained as `g-sign:before-mobile-20261214`. Consistent SQLite/key backup created before replacement.
- Mobile route is vertical with wrapping labels. Date/time controls shrink within the form. Added explicit Previous/Next/Done editing toolbar, outside-tap dismissal and guarded Telegram keyboard API support.
- Browser checks at 390 and 320 px found no page overflow; Done cleared focus, restored navigation and preserved the entered draft. Native iOS keyboard dismissal still needs a phone check.
- Added `Workouts → Garmin publications` with deletion independent of the local plan. The signed production endpoint returned three tracked records; no real Garmin record was deleted during validation. An isolated UI stub displayed the delete button for an orphan publication without console errors.
- Go race/vet, real offline Python protocol, 10 Python tests, 3 chart tests and browser-script syntax passed. Production HTTPS health, signed owner authentication, Telegram readiness and encryption key checks passed. Unsigned publications endpoint returned 401; deployed keyboard asset matched source.
- A dedicated `gsign-ci` identity and root-owned deployment gateway were installed. `status` succeeds; arbitrary SSH commands are rejected. Repository creation and Actions secrets require GitHub CLI authorization; see `deploy/ci/README.md` for the deployment contract.

## Stabilization release operations

The updated receiver must be installed separately by the server administrator. A source deployment deliberately cannot replace the root-owned receiver. Review the diff, confirm OpenSSL 3 with CMS support and Python 3.11+ are installed, then install the reviewed deploy/ci/deploy.py as /usr/local/sbin/g-sign-ci-deploy with root ownership and mode 0755. Keep the existing SSH gateway and restricted CI identity.

The receiver loads the image before stopping the single writer for a consistent multi-database snapshot. The application is unavailable during the snapshot and restart. Size temporary storage for the largest database, the uncompressed tar and its encrypted copy. Each database is copied with the SQLite backup API and checked with PRAGMA quick_check. The archive is encrypted with OpenSSL CMS AES-256-GCM and atomically published under /opt/g-sign/backups. A snapshot failure triggers the previous image and an authenticated health check. An image rollback never overwrites live databases.

Provision a trusted RSA certificate as /etc/g-sign/recovery/backup.crt before the first deployment if the private key is managed offline. Otherwise a 3072-bit RSA key and certificate are generated once in that root-only directory. Move the private key to independent protected storage after validating recovery. The certificate remains on the host. Keep a separate offline copy of every master-<fingerprint>.key and the production environment file. If G_SIGN_ENCRYPTION_KEY is set, its value takes precedence over master.key. Losing these secrets can prevent recovery. Backups made by older receivers still require separate protection.

### Recovery drill

Use a fresh private staging directory on an isolated machine. Check that the archive comes from trusted storage. Decrypt successfully before opening or extracting the tar.

```sh
umask 077
openssl cms -decrypt -binary -inform DER -in "$ARCHIVE" -inkey "$RECOVERY_PRIVATE_KEY" -out snapshot.tar &&
  tar -tf snapshot.tar
```

Check manifest.json and the expected database paths. Extract to an empty staging directory. Run PRAGMA integrity_check for every database. Verify the SHA-256 of the separately saved master key against the manifest and restore it as master.key if the file-based key was used. Preserve users/<id>/g-sign.db and root g-sign.db together. Use ownership 10001:10001 and file mode 0600 for the application volume. Verify the matching application version against a copy with outbound traffic disabled before switching any live volume.

Schema version 1 adds sharing preferences and report scheduling. Older application images do not enforce newly restricted coach permissions. Keep public access disabled during any manual rollback to a version without these controls. Current migrations are additive. A future incompatible migration requires a tested restoration plan before rollout.

### Capacity and background jobs

G_SIGN_MAX_TENANTS defaults to 32 (range 3–512). G_SIGN_SYNC_WORKERS and G_SIGN_CONNECT_WORKERS default to 2 each (range 1–32). The scheduler runs once per installation. It persists the next deadline and retry count and uses the delivery ledger to skip completed slots. It sends only the latest local slot for the current day. After a successful remote send, a crash before recording success can cause a repeat. Inspect Garmin bridge duration and success logs without recording tokens or request bodies.
