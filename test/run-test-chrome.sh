#!/bin/sh
# macOS/Linux version of run-test-chrome.cmd (see test/README.md).
DIR="$(cd "$(dirname "$0")" && pwd)"
CHROME="${CHROME:-$(command -v google-chrome || command -v chromium || echo '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')}"
exec "$CHROME" --user-data-dir="${TMPDIR:-/tmp}/crewcam-test-profile" \
  --use-fake-device-for-media-stream --use-fake-ui-for-media-stream \
  --autoplay-policy=no-user-gesture-required \
  "file://$DIR/mock-ometv.html" "file://$DIR/../web/join.html"
