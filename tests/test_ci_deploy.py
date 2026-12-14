import importlib.util
import io
from pathlib import Path
import sqlite3
import tarfile
import tempfile
import unittest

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

    def test_backup_copies_committed_wal_data_and_key(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            old_app, old_data = ci.APP, ci.DATA
            ci.APP, ci.DATA = root / 'app', root / 'data'
            ci.DATA.mkdir()
            db = sqlite3.connect(ci.DATA / 'g-sign.db')
            try:
                db.execute('PRAGMA journal_mode=WAL')
                db.execute('CREATE TABLE values_table (value TEXT)')
                db.execute('INSERT INTO values_table VALUES (?)', ('committed',))
                db.commit()
                (ci.DATA / 'master.key').write_bytes(b'x' * 32)
                dest = ci.backup('a' * 40)
                saved = sqlite3.connect(dest / 'g-sign.db')
                try:
                    self.assertEqual(saved.execute('SELECT value FROM values_table').fetchone()[0], 'committed')
                finally:
                    saved.close()
                self.assertEqual((dest / 'master.key').read_bytes(), b'x' * 32)
                self.assertEqual((dest / 'master.key').stat().st_mode & 0o777, 0o600)
            finally:
                db.close()
                ci.APP, ci.DATA = old_app, old_data


if __name__ == '__main__':
    unittest.main()
