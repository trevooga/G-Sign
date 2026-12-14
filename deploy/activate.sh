#!/bin/sh
set -eu
cd /opt/g-sign
python3 - <<'PY'
from pathlib import Path
values = {}
for line in Path('.env').read_text().splitlines():
    if line.strip() and not line.lstrip().startswith('#') and '=' in line:
        k, v = line.split('=', 1)
        values[k.strip()] = v.strip()
missing = [k for k in ('TELEGRAM_BOT_TOKEN', 'TELEGRAM_OWNER_ID', 'G_SIGN_APP_URL') if not values.get(k)]
if missing:
    raise SystemExit('Fill /opt/g-sign/.env first: ' + ', '.join(missing))
PY
docker compose config --quiet
docker compose up -d --no-build
