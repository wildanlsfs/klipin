// Gerak cepat ala Shorts: potongan kamera, waktu muncul angka/stempel mengikuti kata narator, dan efek suara.
// Semua fungsi murni (tanpa DOM) supaya dipakai bersama oleh render, pratinjau, dan tes.

import { spokenWeight, splitSentences } from './scenes.js';

// ------------------------------------------------------------------ angka lisan → nilai

const DIGITS = { nol: 0, satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5, enam: 6, tujuh: 7, delapan: 8, sembilan: 9 };
const FIXED = { sepuluh: 10, sebelas: 11, seratus: 100 };
const SCALE = { ribu: 1e3, rb: 1e3, k: 1e3, juta: 1e6, jt: 1e6, miliar: 1e9 };
const clean = (w) => String(w).toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
  .replace(/^(puluh|ratus|ribu|seribu|juta|belas)an$/, '$1');

// "1.300" / "25,000" = pemisah ribuan; "7,2" / "3.80" = desimal
function digitsValue(s) {
  return /^\d{1,3}([.,]\d{3})+$/.test(s) ? Number(s.replace(/[.,]/g, '')) : Number(s.replace(',', '.'));
}

// Angka yang diucapkan di daftar kata: [{ value, at }], at = indeks kata pertama angka itu.
export function spokenNumbers(words) {
  const out = [];
  let total = 0, cur = 0, unit = null, at = -1, dec = 0;
  const flush = () => {
    if (at >= 0) out.push({ value: total + cur + (unit || 0), at });
    total = 0; cur = 0; unit = null; at = -1; dec = 0;
  };
  words.forEach((raw, i) => {
    const w = clean(raw);
    const num = /^(?:rp)?(\d[\d.,]*)$/.exec(w);
    const begin = () => { if (at < 0) at = i; };
    if (num) { flush(); at = i; unit = digitsValue(num[1]); }
    else if (w in DIGITS) {
      if (dec) { unit += DIGITS[w] / 10 ** dec; dec++; }
      else { if (unit != null) flush(); begin(); unit = DIGITS[w]; }
    } else if (w in FIXED) { if (unit != null) flush(); begin(); cur += FIXED[w]; }
    else if (w === 'koma' && unit != null) dec = 1;
    else if (w === 'belas' && unit != null) { cur += 10 + unit; unit = null; }
    else if (w === 'puluh' && unit != null) { cur += unit * 10; unit = null; }
    else if (w === 'ratus' && unit != null) { cur += unit * 100; unit = null; }
    else if (w === 'seribu' || w === 'sejuta') { begin(); total += w === 'seribu' ? 1e3 : 1e6; }
    else if (w in SCALE && at >= 0) { total += (cur + (unit || 0)) * SCALE[w]; cur = 0; unit = null; dec = 0; }
    else flush();
    if (/[.!?,;:]$/.test(raw)) flush(); // angka tidak menyambung melewati tanda baca
  });
  flush();
  return out;
}

export function calloutNumbers(text) {
  return [...String(text).matchAll(/(\d[\d.,]*\d|\d)\s*(ribu|rb|k|juta|jt|miliar)?(?![\p{L}])/giu)]
    .map((m) => digitsValue(m[1]) * (SCALE[m[2]?.toLowerCase()] || 1));
}

// ------------------------------------------------------------------ waktu tiap kata

// Waktu kata diperkirakan dari potongan subtitle (yang sudah dikunci ke jeda nyata di audio).
export function wordTimes(cues, start, end) {
  const out = [];
  for (const c of cues) {
    if (c.start < start - 0.01 || c.start >= end - 0.01) continue;
    const words = c.text.split(/\s+/).filter(Boolean);
    const weights = words.map(spokenWeight);
    const sum = weights.reduce((a, b) => a + b, 0) || 1;
    let acc = 0;
    words.forEach((w, k) => { out.push({ w, t: c.start + ((c.end - c.start) * acc) / sum }); acc += weights[k]; });
  }
  return out;
}

const MIN_CALLOUT = 1.2;

// Angka di layar muncul saat angkanya diucapkan, bukan di awal scene.
export function timeCallouts(callouts, cues) {
  return callouts.map((c) => {
    const words = wordTimes(cues, c.sceneStart ?? c.start, c.end);
    const spoken = spokenNumbers(words.map((x) => x.w));
    const wanted = calloutNumbers(c.text).reverse(); // hasil akhir ("→ Rp60 RB") lebih dulu
    for (const v of wanted) {
      const hit = spoken.find((s) => Math.abs(s.value - v) <= Math.abs(v) * 0.001);
      if (hit) return { ...c, start: Math.max(c.start, Math.min(words[hit.at].t, c.end - MIN_CALLOUT)) };
    }
    return c;
  });
}

// Stempel untuk kalimat pendek yang mematahkan dugaan ("Belum tentu.", "Salah."). Teksnya persis ucapan narator.
const STAMP_RE = /^(belum tentu|ternyata (?:tidak|bukan|salah)|salah(?: besar)?|keliru|bukan(?: itu)?|tidak juga|not (?:quite|really|exactly)|wrong|nope)[.!?]*$/i;
export function findStamps(scenes, cues, { from = 2, max = 2 } = {}) {
  const out = [];
  for (const s of scenes) {
    const words = wordTimes(cues, s.start, s.end);
    let at = 0;
    for (const sent of splitSentences(s.text || '')) {
      const n = sent.split(/\s+/).filter(Boolean).length;
      const t = words[at]?.t;
      at += n;
      if (t == null || t < from || out.length >= max || !STAMP_RE.test(sent.trim())) continue;
      out.push({ text: sent.replace(/[.!?]+$/, '').trim(), start: t, end: t + 1.3 });
    }
  }
  return out;
}

// ------------------------------------------------------------------ potongan kamera

const MIN_SHOT = 1;
// Tiap scene dipecah menjadi beberapa bidikan ±2 detik (video panjang ±3,5 detik), dipotong di awal potongan ucapan.
export function buildShots(timeline, cues = [], { long = false } = {}) {
  const gap = long ? 3.5 : 2;
  const shots = [];
  timeline.forEach((s, si) => {
    const dur = s.end - s.start;
    const n = Math.max(1, Math.round(dur / gap));
    const cuts = [s.start];
    for (let j = 1; j < n; j++) {
      const want = s.start + (dur * j) / n;
      const near = cues.map((c) => c.start).filter((t) => Math.abs(t - want) < 0.6)
        .sort((a, b) => Math.abs(a - want) - Math.abs(b - want))[0] ?? want;
      if (near - cuts.at(-1) >= MIN_SHOT && s.end - near >= MIN_SHOT) cuts.push(near);
    }
    cuts.forEach((t, j) => shots.push({ si, j, start: t, end: cuts[j + 1] ?? s.end }));
  });
  return shots;
}

// Bidikan pertama lebar (isi gambar terbaca), berikutnya mendekat bergantian sisi.
export function shotCamera(shot, t) {
  const p = Math.min(1, Math.max(0, (t - shot.start) / Math.max(0.001, shot.end - shot.start)));
  const side = shot.si % 2 ? 1 : -1;
  const age = Math.max(0, t - shot.start);
  if (shot.j === 0) {
    // masuk scene baru: sedikit membesar lalu mengendap dalam ±5 frame; frame 0 video langsung utuh
    const settle = shot.start > 0 ? 0.05 * (1 - Math.min(1, age / 0.17)) ** 2 : 0;
    return { zoom: 1.02 + 0.06 * p + settle, panX: 0, panY: 0 };
  }
  const k = 1 - (1 - Math.min(1, age / 0.13)) ** 3;
  const target = shot.j % 2 ? 1.24 : 1.13;
  return { zoom: 1.06 + (target - 1.06) * k + 0.04 * p, panX: side * (shot.j % 2 ? 0.35 : -0.35) * k, panY: 0.25 * k };
}

// ------------------------------------------------------------------ efek suara (disintesis, tanpa file)

function synth(rate, sec, fn) {
  const out = new Float32Array(Math.round(rate * sec));
  let seed = 7;
  const noise = () => { seed = (seed * 16807) % 2147483647; return (seed / 1073741823.5) - 1; };
  for (let i = 0; i < out.length; i++) out[i] = fn(i / rate, noise);
  return out;
}
export function makeSfx(kind, rate) {
  if (kind === 'pop') return synth(rate, 0.09, (t) => Math.sin(2 * Math.PI * (520 * t + 2600 * t * t)) * Math.exp(-t * 45) * Math.min(1, t / 0.002) * 0.2);
  if (kind === 'stamp') {
    return synth(rate, 0.22, (t, noise) => (Math.sin(2 * Math.PI * (55 * t + 4 * (1 - Math.exp(-t * 30)))) * Math.exp(-t * 18) * 0.38
      + noise() * Math.exp(-t * 90) * 0.12) * Math.min(1, t / 0.001));
  }
  let low = 0; // whoosh: desis yang membuka lalu menutup
  return synth(rate, 0.24, (t, noise) => {
    const e = Math.sin(Math.PI * Math.min(1, t / 0.24)) ** 2;
    low += (noise() - low) * (0.05 + 0.25 * e);
    return low * e * 0.16;
  });
}

// Jadwal efek: angka = pop, stempel = ketukan, ganti scene = desis pelan (paling sering tiap 6 detik).
export function sfxPlan({ shots = [], callouts = [], stamps = [] }) {
  const plan = [
    ...callouts.map((c) => ({ t: c.start, kind: 'pop' })),
    ...stamps.map((s) => ({ t: s.start, kind: 'stamp' })),
  ];
  let last = 0;
  for (const s of shots) {
    if (s.j || s.start - last < 6 || plan.some((x) => x.kind !== 'whoosh' && Math.abs(x.t - s.start) < 0.4)) continue;
    plan.push({ t: Math.max(0, s.start - 0.1), kind: 'whoosh' });
    last = s.start;
  }
  return plan.sort((a, b) => a.t - b.t);
}

export function mixSfx(pcm, plan, rate) {
  if (!plan.length) return pcm;
  const out = Float32Array.from(pcm);
  const bank = new Map();
  for (const { t, kind } of plan) {
    if (!bank.has(kind)) bank.set(kind, makeSfx(kind, rate));
    const s = bank.get(kind);
    const at = Math.round(t * rate);
    for (let i = 0; i < s.length && at + i < out.length; i++) out[at + i] = Math.max(-0.98, Math.min(0.98, out[at + i] + s[i]));
  }
  return out;
}
