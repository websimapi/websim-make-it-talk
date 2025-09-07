// Minimal in-browser GIF builder using gif.js and its worker
let gifWorkerBlob = null;

// Fetch the worker script once (required by gif.js)
(async function preloadWorker() {
  const resp = await fetch('https://cdnjs.cloudflare.com/ajax/libs/gif.js/0.2.0/gif.worker.js');
  gifWorkerBlob = await resp.blob();
})();

const el = (id) => document.getElementById(id);
const drawCanvas = document.getElementById('drawCanvas');
const dctx = drawCanvas.getContext('2d');
const btn = el('generateGif');
const statusEl = el('status');
const resultImg = el('resultImg');
const downloadLink = el('downloadLink');
const downloadWebmBtn = document.getElementById('downloadWebm');
const downloadWebmLink = document.getElementById('downloadWebmLink');
let frames = [];
let currentFrame = 0;
let drawing = false, lastX = 0, lastY = 0;
const uploadInput = document.getElementById('uploadImage');
const makeTalkBtn = document.getElementById('makeTalk');
const voiceSelect = document.getElementById('voiceSelect');
const ttsTextEl = document.getElementById('ttsText');
const generateBaseBtn = document.getElementById('generateBase');
const audioEl = document.getElementById('audioPlayer');
let currentTtsUrl = null;

btn.addEventListener('click', async () => {
  if (!frames.length) { statusEl.textContent = 'Add at least one frame.'; return; }
  const width = clampInt(parseInt(el('gifWidth').value, 10), 16, 2048);
  const height = clampInt(parseInt(el('gifHeight').value, 10), 16, 2048);
  const fps = clampInt(parseInt(el('fps').value, 10), 1, 60);
  const quality = clampInt(parseInt(el('quality').value, 10), 1, 30);
  const delay = Math.round(1000 / fps);

  if (!gifWorkerBlob) {
    statusEl.textContent = 'Loading worker...';
    await waitFor(() => !!gifWorkerBlob);
  }

  btn.disabled = true;
  statusEl.textContent = 'Building GIF...';

  const workerUrl = URL.createObjectURL(gifWorkerBlob);
  const gif = new GIF({
    workers: 2,
    quality,
    width,
    height,
    workerScript: workerUrl,
    transparent: 0x00000000
  });

  // Add frames
  for (const frame of frames) { gif.addFrame(frame, { delay, copy: true }); }

  gif.on('finished', (blob) => {
    URL.revokeObjectURL(workerUrl);
    const url = URL.createObjectURL(blob);
    resultImg.src = url;
    downloadLink.href = url;
    downloadLink.style.display = 'inline-block';
    statusEl.textContent = 'Done.';
    btn.disabled = false;
  });

  gif.on('progress', (p) => {
    statusEl.textContent = `Building GIF… ${(p * 100).toFixed(0)}%`;
  });

  try {
    if (currentTtsUrl) { audioEl.src = currentTtsUrl; await audioEl.play().catch(() => { }); }
  } catch (_) { }
  gif.render();
});

function clampInt(v, min, max) {
  if (Number.isNaN(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function waitFor(fn, interval = 50, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const t = setInterval(() => {
      if (fn()) {
        clearInterval(t);
        resolve();
      } else if (performance.now() - start > timeout) {
        clearInterval(t);
        reject(new Error('Timeout waiting for condition'))
      }
    }, interval);
  });
}

// simple sleep utility
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// rate limit gate + exponential backoff retry
let lastAIRequestTime = 0;
async function rateLimitedCall(fn) {
  const minGap = 1200; // ms between AI calls
  const now = Date.now();
  const wait = Math.max(0, lastAIRequestTime + minGap - now);
  if (wait > 0) await sleep(wait);
  lastAIRequestTime = Date.now();
  return fn();
}

// retry wrapper specifically for 429/rate-limit responses
async function withRetry(doCall, label) {
  let delay = 1500; // start backoff
  for (let attempt = 1; attempt <= 5; attempt++) {
    try { return await doCall(); }
    catch (e) {
      const msg = (e && e.message) || '';
      if (!(e?.status === 429 || /rate|limit|too many|429/i.test(msg))) throw e;
      const jitter = Math.random() * 300;
      statusEl.textContent = `${label} — rate limited. Retrying in ${((delay + jitter) / 1000).toFixed(1)}s (attempt ${attempt}/5)`;
      await sleep(delay + jitter);
      delay = Math.min(delay * 1.8, 10000);
    }
  }
  throw new Error('Exceeded retry attempts');
}

async function generateImageSafe(prompt, opts, label) {
  return withRetry(() => rateLimitedCall(() => websim.imageGen({ prompt, ...opts })), label);
}

function initFrames(w = 256, h = 256) {
  frames = [makeBlankCanvas(w, h)];
  currentFrame = 0;
  syncCanvasSize(w, h);
  renderCurrentFrame();
  updateFrameInfo();
}

function makeBlankCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const cctx = c.getContext('2d');
  cctx.fillStyle = '#ffffff00'; cctx.fillRect(0, 0, w, h);
  return c;
}

function syncCanvasSize(w, h) {
  drawCanvas.width = w;
  drawCanvas.height = h;
}

function renderCurrentFrame() {
  const src = frames[currentFrame];
  dctx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
  dctx.drawImage(src, 0, 0, drawCanvas.width, drawCanvas.height);
}

function updateFrameInfo() {
  const info = document.getElementById('frameInfo');
  info.textContent = `Frame ${currentFrame + 1}/${frames.length}`;
}

function startDraw(x, y) { drawing = true; lastX = x; lastY = y; }
function lineTo(x, y) {
  if (!drawing) return;
  dctx.lineCap = 'round'; dctx.lineJoin = 'round';
  dctx.strokeStyle = document.getElementById('brushColor').value;
  dctx.lineWidth = clampInt(parseInt(document.getElementById('brushSize').value, 10), 1, 120);
  dctx.beginPath(); dctx.moveTo(lastX, lastY); dctx.lineTo(x, y); dctx.stroke();
  lastX = x; lastY = y;
}
function endDraw() { drawing = false; commitCanvasToFrame(); }

function getPos(evt) {
  const rect = drawCanvas.getBoundingClientRect();
  const isTouch = evt.touches && evt.touches[0];
  const cx = isTouch ? evt.touches[0].clientX : evt.clientX;
  const cy = isTouch ? evt.touches[0].clientY : evt.clientY;
  return { x: (cx - rect.left) * (drawCanvas.width / rect.width), y: (cy - rect.top) * (drawCanvas.height / rect.height) };
}

function commitCanvasToFrame() {
  const c = frames[currentFrame];
  const cctx = c.getContext('2d');
  cctx.clearRect(0, 0, c.width, c.height);
  cctx.drawImage(drawCanvas, 0, 0);
}

function loadImage(url) {
  return new Promise((resolve, reject) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => resolve(i); i.onerror = reject; i.src = url; });
}

drawCanvas.addEventListener('mousedown', e => { const p = getPos(e); startDraw(p.x, p.y); });
drawCanvas.addEventListener('mousemove', e => { const p = getPos(e); lineTo(p.x, p.y); });
window.addEventListener('mouseup', endDraw);
drawCanvas.addEventListener('touchstart', e => { e.preventDefault(); const p = getPos(e); startDraw(p.x, p.y); }, { passive: false });
drawCanvas.addEventListener('touchmove', e => { e.preventDefault(); const p = getPos(e); lineTo(p.x, p.y); }, { passive: false });
drawCanvas.addEventListener('touchend', e => { e.preventDefault(); endDraw(); }, { passive: false });

document.getElementById('addFrame').addEventListener('click', () => {
  const w = frames[0]?.width || drawCanvas.width;
  const h = frames[0]?.height || drawCanvas.height;
  frames.splice(currentFrame + 1, 0, makeBlankCanvas(w, h));
  currentFrame++; renderCurrentFrame(); updateFrameInfo();
});

document.getElementById('deleteFrame').addEventListener('click', () => {
  if (frames.length <= 1) return;
  frames.splice(currentFrame, 1);
  currentFrame = Math.max(0, currentFrame - 1);
  renderCurrentFrame(); updateFrameInfo();
});

document.getElementById('prevFrame').addEventListener('click', () => {
  if (currentFrame > 0) { currentFrame--; renderCurrentFrame(); updateFrameInfo(); }
});
document.getElementById('nextFrame').addEventListener('click', () => {
  if (currentFrame < frames.length - 1) { currentFrame++; renderCurrentFrame(); updateFrameInfo(); }
});

document.getElementById('clearFrame').addEventListener('click', () => {
  dctx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
  commitCanvasToFrame();
});

document.getElementById('gifWidth').addEventListener('change', onSizeChange);
document.getElementById('gifHeight').addEventListener('change', onSizeChange);
function onSizeChange() {
  const w = clampInt(parseInt(document.getElementById('gifWidth').value, 10), 16, 2048);
  const h = clampInt(parseInt(document.getElementById('gifHeight').value, 10), 16, 2048);
  // Rescale all frames to new size
  frames = frames.map(src => {
    const n = makeBlankCanvas(w, h); n.getContext('2d').drawImage(src, 0, 0, w, h); return n;
  });
  syncCanvasSize(w, h); renderCurrentFrame();
}

uploadInput.addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0]; if (!file) return;
  try {
    const bmp = await createImageBitmap(file);
    dctx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    dctx.drawImage(bmp, 0, 0, drawCanvas.width, drawCanvas.height);
    commitCanvasToFrame(); statusEl.textContent = 'Image loaded into frame.';
  } catch (err) { statusEl.textContent = 'Failed to load image.'; }
});

generateBaseBtn.addEventListener('click', async () => {
  const base = el('aiBasePrompt').value.trim();
  if (!base) { statusEl.textContent = 'Enter a base image prompt.'; return; }
  const w = clampInt(parseInt(el('gifWidth').value, 10), 16, 2048);
  const h = clampInt(parseInt(el('gifHeight').value, 10), 16, 2048);
  generateBaseBtn.disabled = true; statusEl.textContent = 'Generating base frame...';
  try {
    const baseRes = await generateImageSafe(base, { width: w, height: h }, 'Generating base');
    const baseImg = await loadImage(baseRes.url);
    const c = makeBlankCanvas(w, h); c.getContext('2d').drawImage(baseImg, 0, 0, w, h);
    frames = [c]; currentFrame = 0; syncCanvasSize(w, h); renderCurrentFrame(); updateFrameInfo();
    statusEl.textContent = 'Base frame ready.';
  } catch (e) { statusEl.textContent = `Base generation failed: ${e.message || e}`; }
  finally { generateBaseBtn.disabled = false; }
});

makeTalkBtn.addEventListener('click', async () => {
  const text = ttsTextEl.value.trim();
  if (!text) { statusEl.textContent = 'Enter some text for TTS.'; return; }
  if (!frames.length) { statusEl.textContent = 'Upload or generate a base frame first.'; return; }
  const voice = voiceSelect.value || 'en-male';
  const w = frames[0].width, h = frames[0].height;
  makeTalkBtn.disabled = true; btn.disabled = true; statusEl.textContent = 'Generating speech audio...';
  try {
    const tts = await withRetry(() => websim.textToSpeech({ text, voice }), 'Generating TTS');
    currentTtsUrl = tts.url; audioEl.src = currentTtsUrl;
    statusEl.textContent = 'Generating mouth animation frames...';
    // keep first, generate 4 subtle mouth-motion frames and aim to loop
    const baseFrame = frames[0];
    frames = [baseFrame]; currentFrame = 0;
    const mouthPrompts = [
      'slight mouth open',
      'vowel shape "A"',
      'consonant shape "M"',
      'return close to neutral'
    ];
    let prev = baseFrame;
    for (let i = 0; i < 4; i++) {
      const p = `Create next animation frame focusing only on the mouth/lips of the face to simulate speech: ${mouthPrompts[i]}. Keep identity, pose, lighting, and all non-mouth areas unchanged. Subtle change, loop-friendly.`;
      const res = await generateImageSafe(p, { width: w, height: h, image_inputs: [{ url: prev.toDataURL() }] }, `Mouth frame ${i + 2}/5`);
      const img = await loadImage(res.url);
      const c = makeBlankCanvas(w, h); c.getContext('2d').drawImage(img, 0, 0, w, h);
      frames.push(c); prev = c;
    }
    renderCurrentFrame(); updateFrameInfo();
    statusEl.textContent = 'Talk loop ready. Press Generate GIF to preview with audio.';
    // auto-preview: play audio once to hear it now
    try { await audioEl.play(); } catch (_) { }
  } catch (e) { statusEl.textContent = `Make it talk failed: ${e.message || e}`; }
  finally { makeTalkBtn.disabled = false; btn.disabled = false; }
});

downloadWebmBtn.addEventListener('click', async () => {
  if (!frames.length) { statusEl.textContent = 'Add at least one frame.'; return; }
  const fps = clampInt(parseInt(el('fps').value, 10), 1, 60);
  try { const blob = await exportWebM(frames, fps, currentTtsUrl); setWebmDownload(blob); }
  catch (e) { statusEl.textContent = `WebM export failed: ${e.message || e}`; }
});

function setWebmDownload(blob) {
  const url = URL.createObjectURL(blob);
  downloadWebmLink.href = url;
  downloadWebmLink.style.display = 'inline-block';
  statusEl.textContent = 'WebM ready.';
}

async function exportWebM(framesArr, fps, audioUrl) {
  statusEl.textContent = 'Preparing WebM...';
  const w = framesArr[0].width, h = framesArr[0].height;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const cctx = c.getContext('2d');
  const vStream = c.captureStream(fps);
  let aStream = null, audioElTmp = null;
  if (audioUrl) {
    audioElTmp = new Audio(); audioElTmp.crossOrigin = 'anonymous'; audioElTmp.src = audioUrl;
    await new Promise(r => audioElTmp.addEventListener('canplaythrough', r, { once: true }));
    await audioElTmp.play().catch(() => {});
    await new Promise(r => audioElTmp.addEventListener('playing', r, { once: true }));
    aStream = audioElTmp.captureStream ? audioElTmp.captureStream() : null;
    if (!aStream || !aStream.getAudioTracks().length) {
      const AC = window.AudioContext || window.webkitAudioContext; const ctx = new AC();
      const dest = ctx.createMediaStreamDestination(); const src = ctx.createMediaElementSource(audioElTmp);
      src.connect(dest); audioElTmp.muted = true; aStream = dest.stream;
    }
  }
  const mix = aStream ? new MediaStream([...vStream.getVideoTracks(), ...aStream.getAudioTracks()]) : vStream;
  const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
    ? 'video/webm;codecs=vp9,opus'
    : (MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus') ? 'video/webm;codecs=vp8,opus' : 'video/webm');
  const rec = new MediaRecorder(mix, { mimeType: mime, videoBitsPerSecond: 4_000_000 });
  const chunks = []; rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  let totalFrames;
  if (audioElTmp && isFinite(audioElTmp.duration) && audioElTmp.duration > 0) totalFrames = Math.max(fps, Math.ceil(audioElTmp.duration * fps));
  else totalFrames = framesArr.length;
  let i = 0; const interval = 1000 / fps;
  rec.start(100);
  const timer = setInterval(() => {
    const f = framesArr[i % framesArr.length]; cctx.clearRect(0,0,w,h); cctx.drawImage(f, 0, 0, w, h); i++;
    if (i >= totalFrames) { clearInterval(timer); setTimeout(() => rec.stop(), 60); }
  }, interval);
  return await new Promise((res, rej) => { rec.onerror = e => rej(e.error || e); rec.onstop = () => res(new Blob(chunks, { type: mime })); });
}

window.addEventListener('load', () => {
  initFrames(parseInt(document.getElementById('gifWidth').value, 10),
    parseInt(document.getElementById('gifHeight').value, 10));
});