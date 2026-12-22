#!/usr/bin/env bash
# Says when the nginx entry on the server differs from the one in the repository.
#
# deploy/nginx-mcp-origin.conf is installed by hand (deploy/README.md), so a change
# to it reaches the server only when someone copies it. A deploy runs this to say
# when that has not happened. It changes nothing.
#
#   check-origin-entry.sh <the repository's file> <the installed file>
#
# Exit 0 and no output when they are the same, or when the repository has no such
# file. Exit 1 with a warning when they differ or nothing is installed.
set -u
expected="${1:?give the file from the repository}"
installed="${2:?give the installed file}"

[ -f "$expected" ] || exit 0
if [ ! -f "$installed" ]; then
  echo "warning: the nginx entry for Cloudflare is not installed ($installed is missing)." >&2
  echo "         Install $expected there: see connector/deploy/README.md." >&2
  exit 1
fi
cmp -s "$expected" "$installed" && exit 0
echo "warning: the nginx entry on the server differs from the repository's." >&2
echo "         repository: $expected" >&2
echo "         installed:  $installed" >&2
echo "         To see how: diff \"$expected\" \"$installed\"" >&2
echo "         To install: cp \"$expected\" \"$installed\" && nginx -t && systemctl reload nginx" >&2
exit 1
