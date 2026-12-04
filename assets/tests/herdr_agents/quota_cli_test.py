import importlib.util
import tempfile
import unittest
from pathlib import Path


source = (
    Path(__file__).resolve().parents[3]
    / "dot_config/dms/plugins/HerdrAgents/executable_quota-cli.py"
)
spec = importlib.util.spec_from_file_location("quota_cli", source)
quota_cli = importlib.util.module_from_spec(spec)
spec.loader.exec_module(quota_cli)


class QuotaCliTest(unittest.TestCase):
    def test_selects_newest_complete_numeric_install(self):
        with tempfile.TemporaryDirectory(prefix="quota cache ") as directory:
            cache = Path(directory)
            packages = cache / "opencode/npm/@slkiser/opencode-quota@latest"
            for name in ("9", "10", "partial"):
                cli = packages / name / "node_modules/@slkiser/opencode-quota/dist/bin/opencode-quota.js"
                cli.parent.mkdir(parents=True)
                cli.touch()
            (packages / "11").mkdir()
            self.assertEqual(quota_cli.resolve_cli(cache).parents[5].name, "10")

    def test_missing_current_install_does_not_use_legacy_cache(self):
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory)
            legacy = cache / "opencode/packages/@slkiser/opencode-quota@latest/node_modules/@slkiser/opencode-quota/dist/bin/opencode-quota.js"
            legacy.parent.mkdir(parents=True)
            legacy.touch()
            with self.assertRaises(FileNotFoundError):
                quota_cli.resolve_cli(cache)


if __name__ == "__main__":
    unittest.main()
