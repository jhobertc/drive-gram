'use strict';
// Motor do Drive Gram no Android. Usa o mesmo código do desktop (Telegram, índice, mescla entre aparelhos,
// lixeira, histórico); só não monta unidade: os arquivos aparecem na tela do app.
const fs = require('fs'); // = shim-fs.js
const { TelegramStorage } = require('../../app_src/src/telegram');
const { IndexStore, keyOf, parentOf, baseOf, norm } = require('../../app_src/src/index-store');
const { mesclarIndices, nomeSeguro, caminhoLivre, categoria, PASTA_RAIZ } = require('../../app_src/src/sync');
const { Recursos, velocidade } = require('../../app_src/src/recursos');
const { PoolEnvio, TRABALHADORES } = require('./envio-pool');

const PART_SIZE = 1900 * 1024 * 1024; // igual ao webdav.js: abaixo do limite de 2 GB por arquivo do Telegram
const CHUNK = 1024 * 1024;            // igual ao telegram.js (máximo do upload.GetFile)
const PARALELO_DOWN = 6;
const DADOS = '/dados';

/* global __CHAVE__ */
function chaveEmbutida() {
  const K = Buffer.from('DriveGram-ApiKey'); // mesma ofuscação do chave-api.js
  const b = Buffer.from(__CHAVE__, 'base64');
  return JSON.parse(Buffer.from(Array.from(b, (x, i) => x ^ K[i % K.length])).toString('utf8'));
}

const lerJSON = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };

function mensagemErro(e) {
  const m = (e && (e.errorMessage || e.message)) || String(e);
  if (/PHONE_CODE_INVALID/.test(m)) return 'Código errado. Confira e digite de novo.';
  if (/PHONE_CODE_EXPIRED/.test(m)) return 'O código expirou. Peça outro.';
  if (/PASSWORD_HASH_INVALID/.test(m)) return 'Senha de verificação em duas etapas errada.';
  if (/PHONE_NUMBER_INVALID/.test(m)) return 'Número inválido. Use o formato +55 11 91234-5678.';
  if (/FLOOD_WAIT/.test(m)) return `Muitas tentativas. Espere ${Math.ceil((e.seconds || 60) / 60)} min e tente de novo.`;
  return m;
}

class Motor {
  constructor(aoMudar) {
    this.aoMudar = aoMudar;
    this.dataDir = DADOS;
    this.config = lerJSON('dg:config') || {};
    this.index = new IndexStore(DADOS + '/indice.json');
    this.index.onChange = () => { this._agendarBackup(); this._emit(); };
    this.recursos = new Recursos(this);
    this.pastas = { topo: () => null, pendentes: new Set(), _agendar() {} }; // canais das pastas: o computador cuida
    this.status = 'iniciando';
    this.erro = '';
    this.ativ = new Map();
    this.logs = [];
    this._n = 0;
  }

  log(...a) {
    const l = `[${new Date().toLocaleTimeString('pt-BR')}] ${a.join(' ')}`;
    this.logs.push(l); if (this.logs.length > 200) this.logs.shift();
    console.log(l);
  }
  saveConfig() { localStorage.setItem('dg:config', JSON.stringify(this.config)); }
  _set(status, erro = '') { this.status = status; this.erro = erro; this._emit(); }
  _emit() { if (this._tEmit) return; this._tEmit = setTimeout(() => { this._tEmit = null; this.aoMudar(this.estado()); }, 150); }

  estado() {
    return {
      status: this.status, erro: this.erro, me: this.me || null, rev: this.index.rev,
      lixeira: this.recursos.lista().length, salvando: !!this._tBackup || !!this._salvando,
      atividade: [...this.ativ.values()].map((t) => ({ id: t.id, type: t.type, name: t.name, done: t.done, total: t.total, ...velocidade(t) })),
    };
  }

  /** Envio em Web Workers (cifra em vários núcleos); sem Worker, ou se ele não carregar, segue na thread da tela. */
  _usarWorkers() {
    if (typeof Worker === 'undefined') return;
    const tg = this.tg, pool = new PoolEnvio(tg);
    const direto = tg._mandarParte.bind(tg), fechar = tg._fecharConexoesUp.bind(tg);
    pool.aoQuebrar = (m) => this.log('Workers de envio indisponíveis (' + m + '); enviando pela tela.');
    let avisou = false;
    tg._mandarParte = (p, n) => {
      if (pool.quebrado) return direto(p, n);
      if (!avisou) { avisou = true; this.log(`Envio em ${TRABALHADORES} workers (cifra em vários núcleos).`); }
      return pool.mandar(p, n);
    };
    tg._fecharConexoesUp = () => { fechar(); pool.fechar(); };
    this._pool = pool;
  }

  // ---------- login ----------
  async iniciar() {
    this.log('Drive Gram Android, versão de ' + (typeof __VERSAO__ !== 'undefined' ? __VERSAO__ : 'teste') + '.');
    const k = chaveEmbutida();
    this.tg = new TelegramStorage({ apiId: k.apiId, apiHash: k.apiHash, session: this.config.session || '', log: (...a) => this.log(...a) });
    this._usarWorkers();
    this._set('conectando');
    try {
      await this.tg.connect();
      if (this.config.session && await this.tg.sessaoValida()) return await this._depoisDoLogin();
      this.config.session = ''; this.saveConfig();
      this._set('telefone');
    } catch (e) { this.log('Falha ao conectar:', mensagemErro(e)); this._set('erro', 'Sem conexão com o Telegram. ' + mensagemErro(e)); }
  }

  async telefone(numero) {
    const n = String(numero || '').replace(/[^\d+]/g, '');
    try { await this.tg.sendCode(n.startsWith('+') ? n : '+' + n); this._set('codigo'); } catch (e) { this._set('telefone', mensagemErro(e)); }
  }
  async codigo(c) {
    try { const r = await this.tg.signIn(c); if (r.needPassword) this._set('senha'); else await this._depoisDoLogin(); } catch (e) { this._set('codigo', mensagemErro(e)); }
  }
  voltarTelefone() { this._set('telefone'); }
  async senha(s) {
    try { await this.tg.checkPassword(s); await this._depoisDoLogin(); } catch (e) { this._set('senha', mensagemErro(e)); }
  }

  async _depoisDoLogin() {
    this._set('carregando');
    try {
      this.config.session = this.tg.sessionString();
      this.saveConfig();
      this.me = await this.tg.me();
      const ch = await this.tg.ensureChannel(this.config.channel);
      this.config.channel = { id: ch.id, hash: ch.hash, title: ch.title };
      this.saveConfig();
      const temLocal = this.index.load();
      const remoto = await this.tg.findLatestIndex(temLocal ? this.config.lastBackupMsgId : null);
      if (remoto && !remoto.igual) {
        if (temLocal) this._aplicarRemoto(remoto);
        else {
          this.index.fromJSON(remoto.data);
          this.index.saveNow();
          this._gravarBase(remoto.data);
          this.config.lastBackupMsgId = remoto.msgId; this.saveConfig();
        }
      }
      this.log(`Índice: ${this.index.stats().files} arquivos.`);
      clearInterval(this._tBusca);
      this._tBusca = setInterval(() => { if (!document.hidden) this.buscarMudancas().catch(() => {}); }, 60000);
      this._set('pronto');
    } catch (e) { this.log('Falha ao carregar:', mensagemErro(e)); this._set('erro', mensagemErro(e)); }
  }

  async sair() {
    try { await this.tg.logout(); } catch {}
    for (const k of Object.keys(localStorage)) if (k.startsWith('dg:') || k.startsWith('fs:')) localStorage.removeItem(k);
    location.reload();
  }

  // ---------- índice entre aparelhos (igual ao engine.js do desktop) ----------
  _gravarBase(json) { try { fs.writeFileSync(DADOS + '/indice-base.json', JSON.stringify(json)); } catch {} }
  _lerBase() { try { return JSON.parse(fs.readFileSync(DADOS + '/indice-base.json', 'utf8')); } catch { return null; } }

  _aplicarRemoto(remoto) {
    const { json, igualAoRemoto } = mesclarIndices(this._lerBase(), this.index.toJSON(), remoto.data);
    this.index.fromJSON(json);
    this.index.saveNow();
    this._gravarBase(remoto.data);
    this.config.lastBackupMsgId = remoto.msgId; this.saveConfig();
    if (!igualAoRemoto) this.index.changed();
    this._emit();
  }

  _serial(fn) { const r = (this._fila || Promise.resolve()).then(fn, fn); this._fila = r.catch(() => {}); return r; }

  buscarMudancas() {
    return this._serial(async () => {
      if (!this.tg || !this.tg.peer) return;
      const remoto = await this.tg.findLatestIndex(this.config.lastBackupMsgId);
      if (remoto && !remoto.igual) this._aplicarRemoto(remoto);
    });
  }

  _agendarBackup() { clearTimeout(this._tBackup); this._tBackup = setTimeout(() => this.salvarIndice().catch((e) => this.log('Falha ao salvar o índice:', mensagemErro(e))), 8000); }

  /** Junta o que outro aparelho mudou e salva o índice no canal (o anterior é apagado). */
  salvarIndice() {
    clearTimeout(this._tBackup); this._tBackup = null;
    if (!this.tg || !this.tg.peer) return Promise.resolve();
    return this._serial(async () => {
      this._salvando = true; this._emit();
      try {
        const remoto = await this.tg.findLatestIndex(this.config.lastBackupMsgId);
        if (remoto && !remoto.igual) this._aplicarRemoto(remoto);
        clearTimeout(this._tBackup); this._tBackup = null;
        const velho = this.config.lastBackupMsgId;
        const json = this.index.toJSON();
        const id = await this.tg.backupIndex(json, DADOS + '/temp');
        this.config.lastBackupMsgId = id; this.saveConfig();
        this._gravarBase(json);
        if (velho && velho !== id) await this.tg.deleteMessages([velho]).catch(() => {});
        this.log('Índice salvo no Telegram (rev', json.rev + ').');
      } finally { this._salvando = false; this._emit(); }
    });
  }

  // ---------- arquivos ----------
  listar(pasta) {
    return this.index.list(pasta).sort((a, b) => (a.type === b.type ? baseOf(a.path).localeCompare(baseOf(b.path), 'pt-BR', { numeric: true }) : a.type === 'dir' ? -1 : 1));
  }

  buscar(termo) {
    const sem = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const tokens = sem(termo).split(/\s+/).filter(Boolean);
    if (!tokens.length) return [];
    const r = [];
    for (const n of this.index.nodes.values()) {
      if (n.path === '/') continue;
      const alvo = sem(n.path);
      if (tokens.every((t) => alvo.includes(t))) r.push(n);
      if (r.length >= 300) break;
    }
    return r;
  }

  /** Arquivos mais novos primeiro (aba Recentes); com cat, só dessa categoria (Fotos, Vídeos...). */
  recentes(cat, limite = 200) {
    const r = [];
    for (const n of this.index.nodes.values()) if (n.type === 'file' && (!cat || categoria(n.path, '') === cat)) r.push(n);
    return r.sort((a, b) => (b.mtime || 0) - (a.mtime || 0)).slice(0, limite);
  }

  novaPasta(pasta, nome) {
    const n = nomeSeguro(nome, '');
    if (!n) throw new Error('Digite um nome.');
    return this.index.mkdir(pasta === '/' ? `/${n}` : `${pasta}/${n}`);
  }

  _ehCanal(p) { const n = norm(p); return parentOf(n) === '/' && !!(this.index.meta.pastas || {})[keyOf(n)]; }

  renomear(p, novo) {
    const n = nomeSeguro(novo, '');
    if (!n) throw new Error('Digite um nome.');
    if (this._ehCanal(p)) throw new Error('Essa pasta é um canal do Telegram: renomeie pelo computador.');
    const pai = parentOf(p);
    return this.index.move(p, pai === '/' ? `/${n}` : `${pai}/${n}`, false);
  }

  /** Vai para a Lixeira (as mensagens ficam no Telegram, dá para restaurar). */
  apagar(p) {
    if (keyOf(p) === keyOf(PASTA_RAIZ)) throw new Error('A pasta das conversas importadas é gerenciada pelo computador.');
    if (!this.recursos.paraLixeira(p)) this.index.remove(p); // vazio ou temporário: só sai do índice
  }

  /** Canal onde guardar um arquivo novo (pasta da raiz que é canal); null = canal principal. */
  _canalDa(dest) {
    const seg = norm(dest).split('/')[1];
    if (!seg || norm(dest) === '/' + seg) return null;
    const e = (this.index.meta.pastas || {})[keyOf('/' + seg)];
    return e && !e.off && e.ref ? e.ref : null;
  }

  _novaAtiv(type, name, total) {
    const t = { id: String(++this._n), type, name, done: 0, total, started: Date.now() };
    this.ativ.set(t.id, t);
    if (typeof Android !== 'undefined') Android.manterAcordado(true);
    this._emit();
    return t;
  }
  _fimAtiv(t) {
    this.ativ.delete(t.id);
    if (!this.ativ.size && typeof Android !== 'undefined') Android.manterAcordado(false);
    this._emit();
  }

  async enviar(arquivos, pasta) {
    let ok = 0;
    const erros = [];
    for (const f of arquivos) {
      try { await this._enviarUm(f, pasta); ok++; } catch (e) { erros.push(`${f.name}: ${mensagemErro(e)}`); this.log('Falha ao enviar', f.name, mensagemErro(e)); }
    }
    return { ok, erros };
  }

  /** exato: caminho final (salvo por outro app pelo provedor); se já existe, a versão antiga vai para a Lixeira. */
  async _enviarUm(f, pasta, exato) {
    const nome = nomeSeguro(f.name, 'arquivo');
    this.index.mkdirp(pasta, true);
    const dest = exato || caminhoLivre(this.index, pasta === '/' ? `/${nome}` : `${pasta}/${nome}`);
    const ref = this._canalDa(dest);
    const t = this._novaAtiv('enviando', baseOf(dest), f.size);
    this.log('Enviando', dest, `(${(f.size / 1048576).toFixed(1)} MB)`);
    const parts = [];
    try {
      const total = Math.ceil(f.size / PART_SIZE);
      let feito = 0;
      for (let i = 0; i < total; i++) {
        const pedaco = total === 1 ? f : f.slice(i * PART_SIZE, Math.min((i + 1) * PART_SIZE, f.size));
        const vp = `/up/${t.id}-${i}`;
        fs.registrar(vp, pedaco);
        try {
          const nomeP = total === 1 ? baseOf(dest) : `${baseOf(dest)}.parte${String(i + 1).padStart(3, '0')}`;
          const leg = total === 1 ? `📁 ${dest}` : `📁 ${dest} (parte ${i + 1}/${total})`;
          const r = await this.tg.uploadFile(vp, nomeP, leg, (fr) => { t.done = feito + Math.round(fr * pedaco.size); this._emit(); }, ref);
          parts.push(ref ? { msgId: r.msgId, size: pedaco.size, chat: ref, dono: true } : { msgId: r.msgId, size: pedaco.size });
          feito += pedaco.size;
        } finally { fs.soltar(vp); }
      }
      this.index.mkdirp(parentOf(dest), true);
      if (exato && this.index.get(dest)) this.apagar(dest);
      this.index.putFile(dest, { size: f.size, parts, mtime: f.lastModified || Date.now() });
      t.done = f.size;
      this.recursos.registrar(t, true);
      this.log('Enviado', dest, `(${(f.size / 1048576 / Math.max(0.001, (Date.now() - t.started) / 1000)).toFixed(1)} MB/s em média)`);
    } catch (e) {
      if (parts.length) this.tg.deleteMessages(parts.map((x) => x.msgId), ref).catch(() => {});
      t.erro = true; this.recursos.registrar(t, false);
      throw e;
    } finally { this._fimAtiv(t); }
  }

  /** Baixa para Downloads/Drive Gram e abre com o app do celular. destino: id de um arquivo já aberto pelo Java (provedor). */
  async baixar(p, destino) {
    const n = this.index.get(p);
    if (!n || n.type !== 'file') throw new Error('Arquivo não encontrado.');
    const nome = baseOf(n.path);
    const id = destino != null ? destino : Android.criar(nome, Android.mimeDe(nome));
    if (id < 0) throw new Error('Não consegui criar o arquivo em Downloads.');
    const t = this._novaAtiv('baixando', nome, n.size);
    try {
      for (const part of n.parts || []) {
        const st = {};
        const offs = [];
        for (let o = 0; o < part.size; o += CHUNK) offs.push(o);
        const fila = new Map();
        let prox = 0;
        for (let i = 0; i < offs.length; i++) {
          for (; prox < offs.length && prox < i + PARALELO_DOWN; prox++) {
            const pr = this.tg._getChunk(part, offs[prox], st);
            pr.catch(() => {});
            fila.set(prox, pr);
          }
          const buf = await fila.get(i);
          fila.delete(i);
          if (!Android.escrever(id, Buffer.from(buf).toString('base64'))) throw new Error('Falha ao gravar no celular (sem espaço?).');
          t.done += buf.length;
          this._emit();
        }
      }
      const uri = Android.concluir(id);
      this.recursos.registrar(t, true);
      return uri;
    } catch (e) {
      Android.cancelar(id);
      t.erro = true; this.recursos.registrar(t, false);
      throw e;
    } finally { this._fimAtiv(t); }
  }
}

module.exports = { Motor, mensagemErro };
