#!/bin/sh
# Restarts a Mac that runs the bot once it has been up for two weeks: at night, and only while the bot has nothing to do.
# macOS stops freeing network ports after about 49.7 days without a restart; from then on the bot cannot reconnect.
#
#   sudo sh deploy/launchd/restart.sh install     checks every night at 5:00 (a system daemon, with a copy of this file)
#   sudo sh deploy/launchd/restart.sh uninstall
#   sh deploy/launchd/restart.sh check            says what it would do now; restarts nothing
#
# The bot starts when its user is signed in, so without automatic login the Mac is left alone: nothing would come back.
set -eu
DAYS=14            # up this long: due
WAIT_MIN=180       # how long one night waits for a quiet moment; the next night tries again
AWAY_S=1800        # nobody has touched the Mac's keyboard or mouse for this long
LABEL=com.bedrockbot.restart
PLIST=/Library/LaunchDaemons/$LABEL.plist
COPY="/Library/Application Support/BedrockBot/restart.sh"

say() { echo "$(date '+%F %T') $*"; }
days_up() { echo $((($(date +%s) - $(sysctl -n kern.boottime | sed 's/^{ sec = \([0-9]*\).*/\1/')) / 86400)); }

# Why the bot would not come back by itself, or nothing.
stays_off() {
  [ "$(defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser 2>/dev/null)" = "$1" ] && [ -e /etc/kcpassword ] && return
  echo "automatic login is not on for $1"
}

# What has to end first, or nothing. A bot that does not answer is no reason to wait: a restart may help it.
busy() {
  status=$(curl -s -m 5 "http://127.0.0.1:$1/metrics" || true)
  if [ -n "$status" ] && ! echo "$status" | grep -q '"processes": \[\]'; then echo "the bot is working"; return; fi
  if pgrep -qf vitest; then echo "tests are running"; return; fi
  idle=$(ioreg -c IOHIDSystem | awk '/"HIDIdleTime"/ {print int($NF / 1000000000); exit}')
  if [ "${idle:-$AWAY_S}" -lt "$AWAY_S" ]; then echo "someone is using the Mac"; fi
}

need_root() { [ "$(id -u)" = 0 ] || { echo "restart.sh $1 needs sudo" >&2; exit 2; }; }
port_of() { p=$(sed -n 's/.*"healthPort": *\([0-9]*\).*/\1/p' "$1/.bedrockbot/config.json" 2>/dev/null | head -1); echo "${p:-9465}"; }

case "${1:-}" in
  run)
    up=$(days_up)
    [ "$up" -ge "$DAYS" ] || exit 0
    off=$(stays_off "$2")
    if [ -n "$off" ]; then say "up $up days, not restarted: $off"; exit 0; fi
    i=0
    while why=$(busy "$3"); [ -n "$why" ]; do
      i=$((i + 1))
      if [ "$i" -gt "$WAIT_MIN" ]; then say "up $up days, not restarted tonight: $why"; exit 0; fi
      sleep 60
    done
    say "up $up days: restarting"
    /sbin/shutdown -r now
    ;;
  check)
    user=$(id -un)
    up=$(days_up)
    off=$(stays_off "$user")
    why=$(busy "$(port_of "$HOME")")
    echo "up $up days; due from day $DAYS"
    echo "after a restart: ${off:-the bot comes back by itself}"
    echo "now: ${why:-quiet, a restart would disturb nothing}"
    if [ -e "$PLIST" ]; then echo "the nightly check is installed"; else echo "the nightly check is not installed"; fi
    ;;
  install)
    need_root install
    user=${SUDO_USER:?run it with sudo as the user the bot runs as}
    home=$(dscl . -read "/Users/$user" NFSHomeDirectory | sed 's/^NFSHomeDirectory: //')
    mkdir -p "$(dirname "$COPY")"
    # a copy only root can change: what root runs every night must not be a file others can edit
    install -o root -g wheel -m 755 "$0" "$COPY"
    cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/sh</string><string>$COPY</string><string>run</string><string>$user</string><string>$(port_of "$home")</string></array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>5</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>/var/log/bedrockbot-restart.log</string>
  <key>StandardErrorPath</key><string>/var/log/bedrockbot-restart.log</string>
</dict>
</plist>
EOF
    chown root:wheel "$PLIST"; chmod 644 "$PLIST"
    launchctl bootout "system/$LABEL" 2>/dev/null || true
    launchctl bootstrap system "$PLIST"
    echo "installed: every night at 5:00, a restart from day $DAYS on"
    off=$(stays_off "$user")
    if [ -n "$off" ]; then echo "but $off, so it will not restart yet (System Settings, Users & Groups)"; fi
    ;;
  uninstall)
    need_root uninstall
    launchctl bootout "system/$LABEL" 2>/dev/null || true
    rm -f "$PLIST" "$COPY"
    echo "removed"
    ;;
  *) sed -n '2,9p' "$0"; exit 2 ;;
esac
