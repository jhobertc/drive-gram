'use strict';
// Motor do Android (android/web/motor.js) com o fs falso do WebView e um Telegram falso, sem rede.
// Rodar: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');

// --- ambiente do WebView ---
const RAIZ = path.join(__dirname, '..');
const SHIM = path.join(RAIZ, 'android/web/shim-fs.js');
const dentro = (p) => p && (p.startsWith(path.join(RAIZ, 'app_src/src')) || p.startsWith(path.join(RAIZ, 'android/web')));
const resolver = Module._resolveFilename;
Module._resolveFilename = function (req, parent, ...r) {
  if (req === 'fs' && parent && dentro(parent.filename) && parent.filename !== SHIM) return SHIM;
  return resolver.call(this, req, parent, ...r);
};
const loja = new Map();
global.localStorage = {
  getItem: (k) => (loja.has(k) ? loja.get(k) : null), setItem: (k, v) => loja.set(k, String(v)), removeItem: (k) => loja.delete(k),
};
global.document = { hidden: false };
const K = Buffer.from('DriveGram-ApiKey');
global.__CHAVE__ = Buffer.from(Buffer.from(JSON.stringify({ apiId: '1', apiHash: 'x' })).map((x, i) => x ^ K[i % K.length])).toString('base64');
const saida = new Map();
let nSaida = 0;
global.Android = {
  mimeDe: () => 'application/octet-stream', manterAcordado() {},
  criar: () => { saida.set(++nSaida, []); return nSaida; },
  escrever: (id, b64) => { saida.get(id).push(Buffer.from(b64, 'base64')); return true; },
  concluir: (id) => `content://teste/${id}`, cancelar: (id) => saida.delete(id),
};

const { Motor } = require('../android/web/motor');
const { TelegramStorage } = require('../app_src/src/telegram');
const fsShim = require(SHIM);

/** Telegram falso: guarda o que foi enviado e serve de volta no download. */
function motorFalso() {
  const m = new Motor(() => {});
  const tg = new TelegramStorage({ apiId: 1, apiHash: 'x', session: '' });
  const arquivos = new Map(); // fileId -> Map(parte -> bytes)
  const msgs = new Map();     // msgId -> Buffer
  let proxMsg = 100;
  tg.client = {
    session: { dcId: 1 },
    _createExportedSender: () => ({ userDisconnected: false, disconnect() { this.userDisconnected = true; }, connect: async () => true }),
    getDC: async () => ({ ipAddress: 'x', port: 443 }),
    _connection: function () {},
    disconnect: async () => {},
    invokeWithSender: async (req) => {
      const k = String(req.fileId);
      if (!arquivos.has(k)) arquivos.set(k, new Map());
      arquivos.get(k).set(req.filePart, Buffer.from(req.bytes));
      return true;
    },
    sendFile: async (peer, { file }) => {
      const partes = arquivos.get(String(file.id));
      msgs.set(++proxMsg, Buffer.concat([...Array(file.parts).keys()].map((i) => partes.get(i))));
      return { id: proxMsg };
    },
  };
  tg.peer = {};
  tg._getChunk = async (part, off) => msgs.get(part.msgId).subarray(off, off + 1024 * 1024);
  let remoto = null;
  tg.findLatestIndex = async (conhecido) => (!remoto ? null : remoto.msgId === conhecido ? { msgId: remoto.msgId, igual: true } : remoto);
  tg.backupIndex = async (json) => { remoto = { msgId: ++proxMsg, data: JSON.parse(JSON.stringify(json)) }; return remoto.msgId; };
  tg.deleteMessages = async () => {};
  m.tg = tg;
  return { m, msgs, remoto: () => remoto, setRemoto: (r) => { remoto = r; } };
}

const blob = (n, nome) => { const b = crypto.randomBytes(n); return { buf: b, file: Object.assign(new Blob([b]), { name: nome, lastModified: 1700000000000 }) }; };

test('envia do celular e baixa de volta os mesmos bytes', async () => {
  const { m } = motorFalso();
  m.index.mkdir('/Fotos');
  const a = blob(3 * 1024 * 1024 + 77, 'foto.jpg');
  const b = blob(12 * 1024 * 1024 + 5, 'video.mp4'); // > 10 MB: SaveBigFilePart
  const r = await m.enviar([a.file, b.file], '/Fotos');
  assert.deepStrictEqual(r, { ok: 2, erros: [] });
  const n = m.index.get('/Fotos/video.mp4');
  assert.strictEqual(n.size, b.buf.length);
  assert.strictEqual(n.parts.length, 1);
  assert.deepStrictEqual(Object.keys(n.parts[0]).sort(), ['msgId', 'size']);
  for (const [p, orig] of [['/Fotos/foto.jpg', a.buf], ['/Fotos/video.mp4', b.buf]]) {
    const uri = await m.baixar(p);
    const id = Number(uri.split('/').pop());
    assert.ok(Buffer.concat(saida.get(id)).equals(orig), `${p} igual ao original`);
  }
  assert.strictEqual(m.ativ.size, 0);
  // nome repetido não sobrescreve
  await m.enviar([a.file], '/Fotos');
  assert.ok(m.index.get('/Fotos/foto (2).jpg'));
  clearTimeout(m.tg._tFechaUp); clearTimeout(m._tBackup);
});

test('apagar vai para a Lixeira e restaurar volta com as mesmas mensagens', async () => {
  const { m } = motorFalso();
  const a = blob(1000, 'doc.pdf');
  await m.enviar([a.file], '/');
  const parts = m.index.get('/doc.pdf').parts;
  m.apagar('/doc.pdf');
  assert.strictEqual(m.index.get('/doc.pdf'), null);
  const [x] = m.recursos.lixeira();
  assert.strictEqual(x.nome, 'doc.pdf');
  m.recursos.restaurar(x.id);
  assert.deepStrictEqual(m.index.get('/doc.pdf').parts, parts);
  assert.strictEqual(m.recursos.lixeira().length, 0);
  clearTimeout(m.tg._tFechaUp); clearTimeout(m._tBackup);
});

test('salvar o índice junta o que o computador mudou antes', async () => {
  const { m, setRemoto, remoto } = motorFalso();
  m.index.mkdir('/DoCelular');
  await m.salvarIndice();
  const base = remoto().data;
  // o computador cria outra pasta e salva no canal
  setRemoto({ msgId: 999, data: { ...base, rev: base.rev + 1, nodes: [...base.nodes, { path: '/DoPC', type: 'dir', mtime: 1, ctime: 1 }] } });
  m.index.mkdir('/OutraDoCelular');
  await m.salvarIndice();
  const final = remoto().data.nodes.map((n) => n.path).sort();
  assert.deepStrictEqual(final, ['/', '/DoCelular', '/DoPC', '/OutraDoCelular']);
  clearTimeout(m._tBackup);
});

test('fs do WebView: lê arquivo escolhido por pedaços e guarda texto', async () => {
  fsShim.registrar('/up/x', new Blob([Buffer.from('abcdefghij')]));
  const fh = await fsShim.promises.open('/up/x');
  const buf = Buffer.alloc(4);
  assert.strictEqual((await fh.read(buf, 0, 4, 3)).bytesRead, 4);
  assert.strictEqual(buf.toString(), 'defg');
  fsShim.writeFileSync('/t/a.json', '{"á":1}');
  assert.strictEqual(fsShim.statSync('/t/a.json').size, 8); // bytes UTF-8 (á = 2), não caracteres
  fsShim.renameSync('/t/a.json', '/t/b.json');
  assert.strictEqual(fsShim.readFileSync('/t/b.json'), '{"á":1}');
  assert.throws(() => fsShim.readFileSync('/t/a.json'), /ENOENT/);
});
