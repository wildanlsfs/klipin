import test from 'node:test';
import assert from 'node:assert/strict';
import { spokenNumbers, calloutNumbers, timeCallouts, findStamps, buildShots, shotCamera, sfxPlan, mixSfx, makeSfx } from '../js/motion.js';
import { subtitleCues } from '../js/scenes.js';

const nums = (s) => spokenNumbers(s.split(' ')).map((x) => x.value);

test('angka lisan Indonesia dibaca sebagai nilai', () => {
  assert.deepEqual(nums('sekitar dua puluh empat ribu sekilo'), [24000]);
  assert.deepEqual(nums('naik dari empat belas ribu jadi seratus lima puluh ribu'), [14000, 150000]);
  assert.deepEqual(nums('modalnya tujuh koma dua juta'), [7200000]);
  assert.deepEqual(nums('seribu tiga ratus rupiah'), [1300]);
  assert.deepEqual(nums('sebelas ribu, dua belas ribu'), [11000, 12000]);
  assert.deepEqual(nums('sisanya cuma seribuan'), [1000]);
  assert.deepEqual(nums('Rp25 ribu atau 1.300'), [25000, 1300]);
  assert.deepEqual(nums('ribuan orang datang'), []);
});

test('angka di callout dibaca dengan singkatan', () => {
  assert.deepEqual(calloutNumbers('Rp14 RB → Rp24 RIBU'), [14000, 24000]);
  assert.deepEqual(calloutNumbers('Pakan −Rp7,2 JT'), [7200000]);
  assert.deepEqual(calloutNumbers('Rp3.800 · 70%'), [3800, 70]);
  assert.deepEqual(calloutNumbers('10 KG'), [10]);
});

const scenes = [
  { i: 1, start: 0, end: 4, text: 'Wortel di Jember dua puluh empat ribu.' },
  { i: 2, start: 4, end: 10, text: 'Pasti pedagangnya ambil untung besar? Belum tentu. Ongkos angkutnya sendiri sekitar tiga ribu.' },
];
const cues = subtitleCues(scenes);

test('callout muncul saat angkanya diucapkan dan tetap cukup lama terbaca', () => {
  const [c] = timeCallouts([{ text: 'ANGKUT Rp3 RIBU', sceneStart: 4, start: 4.15, end: 10 }], cues);
  assert.ok(c.start > 6.5 && c.start <= 8.8, String(c.start));
  const [d] = timeCallouts([{ text: 'Rp99 RIBU', sceneStart: 4, start: 4.15, end: 10 }], cues);
  assert.equal(d.start, 4.15); // angka tidak ditemukan: tetap di awal scene
});

test('stempel hanya untuk kalimat pendek yang mematahkan dugaan', () => {
  const s = findStamps(scenes, cues);
  assert.equal(s.length, 1);
  assert.equal(s[0].text, 'Belum tentu');
  assert.ok(s[0].start > 5 && s[0].start < 8);
  assert.equal(findStamps([{ start: 0, end: 5, text: 'Bukan cuma soal pedagang ambil untung.' }], subtitleCues([{ start: 0, end: 5, text: 'Bukan cuma soal pedagang ambil untung.' }]), { from: 0 }).length, 0);
});

test('bidikan menutup seluruh durasi tanpa celah, minimal 1 detik, dan kamera tidak menampakkan tepi', () => {
  const shots = buildShots(scenes, cues);
  assert.equal(shots[0].start, 0);
  assert.equal(shots.at(-1).end, 10);
  shots.slice(1).forEach((s, k) => assert.equal(s.start, shots[k].end));
  assert.ok(shots.every((s) => s.end - s.start >= 1));
  assert.ok(shots.length >= 4);
  for (let t = 0; t < 12; t += 0.05) {
    const cam = shotCamera(shots.find((s) => t >= s.start && t < s.end) || shots.at(-1), t);
    assert.ok(cam.zoom >= 1 && cam.zoom < 1.4 && Math.abs(cam.panX) <= 1 && Math.abs(cam.panY) <= 1);
  }
  assert.ok(buildShots(scenes, cues, { long: true }).length < shots.length);
});

test('efek suara dicampur pelan tanpa mengubah panjang atau clipping', () => {
  const plan = sfxPlan({ shots: buildShots(scenes, cues), callouts: [{ start: 8 }], stamps: [{ start: 6 }] });
  assert.ok(plan.some((x) => x.kind === 'pop') && plan.some((x) => x.kind === 'stamp'));
  const pcm = new Float32Array(48000 * 10).fill(0.9);
  const out = mixSfx(pcm, plan, 48000);
  assert.equal(out.length, pcm.length);
  assert.ok(out.every((v) => Number.isFinite(v) && Math.abs(v) <= 0.98001));
  assert.equal(pcm[48000 * 6 + 200], Math.fround(0.9)); // audio asli tidak diubah
  for (const k of ['pop', 'stamp', 'whoosh']) assert.ok(makeSfx(k, 48000).every((v) => Math.abs(v) < 0.55));
});
