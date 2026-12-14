#!/bin/sh
set -eu
test "$(id -u)" -eq 0 || { echo 'Run as root' >&2; exit 1; }
ci_public_key=${1:?Path to CI public key}
test -f "$ci_public_key"
ssh-keygen -l -f "$ci_public_key" >/dev/null
if ! id gsign-ci >/dev/null 2>&1; then
 useradd --system --create-home --home-dir /var/lib/g-sign-deploy --shell /bin/sh gsign-ci
fi
install -d -o root -g root -m 755 /var/lib/g-sign-deploy
install -d -o root -g root -m 755 /var/lib/g-sign-deploy/.ssh
install -o root -g root -m 755 /opt/g-sign/deploy/ci/gateway.sh /usr/local/sbin/g-sign-ci-gateway
install -o root -g root -m 755 /opt/g-sign/deploy/ci/deploy.py /usr/local/sbin/g-sign-ci-deploy
install -d -o root -g root -m 755 /etc/g-sign
install -o root -g root -m 644 /opt/g-sign/deploy/ci/compose.production.yaml /etc/g-sign/compose.production.yaml
{ printf 'restrict,command="/usr/local/sbin/g-sign-ci-gateway" '; cat "$ci_public_key"; } > /var/lib/g-sign-deploy/.ssh/authorized_keys
chmod 644 /var/lib/g-sign-deploy/.ssh/authorized_keys
printf '%s\n' 'gsign-ci ALL=(root) NOPASSWD: /usr/local/sbin/g-sign-ci-deploy' > /etc/sudoers.d/g-sign-ci
chmod 440 /etc/sudoers.d/g-sign-ci
visudo -cf /etc/sudoers.d/g-sign-ci
id gsign-ci
