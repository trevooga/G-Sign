"""Verify the shipped Go binary with an isolated, loopback-only demo."""

import subprocess
import sys


SMOKE = """
import json
import re
import time
import urllib.error
import urllib.request

def get(path):
    return urllib.request.urlopen('http://127.0.0.1:8088' + path, timeout=2)

for attempt in range(30):
    try:
        with get('/health') as response:
            assert json.load(response) == {'status': 'ok'}
        break
    except urllib.error.URLError:
        if attempt == 29:
            raise
        time.sleep(1)

with get('/') as response:
    html = response.read().decode()
    assert 'id="root"' in html
    nonce = re.search(r'nonce="([^"]+)"', html)[1]
    assert f"'nonce-{nonce}'" in response.headers['Content-Security-Policy']

assets = re.findall(r'(?:src|href)="(/assets/[^"]+)"', html)
assert any(path.endswith('.js') for path in assets)
assert any(path.endswith('.css') for path in assets)
for path in assets:
    with get(path) as response:
        assert response.read()

with get('/api/dashboard?days=30') as response:
    dashboard = json.load(response)
    assert dashboard['status']['demo'] and dashboard['days']

try:
    get('/app.js')
except urllib.error.HTTPError as error:
    assert error.code == 404
else:
    raise AssertionError('The legacy UI is still served')
"""

container = subprocess.check_output(
    ["docker", "run", "--detach", "--rm", "--network", "none",
     "--env", "G_SIGN_ADDR=127.0.0.1:8088", sys.argv[1], "--demo"],
    text=True,
).strip()
try:
    subprocess.run(["docker", "exec", container, "python", "-c", SMOKE], check=True)
    print("Docker: health, React HTML, CSP, assets and demo API passed.")
finally:
    subprocess.run(["docker", "stop", container], check=True, stdout=subprocess.DEVNULL)
