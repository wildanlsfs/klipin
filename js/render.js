// Render MP4 di browser: WebCodecs (H.264 + AAC/Opus) + mp4-muxer.
// Tidak real-time — frame di-encode secepat GPU/CPU mampu.

import { Muxer, ArrayBufferTarget, FileSystemWritableFileStreamTarget } from '../lib/mp4-muxer.mjs';
import { resample, findPauses } from './audio.js';
import { subtitleCues } from './scenes.js';
import { buildShots, shotCamera, timeCallouts, findStamps, sfxPlan, mixSfx } from './motion.js';

const AUDIO_RATE = 48000;
const FADE = 0.4; // detik crossfade antar scene

export function outputSize(ratio, res) {
  const short = res === 720 ? 720 : 1080;
  const even = (n) => Math.round(n / 2) * 2;
  if (ratio === '9:16') return { w: short, h: even((short * 16) / 9) };
  if (ratio === '1:1') return { w: short, h: short };
  return { w: even((short * 16) / 9), h: short };
}

// Error yang ditampilkan ke pengguna: pesan jelas + saran, detail teknis terpisah.
export class RenderError extends Error {
  constructor(message, { hint = '', detail = '', stalled = false } = {}) {
    super(message);
    this.name = 'RenderError';
    this.hint = hint;
    this.detail = detail;
    this.stalled = stalled;
  }
}

const withTimeout = (promise, ms, onTimeout) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(onTimeout()), ms)),
]);

// Memberi giliran ke event loop tanpa setTimeout: di panel/tab latar belakang Chrome hanya menjalankan
// setTimeout sekali per menit, sehingga render tersendat dan salah dikira encoder macet.
const nextTask = () => new Promise((resolve) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); resolve(); };
  port2.postMessage(0);
});

async function pickVideoConfig(w, h, fps, hardwareAcceleration = 'no-preference') {
  if (typeof VideoEncoder === 'undefined') {
    throw new RenderError('Browser ini tidak bisa membuat video (WebCodecs tidak tersedia).', { hint: 'Pakai Google Chrome versi terbaru di komputer (bukan HP).' });
  }
  const bitrate = w * h >= 1920 * 1080 ? 8_000_000 : 4_000_000;
  for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e028', 'avc1.640033']) {
    const cfg = { codec, width: w, height: h, bitrate, framerate: fps, avc: { format: 'avc' }, latencyMode: 'quality', hardwareAcceleration };
    try {
      const ok = await withTimeout(VideoEncoder.isConfigSupported(cfg), 10000, () => new Error('timeout'));
      if (ok.supported) return cfg;
    } catch {}
  }
  throw new RenderError('Komputer ini tidak bisa meng-encode video H.264.', {
    hint: 'Update Chrome dan driver kartu grafis, atau coba resolusi 720p.',
  });
}

async function pickAudioConfig() {
  const candidates = [
    { mux: 'aac', cfg: { codec: 'mp4a.40.2', sampleRate: AUDIO_RATE, numberOfChannels: 1, bitrate: 128_000 } },
    { mux: 'aac', cfg: { codec: 'mp4a.40.2', sampleRate: AUDIO_RATE, numberOfChannels: 2, bitrate: 160_000 } },
    { mux: 'opus', cfg: { codec: 'opus', sampleRate: AUDIO_RATE, numberOfChannels: 1, bitrate: 128_000 } },
  ];
  for (const c of candidates) {
    try {
      if ((await AudioEncoder.isConfigSupported(c.cfg)).supported) return c;
    } catch {}
  }
  throw new Error('Browser ini tidak mendukung encode audio AAC/Opus.');
}

async function loadBitmap(src, label) {
  try {
    return await withTimeout((async () => createImageBitmap(await (await fetch(src)).blob()))(), 20000, () => new Error('timeout'));
  } catch (e) {
    throw new RenderError(`Gambar ${label} rusak atau tidak bisa dibaca.`, {
      hint: `Buka langkah 4, lalu buat ulang (↻) atau upload ulang gambar ${label}.`, detail: e.message,
    });
  }
}

function drawCover(ctx, img, w, h, zoom, panX, panY, alpha) {
  const scale = Math.max(w / img.width, h / img.height) * zoom;
  const dw = img.width * scale, dh = img.height * scale;
  const maxX = (dw - w) / 2, maxY = (dh - h) / 2;
  ctx.globalAlpha = alpha;
  ctx.drawImage(img, (w - dw) / 2 + panX * maxX, (h - dh) / 2 + panY * maxY, dw, dh);
  ctx.globalAlpha = 1;
}

// Gerakan kamera pelan (Ken Burns) — variasi berbeda tiap scene.
function kenBurns(i, p) {
  const e = p * p * (3 - 2 * p) * 0.6 + p * 0.4; // ease halus, tetap bergerak
  switch (i % 4) {
    case 0: return { zoom: 1.0 + 0.12 * e, panX: 0, panY: 0 };
    case 1: return { zoom: 1.12 - 0.12 * e, panX: 0, panY: 0 };
    case 2: return { zoom: 1.1, panX: -0.8 + 1.6 * e, panY: 0 };
    default: return { zoom: 1.04 + 0.08 * e, panX: 0, panY: 0.6 - 1.2 * e };
  }
}

function wrapLines(ctx, text, maxW) {
  const words = text.split(' ');
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxW && line) { lines.push(line); line = w; }
    else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

function drawSubtitle(ctx, text, w, h) {
  const vertical = h > w;
  const size = Math.round(vertical ? w * 0.06 : h * 0.052);
  ctx.font = `800 ${size}px "Inter", "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  const maxW = vertical ? w * 0.76 : w * 0.84;
  const cx = vertical ? w * 0.46 : w / 2;
  const lines = wrapLines(ctx, text, maxW);
  const lh = size * 1.25;
  const baseY = vertical ? h * 0.72 : h * 0.86;
  const y0 = baseY - ((lines.length - 1) * lh) / 2;
  lines.forEach((ln, k) => {
    const y = y0 + k * lh;
    ctx.lineWidth = size * 0.2;
    ctx.strokeStyle = 'rgba(0,0,0,0.9)';
    ctx.strokeText(ln, cx, y);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(ln, cx, y);
  });
}

// Teks hook besar di detik-detik pertama (frame yang dilihat orang saat menggulir feed).
// "A | B" = dua sisi kontras (merah | hijau); selain itu baris pertama kuning, sisanya putih.
const HOOK_FONT = (size) => `900 ${size}px Impact, "Anton", "Arial Black", "Helvetica Neue", sans-serif`;
const hookCase = (t) => t.toUpperCase().replace(/\bRP(?=\s?\d)/g, 'Rp'); // "Rp100", bukan "RP100"
function fitHook(ctx, text, maxW, maxLines, maxSize) {
  const words = hookCase(text).split(/\s+/).filter(Boolean);
  // "HARGA Rp25 RB" yang tidak muat satu baris dipecah sebelum angkanya: "HARGA" / "Rp25 RB" (angka tidak terpotong)
  const n = words.findIndex((x) => /^[Rr]p|^[+−-]?\d/.test(x));
  const split = n > 0 && maxLines >= 2 ? [words.slice(0, n).join(' '), words.slice(n).join(' ')] : null;
  for (let size = maxSize; size >= 28; size -= 4) {
    ctx.font = HOOK_FONT(size);
    const one = words.join(' ');
    const lines = ctx.measureText(one).width <= maxW ? [one] : split || wrapLines(ctx, one, maxW);
    if (lines.length <= maxLines && lines.every((l) => ctx.measureText(l).width <= maxW)) return { size, lines };
  }
  ctx.font = HOOK_FONT(28);
  return { size: 28, lines: wrapLines(ctx, words.join(' '), maxW) };
}

function drawHook(ctx, text, w, h, alpha) {
  const vertical = h > w;
  const parts = text.split('|').map((x) => x.trim()).filter(Boolean).slice(0, 2);
  if (!vertical && parts.length === 2) return drawHookSides(ctx, parts, w, h, alpha);
  const maxW = w * (vertical ? 0.86 : 0.8);
  const maxSize = Math.round(vertical ? w * 0.15 : h * 0.16);
  const same = parts.length === 2 ? Math.min(...parts.map((p) => fitHook(ctx, p, maxW, 2, maxSize).size)) : 0; // dua sisi sama besar
  const blocks = parts.length === 2
    ? parts.map((p, k) => ({ ...fitHook(ctx, p, maxW, 2, same), colors: [['#ff3b3b'], ['#3ddc63']][k] }))
    : [{ ...fitHook(ctx, parts[0] || '', maxW, 3, maxSize), colors: ['#ffd400', '#ffffff'] }];
  const gap = (blocks[0].size || 40) * 0.35;
  const heights = blocks.map((b) => b.lines.length * b.size * 1.04);
  const total = heights.reduce((a, b) => a + b, 0) + gap * (blocks.length - 1);
  // vertikal: di atas (subtitle ada di ±72% tinggi); 16:9: sedikit di atas tengah
  const top = vertical ? h * 0.14 : (h - total) / 2 - h * 0.08;

  ctx.save();
  ctx.globalAlpha = alpha;
  const g = ctx.createLinearGradient(0, top - h * 0.08, 0, top + total + h * 0.08);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(0.25, 'rgba(0,0,0,.55)');
  g.addColorStop(0.75, 'rgba(0,0,0,.55)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, top - h * 0.08, w, total + h * 0.16);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  let y = top;
  blocks.forEach((b, n) => {
    ctx.font = HOOK_FONT(b.size);
    b.lines.forEach((l, k) => {
      ctx.lineWidth = Math.max(6, b.size * 0.14);
      ctx.strokeStyle = '#000';
      ctx.strokeText(l, w / 2, y);
      ctx.fillStyle = b.colors[Math.min(k, b.colors.length - 1)];
      ctx.fillText(l, w / 2, y);
      y += b.size * 1.04;
    });
    if (n < blocks.length - 1) y += gap;
  });
  ctx.restore();
}

// Angka penting di layar: kartu putih bergaya catatan papan tulis, muncul dengan efek "pop" saat scene-nya mulai.
function drawCallout(ctx, text, w, h, age) {
  const vertical = h > w;
  const base = Math.round(vertical ? w * 0.095 : h * 0.095);
  const t = hookCase(text).trim();
  const maxW = vertical ? w * 0.74 : w * 0.82;
  const red = '#e02424';
  // baris = daftar [teks, warna]; bagian setelah "→" (hasil/perubahan) merah, sisanya hitam
  const [a, b] = t.split('→');
  let one, two;
  if (b != null) {
    one = [[[`${a.trim()} → `, '#111'], [b.trim(), red]]];
    two = [[[`${a.trim()} →`, '#111']], [[b.trim(), red]]];
  } else {
    const color = t.startsWith('−') || t.startsWith('-') ? red : t.startsWith('+') ? '#16a34a' : '#111';
    one = [[[t, color]]];
    const words = t.split(/\s+/);
    const mid = Math.max(1, Math.ceil(words.length / 2));
    two = words.length > 1 ? [[[words.slice(0, mid).join(' '), color]], [[words.slice(mid).join(' '), color]]] : one;
  }
  ctx.save();
  ctx.font = HOOK_FONT(base);
  const widthOf = (lines) => Math.max(...lines.map((l) => l.reduce((s, [x]) => s + ctx.measureText(x).width, 0)));
  // satu baris kalau cukup (boleh diperkecil sampai 80%), selain itu dua baris
  let lines = one, wid = widthOf(one);
  if (wid * 0.8 > maxW) { lines = two; wid = widthOf(two); }
  const size = Math.round(base * Math.min(1, maxW / wid));
  ctx.font = HOOK_FONT(size);
  const tw = widthOf(lines);
  const lh = size * 1.04;
  const padX = size * 0.45, padY = size * 0.28;
  const bw = tw + padX * 2, bh = lh * lines.length + padY * 2;
  const cx = vertical ? w * 0.46 : w * 0.06 + bw / 2;
  const cy = vertical ? h * 0.15 : h * 0.1 + bh / 2;
  const k = Math.min(1, age / 0.18);
  const scale = 0.7 + 0.3 * (1 - (1 - k) ** 3); // ease-out
  ctx.translate(cx, cy);
  ctx.rotate(-0.04);
  ctx.scale(scale, scale);
  ctx.globalAlpha = Math.min(1, age / 0.12);
  ctx.shadowColor = 'rgba(0,0,0,.35)';
  ctx.shadowBlur = size * 0.3;
  ctx.shadowOffsetY = size * 0.08;
  ctx.fillStyle = '#fffdf5';
  ctx.beginPath();
  ctx.roundRect(-bw / 2, -bh / 2, bw, bh, size * 0.22);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = Math.max(3, size * 0.07);
  ctx.strokeStyle = '#111';
  ctx.stroke();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  lines.forEach((segs, i) => {
    const lw = segs.reduce((s, [x]) => s + ctx.measureText(x).width, 0);
    let x = -lw / 2;
    const y = (i - (lines.length - 1) / 2) * lh + size * 0.04;
    for (const [str, color] of segs) {
      ctx.fillStyle = color;
      ctx.fillText(str, x, y);
      x += ctx.measureText(str).width;
    }
  });
  ctx.restore();
}

// Stempel merah yang "jatuh" ke layar saat narator mematahkan dugaan penonton.
function drawStamp(ctx, text, w, h, age, left) {
  const vertical = h > w;
  const label = hookCase(text);
  let size = Math.round(vertical ? w * 0.13 : h * 0.13);
  ctx.save();
  ctx.font = HOOK_FONT(size);
  const maxW = w * (vertical ? 0.68 : 0.5);
  size = Math.round(size * Math.min(1, maxW / ctx.measureText(label).width));
  ctx.font = HOOK_FONT(size);
  const bw = ctx.measureText(label).width + size * 0.8, bh = size * 1.5;
  const k = Math.min(1, age / 0.12);
  const scale = 1 + 0.9 * (1 - k) ** 2;
  ctx.translate(vertical ? w * 0.46 : w / 2, h * (vertical ? 0.36 : 0.4));
  ctx.rotate(-0.13);
  ctx.scale(scale, scale);
  ctx.globalAlpha = Math.min(1, age / 0.06, Math.max(0, left / 0.12));
  ctx.fillStyle = 'rgba(255,255,255,.92)';
  ctx.beginPath();
  ctx.roundRect(-bw / 2, -bh / 2, bw, bh, size * 0.16);
  ctx.fill();
  ctx.lineWidth = Math.max(5, size * 0.1);
  ctx.strokeStyle = '#d61f1f';
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#d61f1f';
  ctx.fillText(label, 0, size * 0.05);
  ctx.restore();
}

// 16:9 dengan dua sisi: berdampingan dalam satu baris, kiri merah | kanan hijau.
function drawHookSides(ctx, parts, w, h, alpha) {
  const half = w / 2;
  const fits = parts.map((p) => fitHook(ctx, p, half * 0.84, 2, Math.round(h * 0.22)));
  const size = Math.min(...fits.map((f) => f.size)); // dua sisi sama besar
  const blocks = parts.map((p) => fitHook(ctx, p, half * 0.84, 2, size));
  const blockH = Math.max(...blocks.map((b) => b.lines.length)) * size * 1.04;
  const top = h * 0.3 - blockH / 2;
  ctx.save();
  ctx.globalAlpha = alpha;
  const g = ctx.createLinearGradient(0, top - h * 0.1, 0, top + blockH + h * 0.1);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(0.25, 'rgba(0,0,0,.55)');
  g.addColorStop(0.75, 'rgba(0,0,0,.55)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, top - h * 0.1, w, blockH + h * 0.2);
  ctx.fillStyle = 'rgba(255,255,255,.85)';
  ctx.fillRect(half - 3, top - h * 0.04, 6, blockH + h * 0.08); // garis pemisah
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  ctx.font = HOOK_FONT(size);
  blocks.forEach((b, k) => {
    const y0 = top + (blockH - b.lines.length * size * 1.04) / 2;
    b.lines.forEach((l, n) => {
      const x = half * k + half / 2, y = y0 + n * size * 1.04;
      ctx.lineWidth = Math.max(6, size * 0.14);
      ctx.strokeStyle = '#000';
      ctx.strokeText(l, x, y);
      ctx.fillStyle = k === 0 ? '#ff3b3b' : '#3ddc63';
      ctx.fillText(l, x, y);
    });
  });
  ctx.restore();
}

/**
 * @param {object} o
 * @param {Array} o.scenes   scene dengan .image (dataURL) dan .start/.end (detik)
 * @param {object|null} o.audio  { samples, sampleRate }
 * @param {FileSystemFileHandle|null} o.fileHandle  tujuan simpan (null → kembalikan Blob)
 */
const STALL_MS = 20000; // encoder tidak menerima/mengeluarkan frame selama ini → dianggap macet

function drawSafeZoneOverlay(ctx, w, h) {
  ctx.save();
  ctx.strokeStyle = 'rgba(250, 204, 21, 0.75)';
  ctx.fillStyle = 'rgba(250, 204, 21, 0.08)';
  ctx.lineWidth = Math.max(2, Math.round(w * 0.004));
  ctx.setLineDash([12, 8]);
  if (h > w) {
    // area aman 9:16: hindari ~14% atas, ~25% bawah, dan ~16% sisi kanan (tombol Shorts/Reels)
    const x = w * 0.05, y = h * 0.12, sw = w * 0.79, sh = h * 0.63;
    ctx.strokeRect(x, y, sw, sh);
    ctx.fillStyle = 'rgba(250, 204, 21, 0.9)';
    ctx.font = `700 ${Math.round(w * 0.028)}px system-ui, sans-serif`;
    ctx.fillText('SAFE ZONE 9:16', x + 10, y + Math.round(w * 0.04));
  } else {
    const x = w * 0.05, y = h * 0.06, sw = w * 0.9, sh = h * 0.86;
    ctx.strokeRect(x, y, sw, sh);
  }
  ctx.restore();
}

// Semua yang bergerak mengikuti narasi. `motion` false = gaya lama (crossfade + zoom pelan, angka di awal scene).
export function motionPlan({ scenes, timeline, cues, callouts = [], hook = null, motion = true }) {
  if (!motion) return { shots: null, callouts, stamps: [] };
  return {
    shots: buildShots(timeline, cues, { long: (timeline.at(-1)?.end || 0) > 120 }),
    callouts: timeCallouts(callouts, cues),
    stamps: findStamps(scenes, cues, { from: hook ? hook.sec : 0 }),
  };
}

/**
 * Gambar satu frame video pada waktu `t` (dipakai saat render MP4 dan live preview UI).
 */
export function drawFrame(ctx, { w, h, t, timeline, cues = [], hook = null, callouts = [], shots = null, stamps = [], showSafeZone = false, cueState = null }) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  if (!timeline?.length) return;

  let si = cueState ? cueState.si : 0;
  while (si < timeline.length - 1 && t >= timeline[si].end) si++;
  if (cueState) cueState.si = si;
  const sc = timeline[si];
  const p = Math.min(1, Math.max(0, (t - sc.start) / Math.max(0.001, sc.end - sc.start)));
  const into = t - sc.start;
  const shot = shots && (shots.find((x) => t >= x.start && t < x.end) || shots.at(-1));
  if (shot) {
    const bmp = timeline[shot.si].bmp;
    const cam = shotCamera(shot, t);
    if (bmp) drawCover(ctx, bmp, w, h, cam.zoom, cam.panX, cam.panY, 1);
  } else if (si > 0 && into < FADE && timeline[si - 1].bmp) {
    const prev = timeline[si - 1];
    const pp = Math.min(1, (t - prev.start) / Math.max(0.001, prev.end - prev.start));
    const kb0 = kenBurns(prev.k, pp);
    drawCover(ctx, prev.bmp, w, h, kb0.zoom, kb0.panX, kb0.panY, 1);
  }
  if (!shot && sc.bmp) {
    const kb = kenBurns(sc.k, p);
    drawCover(ctx, sc.bmp, w, h, kb.zoom, kb.panX, kb.panY, si > 0 && into < FADE ? into / FADE : 1);
  }

  if (cues.length) {
    let ci = cueState ? cueState.ci : 0;
    while (ci < cues.length - 1 && t >= cues[ci].end) ci++;
    if (cueState) cueState.ci = ci;
    if (t >= cues[ci].start && t < cues[ci].end) drawSubtitle(ctx, cues[ci].text, w, h);
  }
  const co = callouts.find((c) => t >= c.start && t < c.end);
  if (co && !(hook && t < hook.sec)) drawCallout(ctx, co.text, w, h, t - co.start);
  const st = stamps.find((x) => t >= x.start && t < x.end);
  if (st) drawStamp(ctx, st.text, w, h, t - st.start, st.end - t);
  if (hook && t < hook.sec) drawHook(ctx, hook.text, w, h, Math.min(1, (hook.sec - t) / 0.3));
  if (showSafeZone) drawSafeZoneOverlay(ctx, w, h);
}

// Ekor setelah kata terakhir: gambar terakhir ditahan dan suara dibiarkan hening supaya video tidak
// terasa terpotong tepat di akhir narasi. 0 = tanpa ekor (mode loop memakai 0 agar putaran mulus).
export const DEFAULT_TAIL_SEC = 1.5;
export function renderTotal(contentSec, tailSec = 0) {
  const tail = Number.isFinite(tailSec) ? Math.min(5, Math.max(0, tailSec)) : 0;
  return contentSec + tail;
}

// Suara dipadatkan dengan hening sampai sepanjang video, supaya trek audio dan video berakhir bersamaan.
export function padPcm(pcm, totalSec, rate) {
  const want = Math.ceil(totalSec * rate);
  if (pcm.length >= want) return pcm;
  const out = new Float32Array(want);
  out.set(pcm);
  return out;
}

export async function renderMp4({ scenes, audio, pauses, ratio, res, fps, subtitles, hook, callouts, motion = true, sfx = true, tailSec = 0, fileHandle, onProgress, signal }) {
  const { w, h } = outputSize(ratio, res);
  const usable = scenes.filter((s) => s.image);
  if (!usable.length) throw new RenderError('Belum ada gambar scene.', { hint: 'Buat gambar dulu di langkah 4.' });
  const total = renderTotal(audio ? audio.samples.length / audio.sampleRate : scenes[scenes.length - 1].end, tailSec);

  // Scene tanpa gambar memakai gambar scene sebelumnya/berikutnya terdekat.
  const bitmaps = new Map();
  try {
    for (let k = 0; k < usable.length; k++) {
      if (signal?.aborted) throw new DOMException('Render dibatalkan', 'AbortError');
      onProgress?.({ phase: `Memuat gambar ${k + 1}/${usable.length}…`, pct: 0 });
      bitmaps.set(usable[k].i, await loadBitmap(usable[k].image, `scene ${usable[k].i}`));
    }
    const nearestWithImage = (idx) => {
      for (let d = 0; d < scenes.length; d++) {
        if (scenes[idx - d]?.image) return scenes[idx - d];
        if (scenes[idx + d]?.image) return scenes[idx + d];
      }
    };
    const timeline = scenes.map((s, idx) => ({ start: s.start, end: s.end, bmp: bitmaps.get(nearestWithImage(idx).i), k: idx }));
    const allCues = subtitleCues(scenes, pauses || (audio ? findPauses(audio) : []));
    const activeHook = hook?.text?.trim() ? hook : null;
    const plan = motionPlan({
      scenes, timeline, cues: allCues, hook: activeHook, motion,
      callouts: (callouts || []).filter((c) => c.text?.trim() && c.end > c.start).sort((a, b) => a.start - b.start),
    });
    onProgress?.({ phase: 'Menyiapkan audio…', pct: 0 });
    const acfg = audio ? await pickAudioConfig() : null;
    let pcm = acfg ? padPcm((await resample(audio, AUDIO_RATE)).samples, total, AUDIO_RATE) : null;
    if (pcm && sfx) pcm = mixSfx(pcm, sfxPlan({ ...plan, shots: plan.shots || [] }), AUDIO_RATE);
    const job = {
      w, h, fps, total, timeline, cues: subtitles ? allCues : [], hook: activeHook, ...plan,
      acfg, pcm, fileHandle, onProgress, signal,
    };

    // Encoder hardware (GPU) lebih cepat, tapi di sebagian laptop Windows driver-nya macet/error.
    // Kalau begitu, ulangi otomatis dengan encoder software.
    try {
      return await encodeOnce(job, 'no-preference');
    } catch (e) {
      if (e.name === 'AbortError' || !(e.stalled || e.encoder)) throw e;
      console.warn('[Klipin] encoder hardware gagal, coba software', e);
      onProgress?.({ phase: 'Encoder GPU bermasalah, mencoba encoder software…', pct: 0 });
      try {
        return await encodeOnce(job, 'prefer-software');
      } catch (e2) {
        if (e2.name === 'AbortError') throw e2;
        throw new RenderError(
          e2.stalled ? 'Proses render macet: encoder video di komputer ini tidak merespons.' : 'Encoder video di komputer ini gagal.',
          { hint: 'Tutup tab/aplikasi berat lain, update Chrome dan driver kartu grafis, lalu coba resolusi 720p.', detail: `${e.detail || e.message} | ${e2.detail || e2.message}` },
        );
      }
    }
  } finally {
    bitmaps.forEach((b) => b.close());
  }
}

async function encodeOnce({ w, h, fps, total, timeline, cues, hook, callouts, shots, stamps, acfg, pcm, fileHandle, onProgress, signal }, hardwareAcceleration) {
  onProgress?.({ phase: 'Menyiapkan encoder video…', pct: 0 });
  const vcfg = await pickVideoConfig(w, h, fps, hardwareAcceleration);

  let writable = null;
  let target;
  if (fileHandle) {
    try {
      writable = await fileHandle.createWritable();
    } catch (e) {
      throw new RenderError('Tidak bisa menulis file video ke lokasi yang dipilih.', { hint: 'Pilih folder lain (misalnya Downloads) atau tutup file itu kalau sedang dibuka aplikasi lain.', detail: e.message });
    }
    target = new FileSystemWritableFileStreamTarget(writable);
  } else {
    target = new ArrayBufferTarget();
  }
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: w, height: h, frameRate: fps },
    ...(acfg ? { audio: { codec: acfg.mux, numberOfChannels: acfg.cfg.numberOfChannels, sampleRate: AUDIO_RATE } } : {}),
    fastStart: fileHandle ? 'fragmented' : 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  let encErr = null;
  let lastOut = performance.now();
  const fail = (what) => (e) => {
    encErr ||= Object.assign(new RenderError(`Encoder ${what} error.`, { detail: e?.message || String(e) }), { encoder: true });
  };
  const venc = new VideoEncoder({ output: (c, m) => { lastOut = performance.now(); muxer.addVideoChunk(c, m); }, error: fail('video') });
  venc.addEventListener('dequeue', () => { lastOut = performance.now(); }); // frame diterima encoder = masih hidup
  try {
    venc.configure(vcfg);
  } catch (e) {
    fail('video')(e);
    throw encErr;
  }

  let aenc = null, aPos = 0;
  if (acfg) {
    aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: fail('audio') });
    aenc.configure(acfg.cfg);
  }
  const AUDIO_BLOCK = 4800; // 0.1 s
  const feedAudioUntil = (sec) => {
    if (!aenc) return;
    const limit = Math.min(pcm.length, Math.ceil(sec * AUDIO_RATE));
    const ch = acfg.cfg.numberOfChannels;
    while (aPos < limit) {
      const n = Math.min(AUDIO_BLOCK, pcm.length - aPos);
      const data = new Float32Array(n * ch);
      const mono = pcm.subarray(aPos, aPos + n);
      for (let c = 0; c < ch; c++) data.set(mono, c * n);
      const ad = new AudioData({
        format: 'f32-planar', sampleRate: AUDIO_RATE, numberOfFrames: n, numberOfChannels: ch,
        timestamp: Math.round((aPos / AUDIO_RATE) * 1e6), data,
      });
      aenc.encode(ad);
      ad.close();
      aPos += n;
    }
  };
  const stallErr = () => Object.assign(new RenderError('Encoder video tidak merespons.', {
    detail: `tidak ada output ${STALL_MS / 1000} detik (${hardwareAcceleration})`, stalled: true,
  }), { stalled: true });

  const canvas = new OffscreenCanvas(w, h);
  // Smoothing default (bilinear) sengaja dipakai: 'high' memotong kecepatan render ±50%.
  const ctx = canvas.getContext('2d', { alpha: false });
  const nFrames = Math.ceil(total * fps);
  const t0 = performance.now();
  lastOut = t0;
  const cueState = { si: 0, ci: 0 };

  try {
    for (let f = 0; f < nFrames; f++) {
      if (signal?.aborted) throw new DOMException('Render dibatalkan', 'AbortError');
      if (encErr) throw encErr;
      const t = f / fps;
      drawFrame(ctx, { w, h, t, timeline, cues, hook, callouts, shots, stamps, cueState });

      feedAudioUntil(t + 1);
      const frame = new VideoFrame(canvas, { timestamp: Math.round((f * 1e6) / fps), duration: Math.round(1e6 / fps) });
      venc.encode(frame, { keyFrame: f % (fps * 2) === 0 });
      frame.close();

      while (venc.encodeQueueSize > 6 && !encErr) {
        if (signal?.aborted) throw new DOMException('Render dibatalkan', 'AbortError');
        if (performance.now() - lastOut > STALL_MS) throw stallErr();
        await new Promise((r) => {
          venc.addEventListener('dequeue', r, { once: true });
          setTimeout(r, 200);
        });
      }
      if (f % 15 === 0) {
        onProgress?.({ phase: 'Render', pct: f / nFrames, elapsed: (performance.now() - t0) / 1000 });
        await nextTask();
      }
    }
    feedAudioUntil(Infinity);
    onProgress?.({ phase: 'Menyelesaikan file…', pct: 1 });
    await withTimeout(venc.flush(), STALL_MS * 2, stallErr);
    if (aenc) await withTimeout(aenc.flush(), STALL_MS, stallErr);
    if (encErr) throw encErr;
    muxer.finalize();
    if (writable) await writable.close();
  } catch (e) {
    if (writable) await writable.abort().catch(() => {});
    throw e;
  } finally {
    try { if (venc.state !== 'closed') venc.close(); } catch {}
    try { if (aenc && aenc.state !== 'closed') aenc.close(); } catch {}
  }

  const elapsed = (performance.now() - t0) / 1000;
  onProgress?.({ phase: 'Selesai', pct: 1, elapsed });
  return {
    elapsed,
    width: w,
    height: h,
    duration: total,
    encoder: hardwareAcceleration === 'prefer-software' ? 'software' : 'hardware',
    blob: fileHandle ? null : new Blob([target.buffer], { type: 'video/mp4' }),
  };
}
