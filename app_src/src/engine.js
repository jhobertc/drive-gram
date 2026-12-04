'use strict';
// Liga tudo: Telegram + índice + servidor local + montagem da unidade.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { IndexStore } = require('./index-store');
const { TelegramStorage } = require('./telegram');
const { DriveServer, PART_SIZE } = require('./webdav');
const { Mounter, winfspInstalled, freeLetters } = require('./mount');
const { lerChaveEmbutida } = require('./chave-api');
const QRCode = require('qrcode');
const { importarConversas, mesclarIndices, categoria, nomeSeguro, caminhoLivre } = require('./sync');
const { Pastas } = require('./pastas');
const { Miniaturas } = require('./miniaturas');
const { Recursos, hashArquivo, velocidade, ehTemporario } = require('./recursos');
const { parentOf, norm } = require('./index-store');

function normalizaTelefone(p) {
  let s = String(p || '').trim();
  const temMais = s.startsWith('+') || s.startsWith('00');
  let d = s.replace(/[^0-9]/g, '');
  if (s.startsWith('00')) d = d.slice(2);
  if (!temMais) { d = d.replace(/^0+/, ''); if (d.length === 10 || d.length === 11) d = '55' + d; }
  // Brasil: tira o 0 antes do DDD (+55 0 92 ...) e confere o formato
  if (d.startsWith('55')) {
    d = '55' + d.slice(2).replace(/^0+/, '');
    const resto = d.slice(2);
    if (resto.length !== 10 && resto.length !== 11) throw new Error('Número incompleto. Digite DDD + número, ex.: +55 00 00000-0000');
  }
  if (d.length < 8) throw new Error('Número incompleto. Digite DDD + número, ex.: +55 00 00000-0000');
  return '+' + d;
}

const comTempo = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('tempo esgotado')), ms))]);

class Engine {
  /**
   * @param {object} o
   * @param {string} o.dataDir  pasta de dados (índice, cache, temporários)
   * @param {string} o.rclonePath
   * @param {(cfg:object)=>void} o.saveConfig  persiste config (segredos já cifrados pelo main)
   * @param {object} o.config   config atual {apiId, apiHash, session, channel, letter, cacheSizeGB, lastBackupMsgId}
   */
  constructor({ dataDir, rclonePath, config, saveConfig, log, onState }) {
    this.dataDir = dataDir;
    this.config = config || {};
    this.saveConfig = saveConfig || (() => {});
    this.logLines = [];
    this.log = (...a) => {
      const line = `[${new Date().toLocaleTimeString('pt-BR')}] ` + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
      this.logLines.push(line); if (this.logLines.length > 300) this.logLines.shift();
      if (log) log(line);
      this._emit();
    };
    this.onState = onState || (() => {});
    this.tg = null;
    this.index = new IndexStore(path.join(dataDir, 'indice.json'));
    this.server = null;
    this.mounter = new Mounter({ rclonePath, cacheDir: path.join(dataDir, 'cache'), log: this.log });
    this.mounter.onUnexpectedExit = () => { this.miniaturas.parar(); this.log('A unidade foi desmontada inesperadamente.'); this._emit(); };
    this.miniaturas = new Miniaturas({ dir: dataDir, index: this.index, letra: () => (this.mounter.mode === 'rclone' ? this.mounter.letter : null), log: this.log, onChange: () => this._emit() });
    this.user = null;
    // reconectando | desconectado | aguardando-qr | aguardando-codigo | aguardando-senha | conectado | montado
    this.status = this.config.session && this._api() ? 'reconectando' : 'desconectado';
    this._backupTimer = null;
    this._backingUp = false;
    this._uploadsDiretos = new Map();
    this.index.onChange = () => { this._scheduleBackup(); this._emit(); };
    this.pastas = new Pastas(this);
    this.recursos = new Recursos(this);
  }

  async refreshLetters() { this._letters = await freeLetters(this.mounter.letter); this._emit(); return this._letters; }

  _emit() { clearTimeout(this._emitT); this._emitT = setTimeout(() => this.onState(this.state()), 100); }

  state() {
    const s = this.index.stats();
    return {
      platform: process.platform,
      status: this.status,
      semRede: !!this._semRede,
      user: this.user,
      hasApi: !!this._api(),
      phone: this._phone || '',
      qr: this.qr,
      channel: this.config.channel ? { title: this.config.channel.title } : null,
      mounted: this.mounter.letter ? { letter: this.mounter.letter, mountPath: this.mounter.mountPath || this.mounter.letter, mode: this.mounter.mode } : null,
      letter: this.config.letter || this.mounter.defaultMountPath(),
      cacheSizeGB: this.config.cacheSizeGB || 10,
      freeLetters: this._letters || [],
      winfsp: winfspInstalled(),
      rclone: this.mounter.hasRclone(),
      stats: s,
      activity: this._atividadeVisivel(),
      log: this.logLines.slice(-80),
      dataDir: this.dataDir,
      sync: this._syncInfo(),
      previas: this.tg && this.tg.previas ? this.tg.previas.info() : null,
      miniaturas: { ...this.miniaturas.info(), ligado: this.config.miniaturas !== false },
      lixeira: this.recursos.lista().length,
    };
  }

  /**
   * Transferências mostradas na tela. Leituras pequenas (o Windows montando ícones/miniaturas e o
   * pré-carregador) ficam ocultas: só aparece download de verdade (cópia, abrir arquivo grande).
   */
  _atividadeVisivel() {
    const diretos = [...this._uploadsDiretos.values()];
    if (!this.server) return diretos;
    const mini = this.miniaturas.atual ? this.miniaturas.atual.split('/').pop() : null;
    const webdav = [...this.server.active.values()].filter((a) => a.type !== 'baixando' || (a.name !== mini && a.done >= 8 * 1024 * 1024));
    return diretos.concat(webdav).map((a) => Object.assign(a, velocidade(a)));
  }

  _newClient(session) {
    if (this.tg) this.tg.disconnect();
    const k = this._api();
    if (!k) throw new Error('Chave do app não configurada.');
    this.tg = new TelegramStorage({ apiId: k.apiId, apiHash: k.apiHash, session: session === undefined ? this.config.session : session, log: this.log, cacheDir: path.join(this.dataDir, 'previas') });
  }

  /** Chave própria (avançado) tem prioridade; senão usa a embutida no app. */
  _api() {
    if (this.config.apiId && this.config.apiHash) return { apiId: this.config.apiId, apiHash: this.config.apiHash };
    return lerChaveEmbutida();
  }

  // ---------- Login por QR Code ----------
  async startQr() {
    if (this._qrCancel) return; // já rodando
    if (this.status === 'reconectando') return; // ainda entrando com o login salvo
    const cancel = { cancelled: false };
    this._qrCancel = cancel;
    try {
      this._newClient('');
      await this.tg.connect();
      this.status = 'aguardando-qr';
      this._emit();
      const r = await this.tg.qrLogin(async (url, expires) => {
        if (cancel.cancelled) return;
        const dataUrl = await QRCode.toDataURL(url, { margin: 1, width: 320, color: { dark: '#0F2A7A', light: '#ffffff' } });
        this.qr = { dataUrl, expires };
        this._emit();
      }, cancel);
      this.qr = null;
      if (r.needPassword) { this.status = 'aguardando-senha'; this._emit(); return r; }
      await this._afterLogin();
      return r;
    } catch (e) {
      this.qr = null;
      if (e.cancelled) return { cancelled: true };
      if (this.status === 'aguardando-qr') this.status = 'desconectado';
      this._emit();
      throw e;
    } finally {
      if (this._qrCancel === cancel) this._qrCancel = null;
    }
  }

  cancelQr() {
    const c = this._qrCancel;
    if (!c) return;
    c.cancelled = true;
    if (c.wake) c.wake();
    this._qrCancel = null;
    this.qr = null;
    if (this.status === 'aguardando-qr') this.status = 'desconectado';
    this._emit();
  }

  /**
   * Ao abrir o app: entra com o login salvo. Sem internet (PC acabou de ligar), tenta de novo sozinho
   * até conseguir. Só pede login de novo se o Telegram disser que a sessão foi encerrada.
   */
  async resume() {
    if (!this._api() || !this.config.session) { this.log(`Sem login salvo (chave: ${this._api() ? 'ok' : 'falta'}, sessão: ${this.config.session ? 'ok' : 'vazia'}). Mostrando login.`); this.status = 'desconectado'; this._emit(); return false; }
    this.log('Entrando com o login salvo...');
    this.status = 'reconectando';
    this._emit();
    for (let t = 0; this.status === 'reconectando'; t++) {
      try {
        this._newClient();
        await comTempo(this.tg.connect(), 25000);
        const r = await comTempo(this.tg.sessaoValida(), 25000);
        if (r === false) {
          this.log('O Telegram encerrou esta sessão (removida em Dispositivos?). Entre de novo.');
          this.config.session = ''; this.saveConfig(this.config);
          this.status = 'desconectado'; this._emit();
          return false;
        }
        if (this.status !== 'reconectando') return false;
        await this._afterLogin();
        return true;
      } catch (e) {
        if (this.status !== 'reconectando') return false;
        const seg = Math.min(5 * (t + 1), 30);
        this._semRede = true;
        this.log(`Sem conexão com o Telegram (${e.errorMessage || e.message}). Tentando de novo em ${seg}s...`);
        this._emit();
        await new Promise((res) => { this._acordar = res; setTimeout(res, seg * 1000); });
      } finally { this._semRede = this.status === 'reconectando' && this._semRede; }
    }
    return false;
  }

  /** "Entrar com outra conta" enquanto reconecta. */
  pararReconexao() {
    if (this.status !== 'reconectando') return;
    this.status = 'desconectado';
    if (this._acordar) this._acordar();
    if (this.tg) this.tg.disconnect();
    this._emit();
  }

  async sendCode(phone) {
    phone = normalizaTelefone(phone);
    this.cancelQr();
    this._newClient('');
    await this.tg.connect();
    const r = await this.tg.sendCode(phone);
    this.status = 'aguardando-codigo';
    this.log('Código enviado para', phone, r.viaApp ? '(no app do Telegram)' : '(por SMS)');
    this._emit();
    return r;
  }

  async signIn(code) {
    const r = await this.tg.signIn(code);
    if (r.needPassword) { this.status = 'aguardando-senha'; this._emit(); return r; }
    await this._afterLogin();
    return r;
  }

  async checkPassword(pw) {
    await this.tg.checkPassword(pw);
    await this._afterLogin();
    return { ok: true };
  }

  async _afterLogin() {
    this.qr = null;
    this.config.session = this.tg.sessionString();
    // com tempo limite: se o Telegram não responder (ex.: app fechado à força há pouco), tenta de novo
    this.user = await comTempo(this.tg.me(), 30000);
    this.log('Conectado como', this.user.name || this.user.phone);
    const ch = await comTempo(this.tg.ensureChannel(this.config.channel), 60000);
    if (ch.created) this.log('Canal privado criado:', ch.title);
    else this.log('Usando canal:', ch.title || this.config.channel?.title);
    this.config.channel = { id: ch.id, hash: ch.hash, title: ch.title || this.config.channel?.title || 'Jhobert - Drive Gram' };
    this.saveConfig(this.config);
    await this._loadIndex(ch.created);
    if (!this.config.avisosFixacaoLimpos) {
      this.tg.limparAvisosFixacao().then((n) => {
        this.config.avisosFixacaoLimpos = true; this.saveConfig(this.config);
        if (n) this.log(`${n} aviso(s) "fixou uma mensagem" apagado(s) do canal.`);
      }).catch((e) => this.log('Não consegui limpar os avisos de fixação:', e.message));
    }
    this.status = 'conectado';
    await this._startServer();
    this._iniciarTimers();
    this._emit();
    if (this.onLoggedIn) this.onLoggedIn();
  }

  async _loadIndex(fresh) {
    const hasLocal = this.index.load();
    if (fresh) { if (!hasLocal) this.index.saveNow(); return; }
    try {
      const remoto = await this.tg.findLatestIndex(hasLocal ? this.config.lastBackupMsgId : null);
      if (remoto && !remoto.igual) {
        if (!hasLocal) {
          this.index.fromJSON(remoto.data);
          this.index.saveNow();
          this._gravarBase(remoto.data);
          this.config.lastBackupMsgId = remoto.msgId;
          this.saveConfig(this.config);
          this.log(`Índice restaurado do Telegram (${this.index.stats().files} arquivos).`);
        } else this._aplicarRemoto(remoto);
      }
    } catch (e) { this.log('Não consegui ler o índice do canal:', e.message); }
    this.log(`Índice: ${this.index.stats().files} arquivos, ${this.index.stats().dirs} pastas.`);
  }

  // ---------- Vários computadores: o índice no canal é mesclado com o local ----------
  _arqBase() { return path.join(this.dataDir, 'indice-base.json'); }
  _lerBase() { try { return JSON.parse(fs.readFileSync(this._arqBase(), 'utf8')); } catch { return null; } }
  _gravarBase(json) { try { fs.writeFileSync(this._arqBase(), JSON.stringify(json)); } catch {} }

  /** Junta o índice que outro computador salvou no canal com o deste computador. */
  _aplicarRemoto(remoto) {
    const { json, igualAoRemoto } = mesclarIndices(this._lerBase(), this.index.toJSON(), remoto.data);
    const antes = this.index.stats().files;
    this.index.fromJSON(json);
    this.index.saveNow();
    this._gravarBase(remoto.data);
    this.config.lastBackupMsgId = remoto.msgId;
    this.saveConfig(this.config);
    if (!igualAoRemoto) this.index.changed(); // envia a versão juntada
    const depois = this.index.stats().files;
    this.log(`Mudanças de outro computador aplicadas (${depois - antes >= 0 ? '+' : ''}${depois - antes} arquivos).`);
    this._emit();
    // um aparelho com índice desatualizado pode "apagar" o que não conhecia: o que sumiu mas segue no canal volta
    // (apagar de verdade passa pela Lixeira ou apaga as mensagens, e isso a recuperação não desfaz)
    if (depois < antes) {
      this._serial(() => this._recuperarDoCanal())
        .then((n) => { if (n) this.index.changed(); })
        .catch((e) => this.log('Recuperação de arquivos do canal falhou:', e.message));
    }
  }

  _serial(fn) {
    const r = (this._fila || Promise.resolve()).then(fn, fn);
    this._fila = r.catch(() => {});
    return r;
  }

  /**
   * Arquivos que estão no canal (legenda "📁 caminho", com todas as partes) mas que nenhuma entrada do índice nem da
   * Lixeira usa voltam ao caminho original (ou a um nome livre). Só acrescenta; temporários ficam de fora.
   */
  async _recuperarDoCanal() {
    const usados = this.index.usedTags();
    const grupos = new Map(); // caminho|total -> { p, total, partes: [], mtime }
    for await (const { msg, info } of this.tg.varrerCanal(null, 0)) {
      if (!info || info.name === 'drivegram-indice.json') continue;
      const leg = String(msg.message || '');
      if (!leg.startsWith('📁 ')) continue;
      const m = leg.slice(2).trim().match(/^(.*?)(?: \(parte (\d+)\/(\d+)\))?$/);
      if (!m || !m[1].startsWith('/')) continue;
      const p = norm(m[1]), total = m[3] ? +m[3] : 1, i = m[2] ? +m[2] - 1 : 0;
      const k = p + '|' + total;
      if (!grupos.has(k)) grupos.set(k, { p, total, partes: [], mtime: 0 });
      const g = grupos.get(k);
      g.partes[i] = { msgId: msg.id, size: info.size, usado: usados.has('dg:' + msg.id) };
      g.mtime = Math.max(g.mtime, (msg.date || 0) * 1000);
    }
    let n = 0;
    for (const g of grupos.values()) {
      const ps = g.partes;
      if (ps.filter(Boolean).length !== g.total || ps.some((x) => x.usado)) continue; // incompleto ou já no índice
      const size = ps.reduce((s, x) => s + x.size, 0);
      if (ehTemporario(g.p, size)) continue;
      const pai = this.index.get(parentOf(g.p));
      if (pai && pai.type !== 'dir') continue;
      this.index.mkdirp(parentOf(g.p), true);
      const dest = caminhoLivre(this.index, g.p);
      this.index.putFile(dest, { size, parts: ps.map((x) => ({ msgId: x.msgId, size: x.size })), mtime: g.mtime });
      this.log('Recuperado do canal:', dest);
      n++;
    }
    this.log(`Recuperação do canal: ${n} arquivo(s) devolvido(s) ao índice.`);
    return n;
  }

  /** Procura no canal um índice mais novo salvo por outro computador. */
  buscarMudancas() {
    return this._serial(async () => {
      if (!this.tg || !this.tg.peer) return false;
      const remoto = await this.tg.findLatestIndex(this.config.lastBackupMsgId);
      this._ultimaBusca = Date.now();
      if (!remoto || remoto.igual) { this._emit(); return false; }
      this._aplicarRemoto(remoto);
      return true;
    });
  }

  // ---------- Sincronização com as conversas do Telegram ----------
  _syncInfo() {
    const sy = this.index.meta.sync || {};
    const chats = Object.values(sy.chats || {});
    return {
      rodando: !!this._sync, progresso: this._syncProg || null, ultimo: sy.ultimo || null,
      marcadas: chats.filter((c) => c.on).length, auto: this.config.syncAuto !== false, ultimaBusca: this._ultimaBusca || null,
      pastas: this.pastas.lista(),
    };
  }

  async listarConversas() {
    if (!this.tg) throw new Error('Conecte ao Telegram primeiro.');
    const pastaIds = new Set(Object.values(this.index.meta.pastas || {}).map((e) => String(e.ref.id)));
    const lista = (await this.tg.listarConversas()).filter((c) => !(c.ref.type === 'channel' && (pastaIds.has(String(c.ref.id)) || (c.kind === 'canal' && c.criador && c.privado))));
    const salvas = this.index.meta.sync?.chats;
    for (const c of lista) {
      const s = salvas?.[c.key];
      c.on = s ? !!s.on : (!salvas && (c.kind === 'salvas' || c.criador)); // 1ª vez: Mensagens Salvas + o que é seu
      c.jaSincronizada = !!(s && s.lastId);
    }
    return lista;
  }

  salvarSync({ conversas, auto }) {
    const meta = this.index.meta;
    meta.sync = meta.sync || {};
    meta.sync.chats = meta.sync.chats || {};
    for (const c of conversas || []) {
      const old = meta.sync.chats[c.key];
      if (old && !!old.on === !!c.on && old.title === c.title) continue;
      if (!old && !c.on) continue;
      meta.sync.chats[c.key] = { ...(old || {}), key: c.key, title: c.title, kind: c.kind, ref: c.ref, on: !!c.on, at: Date.now() };
    }
    if (auto !== undefined) { this.config.syncAuto = !!auto; this.saveConfig(this.config); }
    this.index.changed();
    return this._syncInfo();
  }

  /** Traz para a unidade os arquivos novos das conversas marcadas. */
  sincronizar() {
    if (this._sync) return this._sync;
    this._sync = (async () => {
      try {
        await this.buscarMudancas().catch((e) => this.log('Não consegui buscar mudanças:', e.message));
        await this.cicloPastas(true).catch((e) => this.log('Pastas:', e.errorMessage || e.message));
        const chats = Object.values(this.index.meta.sync?.chats || {}).filter((c) => c.on);
        if (!chats.length) { this.index.meta.sync = this.index.meta.sync || {}; this.index.meta.sync.ultimo = Date.now(); this.index.changed(); return 0; }
        this.log(`Sincronizando ${chats.length} conversa(s)...`);
        this._emit();
        const n = await importarConversas(this.tg, this.index, chats, {
          log: this.log,
          progresso: (pr) => { this._syncProg = pr; this._emit(); },
          cancelado: () => this._parando,
        });
        this.index.meta.sync.ultimo = Date.now();
        this.index.changed();
        this.log(`Sincronização concluída: ${n} arquivo(s) novo(s) na unidade (pasta Jhobert - Drive Gram).`);
        return n;
      } catch (e) {
        this.log('Falha na sincronização:', e.errorMessage || e.message);
        throw e;
      } finally { this._sync = null; this._syncProg = null; this._emit(); }
    })();
    return this._sync;
  }

  _iniciarTimers() {
    this._pararTimers();
    this._parando = false;
    // a cada abertura: devolve ao índice arquivos que estão no canal mas sumiram do índice (ex.: um aparelho com
    // índice desatualizado salvou por cima). Só acrescenta; Lixeira e temporários ficam de fora.
    this._tRecuperar = setTimeout(() => this.buscarMudancas().catch(() => {})
      .then(() => this._serial(() => this._recuperarDoCanal()))
      .then((n) => { if (n) this.index.changed(); })
      .catch((e) => this.log('Recuperação de arquivos do canal falhou (tenta de novo ao abrir):', e.message)), 30000);
    this._tBusca = setInterval(() => { if (!this._sync) this.buscarMudancas().catch((e) => this.log('Busca de mudanças falhou:', e.message)); }, 60 * 1000);
    const auto = () => { if (this.config.syncAuto !== false && this._syncInfo().marcadas) this.sincronizar().catch(() => {}); };
    this._tSync = setInterval(auto, 15 * 60 * 1000);
    this._tSync1 = setTimeout(auto, 20 * 1000);
    const pastas = () => { if (!this._sync) this.cicloPastas(false).catch((e) => this.log('Pastas:', e.errorMessage || e.message)); };
    this._tPastas = setInterval(pastas, 2 * 60 * 1000);
    this._tPastas1 = setTimeout(pastas, 10 * 1000);
    const expirar = () => this.recursos.expirar().catch((e) => this.log('Lixeira:', e.errorMessage || e.message));
    this._tLixeira = setInterval(expirar, 60 * 60 * 1000);
    this._tLixeira1 = setTimeout(expirar, 60 * 1000);
  }

  /** Pastas = canais: cria canais de pastas novas, detecta canais novos, traz o que chegou nos canais. */
  cicloPastas(completo) {
    return this._serial(async () => {
      if (!this.tg || !this.tg.peer) return;
      const meta = this.index.meta;
      if (!meta.pastasMigradas) { // versões antigas: as pastas que já existiam também ganham canal
        for (const n of this.index.list('/')) if (n.type === 'dir') { const t = this.pastas.topo(n.path); if (t) this.pastas.pendentes.add(t); }
        meta.pastasMigradas = true;
        this.index.changed();
      }
      await this.pastas.processarPendentes();
      await this.pastas.detectar();
      await this.pastas.importar();
      if (completo) await this.pastas.verificarApagados();
      this._emit();
    });
  }

  reativarPasta(chave) {
    const e = this.pastas.reativar(chave);
    this.log(`Pasta ${e.path} de volta na unidade (canal "${e.title}").`);
    this.cicloPastas(false).catch(() => {});
    return this._syncInfo();
  }

  /** Apaga do Telegram as mensagens que nenhum arquivo usa mais (só nos canais do Drive Gram). */
  async apagarOrfas(partes) { if (this.server && partes && partes.length) await this.server._deleteOrphans(partes); }

  _pararTimers() {
    this._parando = true;
    clearTimeout(this._tRecuperar);
    clearInterval(this._tBusca); clearInterval(this._tSync); clearTimeout(this._tSync1); clearInterval(this._tPastas); clearTimeout(this._tPastas1); clearInterval(this._tLixeira); clearTimeout(this._tLixeira1);
  }

  async _startServer() {
    if (this.server) return;
    this.token = crypto.randomBytes(24).toString('hex');
    const pa = this.pastas;
    this.server = new DriveServer({
      index: this.index, storage: this.tg, tmpDir: path.join(this.dataDir, 'temp'), token: this.token, log: this.log, onActivity: () => this._emit(),
      ganchos: {
        paraLixeira: (p) => this.recursos.paraLixeira(p),
        reaproveitar: (sha, size, p, ref) => this.recursos.reaproveitar(sha, size, p, ref),
        aoTerminar: (t, ok) => this.recursos.registrar(t, ok),
        canalPara: (p) => pa.canalPara(p), aoCriarPasta: (p) => pa.aoCriarPasta(p), aoMover: (a, b, c) => pa.aoMover(a, b, c), antesDeApagar: (p) => pa.antesDeApagar(p), aoListar: (arqs) => { if (this.tg) this.tg.preaquecer(arqs); this.miniaturas.priorizar(arqs); } },
    });
    await this.server.listen(0);
    this.log('Servidor local pronto na porta', this.server.port);
  }

  async mount(letter) {
    if (!this.server) throw new Error('Conecte ao Telegram primeiro.');
    if (this.mounter.letter) return this.state();
    if (process.platform === 'darwin') {
      const target = letter || this.config.letter || this.mounter.defaultMountPath();
      const r = await this.mounter.mount({ letter: target, port: this.server.port, token: this.token, label: 'Jhobert - Drive Gram', cacheSizeGB: this.config.cacheSizeGB });
      this.status = 'montado';
      this.log(`Unidade montada em ${r.mountPath || r.letter} (modo completo).`);
      this._emit();
      return this.state();
    }
    if (letter) { this.config.letter = letter; this.saveConfig(this.config); }
    else {
      // automático: usa a letra salva (padrão T) ou a primeira livre a partir do fim
      const livres = await freeLetters();
      const pref = this.config.letter || 'T';
      if (!livres.includes(pref) && livres.length) { this.config.letter = livres.includes('T') ? 'T' : livres[livres.length - 1]; this.saveConfig(this.config); }
    }
    const r = await this.mounter.mount({ letter: this.config.letter || 'T', port: this.server.port, token: this.token, label: 'Jhobert - Drive Gram', cacheSizeGB: this.config.cacheSizeGB });
    this.status = 'montado';
    if (r.mode === 'rclone' && this.config.miniaturas !== false) this.miniaturas.iniciar();
    this.log(`Unidade ${r.letter}: montada (${r.mode === 'rclone' ? 'modo completo' : 'modo nativo'}).`);
    this._emit();
    return this.state();
  }

  async unmount() {
    this.miniaturas.parar();
    await this.mounter.unmount();
    if (this.status === 'montado') this.status = 'conectado';
    this.log('Unidade desmontada.');
    this._emit();
  }

  async limparPrevias() {
    if (this.tg && this.tg.previas) await this.tg.previas.limpar();
    this.log('Cache de carregamento limpo.');
    this._emit();
  }

  /** Liga/desliga o pré-carregamento de ícones e miniaturas. */
  setMiniaturas(ligado) {
    this.config.miniaturas = !!ligado;
    this.saveConfig(this.config);
    if (!ligado) this.miniaturas.parar();
    else if (this.mounter.mode === 'rclone') this.miniaturas.iniciar(2000);
    this._emit();
  }

  setCacheSize(gb) {
    this.config.cacheSizeGB = Math.max(1, Math.min(500, Number(gb) || 10));
    this.saveConfig(this.config);
    this._emit();
  }

  _scheduleBackup() {
    clearTimeout(this._backupTimer);
    this._backupTimer = setTimeout(() => this.backupNow().catch((e) => this.log('Falha no backup do índice:', e.message)), 30000);
  }

  backupNow() {
    if (!this.tg || !this.tg.peer || this._backingUp) return Promise.resolve();
    this._backingUp = true;
    return this._serial(async () => {
      // antes de salvar, junta o que outro computador tenha mudado (para não apagar o trabalho dele)
      try {
        const remoto = await this.tg.findLatestIndex(this.config.lastBackupMsgId);
        if (remoto && !remoto.igual) this._aplicarRemoto(remoto);
      } catch (e) { this.log('Não consegui conferir o índice do canal:', e.message); }
      const old = this.config.lastBackupMsgId;
      const json = this.index.toJSON();
      const id = await this.tg.backupIndex(json, path.join(this.dataDir, 'temp'));
      clearTimeout(this._backupTimer); this._backupTimer = null;
      this.config.lastBackupMsgId = id;
      this.saveConfig(this.config);
      this._gravarBase(json);
      if (old && old !== id) await this.tg.deleteMessages([old]).catch(() => {});
      this.log('Índice salvo no Telegram (rev', this.index.rev + ').');
    }).finally(() => { this._backingUp = false; });
  }

  async logout() {
    await this.shutdown();
    if (this.tg) { await this.tg.connect().catch(() => {}); await this.tg.logout(); await this.tg.disconnect(); }
    this.config.session = ''; this.config.channel = null; this.config.lastBackupMsgId = null;
    this.saveConfig(this.config);
    try { fs.rmSync(path.join(this.dataDir, 'indice.json'), { force: true }); } catch {}
    try { fs.rmSync(this._arqBase(), { force: true }); } catch {}
    this.index._reset();
    this.user = null; this.status = 'desconectado';
    this._emit();
  }

  /**
   * Busca instantânea em memória por nome, extensão ou caminho, ignorando acentos e maiúsculas.
   */
  buscarArquivos({ termo = '', tipo = 'todos', ordem = 'recentes', limite = 150 } = {}) {
    const normBusca = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const tokens = normBusca(termo).trim().split(/\s+/).filter(Boolean);
    const tipoMap = {
      fotos: 'Fotos',
      videos: 'Vídeos',
      musicas: 'Músicas',
      documentos: 'Documentos',
      compactados: 'Compactados',
    };
    const matched = [];
    for (const n of this.index.nodes.values()) {
      if (n.path === '/') continue;
      const isDir = n.type === 'dir';
      const cat = isDir ? 'Pasta' : categoria(n.path, '');
      if (tipo === 'pastas') {
        if (!isDir) continue;
      } else if (tipo !== 'todos') {
        if (isDir) continue;
        if (tipo === 'outros') {
          if (cat !== 'Outros' && cat !== 'Programas') continue;
        } else if (cat !== tipoMap[tipo]) {
          continue;
        }
      }
      if (tokens.length) {
        const hay = normBusca(n.path);
        if (!tokens.every((t) => hay.includes(t))) continue;
      }
      matched.push({ n, cat });
    }
    if (ordem === 'maior') matched.sort((a, b) => (b.n.size || 0) - (a.n.size || 0));
    else if (ordem === 'nome') matched.sort((a, b) => a.n.path.localeCompare(b.n.path, 'pt-BR'));
    else matched.sort((a, b) => (b.n.mtime || 0) - (a.n.mtime || 0));

    const max = Math.max(1, Math.min(300, Number(limite) || 150));
    const itens = matched.slice(0, max).map(({ n, cat }) => ({
      path: n.path,
      name: path.posix.basename(n.path),
      parent: path.posix.dirname(n.path),
      type: n.type,
      size: n.size || 0,
      mtime: n.mtime || 0,
      cat,
    }));
    return { total: matched.length, itens };
  }

  /**
   * Envia arquivos locais direto para o Telegram e os adiciona no índice sem precisar copiar pelo mount.
   */
  async enviarArquivosLocais(arquivosLocais, pastaDestino = '/') {
    if (!this.tg || !this.tg.peer) throw new Error('Conecte ao Telegram primeiro.');
    const pasta = pastaDestino && pastaDestino.startsWith('/') ? pastaDestino : '/' + (pastaDestino || '');
    this.index.mkdirp(pasta, true);
    const tmpDir = path.join(this.dataDir, 'temp');
    fs.mkdirSync(tmpDir, { recursive: true });
    let enviados = 0;

    for (const arqPath of arquivosLocais || []) {
      let st;
      try { st = await fs.promises.stat(arqPath); } catch { continue; }
      if (!st.isFile()) continue;

      const nome = nomeSeguro(path.basename(arqPath), 'arquivo');
      const base = pasta === '/' ? `/${nome}` : `${pasta}/${nome}`;
      const dest = caminhoLivre(this.index, base);
      const id = crypto.randomBytes(4).toString('hex');
      const track = { id, type: 'enviando', name: path.posix.basename(dest), done: 0, total: st.size, started: Date.now() };
      this._uploadsDiretos.set(id, track);
      this._emit();

      let ref = null;
      let parts = [];
      let ok = false, sha256 = null, reuso = null;
      try {
        ref = await this.pastas.canalPara(dest);
        if (st.size) { sha256 = await hashArquivo(arqPath); reuso = await this.recursos.reaproveitar(sha256, st.size, dest, ref); }
        if (reuso) { parts = reuso; track.done = st.size; track.dedup = true; } else if (st.size === 0) {
          // arquivo vazio não precisa de upload no Telegram
        } else if (st.size <= PART_SIZE) {
          const r = await this.tg.uploadFile(arqPath, path.posix.basename(dest), `📁 ${dest}`, (frac) => {
            track.done = Math.round(frac * st.size);
            if (Date.now() - (track.aviso || 0) > 400) { track.aviso = Date.now(); this._emit(); }
          }, ref);
          parts.push(ref ? { msgId: r.msgId, size: st.size, chat: ref, dono: true } : { msgId: r.msgId, size: st.size });
        } else {
          const totalParts = Math.ceil(st.size / PART_SIZE);
          let sent = 0;
          for (let i = 0; i < totalParts; i++) {
            const start = i * PART_SIZE;
            const end = Math.min(start + PART_SIZE, st.size) - 1;
            const pSize = end - start + 1;
            const tmpPart = path.join(tmpDir, `up-${id}-${i}.part`);
            await new Promise((resolve, reject) => {
              const rs = fs.createReadStream(arqPath, { start, end });
              const ws = fs.createWriteStream(tmpPart);
              rs.on('error', reject);
              ws.on('error', reject);
              ws.on('finish', resolve);
              rs.pipe(ws);
            });
            try {
              const partName = `${path.posix.basename(dest)}.parte${String(i + 1).padStart(3, '0')}`;
              const caption = `📁 ${dest} (parte ${i + 1}/${totalParts})`;
              const r = await this.tg.uploadFile(tmpPart, partName, caption, (frac) => {
                track.done = sent + Math.round(frac * pSize);
                if (Date.now() - (track.aviso || 0) > 400) { track.aviso = Date.now(); this._emit(); }
              }, ref);
              sent += pSize;
              parts.push(ref ? { msgId: r.msgId, size: pSize, chat: ref, dono: true } : { msgId: r.msgId, size: pSize });
            } finally {
              fs.rmSync(tmpPart, { force: true });
            }
          }
        }
        this.index.putFile(dest, { size: st.size, parts, mtime: st.mtimeMs || Date.now(), sha256 });
        enviados++;
        ok = true;
      } catch (e) {
        if (parts.length && !reuso) this.tg.deleteMessages(parts.map((x) => x.msgId), ref).catch(() => {});
        throw e;
      } finally {
        this.recursos.registrar(track, ok);
        this._uploadsDiretos.delete(id);
        this._emit();
      }
    }
    if (enviados) this.log(`${enviados} arquivo(s) enviado(s) direto para ${pasta}.`);
    return { enviados };
  }

  async shutdown() {
    this._pararTimers();
    this.miniaturas.parar();
    await this.mounter.unmount().catch(() => {});
    if (this.index.rev && this._backupTimer) { clearTimeout(this._backupTimer); this._backupTimer = null; await this.backupNow().catch(() => {}); }
    try { this.index.saveNow(); } catch {}
    this.recursos.salvarHist();
    if (this.server) { await this.server.close(); this.server = null; }
    if (this.status === 'montado') this.status = 'conectado';
  }
}

module.exports = { Engine, normalizaTelefone };
