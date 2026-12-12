const test = require('node:test');
const assert = require('node:assert/strict');

process.env.PORT = '0';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { safeId, listNotes, trusted, server } = require('./server');

test('safeId accepts generated note IDs', () => {
  assert.equal(safeId('note-1788171000000'), 'note-1788171000000');
});

test('safeId rejects path traversal and empty IDs', () => {
  assert.equal(safeId('../data'), null);
  assert.equal(safeId(''), null);
});

test('listNotes returns chunk transcripts in order and skips junk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-'));
  fs.mkdirSync(path.join(dir, 'note-2'));
  fs.mkdirSync(path.join(dir, 'note-1'));
  fs.mkdirSync(path.join(dir, '.DS_Store-dir.x'));
  fs.writeFileSync(path.join(dir, 'note-2', 'chunk-001.txt'), 'b\n');
  fs.writeFileSync(path.join(dir, 'note-1', 'chunk-002.txt'), 'a2\n');
  fs.writeFileSync(path.join(dir, 'note-1', 'chunk-001.txt'), 'a1\n');
  fs.writeFileSync(path.join(dir, 'note-1', 'chunk-001.webm'), '');
  assert.deepEqual(listNotes(dir), [
    { noteId: 'note-1', index: 1, text: 'a1', audio: 'chunk-001.webm' },
    { noteId: 'note-1', index: 2, text: 'a2', audio: null },
    { noteId: 'note-2', index: 1, text: 'b', audio: null },
  ]);
});

test('listNotes surfaces failed chunks (audio, no transcript) with text null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-'));
  fs.mkdirSync(path.join(dir, 'hotkey-1'));
  fs.writeFileSync(path.join(dir, 'hotkey-1', 'chunk-001.m4a'), '');
  assert.deepEqual(listNotes(dir), [{ noteId: 'hotkey-1', index: 1, text: null, audio: 'chunk-001.m4a' }]);
});

test('trusted blocks foreign hosts (DNS rebinding) and foreign origins on POST', () => {
  const req = (method, host, origin) => ({ method, headers: origin ? { host, origin } : { host } });
  assert.equal(trusted(req('GET', 'localhost:3898')), true);
  assert.equal(trusted(req('GET', 'voice-inbox.localhost')), true);
  assert.equal(trusted(req('POST', '127.0.0.1:3898')), true); // VoiceNote.app, no Origin
  assert.equal(trusted(req('POST', 'localhost:3898', 'http://voice-inbox.localhost')), true);
  assert.equal(trusted(req('GET', 'evil.example:3898')), false);
  assert.equal(trusted(req('POST', 'localhost:3898', 'https://evil.example')), false);
  assert.equal(trusted(req('POST', 'localhost:3898', 'null')), false);
});

test('server rejects a cross-site clear with 403', async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/api/notes/clear`, { method: 'POST', headers: { Origin: 'https://evil.example' } });
    assert.equal(res.status, 403);
  } finally {
    server.close();
  }
});
