#!/bin/sh
# Copies the root config.js into the extension and the join page.
cd "$(dirname "$0")" || exit 1
cp config.js extension/config.js && cp config.js web/config.js && echo "config.js copied to extension/ and web/"
