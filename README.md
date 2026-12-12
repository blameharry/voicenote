# voicenote

Talk for as long as you want and get the text back. A macOS menu bar app plus a small local web app, transcribed by Groq Whisper (`whisper-large-v3-turbo`).

- **Hotkey:** hold ⌥⌘R anywhere, release, and the transcript lands on your clipboard.
- **Voice inbox (web):** long recordings split into chunks with "Next chunk", pause and resume, and a mic level check. Every transcript, from the web or the hotkey, shows up in one list you can copy from.

Everything runs on your Mac. Transcripts are saved to `~/Library/Application Support/VoiceNote/data`. Audio is deleted once its transcript is saved (it is kept only if transcription fails).

## Setup

Needs macOS 14+, Node 20+, Xcode command line tools, and a [Groq API key](https://console.groq.com/keys).

```sh
# 1. Put your Groq key in the Keychain (the server reads it from there)
security add-generic-password -s groq-api-key -a "$USER" -w 'gsk_...'

# 2. Build and launch the menu bar app (it also runs the server on :3898)
./mac/build.sh && open -a VoiceNote
```

Open the inbox at http://localhost:3898 or from the menu bar icon.

Optional: `./scripts/enable-portless-url.sh` installs a root launchd proxy so http://voice-inbox.localhost works without the port.

## Develop

```sh
npm run dev   # server on :3898, restarts on change
npm test
```

No dependencies. `server.js` is plain Node, `public/` is plain HTML, CSS and JS, and `mac/VoiceNote.swift` is a single SwiftUI file.
