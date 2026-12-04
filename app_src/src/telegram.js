'use strict';
// Conexão com o Telegram (MTProto via GramJS, a mesma base do TeleDrive).
// Login com a conta do usuário, canal privado como "disco", envio/leitura por partes.
const fs = require('fs');
const path = require('path');
const bigInt = require('big-integer');
const { TelegramClient, Api } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { generateRandomBytes, readBigIntFromBuffer } = require('telegram/Helpers');
const { computeCheck } = require('telegram/Password');
const { Previas } = require('./previas');

const CHANNEL_TITLE = 'Jhobert - Drive Gram';
const CHANNEL_MARK = '#drivegram-v1';
const INDEX_FILE_NAME = 'drivegram-indice.json';
const CHUNK = 1024 * 1024; // 1 MiB por requisição (máximo do upload.GetFile)
const PARALLEL = 4;
const PARTE_UP = 512 * 1024; // maior pedaço que o Telegram aceita no envio
// Conexões do envio: começa com 12 e vai abrindo mais enquanto a velocidade sobe (internet rápida/longe do servidor).
// Wi-Fi: 1 conexão ~4 MB/s com travadas, 4-8 ~12-16 MB/s; 12 para internet de 500 Mbps no cabo.
const CONEXOES_UP = 12;      // mínimo
const CONEXOES_UP_MAX = 32;
const PASSO_UP = 4;          // conexões abertas por vez
const POR_CONEXAO_UP = 4;    // pedaços em voo por conexão (janela = conexões x 4, somando todos os envios)
const JANELA_UP = CONEXOES_UP * POR_CONEXAO_UP;
const CONEXAO_UP_MS = 20000; // conexão de envio que não abre nisso é trocada pela principal
const AJUSTE_UP_MS = 3000;   // de quanto em quanto tempo mede a velocidade
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

/** Onde ficam os recursos (ícones) de um .exe/.dll: lê o cabeçalho PE do 1º trecho. */
function regiaoIconesPE(buf) {
  try {
    if (!buf || buf.length < 64 || buf.readUInt16LE(0) !== 0x5a4d) return null;
    const pe = buf.readUInt32LE(0x3c);
    if (pe + 24 > buf.length || buf.readUInt32LE(pe) !== 0x4550) return null;
    const nSec = buf.readUInt16LE(pe + 6), optTam = buf.readUInt16LE(pe + 20), opt = pe + 24;
    const magic = buf.readUInt16LE(opt);
    const dirs = opt + (magic === 0x20b ? 112 : 96);
    if (dirs + 24 > buf.length) return null;
    const rva = buf.readUInt32LE(dirs + 16), tam = buf.readUInt32LE(dirs + 20);
    if (!rva || !tam) return null;
    for (let i = 0, s = opt + optTam; i < nSec && s + 40 <= buf.length; i++, s += 40) {
      const va = buf.readUInt32LE(s + 12), vtam = Math.max(buf.readUInt32LE(s + 8), buf.readUInt32LE(s + 16));
      if (rva >= va && rva < va + vtam) return { inicio: rva - va + buf.readUInt32LE(s + 20), tam };
    }
  } catch {}
  return null;
}

class TelegramStorage {
  constructor({ apiId, apiHash, session, log, cacheDir }) {
    this.apiId = Number(apiId);
    this.apiHash = String(apiHash);
    this.log = log || (() => {});
    this.client = new TelegramClient(new StringSession(session || ''), this.apiId, this.apiHash, {
      connectionRetries: 10,
      autoReconnect: true,
      deviceModel: 'Drive Gram',
      appVersion: '0.9.2',
      systemVersion: process.platform === 'darwin' ? 'macOS' : process.platform === 'android' ? 'Android' : 'Windows',
      useWSS: typeof window !== 'undefined', // Android (WebView): WebSocket seguro
    });
    this.client.setLogLevel('error');
    this.peer = null; // InputPeerChannel
    this._msgCache = new Map(); // msgId -> {msg, at}
    this._login = null;
    this.previas = cacheDir ? new Previas(cacheDir) : null;
    this._filaPrev = [];
    this._naFila = new Set();
    this._trabalhando = 0;
    this._regioes = new Map(); // chave -> Set(offsets) de ícones de .exe
    this._vagasUp = JANELA_UP;
    this._nUp = CONEXOES_UP; // conexões em uso agora (sobe sozinho, ver _ajustarUp)
    this._ajusteUpMs = AJUSTE_UP_MS;
    this._conexaoUpMs = CONEXAO_UP_MS;
    this._bytesUp = 0;
    this._esperaUp = [];
    this._diag = { leitura: 0, envio: 0, n: 0, erros: 0, ultimoErro: '', bytes: 0, desde: 0 }; // medição do envio (Registro do Android)
    this._conexoesUp = []; // promessas de conexões (MTProtoSender) só para envio
    this._emVooUp = new Array(CONEXOES_UP).fill(0);
    this._enviando = 0;
  }

  sessionString() { return this.client.session.save(); }

  async connect() { await this.client.connect(); }

  /** true = logado; false = sessão encerrada pelo Telegram; lança erro se for problema de rede. */
  async sessaoValida() {
    try { await this.client.invoke(new Api.updates.GetState()); return true; }
    catch (e) {
      if (/AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED|AUTH_KEY_DUPLICATED/.test(e.errorMessage || '')) return false;
      throw e;
    }
  }

  async isAuthorized() {
    try { return await this.client.checkAuthorization(); } catch { return false; }
  }

  async me() {
    const u = await this.client.getMe();
    return { id: String(u.id), name: [u.firstName, u.lastName].filter(Boolean).join(' '), username: u.username || '', phone: u.phone || '' };
  }

  // ---------- Login em etapas (a interface pede telefone, código, senha 2FA) ----------
  async sendCode(phone) {
    const r = await this.client.sendCode({ apiId: this.apiId, apiHash: this.apiHash }, phone);
    this._login = { phone, hash: r.phoneCodeHash };
    return { viaApp: r.isCodeViaApp };
  }

  async signIn(code) {
    if (!this._login) throw new Error('Peça o código primeiro');
    try {
      const r = await this.client.invoke(new Api.auth.SignIn({
        phoneNumber: this._login.phone, phoneCodeHash: this._login.hash, phoneCode: String(code).trim(),
      }));
      if (r instanceof Api.auth.AuthorizationSignUpRequired) throw new Error('Esse número não tem conta no Telegram. Crie a conta no app do Telegram primeiro.');
      return { needPassword: false };
    } catch (e) {
      if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') return { needPassword: true };
      throw e;
    }
  }

  /**
   * Login por QR Code (igual ao Telegram Desktop/TeleDrive). Chama onQr(url, expiraEm) a cada token novo.
   * Resolve {needPassword} quando o usuário escaneia; rejeita se cancelado.
   */
  async qrLogin(onQr, cancel) {
    const creds = { apiId: this.apiId, apiHash: this.apiHash };
    let scanned = false;
    let wake = null;
    const handler = (u) => { if (u instanceof Api.UpdateLoginToken) { scanned = true; if (wake) wake(); } };
    this.client.addEventHandler(handler);
    const exportar = () => this.client.invoke(new Api.auth.ExportLoginToken({ apiId: creds.apiId, apiHash: creds.apiHash, exceptIds: [] }));
    const tratar = async (r) => {
      if (r instanceof Api.auth.LoginTokenMigrateTo) {
        await this.client._switchDC(r.dcId);
        r = await this.client.invoke(new Api.auth.ImportLoginToken({ token: r.token }));
      }
      if (r instanceof Api.auth.LoginTokenSuccess) return { done: true };
      return { done: false, token: r };
    };
    try {
      while (!cancel.cancelled) {
        let r;
        try { r = await exportar(); }
        catch (e) { if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') return { needPassword: true }; throw e; }
        const t = await tratar(r);
        if (t.done) return { needPassword: false };
        const tok = t.token;
        const url = 'tg://login?token=' + Buffer.from(tok.token).toString('base64url');
        onQr(url, tok.expires * 1000);
        // espera escanear, expirar (renova) ou cancelar
        const ms = Math.max(5000, Math.min(tok.expires * 1000 - Date.now() - 2000, 30000));
        await new Promise((res) => { wake = res; cancel.wake = res; setTimeout(res, ms); });
        wake = null;
        if (scanned) {
          scanned = false;
          try {
            const t2 = await tratar(await exportar());
            if (t2.done) return { needPassword: false };
          } catch (e) { if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') return { needPassword: true }; throw e; }
        }
      }
      throw Object.assign(new Error('Login por QR cancelado'), { cancelled: true });
    } finally {
      this.client.removeEventHandler(handler);
    }
  }

  async checkPassword(password) {
    const pwd = await this.client.invoke(new Api.account.GetPassword());
    const srp = await computeCheck(pwd, password);
    await this.client.invoke(new Api.auth.CheckPassword({ password: srp }));
    return true;
  }

  async logout() {
    try { await this.client.invoke(new Api.auth.LogOut()); } catch {}
  }

  // ---------- Canal privado ----------
  /** Usa o canal salvo, procura um existente (marcado) ou cria um novo. */
  async ensureChannel(saved) {
    if (saved && saved.id && saved.hash) {
      this.peer = new Api.InputPeerChannel({ channelId: bigInt(saved.id), accessHash: bigInt(saved.hash) });
      try {
        await this.client.invoke(new Api.channels.GetChannels({ id: [new Api.InputChannel({ channelId: bigInt(saved.id), accessHash: bigInt(saved.hash) })] }));
        return { ...saved, created: false };
      } catch (e) { this.log('Canal salvo inválido, procurando...', e.message); this.peer = null; }
    }
    // procura nos diálogos um canal criado pelo app
    for await (const d of this.client.iterDialogs({ limit: 500 })) {
      const ent = d.entity;
      if (ent instanceof Api.Channel && ent.creator && (ent.title === CHANNEL_TITLE || ent.title === 'Drive Gram')) {
        try {
          const full = await this.client.invoke(new Api.channels.GetFullChannel({ channel: ent }));
          if ((full.fullChat.about || '').includes(CHANNEL_MARK)) {
            this.peer = new Api.InputPeerChannel({ channelId: ent.id, accessHash: ent.accessHash });
            return { id: ent.id.toString(), hash: ent.accessHash.toString(), title: ent.title, created: false };
          }
        } catch {}
      }
    }
    const res = await this.client.invoke(new Api.channels.CreateChannel({
      title: CHANNEL_TITLE,
      about: `Armazenamento da unidade Drive Gram. Não apague as mensagens daqui. ${CHANNEL_MARK}`,
      broadcast: true,
    }));
    const ch = res.chats.find((c) => c instanceof Api.Channel);
    this.peer = new Api.InputPeerChannel({ channelId: ch.id, accessHash: ch.accessHash });
    return { id: ch.id.toString(), hash: ch.accessHash.toString(), title: ch.title, created: true };
  }

  // ---------- Envio ----------
  _vagaUp() {
    if (this._vagasUp > 0) { this._vagasUp--; return Promise.resolve(); }
    return new Promise((r) => this._esperaUp.push(r));
  }

  _soltarUp() { const r = this._esperaUp.shift(); if (r) r(); else this._vagasUp++; }

  /**
   * Conexão n do envio, separada da principal. O Telegram atende um pedaço por vez em cada conexão,
   * então várias conexões sobem bem mais rápido que uma.
   */
  _conexaoUp(n) {
    if (this._fechado) return Promise.reject(new Error('Desconectado do Telegram.'));
    const p = this._conexoesUp[n];
    if (p) return p.then((s) => (s.userDisconnected ? this._novaConexaoUp(n, p) : s));
    return this._novaConexaoUp(n, null);
  }

  /**
   * Manda um pedaço pela conexão de envio n. O Android troca isto por Web Workers (cifrar em vários núcleos);
   * no desktop vai direto pelo GramJS.
   */
  async _mandarParte({ fileId, filePart, fileTotalParts, bytes }, n) {
    return this.client.invokeWithSender(fileTotalParts !== undefined
      ? new Api.upload.SaveBigFilePart({ fileId, filePart, fileTotalParts, bytes })
      : new Api.upload.SaveFilePart({ fileId, filePart, bytes }), await this._conexaoUp(n));
  }

  _novaConexaoUp(n, velha) {
    if ((this._conexoesUp[n] || null) !== velha) return this._conexaoUp(n); // outro pedaço já abriu de novo
    const c = this.client, dc = c.session.dcId;
    const s = c._createExportedSender(dc);
    s._isMainSender = false; s._onConnectionBreak = undefined; // não mexe nas conexões do próprio GramJS
    // conecta sem o _connectSender do GramJS: ele tenta de novo para sempre e o envio ficava parado em 0%
    let tempo;
    const p = Promise.race([
      (async () => {
        const d = await c.getDC(dc, true);
        const ok = await s.connect(new c._connection({ ip: d.ipAddress, port: d.port, dcId: dc, loggers: c._log, proxy: c._proxy, testServers: c.testServers, socket: c.networkSocket }), false);
        if (ok === false) throw new Error('não conectou');
        s.dcId = dc; s.userDisconnected = false;
        return s;
      })(),
      new Promise((_, rej) => { tempo = setTimeout(() => rej(new Error('não abriu a tempo')), this._conexaoUpMs); }),
    ]).finally(() => clearTimeout(tempo)).catch((e) => {
      // a vaga passa a usar a conexão principal (mais lento, mas anda) até as conexões de envio fecharem
      Promise.resolve(s.disconnect()).catch(() => {});
      this.log(`Conexão de envio ${n + 1} falhou (${(e && e.message) || e}); usando a principal.`);
      return c._sender;
    });
    this._conexoesUp[n] = p;
    return p;
  }

  _fecharConexoesUp() {
    clearTimeout(this._tFechaUp);
    const ps = this._conexoesUp;
    this._conexoesUp = [];
    for (const p of ps) if (p) p.then((s) => { if (s !== this.client._sender) return s.disconnect(); }).catch(() => {}); // a principal nunca
    // próximo envio começa de novo do mínimo (a rede pode ter mudado)
    this._vagasUp -= (this._nUp - CONEXOES_UP) * POR_CONEXAO_UP;
    this._nUp = CONEXOES_UP;
  }

  /**
   * Mede a velocidade do envio e ajusta as conexões: melhorou mais de 10% desde o último aumento, abre mais 4
   * (até 32); não melhorou, para de subir; piorou, volta 4. Nunca fica abaixo de 12.
   */
  /** A cada ~10 s de envio: velocidade e onde o tempo vai (ler o arquivo x esperar o Telegram), para achar gargalos. */
  _registrarDiag(agora) {
    const d = this._diag;
    if (!d.desde) { d.desde = agora; return; }
    if (agora - d.desde < 10000) return;
    const s = (agora - d.desde) / 1000, n = Math.max(1, d.n);
    const emVoo = this._emVooUp.slice(0, this._nUp).reduce((a, b) => a + b, 0);
    this.log(`Envio: ${(d.bytes / 1048576 / s).toFixed(2)} MB/s · ${this._nUp} conexões · ${emVoo} no Telegram, ${this._esperaUp.length} na fila · ler ${Math.round(d.leitura / n)} ms, Telegram ${Math.round(d.envio / n)} ms por pedaço` + (d.erros ? ` · ${d.erros} erro(s), último: ${d.ultimoErro}` : ''));
    Object.assign(d, { leitura: 0, envio: 0, n: 0, erros: 0, ultimoErro: '', bytes: 0, desde: agora });
  }

  _ajustarUp() {
    const agora = Date.now();
    const vel = this._bytesUp / Math.max(1, (agora - this._medidoUp) / 1000);
    const cheio = this._esperaUp.length > 0; // havia pedaços esperando vaga: mais conexões podem ajudar
    this._bytesUp = 0; this._medidoUp = agora;
    this._registrarDiag(agora);
    if (!cheio || this._tetoUp || !vel) return; // vel 0: conexões ainda abrindo, nada terminou; não dá para comparar
    const melhor = this._melhorUp || 0;
    let n = this._nUp;
    if (vel > melhor * 1.1) { this._melhorUp = vel; if (n < CONEXOES_UP_MAX) n = Math.min(CONEXOES_UP_MAX, n + PASSO_UP); else this._tetoUp = true; }
    else if (vel < melhor * 0.8 && n > CONEXOES_UP) { n -= PASSO_UP; this._tetoUp = true; }
    else this._tetoUp = true;
    if (n === this._nUp) return;
    const dif = (n - this._nUp) * POR_CONEXAO_UP;
    this._nUp = n;
    while (this._emVooUp.length < n) this._emVooUp.push(0);
    if (dif > 0) for (let i = 0; i < dif; i++) this._soltarUp(); else this._vagasUp += dif;
    this.log(`Envio: ${n} conexões (${(vel / 1048576).toFixed(1)} MB/s).`);
  }

  /**
   * Sobe o conteúdo do arquivo e devolve o InputFile para anexar na mensagem.
   * Pedaços de 512 KB, sempre vários em voo, em várias conexões. O GramJS manda 8 pedaços de 128 KB numa
   * conexão só e espera todos voltarem: a ~190 ms do servidor isso limitava o envio a ~3 MB/s.
   */
  async _subir(localPath, size, nome, onProgress) {
    if (!size) throw new Error('Arquivo vazio não vai para o Telegram.');
    const grande = size > 10 * 1024 * 1024; // acima de 10 MB o Telegram exige saveBigFilePart
    const total = Math.ceil(size / PARTE_UP);
    const fileId = readBigIntFromBuffer(generateRandomBytes(8), true, true);
    const fh = await fs.promises.open(localPath, 'r');
    if (this._enviando++ === 0) { // começou a enviar: mede a velocidade de tempos em tempos
      this._bytesUp = 0; this._medidoUp = Date.now(); this._melhorUp = 0; this._tetoUp = false;
      this._diag.desde = 0;
      this._tAjusteUp = setInterval(() => this._ajustarUp(), this._ajusteUpMs);
    }
    clearTimeout(this._tFechaUp);
    let prox = 0, feitos = 0, erro = null;
    const trabalhador = async () => {
      while (!erro && prox < total) {
        const i = prox++;
        await this._vagaUp();
        try {
          if (erro) return;
          const bytes = Buffer.alloc(Math.min(PARTE_UP, size - i * PARTE_UP));
          let t0 = Date.now();
          const { bytesRead } = await fh.read(bytes, 0, bytes.length, i * PARTE_UP);
          this._diag.leitura += Date.now() - t0;
          if (bytesRead !== bytes.length) throw new Error('O arquivo mudou durante o envio.');
          for (let t = 0; ; t++) {
            try {
              // conexão menos ocupada: uma conexão que travou não segura as outras
              const uso = this._emVooUp.slice(0, this._nUp);
              const n = uso.indexOf(Math.min(...uso));
              this._emVooUp[n]++;
              t0 = Date.now();
              try {
                await this._mandarParte({ fileId, filePart: i, fileTotalParts: grande ? total : undefined, bytes }, n);
              } finally { this._emVooUp[n]--; }
              this._diag.envio += Date.now() - t0; this._diag.n++; this._diag.bytes += bytes.length;
              break;
            } catch (e) {
              this._diag.erros++; this._diag.ultimoErro = (e && (e.errorMessage || e.message)) || String(e);
              // erro do servidor (menos FLOOD_WAIT curto) não melhora tentando de novo; queda de rede, sim
              if (this._fechado || t >= 7 || (e.errorMessage && !(e.seconds && e.seconds <= 300))) throw e;
              await espera(e.seconds ? e.seconds * 1000 : Math.min(1000 * 2 ** t, 20000));
            }
          }
        } finally { this._soltarUp(); }
        feitos++;
        this._bytesUp += Math.min(PARTE_UP, size - i * PARTE_UP);
        if (onProgress) onProgress(feitos / total);
      }
    };
    try {
      // trabalhadores para a maior janela possível; quantos sobem ao mesmo tempo quem decide é _vagaUp
      await Promise.all(Array.from({ length: Math.min(CONEXOES_UP_MAX * POR_CONEXAO_UP, total) }, () => trabalhador().catch((e) => { erro = erro || e; })));
    } finally {
      await fh.close();
      // sem envio por 1 min: fecha as conexões extras
      if (--this._enviando === 0) { clearInterval(this._tAjusteUp); this._tFechaUp = setTimeout(() => this._fecharConexoesUp(), 60000); if (this._tFechaUp.unref) this._tFechaUp.unref(); }
    }
    if (erro) throw erro;
    return grande
      ? new Api.InputFileBig({ id: fileId, parts: total, name: nome })
      : new Api.InputFile({ id: fileId, parts: total, name: nome, md5Checksum: '' });
  }

  /** Envia um arquivo local como documento. Retorna {msgId, size}. */
  async uploadFile(localPath, displayName, caption, onProgress, ref) {
    const size = fs.statSync(localPath).size;
    const file = await this._subir(localPath, size, displayName || path.basename(localPath), onProgress);
    const msg = await this.client.sendFile(ref ? this._peerDe(ref) : this.peer, {
      file,
      caption: (caption || '').slice(0, 1000),
      forceDocument: true,
    });
    this._msgCache.set((ref ? `${ref.type}${ref.id || ''}` : 'dg') + ':' + msg.id, { msg, at: Date.now() });
    return { msgId: msg.id, size };
  }

  async deleteMessages(ids, ref) {
    const list = [...new Set(ids)].filter((x) => Number.isInteger(x));
    if (ref && ref.type !== 'channel') return; // só apaga nos canais do Drive Gram
    const canal = ref ? new Api.InputChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) }) : this.peer;
    const pre = ref ? `channel${ref.id}` : 'dg';
    for (let i = 0; i < list.length; i += 100) {
      const slice = list.slice(i, i + 100);
      await this.client.invoke(new Api.channels.DeleteMessages({ channel: canal, id: slice }));
      slice.forEach((id) => this._msgCache.delete(pre + ':' + id));
    }
  }

  // ---------- Pastas = canais privados ----------
  async criarCanal(titulo) {
    const res = await this.client.invoke(new Api.channels.CreateChannel({
      title: String(titulo).slice(0, 128),
      about: 'Pasta da unidade Drive Gram. O que você enviar aqui aparece na pasta do computador. #drivegram-pasta',
      broadcast: true,
    }));
    const ch = res.chats.find((c) => c instanceof Api.Channel);
    return { type: 'channel', id: ch.id.toString(), hash: ch.accessHash.toString() };
  }

  async renomearCanal(ref, titulo) {
    await this.client.invoke(new Api.channels.EditTitle({ channel: new Api.InputChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) }), title: String(titulo).slice(0, 128) }));
  }

  async apagarCanal(ref) {
    await this.client.invoke(new Api.channels.DeleteChannel({
      channel: new Api.InputChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) }),
    }));
  }

  /** Encaminha mensagens (sem reenviar o arquivo). Retorna os novos ids na mesma ordem. */
  async encaminhar(deRef, ids, paraRef) {
    const r = await this.client.forwardMessages(this._peerDe(paraRef), { messages: ids, fromPeer: deRef ? this._peerDe(deRef) : this.peer, dropAuthor: true, silent: true });
    return ids.map((_, i) => (r[i] && r[i].id) || null);
  }

  /** Para cada id, true se a mensagem ainda existe com arquivo. */
  async mensagensExistem(ref, ids) {
    const msgs = await this.client.getMessages(this._peerDe(ref), { ids });
    return ids.map((_, i) => !!(msgs[i] && msgs[i].media && !(msgs[i] instanceof Api.MessageEmpty)));
  }

  async canalExiste(ref) {
    try {
      const r = await this.client.invoke(new Api.channels.GetChannels({ id: [new Api.InputChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) })] }));
      const c = r.chats && r.chats[0];
      return !!c && !(c instanceof Api.ChannelForbidden) && !c.left;
    } catch (e) {
      const m = e.errorMessage || '';
      if (/CHANNEL_INVALID|CHANNEL_PRIVATE|CHANNEL_PUBLIC_GROUP_NA/.test(m)) return false;
      return true; // erro de rede: na dúvida, não mexe
    }
  }

  /** Canais privados (não grupos) criados por você, menos o canal principal do Drive Gram. */
  async meusCanais() {
    const principal = this.peer && this.peer.channelId ? this.peer.channelId.toString() : null;
    const lista = [];
    for await (const d of this.client.iterDialogs({ limit: 2000 })) {
      const e = d.entity;
      if (!(e instanceof Api.Channel) || !e.broadcast || !e.creator || e.username || e.left) continue;
      if (e.id.toString() === principal) continue;
      lista.push({ id: e.id.toString(), hash: e.accessHash.toString(), title: e.title || 'Canal' });
    }
    return lista;
  }

  /** Todas as mensagens com arquivo de um canal, com id > minId. Gera {msg, info}. */
  async *varrerCanal(ref, minId) {
    for await (const msg of this.client.iterMessages(this._peerDe(ref), { minId: minId || 0, waitTime: 1 })) {
      if (!msg || !msg.media) continue;
      yield { msg, info: infoMidia(msg) };
    }
  }

  // ---------- Leitura ----------
  /** InputPeer de uma conversa (ref salvo no índice) ou o canal do Drive Gram. */
  _peerDe(ref) {
    if (!ref) return this.peer;
    if (ref.type === 'self') return new Api.InputPeerSelf();
    if (ref.type === 'channel') return new Api.InputPeerChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) });
    if (ref.type === 'chat') return new Api.InputPeerChat({ chatId: bigInt(ref.id) });
    if (ref.type === 'user') return new Api.InputPeerUser({ userId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) });
    throw new Error('Conversa desconhecida');
  }

  /** Aceita o número da mensagem (canal do Drive Gram) ou a parte do índice {msgId, chat, thumb}. */
  async _message(part, fresh) {
    const ref = typeof part === 'object' ? part.chat : null;
    const msgId = typeof part === 'object' ? part.msgId : part;
    const ck = (ref ? `${ref.type}${ref.id || ''}` : 'dg') + ':' + msgId;
    const c = this._msgCache.get(ck);
    if (!fresh && c && Date.now() - c.at < 30 * 60 * 1000) return c.msg;
    const [msg] = await this.client.getMessages(this._peerDe(ref), { ids: [msgId] });
    if (!msg || !msg.media || !(msg.media.document || msg.media.photo)) {
      throw Object.assign(new Error(`Mensagem ${msgId} não encontrada (foi apagada no Telegram?)`), { code: 'ENOENT' });
    }
    this._msgCache.set(ck, { msg, at: Date.now() });
    return msg;
  }

  _localizacao(msg, part) {
    if (msg.media.document) {
      const doc = msg.media.document;
      return { dcId: doc.dcId, loc: new Api.InputDocumentFileLocation({ id: doc.id, accessHash: doc.accessHash, fileReference: doc.fileReference, thumbSize: '' }) };
    }
    const ph = msg.media.photo;
    const thumb = (typeof part === 'object' && part.thumb) || maiorFoto(ph).type;
    return { dcId: ph.dcId, loc: new Api.InputPhotoFileLocation({ id: ph.id, accessHash: ph.accessHash, fileReference: ph.fileReference, thumbSize: thumb }) };
  }

  async _getChunk(part, offset, state) {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const msg = await this._message(part, attempt > 0 && state.refRefresh);
        const { dcId: dcDoc, loc } = this._localizacao(msg, part);
        const dcId = state.dcId || dcDoc;
        const sender = await this.client.getSender(dcId);
        const r = await this.client.invokeWithSender(new Api.upload.GetFile({
          location: loc,
          offset: bigInt(offset),
          limit: CHUNK,
          precise: false,
          cdnSupported: false,
        }), sender);
        return Buffer.from(r.bytes);
      } catch (e) {
        const m = e.errorMessage || '';
        if (e.code === 'ENOENT') throw e;
        if (m.startsWith('FILE_REFERENCE')) { state.refRefresh = true; continue; }
        if (e.newDc || m.startsWith('FILE_MIGRATE')) { state.dcId = e.newDc; continue; }
        if (e.seconds) { await new Promise((r) => setTimeout(r, Math.min(e.seconds, 30) * 1000)); continue; }
        if (attempt < 4) { await new Promise((r) => setTimeout(r, 500 * (attempt + 1))); continue; }
        throw e;
      }
    }
    throw new Error('Falha ao baixar trecho');
  }

  // ---------- Cache de carregamento (prévias) ----------
  _chavePrev(part) {
    const ref = typeof part === 'object' ? part.chat : null;
    const id = typeof part === 'object' ? part.msgId : part;
    return (ref ? `${ref.type}${ref.id || ''}` : 'dg') + ':' + id + (part && part.thumb ? ':' + part.thumb : '');
  }

  /** O 1º trecho de todo arquivo e o último (se o tamanho é conhecido) ficam guardados em disco. */
  _cacheavel(part, offset) {
    if (!this.previas) return false;
    if (offset === 0) return true;
    const size = typeof part === 'object' ? part.size : 0;
    if (size && offset === Math.floor((size - 1) / CHUNK) * CHUNK) return true;
    const r = this._regioes.get(this._chavePrev(part));
    return !!r && r.has(offset);
  }

  /** Trechos com os ícones de um .exe (até 6 MB), a partir do 1º trecho. */
  _anotarRegiao(part, buf0) {
    const r = regiaoIconesPE(buf0);
    if (!r) return [];
    const size = typeof part === 'object' ? part.size : 0;
    const offs = [];
    for (let o = Math.floor(r.inicio / CHUNK) * CHUNK; o < r.inicio + r.tam && offs.length < 6; o += CHUNK) {
      if (o > 0 && (!size || o < size)) offs.push(o);
    }
    if (offs.length) this._regioes.set(this._chavePrev(part), new Set(offs));
    return offs;
  }

  async _trecho(part, offset, state) {
    if (this.previas) { const b = await this.previas.ler(this._chavePrev(part), offset); if (b) { if (offset === 0) this._anotarRegiao(part, b); return b; } }
    const buf = await this._getChunk(part, offset, state);
    if (offset === 0 && this.previas) this._anotarRegiao(part, buf);
    if (this._cacheavel(part, offset)) this.previas.gravar(this._chavePrev(part), offset, buf).catch(() => {});
    return buf;
  }

  /**
   * Ao abrir uma pasta: busca de uma vez os dados das mensagens e baixa em segundo plano o começo
   * dos arquivos que o Windows lê para miniaturas/propriedades (fotos, vídeos, músicas, PDF, Office, .exe).
   */
  preaquecer(arquivos) {
    if (!this.previas) return;
    const RE = /\.(jpe?g|png|gif|webp|bmp|heic|tiff?|mp4|mkv|mov|avi|wmv|webm|m4v|3gp|mp3|m4a|flac|wav|ogg|opus|pdf|docx?|xlsx?|pptx?|exe|dll|epub|psd|zip|apk)$/i;
    const FIM = /\.(mp4|mov|m4v|3gp|mkv|webm|avi|pdf|docx|xlsx|pptx|epub|zip|apk)$/i; // índice/sumário no fim do arquivo
    const novos = [];
    for (const f of arquivos.slice(0, 300)) {
      if (!RE.test(f.path) || !f.parts || !f.parts.length) continue;
      const pts = [{ part: f.parts[0], o: 0 }];
      const ult = f.parts[f.parts.length - 1];
      if (FIM.test(f.path) && ult.size > CHUNK) pts.push({ part: ult, o: Math.floor((ult.size - 1) / CHUNK) * CHUNK });
      for (const x of pts) {
        const k = this._chavePrev(x.part) + '@' + x.o;
        if (this._naFila.has(k)) continue;
        this._naFila.add(k);
        novos.push({ ...x, k });
      }
    }
    if (!novos.length) return;
    this._filaPrev = novos.concat(this._filaPrev).slice(0, 600); // pasta aberta agora tem prioridade
    this._aquecerMensagens(novos.map((x) => x.part)).catch(() => {}).finally(() => this._rodarFila());
  }

  async _aquecerMensagens(partes) {
    const grupos = new Map();
    for (const pt of partes) {
      const ref = pt.chat || null;
      const ck = (ref ? `${ref.type}${ref.id || ''}` : 'dg') + ':' + pt.msgId;
      const c = this._msgCache.get(ck);
      if (c && Date.now() - c.at < 30 * 60 * 1000) continue;
      const g = JSON.stringify(ref);
      if (!grupos.has(g)) grupos.set(g, { ref, ids: [] });
      grupos.get(g).ids.push(pt.msgId);
    }
    for (const { ref, ids } of grupos.values()) {
      for (let i = 0; i < ids.length; i += 100) {
        const lote = ids.slice(i, i + 100);
        const msgs = await this.client.getMessages(this._peerDe(ref), { ids: lote });
        msgs.forEach((m) => {
          if (m && m.media && (m.media.document || m.media.photo)) this._msgCache.set((ref ? `${ref.type}${ref.id || ''}` : 'dg') + ':' + m.id, { msg: m, at: Date.now() });
        });
      }
    }
  }

  _rodarFila() {
    while (this._trabalhando < 3 && this._filaPrev.length) {
      const x = this._filaPrev.shift();
      this._trabalhando++;
      (async () => {
        const buf = await this._trecho(x.part, x.o, {});
        if (x.o === 0) { // .exe: já busca também o pedaço onde ficam os ícones
          const extra = this._anotarRegiao(x.part, buf).map((o) => ({ part: x.part, o, k: this._chavePrev(x.part) + '@' + o }))
            .filter((y) => !this._naFila.has(y.k));
          extra.forEach((y) => this._naFila.add(y.k));
          this._filaPrev = extra.concat(this._filaPrev);
        }
      })().catch(() => {}).finally(() => { this._trabalhando--; this._naFila.delete(x.k); this._rodarFila(); });
    }
  }

  /** Lê bytes [start, end] (inclusivo) de uma parte. Gerador assíncrono de Buffers, com downloads em paralelo. */
  async *readRange(part, start, end) {
    if (end < start) return;
    const first = Math.floor(start / CHUNK) * CHUNK;
    const offsets = [];
    for (let o = first; o <= end; o += CHUNK) offsets.push(o);
    const state = {};
    const pending = [];
    let next = 0;
    // O Windows lê só o começo de dezenas de arquivos para montar ícones/miniaturas: 1 pedaço por vez
    // até ficar claro que é uma leitura contínua (cópia/vídeo), aí baixa 4 em paralelo.
    let paralelo = 1, lidos = 0;
    const launch = () => { while (pending.length < paralelo && next < offsets.length) { const o = offsets[next++]; pending.push({ o, p: this._trecho(part, o, state) }); } };
    launch();
    while (pending.length) {
      const { o, p } = pending.shift();
      let buf = await p;
      if (++lidos >= 2) paralelo = PARALLEL;
      launch();
      const s = Math.max(start - o, 0);
      const e = Math.min(end - o + 1, buf.length);
      if (s < e) yield buf.subarray(s, e);
      if (buf.length < CHUNK) break; // fim do arquivo
    }
  }

  // ---------- Sincronização: conversas e mídia ----------
  /** Mensagens Salvas + canais e grupos da conta (menos o canal do próprio Drive Gram). */
  async listarConversas() {
    const meuCanal = this.peer && this.peer.channelId ? this.peer.channelId.toString() : null;
    const lista = [{ key: 'self', title: 'Mensagens Salvas', kind: 'salvas', ref: { type: 'self' }, criador: true }];
    for await (const d of this.client.iterDialogs({ limit: 2000 })) {
      const e = d.entity;
      if (e instanceof Api.Channel) {
        if (e.left || e.id.toString() === meuCanal) continue;
        lista.push({ key: 'c' + e.id, title: e.title || 'Sem nome', kind: e.megagroup ? 'grupo' : 'canal', ref: { type: 'channel', id: e.id.toString(), hash: e.accessHash.toString() }, criador: !!e.creator, admin: !!e.adminRights, privado: !e.username });
      } else if (e instanceof Api.Chat) {
        if (e.deactivated || e.left || e.migratedTo) continue;
        lista.push({ key: 'g' + e.id, title: e.title || 'Sem nome', kind: 'grupo', ref: { type: 'chat', id: e.id.toString() }, criador: !!e.creator, admin: !!e.adminRights, privado: true });
      }
    }
    return lista;
  }

  /** Percorre fotos, vídeos, arquivos e músicas de uma conversa com id > minId. Gera {msg, info}. */
  async *varrerMidia(ref, minId) {
    const peer = ref.type === 'self' ? 'me' : this._peerDe(ref);
    const vistos = new Set();
    const filtros = [new Api.InputMessagesFilterPhotoVideo(), new Api.InputMessagesFilterDocument(), new Api.InputMessagesFilterMusic()];
    for (const filter of filtros) {
      for await (const msg of this.client.iterMessages(peer, { filter, minId: minId || 0, waitTime: 1 })) {
        if (!msg || vistos.has(msg.id)) continue;
        vistos.add(msg.id);
        yield { msg, info: infoMidia(msg) };
      }
    }
  }

  // ---------- Backup do índice dentro do próprio canal ----------
  async backupIndex(json, tmpDir) {
    const p = path.join(tmpDir, INDEX_FILE_NAME);
    fs.writeFileSync(p, JSON.stringify(json));
    const { msgId } = await this.uploadFile(p, INDEX_FILE_NAME, `${CHANNEL_MARK} índice rev ${json.rev}`);
    try { fs.unlinkSync(p); } catch {}
    return msgId;
  }

  /** Tira a fixação do índice e apaga os avisos "fixou uma mensagem" que versões antigas deixaram no canal. */
  async limparAvisosFixacao() {
    try { await this.client.invoke(new Api.messages.UnpinAllMessages({ peer: this.peer })); } catch {}
    const ids = [];
    for await (const m of this.client.iterMessages(this.peer, { limit: 5000 })) {
      if (m instanceof Api.MessageService && m.action instanceof Api.MessageActionPinMessage) ids.push(m.id);
    }
    if (ids.length) await this.deleteMessages(ids);
    return ids.length;
  }

  /** Procura o backup de índice mais recente no canal. Se for o mesmo de 'conhecido', não baixa. */
  async findLatestIndex(conhecido) {
    // a busca do Telegram demora (minutos) a incluir mensagens novas: as últimas do canal entram sempre na hora
    const [busca, recentes] = await Promise.all([
      this.client.getMessages(this.peer, { limit: 30, search: INDEX_FILE_NAME }),
      this.client.getMessages(this.peer, { limit: 100 }),
    ]);
    let best = null;
    for (const m of [...busca, ...recentes]) {
      const name = m.media?.document?.attributes?.find((a) => a.fileName)?.fileName;
      if (name !== INDEX_FILE_NAME) continue;
      if (!best || m.id > best.id) best = m;
    }
    if (!best) return null;
    // só conta índice MAIS NOVO que o conhecido: a busca do Telegram demora a incluir mensagens recentes e sobram
    // índices antigos no canal; pegar um antigo "desfazia" o que outro aparelho tinha enviado (arquivos sumiam)
    if (conhecido && best.id <= conhecido) return { msgId: conhecido, igual: true };
    const buf = await this.client.downloadMedia(best, {});
    const data = JSON.parse(Buffer.from(buf).toString('utf8'));
    return { msgId: best.id, data };
  }

  async disconnect() { this._fechado = true; this._fecharConexoesUp(); try { await this.client.disconnect(); } catch {} }
}

function maiorFoto(ph) {
  let melhor = { type: 'x', size: 0 };
  for (const sz of ph.sizes || []) {
    if (sz instanceof Api.PhotoStrippedSize || sz instanceof Api.PhotoPathSize || sz instanceof Api.PhotoCachedSize) continue;
    const tam = sz.sizes ? Math.max(...sz.sizes) : sz.size || 0;
    if (sz.type && tam >= melhor.size) melhor = { type: sz.type, size: tam };
  }
  return melhor;
}

const EXT_MIME = { 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/x-matroska': '.mkv', 'video/webm': '.webm', 'audio/mpeg': '.mp3', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/x-flac': '.flac', 'audio/flac': '.flac', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf', 'application/zip': '.zip', 'application/vnd.android.package-archive': '.apk' };

function dataNome(msg) {
  const d = new Date((msg.date || 0) * 1000);
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}

/** Nome, tamanho e tipo do arquivo de uma mensagem; null se não for arquivo (figurinha, GIF, voz, vídeo redondo). */
function infoMidia(msg) {
  const m = msg.media;
  if (!m) return null;
  if (m.photo && m.photo.sizes) {
    const f = maiorFoto(m.photo);
    if (!f.size) return null;
    return { name: `foto_${dataNome(msg)}_${msg.id}.jpg`, size: f.size, mime: 'image/jpeg', thumb: f.type };
  }
  const doc = m.document;
  if (!doc || !doc.attributes) return null;
  const at = (cls) => doc.attributes.find((a) => a instanceof cls);
  if (at(Api.DocumentAttributeSticker) || at(Api.DocumentAttributeAnimated)) return null;
  const audio = at(Api.DocumentAttributeAudio);
  if (audio && audio.voice) return null;
  const video = at(Api.DocumentAttributeVideo);
  if (video && video.roundMessage) return null;
  const mime = doc.mimeType || '';
  let name = at(Api.DocumentAttributeFilename)?.fileName;
  if (!name && audio && (audio.performer || audio.title)) name = [audio.performer, audio.title].filter(Boolean).join(' - ') + (EXT_MIME[mime] || '.mp3');
  if (!name) name = `${video ? 'video' : audio ? 'audio' : 'arquivo'}_${dataNome(msg)}_${msg.id}${EXT_MIME[mime] || ''}`;
  return { name, size: Number(doc.size), mime };
}

module.exports = { regiaoIconesPE, infoMidia, TelegramStorage, CHANNEL_TITLE, INDEX_FILE_NAME };
