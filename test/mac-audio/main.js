'use strict';

/**
 * Does a packaged Capito on a real Mac hear another program?
 *
 * Not part of the app. .github/workflows/mac-audio-test.yml packages the real
 * lib/systemAudio.js, preload.js, Info.plist and entitlements around this
 * entry point, plays a 1 kHz tone with afplay, and reads the JSON written
 * here. The page asks for audio exactly as app-capito's captureSources.ts does.
 */
process.env.CAPITO_URL = 'http://localhost:8123';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { app, BrowserWindow, desktopCapturer, session, systemPreferences } = require('electron');
const { applySystemAudio, SYSTEM_AUDIO_SUPPORTED, SYSTEM_AUDIO_ARG } = require('../../lib/systemAudio');

/** 'app' is what ships; the rest are controls for telling the code from the runner. */
const MODE = process.env.CAPITO_TEST_MODE || 'app';
const KEEP_VIDEO = MODE.endsWith('keep');

const OUT = '/tmp/capito-audio-result.json';
const finish = (result) => {
  fs.writeFileSync(OUT, JSON.stringify({
    mode: MODE,
    macos: process.getSystemVersion(),
    supported: SYSTEM_AUDIO_SUPPORTED,
    screenPermission: systemPreferences.getMediaAccessStatus('screen'),
    ...result,
  }, null, 2));
  app.exit(0);
};
setTimeout(() => finish({ error: 'timed out' }), 45_000);

const capture = `(async () => {
  const bridge = !!(window.capitoDesktop && window.capitoDesktop.systemAudio);
  try {
    const display = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: { suppressLocalAudioPlayback: false, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      systemAudio: 'include', selfBrowserSurface: 'exclude', surfaceSwitching: 'include', preferCurrentTab: false,
    });
    if (!${KEEP_VIDEO}) display.getVideoTracks().forEach((t) => t.stop());
    const tracks = display.getAudioTracks();
    const stateAtStart = tracks.map((t) => t.readyState);
    const track = tracks.map((t) => ({ label: t.label, muted: t.muted, settings: t.getSettings() }));
    const ctx = new AudioContext();
    await ctx.resume();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 8192;
    if (tracks.length) ctx.createMediaStreamSource(new MediaStream(tracks)).connect(analyser);
    const time = new Float32Array(analyser.fftSize);
    const freq = new Float32Array(analyser.frequencyBinCount);
    let peakRms = 0, peakHz = 0, loudReads = 0;
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 100));
      analyser.getFloatTimeDomainData(time);
      const rms = Math.sqrt(time.reduce((s, v) => s + v * v, 0) / time.length);
      if (rms > 0.001) loudReads++;
      if (rms > peakRms) {
        peakRms = rms;
        analyser.getFloatFrequencyData(freq);
        peakHz = Math.round(freq.indexOf(Math.max(...freq)) * ctx.sampleRate / analyser.fftSize);
      }
    }
    return { bridge, track, stateAtStart, stateAtEnd: tracks.map((t) => t.readyState), peakRms, peakHz, loudReads };
  } catch (e) {
    return { bridge, error: e.name + ': ' + e.message };
  }
})()`;

app.whenReady().then(async () => {
  http.createServer((_q, r) => {
    r.setHeader('content-type', 'text/html');
    r.end('<!doctype html><title>capito audio test</title>');
  }).listen(8123);
  applySystemAudio(session.defaultSession);
  if (MODE.startsWith('screen')) {
    session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
      const [video] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      callback(video ? { video, audio: 'loopback' } : {});
    });
  }
  const win = new BrowserWindow({
    webPreferences: {
      preload: path.join(__dirname, '..', '..', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      autoplayPolicy: 'no-user-gesture-required',
      additionalArguments: SYSTEM_AUDIO_SUPPORTED ? [SYSTEM_AUDIO_ARG] : [],
    },
  });
  await win.loadURL(process.env.CAPITO_URL);
  finish(await win.webContents.executeJavaScript(capture, true));
}).catch((e) => finish({ error: String(e) }));
