#!/usr/bin/env bash
cd "$(dirname "$0")/.." && nohup node desktop/aethryn-tray.js >/dev/null 2>&1 &
echo "Aethryn started in the system tray."
