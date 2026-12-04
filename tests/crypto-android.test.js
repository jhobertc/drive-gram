// O AES-CTR rápido do Android tem de dar exatamente o mesmo resultado do crypto nativo, em qualquer fatiamento.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const path = require('path');
const nativo = require('crypto');
const TG = path.join(__dirname, '../app_src/node_modules');
const orig = Module._resolveFilename;
Module._resolveFilename = function (req, ...r) { if (req.startsWith('telegram/') || req === '@cryptography/aes') return orig.call(this, path.join(TG, req), ...r); return orig.call(this, req, ...r); };
const rapido = require('../android/web/shim-crypto.js');
Module._resolveFilename = orig;

test('CTR rápido = CTR nativo (pedaços de tamanhos variados, contador passando de 0xff..)', () => {
  for (const iv of [nativo.randomBytes(16), Buffer.from('00000000000000000000fffffffffffe', 'hex')]) {
    const key = nativo.randomBytes(32);
    const dados = nativo.randomBytes(70000);
    const a = nativo.createCipheriv('aes-256-ctr', key, iv);
    const b = rapido.createCipheriv('aes-256-ctr', key, iv);
    let o = 0;
    for (const t of [1, 15, 16, 17, 3, 64, 1000, 5, 32768, 100]) {
      const p = dados.subarray(o, o + t); o += t;
      assert.ok(Buffer.from(b.update(p)).equals(a.update(p)), `fatia ${t}`);
    }
    assert.ok(Buffer.from(b.update(dados.subarray(o))).equals(a.update(dados.subarray(o))));
  }
});
