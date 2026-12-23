// Klipin — otomasi Google Flow (flow.google.com / labs.google/fx/tools/flow).
// Menerima prompt dari side panel, mengetik ke kolom prompt Flow, menekan tombol generate,
// menunggu gambar baru muncul, lalu mengirim gambarnya kembali ke side panel.
(() => {
  if (window.__tuyulFlow) return;
  window.__tuyulFlow = true;

  // Tab Flow biasanya di belakang, dan Chrome memperlambat setTimeout di tab tersembunyi sampai ±1×/menit.
  // Jadi saat tersembunyi, jeda diatur background (service worker tidak ikut diperlambat).
  const sleep = (ms) => new Promise((resolve) => {
    if (!document.hidden) return setTimeout(resolve, ms);
    chrome.runtime.sendMessage({ type: 'TUYUL_SLEEP', ms })
      .then((r) => (r?.ok ? resolve() : setTimeout(resolve, ms)), () => setTimeout(resolve, ms));
  });
  const seen = new Set(); // src gambar yang sudah ada / sudah dipakai
  const MAX_ACTIVE = 5; // prompt yang boleh diproses Flow bersamaan
  let active = 0;
  let configuring = false;
  // mengetik & mengirim prompt hanya boleh satu per satu (satu kolom prompt)
  let submitQ = Promise.resolve();
  const exclusive = (fn) => {
    const p = submitQ.then(fn);
    submitQ = p.catch(() => {});
    return p;
  };

  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };

  function findInput() {
    const byId = document.getElementById('PINHOLE_TEXT_AREA_ELEMENT_ID');
    if (visible(byId)) return byId;
    const tas = [...document.querySelectorAll('textarea')].filter(visible);
    if (tas.length) return tas.sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];
    return [...document.querySelectorAll('[contenteditable="true"], [role="textbox"]')].find(visible) || null;
  }

  // Beranda Flow juga punya kolom prompt, tetapi mengirim dari sana membuka project baru dalam mode Agen
  // (Nano Banana 3, 16:9). Jadi prompt hanya boleh dikirim dari dalam project.
  const inProject = () => /\/project\//.test(location.pathname);
  const projectReady = () => inProject() && !!findInput();

  function setInputValue(el, text) {
    el.focus();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text); // agar React mendeteksi perubahan
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      document.execCommand('selectAll', false);
      document.execCommand('insertText', false, text);
      el.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }
  }

  function findSubmit(input) {
    const buttons = [...document.querySelectorAll('button')].filter(visible);
    const score = (b) => {
      const txt = (b.innerText || '').trim().toLowerCase();
      const label = (b.getAttribute('aria-label') || '').toLowerCase();
      let s = 0;
      const title = (b.getAttribute('title') || '').toLowerCase();
      if (/arrow_forward|arrow_upward|send/.test(txt)) s += 5;
      if (/^(create|generate|buat|kirim|send|submit)\b/.test(label) || /^(create|generate|buat)$/.test(txt)) s += 4;
      if (/send|kirim|submit|generate|buat/.test(`${label} ${title}`)) s += 3;
      if (/stop|hentikan|cancel|batal|close|tutup|attach|lampir|setting|setelan|tambah|add|media|upload|unggah|mic|tune|edit/.test(`${label} ${title} ${txt}`)) s -= 10;
      if (input) {
        // tombol di dalam kotak composer yang sama dengan kolom prompt (UI chat Flow baru)
        const box = composerOf(input);
        if (box && box.contains(b)) s += 3;
        // tombol yang dekat dengan kolom prompt lebih mungkin tombol kirim
        const a = input.getBoundingClientRect(), r = b.getBoundingClientRect();
        const dist = Math.hypot(r.left - a.right, r.top - a.bottom);
        if (dist < 260) s += 2;
        // tombol kirim biasanya paling kanan-bawah di composer
        if (box && box.contains(b) && r.right >= box.getBoundingClientRect().right - 80) s += 1;
      }
      return s;
    };
    const ranked = buttons.map((b) => [score(b), b]).filter(([s]) => s >= 5).sort((a, b) => b[0] - a[0]);
    return ranked[0]?.[1] || null;
  }

  // naik beberapa level dari kolom prompt sampai ketemu wadah yang juga berisi tombol
  function composerOf(input) {
    let el = input;
    for (let i = 0; i < 6 && el.parentElement; i++) {
      el = el.parentElement;
      if (el.querySelectorAll('button').length >= 1 && el.getBoundingClientRect().height < 700) return el;
    }
    return null;
  }

  const inputText = (el) => ((el.value ?? el.innerText) || '').trim();
  const isDisabled = (b) => b.disabled || b.getAttribute('aria-disabled') === 'true';

  function pressEnter(el) {
    el.focus();
    for (const type of ['keydown', 'keypress', 'keyup']) {
      el.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    }
  }

  // Flow hanya menanggapi klik asli dari pengguna (event.isTrusted), jadi minta background mengklik
  // lewat debugger Chrome. Kalau tidak bisa (izin/versi lama), pakai klik biasa.
  async function clickReal(btn, attempt) {
    const att = await chrome.runtime.sendMessage({ type: 'TUYUL_DEBUG_ATTACH' }).catch(() => null);
    if (att?.fresh) await sleep(700); // tunggu halaman menyesuaikan diri dengan bilah debugger
    if (!btn.isConnected) btn = findSubmit(findInput()) || btn;
    btn.scrollIntoView({ block: 'nearest' });
    const r = btn.getBoundingClientRect();
    const res = await chrome.runtime.sendMessage({
      type: 'TUYUL_TRUSTED_CLICK', x: r.left + r.width / 2, y: r.top + r.height / 2, attempt,
    }).catch((e) => ({ ok: false, error: e.message }));
    if (!res?.ok) {
      console.warn('[Klipin] klik asli gagal, pakai klik biasa:', res?.error);
      btn.click();
    }
  }

  // Kirim prompt dan pastikan benar-benar terkirim (kolom prompt kosong/berubah).
  // Kalau Flow masih sibuk menyelesaikan respons sebelumnya, klik bisa diabaikan → ulangi.
  // Ringkasan keadaan halaman saat kirim gagal, supaya penyebabnya bisa dibaca dari pesan galat.
  function submitDiag() {
    try {
      const input = findInput();
      const btn = input ? findSubmit(input) : null;
      const toast = [...document.querySelectorAll('[role="alert"], [role="status"], snack-bar-container, .cdk-overlay-pane')]
        .filter(visible).map((e) => (e.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' | ').slice(0, 160);
      return `kolom=${input ? 'ada' : 'tidak ada'}, isi=${input ? inputText(input).length : 0} huruf, tombol=${btn ? (isDisabled(btn) ? 'nonaktif' : 'aktif') : 'tidak ketemu'}${toast ? `, pesan layar="${toast}"` : ''}`;
    } catch (e) { return `diagnosis gagal: ${e.message}`; }
  }

  async function submitPrompt(prompt, label) {
    const deadline = Date.now() + 90000;
    for (let attempt = 1; Date.now() < deadline; attempt++) {
      let input = findInput();
      if (!input) { await sleep(1000); continue; }
      if (inputText(input) !== prompt.trim()) {
        setInputValue(input, prompt);
        await sleep(500);
      }
      const btn = findSubmit(input);
      if (btn && !isDisabled(btn)) await clickReal(btn, attempt);
      else if (attempt % 2 === 0) pressEnter(input); // cadangan: Enter di kolom prompt
      else { status(`${label}: menunggu Flow siap…`); await sleep(1500); continue; }

      // terkirim = isi kolom prompt hilang/berubah
      for (let i = 0; i < 16; i++) {
        await sleep(250);
        input = findInput();
        if (!input || inputText(input) !== prompt.trim()) return true;
      }
      if (attempt % 2 === 1 && btn) pressEnter(input); // klik diabaikan → coba Enter sekali
      for (let i = 0; i < 8; i++) {
        await sleep(250);
        input = findInput();
        if (!input || inputText(input) !== prompt.trim()) return true;
      }
      status(`${label}: Flow belum menerima prompt, coba lagi (${attempt})…`);
      await sleep(2000);
    }
    return false;
  }

  // ---- Atur Flow: mode langsung (bukan Agen), Gambar, rasio, jumlah output per prompt ----
  const radios = (root) => [...root.querySelectorAll('button[role=radio]')].filter(visible);
  const radioText = (b) => (b.innerText || '').replace(/\s+/g, ' ').trim();
  const openPane = () => [...document.querySelectorAll('.cdk-overlay-pane')].reverse().find((p) => radios(p).length);

  async function closePane(trig) {
    for (const act of [
      () => document.querySelector('.cdk-overlay-backdrop')?.click(),
      () => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true })),
      () => trig.click(),
    ]) {
      if (!openPane()) return;
      act();
      await sleep(400);
    }
  }

  async function configure({ ratio = '16:9', count = 1 }) {
    const done = [];
    // Mode Agen = AI chat yang memilih sendiri model, rasio & jumlah gambar → harus mati.
    // Di proyek baru panel Agen terbuka di kanan; sakelar Agen & tombol setelan baru muncul setelah panel ditutup.
    const findTrig = () => [...document.querySelectorAll('button.settings-trigger-button')].find(visible)
      || [...document.querySelectorAll('button')].filter(visible).find((b) => /\bx[1-4]\b/.test(b.innerText || '') && /setelan|settings/i.test(b.getAttribute('aria-label') || ''));
    const agentOn = () => [...document.querySelectorAll('button[aria-pressed="true"]')].filter(visible)
      .find((b) => b.matches('.agent-mode-chip') || /\b(agen|agent)\b/i.test(b.getAttribute('aria-label') || ''));
    // Tombolnya berlabel "Tutup" saja, jadi dikenali dari ikon right_panel_close (hanya di separuh kanan layar).
    const hideBtn = () => [...document.querySelectorAll('button, [role=button]')].filter(visible).filter((b) => b.getBoundingClientRect().left > innerWidth * 0.5)
      .find((b) => /right_panel_close|hide|sembunyi|collapse|ciutkan|minimi[sz]e|close panel|tutup panel/i.test(`${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${(b.innerText || '').slice(0, 40)}`));
    let trig = null;
    for (let k = 0; k < 8; k++) {
      const hb = hideBtn();
      const ag = hb ? null : agentOn();
      if (hb) { hb.click(); done.push('panel Agen disembunyikan'); }
      else if (ag) { ag.click(); done.push('mode Agen dimatikan'); }
      else { trig = findTrig(); if (trig) break; }
      await sleep(1000);
    }
    if (!trig) {
      const rb = [...document.querySelectorAll('button, [role=button]')].filter(visible).filter((b) => b.getBoundingClientRect().left > innerWidth * 0.5)
        .map((b) => `${b.getAttribute('aria-label') || b.getAttribute('title') || (b.innerText || '').trim().slice(0, 20) || '?'}`).slice(0, 12).join(' | ');
      return { ok: false, error: `Tombol setelan pembuatan di Flow tidak ditemukan (panel Agen belum tersembunyi?). Tombol di kanan layar: ${rb}` };
    }

    trig.click();
    await sleep(700);
    let pane = openPane();
    if (!pane) return { ok: false, error: 'Panel setelan Flow tidak terbuka.' };
    const pick = async (match, what) => {
      pane = openPane() || pane;
      const b = radios(pane).find((x) => match(radioText(x)));
      if (!b) return false;
      if (b.getAttribute('aria-checked') !== 'true') {
        b.click();
        await sleep(500);
        done.push(what);
      }
      return true;
    };
    const okImg = await pick((t) => /(^|\s)image(\s|$)/.test(t) || /^(image\s+)?(gambar|image)$/i.test(t), 'mode Gambar');
    let okRatio = await pick((t) => t.split(' ').includes(ratio), `rasio ${ratio}`);
    if (!okRatio) { // UI baru: rasio ada di menu turun
      const inMenu = () => [...document.querySelectorAll('.cdk-overlay-container [role=menuitemradio], .cdk-overlay-container [role=menuitem], .cdk-overlay-container [role=option]')]
        .filter(visible).find((b) => radioText(b).split(' ').includes(ratio));
      const dd = [...pane.querySelectorAll('button')].filter(visible).find((b) => /rasio|ratio/i.test(b.getAttribute('aria-label') || ''));
      if (dd && radioText(dd).split(' ').includes(ratio)) okRatio = true;
      else if (dd) {
        dd.click();
        await sleep(600);
        const it = inMenu();
        if (it) { it.click(); await sleep(600); done.push(`rasio ${ratio}`); okRatio = true; }
      }
    }
    const okCount = await pick((t) => t === `x${count}`, `x${count} per prompt`);
    // Model: Nano Banana 2.1 dulu, cadangan 2 Lite. Nano Banana 3 punya kuota harian kecil.
    let model = '';
    for (const name of ['2.1', '2 lite']) {
      const want = (t) => { const x = t.toLowerCase(); return x.includes('nano banana') && (name === '2.1' ? /2\.1/.test(x) : /2\s*lite/.test(x)); };
      pane = openPane() || pane;
      let el = [...pane.querySelectorAll('button, [role=radio], [role=option], [role=menuitem], [role=menuitemradio]')].filter(visible).find((b) => want(radioText(b)));
      if (!el) { // model mungkin ada di dropdown: buka pemilih model dulu
        const dd = [...pane.querySelectorAll('button, [role=combobox]')].filter(visible)
          .find((b) => /nano banana/i.test(radioText(b)) || /model/i.test(b.getAttribute('aria-label') || ''));
        if (dd) {
          dd.click();
          await sleep(600);
          el = [...document.querySelectorAll('.cdk-overlay-container button, .cdk-overlay-container [role=option], .cdk-overlay-container [role=menuitem], .cdk-overlay-container [role=menuitemradio], .cdk-overlay-container [role=radio]')].filter(visible).find((b) => want(radioText(b)));
        }
      }
      if (el) {
        if (el.getAttribute('aria-checked') !== 'true') { el.click(); await sleep(600); done.push(`model Nano Banana ${name === '2.1' ? '2.1' : '2 Lite'}`); }
        model = name;
        break;
      }
    }
    await closePane(trig);
    if (!model) return { ok: false, error: 'Model Nano Banana 2.1 / 2 Lite tidak ditemukan di setelan Flow. Pilih manual (Nano Banana 3 kuotanya kecil).' };

    const label = (trig.innerText || '').replace(/\s+/g, ' ');
    const ok = okImg && okRatio && okCount && !agentOn() && label.includes(`x${count}`);
    status(ok ? `Flow diatur: gambar ${okRatio ? ratio : ''} x${count}` : 'gagal mengatur Flow otomatis');
    return ok ? { ok, changed: done, label } : { ok, error: `Tidak bisa mengatur Flow otomatis (${label || '?'}). Atur manual: Gambar, ${ratio}, x${count}.` };
  }

  function currentImages() {
    return [...document.querySelectorAll('img')].filter(
      (img) => img.complete && img.naturalWidth >= 256 && img.naturalHeight >= 256 && img.src && !img.src.startsWith('data:image/svg'),
    );
  }

  function markAllSeen() {
    currentImages().forEach((img) => seen.add(img.currentSrc || img.src));
  }

  async function toDataUrl(img) {
    const src = img.currentSrc || img.src;
    if (src.startsWith('data:')) return src;
    // Gambar resolusi penuh ada di domain lain (flow-content.google) yang menolak fetch ber-cookie
    // dan membuat canvas "tainted" → untuk domain lain ambil tanpa cookie.
    const sameOrigin = (() => { try { return new URL(src, location.href).origin === location.origin; } catch { return false; } })();
    for (const credentials of sameOrigin ? ['include', 'omit'] : ['omit', 'include']) {
      try {
        const res = await fetch(src, { credentials });
        if (!res.ok) continue;
        const blob = await res.blob();
        if (blob.type.startsWith('image/')) {
          return await new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(fr.result);
            fr.onerror = reject;
            fr.readAsDataURL(blob);
          });
        }
      } catch {}
    }
    try {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      return c.toDataURL('image/jpeg', 0.92);
    } catch {}
    return null; // side panel akan coba ambil dari URL langsung
  }

  // ---- Badge status kecil di pojok halaman ----
  let badge;
  function status(text) {
    if (!badge) {
      badge = document.createElement('div');
      badge.style.cssText = 'position:fixed;z-index:2147483647;bottom:16px;left:16px;padding:10px 14px;border-radius:12px;background:#111;color:#fff;font:600 13px system-ui;box-shadow:0 6px 24px rgba(0,0,0,.35);border:1px solid #333;max-width:360px;pointer-events:none';
      document.body.appendChild(badge);
    }
    badge.textContent = `🎬 Klipin — ${text}`;
    badge.style.display = text ? 'block' : 'none';
  }

  // ---- Beberapa prompt sekaligus ----
  // Flow menampilkan tiap prompt sebagai .batch-container (teks prompt + gambarnya), terbaru di atas.
  // Gambar dicocokkan ke prompt lewat teks itu, jadi beberapa prompt bisa diproses bersamaan.
  const norm = (t) => (t || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const claimed = new Set(); // data-media-id yang sudah diberikan ke salah satu prompt
  const jobs = new Set();
  const mediaIds = () => new Set([...document.querySelectorAll('img[data-media-id]')].map((i) => i.dataset.mediaId));

  function scanBatches() {
    const open = [...jobs].filter((j) => !j.done);
    const first = new Set(); // per job hanya batch cocok yang paling baru (paling atas) yang dipakai
    for (const b of document.querySelectorAll('.batch-container')) {
      const t = norm([...b.querySelectorAll('span.text-part')].map((x) => x.textContent).join(' '));
      if (t.length < 20) continue;
      for (const j of open) {
        if (j.done || first.has(j) || !(j.want === t || j.want.includes(t) || t.includes(j.want))) continue;
        const imgs = [...b.querySelectorAll('img[data-media-id]')].filter((i) => i.complete && i.naturalWidth >= 256
          && !claimed.has(i.dataset.mediaId) && !j.pre.has(i.dataset.mediaId));
        if (!imgs.length) {
          // Kotak "Gagal — Kami mendapati aktivitas yang tidak biasa": langsung gagal, jangan tunggu timeout
          if (/aktivitas yang tidak biasa|unusual activity/i.test(b.innerText || '')) {
            j.done = true;
            j.reject(Object.assign(new Error('Flow menolak: Kami mendapati aktivitas yang tidak biasa (kotak gambar gagal).'), { unusual: true }));
          }
          first.add(j);
          continue; // masih dibuat
        }
        first.add(j);
        imgs.forEach((i) => claimed.add(i.dataset.mediaId));
        j.done = true;
        j.resolve(imgs.slice(0, 4));
        break; // batch ini sudah dipakai
      }
    }
  }

  // Daftar Flow memakai virtual scroll: batch di luar layar dihapus dari halaman.
  // Gulir sebentar ke bawah supaya hasil prompt yang lebih lama ikut terbaca, lalu kembali ke atas.
  async function sweep() {
    const sc = document.querySelector('.batch-container')?.closest('.cdk-virtual-scrollable');
    if (!sc) return;
    const end = Math.min(sc.scrollHeight, sc.clientHeight * (1 + Math.ceil(jobs.size / 2)));
    for (let y = sc.clientHeight / 2; y <= end && [...jobs].some((j) => !j.done); y += sc.clientHeight / 2) {
      sc.scrollTop = y;
      await sleep(400);
      scanBatches();
    }
    sc.scrollTop = 0;
  }

  let polling = false;
  function findFlowErrorBanner() {
    const left = (document.body.innerText || '').match(/You have 0 images left on [^.(]*/i);
    if (left) return `Kuota model habis: ${left[0].trim()}`;
    const els = [...document.querySelectorAll('[role="alert"], .mat-mdc-snack-bar-label, .cdk-overlay-container [role="status"]')].filter(visible);
    for (const el of els) {
      const txt = (el.innerText || '').trim();
      if (/policy|violat|unsafe|blocked|credit|quota|limit|failed|gagal|diblokir|kebijakan/i.test(txt)) {
        return txt.slice(0, 200);
      }
    }
    return '';
  }

  async function poll() {
    if (polling) return;
    polling = true;
    try {
      for (let tick = 0; [...jobs].some((j) => !j.done); tick++) {
        await sleep(1000);
        scanBatches();
        const now = Date.now();
        const banner = findFlowErrorBanner();
        for (const j of jobs) {
          if (j.done) continue;
          if (/^Kuota model habis/.test(banner) && !j.quota0 && now - j.t0 > 3000) {
            j.done = true;
            j.reject(Object.assign(new Error(banner), { quota: true })); // jangan tunggu timeout 4 menit per scene
            continue;
          }
          if (banner && now - j.t0 > 3000 && /policy|violat|unsafe|blocked|diblokir|kebijakan/i.test(banner)) {
            j.done = true;
            j.reject(Object.assign(new Error(`Flow menolak prompt: ${banner}`), { policyError: true }));
          } else if (now - j.t0 > j.timeoutMs) {
            j.done = true;
            j.reject(new Error('Timeout: gambar tidak muncul di Flow.'));
          }
        }
        if (tick % 6 === 5 && [...jobs].some((j) => !j.done && now - j.t0 > 15000)) await sweep();
        const left = [...jobs].filter((j) => !j.done).length;
        if (left) status(`menunggu ${left} gambar…`);
      }
    } finally {
      polling = false;
    }
  }

  const batchOf = (want) => [...document.querySelectorAll('.batch-container')].some((b) => {
    const t = norm([...b.querySelectorAll('span.text-part')].map((x) => x.textContent).join(' '));
    return t.length >= 20 && (want === t || want.includes(t) || t.includes(want));
  });

  async function generate(msg) {
    const { prompt, label, timeoutMs = 240000 } = msg;
    if (!projectReady()) throw new Error('Kolom prompt Flow tidak ditemukan. Buka sebuah project di Flow dulu.');
    const quota0 = /^Kuota model habis/.test(findFlowErrorBanner()); // pesan lama di layar tidak dihitung
    const job = { want: norm(prompt), pre: mediaIds(), t0: 0, timeoutMs, quota0 };
    const done = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
    // Ketik & kirim satu per satu. Project yang baru dibuka tampil sebagai grid tanpa teks prompt;
    // tampilan per-prompt (.batch-container) baru muncul setelah prompt dikirim, jadi jalurnya
    // dipilih SESUDAH kirim: ada batch untuk prompt ini → paralel, tidak ada → cara lama (tetap antre).
    const legacy = await exclusive(async () => {
      status(`${label}: mengetik prompt…`);
      markAllSeen();
      if (!(await submitPrompt(prompt, label))) {
        throw new Error(`Prompt tidak terkirim ke Flow (tombol kirim tidak merespons — kredit habis atau Flow masih sibuk?). Keadaan: ${submitDiag()}`);
      }
      for (let i = 0; i < 8; i++) {
        await sleep(500);
        if (batchOf(job.want)) return null;
      }
      return waitFresh({ ...msg, quota0 });
    });
    if (legacy) return legacy;
    job.t0 = Date.now();
    jobs.add(job);
    poll();
    try {
      const imgs = await done;
      await sleep(600); // gambar resolusi penuh termuat
      const images = [];
      for (const img of imgs) {
        seen.add(img.currentSrc || img.src);
        images.push({ image: await toDataUrl(img), url: img.currentSrc || img.src });
      }
      status(`${label}: selesai ✓`);
      return { ...images[0], images };
    } finally {
      jobs.delete(job);
    }
  }

  // Cara lama (satu per satu): gambar baru = gambar yang belum pernah terlihat di halaman.
  async function waitFresh({ label, count = 1, timeoutMs = 180000, quota0 = false }) {
    status(`${label}: menunggu gambar…`);

    const t0 = Date.now();
    let found = null;
    while (Date.now() - t0 < timeoutMs) {
      await sleep(1000);
      const banner = findFlowErrorBanner();
      if (!quota0 && /^Kuota model habis/.test(banner)) throw Object.assign(new Error(banner), { quota: true });
      if (banner && Date.now() - t0 > 3000 && /policy|violat|unsafe|blocked|diblokir|kebijakan/i.test(banner)) {
        throw Object.assign(new Error(`Flow menolak prompt: ${banner}`), { policyError: true });
      }
      const fresh = currentImages().filter((img) => !seen.has(img.currentSrc || img.src));
      if (fresh.length) {
        found = fresh.sort((a, b) => b.naturalWidth - a.naturalWidth)[0];
        break;
      }
    }
    if (!found) throw new Error('Timeout: gambar tidak muncul di Flow.');

    // Kalau Flow tetap membuat 2–4 gambar, kumpulkan semuanya (pilihan ⇄ di side panel) dan
    // tunggu sampai jumlahnya stabil, supaya gambar yang datang belakangan tidak dikira hasil
    // scene berikutnya. Dengan x1 cukup jeda singkat.
    const freshImgs = () => currentImages().filter((img) => !seen.has(img.currentSrc || img.src));
    let last = freshImgs().length, stable = 0;
    while (stable < (count > 1 ? 5 : 2) && Date.now() - t0 < timeoutMs) {
      await sleep(1000);
      const n = freshImgs().length;
      stable = n === last ? stable + 1 : 0;
      last = n;
    }
    await sleep(count > 1 ? 1200 : 600); // beri waktu gambar resolusi penuh termuat
    const outs = [found, ...freshImgs().filter((img) => img !== found)].slice(0, 4);
    const images = [];
    for (const img of outs) {
      const dataUrl = await toDataUrl(img);
      images.push({ image: dataUrl, url: img.currentSrc || img.src });
    }
    // tunggu Flow selesai menulis respons (tombol kirim tidak dalam mode stop/sibuk)
    for (let i = 0; i < 20; i++) {
      const inp = findInput();
      const busyBtn = [...document.querySelectorAll('button')].filter(visible)
        .some((b) => /stop|hentikan/i.test(`${b.getAttribute('aria-label') || ''} ${b.innerText || ''}`));
      if (inp && !inp.disabled && !busyBtn) break;
      await sleep(1000);
    }
    markAllSeen();
    status(`${label}: selesai ✓ (${images.length} gambar)`);
    return { ...images[0], images };
  }

  function isLoginOrGate() {
    if (/accounts\.google\.com/i.test(location.hostname)) return true;
    return [...document.querySelectorAll('button, a')].filter(visible)
      .some((el) => /^(sign in|masuk|log in|login)\b/i.test((el.innerText || '').trim()));
  }

  function findNewProjectButton() {
    const btns = [...document.querySelectorAll('button, a[role="button"]')].filter(visible);
    const score = (b) => {
      const txt = (b.innerText || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const label = (b.getAttribute('aria-label') || '').toLowerCase();
      const all = `${txt} ${label}`;
      if (/sign out|keluar|help|bantuan|feedback|masukan|settings|setelan/.test(all)) return -10;
      if (/new project|pro(ject|yek) baru|create project|buat pro(ject|yek)/.test(all)) return 10;
      if (/create with flow|mulai membuat|get started/.test(all)) return 6;
      if (/\badd\b|\bplus\b|\+\s*(new|baru)?/.test(all) && txt.length < 24) return 4;
      return 0;
    };
    const ranked = btns.map((b) => [score(b), b]).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0]);
    return ranked[0]?.[1] || null;
  }

  async function ensureNewProject() {
    if (projectReady()) return { ok: true, alreadyInProject: true, url: location.href };
    if (isLoginOrGate()) {
      return { ok: false, needsLogin: true, error: 'Belum login ke Google Flow — silakan login dulu di tab Flow.' };
    }
    status('membuka project baru di Flow…');
    for (let attempt = 1; attempt <= 6; attempt++) {
      if (projectReady()) return { ok: true, url: location.href };
      const btn = findNewProjectButton();
      if (btn) {
        await clickReal(btn, attempt);
        for (let i = 0; i < 30; i++) {
          await sleep(500);
          if (projectReady()) {
            status('project baru siap ✓');
            return { ok: true, url: location.href };
          }
          if (isLoginOrGate()) {
            return { ok: false, needsLogin: true, error: 'Perlu login Google di tab Flow.' };
          }
        }
      }
      await sleep(1000);
    }
    return { ok: false, error: 'Tombol "Proyek baru / New project" tidak ditemukan di Flow.' };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'TUYUL_PING') {
      sendResponse({ ok: true, hasInput: projectReady(), needsLogin: isLoginOrGate(), url: location.href });
      return false;
    }
    if (msg?.type === 'TUYUL_FLOW_NEW_PROJECT') {
      ensureNewProject().then(sendResponse, (e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }
    if (msg?.type === 'TUYUL_FLOW_CONFIGURE') {
      if (active) { sendResponse({ ok: false, error: 'Flow sedang memproses prompt.' }); return false; }
      configuring = true;
      configure(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: e.message })).finally(() => { configuring = false; });
      return true;
    }
    if (msg?.type === 'TUYUL_STATUS') {
      status(msg.text || '');
      return false;
    }
    if (msg?.type === 'TUYUL_FLOW_GENERATE') {
      if (active >= MAX_ACTIVE || configuring) { sendResponse({ ok: false, error: 'Flow sedang memproses prompt lain.' }); return false; }
      active++;
      // active dikurangi SEBELUM membalas, supaya prompt berikutnya tidak tertolak
      generate(msg)
        .then((r) => { active--; sendResponse({ ok: true, ...r }); })
        .catch((e) => { active--; status(`gagal — ${e.message}`); sendResponse({ ok: false, error: e.message, policyError: !!e.policyError, unusual: !!e.unusual, quota: !!e.quota }); });
      return true; // respons async
    }
    return false;
  });
})();
