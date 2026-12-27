// Lapisan AI multi-provider:
// - Gemini (native) + banyak endpoint OpenAI-compatible (OpenAI, OpenRouter, Groq, DeepSeek, 9Router, Ollama, custom)
// - Provider dipilih per tugas, dengan cadangan otomatis ke provider lain yang sudah dikonfigurasi
// - TTS: Gemini, OpenAI-compatible (/audio/speech), ElevenLabs
// - Transkrip: Gemini (audio inline) atau Whisper-compatible (/audio/transcriptions)

import { decodeFile } from './audio.js';
import { VISUAL_STYLES, THUMB_TYPES, THUMB_TONE, FORMATS, NARRATION_STYLES, VOICES } from './data.js';

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const GEMINI_TIMEOUT_MS = 5 * 60 * 1000; // satu panggilan Gemini yang tidak menjawab 5 menit dianggap macet
const ELEVEN_BASE = 'https://api.elevenlabs.io/v1';

export const PRESETS = {
  openai: {
    name: 'OpenAI', base: 'https://api.openai.com/v1', model: 'gpt-4o-mini',
    sttModel: 'whisper-1', ttsModel: 'gpt-4o-mini-tts', keyUrl: 'https://platform.openai.com/api-keys',
  },
  openrouter: {
    name: 'OpenRouter', base: 'https://openrouter.ai/api/v1', model: 'google/gemini-2.5-flash',
    sttModel: '', ttsModel: '', keyUrl: 'https://openrouter.ai/keys',
  },
  groq: {
    name: 'Groq', base: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile',
    sttModel: 'whisper-large-v3', ttsModel: '', keyUrl: 'https://console.groq.com/keys',
  },
  deepseek: {
    name: 'DeepSeek', base: 'https://api.deepseek.com/v1', model: 'deepseek-chat',
    sttModel: '', ttsModel: '', keyUrl: 'https://platform.deepseek.com/api_keys',
  },
  ninerouter: {
    name: '9Router', base: 'https://api.9router.com/v1', model: '',
    sttModel: '', ttsModel: '', keyUrl: '',
  },
  ollama: {
    name: 'Ollama (lokal)', base: 'http://localhost:11434/v1', model: 'llama3.1',
    sttModel: '', ttsModel: '', keyUrl: '',
  },
  custom: { name: 'Custom', base: '', model: '', sttModel: '', ttsModel: '', keyUrl: '' },
};

export const TASKS = {
  title: 'Kembangkan judul',
  script: 'Tulis naskah',
  scene: 'Prompt scene',
  transcribe: 'Transkrip audio',
  youtube: 'Paket YouTube',
};

export const DEFAULT_SETTINGS = {
  version: 2,
  gemini: { key: '', model: 'gemini-3.8-flash', ttsModel: 'gemini-2.5-flash-preview-tts' },
  compat: [], // [{ id, preset, name, base, key, model, sttModel, ttsModel }]
  eleven: { key: '', model: 'eleven_multilingual_v2' },
  tasks: { title: 'gemini', script: 'gemini', scene: 'gemini', transcribe: 'gemini', youtube: 'gemini' },
  fallback: true,
  rules: {}, // { script: [{ id, on, text, label? }], scene: [...] } — hanya yang diubah/ditambah pengguna
  styleOverrides: {}, // { <id gaya bawaan>: prompt pengganti }
  customStyles: [], // [{ id, label, emoji, prompt }]
};

// Aturan prompt bawaan. Pengguna bisa mematikan, mengubah teks, atau menambah aturan sendiri
// (⚙︎ Pengaturan → Aturan prompt); yang tidak diubah tetap mengikuti teks bawaan versi terbaru.
export const DEFAULT_RULES = {
  script: [
    { id: 'hook', label: 'Pembuka 3 detik', text: 'Kalimat PERTAMA (≤3 detik, maks ±10 kata) langsung ke inti: klaim tajam, kontras, atau angka mengejutkan tentang topik. Tanpa salam, tanpa pengantar ("Pernahkah kamu…", "Di video ini…"), tanpa menjelaskan latar dulu. Kalimat kedua memberi alasan untuk terus menonton (janji jawaban/akibat).' },
    { id: 'core10', label: 'Inti dalam 10 detik', text: 'Dalam 10 detik pertama (±3 kalimat) sudah muncul angka/kontras inti yang konkret (bentuknya: hasil atau angka A dibandingkan dengan hasil atau angka B). JANGAN membuka dengan simulasi panjang ("Misalnya kamu beli 10 kg…", "Bayangkan…"). Hitungan atau contoh baru boleh SETELAH kontras inti disebut, dan dibuat ringkas.' },
    { id: 'comment', label: 'Pertanyaan komentar (video panjang)', for: 'long', text: 'Di sepertiga awal video (sekitar 25–40% durasi), sisipkan SATU pertanyaan komentar berupa dilema spesifik dari pengalaman penonton, terkait langsung dengan bagian yang sedang dibahas (contoh: "Pernah hitung susut bobot waktu bikin fillet? Berapa persen? Tulis di komentar."). Hindari ajakan umum seperti "Bagaimana pendapatmu?". Setelah itu lanjutkan isi seperti biasa.' },
    { id: 'density', label: 'Padat informasi', text: 'Setiap 1–2 kalimat harus memberi informasi baru (fakta, angka, akibat, atau perbandingan). Tanpa kalimat pengisi, pengulangan, atau basa-basi transisi ("Nah, sekarang kita bahas…").' },
    { id: 'narration', label: 'Hanya narasi', text: 'Hanya teks yang dibacakan narator. TANPA judul bagian, label adegan, instruksi visual, tanda kurung, emoji, markdown, atau nomor.' },
    { id: 'tts', label: 'Enak dibacakan TTS', text: 'Paragraf pendek (2–4 kalimat), dipisah baris kosong. Kalimat tidak terlalu panjang supaya enak dibacakan TTS.' },
    { id: 'facts', label: 'Fakta akurat', text: 'Fakta harus akurat; jika ada yang belum pasti, sebutkan sebagai dugaan/teori.' },
    { id: 'chain', label: 'Tiap kalimat menjual kalimat berikutnya', text: 'Tiap kalimat hanya memberi cukup informasi agar penonton ingin mendengar kalimat berikutnya, dan tidak membocorkan lebih. Pertanyaan atau janji yang dibuka harus benar-benar dijawab, jangan berakhir sebagai lelucon atau jawaban yang melemah. Periksa kalimat 1–3: kalau salah satunya datar, tulis ulang sebelum melanjutkan.' },
    { id: 'reopen', label: 'Buka pertanyaan baru sebelum selesai (Shorts)', for: 'short', text: 'Sesudah janji pembuka terjawab tetapi sebelum penutup (sekitar 60–70% durasi), buka SATU pertanyaan atau kejanggalan baru yang ingin diketahui penonton, supaya mereka tidak merasa selesai lalu menggeser. Jangan menyela hitungan atau penjelasan yang belum tuntas, dan jawab pertanyaan baru itu sebelum penutup.' },
    { id: 'wayforward', label: 'Jalan keluar, bukan hanya masalah', text: 'Kalau hitungan atau ceritanya berujung tipis, rugi, atau merugikan, jangan berhenti di situ: sebelum penutup, beri jalan keluar konkret yang bisa dilakukan penonton (syarat supaya untung, mis. syarat minimal atau batas yang membuat hasilnya aman; cara menekan biaya terbesar; atau pilihan yang lebih baik). Tetap jujur: jangan membesar-besarkan untung maupun rugi.' },
    { id: 'commentEnd', label: 'Pertanyaan komentar di akhir (Shorts)', for: 'short', text: 'JANGAN menyela hitungan atau penjelasan di tengah video dengan ajakan komentar; isi mengalir tanpa jeda sampai jawaban utama keluar. SATU pertanyaan komentar diletakkan di akhir, tepat setelah jawaban: dilema spesifik yang membelah opini (bentuknya: "Kamu pilih [pilihan A], atau [pilihan B]?"), atau pertanyaan yang dijawab penonton dengan angka atau pengalaman dari tempat mereka sendiri (bentuknya: "Di [daerahmu], [hal yang dibahas] sekarang berapa?"). Hindari ajakan umum seperti "Bagaimana pendapatmu?".' },
    { id: 'cta', label: 'Ajakan di penutup', text: 'Penutup: langsung tuntaskan poin terakhir atau jawaban utama, lalu 1 kalimat ajakan (kirim video ini ke orang spesifik yang butuh, bentuknya: "Kirim ke [orang spesifik] yang sedang [kegiatan yang relevan dengan topik].", atau subscribe).' },
    { id: 'nofarewell', label: 'Tanpa kata pamitan', text: 'JANGAN memakai kalimat penutup yang memberi sinyal video selesai, seperti "Jadi, kesimpulannya…", "Itulah…", "Sekian video kali ini", "Terima kasih sudah menonton", atau "Sampai jumpa". Penonton langsung keluar saat mendengarnya.' },
    { id: 'loop', label: 'Loop ke pembuka (Shorts; hanya jika kotak 🔁 Loop dicentang)', for: 'short', text: 'Mode loop: kalimat PERTAMA dan kalimat PALING AKHIR dirancang sebagai satu lingkaran, supaya saat video terputar ulang otomatis akhirnya terdengar menyambung ke awal. Tulis pembuka dulu, lalu tutup dengan SATU kalimat penyambung pendek (maks ±12 kata) yang MENGGANTUNG: berakhir dengan titik dua atau koma, belum selesai secara makna, dan baru "dijawab/dilengkapi" oleh kalimat pembuka saat video terulang. Suara TTS membaca titik dan tanda tanya dengan nada turun (terdengar selesai), sedangkan titik dua dan koma menahan nada, jadi hindari penutup bertitik atau bertanda tanya. JANGAN mengulang kalimat pembuka dan JANGAN terpotong di tengah kata. Bentuknya (isi dari topik videonya, jangan menyalin kata contoh): penutup "Jadi sebelum kamu [melakukan hal yang dibahas], ingat satu hal:" → pembuka "[klaim atau angka inti topik ini]."; penutup "Dan semua itu bermuara pada satu angka:" → pembuka "[angka inti topik ini]." Kalimat penyambung ini menggantikan pertanyaan komentar di akhir; jangan ada kata pamitan setelahnya. Urutan akhir: jawaban utama → jalan keluar → ajakan → kalimat penyambung.' },
    { id: 'sections', label: 'Bagian jelas (video panjang)', for: 'long', text: 'Susun 4–7 bagian berurutan, masing-masing membahas satu sub-topik (nanti jadi bab YouTube). Kalimat pertama tiap bagian langsung menyebut isinya, tanpa judul bagian.' },
    { id: 'bridge', label: 'Jembatan ke video lain (video panjang)', for: 'long', text: 'Kalimat terakhir menjembatani ke topik berikutnya yang masih berkaitan (bentuknya: "Tapi [hal ini] tidak ada artinya kalau [kondisi yang sering terlewat]. Itu kita bedah di video berikutnya."), bukan pamitan.' },
    { id: 'rehook', label: 'Pancingan berkala (video panjang)', for: 'long', text: 'Setiap ±45–60 detik buka pertanyaan atau janji baru yang baru dijawab beberapa paragraf kemudian, supaya penonton bertahan. Jawaban/hitungan utama dibuka menjelang akhir, bukan di awal.' },
  ],
  scene: [
    { id: 'describe', label: 'Isi prompt', text: '1–3 kalimat, deskripsikan subjek, aksi, latar, komposisi kamera, dan suasana yang MENGGAMBARKAN isi narasi.' },
    { id: 'stylefirst', label: 'Gaya di depan', text: 'Selalu awali dengan deskripsi gaya visual di atas agar konsisten.' },
    { id: 'hookimg', label: 'Scene 1 = hook', text: 'Scene 1 adalah hook visual: gambar paling mencolok dan langsung terbaca yang memperlihatkan inti pembuka narasi (kontras atau klaim; atau momen paling genting/janggal kalau narasinya cerita), bukan suasana pembuka, dan tanpa membocorkan jawaban yang sengaja ditahan narasi.' },
    { id: 'variety', label: 'Visual berganti bermakna', text: 'Tiap scene harus jelas berbeda dari scene sebelumnya (sudut kamera lebar, dekat, atau dari atas; komposisi; objek utama); jangan dua scene berturut-turut dengan komposisi yang sama. Ganti visual ketika maknanya berganti, dan satu gambar hanya memuat apa yang dibutuhkan kalimatnya.' },
    { id: 'safezone', label: 'Area aman vertikal', text: 'Untuk rasio vertikal 9:16, taruh subjek dan objek penting di bagian tengah-atas gambar; hindari 25% bagian bawah (tertutup subtitle dan antarmuka) dan tepi kanan.' },
    { id: 'cast', label: 'Tokoh berulang & antagonis', text: 'Tokoh yang muncul berulang diberi ciri tetap yang sama di setiap scene (mis. tokoh utama dengan topi dan warna baju tetap, pembeli membawa tas belanja). Pihak yang merugikan dalam cerita (perantara yang mengambil untung, pesaing, atau biaya tak terduga) digambarkan sebagai tokoh antagonis dengan ciri jelas yang konsisten, mis. stickman berkacamata hitam dan berjas, supaya cerita terasa seperti drama.' },
    { id: 'safe', label: 'Tanpa teks & aman', text: 'Tanpa teks/tulisan/huruf/watermark di gambar. Hindari tokoh nyata yang dikenali, kekerasan grafis, dan konten sensitif.' },
  ],
  thumb: [
    { id: 'gap', label: 'Celah penasaran', text: 'Teks dan gambar melengkapi judul, bukan mengulanginya. Judul memberi topik, thumbnail memberi ketegangan (angka, kontras, atau pertanyaan). Jangan pernah menjawab pertanyaan di judul.' },
    { id: 'honest', label: 'Jujur sesuai isi', text: 'Setiap angka dan klaim di teks harus ada di naskah. Gambar memperlihatkan hal yang benar-benar dibahas di video, bukan hal yang lebih heboh.' },
    { id: 'specific', label: 'Subjek spesifik', text: 'Gambar memakai benda, hewan, tempat, atau tokoh yang disebut di naskah (sebutkan namanya di prompt), bukan simbol umum seperti tumpukan koin atau tanda tanya polos.' },
    { id: 'mobile', label: 'Terbaca di HP', text: 'Satu titik fokus, maks 2 tokoh, ekspresi dan objek besar. Teks maks 4 kata (atau 2×3 kata untuk jenis dua sisi) dan tidak bertumpuk dengan subjek.' },
    { id: 'context', label: 'Konteks jelas', text: 'Penonton harus paham taruhannya hanya dari teks + gambar. Kalau angkanya saja bisa berarti apa pun (mis. "830 KG?" atau "Rp750 RIBU?"), sebut apa yang dibahas di teks (komoditas, usaha, atau benda; bentuknya "[BENDA]: [ANGKA] [SATUAN]?") dan perlihatkan benda itu besar di gambar. Utamakan kontras dua sisi (sebelum–sesudah, harga A vs harga B) karena paling cepat dipahami.' },
    { id: 'fresh', label: 'Variasi antar video', text: 'Jangan membuat semua thumbnail terlihat sama. Variasikan ekspresi tokoh (kaget, bingung, curiga, tersenyum, mengangkat bahu), warna aksen, dan posisi benda; jangan selalu wajah kaget bermulut terbuka. Tanda tanya di teks maksimal satu dan tidak di setiap thumbnail: pernyataan angka tanpa "?" juga boleh.' },
    { id: 'notext', label: 'Gambar tanpa tulisan', text: 'Prompt gambar wajib menyebut tanpa teks, huruf, angka, logo, atau watermark di gambar; teks ditambahkan Klipin.' },
  ],
};

// Daftar aturan efektif: bawaan (dengan perubahan pengguna) lalu aturan tambahan pengguna.
// Aturan bawaan bisa khusus Shorts (for: 'short', < 2 menit) atau video panjang (for: 'long').
// Tambahan instruksi gaya suara untuk Shorts loop: nada kalimat terakhir menggantung dan energinya sama dengan pembuka.
export const LOOP_STYLE_TAIL = {
  id: ' Video ini diputar ulang otomatis: kalimat terakhir dibacakan dengan energi, tempo, dan tinggi nada yang sama dengan kalimat pertama, nada naik sedikit dan menggantung seperti kalimat yang belum selesai, lalu langsung menyambung ke awal.',
  en: ' This video replays automatically: read the last sentence with the same energy, pace and pitch as the first, with the tone rising slightly and left hanging like an unfinished sentence, flowing straight back into the start.',
};

export const ruleApplies = (r, minutes) => !r.for || r.for === (minutes == null ? r.for : minutes < 2 ? 'short' : 'long');
export function rulesFor(s, kind) {
  const defs = DEFAULT_RULES[kind] || [];
  const user = s.rules?.[kind] || [];
  const byId = new Map(user.map((r) => [r.id, r]));
  return [
    ...defs.map((d) => {
      const u = byId.get(d.id) || {};
      return { ...d, builtin: true, on: u.on !== false, text: u.text ?? d.text };
    }),
    ...user.filter((r) => !defs.some((d) => d.id === r.id)).map((r) => ({ label: '', ...r, builtin: false, on: r.on !== false })),
  ];
}

// Simpan hanya selisih dari bawaan, supaya perbaikan aturan bawaan di versi baru tetap sampai ke pengguna.
export function compactRules(kind, list) {
  const defs = new Map((DEFAULT_RULES[kind] || []).map((d) => [d.id, d]));
  return list.flatMap((r) => {
    const d = defs.get(r.id);
    if (!d) return r.text.trim() ? [{ id: r.id, label: r.label || '', on: r.on, text: r.text.trim() }] : [];
    const text = r.text.trim();
    const diff = { id: r.id };
    if (!r.on) diff.on = false;
    if (text && text !== d.text) diff.text = text;
    return Object.keys(diff).length > 1 ? [diff] : [];
  });
}

// Gaya visual efektif: bawaan (prompt bisa diganti pengguna) + gaya buatan pengguna.
export function visualStyles(s) {
  return [
    ...VISUAL_STYLES.map((v) => ({ ...v, builtin: true, prompt: s.styleOverrides?.[v.id] || v.prompt,
      // Prompt gaya yang diganti pengguna tidak boleh ditimpa kunci bawaan
      ...(s.styleOverrides?.[v.id] ? { mono: false, lock: '' } : {}) })),
    ...(s.customStyles || []).filter((v) => v.prompt?.trim()).map((v) => ({ emoji: '🖌️', ...v, builtin: false })),
  ];
}

// Kunci gaya (mis. hitam putih) selalu ada di akhir prompt, juga bila AI lupa atau prompt diedit manual.
export function lockStyle(prompt, style) {
  const p = String(prompt || '').trim();
  if (!style?.lock || p.includes(style.lock)) return p;
  return `${p.replace(/[.\s]+$/, '')}. ${style.lock}`;
}

const MONO_NOTE = 'Gaya ini HITAM PUTIH: jangan menyebut warna apa pun di prompt. Bedakan tokoh dan benda lewat bentuk, pola, atau isian hitam pekat (mis. topi caping, celemek bergaris, kemeja kotak-kotak, jas hitam). Aturan lain yang menyebut warna diganti dengan ini.';

// Aturan naskah yang berlaku. Aturan 'loop' hanya jika kotak Loop dicentang; saat itu kalimat
// penyambung menggantikan pertanyaan komentar di akhir ('commentEnd').
export const scriptRules = (s, minutes, loop, skip = []) => rulesFor(s, 'script').filter((r) => r.on && r.text.trim() && ruleApplies(r, minutes)
  && !skip.includes(r.id) && (r.id === 'loop' ? !!loop : r.id === 'commentEnd' ? !loop : true));

const ruleLines = (s, kind, minutes, loop, skip) => (kind === 'script' ? scriptRules(s, minutes, loop, skip) : rulesFor(s, kind).filter((r) => r.on && r.text.trim() && ruleApplies(r, minutes)))
  .map((r) => `- ${r.text.trim()}`).join('\n');

export const OPENAI_VOICES = [
  { id: 'marin', name: 'Marin', gender: 'P', desc: 'Natural, ekspresif (rekomendasi)' },
  { id: 'cedar', name: 'Cedar', gender: 'L', desc: 'Natural, jernih (rekomendasi)' },
  { id: 'onyx', name: 'Onyx', gender: 'L', desc: 'Dalam, berwibawa' },
  { id: 'echo', name: 'Echo', gender: 'L', desc: 'Jernih, tenang' },
  { id: 'ash', name: 'Ash', gender: 'L', desc: 'Hangat, ekspresif' },
  { id: 'ballad', name: 'Ballad', gender: 'L', desc: 'Lembut, bercerita' },
  { id: 'verse', name: 'Verse', gender: 'L', desc: 'Dinamis' },
  { id: 'fable', name: 'Fable', gender: 'L', desc: 'Storyteller' },
  { id: 'alloy', name: 'Alloy', gender: 'P', desc: 'Netral' },
  { id: 'nova', name: 'Nova', gender: 'P', desc: 'Cerah, energik' },
  { id: 'shimmer', name: 'Shimmer', gender: 'P', desc: 'Lembut' },
  { id: 'coral', name: 'Coral', gender: 'P', desc: 'Ramah' },
  { id: 'sage', name: 'Sage', gender: 'P', desc: 'Tenang, bijak' },
];

const uid = () => `c_${Math.random().toString(36).slice(2, 9)}`;

export function newCompat(preset = 'openai') {
  const p = PRESETS[preset] || PRESETS.custom;
  return { id: uid(), preset, name: p.name, base: p.base, key: '', model: p.model, sttModel: p.sttModel, ttsModel: p.ttsModel };
}

// Pengaturan versi 1 (satu provider) → versi 2.
function migrate(old) {
  if (!old) return structuredClone(DEFAULT_SETTINGS);
  if (old.version === 2) {
    const d = structuredClone(DEFAULT_SETTINGS);
    return {
      ...d, ...old,
      gemini: { ...d.gemini, ...old.gemini },
      eleven: { ...d.eleven, ...old.eleven },
      tasks: { ...d.tasks, youtube: old.tasks?.script || 'gemini', ...old.tasks }, // tugas baru ikut provider naskah
      compat: old.compat || [],
    };
  }
  const s = structuredClone(DEFAULT_SETTINGS);
  s.gemini = { key: old.geminiKey || '', model: old.geminiModel || s.gemini.model, ttsModel: old.ttsModel || s.gemini.ttsModel };
  if (old.openaiKey) {
    const isOpenAI = /api\.openai\.com/.test(old.openaiBase || '');
    const c = newCompat(isOpenAI ? 'openai' : 'custom');
    Object.assign(c, { base: old.openaiBase || c.base, key: old.openaiKey, model: old.openaiModel || c.model });
    s.compat.push(c);
    if (old.provider === 'openai') s.tasks = { title: c.id, script: c.id, scene: c.id, youtube: c.id, transcribe: isOpenAI ? c.id : 'gemini' };
  }
  return s;
}

export async function loadSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return migrate(settings);
}

export async function saveSettings(s) {
  resetBlockedModels();
  await chrome.storage.local.set({ settings: s });
}

const isLocal = (base) => /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(base || '');

export function providers(s) {
  return [
    { id: 'gemini', type: 'gemini', name: 'Gemini', ready: !!s.gemini.key, model: s.gemini.model },
    ...s.compat.map((c) => ({
      id: c.id, type: 'compat', name: c.name || PRESETS[c.preset]?.name || 'Custom',
      ready: !!c.base && (!!c.key || isLocal(c.base)), model: c.model, cfg: c,
    })),
  ];
}

const CAPABLE = {
  title: (p) => p.ready && !!p.model,
  script: (p) => p.ready && !!p.model,
  scene: (p) => p.ready && !!p.model,
  youtube: (p) => p.ready && !!p.model,
  transcribe: (p) => p.ready && (p.type === 'gemini' || !!p.cfg.sttModel),
};

export function capableProviders(s, task) {
  return providers(s).filter(CAPABLE[task]);
}

let notify = () => {};
export function setNotifier(fn) { notify = fn; }

function order(s, task) {
  const all = capableProviders(s, task);
  const primary = all.find((p) => p.id === s.tasks[task]);
  const rest = all.filter((p) => p !== primary);
  const list = primary ? [primary, ...(s.fallback ? rest : [])] : s.fallback ? rest : [];
  if (!list.length) {
    throw new Error(`Belum ada provider siap untuk "${TASKS[task]}". Isi API key di ⚙︎ Pengaturan.`);
  }
  if (!primary) notify(`Provider utama "${TASKS[task]}" belum siap → pakai ${list[0].name}`);
  return list;
}

async function withFallback(s, task, fn) {
  const list = order(s, task);
  let lastErr;
  for (let k = 0; k < list.length; k++) {
    try {
      return await fn(list[k]);
    } catch (e) {
      lastErr = e;
      console.warn(`[Klipin] ${list[k].name} gagal (${task})`, e);
      if (k < list.length - 1) notify(`${list[k].name} gagal: ${e.message.slice(0, 90)} → coba ${list[k + 1].name}`);
    }
  }
  throw lastErr;
}

// timeoutMs > 0: batalkan kalau server tidak menjawab (supaya panel tidak menunggu selamanya dan fallback bisa jalan).
async function request(url, opts, label, timeoutMs = 0) {
  let res;
  const ctl = timeoutMs ? new AbortController() : null;
  const timer = ctl && setTimeout(() => ctl.abort(), timeoutMs);
  try {
    res = await fetch(url, ctl ? { ...opts, signal: ctl.signal } : opts);
  } catch {
    const timedOut = !!ctl?.signal.aborted;
    const err = new Error(timedOut
      ? `${label} tidak menjawab dalam ${Math.round(timeoutMs / 60000 * 10) / 10} menit.`
      : `Tidak bisa terhubung ke ${label} (cek Base URL / koneksi / izin akses).`);
    err.timeout = timedOut;
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (res.ok) return res;
  const j = await res.json().catch(() => ({}));
  const msg = j.error?.message || j.detail?.message || (typeof j.detail === 'string' ? j.detail : '') || j.message;
  const err = new Error(`${label}: ${msg || `HTTP ${res.status}`}`);
  err.status = res.status;
  throw err;
}

// ---------------------------------------------------------------- teks

// Model Pro tidak tersedia di API key gratis (kuota "limit: 0"), dan model lama (mis. 2.5 Flash) ditutup untuk
// akun baru → otomatis turun ke model Flash terbaru.
const FREE_FALLBACK = ['gemini-3.8-flash', 'gemini-flash-latest', 'gemini-2.5-flash-lite'];
// Cadangan TTS yang masih menerima instruksi gaya di dalam teks (model TTS 3.8 membaca teks apa adanya).
const TTS_FALLBACK = ['gemini-3.1-flash-tts-preview'];
const blockedModels = new Set(); // model yang kuotanya habis/0 selama panel ini terbuka
export function resetBlockedModels() { blockedModels.clear(); }

const isQuotaErr = (e) => e.status === 429 || /quota|RESOURCE_EXHAUSTED/i.test(e.message);
// model tidak ada / sudah ditutup untuk akun ini ("no longer available to new users")
const isGoneErr = (e) => e.status === 404 || /no longer available|not found for API|is not supported|has been deprecated/i.test(e.message);

function friendlyQuota(e, model) {
  const free = /free_?tier|limit: 0/i.test(e.message);
  const wait = e.message.match(/retry in ([\d.]+h)?([\d.]+m)?/i);
  return new Error(free
    ? `Gemini: kuota gratis model ${model} habis atau tidak tersedia untuk API key gratis. Pilih model Flash di ⚙︎ Pengaturan, aktifkan billing di Google AI Studio, atau tambah provider lain (Groq/OpenRouter).${wait ? ` Coba lagi dalam ${wait[0].replace(/retry in /i, '')}.` : ''}`
    : `Gemini: batas permintaan tercapai untuk ${model}. Tunggu sebentar lalu coba lagi.`);
}

async function geminiCall(s, body, model, timeoutMs = GEMINI_TIMEOUT_MS) {
  const res = await request(`${GEMINI_BASE}/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': s.gemini.key },
    body: JSON.stringify(body),
  }, 'Gemini', timeoutMs);
  return res.json();
}

async function geminiGenerate(s, body, model = s.gemini.model, timeoutMs) {
  if (!s.gemini.key) throw new Error('Gemini API key belum diisi.');
  const textModel = model === s.gemini.model;
  const fallback = textModel ? [model.replace(/-pro\b/, '-flash'), ...FREE_FALLBACK] : model === s.gemini.ttsModel ? TTS_FALLBACK : [];
  const chain = [...new Set([model, ...fallback])].filter((m) => !blockedModels.has(m));
  let first;
  for (const m of chain.length ? chain : [model]) {
    try {
      const j = await geminiCall(s, body, m, timeoutMs);
      if (m !== model && first) notify(first.timeout ? `Gemini ${model} tidak menjawab → memakai ${m}` : isGoneErr(first) ? `Model Gemini ${model} tidak tersedia untuk akunmu → memakai ${m}` : `Kuota Gemini ${model} habis → memakai ${m}`);
      return j;
    } catch (e) {
      first ||= e;
      // kuota habis atau model tidak tersedia → coba model berikutnya; error lain langsung dilaporkan
      if (!isQuotaErr(e) && !isGoneErr(e) && !e.timeout) throw e;
      if (isGoneErr(e) || /limit: 0|per day/i.test(e.message)) blockedModels.add(m); // bukan batas per menit
    }
  }
  if (isGoneErr(first)) throw new Error(`Gemini: model ${model} tidak tersedia untuk API key ini. Pilih model lain di ⚙︎ Pengaturan (mis. gemini-3.8-flash).`);
  throw isQuotaErr(first) ? friendlyQuota(first, model) : first;
}

async function geminiText(s, prompt, json) {
  const j = await geminiGenerate(s, {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: json ? { responseMimeType: 'application/json' } : {},
  });
  const text = j.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  if (!text) throw new Error('Respons Gemini kosong (mungkin diblokir safety filter).');
  return text;
}

function compatHeaders(c, json = true) {
  return {
    ...(json ? { 'Content-Type': 'application/json' } : {}),
    ...(c.key ? { Authorization: `Bearer ${c.key}` } : {}),
    ...(c.preset === 'openrouter' ? { 'X-Title': 'Klipin' } : {}),
  };
}

async function compatChat(c, prompt, json) {
  const base = c.base.replace(/\/+$/, '');
  const send = (withFormat) => request(`${base}/chat/completions`, {
    method: 'POST',
    headers: compatHeaders(c),
    body: JSON.stringify({
      model: c.model,
      messages: [{ role: 'user', content: prompt }],
      ...(withFormat ? { response_format: { type: 'json_object' } } : {}),
    }),
  }, c.name);
  let res;
  try {
    res = await send(json);
  } catch (e) {
    // tidak semua endpoint mendukung response_format → ulangi tanpa itu
    if (json && e.status === 400) res = await send(false);
    else throw e;
  }
  const j = await res.json();
  const text = j.choices?.[0]?.message?.content || '';
  if (!text) throw new Error(`Respons ${c.name} kosong.`);
  return text;
}

function rawText(s, p, prompt, json) {
  return p.type === 'gemini' ? geminiText(s, prompt, json) : compatChat(p.cfg, prompt, json);
}

export function parseJSON(text) {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  try { return JSON.parse(cleaned); } catch {}
  const m = cleaned.match(/[\[{][\s\S]*[\]}]/);
  if (m) return JSON.parse(m[0]);
  throw new Error('Gagal membaca JSON dari AI.');
}

export function generateText(s, task, prompt) {
  return withFallback(s, task, (p) => rawText(s, p, prompt, false));
}

// JSON yang rusak juga dianggap gagal → lanjut ke provider cadangan.
export function generateJSON(s, task, prompt, validate = () => true) {
  return withFallback(s, task, async (p) => {
    const out = parseJSON(await rawText(s, p, prompt, true));
    if (!validate(out)) throw new Error('Format jawaban AI tidak sesuai.');
    return out;
  });
}

// ---------------------------------------------------------------- daftar model

export async function listModels(s, target) {
  if (target === 'gemini') {
    if (!s.gemini.key) throw new Error('Isi Gemini API key dulu.');
    const j = await (await request(`${GEMINI_BASE}/models?pageSize=1000`, { headers: { 'x-goog-api-key': s.gemini.key } }, 'Gemini')).json();
    return (j.models || [])
      .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
      .map((m) => m.name.replace(/^models\//, ''))
      .sort();
  }
  if (target === 'eleven') {
    if (!s.eleven.key) throw new Error('Isi ElevenLabs API key dulu.');
    const j = await (await request(`${ELEVEN_BASE}/models`, { headers: { 'xi-api-key': s.eleven.key } }, 'ElevenLabs')).json();
    return j.filter((m) => m.can_do_text_to_speech !== false).map((m) => m.model_id);
  }
  const c = s.compat.find((x) => x.id === target);
  if (!c?.base) throw new Error('Isi Base URL dulu.');
  const j = await (await request(`${c.base.replace(/\/+$/, '')}/models`, { headers: compatHeaders(c, false) }, c.name)).json();
  return (j.data || j.models || []).map((m) => m.id || m.name).filter(Boolean).sort();
}

// ---------------------------------------------------------------- prompt per tugas

export function normalizeCreativeBrief(raw = {}, { formats = FORMATS, narrStyles = NARRATION_STYLES, vsList = VISUAL_STYLES, voices = VOICES, minutes = 1, fallback = {} } = {}) {
  const fmt = formats.find((f) => f.id === raw?.format)?.id || fallback.format || formats[0].id;
  const ns = narrStyles.find((n) => n.id === raw?.narration_style || n.id === raw?.narrStyle)?.id || fallback.narrStyle || narrStyles[0].id;
  const vs = vsList.find((v) => v.id === raw?.visual_style || v.id === raw?.visualStyle)?.id || fallback.visualStyle || vsList[0].id;
  const voice = voices.find((v) => v.name.toLowerCase() === String(raw?.voice || '').trim().toLowerCase())?.name || fallback.voice || voices[0].name;
  const loop = Number(minutes) < 2 ? Boolean(raw?.loop) : false;
  const reason = typeof raw?.reason === 'string' ? raw.reason.trim().slice(0, 220) : '';
  return { format: fmt, narrStyle: ns, visualStyle: vs, loop, voice, reason };
}

// Panduan tambahan khusus output berbahasa Inggris untuk audiens global (kosong jika 'id').
export function englishPromptGuide(kind, lang) {
  if (lang !== 'en') return '';
  switch (kind) {
    case 'script':
      return `<english_style>
Write in crisp, natural spoken American English for a global YouTube/Shorts/Reels audience (never translated or textbook phrasing).
Use short punchy sentences, active verbs, and natural contractions (it's, don't, that's).
Use global units and currencies ($, %, days/months) unless the topic is specifically tied to another country.
For engagement or comment questions, keep them global (e.g. "How much does this cost in your country?" or "Which would you pick: A or B?").
</english_style>`;
    case 'title':
      return 'Global English style: write idiomatic, curiosity-driven YouTube titles in natural English using global units like $ and % (e.g. "Why a $5 Coffee Only Pays Farmers $0.10"). Avoid stiff translated phrasing.';
    case 'hook':
      return `- If the core is a comparison of two numbers or sides, write two short sides separated by " | ", 2–4 words each. Every number MUST have a short label so viewers don't misread it (e.g. "CAFE $5 | FARMER $0.10", "SOLD $100 | COST $60", "35 DAYS | 3 MONTHS").
- Otherwise write one crisp phrase of 2–5 words (e.g. "70% NEVER REACHES THE FARMER").`;
    case 'callout':
      return `- Only numbers actually spoken in that scene's narration. Write with digits and compact global units ($25K, $3.80, 70%, 45 DAYS, 10 UNITS).
- Max 5 words, no sequence labels ("First:", "Second:"). Comparisons/changes with "→" are encouraged (e.g. "$100 → $60", "Cost $25K", "Feed -$7.2K").`;
    case 'youtube':
      return 'Global English SEO style: write a natural spoken-English hook in the first 2 lines, search-friendly English tags for a global audience, and ultra-punchy 2–4 word English thumbnail text using global units like $ and % (avoid local currency unless the topic requires it).';
    default:
      return '';
  }
}

export async function suggestCreativeBrief(s, { topic, preset = 'shorts', minutes = 1, lang = 'id' }) {
  const vsList = visualStyles(s);
  const fmtList = FORMATS.map((f) => `- ${f.id}: ${f.label} (${f.hint})`).join('\n');
  const nsList = NARRATION_STYLES.map((n) => `- ${n.id}: ${n.label}`).join('\n');
  const vsLines = vsList.map((v) => `- ${v.id}: ${v.label}${v.bestFor ? ` (cocok: ${v.bestFor})` : ''}`).join('\n');
  const voiceLines = VOICES.map((v) => `- ${v.name}: ${v.desc}`).join('\n');
  const isShort = Number(minutes) < 2;

  const out = await generateJSON(s, 'title', `Kamu adalah creative director untuk channel video faceless (YouTube, Shorts, Reels) yang ahli memilih kemasan paling berpotensi ditonton sampai habis.
Berdasarkan topik berikut, pilih kombinasi paling tepat untuk: format cerita, gaya narasi, gaya visual, mode loop, dan suara narator.

Topik: """${topic}"""
Preset: ${preset} (${isShort ? `video pendek ±${minutes} menit` : `video panjang ±${minutes} menit`})
Bahasa: ${lang === 'en' ? 'English (audiens global berbahasa Inggris)' : 'Bahasa Indonesia'}

Pilihan format:
${fmtList}

Pilihan gaya narasi:
${nsList}

Pilihan gaya visual:
${vsLines}

Pilihan suara narator:
${voiceLines}

Aturan:
- Untuk video pendek (< 2 menit), hindari format "seluruh" (khusus video panjang).
- Set "loop": true HANYA jika video pendek (< 2 menit) DAN cocok ditutup menggantung menyambung ke awal (bukan topik yang butuh pertanyaan komentar di akhir).
- "reason": 1 kalimat singkat (${lang === 'en' ? 'natural English' : 'Bahasa Indonesia'}) alasan pemilihan paket kreatif ini.

Balas HANYA JSON: {"format":"","narration_style":"","visual_style":"","loop":false,"voice":"","reason":""}`, (o) => o && typeof o === 'object');

  return normalizeCreativeBrief(out, { formats: FORMATS, narrStyles: NARRATION_STYLES, vsList, voices: VOICES, minutes });
}

export async function expandTitle(s, raw, lang) {
  const enGuide = englishPromptGuide('title', lang);
  const out = await generateJSON(s, 'title', `Kamu adalah ahli judul YouTube untuk channel faceless edukasi/dokumenter.
Kembangkan judul/ide mentah berikut menjadi 5 judul video yang lebih menarik, rapi, memancing rasa penasaran, tetap jujur (tidak menyesatkan), dan SEO-friendly.
Bahasa judul: ${lang === 'en' ? 'English (natural spoken American English)' : 'Bahasa Indonesia'}. Maksimal 70 karakter per judul.${enGuide ? `\n${enGuide}` : ''}

Ide mentah: """${raw}"""

Balas HANYA JSON: {"titles": ["...", "..."]}`, (o) => Array.isArray(o) || Array.isArray(o.titles));
  const titles = Array.isArray(out) ? out : out.titles;
  return titles.filter((t) => typeof t === 'string' && t.trim()).slice(0, 5);
}

const countWords = (t) => (t.match(/\S+/g) || []).length;
export const cleanScript = (t) => String(t || '')
  .trim()
  .replace(/^\s*#{1,6}\s+.*$/gm, '')
  .replace(/^\s*[-*]\s+(?=\S)/gm, '')
  .replace(/\*\*(.*?)\*\*/g, '$1')
  .replace(/(^|\s)\*([^*\n]+)\*(?=\s|[.,!?;:]|$)/g, '$1$2')
  .replace(/\n{3,}/g, '\n\n')
  .trim();

export function targetWords(format, minutes, wpm = 150) {
  if (Number(minutes) <= 1 && format?.shortWords) return format.shortWords;
  return Math.round(Number(minutes) * wpm);
}

export async function writeScript(s, { title, format, style, minutes, lang, wpm, loop, facts, onProgress }) {
  const words = targetWords(format, minutes, wpm);
  const rules = ruleLines(s, 'script', minutes, loop, format.skipRules);
  const enGuide = englishPromptGuide('script', lang);
  onProgress?.('Menulis draf naskah…');
  let script = cleanScript(await generateText(s, 'script', `<peran>
Kamu penulis naskah voiceover untuk video YouTube faceless. Tujuanmu satu: penonton bertahan sampai kalimat terakhir. Kamu menulis untuk telinga, dibacakan satu suara.
</peran>

<brief>
Judul: "${title}"
Format konten: ${format.label} — ${format.hint}
Gaya narasi: ${style.script}
Target durasi: ±${minutes} menit (≈${words} kata, toleransi ±10%)
Bahasa: ${lang === 'en' ? 'English (natural spoken American English for global audience)' : 'Bahasa Indonesia yang natural (bukan terjemahan kaku)'}
</brief>
${enGuide ? `\n${enGuide}\n` : ''}${format.guide ? `
<panduan_format>
${format.guide}
</panduan_format>
` : ''}
${facts ? `\n<fakta_bersumber>\n${String(facts).trim()}\n</fakta_bersumber>\nPakai HANYA fakta di atas untuk angka, nama, tahun, dan kejadian. Jangan menambah angka atau kejadian lain. Kutipan dialog hanya boleh bila kalimatnya tertulis di fakta; selain itu ceritakan dengan kalimat tidak langsung. Tiap angka disebut sekali.\n` : ''}
<aturan>
${rules}
</aturan>

<cara_menulis>
Rencanakan dulu urutan kejadian dan di mana tiap pertanyaan dibuka dan dijawab, lalu tulis naskahnya. Pakai tahun dan nama yang pasti; untuk angka kecil yang tidak kamu yakini, pakai gambaran, bukan tebakan. Jangan mengaburkan kejadian: tulis siapa melakukan apa dan akibatnya secara konkret. Utamakan kejadian konkret dan orang sungguhan di atas penjelasan umum. Kalau panduan format dan aturan umum bertabrakan, ikuti panduan format.
</cara_menulis>

<keluaran>
Balas hanya dengan teks naskah yang dibacakan narator.
</keluaran>`));
  // AI sering meleset jauh dari target kata (terutama naskah panjang) → satu kali revisi panjang naskah
  const n = countWords(script);
  if (n < words * 0.85 || n > words * 1.2) {
    onProgress?.('Menyesuaikan panjang naskah…');
    const longer = n < words;
    const fixed = cleanScript(await generateText(s, 'script', `Naskah voiceover berikut ${longer ? 'terlalu pendek' : 'terlalu panjang'}: ${n} kata, targetnya ±${words} kata (±${minutes} menit).
Tulis ulang LENGKAP menjadi ±${words} kata. ${longer ? 'Tambah isi yang benar-benar baru (fakta, angka, contoh, akibat), bukan mengulang atau memperlambat.' : 'Pangkas bagian yang paling lemah atau berulang, pertahankan pembuka, angka inti, dan penutup.'}
Judul: "${title}". Bahasa: ${lang === 'en' ? 'English' : 'Bahasa Indonesia'}. Gaya narasi: ${style.script}. Tetap patuhi aturan:
${rules}${enGuide ? `\n${enGuide}` : ''}

Naskah:
${script}

Balas hanya dengan naskah barunya.`));
    if (Math.abs(countWords(fixed) - words) < Math.abs(n - words)) script = fixed;
  }
  onProgress?.('Memoles retensi naskah…');
  return editRetention(s, { script, title, format, style, words, rules, lang, facts });
}

// Editor retensi: satu kali pemeriksaan naskah dengan daftar periksa yang tidak bergantung pada niche.
// Hanya bagian yang gagal diperbaiki; hasilnya dibuang kalau panjangnya meleset atau kosong.
async function editRetention(s, { script, title, format, style, words, rules, lang, facts }) {
  try {
    const enGuide = englishPromptGuide('script', lang);
    const edited = cleanScript(await generateText(s, 'script', `<peran>
Kamu editor naskah video yang tugasnya satu: membuat penonton bertahan sampai kalimat terakhir. Kamu memperbaiki naskah yang sudah ada, bukan menulis dari nol.
</peran>

<cara_kerja>
1. Baca naskah sambil membayangkan penonton yang siap menggeser layar kapan saja.
2. Untuk tiap butir di <daftar_periksa>, tentukan lulus atau gagal.
3. Tulis ulang HANYA kalimat atau paragraf yang gagal. Bagian yang lulus disalin persis, kata demi kata.
4. Panjang total harus ±${words} kata (jangan lebih pendek dari ${Math.round(words * 0.92)} kata). Kalau ada bagian yang dihapus, ganti dengan isi baru yang lebih kuat, bukan memangkas.
</cara_kerja>

<daftar_periksa>
A. Pembuka: tiga detik pertama berupa kejadian, kejanggalan, atau kontras yang terbayang, bukan rangkuman abstrak, dan tidak membocorkan jawaban kecuali panduan format memintanya.
B. Tengah: kira-kira tiap 25–40 kata ada kejutan, pertanyaan baru, atau perubahan keadaan. Cari bagian datar dan beri satu kejadian konkret.
C. Orang: bagian yang hanya berisi lembaga, sistem, atau definisi diberi satu kejadian dengan orang atau peristiwa yang sungguh tercatat. Tokoh rekaan ("seorang pedagang") paling banyak dua kali di seluruh naskah.
D. Variasi: kerangka kalimat atau frasa pemutus yang sama tidak muncul dua kali. Contoh pola yang harus dibuang: tiga paragraf berturut-turut berawalan "Seorang … menghadapi pilihan".
E. Padat: tiap kalimat memberi informasi baru; hapus pengisi dan pengulangan.
E2. Rantai: tiap kalimat membuat penonton ingin mendengar kalimat berikutnya; pertanyaan yang dibuka tidak berakhir sebagai lelucon atau jawaban lemah. Kalau ada kalimat yang menutup rasa penasaran sebelum waktunya, tulis ulang.
F. Angka: hanya yang dibutuhkan, dan tidak ada deretan angka seperti pembukuan.
G. Bahasa: lisan sehari-hari, kalimat pendek, enak dibacakan satu suara. Kata ragu ("dapat", "relatif", "semacam") diganti kalimat tegas kecuali klaimnya memang diperdebatkan.
H. Fakta: periksa tiap angka, tahun, nama. Kalau ragu, pakai kisaran atau hapus kalimatnya.
I. Batas: tanpa nasihat atau perintah kepada penonton soal uang atau investasi (kecuali format memintanya), dan tanpa pembahasan bunga, riba, atau judi.
J. Pertanyaan komentar (kalau ada): satu kalimat, dua pilihan jelas, tidak memutus puncak cerita.
K. Penutup: kalimat terakhir adalah poin atau tesis terkuat, kecuali aturan di bawah menyuruh ajakan.
L. Cakupan: untuk naskah yang menelusuri sejarah atau perjalanan, tidak ada babak besar yang dilompati (kekuatan, wilayah, atau teknologi yang penting bagi subjek). Kalau ada celah, tambahkan satu babak ringkas dengan tokoh dan angka nyata.
M. Sambungan: tiap perpindahan babak atau wilayah punya kalimat penghubung yang menjelaskan kenapa cerita berpindah; hapus lompatan mendadak.
N. Angka peka waktu: batas, tarif, harga, jumlah pengguna, dan peringkat dihapus atau diberi keterangan waktu.
O. Angka kecil yang mudah keliru (jumlah tempat, bobot, kapasitas, tahun penemuan teknis) diganti gambaran kecuali kamu sangat yakin. Ini TIDAK berlaku untuk nama, tindakan, dan akibat peristiwa yang tercatat: itu harus tetap lengkap dan konkret.
P. Adegan: tiap bagian cerita memuat siapa melakukan apa dan apa akibatnya bagi dia. Bagian yang hanya berisi refleksi abstrak ("Perubahan ini menaikkan…", "Pertanyaan lama muncul kembali") ditulis ulang menjadi kejadian; refleksi abstrak maksimal sekali per tiga bagian.
Q. Pertanyaan komentar tanpa klausa penjelas.
R. Dialog dan pengulangan: kutipan langsung yang tidak mungkin tercatat (ejekan, percakapan rapat) diubah menjadi kalimat tidak langsung atau dihapus; angka yang sama tidak disebut dua kali; tidak ada daftar tiga nama berurutan; kalimat penutup tidak menambah fakta sampingan.
</daftar_periksa>

<contoh>
Ini hanya kerangka bentuk. Isi dan tokohnya selalu diambil dari naskah yang sedang kamu edit; jangan menyalin kata atau tokoh dari contoh.
Sebelum (gagal C dan D): "Seorang [pelaku] menghadapi pilihan baru ketika [perubahan terjadi]."
Sesudah (lulus): "[Tokoh bernama] melakukan [tindakan spesifik]. Pada [tahun], [akibat nyata yang tercatat]."
</contoh>

<konteks>
Judul: "${title}"${facts ? `\nFakta bersumber (satu-satunya sumber angka dan kejadian):\n${String(facts).trim()}` : ''}
Bahasa: ${lang === 'en' ? 'English (natural spoken American English)' : 'Bahasa Indonesia'}
Format: ${format.label}${format.guide ? `\nPanduan format:\n${format.guide}` : ''}
Gaya narasi: ${style.script}
Aturan tambahan yang tetap berlaku:
${rules}${enGuide ? `\n${enGuide}` : ''}
</konteks>

<naskah>
${script}
</naskah>

<keluaran>
Balas hanya dengan naskah akhir yang utuh, tanpa catatan, judul, atau penjelasan.
</keluaran>`));
    const n = countWords(edited);
    return edited && n >= words * 0.85 && n <= words * 1.25 ? edited : script;
  } catch {
    return script;
  }
}

export async function scenePrompts(s, { title, visualStyle, ratio, scenes, characterNote }) {
  const list = scenes.map((x) => `${x.i}. ${x.text}`).join('\n');
  const out = await generateJSON(s, 'scene', `Kamu adalah art director untuk video faceless "${title}".
Buat prompt gambar (Bahasa Inggris) untuk setiap scene narasi di bawah. Gambar akan dibuat dengan Google Flow (Imagen), rasio ${ratio}.

Gaya visual WAJIB (sama di semua scene): ${visualStyle.prompt}${visualStyle.guide ? `\nPanduan gaya ini: ${visualStyle.guide}` : ''}${visualStyle.mono ? `\n${MONO_NOTE}` : ''}
${characterNote ? `Konsistensi karakter/tempat: ${characterNote}` : ''}

Aturan prompt:
${ruleLines(s, 'scene', null)}

Scene:
${list}

Balas HANYA JSON: {"scenes":[{"i":<nomor>,"prompt":"..."}]}`, (o) => Array.isArray(o) || Array.isArray(o.scenes));
  return Array.isArray(out) ? out : out.scenes;
}

// Paket upload YouTube: judul, deskripsi, tag, teks & prompt thumbnail, bab (chapters).
export async function youtubePack(s, { title, script, scenes, lang, ratio }) {
  const en = lang === 'en';
  const enGuide = englishPromptGuide('youtube', lang);
  const list = scenes.map((x) => `${x.i}. [${x.t}] ${x.text.slice(0, 140)}`).join('\n');
  const out = await generateJSON(s, 'youtube', `Kamu adalah strategist YouTube untuk channel faceless edukasi/dokumenter yang ahli CTR & SEO.
Buat paket upload untuk video berikut. Bahasa output: ${en ? 'English (natural spoken American English)' : 'Bahasa Indonesia yang natural'} (kecuali "thumbPrompt": Bahasa Inggris).${enGuide ? `\n${enGuide}` : ''}

Judul kerja: "${title}"
Naskah (ringkas):
${script.slice(0, 5000)}

Scene bertimestamp (nomor. [waktu] narasi):
${list.slice(0, 7000)}

Isi JSON:
- "titles": 5 judul berbeda sudut (rasa penasaran, angka/fakta, konflik, pertanyaan, manfaat). Judul yang berangka memakai perbandingan atau kontras dua angka, bukan angka tunggal. Maks 70 karakter, kata kunci utama di depan, jujur — tidak clickbait palsu, tidak HURUF BESAR SEMUA.
- "description": deskripsi siap tempel. 2 baris pertama = hook + kata kunci (tampil sebelum "lainnya"). Lalu 1 paragraf ringkasan isi, lalu ajakan subscribe/komentar dengan pertanyaan spesifik. JANGAN tulis timestamp/bab dan hashtag di sini (ditambahkan otomatis).
- "chapters": 4–8 bab, scene pertama wajib nomor 1. Format {"scene": <nomor scene awal bab>, "title": "<judul bab 2–5 kata>"}.
- "tags": 12–20 tag pencarian (gabungan luas & spesifik), tanpa tanda #.
- "hashtags": 3 hashtag relevan, dengan #.
- "thumbTexts": 4 teks thumbnail SANGAT pendek (2–4 kata), emosional/penasaran, BUKAN pengulangan judul.
- "thumbPrompt": prompt gambar thumbnail YouTube rasio ${ratio || '16:9'}: satu subjek fokus, ekspresi/aksi dramatis, kontras tinggi, warna mencolok, latar sederhana, ruang kosong ${ratio === '9:16' ? 'di bagian atas' : 'di sisi kiri'} untuk teks, tanpa teks/huruf di gambar, tanpa tokoh nyata.

Balas HANYA JSON: {"titles":[],"description":"","chapters":[],"tags":[],"hashtags":[],"thumbTexts":[],"thumbPrompt":""}`,
  (o) => Array.isArray(o.titles) && o.titles.length && typeof o.description === 'string');
  const strs = (a) => (Array.isArray(a) ? a : []).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim());
  return {
    titles: strs(out.titles).slice(0, 6),
    description: out.description.trim(),
    chapters: (Array.isArray(out.chapters) ? out.chapters : []).filter((c) => c && Number(c.scene) && c.title),
    tags: strs(out.tags).map((t) => t.replace(/^#/, '')),
    hashtags: strs(out.hashtags).map((t) => (t.startsWith('#') ? t : `#${t}`).replace(/\s+/g, '')).slice(0, 5),
    thumbTexts: strs(out.thumbTexts).slice(0, 6),
    thumbPrompt: typeof out.thumbPrompt === 'string' ? out.thumbPrompt.trim() : '',
  };
}

// Konsep thumbnail: untuk tiap jenis yang dipilih, satu teks + satu prompt latar yang mengikuti isi naskah,
// format, gaya narasi, dan gaya visual proyek. Hasil: [{ type, idea, text, color, prompt }].
export async function thumbConcepts(s, { title, script, format, narrStyle, visualStyle, ratio, lang, types }) {
  const en = lang === 'en';
  const tall = ratio === '9:16';
  const list = types.map((id) => THUMB_TYPES.find((t) => t.id === id)).filter(Boolean);
  const spot = (t) => (t.layout === 'split' ? (tall ? 'atas dan bawah (masing-masing bagian)' : 'atas tiap belahan')
    : t.layout === 'bottom' ? (tall ? 'bawah (di atas 15% terbawah)' : 'bawah') : tall ? 'atas' : 'kiri');
  const out = await generateJSON(s, 'youtube', `Kamu adalah desainer thumbnail YouTube untuk channel faceless. Tugasmu membuat konsep thumbnail yang membuat orang PENASARAN untuk mengklik, tanpa menipu.

Video:
- Judul: "${title}"
- Format cerita: ${format.label} (${format.hint})
- Gaya narasi: ${narrStyle.label}; nada teks thumbnail: ${THUMB_TONE[narrStyle.id] || 'sesuai gaya narasi'}
- Rasio: ${ratio || '16:9'}${tall ? ' (vertikal, Shorts)' : ''}
- Gaya visual (WAJIB sama dengan video): ${visualStyle.prompt}${visualStyle.mono ? `\n- ${MONO_NOTE}` : ''}

Naskah:
${script.slice(0, 6000)}

Buat SATU konsep untuk setiap jenis berikut, persis sesuai aturannya:
${list.map((t, k) => `${k + 1}. "${t.id}" (${t.label})
   Teks: ${t.text}
   Gambar: ${t.image}
   Ruang kosong untuk teks: ${spot(t)}.`).join('\n')}

Aturan untuk semua konsep:
${ruleLines(s, 'thumb', null)}

Isi tiap konsep:
- "type": id jenisnya.
- "idea": 1 kalimat ${en ? 'natural English' : 'Bahasa Indonesia'} untuk pengguna: kenapa konsep ini bikin penasaran dan apa yang terlihat.
- "text": teks thumbnail ${en ? 'natural punchy English (use global units like $ and % if applicable)' : 'Bahasa Indonesia'} sesuai aturan jenisnya.
- "color": warna aksen teks: "yellow", "white", atau "red".
- "prompt": prompt gambar Bahasa Inggris 2–4 kalimat: diawali gaya visual di atas, lalu subjek spesifik dari naskah, komposisi sesuai jenis, ekspresi, pencahayaan, ruang kosong untuk teks, dan "no text, no letters, no numbers, no logos, no watermark".

Balas HANYA JSON: {"concepts":[{"type":"","idea":"","text":"","color":"","prompt":""}]}`,
  (o) => Array.isArray(o.concepts) && o.concepts.length);
  return out.concepts
    .filter((c) => c && typeof c.text === 'string' && typeof c.prompt === 'string' && list.some((t) => t.id === c.type))
    .map((c) => ({
      type: c.type,
      idea: String(c.idea || '').trim(),
      text: c.text.trim(),
      color: ['yellow', 'white', 'red'].includes(c.color) ? c.color : 'yellow',
      prompt: c.prompt.trim(),
    }));
}

// Teks besar untuk 2 detik pertama video: kontras/angka inti dari pembuka naskah, supaya penonton
// yang sedang menggulir langsung melihat alasan untuk berhenti.
export async function hookText(s, { title, script, lang }) {
  const en = lang === 'en';
  const hookGuide = en
    ? englishPromptGuide('hook', 'en')
    : `- Kalau intinya perbandingan dua angka/hal, tulis dua sisi dipisah " | ", masing-masing 2–4 kata. Tiap angka WAJIB diberi label singkat apa angka itu, supaya tidak disangka angka lain (mis. disangka untung): "HARGA Rp25 RB | IKAN Rp5 RB", "JUAL Rp100 RB | MODAL Rp60 RB", "35 HARI | 3 BULAN".
- Kalau bukan, tulis satu frasa 2–5 kata (contoh: "70% TIDAK SAMPAI KE PETANI").`;
  const out = await generateJSON(s, 'youtube', `Video pendek berjudul "${title}". Kalimat pembuka naskahnya:
${script.split(/\n\s*\n/).slice(0, 2).join('\n').slice(0, 600)}

Seluruh naskah (untuk mengecek arti tiap angka):
${script.slice(0, 2500)}

Tulis teks besar yang tampil di layar selama 2 detik pertama video, supaya orang yang sedang menggulir berhenti.
Aturan:
- Ambil kontras atau angka INTI dari kalimat pembuka (bukan dari bagian lain), dan hanya fakta yang ada di naskah.
${hookGuide}
- Angka harus sama persis dengan naskah dan tetap bermakna sama (biaya tetap biaya, untung tetap untung). Jangan membulatkan atau menghitung ulang.
- Jangan mengulang judul kata per kata dan jangan menjawab pertanyaannya. Tanpa emoji dan tanpa tanda pagar.
- Bahasa: ${en ? 'English' : 'Bahasa Indonesia'}.

Balas HANYA JSON: {"text":""}`, (o) => typeof o.text === 'string' && o.text.trim());
  return out.text.trim().replace(/\s*\|\s*/g, ' | ');
}

// Angka penting di layar: untuk scene yang narasinya menyebut angka kunci, teks pendek bergaya catatan
// (mis. "Pakan −Rp3,8 JT"). Hasil: [{ i, text }].
export async function sceneCallouts(s, { title, scenes, lang }) {
  const en = lang === 'en';
  const calloutGuide = en
    ? englishPromptGuide('callout', 'en')
    : `- Hanya angka yang benar-benar disebut di narasi scene itu. Tulis dengan digit dan singkatan (Rp25 JT, Rp3.800, 70%, 45 HARI, 10 EKOR).
- Maks 5 kata, tanpa label urutan (jangan "Pertama:", "Kedua:"). Boleh perbandingan/perubahan dengan "→" (contoh: "Rp100 RB → Rp60 RB", "Modal Rp25 JT", "Pakan −Rp7,2 JT").`;
  const list = scenes.map((x) => `${x.i}. ${x.text.slice(0, 220)}`).join('\n');
  const out = await generateJSON(s, 'scene', `Video "${title}". Narasi per scene:
${list.slice(0, 9000)}

Pilih scene yang narasinya menyebut ANGKA KUNCI (harga, biaya, untung/rugi, persen, jumlah, lama waktu), lalu tulis teks catatan pendek yang tampil di layar selama scene itu, seperti angka yang dicoret di papan tulis.
Aturan:
${calloutGuide}
- Maks sekitar 40% dari jumlah scene; lewati scene tanpa angka atau yang angkanya tidak penting. Sebar bertahap sepanjang video (angka muncul satu per satu mengikuti narasi), jangan menumpuk di satu bagian dan jangan membiarkan lebih dari ±15 detik berlalu tanpa angka kalau narasinya masih menyebut angka. Scene 1 dilewati (sudah ada teks hook).
- Jangan mengulang teks yang sama di dua scene berturut-turut.
- Bahasa: ${en ? 'English' : 'Bahasa Indonesia'}.

Balas HANYA JSON: {"callouts":[{"i":<nomor scene>,"text":""}]}`, (o) => Array.isArray(o.callouts));
  const ids = new Set(scenes.map((x) => x.i));
  return out.callouts
    .filter((c) => c && ids.has(Number(c.i)) && Number(c.i) !== 1 && typeof c.text === 'string' && c.text.trim())
    .map((c) => ({ i: Number(c.i), text: c.text.trim().slice(0, 40) }));
}

export async function characterBible(s, { title, script, visualStyle }) {
  try {
    const out = await generateJSON(s, 'scene', `Dari naskah video "${title}" berikut, tulis catatan singkat (maks 70 kata, Bahasa Inggris) tentang tokoh utama, tempat, dan era yang akan muncul berulang, supaya gambar antar scene konsisten. Beri tiap tokoh ciri visual tetap; pihak yang merugikan dalam cerita (mis. perantara yang mengambil untung, pesaing) jadikan tokoh antagonis dengan ciri jelas (mis. sunglasses and a dark suit). Gaya visual: ${visualStyle.label}.${visualStyle.mono ? ` ${MONO_NOTE}` : ''}
Naskah:
${script.slice(0, 6000)}

Balas JSON: {"note":"..."}`);
    return out.note || '';
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------- TTS

export function ttsEngines(s) {
  return [
    { id: 'gemini', kind: 'gemini', name: 'Gemini', ready: !!s.gemini.key },
    ...s.compat.filter((c) => c.ttsModel).map((c) => ({
      id: c.id, kind: 'openai', name: c.name, ready: !!c.base && (!!c.key || isLocal(c.base)),
    })),
    { id: 'eleven', kind: 'eleven', name: 'ElevenLabs', ready: !!s.eleven.key },
  ];
}

export async function elevenVoices(s) {
  if (!s.eleven.key) throw new Error('Isi ElevenLabs API key di ⚙︎ Pengaturan.');
  const j = await (await request(`${ELEVEN_BASE}/voices`, { headers: { 'xi-api-key': s.eleven.key } }, 'ElevenLabs')).json();
  return (j.voices || []).map((v) => ({
    id: v.voice_id,
    name: v.name,
    gender: v.labels?.gender === 'female' ? 'P' : v.labels?.gender === 'male' ? 'L' : '',
    desc: [v.labels?.description, v.labels?.accent, v.labels?.use_case].filter(Boolean).join(', '),
  }));
}

export function parseVoicesPayload(payload, fallback = [], { mergeFallback = true } = {}) {
  const normFb = (Array.isArray(fallback) ? fallback : [])
    .map((f) => {
      const id = String(f?.id || f?.name || '').trim();
      return id ? { id, name: String(f?.name || id).trim(), gender: f?.gender || '', desc: String(f?.desc || '').trim() } : null;
    })
    .filter(Boolean);
  const fbMap = new Map(normFb.map((f) => [f.id.toLowerCase(), f]));

  const raw = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.voices)
    ? payload.voices
    : Array.isArray(payload?.data)
    ? payload.data
    : [];

  const parsed = [];
  const seen = new Set();
  for (const item of raw) {
    let id = '', name = '', gender = '', desc = '';
    if (typeof item === 'string') {
      id = name = item.trim();
    } else if (item && typeof item === 'object') {
      id = String(item.voice_id || item.voiceId || item.id || item.name || '').trim().replace(/^voices\//, '');
      if (!id) continue;
      const rawName = String(item.display_name || item.displayName || (item.name ? String(item.name).replace(/^voices\//, '') : '') || id).trim();
      name = rawName || id;
      const g = String(item.gender || item.labels?.gender || '').trim().toLowerCase();
      gender = /^(female|woman|f|p)$/.test(g) ? 'P' : /^(male|man|m|l)$/.test(g) ? 'L' : '';
      const parts = [];
      const seenDesc = new Set();
      for (const p of [
        item.type && item.type !== 'prebuilt' ? item.type : '',
        item.persona,
        item.description,
        item.accent,
        item.labels?.description,
        item.labels?.accent,
        item.labels?.use_case,
      ]) {
        const s = String(p || '').trim();
        if (s && !seenDesc.has(s.toLowerCase())) {
          seenDesc.add(s.toLowerCase());
          parts.push(s);
        }
      }
      desc = parts.join(', ').slice(0, 72);
    }
    if (!id) continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const fb = fbMap.get(key);
    parsed.push({
      id,
      name: fb && name.toLowerCase() === id.toLowerCase() ? fb.name : name,
      gender: gender || fb?.gender || '',
      desc: desc || fb?.desc || '',
    });
  }

  if (!parsed.length) return normFb;
  if (!mergeFallback) return parsed;
  return [...parsed, ...normFb.filter((f) => !seen.has(f.id.toLowerCase()))];
}

export async function listVoices(s, engineId) {
  if (engineId === 'gemini' || engineId === 'aistudio') {
    const fallback = VOICES.map((v) => ({ ...v, id: v.name }));
    if (!s.gemini?.key) {
      return {
        voices: fallback,
        source: 'builtin',
        note: `${fallback.length} suara bawaan Gemini (isi Gemini API key untuk cek suara terbaru dari API).`,
      };
    }
    try {
      const all = [];
      let pageToken = '';
      for (let page = 0; page < 5; page++) {
        const url = `${GEMINI_BASE}/voices?page_size=100${pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : ''}`;
        const j = await (await request(url, { headers: { 'x-goog-api-key': s.gemini.key } }, 'Gemini Voices', 15000)).json();
        all.push(...(j.voices || []));
        pageToken = j.nextPageToken || j.next_page_token || '';
        if (!pageToken) break;
      }
      if (all.length) {
        const voices = parseVoicesPayload(all, fallback, { mergeFallback: true });
        return { voices, source: 'api', note: `${voices.length} suara dimuat dari Gemini API.` };
      }
      return { voices: fallback, source: 'builtin', note: `Menampilkan ${fallback.length} suara bawaan Gemini.` };
    } catch (e) {
      return {
        voices: fallback,
        source: 'builtin',
        note: `Menampilkan ${fallback.length} suara bawaan Gemini (cek API /voices gagal: ${e.message.slice(0, 70)}).`,
      };
    }
  }

  if (engineId === 'eleven') {
    const voices = await elevenVoices(s);
    return { voices, source: 'api', note: `${voices.length} suara dimuat dari ElevenLabs API.` };
  }

  const c = (s.compat || []).find((x) => x.id === engineId);
  if (!c?.base || (!c.key && !isLocal(c.base))) {
    return { voices: OPENAI_VOICES, source: 'builtin', note: '' };
  }
  const base = c.base.replace(/\/+$/, '');
  const isOfficialOpenAI = /api\.openai\.com/i.test(base);
  try {
    let res;
    try {
      res = await request(`${base}/audio/voices`, { headers: compatHeaders(c, false) }, `${c.name} Voices`, 12000);
    } catch (e) {
      if (e.status === 404 || e.status === 405) {
        res = await request(`${base}/voices`, { headers: compatHeaders(c, false) }, `${c.name} Voices`, 12000);
      } else {
        throw e;
      }
    }
    const j = await res.json();
    if (parseVoicesPayload(j, [], { mergeFallback: false }).length) {
      const voices = parseVoicesPayload(j, isOfficialOpenAI ? OPENAI_VOICES : [], { mergeFallback: isOfficialOpenAI });
      return { voices, source: 'api', note: `${voices.length} suara dimuat dari ${c.name} API.` };
    }
  } catch {}
  return {
    voices: OPENAI_VOICES,
    source: 'builtin',
    note: isOfficialOpenAI
      ? `OpenAI API belum punya endpoint daftar suara — menampilkan ${OPENAI_VOICES.length} suara resmi (incl. Marin & Cedar). Ketik nama/ID suara baru di bawah jika ada.`
      : `Server ${c.name} tidak menyediakan /audio/voices — menampilkan ${OPENAI_VOICES.length} suara standar (atau ketik suara custom di bawah).`,
  };
}

export async function softenScenePrompt(s, { prompt, visualStyle }) {
  const out = await generateJSON(s, 'scene', `Prompt gambar berikut ditolak filter keamanan atau gagal dibuat di Google Flow (Imagen).
Tulis ulang prompt dalam Bahasa Inggris agar aman, bebas kekerasan grafis/tokoh nyata/senjata/teks, sambil mempertahankan maksud adegan dan gaya visual: ${visualStyle?.prompt || ''}.

Prompt asli: """${prompt}"""

Balas HANYA JSON: {"prompt":"..."}`, (o) => typeof o?.prompt === 'string' && o.prompt.trim());
  return out.prompt.trim();
}

export function chunkText(text, max) {
  const paras = text.split(/\n\s*\n/);
  const chunks = [];
  let cur = '';
  for (const p of paras) {
    if ((cur + '\n\n' + p).length > max && cur) { chunks.push(cur); cur = p; }
    else cur = cur ? `${cur}\n\n${p}` : p;
  }
  if (cur) chunks.push(cur);
  // paragraf tunggal yang terlalu panjang dipotong per kalimat
  return chunks.flatMap((c) => {
    if (c.length <= max) return [c];
    const out = [];
    let buf = '';
    for (const sent of c.split(/(?<=[.!?…])\s+/)) {
      if ((buf + ' ' + sent).length > max && buf) { out.push(buf); buf = sent; }
      else buf = buf ? `${buf} ${sent}` : sent;
    }
    if (buf) out.push(buf);
    return out;
  });
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function ttsGeminiChunk(s, text, styleInstruction, voice) {
  // Instruksi gaya + teks yang dipisah jelas; kalau model tetap "menjawab" dengan teks
  // ("Model tried to generate text…"), ulangi, lalu terakhir tanpa instruksi gaya.
  const prompts = [
    `${styleInstruction}\nBacakan transkrip berikut persis apa adanya, tanpa menambah atau mengubah kata:\n\n${text}`,
    `${styleInstruction}\nBacakan transkrip berikut persis apa adanya, tanpa menambah atau mengubah kata:\n\n${text}`,
    `Read aloud exactly:\n\n${text}`,
  ];
  let j;
  for (let k = 0; ; k++) {
    try {
      j = await geminiGenerate(s, {
        contents: [{ role: 'user', parts: [{ text: styleInstruction ? prompts[k] : prompts[2] }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
        },
      }, s.gemini.ttsModel);
      break;
    } catch (e) {
      if (k >= prompts.length - 1 || !/generate text/i.test(e.message)) throw e;
    }
  }
  const data = j.candidates?.[0]?.content?.parts?.find((p) => p.inlineData)?.inlineData?.data;
  if (!data) throw new Error('Gemini TTS tidak mengembalikan audio.');
  const bytes = base64ToBytes(data);
  const view = new DataView(bytes.buffer);
  const f = new Float32Array(bytes.length / 2);
  for (let k = 0; k < f.length; k++) f[k] = view.getInt16(k * 2, true) / 32768;
  return { samples: f, sampleRate: 24000 };
}

async function ttsOpenAIChunk(c, text, styleInstruction, voice) {
  const res = await request(`${c.base.replace(/\/+$/, '')}/audio/speech`, {
    method: 'POST',
    headers: compatHeaders(c),
    body: JSON.stringify({
      model: c.ttsModel,
      voice,
      input: text,
      response_format: 'wav',
      // hanya model gpt-4o-*-tts yang mengerti instruksi gaya
      ...(/gpt-4o/.test(c.ttsModel) && styleInstruction ? { instructions: styleInstruction } : {}),
    }),
  }, `${c.name} TTS`);
  return decodeFile(await res.blob());
}

async function ttsElevenChunk(s, text, voice, prev, next) {
  const res = await request(`${ELEVEN_BASE}/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'xi-api-key': s.eleven.key },
    body: JSON.stringify({
      text,
      model_id: s.eleven.model,
      // konteks kalimat sebelum/sesudah supaya intonasi antar potongan nyambung
      ...(prev ? { previous_text: prev.slice(-500) } : {}),
      ...(next ? { next_text: next.slice(0, 500) } : {}),
    }),
  }, 'ElevenLabs');
  return decodeFile(await res.blob());
}

/** Mengembalikan { samples: Float32Array mono, sampleRate }. */
export async function synthesize(s, { engine, text, styleInstruction, voice, onProgress }) {
  const eng = ttsEngines(s).find((e) => e.id === engine);
  if (!eng) throw new Error('Mesin suara tidak ditemukan. Cek ⚙︎ Pengaturan.');
  if (!eng.ready) throw new Error(`${eng.name} belum dikonfigurasi (⚙︎ Pengaturan).`);
  if (!voice) throw new Error('Pilih suara narator dulu.');

  const max = eng.kind === 'openai' ? 3500 : 2500;
  const parts = chunkText(text, max);
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    onProgress?.(i, parts.length);
    if (eng.kind === 'gemini') out.push(await ttsGeminiChunk(s, parts[i], styleInstruction, voice));
    else if (eng.kind === 'openai') out.push(await ttsOpenAIChunk(s.compat.find((c) => c.id === engine), parts[i], styleInstruction, voice));
    else out.push(await ttsElevenChunk(s, parts[i], voice, parts[i - 1], parts[i + 1]));
  }
  onProgress?.(parts.length, parts.length);
  const sampleRate = out[0].sampleRate;
  const total = out.reduce((n, a) => n + a.samples.length, 0);
  const samples = new Float32Array(total);
  let off = 0;
  for (const a of out) { samples.set(a.samples, off); off += a.samples.length; }
  return { samples, sampleRate };
}

// ---------------------------------------------------------------- transkrip

// Gemini kadang menulis waktu sebagai "1:05.2" / "00:01:05" alih-alih detik.
const toSec = (v) => {
  if (typeof v === 'number') return v;
  const parts = String(v ?? '').trim().replace(',', '.').split(':').map(Number);
  if (!parts.length || parts.some((x) => !Number.isFinite(x))) return NaN;
  return parts.reduce((acc, x) => acc * 60 + x, 0);
};

const TRANSCRIBE_CHUNK_TIMEOUT_MS = 90 * 1000; // satu potongan ±90 detik normalnya selesai <30 detik
const TRANSCRIBE_PARALLEL = 3;

async function transcribeGemini(s, chunks, lang, onProgress) {
  const results = new Array(chunks.length);
  let done = 0, next = 0;
  const prompt = (duration) => `Transkripsikan audio narasi ini (${lang === 'en' ? 'English' : 'Bahasa Indonesia'}) per kalimat dengan timestamp dalam DETIK (angka desimal, relatif dari awal audio ini, durasi audio ${duration.toFixed(1)} detik).
Tulis waktu sebagai angka detik (contoh 65.2, BUKAN "1:05"). Jangan lewatkan kalimat apa pun.
Balas HANYA JSON: {"segments":[{"start":0.0,"end":2.4,"text":"..."}]}`;
  const one = async (ch) => {
    const j = await geminiGenerate(s, {
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'audio/wav', data: ch.base64 } }, { text: prompt(ch.duration) }] }],
      generationConfig: { responseMimeType: 'application/json' },
    }, undefined, TRANSCRIBE_CHUNK_TIMEOUT_MS);
    const out = parseJSON(j.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '');
    const segs = [];
    for (const seg of Array.isArray(out) ? out : out.segments || []) {
      // waktu yang tidak terbaca tetap disimpan teksnya; nanti diselaraskan ke jeda audio
      const st = toSec(seg.start), en = toSec(seg.end);
      const start = Math.max(0, Math.min(ch.duration, Number.isFinite(st) ? st : 0)) + ch.offset;
      const end = Math.max(start, Math.min(ch.duration, Number.isFinite(en) ? en : 0) + ch.offset);
      if (seg.text) segs.push({ start, end, text: String(seg.text).trim() });
    }
    return segs;
  };
  const worker = async () => {
    while (next < chunks.length) {
      const k = next++;
      try {
        results[k] = await one(chunks[k]);
      } catch (e) {
        if (isQuotaErr(e)) throw e;
        results[k] = await one(chunks[k]); // satu kali ulang untuk potongan ini saja
      }
      onProgress?.(++done, chunks.length);
    }
  };
  onProgress?.(0, chunks.length);
  await Promise.all(Array.from({ length: Math.min(TRANSCRIBE_PARALLEL, chunks.length) }, worker));
  return results.flat(); // urutan potongan dipertahankan
}

async function transcribeWhisper(c, chunks, lang, onProgress) {
  const segments = [];
  onProgress?.(0, chunks.length);
  for (const [k, { blob, offset }] of chunks.entries()) {
    const fd = new FormData();
    fd.append('file', blob, 'audio.wav');
    fd.append('model', c.sttModel);
    fd.append('response_format', 'verbose_json');
    fd.append('timestamp_granularities[]', 'segment');
    fd.append('language', lang === 'en' ? 'en' : 'id');
    const res = await request(`${c.base.replace(/\/+$/, '')}/audio/transcriptions`, {
      method: 'POST', headers: compatHeaders(c, false), body: fd,
    }, `${c.name} transkrip`);
    const j = await res.json();
    if (!Array.isArray(j.segments)) throw new Error(`Model ${c.sttModel} tidak memberi timestamp (butuh model Whisper).`);
    for (const seg of j.segments) {
      const text = String(seg.text || '').trim();
      if (text && seg.end > seg.start) segments.push({ start: seg.start + offset, end: seg.end + offset, text });
    }
    onProgress?.(k + 1, chunks.length);
  }
  return segments;
}

/** chunks: [{ blob, base64, offset, duration }] dari audio.wavChunksForTranscription */
export async function transcribe(s, { chunks, lang, onProgress }) {
  const segs = await withFallback(s, 'transcribe', async (p) => {
    const out = p.type === 'gemini' ? await transcribeGemini(s, chunks, lang, onProgress) : await transcribeWhisper(p.cfg, chunks, lang, onProgress);
    if (!out.length) throw new Error('Transkrip kosong.');
    return out;
  });
  return segs; // urutan teks dipertahankan; timestamp yang kacau ditangani alignTranscript
}
