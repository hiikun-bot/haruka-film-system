#!/bin/bash
# マインドマップの声・AIの道具を、このMacに入れる・入れ替える（README.md）
set -euo pipefail
FROM="$(cd "$(dirname "$0")" && pwd)"
TO="$HOME/Library/Application Support/mindmap-mac"
LABEL="com.harukafilm.koe-mindmap"
mkdir -p "$TO"
for f in server brain ask; do node --check "$FROM/$f.mjs"; done
# 話している・相談している途中なら、入れ替えない
PID="$(launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | awk '/^\tpid = /{print $3}' || true)"
if [ -n "$PID" ] && [ -n "$(lsof -nP -a -p "$PID" -iTCP:3479 -sTCP:ESTABLISHED -t 2>/dev/null || true)" ] && [ "${1:-}" != "--force" ]; then
  echo "いま使われています。終わってから、もう一度実行してください（分かって行うときは --force）"; exit 1
fi
cp "$FROM"/{server,brain,ask}.mjs "$TO/"
launchctl kickstart -k "gui/$(id -u)/$LABEL"
for _ in 1 2 3 4 5 6 7 8 9 10; do curl -sf http://localhost:3479/voice/state >/dev/null && { echo "入れ替えました"; exit 0; }; sleep 1; done
echo "起動しませんでした。~/Library/Logs/koe-mindmap.log を見てください"; exit 1
