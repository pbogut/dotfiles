import re
import subprocess
import tempfile
import tomllib
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]


class ExtensionProfiles(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        src = root / "src"
        self.data = src / ".chezmoidata/browser.toml"
        self.data.parent.mkdir(parents=True)
        (src / ".chezmoitemplates").symlink_to(ROOT / ".chezmoitemplates")
        self.command = [
            "chezmoi", "--source", src, "--destination", root / "home",
            "--config", root / "config.toml", "--persistent-state", root / "state",
            "--cache", root / "cache", "execute-template",
        ]

    def render(self, path):
        return subprocess.check_output(
            self.command, input=(ROOT / path).read_text(), text=True, stderr=subprocess.PIPE
        )

    def check_flags(self, profile, *paths):
        for browser in ("brave", "helium"):
            script = self.render(f"dot_scripts/executable_{browser}-{profile}.tmpl")
            flags = re.findall(r'--load-extension="([^"]*)"', script)
            expected = ",".join(f"$HOME/.local/share/{path}" for path in paths)
            self.assertEqual(flags, [expected] if paths else [])

    def test_shared_and_profile_extensions(self):
        self.data.write_text("""[chrome.extensions]
both.url = "a.zip"
both.profiles = ["work", "personal", "work"]
both.exclude = ["config.json"]
both.hostPermissions = ["https://example.org/*"]
home.url = "b.zip"
home.profiles = ["personal"]
office.url = "c.zip"
office.profiles = ["work"]
reader.url = "d.zip"
"x.y".url = "e.zip"
"x.y".profiles = []
""")
        rendered = tomllib.loads(self.render(".chezmoiexternal.toml.tmpl"))
        archives = {k.removeprefix(".local/share/"): v for k, v in rendered.items() if k.startswith(".local/share/")}
        shared = ("reader/extension", "x.y/extension")
        self.assertEqual(set(archives), {"both/personal", "both/work", "home/personal", "office/work", *shared})
        self.assertTrue(archives["reader/extension"]["exact"])
        self.assertNotIn("filter", archives["office/work"])
        for profile in ("personal", "work"):
            archive = archives[f"both/{profile}"]
            self.assertEqual(archive["exclude"], ["config.json"])
            self.assertFalse(archive.get("exact"))
            self.assertEqual(archive["filter"]["args"][-1], '["https://example.org/*"]')
        self.check_flags("personal", "both/personal", "home/personal", *shared)
        self.check_flags("work", "both/work", "office/work", *shared)

    def test_no_matching_extensions(self):
        self.data.write_text("[chrome.extensions]\n")
        self.check_flags("work")
        self.data.write_text('[chrome.extensions]\nreader.url = "a.zip"\nreader.profiles = ["work"]')
        self.check_flags("personal")

    def test_reject_invalid_profiles(self):
        for profiles in ('["../work"]', '[""]', 'false'):
            self.data.write_text(f'[chrome.extensions]\nreader.url = "a.zip"\nreader.profiles = {profiles}')
            with self.subTest(profiles=profiles), self.assertRaises(subprocess.CalledProcessError):
                self.render(".chezmoiexternal.toml.tmpl")
