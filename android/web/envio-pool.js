'use strict';
// Distribui os pedaços do envio entre Web Workers (envio-worker.js), cada um com as próprias conexões.
// A conexão de envio n vai para o worker n % TRABALHADORES, vaga n / TRABALHADORES dentro dele.
const TRABALHADORES = 4;

class PoolEnvio {
  constructor(tg, url = 'envio.js') {
    this.tg = tg; this.url = url;
    this.ws = []; this.prox = 0; this.esperando = new Map(); this.cfg = null;
  }

  _config() {
    if (!this.cfg) {
      this.cfg = (async () => {
        const c = this.tg.client, dc = c.session.dcId;
        const chave = c.session.getAuthKey(dc).getKey();
        if (!chave) throw new Error('sem chave da sessão');
        const d = await c.getDC(dc, true);
        return { tipo: 'config', chave: Uint8Array.from(chave), dc, ip: d.ipAddress, porta: d.port };
      })();
      this.cfg.catch(() => { this.cfg = null; });
    }
    return this.cfg;
  }

  _worker(i, cfg) {
    if (!this.ws[i]) {
      const w = new Worker(this.url);
      w.onmessage = ({ data }) => {
        w.vivo = true;
        const r = this.esperando.get(data.id);
        if (!r) return;
        this.esperando.delete(data.id);
        if (data.erro) r.rej(Object.assign(new Error(data.erro), { errorMessage: data.errorMessage, seconds: data.seconds }));
        else r.ok();
      };
      w.onerror = (e) => {
        e.preventDefault();
        // não chegou nem a responder (script não carregou?): o envio volta para a thread da tela
        if (!w.vivo) { this.quebrado = true; if (this.aoQuebrar) this.aoQuebrar(e.message || 'erro ao carregar'); }
        this._derrubar(i, new Error('worker de envio caiu: ' + (e.message || '')));
      };
      w.postMessage(cfg);
      this.ws[i] = w;
    }
    return this.ws[i];
  }

  _derrubar(i, erro) {
    const w = this.ws[i];
    if (!w) return;
    w.terminate(); this.ws[i] = null;
    for (const [id, r] of this.esperando) if (r.w === w) { this.esperando.delete(id); r.rej(erro); }
  }

  async mandar({ fileId, filePart, fileTotalParts, bytes }, n) {
    const cfg = await this._config();
    const i = n % TRABALHADORES;
    const w = this._worker(i, cfg);
    const id = ++this.prox;
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
    return new Promise((ok, rej) => {
      this.esperando.set(id, { ok, rej, w });
      w.postMessage({ tipo: 'parte', id, slot: Math.floor(n / TRABALHADORES), fileId: fileId.toString(), parte: filePart, total: fileTotalParts, bytes: ab }, [ab]);
    });
  }

  /** Fecha workers e conexões (fim do envio ou saiu da conta). */
  fechar() {
    for (let i = 0; i < this.ws.length; i++) this._derrubar(i, new Error('Desconectado do Telegram.'));
    this.cfg = null;
  }
}

module.exports = { PoolEnvio, TRABALHADORES };
