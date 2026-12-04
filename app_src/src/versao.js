// Aviso de versão nova: consulta a última Release do GitHub (pre-releases e rascunhos não contam).
// Só avisa; quem atualiza é a pessoa, baixando pela página da Release.
const API = 'https://api.github.com/repos/jhobertc/drive-gram/releases/latest';
const PAGINA = 'https://github.com/jhobertc/drive-gram/releases/';

const partes = (v) => String(v).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);

/** a é mais nova que b? ("v1.0.0" > "0.9.2") */
function maisNova(a, b) {
  const x = partes(a), y = partes(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

/** { versao, url } se houver versão nova; null se não houver ou se a consulta falhar. */
async function buscarNovaVersao(atual, buscar = fetch) {
  try {
    const r = await buscar(API, { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) return null;
    const j = await r.json();
    if (j.draft || j.prerelease || !j.tag_name || !maisNova(j.tag_name, atual)) return null;
    const url = String(j.html_url || '');
    return { versao: j.tag_name.replace(/^v/i, ''), url: url.startsWith(PAGINA) ? url : PAGINA + 'latest' };
  } catch {
    return null;
  }
}

module.exports = { maisNova, buscarNovaVersao };
