#!/usr/bin/env python3
"""Builds the PyPI package `brain-memory` from the published npm package.

  python build.py                     newest npm version -> dist/brain_memory-<version>-py3-none-any.whl
  python build.py --version 0.28.0    a certain npm version
  python build.py --post 1            <version>.post1, for a fix to the launcher alone
  python build.py --plan              only say whether PyPI lacks the newest npm version

The wheel holds the files npm serves, not those of this checkout, so the two
packages of one version cannot differ. Needs Python 3.12 and uv.
"""

import argparse
import base64
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
PACKAGE = HERE / "src" / "brain_memory"


def fetch(url):
    with urllib.request.urlopen(url, timeout=60) as response:
        return response.read()


def npm_release(version="latest"):
    release = json.loads(fetch(f"https://registry.npmjs.org/brain-memory/{version}"))
    if not re.fullmatch(r"\d+\.\d+\.\d+", release["version"]):
        sys.exit(f"npm version {release['version']} is a prerelease; it does not go to PyPI.")
    return release


def pypi_versions():
    """The versions on PyPI, or None while the project does not exist."""
    try:
        return set(json.loads(fetch("https://pypi.org/pypi/brain-memory/json"))["releases"])
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return None
        raise


def plan():
    """Printed as name=value for a workflow. `first` = PyPI has no such project yet."""
    version, known = npm_release()["version"], pypi_versions()
    lines = [f"version={version}", f"first={str(known is None).lower()}", f"missing={str(version not in (known or ())).lower()}"]
    print("\n".join(lines))
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as out:
            out.write("\n".join(lines) + "\n")


def unpack(release):
    data = fetch(release["dist"]["tarball"])
    algorithm, expected = release["dist"]["integrity"].split("-", 1)
    if algorithm != "sha512" or base64.b64encode(hashlib.sha512(data).digest()).decode() != expected:
        sys.exit("The npm package does not match the checksum npm lists for it.")
    target = PACKAGE / "_npm"
    shutil.rmtree(target, ignore_errors=True)
    with tarfile.open(fileobj=io.BytesIO(data)) as tar:
        for member in tar.getmembers():
            member.name = member.name.split("/", 1)[1]  # npm puts everything in package/
            tar.extract(member, target, filter="data")
    shutil.copy(target / "LICENSE", HERE / "LICENSE")
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--version", default="latest")
    parser.add_argument("--post", type=int)
    parser.add_argument("--plan", action="store_true")
    options = parser.parse_args()
    if options.plan:
        return plan()

    release = npm_release(options.version)
    version = release["version"] + (f".post{options.post}" if options.post else "")
    files = unpack(release)
    (PACKAGE / "_version.py").write_text(f'__version__ = "{version}"\n')
    shutil.rmtree(HERE / "dist", ignore_errors=True)
    subprocess.run(["uv", "build", "--wheel", "--no-sources", "--out-dir", str(HERE / "dist"), str(HERE)], check=True)

    # Git's ignore rules can drop files from a wheel without a word.
    import zipfile

    (wheel,) = (HERE / "dist").glob("*.whl")
    prefix = "brain_memory/_npm/"
    with zipfile.ZipFile(wheel) as z:
        packed = {n[len(prefix):]: z.read(n) for n in z.namelist() if n.startswith(prefix)}
    source = {p.relative_to(files).as_posix(): p.read_bytes() for p in files.rglob("*") if p.is_file()}
    if packed != source:
        sys.exit(f"The wheel and the npm package differ: {sorted(set(packed) ^ set(source)) or 'contents'}")
    print(f"{wheel.name}: {len(packed)} files, the same as npm brain-memory@{release['version']}")


if __name__ == "__main__":
    main()
