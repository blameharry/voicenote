# Set up VoiceNote (instructions for an AI agent)

You are setting up VoiceNote on the user's Mac: a menu bar app where holding ⌥⌘R records, and releasing transcribes the audio (Groq Whisper) to the clipboard. Follow these steps in order. Stop and tell the user if any step fails.

## 1. Check prerequisites

- macOS 14 or newer: `sw_vers -productVersion`
- Xcode command line tools: `xcode-select -p`. If missing, run `xcode-select --install` and wait for the user to finish the installer.
- Node 20 or newer **at `/opt/homebrew/bin/node` or `/usr/local/bin/node`**. The app only looks in those two places, so a Node from nvm, fnm or volta alone will not work. If neither path exists, install with `brew install node`.

## 2. Get the code

```sh
git clone https://github.com/blameharry/voicenote.git ~/voicenote
cd ~/voicenote
```

If the user prefers another location, use that instead.

## 3. Store the Groq API key in the Keychain

Ask the user for a Groq API key (they can create one at https://console.groq.com/keys). Then run:

```sh
security add-generic-password -U -s groq-api-key -a "$USER" -w 'THE_KEY'
```

Never write the key to a file, a `.env`, shell history notes, or any commit. The app reads it from the Keychain only.

## 4. Build and launch

```sh
./mac/build.sh && open -a VoiceNote
```

This builds `/Applications/VoiceNote.app` and starts it in the menu bar. The app also runs the voice inbox server on port 3898.

Verify the server: `curl -sf http://localhost:3898 >/dev/null && echo ok`. If it fails, read `~/Library/Application Support/VoiceNote/server.log`.

## 5. Hand over to the user

Tell the user to:

1. Hold ⌥⌘R anywhere, say something, and let go. macOS asks for microphone access the first time: allow it.
2. Wait for "Transcribing..." in the pill at the top of the screen to finish, then paste. The transcript is on the clipboard.
3. Open http://localhost:3898 (or use the menu bar icon) for the voice inbox: long recordings, and every past transcript.

No Accessibility permission is needed.

Optional: deliver every note to an HTTP API or a folder by editing the outbox config (menu bar: Edit Outbox Config). See the Outbox section in README.md.
