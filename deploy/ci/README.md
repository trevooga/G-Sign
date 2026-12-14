# CI/CD G-Sign

Workflow `.github/workflows/check.yml` runs checks on pushes and pull requests. Only a successful push to `main` deploys. Deployment runs are serialized; a newer push does not cancel a deployment in progress.

## Server bootstrap (administrator only)

Generate a dedicated ed25519 identity outside the checkout. Install current source under `/opt/g-sign`, then run:

```sh
sudo /opt/g-sign/deploy/ci/bootstrap.sh /path/to/ci-public-key.pub
```

This creates `gsign-ci` with no password, no Docker group and a root-owned forced SSH command. Only `status` and `deploy <40-character SHA>` are accepted. Root-owned infrastructure lives at `/usr/local/sbin/g-sign-ci-{gateway,deploy}` and `/etc/g-sign/compose.production.yaml`; incoming releases cannot replace it. To change deployment infrastructure, an administrator must run bootstrap again. The temporary development SSH account is not needed by CI.

Add repository Actions secrets:

- `DEPLOY_SSH_KEY`: dedicated private key.
- `DEPLOY_KNOWN_HOSTS`: server host keys verified through an existing trusted SSH connection.

The host and user are fixed in the workflow. Never commit keys, `.env`, databases, backups or Garmin sessions. Repository should remain private.

## Deployment contract

The runner builds `g-sign:commit-<SHA>` with a matching OCI revision label, then sends a bundle containing Docker image, `git archive` source and SHA256 checksums. The receiver checks the archive paths, image tag and revision. It uses a fixed Compose configuration with the existing data volume and `/opt/g-sign/.env`; source scripts and release Compose files are never executed as root.

Before replacing the container it creates consistent SQLite backups for all users and copies `master.key` under `/opt/g-sign/backups/ci-*` (root-only). It keeps the previous image as `g-sign:ci-rollback`. Failed startup or health/authentication checks restore that image. Database schema changes must remain compatible with the previous image; automatic image rollback does not restore databases.

Successful deployment updates `/opt/g-sign/current-release.json` with the commit SHA. HTTPS `/health` is checked separately by the runner. Backups and Docker images need administrator retention management; they are not automatically deleted.

## Manual rollback

```sh
sudo env G_SIGN_IMAGE=g-sign:ci-rollback docker compose -p g-sign -f /etc/g-sign/compose.production.yaml up -d --no-build
sudo python3 /opt/g-sign/deploy/check.py
```

Environment and persistent volume are preserved. Do not use `down -v`.
