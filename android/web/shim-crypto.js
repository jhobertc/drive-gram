'use strict';
// "crypto" do Android: o do GramJS para navegador, com um AES-CTR mais rápido.
// O CTR original cria vários buffers a cada 16 bytes; ele cifra todo o tráfego (camada ofuscada) e era ~70% do custo do envio.
const base = require('telegram/crypto/crypto.js');
const AES = require('@cryptography/aes').default;
const { getWords } = require('telegram/crypto/words');

class CTR {
  constructor(key, iv) {
    this.aes = new AES(getWords(key));
    const b = Uint8Array.from(iv);
    this.c = new Uint32Array(4); // contador de 128 bits, big-endian
    for (let k = 0; k < 4; k++) this.c[k] = ((b[4 * k] << 24) | (b[4 * k + 1] << 16) | (b[4 * k + 2] << 8) | b[4 * k + 3]) >>> 0;
    this.ks = new Uint8Array(16);
    this.pos = 16;
  }
  _bloco() {
    const w = this.aes.encrypt(this.c);
    const ks = this.ks;
    for (let k = 0; k < 4; k++) { const x = w[k]; ks[4 * k] = x >>> 24; ks[4 * k + 1] = (x >>> 16) & 255; ks[4 * k + 2] = (x >>> 8) & 255; ks[4 * k + 3] = x & 255; }
    for (let k = 3; k >= 0; k--) { this.c[k] = (this.c[k] + 1) >>> 0; if (this.c[k] !== 0) break; }
    this.pos = 0;
  }
  update(d) { return this.encrypt(d); }
  encrypt(d) {
    const out = Buffer.from(d);
    const n = out.length, ks = this.ks;
    let i = 0;
    while (i < n && this.pos < 16) out[i++] ^= ks[this.pos++];
    while (n - i >= 16) {
      this._bloco();
      for (let k = 0; k < 16; k++) out[i + k] ^= ks[k];
      i += 16; this.pos = 16;
    }
    if (i < n) { this._bloco(); while (i < n) out[i++] ^= ks[this.pos++]; }
    return out;
  }
}

const criar = (alg, key, iv) => { if (alg.includes('ECB')) throw new Error('Not supported'); return new CTR(key, iv); };
module.exports = { ...base, CTR, createCipheriv: criar, createDecipheriv: criar };
