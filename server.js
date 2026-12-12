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
  const base = `chunk-${String(index).padStart(3, '0')}`;
  const filename = `${base}.${extension}`;
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(path.join(sessionDir, filename), buffer);

  const text = await transcribe(buffer, mimeType, filename);
  fs.writeFileSync(path.join(sessionDir, `${base}.txt`), `${text}\n`);
  fs.unlinkSync(path.join(sessionDir, filename)); // transcript saved, audio no longer needed (kept only on failure)
  return json(res, 201, { index, text, audio: null });
}

// Every note on disk, oldest first: [{ noteId, index, text, audio }]. Shared by every browser and VoiceNote.app.
// noteId prefix says where it came from: note-* = web app, hotkey-* = VoiceNote.app (Option+Command+R).
function listNotes(dir = DATA_DIR) {
  const out = [];
  for (const noteId of fs.readdirSync(dir).filter((n) => safeId(n) && fs.statSync(path.join(dir, n)).isDirectory()).sort()) {
    const files = fs.readdirSync(path.join(dir, noteId)).sort();
    for (const file of files) {
      const m = /^(chunk-(\d+))\.txt$/.exec(file);
      if (!m) continue;
      const audio = files.find((f) => AUDIO_FILE.test(f) && f.startsWith(`${m[1]}.`)) || null;
      out.push({ noteId, index: Number(m[2]), text: fs.readFileSync(path.join(dir, noteId, file), 'utf8').trim(), audio });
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (req.method === 'POST' && url.pathname === '/api/chunks') {
      return await handleChunk(req, res, url);
    }
    if (req.method === 'GET' && url.pathname === '/api/notes') return json(res, 200, listNotes());
    // POST, not DELETE: the :80 proxy only forwards GET/POST. Archives, never deletes: data -> data-cleared-<ms>
    if (req.method === 'POST' && url.pathname === '/api/notes/clear') {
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
}

module.exports = { safeId, groqApiKey, listNotes, server };
