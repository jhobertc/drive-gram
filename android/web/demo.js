'use strict';
// Só para ver a tela no navegador do computador, com arquivos de exemplo e sem Telegram (não entra no APK).
// #login = tela de login; #share = arquivo chegando pelo Compartilhar.
const { Motor } = require('./motor');

class MotorDemo extends Motor {
  async iniciar() {
    if (location.hash === '#login') return this._set('telefone');
    const agora = Date.now(), dia = 86400000, MB = 1024 * 1024;
    const pastas = ['/Fotos', '/Fotos/Viagem 2026', '/Documentos', '/Vídeos', '/Programas', '/Músicas'];
    for (const p of pastas) this.index.mkdirp(p, true);
    const arqs = [
      ['/Fotos/IMG_2041.jpg', 3.2 * MB, 0.1], ['/Fotos/IMG_2042.jpg', 2.9 * MB, 0.1], ['/Fotos/Viagem 2026/praia.heic', 4.1 * MB, 1.2],
      ['/Documentos/Contrato aluguel 2026.pdf', 820000, 2], ['/Documentos/Planilha gastos.xlsx', 54000, 5], ['/Documentos/Currículo.docx', 98000, 40],
      ['/Vídeos/aniversario.mp4', 1.4 * 1024 * MB, 3], ['/Programas/VSCode-darwin-arm64.dmg', 302 * MB, 9], ['/Programas/app-release.apk', 12 * MB, 0.3],
      ['/Músicas/playlist.mp3', 7 * MB, 20], ['/Backup do celular.zip', 2.1 * 1024 * MB, 60], ['/notas.txt', 1200, 0.05],
    ];
    for (const [p, size, d] of arqs) this.index.putFile(p, { size: Math.round(size), parts: [], mtime: agora - d * dia });
    this.recursos.lista().push({ id: 'x1', path: '/Documentos/rascunho antigo.docx', type: 'file', size: 120000, arquivos: 1, em: agora - 3 * dia, nodes: [{ path: '/Documentos/rascunho antigo.docx', type: 'file', size: 120000, parts: [] }] });
    this.me = { name: 'Jhobert Silva', username: 'jhobert', phone: '5511912345678' };
    if (location.hash === '#transf') this.ativ.set('d', { id: 'd', type: 'enviando', name: 'video-ferias.mp4', done: 48 * MB, total: 130 * MB, started: agora - 4000 });
    this._set('pronto');
  }
  async telefone() { this._set('codigo'); }
  async codigo() { this._set('senha'); }
  async senha() { this._set('senha', 'Senha de verificação em duas etapas errada.'); }
  salvarIndice() { clearTimeout(this._tBackup); this._tBackup = null; return Promise.resolve(); }
  buscarMudancas() { return Promise.resolve(); }
  async baixar() { return 'content://demo'; }
  async enviar(arqs, pasta) {
    for (const f of arqs) this.index.putFile((pasta === '/' ? '' : pasta) + '/' + f.name, { size: f.size, parts: [], mtime: Date.now() });
    return { ok: arqs.length, erros: [] };
  }
}

globalThis.MotorDemo = MotorDemo;
globalThis.Android = {
  abrir: () => true, mimeDe: () => '', manterAcordado() {}, limparCompartilhados() {},
  compartilhados: () => (location.hash === '#share' ? JSON.stringify([{ url: '', nome: 'relatorio-2026.pdf', tamanho: 2400000 }]) : '[]'),
};
for (const k of Object.keys(localStorage)) if (k.startsWith('fs:')) localStorage.removeItem(k);
require('./app');
