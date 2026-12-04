'use strict';
// Recursos extras do Drive Gram:
//  - Lixeira: arquivos apagados ficam guardados (as mensagens continuam no Telegram) e podem ser restaurados.
//  - Duplicados: SHA-256 dos arquivos novos; arquivo idêntico é reaproveitado sem reenviar.
//  - Histórico de transferências com velocidade.
//  - Armazenamento por categoria e limpeza do cache local.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { norm, keyOf, parentOf, baseOf } = require('./index-store');
const { categoria, caminhoLivre } = require('./sync');

const DIA = 24 * 60 * 60 * 1000;

// ---------- utilidades ----------
function hashArquivo(arq) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const rs = fs.createReadStream(arq, { highWaterMark: 4 * 1024 * 1024 });
    rs.on('error', reject);
    rs.on('data', (c) => h.update(c));
    rs.on('end', () => resolve(h.digest('hex')));
  });
}

async function tamanhoPasta(dir) {
  let total = 0, arquivos = 0;
  async function walk(d) {
    let ents;
    try { ents = await fs.promises.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) { try { total += (await fs.promises.stat(p)).size; arquivos++; } catch {} }
    }
  }
  await walk(dir);
  return { bytes: total, arquivos };
}

/** Arquivos temporários de programas (não vão para a lixeira). */
function ehTemporario(p, size) {
  const b = baseOf(p);
  if (!size) return true;
  return /^~\$|^\.~|^~.*\.tmp$|\.tmp$|\.crdownload$|\.part$|\.download$|^\.goutputstream/i.test(b);
}

// ---------- velocidade ----------
function velocidade(t) {
  const now = Date.now();
  if (!t._vt) { t._vt = t.started || now; t._vd = 0; t.vel = 0; }
  const dt = now - t._vt;
  if (dt >= 800) {
    const inst = ((t.done || 0) - t._vd) / (dt / 1000);
    t.vel = t.vel ? t.vel * 0.6 + inst * 0.4 : inst;
    t._vt = now; t._vd = t.done || 0;
  }
  const vel = Math.max(0, t.vel || 0);
  const resta = t.total ? Math.max(0, t.total - (t.done || 0)) : 0;
  return { vel, eta: vel > 1 && t.total ? Math.round(resta / vel) : null };
}

class Recursos {
  /** @param {import('./engine').Engine} engine */
  constructor(engine) {
    this.e = engine;
    this.arqHist = path.join(engine.dataDir, 'historico.json');
    this.hist = [];
    try { const j = JSON.parse(fs.readFileSync(this.arqHist, 'utf8')); if (Array.isArray(j)) this.hist = j.slice(-300); } catch {}
  }

  get index() { return this.e.index; }
  log(...a) { this.e.log(...a); }

  // ---------- histórico ----------
  registrar(t, ok = true) {
    if (!t) return;
    if (t.type === 'recebendo') return;
    if (t.type === 'baixando' && (t.done || 0) < 8 * 1024 * 1024) return; // leituras pequenas (miniaturas)
    const ms = Math.max(1, Date.now() - (t.started || Date.now()));
    const bytes = t.type === 'baixando' ? (t.done || 0) : (t.total || t.done || 0);
    this.hist.push({ tipo: t.type, nome: t.name, bytes, ms, vel: Math.round(bytes / (ms / 1000)), em: Date.now(), ok: ok && !t.erro, dedup: !!t.dedup });
    if (this.hist.length > 300) this.hist.splice(0, this.hist.length - 300);
    clearTimeout(this._tHist);
    this._tHist = setTimeout(() => this.salvarHist(), 2000);
  }
  salvarHist() { try { fs.writeFileSync(this.arqHist, JSON.stringify(this.hist)); } catch {} }
  historico() {
    const h = this.hist.slice().reverse();
    const hoje = Date.now() - DIA;
    const ult = this.hist.filter((x) => x.em >= hoje && x.ok);
    return {
      itens: h.slice(0, 150),
      resumo: {
        enviadosHoje: ult.filter((x) => x.tipo === 'enviando').reduce((s, x) => s + x.bytes, 0),
        baixadosHoje: ult.filter((x) => x.tipo === 'baixando').reduce((s, x) => s + x.bytes, 0),
        arquivosHoje: ult.length,
        economizado: this.hist.filter((x) => x.dedup).reduce((s, x) => s + x.bytes, 0),
      },
    };
  }
  limparHistorico() { this.hist = []; this.salvarHist(); return true; }

  // ---------- lixeira ----------
  lista() { const m = this.index.meta; if (!Array.isArray(m.lixeira)) m.lixeira = []; return m.lixeira; }

  /** Tira p da unidade e guarda na lixeira (sem apagar nada do Telegram). Retorna true se guardou. */
  paraLixeira(p) {
    const node = this.index.get(p);
    if (!node || node.path === '/') return false;
    const nodes = [];
    const walk = (k) => {
      const nd = this.index.nodes.get(k);
      if (!nd) return;
      nodes.push(JSON.parse(JSON.stringify(nd)));
      if (nd.type === 'dir') for (const c of this.index.children.get(k) || []) walk(c);
    };
    walk(keyOf(p));
    const size = nodes.reduce((s, n) => s + (n.type === 'file' ? n.size || 0 : 0), 0);
    const arquivos = nodes.filter((n) => n.type === 'file').length;
    if (node.type === 'file' && ehTemporario(node.path, size)) return false;
    if (node.type === 'dir' && arquivos === 0) return false;
    const entrada = { id: crypto.randomBytes(6).toString('hex'), path: node.path, type: node.type, size, arquivos, em: Date.now(), nodes };
    this.lista().push(entrada);
    this.index.remove(p); // usedTags() continua contando as partes da lixeira
    this.log(`"${baseOf(node.path)}" foi para a Lixeira (${arquivos} arquivo(s)). Dá para restaurar por ${this.dias()} dias.`);
    return true;
  }

  dias() { return Math.max(1, Number(this.e.config.lixeiraDias) || 30); }

  lixeira() {
    return this.lista().slice().sort((a, b) => b.em - a.em).map((x) => ({
      id: x.id, path: x.path, nome: baseOf(x.path), pasta: parentOf(x.path), type: x.type, size: x.size, arquivos: x.arquivos, em: x.em,
      expira: x.em + this.dias() * DIA,
    }));
  }

  restaurar(id) {
    const l = this.lista();
    const i = l.findIndex((x) => x.id === id);
    if (i < 0) throw new Error('Item não está mais na lixeira.');
    const x = l[i];
    let dest = norm(x.path);
    const pai = parentOf(dest);
    const pn = this.index.get(pai);
    if (pn && pn.type !== 'dir') throw new Error(`Existe um arquivo no lugar da pasta ${pai}.`);
    this.index.mkdirp(pai, true);
    dest = caminhoLivre(this.index, dest);
    const raiz = x.nodes[0].path;
    const ordenados = x.nodes.slice().sort((a, b) => a.path.length - b.path.length);
    for (const n of ordenados) {
      const np = dest + n.path.slice(raiz.length);
      if (n.type === 'dir') this.index.mkdirp(np, true);
      else this.index.putFile(np, { size: n.size, parts: n.parts || [], mtime: n.mtime, sha256: n.sha256 });
    }
    l.splice(i, 1);
    this.index.changed();
    const top = this.e.pastas.topo(dest);
    if (top) { this.e.pastas.pendentes.add(top); this.e.pastas._agendar(); }
    this.log(`"${baseOf(dest)}" restaurado da Lixeira para ${pai === '/' ? 'a raiz' : pai}.`);
    return { path: dest };
  }

  async apagarDefinitivo(ids) {
    const l = this.lista();
    const alvo = new Set(Array.isArray(ids) ? ids : [ids]);
    const partes = [];
    let n = 0;
    for (let i = l.length - 1; i >= 0; i--) {
      if (!alvo.has(l[i].id)) continue;
      for (const nd of l[i].nodes) if (nd.type === 'file') partes.push(...(nd.parts || []));
      l.splice(i, 1);
      n++;
    }
    if (!n) return 0;
    this.index.changed();
    await this.e.apagarOrfas(partes); // só apaga mensagens que nenhum outro arquivo usa
    this.log(`${n} item(ns) apagado(s) de vez da Lixeira.`);
    return n;
  }

  esvaziar() { return this.apagarDefinitivo(this.lista().map((x) => x.id)); }

  /** Apaga de vez o que está há mais tempo que o limite. */
  async expirar() {
    const lim = Date.now() - this.dias() * DIA;
    const velhos = this.lista().filter((x) => x.em < lim).map((x) => x.id);
    if (velhos.length) await this.apagarDefinitivo(velhos);
  }

  // ---------- duplicados ----------
  /** Arquivo idêntico (mesmo SHA-256 e tamanho) já existente no índice. */
  achaIdentico(sha, size, ignorar) {
    if (!sha || !size) return null;
    for (const n of this.index.nodes.values()) {
      if (n.type !== 'file' || n.sha256 !== sha || n.size !== size || !(n.parts || []).length) continue;
      if (ignorar && keyOf(n.path) === keyOf(ignorar)) continue;
      return n;
    }
    return null;
  }

  /**
   * Reaproveita as mensagens de um arquivo idêntico para guardar em `dest` (canal `ref`), sem reenviar.
   * Mesmo canal: aponta para as mesmas mensagens. Outro canal: encaminha (instantâneo no Telegram).
   * Retorna as partes novas ou null.
   */
  async reaproveitar(sha, size, dest, ref) {
    const n = this.achaIdentico(sha, size, dest);
    if (!n || !this.e.tg) return null;
    const mesmoCanal = (pt) => (ref ? pt.chat && pt.chat.type === 'channel' && String(pt.chat.id) === String(ref.id) : !pt.chat);
    try {
      if (n.parts.every(mesmoCanal)) {
        this.log(`"${baseOf(dest)}" é idêntico a ${n.path}: reaproveitado sem reenviar.`);
        return JSON.parse(JSON.stringify(n.parts));
      }
      const novas = [];
      for (const pt of n.parts) {
        const [id] = await this.e.tg.encaminhar(pt.chat || null, [pt.msgId], ref);
        if (!id) throw new Error('encaminhamento falhou');
        novas.push(ref ? { msgId: id, size: pt.size, chat: ref, dono: true } : { msgId: id, size: pt.size });
      }
      this.log(`"${baseOf(dest)}" é idêntico a ${n.path}: copiado no Telegram sem reenviar.`);
      return novas;
    } catch (e) {
      this.log('Não consegui reaproveitar o arquivo idêntico, enviando normalmente:', e.errorMessage || e.message);
      return null;
    }
  }

  duplicados() {
    const porHash = new Map();
    const porNome = new Map();
    for (const n of this.index.nodes.values()) {
      if (n.type !== 'file' || !n.size) continue;
      if (n.sha256) {
        const k = n.sha256 + ':' + n.size;
        if (!porHash.has(k)) porHash.set(k, []);
        porHash.get(k).push(n);
      }
      const k2 = baseOf(n.path).toLowerCase() + ':' + n.size;
      if (!porNome.has(k2)) porNome.set(k2, []);
      porNome.get(k2).push(n);
    }
    const grupos = [];
    const vistos = new Set();
    const add = (lista, certeza) => {
      const ord = lista.slice().sort((a, b) => (a.ctime || a.mtime || 0) - (b.ctime || b.mtime || 0));
      for (const n of ord) vistos.add(keyOf(n.path));
      grupos.push({
        certeza, size: ord[0].size, nome: baseOf(ord[0].path),
        desperdicio: ord[0].size * (ord.length - 1),
        itens: ord.map((n) => ({ path: n.path, pasta: parentOf(n.path), mtime: n.mtime })),
      });
    };
    for (const l of porHash.values()) if (l.length > 1) add(l, 'idêntico');
    for (const l of porNome.values()) {
      const resto = l.filter((n) => !vistos.has(keyOf(n.path)));
      if (resto.length > 1) add(resto, 'mesmo nome e tamanho');
    }
    grupos.sort((a, b) => b.desperdicio - a.desperdicio);
    return { grupos: grupos.slice(0, 200), total: grupos.length, desperdicio: grupos.reduce((s, g) => s + g.desperdicio, 0) };
  }

  /** Manda para a lixeira as cópias (mantém o primeiro caminho). */
  removerCopias(paths) {
    let n = 0;
    for (const p of paths || []) {
      const nd = this.index.get(p);
      if (!nd || nd.type !== 'file') continue;
      if (!this.paraLixeira(p)) { this.index.remove(p); }
      n++;
    }
    return n;
  }

  // ---------- armazenamento ----------
  async armazenamento() {
    const cats = {};
    const maiores = [];
    for (const n of this.index.nodes.values()) {
      if (n.type !== 'file') continue;
      const c = categoria(n.path, '');
      const cat = c === 'Programas' ? 'Programas' : c;
      cats[cat] = cats[cat] || { arquivos: 0, bytes: 0 };
      cats[cat].arquivos++; cats[cat].bytes += n.size || 0;
      maiores.push(n);
    }
    maiores.sort((a, b) => (b.size || 0) - (a.size || 0));
    const dd = this.e.dataDir;
    const [vfs, previas, temp] = await Promise.all([
      tamanhoPasta(path.join(dd, 'cache')),
      tamanhoPasta(path.join(dd, 'previas')),
      tamanhoPasta(path.join(dd, 'temp')),
    ]);
    const lix = this.lista();
    return {
      categorias: Object.entries(cats).map(([nome, v]) => ({ nome, ...v })).sort((a, b) => b.bytes - a.bytes),
      maiores: maiores.slice(0, 12).map((n) => ({ path: n.path, nome: baseOf(n.path), pasta: parentOf(n.path), size: n.size || 0 })),
      cache: { arquivos: vfs, previas, temp, limiteGB: this.e.config.cacheSizeGB || 10 },
      lixeira: { itens: lix.length, bytes: lix.reduce((s, x) => s + (x.size || 0), 0) },
      total: this.index.stats(),
    };
  }

  /** Arquivos colados na unidade que o rclone ainda não entregou (marcados "Dirty" no cache). */
  async enviosPendentes() {
    let n = 0;
    async function walk(d) {
      let ents;
      try { ents = await fs.promises.readdir(d, { withFileTypes: true }); } catch { return; }
      for (const x of ents) {
        const p = path.join(d, x.name);
        if (x.isDirectory()) await walk(p);
        else if (/"Dirty"\s*:\s*true/.test(await fs.promises.readFile(p, 'utf8').catch(() => ''))) n++;
      }
    }
    await walk(path.join(this.e.dataDir, 'cache', 'vfsMeta'));
    return n;
  }

  /** Limpa o cache local (cópias de arquivos abertos, prévias e temporários). Remonta se precisar. */
  async limparCache() {
    const e = this.e;
    const aviso = 'Há arquivos sendo enviados ao Telegram. Espere terminar para limpar o cache.';
    const busy = e._atividadeVisivel().some((a) => a.type === 'enviando' || a.type === 'recebendo');
    if (busy || await this.enviosPendentes()) throw new Error(aviso);
    const estavaMontado = !!e.mounter.letter;
    const antes = (await this.armazenamento()).cache;
    if (estavaMontado) await e.unmount();
    // apagar o cache com arquivo ainda não enviado perderia o arquivo: confere de novo já desmontado
    if (await this.enviosPendentes()) { if (estavaMontado) await e.mount().catch(() => {}); throw new Error(aviso); }
    try {
      await fs.promises.rm(path.join(e.dataDir, 'cache', 'vfs'), { recursive: true, force: true });
      await fs.promises.rm(path.join(e.dataDir, 'cache', 'vfsMeta'), { recursive: true, force: true });
      const temp = path.join(e.dataDir, 'temp');
      for (const f of await fs.promises.readdir(temp).catch(() => [])) await fs.promises.rm(path.join(temp, f), { recursive: true, force: true }).catch(() => {});
      if (e.tg && e.tg.previas) await e.tg.previas.limpar();
    } finally {
      if (estavaMontado) await e.mount().catch((x) => this.log('Não consegui remontar depois de limpar o cache:', x.message));
    }
    const liberado = antes.arquivos.bytes + antes.previas.bytes + antes.temp.bytes;
    this.log(`Cache local limpo: ${(liberado / 1024 / 1024).toFixed(1)} MB liberados.`);
    return { liberado };
  }
}

module.exports = { Recursos, hashArquivo, velocidade, ehTemporario };
