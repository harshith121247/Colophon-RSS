#!/bin/bash
# Copies the last commit of main into the public repository, as one commit without our history
# (the history carries a personal email address). docs/private stays out.
#
#   tooling/publish/publish.sh <folder with a clone of the public repository> "<what changed>"
#
# Prepares the commit and stops; pushing is a separate, deliberate step.
set -euo pipefail
target=$(cd "${1:?folder of the public clone?}" && pwd)
message=${2:?what changed?}
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
[ -d "$target/.git" ] || { echo "$target is not a git clone"; exit 1; }
[ "$target" != "$PWD" ] || { echo 'that is this repository'; exit 1; }

patterns=$PWD/docs/private/never-publish.txt
# Without a list, or with an empty line (which matches everything), the check would mean nothing.
[ -s "$patterns" ] && ! grep -qE '^[[:space:]]*$' "$patterns" || { echo "check $patterns"; exit 1; }

find "$target" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
git archive main | tar -x -C "$target" --exclude='docs/private'
cd "$target"

# The last look before strangers see it. What to look for is private itself, so the list lives in
# docs/private (one pattern a line) and is only named here.
if grep -rnIiE -f "$patterns" --exclude-dir=.git .; then
  echo 'Private details found above. Nothing was committed.'
  exit 1
fi
gitleaks dir --no-banner --redact .
git add --all
git commit --message "$message"
[[ $(git log -1 --format='%ae %ce') =~ ^[^\ ]+@users\.noreply\.github\.com\ [^\ ]+@users\.noreply\.github\.com$ ]] || {
  echo 'The commit carries the wrong email address. Set user.email in the public clone.'
  exit 1
}
echo 'Ready to push.'
