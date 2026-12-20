import importlib.util
import io
from pathlib import Path
import sqlite3
import tarfile
import tempfile
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location('ci_deploy', Path(__file__).parents[1] / 'deploy/ci/deploy.py')
ci = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ci)


class DeployTests(unittest.TestCase):
    def archive(self, root, name, link=False):
        path = root / 'source.tar.gz'
        with tarfile.open(path, 'w:gz') as tar:
            entry = tarfile.TarInfo(name)
            if link:
                entry.type = tarfile.SYMTYPE
                entry.linkname = '/opt/g-sign/.env'
                tar.addfile(entry)
            else:
                entry.size = 4
                tar.addfile(entry, io.BytesIO(b'test'))
        return path

    def test_release_cannot_replace_environment_or_escape_source(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            for name in ('.env', '../outside', '/absolute', 'data/master.key', 'backups/key', 'current-release.json'):
                with self.subTest(name=name):
                    with self.assertRaises(ValueError):
                        ci.safe_source(self.archive(root, name), root / 'out')
            with self.assertRaises(ValueError):
                ci.safe_source(self.archive(root, 'symlink', link=True), root / 'out')
            ci.safe_source(self.archive(root, 'internal/app/example.go'), root / 'out')
            self.assertEqual((root / 'out/internal/app/example.go').read_text(), 'test')

    def test_backup_copies_committed_wal_data_and_separates_keys(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            with mock.patch.multiple(ci, APP=root/'app', DATA=root/'data', RECOVERY=root/'keys'):
                tenant = ci.DATA/'users'/'99'
                tenant.mkdir(parents=True)
                db = sqlite3.connect(ci.DATA/'g-sign.db')
                self.addCleanup(db.close)
                db.execute('PRAGMA journal_mode=WAL')
                db.execute('CREATE TABLE values_table (value TEXT)')
                db.execute("INSERT INTO values_table VALUES ('committed')")
                db.commit()
                other = sqlite3.connect(tenant/'g-sign.db')
                other.execute('CREATE TABLE plans (id INTEGER)')
                other.close()
                (ci.DATA/'master.key').write_bytes(b'x'*32)
                dest = ci.backup('a'*40)
                self.assertEqual(dest.stat().st_mode & 0o777, 0o600)
                self.assertFalse(tarfile.is_tarfile(dest))
                ci.command(['openssl', 'cms', '-decrypt', '-binary', '-inform', 'DER',
                            '-in', str(dest), '-inkey', str(ci.RECOVERY/'backup.key'),
                            '-out', str(root/'restore.tar')])
                with tarfile.open(root/'restore.tar') as archive:
                    self.assertEqual(set(archive.getnames()), {'manifest.json','g-sign.db','users/99/g-sign.db'})
                    metadata = ci.json.load(archive.extractfile('manifest.json'))
                    key = ci.RECOVERY/('master-'+metadata['key']+'.key')
                    self.assertEqual(key.read_bytes(), b'x'*32)
                    self.assertEqual(key.stat().st_mode & 0o777, 0o600)
                    for name in metadata['databases']:
                        target = root/'restored'/name
                        target.parent.mkdir(parents=True, exist_ok=True)
                        target.write_bytes(archive.extractfile(name).read())
                        saved = sqlite3.connect(target)
                        try:
                            self.assertEqual(saved.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
                            if name == 'g-sign.db':
                                self.assertEqual(saved.execute('SELECT value FROM values_table').fetchone()[0], 'committed')
                        finally:
                            saved.close()
                db.close()

    def test_failed_snapshot_restarts_previous_image(self):
        with mock.patch.object(ci, 'recovery_certificate'), mock.patch.object(ci, 'command') as run, \
                mock.patch.object(ci, 'backup', side_effect=OSError()), \
                mock.patch.object(ci, 'compose') as compose, mock.patch.object(ci, 'healthy', return_value=True):
            with self.assertRaisesRegex(RuntimeError, 'previous image restored'):
                ci.activate('candidate', 'a'*40)
            self.assertEqual(run.call_args.args[0][:2], ['docker', 'stop'])
            compose.assert_called_once_with('g-sign:ci-rollback')


if __name__ == '__main__':
    unittest.main()
