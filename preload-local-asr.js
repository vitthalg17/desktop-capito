// PARKED. Nothing references this file: the local-transcription experiment is
// unwired in main.js and excluded from the packaged build. Transcription runs
// on gpt-4o-mini-transcribe in the Supabase edge function. See "Local
// transcription" in the README for the measurements, and main.js for how to
// revive it.

'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * The bridge for the local-transcription test window, and nothing else.
 *
 * Deliberately not part of `preload.js`. That one is loaded into every page
 * from app.trycapito.com, and handing a remote origin the ability to run a
 * native binary over arbitrary bytes is not a trade worth making for an
 * experiment. This preload is only ever attached to the local file:// page in
 * renderer/local-asr-test.html.
 */
contextBridge.exposeInMainWorld('capitoAsr', {
  /** { ready, missing, assetDir, model, cpus, fetchCommand } */
  status: () => ipcRenderer.invoke('capito-asr:status'),
  /**
   * Transcribe 16 kHz mono WAV bytes.
   * @param {ArrayBuffer} wav
   * @param {{ model?: string, threads?: number, language?: string }} [options]
   * @returns {Promise<{ text, segments, ms, peakRssMb, threads, model }>}
   */
  transcribe: (wav, options) => ipcRenderer.invoke('capito-asr:transcribe', wav, options),
});
