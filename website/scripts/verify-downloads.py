"""Verify the ZIPs in the static site that Wrangler is about to publish."""

from pathlib import Path
from zipfile import ZipFile

website = Path(__file__).resolve().parents[1]
source = website.parent / "integrations" / "claude-skill"
skill = source / "brain-memory" / "SKILL.md"
packages = {
    "brain-memory-skill.zip": {"brain-memory/SKILL.md": skill},
    "brain-memory-plugin.zip": {
        "brain-memory/skills/brain-memory/SKILL.md": skill,
        "brain-memory/.mcp.json": source / "plugin" / ".mcp.json",
        "brain-memory/.claude-plugin/plugin.json": source / "plugin" / ".claude-plugin" / "plugin.json",
    },
}

for name, expected in packages.items():
    with ZipFile(website / "out" / "downloads" / name) as archive:
        members = [entry.filename for entry in archive.infolist() if not entry.is_dir()]
        if sorted(members) != sorted(expected):
            raise SystemExit(f"{name}: unexpected or missing archive members")
        for member, origin in expected.items():
            if archive.read(member) != origin.read_bytes():
                raise SystemExit(f"{name}: {member} differs from {origin}")
    print(f"Verified {name}")
