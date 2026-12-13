const $ = (selector) => document.querySelector(selector);

const elements = {
  start: $('#startButton'), pause: $('#pauseButton'), next: $('#nextButton'), finish: $('#finishButton'),
  timer: $('#timer'), state: $('#stateLabel'), chunk: $('#chunkLabel'), hint: $('#hint'),
  chunks: $('#chunks'), empty: $('#empty'), copy: $('#copyButton'), clear: $('#clearButton'), recorder: $('.recorder'),
};

let stream;
let recorder;
let parts = [];
let chunkIndex = 1;
let sessionId;
let startedAt = 0;
let accumulated = 0;
let timerId;
let paused = false;
const transcripts = new Map();

// hotkey-* notes come from VoiceNote.app (Option+Command+R); everything else was recorded here.
const sourceOf = (noteId) => (noteId.startsWith('hotkey-') ? 'hotkey' : 'web');
const activeTab = () => elements.chunks.dataset.tab;

function transcriptKey(noteId, index) {
  return `${noteId}:${index}`;
}

function saveTranscript(noteId, index, text) {
  transcripts.set(transcriptKey(noteId, index), { noteId, index, text });
  return true; // the server already wrote it to data/
}

function updateTranscriptActions() {
  const tab = activeTab();
  const visible = elements.chunks.querySelector(`.chunk[data-source="${tab}"]`);
  elements.empty.hidden = Boolean(visible);
  elements.copy.disabled = ![...transcripts.values()].some((entry) => sourceOf(entry.noteId) === tab);
  elements.clear.disabled = !elements.chunks.querySelector(".chunk");
}

const formatTime = (milliseconds) => {
  const seconds = Math.floor(milliseconds / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
};

function elapsed() {
  return accumulated + (paused ? 0 : performance.now() - startedAt);
}

function startTimer() {
  accumulated = 0;
  startedAt = performance.now();
  paused = false;
  elements.timer.textContent = '00:00';
  clearInterval(timerId);
  timerId = setInterval(() => { elements.timer.textContent = formatTime(elapsed()); }, 250);
}

function setRecordingUi(active) {
  elements.start.disabled = active;
  $('#checkMicButton').disabled = active;
  elements.pause.disabled = !active;
  elements.next.disabled = !active;
  elements.finish.disabled = !active;
  elements.recorder.classList.toggle('active', active);
}

let checkingMicrophone = false;
let audioContext;
let meterFrame;

async function monitorMicrophone() {
  audioContext = new AudioContext();
  await audioContext.resume();
  const source = audioContext.createMediaStreamSource(stream);
  const analyser = audioContext.createAnalyser();
  analyser.fftSize = 2048;
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const track = stream.getAudioTracks()[0];
  $('#micDevice').textContent = track.label || 'Default microphone';
  let lastSound = performance.now();
  function update() {
    analyser.getFloatTimeDomainData(samples);
    const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
    const db = 20 * Math.log10(Math.max(rms, 0.000001));
    $('#micLevel').value = paused ? 0 : Math.max(0, Math.min(100, (db + 60) * 100 / 60));
    if (paused || rms > 0.003) lastSound = performance.now();
    const silent = !paused && performance.now() - lastSound > 3000;
    const unavailable = track.muted || track.readyState === 'ended';
    $('#micStatus').textContent = paused ? 'Paused' : unavailable
      ? 'Microphone unavailable. Check your device and browser permissions.'
      : silent ? 'No sound detected. Speak and check your selected microphone.'
      : rms > 0.003 ? 'Sound detected. Microphone is picking up audio.' : 'Listening. Speak to check your microphone.';
    $('#micStatus').classList.toggle('mic-warning', silent || unavailable);
    meterFrame = requestAnimationFrame(update);
  }
  update();
}

function stopMicrophoneMonitor() {
  cancelAnimationFrame(meterFrame);
  if (audioContext) audioContext.close().catch(() => {});
  $('#micLevel').value = 0;
  $('#micStatus').textContent = 'Recording finished';
  $('#micStatus').classList.remove('mic-warning');
}

function beginRecorder() {
  parts = [];
  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  recorder = new MediaRecorder(stream, { mimeType });
  recorder.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
  recorder.start();
}

function stopRecorder() {
  return new Promise((resolve) => {
    recorder.onstop = () => resolve(new Blob(parts, { type: recorder.mimeType }));
    recorder.stop();
  });
}

function addChunk(noteId, index, restored = false) {
  const article = document.createElement('article');
  article.className = 'chunk';
  article.id = `chunk-${noteId}-${index}`;
  article.innerHTML = `
    <div class="chunk-meta"><button class="chunk-label" type="button" title="Copy this chunk"><span class="name"></span><span class="copy-hint">Copy</span></button><span class="status working">Transcribing</span></div>
    <p class="chunk-text"><span class="skeleton"></span><span class="skeleton short"></span></p>`;
  article.dataset.note = noteId;
  article.dataset.source = sourceOf(noteId);
  elements.chunks.append(article);
  relabelChunks();
  updateTranscriptActions();
  if (!restored) article.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// Recording N with one chunk reads "Chunk N"; with several, "Chunk N-1", "Chunk N-2"... Numbered per tab.
function relabelChunks() {
  const all = [...elements.chunks.querySelectorAll('.chunk')];
  for (const article of all) {
    const articles = all.filter((a) => a.dataset.source === article.dataset.source);
    const notes = [...new Set(articles.map((a) => a.dataset.note))];
    const siblings = articles.filter((a) => a.dataset.note === article.dataset.note);
    const n = notes.indexOf(article.dataset.note) + 1;
    article.querySelector('.chunk-label .name').textContent =
      siblings.length === 1 ? `Chunk ${n}` : `Chunk ${n}-${siblings.indexOf(article) + 1}`;
  }
  updateNextLabel();
}

// Top-right label: the number the chunk being recorded (or the next recording) will get.
function updateNextLabel() {
  const notes = [...new Set([...elements.chunks.querySelectorAll('.chunk[data-source="web"]')].map((a) => a.dataset.note))];
  const recording = elements.recorder.classList.contains('active');
  const n = recording && notes.includes(sessionId) ? notes.indexOf(sessionId) + 1 : notes.length + 1;
  elements.chunk.textContent = recording && chunkIndex > 1 ? `Chunk ${n}-${chunkIndex}` : `Chunk ${n}`;
}

function settleChunk(noteId, index, text, error, restored = false, audio = null) {
  const article = $(`#chunk-${noteId}-${index}`);
  const status = article.querySelector('.status');
  status.classList.remove('working');
  if (error) {
    status.textContent = 'Failed';
    status.classList.add('failed');
    article.querySelector('.chunk-text').textContent = error;
    if (audio && !article.querySelector('.retry')) { // server kept the audio: offer a retry
      const retry = Object.assign(document.createElement('button'), { className: 'secondary retry', type: 'button', textContent: 'Retry' });
      retry.addEventListener('click', () => retryChunk(noteId, index, retry));
      article.querySelector('.chunk-text').after(retry);
    }
    return;
  }
  article.querySelector('.retry')?.remove();
  const stored = restored || saveTranscript(noteId, index, text);
  article.dataset.saved = 'true';
  if (stored) status.remove();
  else { status.textContent = 'Not saved'; status.classList.add('failed'); }
  article.querySelector('.chunk-text').textContent = text;
  if (audio) {
    const player = Object.assign(document.createElement('audio'), { controls: true, preload: 'none' });
    player.src = `/audio/${encodeURIComponent(noteId)}/${encodeURIComponent(audio)}`;
    article.querySelector('.chunk-text').after(player);
  }
  updateTranscriptActions();
}

async function upload(noteId, index, blob, last = false) {
  addChunk(noteId, index);
  try {
    const type = blob.type.split(';')[0];
    const response = await fetch(`/api/chunks?session=${encodeURIComponent(noteId)}&index=${index}${last ? '&last=1' : ''}`, {
      method: 'POST', headers: { 'Content-Type': type }, body: blob,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Transcription failed');
    settleChunk(noteId, index, result.text, null, false, result.audio);
  } catch (error) {
    settleChunk(noteId, index, null, error.message, false, 'kept');
  }
}

async function retryChunk(noteId, index, button) {
  button.disabled = true;
  button.textContent = 'Retrying';
  try {
    const response = await fetch(`/api/chunks/retry?session=${encodeURIComponent(noteId)}&index=${index}`, { method: 'POST' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Transcription failed');
    const status = Object.assign(document.createElement('span'), { className: 'status' });
    $(`#chunk-${noteId}-${index} .chunk-meta`).append(status);
    settleChunk(noteId, index, result.text);
  } catch (error) {
    $(`#chunk-${noteId}-${index} .chunk-text`).textContent = error.message;
    button.disabled = false;
    button.textContent = 'Retry';
  }
}

// The list lives on the server, so every browser, profile, and VoiceNote.app hotkey note shows up here.
async function loadNotes() {
  try {
    const entries = await (await fetch('/api/notes')).json();
    for (const entry of entries) {
      if (transcripts.has(transcriptKey(entry.noteId, entry.index))) continue;
      if ($(`#chunk-${entry.noteId}-${entry.index}`)) continue; // upload still in flight here, or failure already shown
      addChunk(entry.noteId, entry.index, true);
      if (entry.text === null) { // transcription failed earlier; audio is on the server
        settleChunk(entry.noteId, entry.index, null, 'Transcription failed. The audio is saved, so you can retry.', true, entry.audio);
        continue;
      }
      transcripts.set(transcriptKey(entry.noteId, entry.index), entry);
      settleChunk(entry.noteId, entry.index, entry.text, null, true, entry.audio);
    }
  } catch (error) {
    elements.hint.textContent = `Could not load notes: ${error.message}`;
  }
  updateNextLabel();
  updateTranscriptActions();
}
loadNotes();
window.addEventListener('focus', loadNotes); // pick up hotkey notes recorded while away

function showTab(tab) {
  elements.chunks.dataset.tab = tab;
  document.querySelectorAll('.tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  updateTranscriptActions();
}
document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

$('#checkMicButton').addEventListener('click', async () => {
  const button = $('#checkMicButton');
  button.disabled = true;
  try {
    if (checkingMicrophone) {
      stopMicrophoneMonitor();
      stream?.getTracks().forEach((track) => track.stop());
      checkingMicrophone = false;
      button.textContent = 'Check microphone';
      elements.start.disabled = false;
      $('#micStatus').textContent = 'Microphone check stopped';
      return;
    }
    $('#micStatus').textContent = 'Requesting microphone access...';
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    paused = false;
    await monitorMicrophone();
    checkingMicrophone = true;
    button.textContent = 'Stop microphone check';
    elements.start.disabled = true;
  } catch (error) {
    stopMicrophoneMonitor();
    stream?.getTracks().forEach((track) => track.stop());
    $('#micStatus').textContent = `Microphone check failed: ${error.message}`;
    $('#micStatus').classList.add('mic-warning');
  } finally {
    button.disabled = false;
  }
});

elements.start.addEventListener('click', async () => {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    sessionId = `note-${Date.now()}`;
    showTab('web');
    chunkIndex = 1;
    await monitorMicrophone();
    beginRecorder();
    startTimer();
    setRecordingUi(true);
    elements.state.textContent = 'Recording';
    updateNextLabel();
    elements.hint.textContent = 'Tap Next chunk whenever you reach a natural break.';
  } catch (error) {
    stopMicrophoneMonitor();
    stream?.getTracks().forEach((track) => track.stop());
    elements.hint.textContent = `Could not start: ${error.message}`;
  }
});

elements.pause.addEventListener('click', () => {
  if (!paused) {
    accumulated += performance.now() - startedAt;
    paused = true;
    recorder.pause();
    elements.pause.textContent = 'Resume';
    elements.state.textContent = 'Paused';
    elements.recorder.classList.add('paused');
  } else {
    startedAt = performance.now();
    paused = false;
    recorder.resume();
    elements.pause.textContent = 'Pause';
    elements.state.textContent = 'Recording';
    elements.recorder.classList.remove('paused');
  }
});

elements.next.addEventListener('click', async () => {
  elements.next.disabled = true;
  const completedIndex = chunkIndex;
  const blob = await stopRecorder();
  chunkIndex += 1;
  beginRecorder();
  startTimer();
  elements.pause.textContent = 'Pause';
  elements.recorder.classList.remove('paused');
  updateNextLabel();
  elements.state.textContent = 'Recording';
  elements.next.disabled = false;
  upload(sessionId, completedIndex, blob);
});

elements.finish.addEventListener('click', async () => {
  elements.next.disabled = true;
  elements.finish.disabled = true;
  elements.pause.disabled = true;
  const completedIndex = chunkIndex;
  const blob = await stopRecorder();
  clearInterval(timerId);
  stopMicrophoneMonitor();
  stream.getTracks().forEach((track) => track.stop());
  setRecordingUi(false);
  elements.state.textContent = 'Note finished';
  elements.hint.textContent = 'You can start another note whenever you’re ready.';
  elements.recorder.classList.remove('paused');
  elements.pause.textContent = 'Pause';
  upload(sessionId, completedIndex, blob, true); // last chunk: the server sends the whole note to the outbox
});

elements.copy.addEventListener('click', async () => {
  const text = [...transcripts.values()]
    .filter((entry) => sourceOf(entry.noteId) === activeTab())
    .sort((a, b) => a.noteId.localeCompare(b.noteId) || a.index - b.index)
    .map((entry) => entry.text).join('\n\n');
  await navigator.clipboard.writeText(text);
  elements.copy.textContent = 'Copied';
  setTimeout(() => { elements.copy.textContent = 'Copy all'; }, 1400);
});

elements.clear.addEventListener('click', async () => {
  if (!confirm('Clear every saved transcript? They get archived to data-cleared-* on the server.')) return;
  const response = await fetch('/api/notes/clear', { method: 'POST' });
  if (!response.ok) {
    elements.hint.textContent = `Clear failed: ${(await response.json().catch(() => ({}))).error || response.status}`;
    return;
  }
  transcripts.clear();
  // Failed chunks were archived too, so they go with the saved ones; only in-flight uploads stay
  elements.chunks.querySelectorAll('.chunk:not(:has(.status.working))').forEach((chunk) => chunk.remove());
  relabelChunks();
  updateTranscriptActions();
});

elements.chunks.addEventListener('click', async (event) => {
  const label = event.target.closest('.chunk-label');
  const article = label?.closest('.chunk');
  if (!article?.dataset.saved) return; // still transcribing or failed: nothing to copy
  await navigator.clipboard.writeText(article.querySelector('.chunk-text').textContent);
  const hint = label.querySelector('.copy-hint');
  hint.textContent = 'Copied';
  label.classList.add('copied');
  setTimeout(() => { hint.textContent = 'Copy'; label.classList.remove('copied'); }, 1400);
});
