// PARKED. Nothing references this file: the local-transcription experiment is
// unwired in main.js and excluded from the packaged build. Transcription runs
// on gpt-4o-mini-transcribe in the Supabase edge function. See "Local
// transcription" in the README for the measurements, and main.js for how to
// revive it.

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');
const { spawn, execFile, execFileSync } = require('node:child_process');

/**
 * Local speech-to-text, as an experiment.
 *
 * A measuring instrument, not a feature. The question it exists to answer is
 * whether an ASR model running on the student's own machine is good enough to
 * stand in for the transcription API, and what it costs in RAM and wall time.
 * Nothing in the recording flow calls it; the test window does, on a file the
 * user picks.
 *
 * Shape of it, and why:
 *
 * - **sherpa-onnx's one-shot CLI**, not its Node addon and not its websocket
 *   server. Capito transcribes in batches after a class, so it never needs a
 *   model resident the way a dictation app does: spawn, transcribe, exit, and
 *   the idle cost is zero. The separate process is also what makes peak memory
 *   measurable at all — the figure below is the child's, uncontaminated by
 *   Electron's own several hundred megabytes.
 * - **Always through the VAD**, never the plain offline runner. See
 *   MAX_UTTERANCE_SECONDS: for at least one model this is not a tuning choice.
 * - **The renderer does the decoding.** sherpa wants 16 kHz mono PCM and the
 *   recordings are webm/opus; Chromium already has every decoder, so the test
 *   page resamples with an OfflineAudioContext and hands over a WAV. No ffmpeg
 *   to ship, and m4a and mp3 work the same way.
 */

/** Where `npm run fetch:local-asr` puts the runtime and the models. */
const ASSET_DIR = path.join(__dirname, '..', '.local-asr');

const SHERPA_DIR = 'sherpa-onnx-v1.13.4-win-x64-shared-MD-Release';

/** Silero, ~640 KB. Shared by every model below. */
const VAD_MODEL = 'silero_vad.onnx';

/**
 * Parakeet's exported encoder runs out of relative positional encoding at
 * about 2477 frames — roughly 198 seconds after 8x subsampling of 100 fps
 * features. Past that onnxruntime does not degrade, it fails outright, with a
 * broadcast error deep in layer 0 that says nothing about length.
 *
 * So chunking is mandatory rather than an optimisation, and chunks have to
 * fall on silences or words get cut in half. That is what the VAD is for.
 * Whisper has a tighter limit still — its native window is 30 seconds — so
 * each model carries its own ceiling in `maxSpeechSeconds`.
 *
 * It is also what keeps memory flat: the encoder only ever sees one utterance,
 * so a three-hour lecture costs no more than a three-minute one.
 */
const MAX_UTTERANCE_SECONDS = 198;

/* ------------------------------------------------------------------ */
/* The models under test                                               */
/* ------------------------------------------------------------------ */

/**
 * Each entry knows its own files and its own command-line shape, because
 * sherpa spells every model family differently: a transducer takes
 * encoder/decoder/joiner, Whisper takes --whisper-*, a CTC model takes one
 * --*-model. Adding a candidate is adding a row here.
 */
const MODELS = {
  'parakeet-en': {
    label: 'Parakeet unified-en 0.6B (int8)',
    languages: 'English only',
    dir: 'sherpa-onnx-nemo-parakeet-unified-en-0.6b-int8-non-streaming',
    files: {
      encoder: 'encoder.int8.onnx',
      decoder: 'decoder.int8.onnx',
      joiner: 'joiner.int8.onnx',
      tokens: 'tokens.txt',
    },
    // Well inside the 198 s ceiling, and long utterances only raise peak RAM.
    maxSpeechSeconds: 30,
    args: (p) => [
      `--encoder=${p.encoder}`,
      `--decoder=${p.decoder}`,
      `--joiner=${p.joiner}`,
      `--tokens=${p.tokens}`,
    ],
  },

  'whisper-turbo': {
    label: 'Whisper large-v3-turbo (int8)',
    languages: '~100, auto-detected',
    dir: 'sherpa-onnx-whisper-turbo',
    files: {
      encoder: 'turbo-encoder.int8.onnx',
      decoder: 'turbo-decoder.int8.onnx',
      tokens: 'turbo-tokens.txt',
    },
    // Whisper's own window is 30 s; anything past it is silently truncated,
    // so the VAD is told to cut before that rather than after.
    maxSpeechSeconds: 28,
    args: (p, options) => [
      `--whisper-encoder=${p.encoder}`,
      `--whisper-decoder=${p.decoder}`,
      `--tokens=${p.tokens}`,
      // sherpa's own guidance: 50 for English-only models, 300 for multilingual.
      '--whisper-tail-paddings=300',
      // Left unset, Whisper detects per utterance — which on code-mixed audio
      // can flip language mid-lecture. Pinning it is the fix, when we know it.
      ...(options.language ? [`--whisper-language=${options.language}`] : []),
    ],
  },

  'omnilingual-300m': {
    label: 'Omnilingual ASR 300M CTC v2 (int8)',
    languages: '1600, incl. Hindi',
    dir: 'sherpa-onnx-omnilingual-asr-1600-languages-300M-ctc-v2-int8-2026-02-05',
    files: { model: 'model.int8.onnx', tokens: 'tokens.txt' },
    maxSpeechSeconds: 30,
    args: (p) => [`--omnilingual-asr-model=${p.model}`, `--tokens=${p.tokens}`],
  },
};

const DEFAULT_MODEL = 'parakeet-en';

function binaryPath() {
  const exe = process.platform === 'win32'
    ? 'sherpa-onnx-vad-with-offline-asr.exe'
    : 'sherpa-onnx-vad-with-offline-asr';
  return path.join(ASSET_DIR, SHERPA_DIR, 'bin', exe);
}

function vadModelPath() {
  return path.join(ASSET_DIR, VAD_MODEL);
}

/** Absolute paths for one model's files, keyed as its `args` expects them. */
function modelPaths(key) {
  const model = MODELS[key];
  const out = {};
  for (const [name, file] of Object.entries(model.files)) {
    out[name] = path.join(ASSET_DIR, model.dir, file);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Smart App Control                                                   */
/* ------------------------------------------------------------------ */

/**
 * Whether Windows Smart App Control is enforcing.
 *
 * It refuses to execute any unsigned binary, and sherpa-onnx is unsigned, so
 * on a machine with this on nothing here can run — no amount of unblocking the
 * file or moving it helps. Worth knowing before the user picks a lecture and
 * waits, rather than after, so the test page says it up front.
 *
 * 0 off · 1 enforcing · 2 evaluation. Absent on Windows 10 and on machines
 * upgraded rather than clean-installed, which is why "unknown" means fine.
 */
function smartAppControlState() {
  if (process.platform !== 'win32') return 'not-applicable';
  try {
    const out = execFileSync(
      'reg',
      ['query', String.raw`HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy`, '/v', 'VerifiedAndReputablePolicyState'],
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const match = out.match(/REG_DWORD\s+0x([0-9a-f]+)/i);
    const value = match ? Number.parseInt(match[1], 16) : null;
    if (value === 1) return 'enforcing';
    if (value === 2) return 'evaluation';
    if (value === 0) return 'off';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/* ------------------------------------------------------------------ */
/* Status                                                              */
/* ------------------------------------------------------------------ */

/** On-disk size of a model directory, so the page can show what it costs. */
function directorySizeMb(dir) {
  try {
    let total = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile()) total += fs.statSync(path.join(dir, entry.name)).size;
    }
    return Math.round(total / (1024 * 1024));
  } catch {
    return 0;
  }
}

/**
 * What is present and what is not, per model. The test page lists this rather
 * than a bare "not ready", because the usual reason is simply that a model has
 * not been fetched yet — and with several candidates, which one matters.
 */
function status() {
  const runtimeMissing = [];
  if (!fs.existsSync(binaryPath())) runtimeMissing.push(path.relative(ASSET_DIR, binaryPath()));
  if (!fs.existsSync(vadModelPath())) runtimeMissing.push(VAD_MODEL);

  const models = Object.entries(MODELS).map(([key, model]) => {
    const paths = modelPaths(key);
    const missing = Object.values(paths).filter((file) => !fs.existsSync(file));
    return {
      key,
      label: model.label,
      languages: model.languages,
      ready: runtimeMissing.length === 0 && missing.length === 0,
      sizeMb: directorySizeMb(path.join(ASSET_DIR, model.dir)),
    };
  });

  return {
    ready: models.some((m) => m.ready),
    models,
    defaultModel: models.find((m) => m.key === DEFAULT_MODEL && m.ready)
      ? DEFAULT_MODEL
      : (models.find((m) => m.ready) || {}).key || DEFAULT_MODEL,
    runtimeMissing,
    assetDir: ASSET_DIR,
    cpus: os.cpus().length,
    fetchCommand: 'npm run fetch:local-asr',
    maxUtteranceSeconds: MAX_UTTERANCE_SECONDS,
    smartAppControl: smartAppControlState(),
  };
}

/* ------------------------------------------------------------------ */
/* Peak memory                                                         */
/* ------------------------------------------------------------------ */

/**
 * Watch a child's peak resident memory until it exits.
 *
 * The whole point of the experiment is this number, so it is measured rather
 * than estimated. Windows keeps a running high-water mark per process
 * (`PeakWorkingSet64`); elsewhere there is no such counter, so we sample and
 * keep the max. Best-effort throughout: a failure here costs the memory
 * figure, never the transcript.
 */
function watchPeakMemory(pid) {
  let peakBytes = 0;
  let stop = () => {};

  if (process.platform === 'win32') {
    // Sampled while the process is alive, not read after it goes: a Process
    // object PowerShell did not start stops answering the moment it exits.
    // PeakWorkingSet64 is itself a high-water mark, so the last sample before
    // exit already carries the peak. One long-lived watcher, because spawning
    // PowerShell per sample would cost more memory than the thing measured.
    const script = `
      $ErrorActionPreference = 'SilentlyContinue'
      $p = Get-Process -Id ${pid}
      if (-not $p) { exit }
      $peak = 0
      while ($true) {
        try { $p.Refresh() } catch { break }
        if ($p.HasExited) { break }
        $ws = $p.PeakWorkingSet64
        if ($ws -gt $peak) { $peak = $ws }
        Start-Sleep -Milliseconds 100
      }
      $peak
    `;
    const watcher = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
    });
    let out = '';
    watcher.stdout.on('data', (d) => { out += d.toString(); });
    watcher.on('error', () => {});
    const done = new Promise((resolve) => {
      watcher.on('close', () => {
        const value = Number.parseInt(out.trim(), 10);
        if (Number.isFinite(value)) peakBytes = value;
        resolve();
      });
    });
    stop = () => done;
  } else {
    const timer = setInterval(() => {
      execFile('ps', ['-o', 'rss=', '-p', String(pid)], (error, stdout) => {
        if (error) return;
        const kb = Number.parseInt(stdout.trim(), 10); // ps reports kilobytes
        if (Number.isFinite(kb)) peakBytes = Math.max(peakBytes, kb * 1024);
      });
    }, 150);
    stop = async () => { clearInterval(timer); };
  }

  return { finish: async () => { await stop(); return peakBytes; } };
}

/* ------------------------------------------------------------------ */
/* Running it                                                          */
/* ------------------------------------------------------------------ */

/**
 * The VAD runner prints one line per detected utterance:
 *
 *   12.345 -- 18.901: Today we are looking at Markovnikov's rule.
 *
 * Kept as segments rather than flattened away — the timestamps are what a
 * transcript view needs to seek the audio, and they cost nothing to carry.
 */
function parseSegments(output) {
  const segments = [];
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+(?:\.\d+)?)\s*--\s*(\d+(?:\.\d+)?)\s*:\s*(.+)$/);
    if (!match) continue;
    const text = match[3].trim();
    if (text) segments.push({ start: Number(match[1]), end: Number(match[2]), text });
  }
  return segments;
}

/**
 * Turn a failed launch into something that says what to do about it.
 *
 * Windows reports a policy refusal to Node as a bare `spawn UNKNOWN` — no
 * code, no message — and depending on where CreateProcess gives up it arrives
 * either as a thrown exception or as an 'error' event. Neither says "Smart App
 * Control"; the registry is what actually identifies it.
 */
function describeSpawnFailure(error, state) {
  const blocked =
    /Application Control policy/i.test(error.message) ||
    (process.platform === 'win32' && state.smartAppControl === 'enforcing');
  if (!blocked) return error;
  return new Error(
    'Windows Smart App Control blocked sherpa-onnx. It is an unsigned binary, and Smart App Control refuses those outright — nothing about the model or the audio is at fault. See "Smart App Control" in the README.'
  );
}

/**
 * Transcribe a 16 kHz mono WAV and report what it cost.
 *
 * @param {string} wavPath
 * @param {{ model?: string, threads?: number, language?: string }} [options]
 * @returns {Promise<{ text, segments, ms, peakRssMb, threads, model }>}
 */
function transcribeWav(wavPath, options = {}) {
  const state = status();
  const key = options.model && MODELS[options.model] ? options.model : state.defaultModel;
  const model = MODELS[key];
  const entry = state.models.find((m) => m.key === key);

  if (!entry || !entry.ready) {
    const missing = state.runtimeMissing.length ? state.runtimeMissing.join(', ') : model.dir;
    return Promise.reject(
      new Error(`${model.label} is not downloaded (${missing}). Run ${state.fetchCommand}.`)
    );
  }

  // Half the cores by default: a student's laptop is doing other things, and a
  // lecture transcribing in the background must not make the machine crawl.
  const threads = options.threads || Math.max(1, Math.floor(os.cpus().length / 2));

  const args = [
    `--silero-vad-model=${vadModelPath()}`,
    `--silero-vad-max-speech-duration=${model.maxSpeechSeconds}`,
    ...model.args(modelPaths(key), options),
    `--num-threads=${threads}`,
    // Absolute: the child runs from the binary's own directory (below), so a
    // relative path would resolve against sherpa's bin folder.
    path.resolve(wavPath),
  ];

  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    let child;
    try {
      child = spawn(binaryPath(), args, {
        windowsHide: true,
        // The DLLs sit beside the exe; started elsewhere it would not find them.
        cwd: path.dirname(binaryPath()),
      });
    } catch (error) {
      reject(describeSpawnFailure(error, state));
      return;
    }

    const memory = watchPeakMemory(child.pid);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });

    child.on('error', (error) => reject(describeSpawnFailure(error, state)));

    child.on('close', async (code) => {
      const ms = Date.now() - startedAt;
      const peakBytes = await memory.finish();
      if (code !== 0) {
        // sherpa dumps its whole resolved config on failure; the last few
        // lines are the part that says what actually went wrong.
        const tail = stderr.trim().split(/\r?\n/).slice(-4).join('\n');
        reject(new Error(tail || `sherpa-onnx exited with code ${code}`));
        return;
      }
      // Which stream the utterances land on has moved between releases, and
      // the config dump on the other one never matches the segment pattern.
      const segments = parseSegments(`${stdout}\n${stderr}`);
      resolve({
        text: segments.map((s) => s.text).join(' '),
        segments,
        ms,
        peakRssMb: Math.round((peakBytes / (1024 * 1024)) * 10) / 10,
        threads,
        model: model.label,
      });
    });
  });
}

/** Writes the WAV the renderer built, transcribes it, and cleans up after. */
async function transcribeWavBuffer(buffer, options = {}) {
  const file = path.join(
    app.getPath('temp'),
    `capito-asr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.wav`
  );
  await fs.promises.writeFile(file, Buffer.from(buffer));
  try {
    return await transcribeWav(file, options);
  } finally {
    fs.promises.unlink(file).catch(() => {});
  }
}

module.exports = { status, transcribeWav, transcribeWavBuffer, MODELS };
