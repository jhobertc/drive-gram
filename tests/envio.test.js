'use strict';
// Envio em pedaços (telegram.js _subir) com um cliente falso, sem rede. Rodar: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { TelegramStorage } = require('../app_src/src/telegram');

const KB = 1024, MB = 1024 * KB;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-envio-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

function arquivo(tam) {
  const p = path.join(dir, `a-${tam}-${crypto.randomBytes(3).toString('hex')}`);
  const buf = crypto.randomBytes(tam);
  fs.writeFileSync(p, buf);
  return { p, buf };
}

/** Cliente falso: guarda cada pedaço recebido, conta quantos estão em voo e falha quando mandado. */
function falso(falhas = {}) {
  const st = new TelegramStorage({ apiId: 1, apiHash: 'x', session: '' });
  const r = { st, pedacos: new Map(), tipos: new Set(), totais: new Set(), emVoo: 0, maxVoo: 0, tentativas: new Map(), conexoes: [], porConexao: new Map() };
  st.client = {
    session: { dcId: 1 },
    _createExportedSender: () => { const s = { id: r.conexoes.length, userDisconnected: false, disconnect() { this.userDisconnected = true; }, connect: async () => (r.travaConexao ? new Promise(() => {}) : true) }; r.conexoes.push(s); return s; },
    getDC: async () => ({ ipAddress: 'x', port: 443 }),
    _connection: function () {},
    _sender: { id: 'principal', userDisconnected: false, disconnect() { throw new Error('não pode derrubar a principal'); } },
    disconnect: async () => {},
    invokeWithSender: async (req, s) => {
      if (s.userDisconnected) throw new Error('Cannot send requests while disconnected. Please reconnect.');
      r.porConexao.set(s.id, (r.porConexao.get(s.id) || 0) + 1);
      r.emVoo++; r.maxVoo = Math.max(r.maxVoo, r.emVoo);
      try {
        await new Promise((ok) => setTimeout(ok, Math.random() * 3));
        const n = (r.tentativas.get(req.filePart) || 0) + 1;
        r.tentativas.set(req.filePart, n);
        const f = falhas[req.filePart];
        if (f && n <= f.vezes) throw f.erro();
        r.tipos.add(req.className);
        if (req.fileTotalParts !== undefined) r.totais.add(req.fileTotalParts);
        r.pedacos.set(req.filePart, Buffer.from(req.bytes));
        r.recebidos = (r.recebidos || 0) + 1;
        if (r.depois) r.depois();
        return true;
      } finally { r.emVoo--; }
    },
  };
  return r;
}

for (const tam of [1, 512 * KB, 512 * KB + 1, 10 * MB, 10 * MB + 1, 25 * MB + 123]) {
  test(`arquivo de ${tam} bytes chega inteiro e na ordem`, async () => {
    const { p, buf } = arquivo(tam);
    const r = falso();
    const prog = [];
    const f = await r.st._subir(p, tam, 'nome.bin', (x) => prog.push(x));
    const total = Math.ceil(tam / (512 * KB));
    const grande = tam > 10 * MB;
    assert.strictEqual(f.className, grande ? 'InputFileBig' : 'InputFile');
    assert.strictEqual(f.parts, total);
    assert.strictEqual(f.name, 'nome.bin');
    assert.deepStrictEqual([...r.tipos], [grande ? 'upload.SaveBigFilePart' : 'upload.SaveFilePart']);
    if (grande) assert.deepStrictEqual([...r.totais], [total]);
    assert.strictEqual(r.pedacos.size, total);
    for (let i = 0; i < total - 1; i++) assert.strictEqual(r.pedacos.get(i).length, 512 * KB);
    assert.ok(Buffer.concat([...Array(total).keys()].map((i) => r.pedacos.get(i))).equals(buf));
    assert.ok(r.maxVoo <= 48);
    assert.strictEqual(prog.at(-1), 1);
    assert.ok(prog.every((x, i) => i === 0 || x >= prog[i - 1]));
  });
}

test('queda de rede e FLOOD_WAIT curto: tenta de novo e termina', async () => {
  const { p, buf } = arquivo(3 * MB);
  const rede = () => new Error('Not connected');
  const flood = () => Object.assign(new Error('FLOOD_WAIT_0'), { errorMessage: 'FLOOD_WAIT', seconds: 0.01 });
  const r = falso({ 0: { vezes: 1, erro: rede }, 3: { vezes: 2, erro: flood } });
  await r.st._subir(p, buf.length, 'x', null);
  assert.strictEqual(r.tentativas.get(0), 2);
  assert.strictEqual(r.tentativas.get(3), 3);
  assert.ok(Buffer.concat([...Array(6).keys()].map((i) => r.pedacos.get(i))).equals(buf));
});

test('erro definitivo do servidor: falha sem insistir e libera a janela', async () => {
  const { p } = arquivo(20 * MB);
  const ruim = () => Object.assign(new Error('FILE_PART_INVALID'), { errorMessage: 'FILE_PART_INVALID', code: 400 });
  const r = falso({ 5: { vezes: 99, erro: ruim } });
  await assert.rejects(r.st._subir(p, 20 * MB, 'x', null), /FILE_PART_INVALID/);
  assert.strictEqual(r.tentativas.get(5), 1);
  assert.ok(r.pedacos.size < 40, 'parou de mandar depois do erro');
  assert.strictEqual(r.st._vagasUp, 48);
  assert.strictEqual(r.st._esperaUp.length, 0);
});

test('vários envios ao mesmo tempo dividem a mesma janela e as mesmas 12 conexões', async () => {
  const r = falso();
  const arqs = [arquivo(12 * MB), arquivo(15 * MB), arquivo(4 * MB)];
  await Promise.all(arqs.map(({ p, buf }) => r.st._subir(p, buf.length, 'x', null)));
  assert.ok(r.maxVoo <= 48 && r.maxVoo >= 24, `em voo: ${r.maxVoo}`);
  assert.strictEqual(r.st._vagasUp, 48);
  assert.strictEqual(r.conexoes.length, 12);
  assert.strictEqual(r.porConexao.size, 12);
  clearTimeout(r.st._tFechaUp);
});

test('conexão caída é aberta de novo; desconectar para o envio na hora', async () => {
  const r = falso();
  const { p, buf } = arquivo(6 * MB);
  await r.st._subir(p, buf.length, 'x', null);
  r.conexoes[2].disconnect();
  await r.st._subir(p, buf.length, 'x', null);
  assert.strictEqual(r.conexoes.length, 13, 'só a conexão caída foi refeita');
  const grande = arquivo(30 * MB);
  const n0 = r.recebidos;
  r.depois = () => { if (r.recebidos === n0 + 3) r.st.disconnect(); }; // cai no meio do envio
  const t0 = Date.now();
  await assert.rejects(r.st._subir(grande.p, grande.buf.length, 'x', null));
  assert.ok(r.recebidos < n0 + 60, 'não terminou o envio');
  assert.ok(Date.now() - t0 < 900, 'não ficou tentando de novo');
  assert.ok(r.conexoes.every((s) => s.userDisconnected));
});

test('arquivo vazio é recusado', async () => {
  const { p } = arquivo(0);
  await assert.rejects(falso().st._subir(p, 0, 'x', null), /vazio/);
});

/** Arquivo grande sem gastar memória (conteúdo zerado). */
function esparso(tam) { const p = path.join(dir, `e-${tam}-${crypto.randomBytes(3).toString('hex')}`); fs.writeFileSync(p, ''); fs.truncateSync(p, tam); return p; }

test('conexões sobem sozinhas quando mais conexões dão mais velocidade (mínimo 12)', async () => {
  const r = falso();
  r.st._ajusteUpMs = 250;
  const inv = r.st.client.invokeWithSender;
  let voo = 0, maxVoo = 0;
  r.st.client.invokeWithSender = async (req, s) => { // latência fixa: velocidade cresce com a janela
    maxVoo = Math.max(maxVoo, ++voo);
    try { await new Promise((ok) => setTimeout(ok, 60)); return await inv(req, s); } finally { voo--; }
  };
  const p = esparso(200 * MB);
  await r.st._subir(p, 200 * MB, 'x', null);
  assert.ok(r.st._nUp > 12, `conexões: ${r.st._nUp}`);
  assert.ok(r.st._nUp <= 32);
  assert.ok(maxVoo > 48 && maxVoo <= r.st._nUp * 4, `em voo: ${maxVoo}`);
  r.st._fecharConexoesUp();
  assert.strictEqual(r.st._nUp, 12, 'volta ao mínimo ao fechar');
  assert.strictEqual(r.st._vagasUp, 48);
});

test('conexões param de subir quando a internet já está no limite', async () => {
  const r = falso();
  r.st._ajusteUpMs = 250;
  const inv = r.st.client.invokeWithSender;
  let voo = 0;
  r.st.client.invokeWithSender = async (req, s) => { voo++; try { await new Promise((ok) => setTimeout(ok, voo * 2)); return await inv(req, s); } finally { voo--; } }; // banda fixa
  const p = esparso(150 * MB);
  await r.st._subir(p, 150 * MB, 'x', null);
  assert.ok(r.st._nUp >= 12 && r.st._nUp <= 16, `conexões: ${r.st._nUp}`);
  r.st._fecharConexoesUp();
});

test('conexão de envio que não abre não trava: usa a principal e termina', async () => {
  const { p, buf } = arquivo(3 * MB);
  const r = falso();
  r.travaConexao = true;
  r.st._conexaoUpMs = 50;
  const f = await r.st._subir(p, buf.length, 'nome.bin');
  assert.equal(f.parts, 6);
  assert.deepEqual([...r.porConexao.keys()], ['principal']);
  assert.ok(Buffer.concat([...Array(6).keys()].map((i) => r.pedacos.get(i))).equals(buf));
  r.st._fecharConexoesUp(); // não derruba a principal (o falso lançaria)
  await new Promise((ok) => setTimeout(ok, 10));
});

test('conexões ainda abrindo (nenhum pedaço terminou na 1ª medição) não travam o número de conexões em 12', async () => {
  const r = falso();
  r.st._ajusteUpMs = 100;
  const inv = r.st.client.invokeWithSender;
  r.st.client.invokeWithSender = async (req, s) => { // 1ª resposta demora mais que várias medições
    await new Promise((ok) => setTimeout(ok, 350));
    return inv(req, s);
  };
  await r.st._subir(esparso(120 * MB), 120 * MB, 'x', null);
  assert.ok(r.st._nUp > 12, `conexões: ${r.st._nUp}`);
  r.st._fecharConexoesUp();
});
