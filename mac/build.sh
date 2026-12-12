#!/bin/sh
# Builds /Applications/VoiceNote.app (hotkey recorder + notch + bundled voice-inbox server). Usage: ./build.sh && open -a VoiceNote
set -e
cd "$(dirname "$0")"
APP=/Applications/VoiceNote.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
swiftc -O -parse-as-library VoiceNote.swift -o "$APP/Contents/MacOS/VoiceNote"
# Bundle the voice-inbox server + web app; VoiceNote.app runs it on :3898
mkdir -p "$APP/Contents/Resources/server"
cp -R ../server.js ../package.json ../public "$APP/Contents/Resources/server/"
cat > "$APP/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>local.voicenote</string>
  <key>CFBundleName</key><string>VoiceNote</string>
  <key>CFBundleExecutable</key><string>VoiceNote</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.1.0</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>VoiceNote records audio when you press Start Recording.</string>
</dict></plist>
EOF
# Stable self-signed identity keeps mic + Keychain approvals across rebuilds; ad hoc fallback re-prompts
ID="VoiceNote Local"
security find-certificate -c "$ID" >/dev/null 2>&1 || ID=-
codesign --force -s "$ID" "$APP"
echo "Built $APP"
