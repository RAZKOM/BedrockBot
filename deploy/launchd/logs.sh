#!/bin/sh
# Keeps the bot's log small on a Mac: over 50 MB it is packed (.1.gz, the newest, to .4.gz) and starts again empty.
#
#   sh deploy/launchd/logs.sh install       every night at 4:40 (an agent of this user, no sudo)
#   sh deploy/launchd/logs.sh uninstall
#   sh deploy/launchd/logs.sh run [file]    now
#
# launchd holds the file open and only ever adds to its end, so it is emptied in place: a renamed one would go on growing.
set -eu
MAX=${BEDROCKBOT_LOG_MAX:-52428800}
KEEP=4
LABEL=com.bedrockbot.logs
PLIST=$HOME/Library/LaunchAgents/$LABEL.plist

case "${1:-}" in
  run)
    log=${2:-$HOME/.bedrockbot/logs/realm-console.log}
    [ -f "$log" ] || exit 0
    [ "$(wc -c < "$log")" -gt "$MAX" ] || exit 0
    gzip -c "$log" > "$log.new.gz"      # fails on a full disk: the log then stays as it is
    i=$KEEP
    while [ "$i" -gt 1 ]; do
      if [ -f "$log.$((i - 1)).gz" ]; then mv -f "$log.$((i - 1)).gz" "$log.$i.gz"; fi
      i=$((i - 1))
    done
    mv -f "$log.new.gz" "$log.1.gz"
    : > "$log"
    ;;
  install)
    script=$(cd "$(dirname "$0")" && pwd)/logs.sh
    cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>$script</string><string>run</string></array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>4</integer><key>Minute</key><integer>40</integer></dict>
</dict>
</plist>
EOF
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    echo "installed: every night at 4:40"
    ;;
  uninstall)
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "removed"
    ;;
  *) sed -n '2,7p' "$0"; exit 2 ;;
esac
