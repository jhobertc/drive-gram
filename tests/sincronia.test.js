// Índice entre aparelhos: um índice antigo no canal não pode desfazer o que outro aparelho enviou,
// e a recuperação devolve ao índice arquivos que ficaram só no canal.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { TelegramStorage } = require('../app_src/src/telegram');
const { Engine } = require('../app_src/src/engine');
const { IndexStore } = require('../app_src/src/index-store');

function tgCom(msgs) {
  const st = new TelegramStorage({ apiId: 1, apiHash: 'x', session: '' });
  st.peer = {};
  st.client = {
    getMessages: async () => msgs.map((m) => ({ id: m.id, media: { document: { attributes: [{ fileName: 'drivegram-indice.json' }] } } })),
    downloadMedia: async (m) => Buffer.from(JSON.stringify({ rev: msgs.find((x) => x.id === m.id).rev, nodes: [] })),
  };
  return st;
}

test('índice antigo no canal (busca do Telegram atrasada) não é tratado como novo', async () => {
  const st = tgCom([{ id: 100, rev: 417 }, { id: 90, rev: 410 }]); // a 120 (conhecida) ainda não aparece na busca
  assert.deepStrictEqual(await st.findLatestIndex(120), { msgId: 120, igual: true });
  assert.deepStrictEqual(await st.findLatestIndex(100), { msgId: 100, igual: true });
  const novo = await st.findLatestIndex(80);
  assert.strictEqual(novo.msgId, 100); assert.strictEqual(novo.data.rev, 417);
  assert.strictEqual((await st.findLatestIndex(null)).msgId, 100);
});

test('recuperação: devolve ao índice só o que está no canal e sumiu (inteiro, em partes), sem duplicar nem pegar temporário/Lixeira', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-rec-'));
  const index = new IndexStore(path.join(dir, 'i.json'));
  index.mkdirp('/Fotos', true);
  index.putFile('/Fotos/ja.jpg', { size: 5, parts: [{ msgId: 1, size: 5 }] });
  index.putFile('/Fotos/sumiu.mp4', { size: 9, parts: [{ msgId: 77, size: 9 }] }); // outro arquivo ocupando o nome
  index.meta.lixeira = [{ id: 'x', nodes: [{ path: '/lixo.txt', type: 'file', size: 3, parts: [{ msgId: 4, size: 3 }] }] }];
  const m = (id, legenda, size, name = 'a') => ({ msg: { id, message: legenda, date: 1700000000 }, info: { name, size } });
  const canal = [
    m(1, '📁 /Fotos/ja.jpg', 5),                       // já no índice
    m(2, '📁 /Fotos/sumiu.mp4', 10),                   // sumiu; nome ocupado -> "sumiu (2).mp4"
    m(3, '📁 /Videos/novo/filme.mkv', 20),             // sumiu; pasta nem existe
    m(4, '📁 /lixo.txt', 3),                           // está na Lixeira
    m(5, '📁 /tmp.part', 8),                           // temporário
    m(6, '📁 /grande.zip (parte 1/2)', 100), m(7, '📁 /grande.zip (parte 2/2)', 50), // em partes, completo
    m(8, '📁 /meio.zip (parte 1/2)', 100),             // em partes, incompleto
    m(9, 'sem legenda', 1),
    m(10, '', 1, 'drivegram-indice.json'),
  ];
  const fake = { index, log() {}, tg: { async *varrerCanal() { for (const x of canal) yield x; } } };
  const n = await Engine.prototype._recuperarDoCanal.call(fake);
  assert.strictEqual(n, 3);
  assert.deepStrictEqual(index.get('/Fotos/sumiu (2).mp4').parts, [{ msgId: 2, size: 10 }]);
  assert.strictEqual(index.get('/Fotos/sumiu.mp4').parts[0].msgId, 77, 'não sobrescreve');
  assert.strictEqual(index.get('/Videos/novo/filme.mkv').size, 20);
  assert.deepStrictEqual(index.get('/grande.zip').parts.map((p) => p.msgId), [6, 7]);
  assert.strictEqual(index.get('/grande.zip').size, 150);
  for (const p of ['/lixo.txt', '/tmp.part', '/meio.zip']) assert.ok(!index.get(p), p);
  assert.strictEqual(await Engine.prototype._recuperarDoCanal.call(fake), 0, 'rodar de novo não duplica');
});

test('índice novo que a busca do Telegram ainda não mostra é achado nas mensagens recentes', async () => {
  const st = new TelegramStorage({ apiId: 1, apiHash: 'x', session: '' });
  st.peer = {};
  const doc = (id) => ({ id, media: { document: { attributes: [{ fileName: 'drivegram-indice.json' }] } } });
  st.client = {
    getMessages: async (_p, o) => (o.search ? [doc(10)] : [{ id: 13, media: null }, doc(12)]),
    downloadMedia: async (m) => Buffer.from(JSON.stringify({ rev: m.id, nodes: [] })),
  };
  const r = await st.findLatestIndex(10);
  assert.strictEqual(r.msgId, 12);
  assert.strictEqual(r.data.rev, 12);
});

test('índice desatualizado de outro aparelho que tira arquivos dispara a recuperação do canal', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-apl-'));
  const index = new IndexStore(path.join(dir, 'i.json'));
  index.putFile('/a.mp4', { size: 5, parts: [{ msgId: 1, size: 5 }] });
  index.putFile('/b.mp4', { size: 5, parts: [{ msgId: 2, size: 5 }] });
  const base = index.toJSON();
  let recuperou = 0;
  const fake = {
    index, config: {}, saveConfig() {}, log() {}, _emit() {},
    _lerBase: () => base, _gravarBase() {},
    _serial: (fn) => Promise.resolve().then(fn),
    _recuperarDoCanal: async () => { recuperou++; return 0; },
  };
  const remoto = { msgId: 9, data: { ...base, nodes: base.nodes.filter((n) => n.path !== '/b.mp4') } };
  Engine.prototype._aplicarRemoto.call(fake, remoto);
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(!index.get('/b.mp4'));
  assert.strictEqual(recuperou, 1);
  Engine.prototype._aplicarRemoto.call(fake, { msgId: 10, data: index.toJSON() }); // sem perda: não varre o canal
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(recuperou, 1);
});
