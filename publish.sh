#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
[[ $(git remote get-url --push origin) == https://github.com/dsactivi-2/happy-codex-stack.git ]] || { echo "Ziel prüfen"; exit 1; }
[[ $(git branch --show-current) == main && -z $(git status --porcelain) ]] || { echo "Bitte auf main wechseln und offene Änderungen committen."; exit 1; }
bash tests/check.sh
git push -u origin main
