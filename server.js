const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const PORT = Number(process.env.PORT || 3898);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(require('node:os').homedir(), 'Library/Application Support/VoiceNote/data');
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const AUDIO_EXTENSIONS = new Map([
  ['audio/webm', 'webm'],
  ['audio/ogg', 'ogg'],
  ['audio/mp4', 'm4a'],
  ['audio/mpeg', 'mp3'],
  ['audio/wav', 'wav'],
]);
const AUDIO_TYPES = new Map([...AUDIO_EXTENSIONS].map(([type, ext]) => [`.${ext}`, type]));
const AUDIO_FILE = /^chunk-\d+\.(webm|ogg|m4a|mp3|wav)$/;

fs.mkdirSync(DATA_DIR, { recursive: true });

let cachedApiKey;

function groqApiKey() {
  if (cachedApiKey) return cachedApiKey;
  try {
    cachedApiKey = execFileSync('/usr/bin/security', [
      'find-generic-password', '-s', 'groq-api-key', '-w',
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    throw new Error('Groq API key not found in macOS Keychain service "groq-api-key"');
  }
  if (!cachedApiKey) throw new Error('The "groq-api-key" Keychain item is empty');
  return cachedApiKey;
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function safeId(value) {
  return /^[a-zA-Z0-9-]{1,80}$/.test(value || '') ? value : null;
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_AUDIO_BYTES) throw new Error('Audio chunk exceeds Groq\'s 25 MB limit');
    chunks.push(chunk);
  }
  if (!size) throw new Error('Audio chunk is empty');
  return Buffer.concat(chunks);
}

async function transcribe(buffer, mimeType, filename) {
  const form = new FormData();
  form.set('file', new Blob([buffer], { type: mimeType }), filename);
  form.set('model', 'whisper-large-v3-turbo');
  form.set('response_format', 'json');
  form.set('language', 'en');

  const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${groqApiKey()}` },
    body: form,
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Groq transcription failed (${response.status}): ${detail.slice(0, 500)}`);
  }
  const result = await response.json();
  if (typeof result.text !== 'string' || !result.text.trim()) {
    throw new Error('Groq returned an empty transcription');
  }
  return result.text.trim();
}

// Uploads (and retries) currently talking to Groq; /api/notes/clear waits for zero so it never moves a dir mid-write
let inFlight = 0;

async function transcribeAndSave(sessionDir, audioFile, buffer, mimeType) {
  inFlight += 1;
  try {
    const text = await transcribe(buffer, mimeType, audioFile);
    const base = audioFile.slice(0, audioFile.indexOf('.'));
    fs.writeFileSync(path.join(sessionDir, `${base}.txt`), `${text}\n`);
    fs.unlinkSync(path.join(sessionDir, audioFile)); // transcript saved, audio no longer needed (kept only on failure)
    return text;
  } finally {
    inFlight -= 1;
  }
}

async function handleChunk(req, res, url) {
  const sessionId = safeId(url.searchParams.get('session'));
  const index = Number(url.searchParams.get('index'));
  const mimeType = (req.headers['content-type'] || '').split(';')[0];
  const extension = AUDIO_EXTENSIONS.get(mimeType);

  if (!sessionId || !Number.isInteger(index) || index < 1) {
    return json(res, 400, { error: 'Invalid session or chunk index' });
  }
  if (!extension) return json(res, 415, { error: `Unsupported audio type: ${mimeType || 'missing'}` });

  const buffer = await readBody(req);
  const sessionDir = path.join(DATA_DIR, sessionId);
  const filename = `chunk-${String(index).padStart(3, '0')}.${extension}`;
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(path.join(sessionDir, filename), buffer);
  const text = await transcribeAndSave(sessionDir, filename, buffer, mimeType);
  return json(res, 201, { index, text, audio: null });
}

// POST /api/chunks/retry?session=<id>&index=<n>: re-sends audio kept from a failed transcription
async function retryChunk(res, url) {
  const sessionId = safeId(url.searchParams.get('session'));
  const index = Number(url.searchParams.get('index'));
  if (!sessionId || !Number.isInteger(index) || index < 1) {
    return json(res, 400, { error: 'Invalid session or chunk index' });
  }
  const sessionDir = path.join(DATA_DIR, sessionId);
  const prefix = `chunk-${String(index).padStart(3, '0')}.`;
  const audio = fs.existsSync(sessionDir) && fs.readdirSync(sessionDir).find((f) => AUDIO_FILE.test(f) && f.startsWith(prefix));
  if (!audio) return json(res, 404, { error: 'No saved audio for this chunk' });
  const text = await transcribeAndSave(sessionDir, audio, fs.readFileSync(path.join(sessionDir, audio)), AUDIO_TYPES.get(path.extname(audio)));
  return json(res, 200, { index, text, audio: null });
}

// Every chunk on disk, oldest first: [{ noteId, index, text, audio }]. Shared by every browser and VoiceNote.app.
// text null = transcription failed and the audio is waiting for a retry.
// noteId prefix says where it came from: note-* = web app, hotkey-* = VoiceNote.app (Option+Command+R).
function listNotes(dir = DATA_DIR) {
  const out = [];
  for (const noteId of fs.readdirSync(dir).filter((n) => safeId(n) && fs.statSync(path.join(dir, n)).isDirectory()).sort()) {
    const files = fs.readdirSync(path.join(dir, noteId)).sort();
    const indexes = new Set(files.map((f) => /^chunk-(\d+)\.(txt|webm|ogg|m4a|mp3|wav)$/.exec(f)?.[1]).filter(Boolean));
    for (const n of [...indexes].sort()) {
      const base = `chunk-${n}`;
      const audio = files.find((f) => AUDIO_FILE.test(f) && f.startsWith(`${base}.`)) || null;
      const hasText = files.includes(`${base}.txt`);
      const text = hasText ? fs.readFileSync(path.join(dir, noteId, `${base}.txt`), 'utf8').trim() : null;
      out.push({ noteId, index: Number(n), text, audio });
    }
  }
  return out;
}

// GET /audio/<noteId>/chunk-001.m4a
// ponytail: whole-file responses, no Range support; add Range if seeking in long chunks matters
function serveAudio(res, url) {
  const [, , noteId, file] = url.pathname.split('/');
  if (!safeId(noteId) || !AUDIO_FILE.test(file || '')) return json(res, 404, { error: 'Not found' });
  const target = path.join(DATA_DIR, noteId, file);
  if (!fs.existsSync(target)) return json(res, 404, { error: 'Not found' });
  res.writeHead(200, { 'Content-Type': AUDIO_TYPES.get(path.extname(file)), 'Content-Length': fs.statSync(target).size });
  fs.createReadStream(target).pipe(res);
}

function serveStatic(req, res, url) {
  const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
  const target = path.resolve(PUBLIC_DIR, `.${pathname}`);
  if (!target.startsWith(`${PUBLIC_DIR}${path.sep}`) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
    res.writeHead(404);
    return res.end('Not found');
  }
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
  res.writeHead(200, { 'Content-Type': `${types[path.extname(target)] || 'application/octet-stream'}; charset=utf-8` });
  fs.createReadStream(target).pipe(res);
}

// Only answer requests addressed to this machine by name (blocks DNS rebinding), and only accept
// browser POSTs from our own pages (blocks other sites from clearing or uploading). VoiceNote.app sends no Origin.
const ALLOWED_HOSTS = new Set(['localhost', '127.0.0.1', 'voice-inbox.localhost']);
const hostnameOf = (value) => { try { return new URL(value).hostname; } catch { return null; } };

function trusted(req) {
  if (!ALLOWED_HOSTS.has(hostnameOf(`http://${req.headers.host || ''}`))) return false;
  if (req.method !== 'GET' && req.headers.origin !== undefined) return ALLOWED_HOSTS.has(hostnameOf(req.headers.origin));
  return true;
}

const server = http.createServer(async (req, res) => {
  if (!trusted(req)) return json(res, 403, { error: 'Forbidden' });
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (req.method === 'POST' && url.pathname === '/api/chunks') {
      return await handleChunk(req, res, url);
    }
    if (req.method === 'POST' && url.pathname === '/api/chunks/retry') return await retryChunk(res, url);
    if (req.method === 'GET' && url.pathname === '/api/notes') return json(res, 200, listNotes());
    // POST, not DELETE: the :80 proxy only forwards GET/POST. Archives, never deletes: data -> data-cleared-<ms>
    if (req.method === 'POST' && url.pathname === '/api/notes/clear') {
      if (inFlight) return json(res, 409, { error: 'A transcription is still running. Try again once it finishes.' });
      fs.renameSync(DATA_DIR, `${DATA_DIR}-cleared-${Date.now()}`);
      fs.mkdirSync(DATA_DIR, { recursive: true });
      return json(res, 200, { ok: true });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/audio/')) return serveAudio(res, url);
    if (req.method === 'GET') return serveStatic(req, res, url);
    json(res, 405, { error: 'Method not allowed' });
  } catch (error) {
    console.error(error);
    json(res, error.message.includes('25 MB') ? 413 : 500, { error: error.message });
  }
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`VoiceNote → http://localhost:${PORT}`));
  // VoiceNote.app holds the write end of our stdin; it closes on any app exit (quit, crash, kill -9), so we go too
  if (process.env.EXIT_WITH_PARENT) process.stdin.on('end', () => process.exit(0)).resume();
}

module.exports = { safeId, groqApiKey, listNotes, trusted, server };
