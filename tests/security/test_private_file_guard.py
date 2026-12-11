import importlib.util
import io
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

SCRIPT = Path(__file__).resolve().parents[2] / "scripts/security/private_file_guard.py"
SPEC = importlib.util.spec_from_file_location("private_file_guard", SCRIPT)
guard = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(guard)


def archive(*names):
    stream = io.BytesIO()
    with ZipFile(stream, "w", ZIP_DEFLATED) as target:
        for name in names:
            target.writestr(name, b"synthetic fixture")
    return stream.getvalue()


class FilePolicy(unittest.TestCase):
    def test_paths_preserve_source_but_reject_config_variants_and_state(self):
        for name in (
            ".env", ".ENV.EXAMPLE", "release/.env-development", "config/service.env",
            "config/service.env.template", "misc/config/．env.local", "misc/.talkbyte/postgres/local",
            "package/Private/data.txt", "TalkByte-Private-Setup.zip", "cache/session.sqlite3-wal",
            "config/credentials.json", ".ssh/id_ed25519", "backup/customer.dump", "traces/activity.log",
        ):
            with self.subTest(name=name):
                self.assertIsNotNone(guard.private_path(name))
        for name in (
            ".gitignore", "apps/bridge/private-device.mjs", "scripts/setup/generate-secret.mjs",
            "apps/web/src/config.env.ts", "docs/PRIVATE_SETUP.md", "apps/web/auth.ts",
            "scripts/bridge/install.ps1", "public/logo.svg",
        ):
            with self.subTest(name=name):
                self.assertIsNone(guard.private_path(name))

    def test_zip_policy_uses_metadata_without_opening_members(self):
        cases = (
            (archive("TalkByte/", "TalkByte/scripts/install.sh"), set()),
            (archive("TalkByte\\.ENV.EXAMPLE"), {"dotenv"}),
            (archive("bundle/state/device.json"), {"private_state"}),
            (archive("bundle/wrapped.zip"), {"zip_nested"}),
            (archive("../escape.txt"), {"zip_invalid"}),
            (archive("a.txt", "A.TXT"), {"zip_invalid"}),
        )
        with patch.object(ZipFile, "open", side_effect=AssertionError("contents opened")):
            for data, expected in cases:
                self.assertEqual(guard.inspect_zip(data), expected)

    def test_rejects_symlinks_malformed_zip_and_disagreeing_member_paths(self):
        link = ZipInfo("link")
        link.create_system = 3
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        self.assertIn("zip_opaque", guard.inspect_zip(archive(link)))
        self.assertIn("zip_invalid", guard.inspect_zip(b"PK\x03\x04truncated"))
        data = archive("benign.txt").replace(b"benign.txt", b".env.local", 1)
        self.assertIn("zip_invalid", guard.inspect_zip(data))

    def test_limits_archive_size_and_claimed_expansion(self):
        wrapped = archive("ordinary.txt")
        with patch.object(guard, "MAX_ARCHIVE_BYTES", 32):
            self.assertEqual(guard.inspect_zip(wrapped), {"zip_limit"})
        with patch.object(guard, "MAX_EXPANDED_BYTES", 8):
            self.assertEqual(guard.inspect_zip(wrapped), {"zip_limit"})

    def test_index_checks_staged_zip_even_if_name_and_worktree_do_not_reveal_archive(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            subprocess.run(["git", "init", "-q"], cwd=root, check=True)
            masked = root / "encoded-payload.dat"
            masked.write_bytes(archive("profile/.env.example"))
            subprocess.run(["git", "add", masked.name], cwd=root, check=True)
            masked.write_text("worktree content changed", encoding="utf-8")
            rejected = subprocess.run([sys.executable, SCRIPT], cwd=root, capture_output=True, text=True)
            self.assertEqual(rejected.returncode, 1)
            self.assertIn("dotenv=1", rejected.stderr)
            self.assertNotIn(masked.name, rejected.stderr)
            self.assertNotIn("profile", rejected.stderr)
            subprocess.run(["git", "add", masked.name], cwd=root, check=True)
            accepted = subprocess.run([sys.executable, SCRIPT], cwd=root, capture_output=True, text=True)
            self.assertEqual(accepted.returncode, 0)

    def test_artifact_mode_rejects_private_bundle_even_with_ordinary_members(self):
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp) / "TalkByte-Private-Setup.zip"
            target.write_bytes(archive("docs/PRIVATE_SETUP.md"))
            result = subprocess.run([sys.executable, SCRIPT, "--archive", target], capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            self.assertIn("private_state=1", result.stderr)
            self.assertNotIn(str(target), result.stderr)


if __name__ == "__main__":
    unittest.main()
