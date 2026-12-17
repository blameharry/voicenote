# voicenote

Talk for as long as you want and get the text back. A macOS menu bar app plus a small local web app, transcribed by Groq Whisper (`whisper-large-v3-turbo`).

![VoiceNote demo: hold ⌥⌘R to record, release to transcribe to your clipboard](docs/demo.gif)

**[See it on the web](https://blameharry.github.io/voicenote/)** · **Setup:** give your AI agent this prompt: `Set up VoiceNote on my Mac by following https://github.com/blameharry/voicenote/blob/main/SETUP.md` (or follow [SETUP.md](SETUP.md) yourself).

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

## Outbox

Every finished note (a hotkey recording, or a web note after Finish) is also delivered to each destination in `~/Library/Application Support/VoiceNote/outbox.json` (menu bar: Edit Outbox Config). Transcript only, no audio.

```json
{
  "destinations": [
    {
      "type": "http",
      "url": "https://something.example/api/notes/",
      "headers": { "api-key": "{{keychain.this-thing-key}}" },
      "body": { "notes": "{{voicenote.text}}", "madeAt": "{{voicenote.createdAt}}" }
    },
    { "type": "folder", "path": "~/Notes/Voice" }
  ]
}
```

- `{{keychain.<service>}}` reads a Keychain item: `security add-generic-password -s this-thing-key -a "$USER" -w '...'`
- `{{voicenote.<field>}}`: `id`, `text`, `source` (hotkey or web), `createdAt` (ISO time)
- HTTP: `method` defaults to POST, the body is sent as JSON (defaults to the whole note), any 2xx counts as delivered.
- Folder: one `YYYY-MM-DD_HH-mm-ss.md` per note with a small front matter block.
- Failed sends stay in `outbox/` and retry every minute. `GET /api/outbox` shows what is waiting and why.

## Develop

```sh
npm run dev   # server on :3898, restarts on change
npm test
```

No dependencies. `server.js` is plain Node, `public/` is plain HTML, CSS and JS, and `mac/VoiceNote.swift` is a single SwiftUI file.
