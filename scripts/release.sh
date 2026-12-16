#!/usr/bin/env bash
# Tags the next release (E19-S03). The version follows SemVer from the Conventional Commits since the last release
# (cliff.toml): feat → minor, fix or perf → patch, ! or BREAKING CHANGE → major; other types alone release nothing.
# Pushing the tag starts the Release images workflow (E22-S02). Once it's finished, deploy that version on the server
# with deploy/deploy.sh <version> (the changelog page then shows the release), and close its milestone in Forgejo, so
# linked tickets say "Released in …". A bare deploy/deploy.sh would build main instead of the release.
# Run in your clone, on main as it is on GitHub:   scripts/release.sh   (it shows what's in it and asks first)
#   scripts/release.sh --patch   an in-between release: bump only the patch number (v1.4.0 → v1.4.1), even if the
#                                changes hold features, while a bigger release is still being built under the next
#                                minor's milestone (owner, 2026-12-08: in-between deploys before 1.5.0 are 1.4.x).
set -euo pipefail
cd "$(dirname "$0")/.."
patch_only=
case ${1:-} in
  "") ;;
  --patch) patch_only=1 ;;
  *) echo "Usage: scripts/release.sh [--patch]" >&2; exit 2 ;;
esac
cliff() { docker run --rm --user "$(id -u):$(id -g)" -v "$PWD":/app -w /app orhunp/git-cliff:2.14.2 "$@"; }

git fetch --quiet --tags origin
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "Release from main as it is on GitHub: git switch main && git pull" >&2; exit 1; }
last=$(git describe --tags --abbrev=0 --match 'v[0-9]*' 2>/dev/null || true)
[ -n "$last" ] || { echo "No release yet: tag the first one, v1.0.0 (E19-S03 story guide)." >&2; exit 1; }
next=$(cliff --bumped-version 2>/dev/null)
[ "$next" != "$last" ] || { echo "Nothing to release since $last: no feat, fix, perf or breaking change." >&2; exit 1; }
if [ -n "$patch_only" ]; then
  [ "${next%%.*}" = "${last%%.*}" ] || { echo "These changes include a breaking change ($next): an in-between --patch release can't carry it." >&2; exit 1; }
  [[ $last =~ ^v([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || { echo "Can't read the last release, $last, as vX.Y.Z." >&2; exit 1; }
  next="v${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.$((BASH_REMATCH[3] + 1))"
fi

echo "Next release: $next (after $last). What users will see:"
# --first-parent: one line per pull request, squashed or merged with a merge commit (whose own commits stay out)
git log --first-parent --format='  %s' "$last..HEAD" | grep -E '^  (feat|fix|perf)(\(|!|:)' || true
read -rp "Tag $next on $(git rev-parse --short HEAD) and push it? [y/N] " answer
[ "$answer" = y ] || { echo "Nothing done."; exit 0; }
git tag -a "$next" -m "Clubroom App $next"
git push origin "$next"
major_note=""
[ "${next%%.*}" = "${last%%.*}" ] || major_note=" --major (a new major version: only after its review)"
echo "Tagged $next: the Release images workflow is building it (GitHub › Actions)."
echo "Once it's finished, on the server: deploy/deploy.sh $next$major_note"
if [ -n "$patch_only" ]; then
  echo "An in-between release: keep the next minor's milestone open in Forgejo."
else
  echo "Then close the $next milestone in Forgejo."
fi
