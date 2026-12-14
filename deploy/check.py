#!/usr/bin/env python3
"""Readiness checks; do not print credentials, initData or health readings."""
import hashlib
import hmac
import json
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

try:
    info = json.loads(subprocess.check_output(["docker", "inspect", "g-sign-g-sign-1"]))[0]
    env = dict(item.split("=", 1) for item in info["Config"]["Env"] if "=" in item)
    token = env["TELEGRAM_BOT_TOKEN"]
    owner = int(env["TELEGRAM_OWNER_ID"])
    base = env["G_SIGN_APP_URL"].rstrip("/")
    for method in ("getMe", "getWebhookInfo"):
        req = urllib.request.Request("https://api.telegram.org/bot" + token + "/" + method)
        with urllib.request.urlopen(req, timeout=20) as response:
            result = json.load(response)
        if not result.get("ok"):
            raise RuntimeError("Telegram rejected readiness check")
        if method == "getMe":
            print("Telegram bot: @" + result["result"]["username"])
        elif result["result"].get("url"):
            raise RuntimeError("Telegram webhook is active; long polling cannot start")
        else:
            print("Telegram webhook: none (long polling available)")
    fields = {"auth_date": str(int(time.time())), "user": json.dumps({"id": owner}, separators=(",", ":"))}
    check = "\n".join(key + "=" + fields[key] for key in sorted(fields))
    secret = hmac.new(b"WebAppData", token.encode(), hashlib.sha256).digest()
    fields["hash"] = hmac.new(secret, check.encode(), hashlib.sha256).hexdigest()
    request = urllib.request.Request(base + "/api/dashboard?days=1", headers={"X-Telegram-Init-Data": urllib.parse.urlencode(fields)})
    with urllib.request.urlopen(request, timeout=20) as response:
        dashboard = json.load(response)
    if dashboard["status"]["demo"]:
        raise RuntimeError("Production server unexpectedly runs in demo mode")
    print("HTTPS API: signed owner authentication passed; production mode confirmed")
    print("Garmin connection: " + ("connected" if dashboard["status"]["connected"] else "awaiting key in Mini App"))
    subprocess.run(["docker", "exec", "g-sign-g-sign-1", "/bin/sh", "-c", 'test -s /data/master.key && test "$(wc -c < /data/master.key)" -eq 32'], check=True, stdout=subprocess.DEVNULL)
    print("Persistent 32-byte encryption key: present")
except urllib.error.HTTPError as error:
    print("Readiness request failed: HTTP " + str(error.code), file=sys.stderr)
    sys.exit(1)
except (urllib.error.URLError, TimeoutError):
    print("Readiness request failed: network connection or timeout", file=sys.stderr)
    sys.exit(1)
except RuntimeError as error:
    print(str(error), file=sys.stderr)
    sys.exit(1)
except Exception:
    print("Readiness check failed; details suppressed to protect credentials", file=sys.stderr)
    sys.exit(1)
