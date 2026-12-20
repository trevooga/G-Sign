#!/usr/bin/python3 -I
"""Root-owned CI receiver. Never execute scripts or Compose files from a release."""
import datetime
import fcntl
import hashlib
import hmac
import json
import os
import pathlib
import re
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.parse
import urllib.request

APP = pathlib.Path('/opt/g-sign')
RECOVERY = pathlib.Path('/etc/g-sign/recovery')
COMPOSE = '/etc/g-sign/compose.production.yaml'
DATA = pathlib.Path('/var/lib/docker/volumes/g-sign_gsign-data/_data')
MAX_BUNDLE = 768 * 1024 * 1024
RESERVED = {'.env', '.git', 'data', 'backups', 'bin', 'releases', 'current-release.json'}


def command(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def json_command(args):
    return json.loads(subprocess.check_output(args))


def compose(image):
    env = os.environ.copy()
    env['G_SIGN_IMAGE'] = image
    command(['docker', 'compose', '-p', 'g-sign', '-f', COMPOSE, 'up', '-d', '--no-build'], env=env)


def healthy():
    try:
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *args, **kwargs):
                return None
        with urllib.request.build_opener(NoRedirect).open('http://127.0.0.1:8088/health', timeout=3) as r:
            if r.status != 200 or json.loads(r.read(1024)) != {'status': 'ok'}:
                return False
        info = json_command(['docker', 'inspect', 'g-sign-g-sign-1'])[0]
        env = dict(x.split('=', 1) for x in info['Config']['Env'] if '=' in x)
        fields = {'auth_date': str(int(time.time())), 'user': json.dumps({'id': int(env['TELEGRAM_OWNER_ID'])}, separators=(',', ':'))}
        check = '\n'.join(k+'='+fields[k] for k in sorted(fields))
        secret = hmac.new(b'WebAppData', env['TELEGRAM_BOT_TOKEN'].encode(), hashlib.sha256).digest()
        fields['hash'] = hmac.new(secret, check.encode(), hashlib.sha256).hexdigest()
        req = urllib.request.Request('http://127.0.0.1:8088/api/status', headers={'X-Telegram-Init-Data': urllib.parse.urlencode(fields)})
        with urllib.request.build_opener(NoRedirect).open(req, timeout=5) as r:
            result = json.loads(r.read(65536))
        return result.get('demo') is False
    except Exception:
        return False


def safe_source(archive, destination):
    with tarfile.open(archive, 'r:gz') as tar:
        members = tar.getmembers()
        if len(members) > 4000 or sum(m.size for m in members) > 100 * 1024 * 1024:
            raise ValueError('source size')
        for m in members:
            path = pathlib.PurePosixPath(m.name)
            if path.is_absolute() or '..' in path.parts or not path.parts or path.parts[0] in RESERVED or not (m.isfile() or m.isdir()):
                raise ValueError('source path')
        for m in members:
            target = destination / m.name
            if m.isdir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with tar.extractfile(m) as src, open(target, 'wb') as out:
                    shutil.copyfileobj(src, out)
                target.chmod(0o755 if m.mode & 0o111 else 0o644)


def recovery_certificate():
    """Only the public certificate is required for subsequent deployments."""
    RECOVERY.mkdir(parents=True, mode=0o700, exist_ok=True)
    RECOVERY.chmod(0o700)
    certificate = RECOVERY / 'backup.crt'
    private = RECOVERY / 'backup.key'
    if not certificate.exists():
        if private.exists():
            raise RuntimeError('missing backup certificate')
        with tempfile.TemporaryDirectory(dir=RECOVERY) as work:
            key = pathlib.Path(work) / 'private.pem'
            cert = pathlib.Path(work) / 'public.pem'
            command(['openssl', 'req', '-new', '-x509', '-newkey', 'rsa:3072',
                     '-nodes', '-days', '3650', '-subj', '/CN=G-Sign recovery',
                     '-keyout', str(key), '-out', str(cert)], stderr=subprocess.DEVNULL)
            key.chmod(0o600)
            os.replace(key, private)
            os.replace(cert, certificate)
    command(['openssl', 'x509', '-in', str(certificate), '-noout', '-checkend', '0'],
            stdout=subprocess.DEVNULL)
    return certificate


def backup(sha):
    """The deploy receiver quiesces the sole writer before entering this function."""
    cert = recovery_certificate()
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    directory = APP / 'backups'
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    dest = directory / ('ci-'+stamp+'-'+sha[:12]+'.tar.cms')
    if not (DATA / 'g-sign.db').is_file():
        raise RuntimeError('database volume unavailable')
    with tempfile.TemporaryDirectory(dir=directory) as work:
        work = pathlib.Path(work)
        manifest = {'before': sha, 'databases': {}, 'key': 'environment'}
        master = DATA / 'master.key'
        if master.exists():
            if master.is_symlink() or master.stat().st_size != 32:
                raise RuntimeError('invalid volume key')
            material = master.read_bytes()
            fingerprint = hashlib.sha256(material).hexdigest()
            saved = RECOVERY / ('master-'+fingerprint+'.key')
            if not saved.exists():
                with saved.open('xb') as f:
                    os.fchmod(f.fileno(), 0o600)
                    f.write(material)
            if saved.read_bytes() != material:
                raise RuntimeError('invalid recovery key')
            manifest['key'] = fingerprint
        with tarfile.open(work/'snapshot.tar', 'w') as archive:
            for path in sorted(DATA.rglob('g-sign.db')):
                name = path.relative_to(DATA).as_posix()
                if path.is_symlink() or not re.fullmatch(r'(users/[1-9][0-9]*/)?g-sign\.db', name):
                    raise ValueError('unexpected database path')
                target = work/'snapshot.db'
                source_db = sqlite3.connect(path.as_uri()+'?mode=ro', uri=True)
                target_db = sqlite3.connect(target)
                try:
                    source_db.backup(target_db)
                    if target_db.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
                        raise ValueError('snapshot integrity')
                    manifest['databases'][name] = target_db.execute('PRAGMA user_version').fetchone()[0]
                finally:
                    target_db.close()
                    source_db.close()
                target.chmod(0o600)
                archive.add(target, arcname=name)
                target.unlink()
            (work/'manifest.json').write_text(json.dumps(manifest))
            archive.add(work/'manifest.json', arcname='manifest.json')
        encrypted = work/'snapshot.cms'
        command(['openssl', 'cms', '-encrypt', '-binary', '-aes-256-gcm', '-outform', 'DER',
                 '-in', str(work/'snapshot.tar'), '-out', str(encrypted), str(cert)])
        encrypted.chmod(0o600)
        os.replace(encrypted, dest)
    return dest


def activate(tag, sha):
    # All tenants share one writer container. Stop it only after image loading.
    recovery_certificate()
    try:
        command(['docker', 'stop', '--time', '20', 'g-sign-g-sign-1'])
        backup(sha)
        compose(tag)
        for _ in range(20):
            if healthy():
                return
            time.sleep(2)
        raise RuntimeError('health failed')
    except Exception:
        compose('g-sign:ci-rollback')
        for _ in range(20):
            if healthy():
                raise RuntimeError('deployment failed; previous image restored')
            time.sleep(2)
        raise RuntimeError('rollback health failed')


def deploy(sha):
    releases = APP / 'releases'
    releases.mkdir(mode=0o700, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='incoming-', dir=releases) as work:
        work = pathlib.Path(work)
        bundle = work / 'bundle.tar'
        size = 0
        with open(bundle, 'wb') as out:
            while chunk := sys.stdin.buffer.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_BUNDLE:
                    raise ValueError('bundle too large')
                out.write(chunk)
        expected = {'image.tar.gz', 'source.tar.gz', 'release.json'}
        with tarfile.open(bundle, 'r:') as tar:
            members = tar.getmembers()
            if len(members) != 3 or {m.name for m in members} != expected or any(not m.isfile() for m in members):
                raise ValueError('bundle format')
            for m in members:
                with tar.extractfile(m) as src, open(work/m.name, 'wb') as out:
                    shutil.copyfileobj(src, out)
        release = json.loads((work/'release.json').read_text())
        if release.get('sha') != sha:
            raise ValueError('revision mismatch')
        for name in ('image.tar.gz', 'source.tar.gz'):
            with open(work/name, 'rb') as archive_file:
                digest = hashlib.file_digest(archive_file, 'sha256').hexdigest()
            if digest != release.get(name):
                raise ValueError('checksum')
        tag = 'g-sign:commit-'+sha
        with tarfile.open(work/'image.tar.gz', 'r:gz') as tar:
            manifest = json.load(tar.extractfile('manifest.json'))
            if len(manifest) != 1 or manifest[0].get('RepoTags') != [tag]:
                raise ValueError('unexpected image tag')
            config = json.load(tar.extractfile(manifest[0]['Config']))
            if config.get('config', {}).get('Labels', {}).get('org.opencontainers.image.revision') != sha:
                raise ValueError('image revision')
        staged = work / 'source'
        staged.mkdir()
        safe_source(work/'source.tar.gz', staged)
        previous = json_command(['docker', 'inspect', 'g-sign-g-sign-1'])[0]['Image']
        command(['docker', 'tag', previous, 'g-sign:ci-rollback'])
        command(['docker', 'load', '--input', str(work/'image.tar.gz')])
        activate(tag, sha)
        # Only application source is refreshed; environment, databases and
        # root-owned deployment infrastructure are outside the archive contract.
        for path in staged.rglob('*'):
            relative = path.relative_to(staged)
            target = APP / relative
            if path.is_dir():
                target.mkdir(exist_ok=True, parents=True)
            else:
                target.parent.mkdir(exist_ok=True, parents=True)
                shutil.copy2(path, target)
        command(['docker', 'tag', tag, 'g-sign:local'])
        state = {'sha': sha, 'image': tag, 'deployed_at': datetime.datetime.now(datetime.timezone.utc).isoformat()}
        temp = APP / 'releases' / 'current.json.tmp'
        temp.write_text(json.dumps(state)+'\n')
        temp.chmod(0o644)
        os.replace(temp, APP/'current-release.json')
        print('G-Sign deployed successfully: '+sha)


def main():
    if len(sys.argv) != 2 or not re.fullmatch('[0-9a-f]{40}', sys.argv[1]):
        raise SystemExit('Invalid deployment revision')
    with open('/run/lock/g-sign-deploy.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            deploy(sys.argv[1])
        except Exception:
            # Never include raw HTTP responses, environment, keys or subprocess
            # exception details in CI logs.
            raise SystemExit('G-Sign deployment failed; inspect server privately')


if __name__ == '__main__':
    main()
