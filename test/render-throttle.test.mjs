import test from 'node:test';
import assert from 'node:assert/strict';

// Meniru panel Klipin yang lama di latar belakang: Chrome hanya menjalankan setTimeout sekali per menit.
// Jam dipercepat 200x, jadi "1 menit" = 300 ms. Encoder-nya sehat dan menahan 4 frame pertama seperti encoder asli.
const SPEED = 200;
const realTimeout = globalThis.setTimeout;
const realNow = performance.now.bind(performance);

function fakeBrowser({ dead = false } = {}) {
  performance.now = () => realNow() * SPEED;
  globalThis.setTimeout = (fn, ms = 0) => {
    const due = realNow() + ms / SPEED;
    return realTimeout(fn, Math.ceil(due / 300) * 300 - realNow());
  };
  const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => {}), set: () => true });
  globalThis.OffscreenCanvas = class { getContext() { return ctx; } };
  globalThis.createImageBitmap = async () => ({ width: 720, height: 1280, close() {} });
  globalThis.EncodedVideoChunk = class { constructor(o) { Object.assign(this, o); } copyTo(b) { b.fill(1); } };
  globalThis.VideoFrame = class { constructor(_, o) { Object.assign(this, o); } close() {} };
  globalThis.VideoEncoder = class extends EventTarget {
    static async isConfigSupported() { return { supported: true }; }
    constructor({ output }) { super(); this.output = output; this.q = []; this.held = []; this.state = 'configured'; }
    configure() {}
    get encodeQueueSize() { return this.q.length; }
    emit(f) {
      this.output(new EncodedVideoChunk({ type: f.key ? 'key' : 'delta', timestamp: f.timestamp, duration: f.duration, byteLength: 4 }),
        { decoderConfig: { codec: 'avc1.640028', codedWidth: 720, codedHeight: 1280, description: new Uint8Array(8) } });
    }
    encode(f, { keyFrame }) {
      this.q.push(Object.assign(f, { key: keyFrame }));
      if (dead) return;
      setImmediate(() => {
        this.held.push(this.q.shift());
        if (this.held.length > 4) this.emit(this.held.shift());
        this.dispatchEvent(new Event('dequeue'));
      });
    }
    async flush() {
      if (dead) return new Promise(() => {});
      while (this.q.length) await new Promise((r) => setImmediate(r));
      this.held.splice(0).forEach((f) => this.emit(f));
    }
    close() { this.state = 'closed'; }
  };
}

const job = () => ({
  scenes: [{ i: 1, image: 'data:image/png;base64,AA==', start: 0, end: 2, text: 'uji' }],
  audio: null, ratio: '9:16', res: 720, fps: 24, subtitles: false,
});

const { renderMp4 } = await import('../js/render.js');
test.afterEach(() => { performance.now = realNow; globalThis.setTimeout = realTimeout; });

test('render tetap selesai saat timer panel dilambatkan Chrome di latar belakang', async () => {
  fakeBrowser();
  const out = await renderMp4(job());
  assert.equal(out.encoder, 'hardware');
  assert.ok(out.blob.size > 0);
});

test('encoder yang benar-benar mati tetap dilaporkan macet', async () => {
  fakeBrowser({ dead: true });
  await assert.rejects(renderMp4(job()), /Proses render macet/);
});
