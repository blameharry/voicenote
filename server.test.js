const test = require('node:test');
const assert = require('node:assert/strict');

process.env.PORT = '0';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { safeId, listNotes } = require('./server');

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
