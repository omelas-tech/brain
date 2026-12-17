"""Standalone diagnostics CLI for the Brain Memory provider.

Hermes loads user-installed memory providers through its memory-discovery
path, whose plugin context only accepts ``register_memory_provider`` — it has
no CLI registration (that API belongs to regular, non-exclusive plugins). So
these commands run as a plain module instead:

    python3 ~/.hermes/plugins/brain/cli.py status
    python3 ~/.hermes/plugins/brain/cli.py recall "what did we decide about X"

``register_cli(subparser)`` is kept for a possible future in-tree bundling
where a real CLI hook exists. Stdlib only; shells out to the ``brain`` CLI
(brain-memory npm package). In-session, use the provider's ``brain_recall`` /
``brain_memorize`` tools — the agent calls those itself.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

try:
    from .provider import BrainMemoryProvider, brain_dir, child_env, resolve_hermes_home
except ImportError:  # pragma: no cover — standalone loading
    import importlib.util as _ilu

    _spec = _ilu.spec_from_file_location(
        "hermes_brain_memory_provider_cli",
        os.path.join(os.path.dirname(os.path.abspath(__file__)), "provider.py"),
    )
    _mod = _ilu.module_from_spec(_spec)
    assert _spec.loader is not None
    _spec.loader.exec_module(_mod)
    BrainMemoryProvider = _mod.BrainMemoryProvider
    brain_dir = _mod.brain_dir
    child_env = _mod.child_env
    resolve_hermes_home = _mod.resolve_hermes_home


def _brain_bin() -> str:
    return os.environ.get("BRAIN_BIN", "brain")


def _cmd_status(args) -> int:
    bin_name = _brain_bin()
    found = shutil.which(bin_name) or (os.path.isfile(os.path.expanduser(bin_name)) and bin_name)
    store = brain_dir()
    index = store / "index.json"
    print(f"brain CLI     : {found or 'NOT FOUND (npm install -g brain-memory)'}")
    print(f"store         : {store} ({'present' if store.exists() else 'missing'})")
    print(f"index.json    : {'present' if index.exists() else 'missing'}")
    if found and index.exists():
        try:
            proc = subprocess.run(
                [bin_name, "session-start", "--project", os.environ.get("BRAIN_PROJECT", "hermes")],
                capture_output=True,
                text=True,
                timeout=15,
                env=child_env(store),
            )
            if proc.returncode == 0:
                payload = json.loads(proc.stdout)
                print(f"memories      : {payload.get('memory_count', '?')}")
                print(f"pinned        : {len(payload.get('pinned') or [])}")
                print(f"skills        : {len(payload.get('skills_index') or [])}")
        except (OSError, subprocess.TimeoutExpired, ValueError):
            print("memories      : (could not query)")
    return 0


def _cmd_recall(args) -> int:
    provider = BrainMemoryProvider()
    provider.initialize("cli", hermes_home=str(resolve_hermes_home()), agent_context="cli")
    print(
        provider.handle_tool_call(
            "brain_recall",
            {"query": " ".join(args.query), "reinforce": False},
        )
    )
    return 0


def _dispatch(args) -> int:
    command = getattr(args, "brain_command", None)
    if command == "status":
        return _cmd_status(args)
    if command == "recall":
        return _cmd_recall(args)
    print("usage: hermes memory {status|recall <query>}")
    return 1


def register_cli(subparser) -> None:
    """Attach brain subcommands to an argparse subparser (in-tree use only —
    Hermes exposes no CLI hook to user-installed memory providers)."""
    subs = subparser.add_subparsers(dest="brain_command")
    subs.add_parser("status", help="Show Brain Memory store status")
    recall = subs.add_parser("recall", help="Recall memories from this profile's store")
    recall.add_argument("query", nargs="+", help="What to recall")
    subparser.set_defaults(func=_dispatch)


def main(argv=None) -> int:
    import argparse

    parser = argparse.ArgumentParser(
        prog="brain-provider",
        description="Brain Memory provider diagnostics (standalone)",
    )
    register_cli(parser)
    args = parser.parse_args(argv)
    return _dispatch(args)


if __name__ == "__main__":
    raise SystemExit(main())
