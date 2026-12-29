#!/bin/sh
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null || { echo "Node.js가 필요합니다. https://nodejs.org 에서 LTS 버전을 설치하세요."; exit 1; }
[ -d node_modules ] || npm install --omit=dev
exec node bin/remocon.mjs "$@"
