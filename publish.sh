#!/usr/bin/env bash
# Builds the site and pushes it: source to main, the built site to gh-pages.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
[[ -z $(git status --porcelain) ]] || { echo "Commit your changes first."; exit 1; }
npm run build
touch dist/.nojekyll
git push -u origin main
tree=$(GIT_INDEX_FILE=$(mktemp -u) bash -c 'git --work-tree=dist add -Af . && git write-tree')
commit=$(git commit-tree "$tree" -m "Publish $(git rev-parse --short HEAD)")
git push -f origin "$commit:refs/heads/gh-pages"
