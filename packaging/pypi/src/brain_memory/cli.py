"""Starts the Brain Memory CLI with Node.

The CLI is JavaScript. `_npm/` holds the files of the npm package `brain-memory`
of the same version, unchanged, and Node comes from the `nodejs-wheel-binaries`
package. Nothing here reads or writes memories.
"""

import importlib.util
import os
import shutil
import subprocess
import sys
import sysconfig
from pathlib import Path

NPM = Path(__file__).resolve().parent / "_npm"


def bundled_node():
    """The Node that was installed with this package, or None."""
    spec = importlib.util.find_spec("nodejs_wheel")
    if spec is None or not spec.origin:
        return None
    root = Path(spec.origin).parent
    node = root / "node.exe" if os.name == "nt" else root / "bin" / "node"
    return str(node) if node.is_file() else None


def sets_up_agents(args):
    """Whether bin/brain.js runs the installer for these arguments."""
    if not args:
        return True
    if any(a in ("--help", "-h") for a in args) or args[0] in ("--version", "-v"):
        return False
    return args[0] in ("install", "update") or args[0].startswith("--")


def is_temporary(prefix=None):
    """Whether this runs from the throwaway environment of `uvx` or `pipx run`."""
    parts = Path(prefix or sys.prefix).parts
    if any(p.startswith(("archive-v", "environments-v")) for p in parts):
        return True
    return "pipx" in parts and any(p in (".cache", "cache", "Cache") for p in parts)


def other_brain():
    """Another `brain` command on the PATH, such as one from npm, or None."""
    own = {Path(sysconfig.get_path("scripts")).resolve(), Path(sys.argv[0]).resolve().parent}
    for folder in os.environ.get("PATH", "").split(os.pathsep):
        found = shutil.which("brain", path=folder) if folder else None
        if found and Path(found).resolve().parent not in own:
            return found
    return None


def notes():
    """What to know after agents were set up; empty for most people."""
    out = []
    if not shutil.which("node"):
        out.append(
            "Some agents run Brain Memory's hooks with `node`, and there is none on your PATH.\n"
            "    Install Node.js 18 or later for them: https://nodejs.org\n"
            "    The `brain` command works without it."
        )
    other = other_brain()
    if other:
        out.append(
            f"There is another `brain` command at {other}.\n"
            "    Your agents may run that one. Keep one of the two, or update both together."
        )
    return out


def wait_for(command):
    child = subprocess.Popen(command)
    while True:
        try:
            code = child.wait()
            return code if code >= 0 else 128 - code
        except KeyboardInterrupt:
            pass  # Ctrl-C reached Node too; let it finish.


def run(script, args):
    node = bundled_node() or shutil.which("node")
    if not node:
        sys.exit("brain needs Node.js 18 or later here. Install it from https://nodejs.org and try again.")
    command = [node, str(NPM / script), *args]

    if script == "bin/brain.js" and sets_up_agents(args):
        if is_temporary():
            sys.exit(
                "This copy of brain-memory is temporary, and your agents would point to files that go away.\n"
                "Install it first:\n\n  uv tool install brain-memory   (or: pipx install brain-memory)\n  brain"
            )
        code = wait_for(command)
        if code == 0:
            for note in notes():
                print(f"  ⚠ {note}\n", file=sys.stderr)
        sys.exit(code)

    if os.name == "nt":  # execv on Windows returns to the shell before Node is done.
        sys.exit(wait_for(command))
    os.execv(node, command)


def main():
    run("bin/brain.js", sys.argv[1:])


def store():
    run("store/bin/brain-store.js", sys.argv[1:])
