#!/bin/zsh
# Installs the root :80 proxy so http://voice-inbox.localhost reaches the app on :3898.
set -euo pipefail

project_dir="${0:A:h:h}"
install_dir="/Library/Application Support/VoiceNote"
label="local.voicenote.proxy"
daemon_plist="/Library/LaunchDaemons/$label.plist"

sudo /usr/bin/install -d -o root -g wheel -m 755 "$install_dir"
sudo /usr/bin/install -o root -g wheel -m 755 "$project_dir/scripts/proxy.py" "$install_dir/proxy.py"
sudo /usr/bin/install -o root -g wheel -m 644 "$project_dir/launchd/$label.plist" "$daemon_plist"
sudo /bin/launchctl bootout "system/$label" 2>/dev/null || true
sudo /bin/launchctl bootstrap system "$daemon_plist"
sudo /bin/launchctl enable "system/$label"

echo "Ready: http://voice-inbox.localhost"
