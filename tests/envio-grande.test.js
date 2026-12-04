// Arquivo maior que uma parte: cada parte sobe assim que chega e é apagada; o disco nunca guarda mais que ~2 partes.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { Readable } = require('stream');
const { DriveServer } = require('../app_src/src/webdav');

const PARTE = 1000;

function montar({ falharNa = -1 } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-grande-'));
  const enviados = [], apagados = [];
  let maxNoDisco = 0, gravado = null;
  const srv = Object.create(DriveServer.prototype);
  Object.assign(srv, {
    _parte: PARTE, tmpDir, ganchos: {}, active: new Map(), onActivity: () => {}, log: () => {},
    index: { putFile: (p, n) => { gravado = { p, ...n }; return []; } },
    storage: {
      uploadFile: async (f, nome, legenda) => {
        maxNoDisco = Math.max(maxNoDisco, fs.readdirSync(tmpDir).length);
        await new Promise((r) => setTimeout(r, 5)); // envio mais lento que o recebimento
        if (enviados.length === falharNa) throw new Error('falhou');
        enviados.push({ nome, legenda, bytes: fs.readFileSync(f) });
        return { msgId: enviados.length };
      },
      deleteMessages: async (ids) => { apagados.push(...ids); },
    },
  });
  return { srv, tmpDir, enviados, apagados, get maxNoDisco() { return maxNoDisco; }, get gravado() { return gravado; } };
}

function pedido(dados) {
  const pedacos = [];
  for (let i = 0; i < dados.length; i += 300) pedacos.push(dados.subarray(i, i + 300));
  const req = Readable.from(pedacos, { objectMode: false });
  req.headers = { 'content-length': String(dados.length) };
  return req;
}

const resposta = () => ({ code: 0, writeHead(c) { this.code = c; }, end() {} });

test('arquivo grande sobe parte a parte e limpa o temporário', async () => {
  const t = montar();
  const dados = Buffer.from(Array.from({ length: 4500 }, (_, i) => i % 251));
  const res = resposta();
  await t.srv._putGrande(pedido(dados), res, '/v/filme.mp4', null, dados.length);
  assert.strictEqual(res.code, 201);
  assert.deepStrictEqual(t.enviados.map((x) => x.legenda), [1, 2, 3, 4, 5].map((i) => `📁 /v/filme.mp4 (parte ${i}/5)`));
  assert.deepStrictEqual(Buffer.concat(t.enviados.map((x) => x.bytes)), dados);
  assert.deepStrictEqual(t.gravado.parts.map((x) => x.size), [1000, 1000, 1000, 1000, 500]);
  assert.ok(t.maxNoDisco <= 3, `no disco ao mesmo tempo: ${t.maxNoDisco}`);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepStrictEqual(fs.readdirSync(t.tmpDir), []);
});

test('falha numa parte desfaz as que já subiram', async () => {
  const t = montar({ falharNa: 2 });
  const dados = Buffer.alloc(4500, 7);
  await assert.rejects(t.srv._putGrande(pedido(dados), resposta(), '/v/x.mp4', null, dados.length), /falhou/);
  assert.deepStrictEqual(t.apagados, [1, 2]);
  assert.strictEqual(t.gravado, null);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepStrictEqual(fs.readdirSync(t.tmpDir), []);
});

test('tamanho menor que o anunciado dá erro', async () => {
  const t = montar();
  const dados = Buffer.alloc(2500, 1);
  await assert.rejects(t.srv._putGrande(pedido(dados), resposta(), '/v/y.mp4', null, 3500), /Tamanho/);
  assert.strictEqual(t.gravado, null);
  assert.strictEqual(t.apagados.length, 3);
});
