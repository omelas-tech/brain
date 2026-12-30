"""Runs against the installed wheel, in a home folder of its own:

  uv venv .venv-test && uv pip install --python .venv-test dist/*.whl
  .venv-test/bin/python -m unittest discover -s tests
"""

import json
import os
import subprocess
import sys
import sysconfig
import tempfile
import unittest
from importlib.metadata import version
from pathlib import Path
from unittest import mock

from brain_memory import cli

SCRIPTS = sysconfig.get_path("scripts")
EXE = ".exe" if os.name == "nt" else ""


class Installed(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(ignore_cleanup_errors=True) if sys.version_info >= (3, 10) else tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name).resolve()
        # Only what a process needs: no BRAIN_DIR, CODEX_HOME or Node of the caller.
        keep = ("SYSTEMROOT", "SYSTEMDRIVE", "COMSPEC", "PATHEXT", "TEMP", "TMP")
        self.env = {k: v for k, v in os.environ.items() if k.upper() in keep}
        self.env.update(HOME=str(self.home), USERPROFILE=str(self.home), APPDATA=str(self.home / "AppData"), PYTHONUTF8="1")
        self.env["PATH"] = self.path(SCRIPTS)

    def path(self, *folders):
        system = [os.path.join(os.environ["SYSTEMROOT"], "System32")] if os.name == "nt" else ["/bin"]
        return os.pathsep.join([*map(str, folders), *system])

    def run_command(self, *args, name="brain", **options):
        return subprocess.run(
            [os.path.join(SCRIPTS, name + EXE), *args], env=self.env, cwd=self.home,
            capture_output=True, encoding="utf-8", timeout=120, **options,
        )

    def test_all_commands_start_and_report_the_package_version(self):
        npm_version = version("brain-memory").split(".post")[0]
        for name in ("brain", "brain-memory"):
            self.assertEqual(self.run_command("--version", name=name).stdout.strip(), npm_version)
        self.assertIn(npm_version, self.run_command("--help", name="brain-store").stdout)
        module = subprocess.run([sys.executable, "-m", "brain_memory", "--version"], env=self.env, capture_output=True, encoding="utf-8")
        self.assertEqual(module.stdout.strip(), npm_version)

    def test_a_memory_goes_in_and_is_found(self):
        self.assertEqual(self.run_command("init").returncode, 0)
        memory = {"title": "Zürich office", "type": "decision", "path": "work/zurich.md", "content": "The Zürich office opens in May."}
        stored = self.run_command("memorize", input=json.dumps({"memories": [memory]}))
        self.assertEqual(stored.returncode, 0, stored.stderr)
        self.assertTrue((self.home / ".brain" / "work" / "zurich.md").is_file())
        self.assertIn("Zürich office", self.run_command("recall", "Zürich office").stdout)

    def test_a_failing_command_fails(self):
        result = self.run_command("no-such-command")
        self.assertEqual(result.returncode, 1)
        self.assertIn("Unknown command", result.stderr)

    def test_setting_up_an_agent_registers_hooks_that_exist(self):
        result = self.run_command("install", "--codex", "--global", "--yes")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("none on your PATH", result.stderr)
        hooks = json.loads((self.home / ".codex" / "hooks.json").read_text("utf-8"))["hooks"]
        scripts = [h["command"].split('"')[1] for groups in hooks.values() for g in groups for h in g["hooks"]]
        self.assertTrue(scripts)
        for script in scripts:
            self.assertTrue(Path(script).is_file(), script)

    def test_setup_names_another_brain_command(self):
        other = self.home / "npm"
        other.mkdir()
        for name in ("brain", "node"):
            file = other / (name + (".cmd" if os.name == "nt" else ""))
            file.write_text("@exit /b 0\n" if os.name == "nt" else "#!/bin/sh\n")
            file.chmod(0o755)
        self.env["PATH"] = self.path(SCRIPTS, other)
        result = self.run_command("update")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"another `brain` command at {other}", result.stderr)
        self.assertNotIn("none on your PATH", result.stderr)


class Launcher(unittest.TestCase):
    def test_which_arguments_set_up_agents(self):
        for args in ([], ["install"], ["update", "--all"], ["--claude", "--global"]):
            self.assertTrue(cli.sets_up_agents(args), args)
        for args in (["recall", "x"], ["--version"], ["--help"], ["install", "--help"], ["uninstall"], ["session-start"]):
            self.assertFalse(cli.sets_up_agents(args), args)

    def test_temporary_environments(self):
        for prefix in ("/home/a/.cache/uv/archive-v0/x1", "/home/a/.local/pipx/.cache/x1", "/home/a/.cache/pipx/x1"):
            self.assertTrue(cli.is_temporary(prefix), prefix)
        for prefix in ("/home/a/.local/share/uv/tools/brain-memory", "/home/a/.local/pipx/venvs/brain-memory", "/home/a/.cache/venv"):
            self.assertFalse(cli.is_temporary(prefix), prefix)

    def test_a_temporary_copy_does_not_set_up_agents(self):
        with mock.patch.object(cli, "is_temporary", return_value=True), self.assertRaises(SystemExit) as stopped:
            cli.run("bin/brain.js", ["install", "--codex", "--global"])
        self.assertIn("uv tool install brain-memory", stopped.exception.code)

    def test_without_the_node_package_it_uses_the_one_on_the_path_or_says_so(self):
        with mock.patch.object(cli, "bundled_node", return_value=None), mock.patch.object(cli.shutil, "which", return_value=None):
            with self.assertRaises(SystemExit) as stopped:
                cli.run("bin/brain.js", ["--version"])
        self.assertIn("nodejs.org", stopped.exception.code)


if __name__ == "__main__":
    unittest.main()
