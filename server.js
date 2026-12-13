const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const PORT = Number(process.env.PORT || 3898);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(os.homedir(), 'Library/Application Support/VoiceNote/data');
const OUTBOX_DIR = path.join(path.dirname(DATA_DIR), 'outbox');
const OUTBOX_CONFIG = path.join(path.dirname(DATA_DIR), 'outbox.json');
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

const secrets = new Map();

// Any macOS Keychain generic password by service name, e.g. "groq-api-key"
function keychain(service) {
  if (!secrets.has(service)) {
    let value;
    try {
      value = execFileSync('/usr/bin/security', ['find-generic-password', '-s', service, '-w'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      throw new Error(`Keychain item "${service}" not found`);
    }
    if (!value) throw new Error(`Keychain item "${service}" is empty`);
    secrets.set(service, value);
  }
  return secrets.get(service);
}

const groqApiKey = () => keychain('groq-api-key');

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
    if (enqueueNote(path.basename(sessionDir))) flushOutbox();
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
  // last=1 marks the final chunk: once chunks 1..index all have text, the note goes to the outbox
  if (url.searchParams.get('last') === '1') fs.writeFileSync(path.join(sessionDir, 'finished'), String(index));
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

// MARK: outbox. Finished notes are delivered to every destination in outbox.json (HTTP APIs, folders).

const pad = (n) => String(n).padStart(3, '0');

// The finished note as destinations see it, or null if it is not finished or a chunk still lacks text
function buildNote(noteId, dataDir = DATA_DIR) {
  const dir = path.join(dataDir, noteId);
  const marker = path.join(dir, 'finished');
  if (!fs.existsSync(marker)) return null;
  const texts = [];
  for (let i = 1; i <= Number(fs.readFileSync(marker, 'utf8')); i += 1) {
    const file = path.join(dir, `chunk-${pad(i)}.txt`);
    if (!fs.existsSync(file)) return null;
    texts.push(fs.readFileSync(file, 'utf8').trim());
  }
  return {
    id: noteId,
    source: noteId.startsWith('hotkey-') ? 'hotkey' : 'web',
    createdAt: new Date(Number(noteId.split('-').pop()) || fs.statSync(dir).birthtimeMs).toISOString(),
    text: texts.join('\n\n'),
  };
}

// Snapshot a finished note into the outbox, exactly once per note. Returns true if it queued something.
function enqueueNote(noteId, dataDir = DATA_DIR, outboxDir = OUTBOX_DIR) {
  const note = buildNote(noteId, dataDir);
  if (!note) return false;
  try {
    fs.writeFileSync(path.join(dataDir, noteId, 'queued'), '', { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
  fs.mkdirSync(outboxDir, { recursive: true });
  fs.writeFileSync(path.join(outboxDir, `${noteId}.json`), JSON.stringify({ note, sent: [], errors: {} }, null, 2));
  return true;
}

const EXAMPLE_CONFIG = {
  destinations: [],
  examples: [
    {
      type: 'http', name: 'my api', url: 'https://something.example/api/notes/', method: 'POST',
      headers: { 'api-key': '{{keychain.this-thing-key}}' },
      body: { notes: '{{voicenote.text}}', madeAt: '{{voicenote.createdAt}}' },
    },
    { type: 'folder', path: '~/Notes/Voice' },
  ],
};

function loadDestinations(configPath = OUTBOX_CONFIG) {
  if (!fs.existsSync(configPath)) return [];
  const { destinations = [] } = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  for (const d of destinations) {
    if (d.type === 'http' && !/^https?:\/\//.test(d.url || '')) throw new Error(`outbox.json: http destination needs an http(s) url`);
    if (d.type === 'folder' && !d.path) throw new Error('outbox.json: folder destination needs a path');
    if (d.type !== 'http' && d.type !== 'folder') throw new Error(`outbox.json: unknown destination type "${d.type}"`);
  }
  return destinations;
}

const destKey = (d) => d.name || d.url || d.path;

// Fills {{keychain.<service>}} and {{voicenote.<field>}} in every string inside value
function render(value, note, secret = keychain) {
  if (typeof value === 'string') {
    return value.replace(/\{\{\s*(keychain|voicenote)\.([\w.-]+)\s*\}\}/g, (_, source, key) => {
      if (source === 'keychain') return secret(key);
      if (!Object.hasOwn(note, key)) throw new Error(`Unknown field voicenote.${key} (use ${Object.keys(note).join(', ')})`);
      return String(note[key]);
    });
  }
  if (Array.isArray(value)) return value.map((v) => render(v, note, secret));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, render(v, note, secret)]));
  return value;
}

// One markdown file per note, named by local time. Safe to repeat: an identical file counts as delivered.
function saveToFolder(folder, note) {
  const dir = folder.replace(/^~(?=\/|$)/, os.homedir());
  fs.mkdirSync(dir, { recursive: true });
  const d = new Date(note.createdAt);
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
  const body = `---\nid: ${note.id}\nsource: ${note.source}\ncreatedAt: ${note.createdAt}\n---\n\n${note.text}\n`;
  for (const name of [`${stamp}.md`, `${stamp}_${note.id}.md`]) { // second name only if two notes share a second
    const file = path.join(dir, name);
    try {
      fs.writeFileSync(file, body, { flag: 'wx' });
      return;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (fs.readFileSync(file, 'utf8') === body) return;
    }
  }
  throw new Error(`${dir} already has a different ${stamp}_${note.id}.md`);
}

async function deliver(d, note, secret = keychain) {
  if (d.type === 'folder') return saveToFolder(d.path, note);
  const headers = render(d.headers || {}, note, secret);
  if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
  const response = await fetch(render(d.url, note, secret), {
    method: d.method || 'POST',
    headers,
    body: JSON.stringify(render(d.body ?? note, note, secret)),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
}

let flushing = false;
let flushAgain = false;

// Sends every queued note to every destination it has not reached yet; a job file is deleted once all succeed.
// ponytail: fixed 60 s retry for failures, no backoff; add per-destination backoff if an API rate-limits us
async function flushOutbox({ outboxDir = OUTBOX_DIR, configPath = OUTBOX_CONFIG, secret = keychain } = {}) {
  if (flushing) { flushAgain = true; return; }
  flushing = true;
  try {
    const destinations = loadDestinations(configPath);
    const files = fs.existsSync(outboxDir) ? fs.readdirSync(outboxDir).filter((f) => f.endsWith('.json')).sort() : [];
    for (const file of files) {
      const jobPath = path.join(outboxDir, file);
      const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
      job.errors = {};
      for (const d of destinations.filter((x) => !job.sent.includes(destKey(x)))) {
        try {
          await deliver(d, job.note, secret);
          job.sent.push(destKey(d));
        } catch (error) {
          job.errors[destKey(d)] = error.message;
        }
      }
      if (Object.keys(job.errors).length) fs.writeFileSync(jobPath, JSON.stringify(job, null, 2));
      else fs.unlinkSync(jobPath);
    }
  } catch (error) {
    console.error(`outbox: ${error.message}`);
  } finally {
    flushing = false;
    if (flushAgain) { flushAgain = false; flushOutbox({ outboxDir, configPath, secret }); }
  }
}

// GET /api/outbox: notes still waiting, with the last error per destination
function outboxStatus() {
  const files = fs.existsSync(OUTBOX_DIR) ? fs.readdirSync(OUTBOX_DIR).filter((f) => f.endsWith('.json')) : [];
  let configError = null;
  try { loadDestinations(); } catch (error) { configError = error.message; }
  return {
    configError,
    pending: files.map((f) => JSON.parse(fs.readFileSync(path.join(OUTBOX_DIR, f), 'utf8'))).map(({ note, sent, errors }) => ({ id: note.id, sent, errors })),
  };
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
    if (req.method === 'GET' && url.pathname === '/api/outbox') return json(res, 200, outboxStatus());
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
  if (!fs.existsSync(OUTBOX_CONFIG)) fs.writeFileSync(OUTBOX_CONFIG, `${JSON.stringify(EXAMPLE_CONFIG, null, 2)}\n`);
  flushOutbox();
  setInterval(flushOutbox, 60_000);
  // VoiceNote.app holds the write end of our stdin; it closes on any app exit (quit, crash, kill -9), so we go too
  if (process.env.EXIT_WITH_PARENT) process.stdin.on('end', () => process.exit(0)).resume();
}

module.exports = { safeId, groqApiKey, listNotes, trusted, server, buildNote, enqueueNote, render, flushOutbox };
