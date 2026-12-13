# Outbox design

## Intent
Each finished voice note (hotkey or web) gets delivered beyond the inbox: to any HTTP API, to a folder, or both. Transcript only, no audio.

## Decisions (Harshit)
- Transcript only; one delivery per finished note, not per chunk.
- Generic HTTP destination: URL, method, headers and body are user templates filled from `{{keychain.<service>}}` and `{{voicenote.<field>}}`.
- Approach A: one hand-edited config file, no settings UI.

## Approaches considered
- A. Config file `~/Library/Application Support/VoiceNote/outbox.json` (picked: smallest, UI can be added on top later).
- B. Same file plus a web settings form (3x code for a file edited rarely).
- C. Swift settings window (rejected: sending logic lives in server.js).

## Design (my calls, marked)
- Note fields: `id`, `text` (chunks joined by blank lines), `source` (`hotkey`|`web`), `createdAt` (ISO).
- "Finished": the final chunk upload carries `last=1` (web Finish, every hotkey upload). The server writes `data/<note>/finished` with the chunk count. Once every chunk 1..count has a transcript (including after a retry), the note is snapshotted to `outbox/<note>.json` exactly once (`queued` marker).
- Each job tracks which destinations succeeded; failures retry every 60 s and on server start. Destination key: `name`, else `url`, else `path`. New destinations only apply to notes still queued.
- HTTP: default method POST, default `Content-Type: application/json`, body is the rendered template (defaults to the note itself), values JSON-encoded so transcripts cannot break the payload. 2xx = delivered. 30 s timeout.
- Folder: `~` expanded, one `YYYY-MM-DD_HH-mm-ss.md` per note with a small front matter block; idempotent on retry.
- Server writes an example `outbox.json` on first start; menu bar gets "Edit Outbox Config". `GET /api/outbox` shows pending jobs and last errors.

## Non-goals
Audio delivery, per-chunk delivery, settings UI, backoff.
