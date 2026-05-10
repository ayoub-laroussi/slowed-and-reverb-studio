// ========== STATE ==========
const state = {
  files: [], activeIndex: -1, audioBuffer: null,
  isPlaying: false, isLooping: false, wavesurfer: null,
  settings: { speed: 1.0, reverb: 0, bass: 0 }
};

// ========== AUDIO ENGINE (Web Audio API) ==========
const engine = {
  ctx: null, source: null, gain: null, bass: null,
  convolver: null, dryGain: null, wetGain: null,
  startTime: 0, startOffset: 0, playing: false,
  reverbImpulse: null, animFrame: null,

  init() {
    if (this.ctx) return;
    this.ctx = new AudioContext();
    this.gain = this.ctx.createGain();
    this.bass = this.ctx.createBiquadFilter();
    this.bass.type = 'lowshelf';
    this.bass.frequency.value = 200;
    this.bass.gain.value = 0;
    this.convolver = this.ctx.createConvolver();
    this.dryGain = this.ctx.createGain();
    this.wetGain = this.ctx.createGain();
    this.dryGain.gain.value = 1;
    this.wetGain.gain.value = 0;
    this._buildImpulse();
  },

  _buildImpulse() {
    // High-quality reverb impulse response (4 seconds, simulating a large hall)
    const rate = this.ctx.sampleRate;
    const len = rate * 4; // 4 second tail
    const imp = this.ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const d = imp.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const t = i / rate;
        // Exponential decay with early reflections
        const earlyGain = t < 0.05 ? 1.0 : 0;
        const lateDecay = Math.exp(-3.0 * t); // natural exponential decay
        const diffusion = (Math.random() * 2 - 1);
        // Add some filtered character
        const hfDamping = Math.exp(-t * 2.5); // high frequencies decay faster
        d[i] = diffusion * (earlyGain * 0.3 + lateDecay) * hfDamping;
      }
    }
    try { this.convolver.buffer = imp; } catch(e) {
      this.convolver = this.ctx.createConvolver();
      this.convolver.buffer = imp;
    }
  },

  play(offset) {
    if (!state.audioBuffer || !this.ctx) return;
    this.stop();
    this.source = this.ctx.createBufferSource();
    this.source.buffer = state.audioBuffer;
    this.source.playbackRate.value = state.settings.speed;

    // Chain: source → bass → dry+wet → gain → out
    this.source.connect(this.bass);
    this.bass.connect(this.dryGain);
    this.bass.connect(this.convolver);
    this.convolver.connect(this.wetGain);
    this.dryGain.connect(this.gain);
    this.wetGain.connect(this.gain);
    this.gain.connect(this.ctx.destination);

    const off = offset !== undefined ? offset : this.startOffset;
    this.startOffset = off;
    this.startTime = this.ctx.currentTime;
    this.source.start(0, off);
    this.playing = true;

    this.source.onended = () => {
      if (this.playing) {
        this.playing = false;
        state.isPlaying = false;
        updatePlayButton();
        if (state.isLooping) { this.play(0); state.isPlaying = true; updatePlayButton(); }
      }
    };
    this._startSync();
  },

  stop() {
    if (this.source) {
      this.source.onended = null;
      try { this.source.stop(); } catch(e) {}
      this.source.disconnect();
      this.source = null;
    }
    if (this.playing) {
      this.startOffset = this.getCurrentTime();
    }
    this.playing = false;
    this._stopSync();
  },

  getCurrentTime() {
    if (!this.playing) return this.startOffset;
    const elapsed = (this.ctx.currentTime - this.startTime) * state.settings.speed;
    return Math.min(this.startOffset + elapsed, this.getDuration());
  },

  getDuration() {
    return state.audioBuffer ? state.audioBuffer.duration : 0;
  },

  seekTo(fraction) {
    const t = fraction * this.getDuration();
    if (this.playing) { this.stop(); this.startOffset = t; this.play(t); state.isPlaying = true; }
    else { this.startOffset = t; }
  },

  setSpeed(v) {
    state.settings.speed = v;
    if (this.source) {
      const cur = this.getCurrentTime();
      this.source.playbackRate.value = v;
      this.startOffset = cur;
      this.startTime = this.ctx.currentTime;
    }
  },

  setReverb(amount) {
    // 0% = fully dry, 100% = fully wet
    const wet = amount / 100;
    this.dryGain.gain.setTargetAtTime(1 - wet, this.ctx.currentTime, 0.05);
    this.wetGain.gain.setTargetAtTime(wet * 1.5, this.ctx.currentTime, 0.05);
  },

  setBass(amount) {
    this.bass.gain.setTargetAtTime(amount * 0.3, this.ctx.currentTime, 0.05);
  },

  setVolume(v) { if (this.gain) this.gain.gain.value = v; },

  _startSync() {
    const tick = () => {
      if (!this.playing) return;
      const t = this.getCurrentTime();
      const dur = this.getDuration();
      document.getElementById('current-time').textContent = formatTime(t);
      if (state.wavesurfer && dur > 0) {
        state.wavesurfer.seekTo(Math.min(t / dur, 1));
      }
      this.animFrame = requestAnimationFrame(tick);
    };
    tick();
  },

  _stopSync() { if (this.animFrame) { cancelAnimationFrame(this.animFrame); this.animFrame = null; } }
};

// ========== INIT ==========
document.addEventListener('DOMContentLoaded', () => {
  setupWindowControls();
  setupDragDrop(); setupButtons(); setupSliders(); setupPresets();
  setupDownload(); setupPlayerControls();
  loadStateFromDisk();
});

function setupWindowControls() {
  if (window.electronAPI) {
    document.getElementById('btn-minimize').addEventListener('click', () => window.electronAPI.minimizeWindow());
    document.getElementById('btn-maximize').addEventListener('click', () => window.electronAPI.maximizeWindow());
    document.getElementById('btn-close').addEventListener('click', () => window.electronAPI.closeWindow());
  } else {
    document.getElementById('titlebar-controls').style.display = 'none';
  }
}

async function loadStateFromDisk() {
  if (!window.electronAPI) return;
  try {
    const saved = localStorage.getItem('savedFiles');
    if (!saved) return;
    const data = JSON.parse(saved);
    if (data && data.length > 0) {
      showProcessing('Restauration...');
      for (const item of data) {
        if (item.path) {
          const base64 = await window.electronAPI.readFile(item.path);
          if (base64) {
            const binary = atob(base64);
            const bytes = new Uint8Array(binary.length);
            for(let i=0; i<binary.length; i++) bytes[i] = binary.charCodeAt(i);
            item.buffer = bytes.buffer;
            state.files.push(item);
          }
        }
      }
      hideProcessing();
      if (state.files.length > 0) {
        renderFileList();
        selectFile(0);
      }
    }
  } catch (err) {
    console.error(err);
    hideProcessing();
  }
}

function saveStateToDisk() {
  const toSave = state.files.map(f => ({
    name: f.name, ext: f.ext, path: f.path, settings: f.settings
  }));
  localStorage.setItem('savedFiles', JSON.stringify(toSave));
}

// ========== DRAG & DROP ==========
function setupDragDrop() {
  const body = document.body;
  ['dragenter','dragover'].forEach(e => body.addEventListener(e, ev => { ev.preventDefault(); body.classList.add('drag-over'); }));
  ['dragleave','drop'].forEach(e => body.addEventListener(e, ev => { ev.preventDefault(); body.classList.remove('drag-over'); }));
  body.addEventListener('drop', async (e) => {
    for (const file of Array.from(e.dataTransfer.files).filter(f => /\.(mp3|wav|ogg|flac|aac|m4a)$/i.test(f.name))) {
      addFileToList({ name: file.name, buffer: await file.arrayBuffer() });
    }
  });
}

// ========== FILE MANAGEMENT ==========
function setupButtons() {
  document.getElementById('btn-browse').addEventListener('click', openFiles);
  document.getElementById('btn-add-files').addEventListener('click', openFiles);
  document.getElementById('btn-clear-files').addEventListener('click', clearFiles);
  
  const webFileInput = document.getElementById('web-file-input');
  if (webFileInput) {
    webFileInput.addEventListener('change', async (e) => {
      for (const file of Array.from(e.target.files)) {
        addFileToList({ name: file.name, buffer: await file.arrayBuffer() });
      }
      e.target.value = '';
    });
  }
}

async function openFiles() {
  if (window.electronAPI) {
    const result = await window.electronAPI.openFileDialog();
    if (!result) return;
    for (const f of result) {
      const bytes = Uint8Array.from(atob(f.buffer), c => c.charCodeAt(0));
      addFileToList({ name: f.name, buffer: bytes.buffer });
    }
  } else {
    document.getElementById('web-file-input').click();
  }
}

function addFileToList(file) {
  state.files.push(file);
  renderFileList();
  if (state.files.length === 1) selectFile(0);
}

function clearFiles() {
  engine.stop(); state.isPlaying = false;
  state.files = []; state.activeIndex = -1; state.audioBuffer = null;
  if (state.wavesurfer) { state.wavesurfer.destroy(); state.wavesurfer = null; }
  renderFileList();
  document.getElementById('editor-view').style.display = 'none';
  document.getElementById('welcome-screen').style.display = 'flex';
  document.getElementById('player-bar').style.display = 'none';
  document.getElementById('app-container').classList.remove('has-player');
}

function renderFileList() {
  const list = document.getElementById('file-list');
  let dropZone = document.getElementById('drop-zone-sidebar');
  if (dropZone) state.dropZoneEl = dropZone;
  else dropZone = state.dropZoneEl;

  list.innerHTML = '';

  if (state.files.length === 0) {
    list.appendChild(dropZone);
    dropZone.style.display = 'flex';
    document.getElementById('btn-download-all').style.display = 'none';
    saveStateToDisk();
    return;
  }

  list.appendChild(dropZone);
  dropZone.style.display = 'none';
  document.getElementById('btn-download-all').style.display = 'flex';

  const frag = document.createDocumentFragment();
  state.files.forEach((f, i) => {
    const div = document.createElement('div');
    div.className = 'file-item' + (i === state.activeIndex ? ' active' : '');
    div.innerHTML = `<span class="material-icons-round file-item-icon">audio_file</span>
      <div class="file-item-info"><div class="file-item-name">${escapeHtml(f.name)}</div>
      <div class="file-item-meta">${f.settings ? fmtSettings(f.settings) : 'Original'}</div></div>
      <button class="file-item-remove" data-index="${i}"><span class="material-icons-round">close</span></button>`;
    div.addEventListener('click', e => { if (!e.target.closest('.file-item-remove')) selectFile(i); });
    div.querySelector('.file-item-remove').addEventListener('click', () => removeFile(i));
    frag.appendChild(div);
  });
  list.appendChild(frag);
}

function removeFile(i) {
  state.files.splice(i, 1);
  if (state.activeIndex === i) { state.files.length > 0 ? selectFile(Math.min(i, state.files.length - 1)) : clearFiles(); }
  else if (state.activeIndex > i) state.activeIndex--;
  renderFileList();
}

async function selectFile(index) {
  if (index < 0 || index >= state.files.length) return;
  engine.stop(); state.isPlaying = false; updatePlayButton();
  state.activeIndex = index;
  document.getElementById('welcome-screen').style.display = 'none';
  document.getElementById('editor-view').style.display = 'block';
  document.getElementById('player-bar').style.display = 'flex';
  document.getElementById('app-container').classList.add('has-player');

  const file = state.files[index];
  document.getElementById('track-name').textContent = file.name;
  document.getElementById('player-track-name').textContent = file.name;

  if (file.settings) Object.assign(state.settings, file.settings);
  else state.settings = { speed: 1.0, reverb: 0, bass: 0 };
  syncSlidersToState();

  engine.init();
  try {
    const ctx = new AudioContext();
    state.audioBuffer = await ctx.decodeAudioData(file.buffer.slice(0));
    ctx.close();
    engine.setReverb(state.settings.reverb);
    engine.setBass(state.settings.bass);
    engine.startOffset = 0;
    initWavesurfer(file.buffer);
    
    // Auto-play
    engine.play(0);
    state.isPlaying = true;
    updatePlayButton();
  } catch(err) { console.error('Decode error:', err); }
  renderFileList();
}

// ========== WAVESURFER (display only) ==========
function initWavesurfer(arrayBuffer) {
  if (state.wavesurfer) state.wavesurfer.destroy();
  const WS = window.WaveSurfer;
  state.wavesurfer = WS.create({
    container: '#waveform', waveColor: 'rgba(14, 165, 233, 0.4)',
    progressColor: '#0ea5e9', cursorColor: '#38bdf8',
    barWidth: 2, barGap: 1, barRadius: 2, height: 100,
    interact: true, media: document.createElement('audio') // dummy, we don't use WS audio
  });

  const blob = new Blob([arrayBuffer]);
  state.wavesurfer.loadBlob(blob);

  state.wavesurfer.on('ready', () => {
    document.getElementById('total-time').textContent = formatTime(state.wavesurfer.getDuration());
  });

  // Click on waveform to seek
  state.wavesurfer.on('interaction', (time) => {
    const dur = engine.getDuration();
    if (dur > 0) {
      const fraction = time / dur;
      engine.seekTo(fraction);
      document.getElementById('current-time').textContent = formatTime(engine.getCurrentTime());
    }
  });

  let zoom = 1;
  document.getElementById('btn-zoom-in').onclick = () => { zoom = Math.min(zoom * 1.5, 10); state.wavesurfer.zoom(zoom * 50); };
  document.getElementById('btn-zoom-out').onclick = () => { zoom = Math.max(zoom / 1.5, 1); state.wavesurfer.zoom(zoom === 1 ? 0 : zoom * 50); };
}

// ========== SLIDERS ==========
function setupSliders() {
  const speed = document.getElementById('speed-slider');
  const reverb = document.getElementById('reverb-slider');
  const bass = document.getElementById('bass-slider');

  speed.addEventListener('input', () => {
    state.settings.speed = parseFloat(speed.value);
    document.getElementById('speed-value').textContent = state.settings.speed.toFixed(2);
    engine.setSpeed(state.settings.speed);
    saveFileSettings();
  });
  reverb.addEventListener('input', () => {
    state.settings.reverb = parseInt(reverb.value);
    document.getElementById('reverb-value').textContent = state.settings.reverb;
    engine.setReverb(state.settings.reverb);
    saveFileSettings();
  });
  bass.addEventListener('input', () => {
    state.settings.bass = parseInt(bass.value);
    document.getElementById('bass-value').textContent = state.settings.bass;
    engine.setBass(state.settings.bass);
    saveFileSettings();
  });

  document.querySelector('[data-action="speed-reset"]').addEventListener('click', () => {
    state.settings.speed = 1.0; speed.value = 1.0;
    document.getElementById('speed-value').textContent = '1.00';
    engine.setSpeed(1.0); saveFileSettings();
  });
  document.querySelector('[data-action="reverb-reset"]').addEventListener('click', () => {
    state.settings.reverb = 0; reverb.value = 0;
    document.getElementById('reverb-value').textContent = '0';
    engine.setReverb(0); saveFileSettings();
  });
  document.querySelector('[data-action="bass-reset"]').addEventListener('click', () => {
    state.settings.bass = 0; bass.value = 0;
    document.getElementById('bass-value').textContent = '0';
    engine.setBass(0); saveFileSettings();
  });
}

function syncSlidersToState() {
  const s = state.settings;
  document.getElementById('speed-slider').value = s.speed;
  document.getElementById('speed-value').textContent = s.speed.toFixed(2);
  document.getElementById('reverb-slider').value = s.reverb;
  document.getElementById('reverb-value').textContent = s.reverb;
  document.getElementById('bass-slider').value = s.bass;
  document.getElementById('bass-value').textContent = s.bass;
}

function saveFileSettings() {
  if (state.activeIndex >= 0) { 
    state.files[state.activeIndex].settings = { ...state.settings }; 
    renderFileList(); 
    saveStateToDisk();
  }
}

// ========== PRESETS ==========
function setupPresets() {
  const presets = {
    'slowed-reverb': { speed: 0.8, reverb: 40, bass: 10 },
    'nightcore': { speed: 1.3, reverb: 0, bass: 0 },
    'daycore': { speed: 0.7, reverb: 30, bass: 15 },
    'lofi': { speed: 0.9, reverb: 20, bass: 20 },
    'vaporwave': { speed: 0.75, reverb: 50, bass: 5 },
    'reset': { speed: 1.0, reverb: 0, bass: 0 },
  };
  document.querySelectorAll('.preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const p = presets[btn.dataset.preset]; if (!p) return;
      Object.assign(state.settings, p);
      syncSlidersToState();
      engine.setSpeed(p.speed); engine.setReverb(p.reverb);
      engine.setBass(p.bass);
      saveFileSettings();
      document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
      if (btn.dataset.preset !== 'reset') btn.classList.add('active');
    });
  });
}

// ========== PLAYER CONTROLS ==========
function setupPlayerControls() {
  document.getElementById('btn-play').addEventListener('click', togglePlayback);
  document.getElementById('btn-prev').addEventListener('click', () => {
    if (state.files.length === 0) return;
    selectFile(state.activeIndex > 0 ? state.activeIndex - 1 : state.files.length - 1);
  });
  document.getElementById('btn-next').addEventListener('click', () => {
    if (state.files.length === 0) return;
    selectFile((state.activeIndex + 1) % state.files.length);
  });
  document.getElementById('btn-loop').addEventListener('click', () => {
    state.isLooping = !state.isLooping;
    document.getElementById('btn-loop').classList.toggle('active', state.isLooping);
  });

  const volSlider = document.getElementById('volume-slider');
  volSlider.addEventListener('input', () => {
    const v = parseFloat(volSlider.value);
    engine.setVolume(v);
    document.getElementById('volume-icon').textContent = v === 0 ? 'volume_off' : v < 0.5 ? 'volume_down' : 'volume_up';
  });
  document.getElementById('btn-volume').addEventListener('click', () => {
    if (parseFloat(volSlider.value) > 0) { volSlider.dataset.prev = volSlider.value; volSlider.value = 0; }
    else volSlider.value = volSlider.dataset.prev || 1;
    engine.setVolume(parseFloat(volSlider.value));
  });
}

function togglePlayback() {
  if (!state.audioBuffer) return;
  if (state.isPlaying) { engine.stop(); state.isPlaying = false; }
  else { engine.play(); state.isPlaying = true; }
  updatePlayButton();
}

function updatePlayButton() {
  document.getElementById('play-icon').textContent = state.isPlaying ? 'pause' : 'play_arrow';
}

// ========== DOWNLOAD / EXPORT ==========
function setupDownload() {
  const btn = document.getElementById('btn-download');
  const dropdown = document.getElementById('download-format-dropdown');
  btn.addEventListener('click', () => { dropdown.style.display = dropdown.style.display === 'none' ? 'block' : 'none'; });
  document.addEventListener('click', e => { if (!e.target.closest('#download-section')) dropdown.style.display = 'none'; });
  document.querySelectorAll('.format-option').forEach(opt => {
    opt.addEventListener('click', () => { dropdown.style.display = 'none'; exportAudio(opt.dataset.format); });
  });
  document.getElementById('btn-download-all').addEventListener('click', exportAll);
}

async function exportAudio(format) {
  if (!state.audioBuffer) return;
  showProcessing('Rendu audio en cours...');
  try {
    const rendered = await renderOffline(state.audioBuffer, state.settings);
    const wavBuf = audioBufferToWav(rendered);
    const baseName = state.files[state.activeIndex].name.replace(/\.[^.]+$/, '');
    const suffix = `${state.settings.speed}x_rev${state.settings.reverb}`;
    const ext = format === 'wav' ? 'wav' : 'wav';
    const filename = `${baseName}_${suffix}.${ext}`;
    if (window.electronAPI) {
      const filePath = await window.electronAPI.saveFileDialog({ defaultName: filename, format: ext });
      if (filePath) await window.electronAPI.writeFile({ filePath, buffer: Array.from(new Uint8Array(wavBuf)) });
    } else {
      const blob = new Blob([wavBuf], { type: 'audio/wav' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }
  } catch(err) { console.error('Export error:', err); }
  hideProcessing();
}

async function exportAll() {
  if (state.files.length === 0) return;
  
  let folder = null;
  if (window.electronAPI) {
    folder = await window.electronAPI.saveBatchDialog();
    if (!folder) return;
  } else {
    const confirmed = confirm("Voulez-vous télécharger les " + state.files.length + " fichiers ? Votre navigateur pourrait vous demander d'autoriser les téléchargements multiples.");
    if (!confirmed) return;
  }

  showProcessing('Export...');
  for (let i = 0; i < state.files.length; i++) {
    document.getElementById('processing-text').textContent = `Export ${i+1}/${state.files.length}...`;
    document.getElementById('processing-progress').style.width = ((i / state.files.length) * 100) + '%';
    const file = state.files[i];
    const s = file.settings || { speed: 1.0, reverb: 0, bass: 0 };
    const ctx = new AudioContext();
    const buf = await ctx.decodeAudioData(file.buffer.slice(0));
    ctx.close();
    const rendered = await renderOffline(buf, s);
    const wavBuf = audioBufferToWav(rendered);
    const baseName = file.name.replace(/\.[^.]+$/, '');
    
    if (window.electronAPI) {
      await window.electronAPI.writeFile({ filePath: `${folder}\\${baseName}_slowed.wav`, buffer: Array.from(new Uint8Array(wavBuf)) });
    } else {
      const blob = new Blob([wavBuf], { type: 'audio/wav' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${baseName}_slowed.wav`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }
  }
  hideProcessing();
}

// ========== OFFLINE RENDER ==========
async function renderOffline(audioBuffer, settings) {
  const speed = settings.speed;
  const duration = audioBuffer.duration / speed;
  const sr = audioBuffer.sampleRate;
  const offCtx = new OfflineAudioContext(audioBuffer.numberOfChannels, Math.ceil(duration * sr), sr);

  const src = offCtx.createBufferSource();
  src.buffer = audioBuffer;
  src.playbackRate.value = speed;

  let last = src;

  // Bass
  if (settings.bass > 0) {
    const f = offCtx.createBiquadFilter();
    f.type = 'lowshelf'; f.frequency.value = 200; f.gain.value = settings.bass * 0.3;
    last.connect(f); last = f;
  }

  // Reverb
  if (settings.reverb > 0) {
    const wet = settings.reverb / 100;
    const conv = offCtx.createConvolver();
    const impLen = sr * 4;
    const imp = offCtx.createBuffer(2, impLen, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = imp.getChannelData(ch);
      for (let i = 0; i < impLen; i++) {
        const t = i / sr;
        const earlyGain = t < 0.05 ? 1.0 : 0;
        const lateDecay = Math.exp(-3.0 * t);
        const diffusion = (Math.random() * 2 - 1);
        const hfDamping = Math.exp(-t * 2.5);
        d[i] = diffusion * (earlyGain * 0.3 + lateDecay) * hfDamping;
      }
    }
    conv.buffer = imp;
    const dg = offCtx.createGain(); dg.gain.value = 1 - wet;
    const wg = offCtx.createGain(); wg.gain.value = wet * 1.5;
    const merger = offCtx.createGain();
    last.connect(dg); last.connect(conv); conv.connect(wg);
    dg.connect(merger); wg.connect(merger);
    last = merger;
  }

  last.connect(offCtx.destination);
  src.start(0);
  return await offCtx.startRendering();
}

// ========== WAV ENCODER ==========
function audioBufferToWav(buf) {
  const nCh = buf.numberOfChannels, sr = buf.sampleRate, samples = buf.length;
  const dataSize = samples * nCh * 2, ab = new ArrayBuffer(44 + dataSize), v = new DataView(ab);
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  ws(0,'RIFF'); v.setUint32(4, 36+dataSize, true); ws(8,'WAVE'); ws(12,'fmt ');
  v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,nCh,true);
  v.setUint32(24,sr,true); v.setUint32(28,sr*nCh*2,true); v.setUint16(32,nCh*2,true);
  v.setUint16(34,16,true); ws(36,'data'); v.setUint32(40,dataSize,true);
  const chs = []; for (let c=0;c<nCh;c++) chs.push(buf.getChannelData(c));
  let off = 44;
  for (let i=0;i<samples;i++) for (let c=0;c<nCh;c++) {
    let s = Math.max(-1, Math.min(1, chs[c][i]));
    v.setInt16(off, s<0?s*0x8000:s*0x7FFF, true); off+=2;
  }
  return ab;
}

// ========== UTILS ==========
function formatTime(s) { if (!s||isNaN(s)) return '0:00'; return `${Math.floor(s/60)}:${Math.floor(s%60).toString().padStart(2,'0')}`; }
function fmtSettings(s) {
  const p = [];
  if (s.speed!==1) p.push(`${s.speed}x speed`);
  if (s.reverb>0) p.push(`${s.reverb}% reverb`);
  if (s.bass>0) p.push(`${s.bass}% bass`);
  return p.length?p.join(', '):'Original';
}
function escapeHtml(s) { const d=document.createElement('div'); d.textContent=s; return d.innerHTML; }
function showProcessing(t) { document.getElementById('processing-text').textContent=t; document.getElementById('processing-progress').style.width='0%'; document.getElementById('processing-overlay').style.display='flex'; }
function hideProcessing() { document.getElementById('processing-overlay').style.display='none'; }
