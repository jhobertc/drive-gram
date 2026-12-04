// Distribuição dos pedaços entre Web Workers (Android), com um Worker falso.
const test = require('node:test');
const assert = require('node:assert');
const { PoolEnvio, TRABALHADORES } = require('../android/web/envio-pool');

function ambiente({ falhaCarregar = false } = {}) {
  const criados = [];
  global.Worker = class {
    constructor(url) { this.url = url; this.msgs = []; this.mortos = false; criados.push(this); if (falhaCarregar) setTimeout(() => this.onerror({ message: 'não carregou', preventDefault() {} })); }
    postMessage(m, tr) {
      this.msgs.push(m);
      if (m.tipo !== 'parte' || falhaCarregar) return;
      assert.ok(tr && tr[0] === m.bytes, 'bytes transferidos, sem cópia');
      setTimeout(() => this.onmessage({ data: m.parte === 3 ? { id: m.id, erro: 'x', errorMessage: 'FLOOD_WAIT_2', seconds: 2 } : { id: m.id } }), 1);
    }
    terminate() { this.mortos = true; }
  };
  const tg = { client: { session: { dcId: 4, getAuthKey: () => ({ getKey: () => Buffer.alloc(256, 9) }) }, getDC: async () => ({ ipAddress: 'vesta-1.web.telegram.org', port: 443 }) } };
  return { pool: new PoolEnvio(tg), criados };
}

test('cada conexão vai para um worker fixo; erro do Telegram volta com errorMessage/seconds', async () => {
  const { pool, criados } = ambiente();
  const r = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => pool.mandar({ fileId: 77n, filePart: i, fileTotalParts: 9, bytes: Buffer.alloc(10, i) }, i).then(() => 'ok', (e) => e)));
  assert.equal(criados.length, TRABALHADORES);
  const e = r[3];
  assert.equal(e.errorMessage, 'FLOOD_WAIT_2'); assert.equal(e.seconds, 2);
  assert.equal(r.filter((x) => x === 'ok').length, 8);
  const m8 = criados[8 % TRABALHADORES].msgs.find((m) => m.parte === 8);
  assert.equal(m8.slot, Math.floor(8 / TRABALHADORES)); assert.equal(m8.fileId, '77'); assert.equal(m8.total, 9);
  assert.equal(criados[0].msgs[0].tipo, 'config'); assert.equal(criados[0].msgs[0].ip, 'vesta-1.web.telegram.org');
  pool.fechar();
  assert.ok(criados.every((w) => w.mortos));
});

test('worker que não carrega: marca quebrado (motor volta para a thread da tela) e falha o pedaço', async () => {
  const { pool } = ambiente({ falhaCarregar: true });
  let aviso = null; pool.aoQuebrar = (m) => { aviso = m; };
  await assert.rejects(pool.mandar({ fileId: 1n, filePart: 0, fileTotalParts: 1, bytes: Buffer.alloc(4) }, 0));
  assert.ok(pool.quebrado); assert.equal(aviso, 'não carregou');
});
