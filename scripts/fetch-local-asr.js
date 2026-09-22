#!/usr/bin/env node

// PARKED. Nothing references this file: the local-transcription experiment is
// unwired in main.js and excluded from the packaged build. Transcription runs
// on gpt-4o-mini-transcribe in the Supabase edge function. See "Local
// transcription" in the README for the measurements, and main.js for how to
// revive it.

'use strict';

/**
 * Fetches the local-transcription experiment's runtime and model.
 *
 * Roughly 520 MB over the wire, 680 MB on disk, into `.local-asr/` — which is
 * gitignored, because none of this belongs in the repo. Idempotent: an archive
 * that is already extracted is skipped, so re-running it after a failed
 * download costs nothing.
 *
 *   npm run fetch:local-asr
 *
 * Only win32-x64 and the two mac/linux equivalents are listed; this is an
 * experiment, not a shipping matrix.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const SHERPA_VERSION = '1.13.4';
const ASSET_DIR = path.join(__dirname, '..', '.local-asr');

/** The sherpa-onnx release archive differs per platform; the model does not. */
const RUNTIMES = {
  'win32-x64': `sherpa-onnx-v${SHERPA_VERSION}-win-x64-shared-MD-Release`,
  'darwin-arm64': `sherpa-onnx-v${SHERPA_VERSION}-osx-universal2-shared`,
  'darwin-x64': `sherpa-onnx-v${SHERPA_VERSION}-osx-universal2-shared`,
  'linux-x64': `sherpa-onnx-v${SHERPA_VERSION}-linux-x64-shared`,
};

const MODEL_NAME = 'sherpa-onnx-nemo-parakeet-unified-en-0.6b-int8-non-streaming';

/**
 * Silero VAD, ~640 KB, and not optional: the encoder cannot take more than
 * about 198 seconds in one go, so long audio has to be cut at silences before
 * it ever reaches the model. See MAX_UTTERANCE_SECONDS in lib/local-asr.js.
 */
const VAD_URL =
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx';

function targets() {
  const key = `${process.platform}-${process.arch}`;
  const runtime = RUNTIMES[key];
  if (!runtime) {
    throw new Error(`No sherpa-onnx build listed for ${key}. Add one to scripts/fetch-local-asr.js.`);
  }
  return [
    {
      label: 'sherpa-onnx runtime',
      dir: runtime,
      url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${SHERPA_VERSION}/${runtime}.tar.bz2`,
    },
    {
      label: 'parakeet-unified-en-0.6b (int8)',
      dir: MODEL_NAME,
      url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${MODEL_NAME}.tar.bz2`,
    },
  ];
}

async function download(url, destination) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText} for ${url}`);

  const total = Number(response.headers.get('content-length')) || 0;
  let received = 0;
  let lastPrinted = 0;

  const out = fs.createWriteStream(destination);
  for await (const chunk of response.body) {
    received += chunk.length;
    out.write(chunk);
    // One line per 5%, so a 500 MB download says something without scrolling.
    const percent = total ? Math.floor((received / total) * 100) : 0;
    if (total && percent >= lastPrinted + 5) {
      lastPrinted = percent;
      process.stdout.write(`    ${percent}%  (${(received / 1e6).toFixed(0)} MB)\n`);
    }
  }
  await new Promise((resolve, reject) => out.end(resolve).on('error', reject));
}

function extract(archive, into) {
  // -j is GNU tar's bzip2 flag; bsdtar (which is what Windows ships) detects
  // the compression on its own and rejects nothing here either.
  try {
    execFileSync('tar', ['-xjf', archive, '-C', into], { stdio: 'inherit' });
  } catch {
    execFileSync('tar', ['-xf', archive, '-C', into], { stdio: 'inherit' });
  }
}

async function main() {
  fs.mkdirSync(ASSET_DIR, { recursive: true });

  const vad = path.join(ASSET_DIR, 'silero_vad.onnx');
  if (fs.existsSync(vad)) {
    console.log('✓ silero VAD — already present');
  } else {
    console.log('↓ silero VAD');
    await download(VAD_URL, vad);
    console.log('✓ silero VAD');
  }

  for (const target of targets()) {
    const extracted = path.join(ASSET_DIR, target.dir);
    if (fs.existsSync(extracted)) {
      console.log(`✓ ${target.label} — already present`);
      continue;
    }

    const archive = path.join(ASSET_DIR, `${target.dir}.tar.bz2`);
    if (!fs.existsSync(archive)) {
      console.log(`↓ ${target.label}`);
      await download(target.url, archive);
    }

    console.log(`  extracting ${target.label}…`);
    extract(archive, ASSET_DIR);
    fs.rmSync(archive, { force: true });
    console.log(`✓ ${target.label}`);
  }

  console.log(`\nReady in ${ASSET_DIR}`);
  console.log('Open it from the app: Help → Local Transcription (experiment)…');
}

main().catch((error) => {
  console.error(`\nFailed: ${error.message}`);
  process.exit(1);
});
