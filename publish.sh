#!/usr/bin/env bash
# Builds the website and pushes it: source to main, the built site to gh-pages.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
[[ -z $(git status --porcelain) ]] || { echo "Commit your changes first."; exit 1; }
if grep -q localhost web/public/config.json; then
  echo "web/public/config.json points to localhost, which visitors can't reach. Run ./setup.sh without --local first."
  exit 1
fi
cd web
[[ -d node_modules ]] || npm ci
npm run build
touch dist/.nojekyll
cd ..
git push -u origin HEAD:main
index=$(mktemp -u)
tree=$(cd web/dist && export GIT_INDEX_FILE=$index GIT_DIR=../../.git GIT_WORK_TREE=. && git add -Af . && git write-tree)
rm -f "$index"
commit=$(git commit-tree "$tree" -m "Publish $(git rev-parse --short HEAD)")
git push -f origin "$commit:refs/heads/gh-pages"
git remote get-url origin | sed -nE 's#.*github\.com[:/]([^/]+)/([^/]+)$#\1 \2#p' | while read -r owner repo; do
  echo "Published. In a minute or two: https://$(tr '[:upper:]' '[:lower:]' <<<"$owner").github.io/${repo%.git}/"
done
