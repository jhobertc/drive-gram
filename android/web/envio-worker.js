'use strict';
// Web Worker do envio (Android): cifra (MTProto + transporte) e manda pedaços por conexões próprias com o Telegram.
// Assim a cifra roda em vários núcleos; na thread da tela ela saturava o processador em ~4 MB/s.
// Recebe: {tipo:'config', chave, dc, ip, porta} e {tipo:'parte', id, slot, fileId, parte, total, bytes}; responde {id[, erro]}.
const { Api } = require('telegram/tl');
const { MTProtoSender } = require('telegram/network/MTProtoSender');
const { ConnectionTCPObfuscated } = require('telegram/network/connection/TCPObfuscated');
const { PromisedWebSockets } = require('telegram/extensions/PromisedWebSockets');
const { AuthKey } = require('telegram/crypto/AuthKey');
const { Logger, LogLevel } = require('telegram/extensions/Logger');
const bigInt = require('big-integer');

const log = new Logger(LogLevel.NONE);
let cfg = null;
const conexoes = new Map(); // slot -> Promise<MTProtoSender>

async function abrir() {
  const ak = new AuthKey();
  await ak.setKey(Buffer.from(cfg.chave));
  const s = new MTProtoSender(ak, {
    logger: log, dcId: cfg.dc, retries: 3, delay: 1000, autoReconnect: true, connectTimeout: 15, reconnectRetries: 5,
    isMainSender: false, securityChecks: true, client: { networkSocket: PromisedWebSockets },
  });
  let tempo;
  const ok = await Promise.race([
    s.connect(new ConnectionTCPObfuscated({ ip: cfg.ip, port: cfg.porta, dcId: cfg.dc, loggers: log, proxy: undefined, testServers: false, socket: PromisedWebSockets }), false),
    new Promise((_, rej) => { tempo = setTimeout(() => rej(new Error('conexão de envio não abriu em 20 s')), 20000); }),
  ]).finally(() => clearTimeout(tempo));
  if (ok === false) throw new Error('conexão de envio não abriu');
  return s;
}

function conexao(slot) {
  if (!conexoes.has(slot)) {
    const p = abrir();
    p.catch(() => { if (conexoes.get(slot) === p) conexoes.delete(slot); });
    conexoes.set(slot, p);
  }
  return conexoes.get(slot);
}

self.onmessage = async ({ data: m }) => {
  if (m.tipo === 'config') { cfg = m; return; }
  const p = conexoes.get(m.slot);
  try {
    const s = await conexao(m.slot);
    const bytes = Buffer.from(m.bytes);
    const fileId = bigInt(m.fileId);
    await s.send(m.total !== undefined
      ? new Api.upload.SaveBigFilePart({ fileId, filePart: m.parte, fileTotalParts: m.total, bytes })
      : new Api.upload.SaveFilePart({ fileId, filePart: m.parte, bytes }));
    self.postMessage({ id: m.id });
  } catch (e) {
    // erro de rede: na próxima vez abre outra conexão nesta vaga; erro do Telegram (errorMessage) segue para quem chamou decidir
    if (!e.errorMessage && conexoes.get(m.slot) === p) { conexoes.delete(m.slot); if (p) p.then((s) => s.disconnect()).catch(() => {}); }
    self.postMessage({ id: m.id, erro: (e && e.message) || String(e), errorMessage: e && e.errorMessage, seconds: e && e.seconds });
  }
};
