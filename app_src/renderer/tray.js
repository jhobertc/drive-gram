const $ = (id) => document.getElementById(id);
const api = window.api;

let estado = null;
let buscaTimer = null;
let ultimoTotal = -1;

const fmt = (b) => {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(Math.floor(Math.log(b) / Math.log(1024)), u.length - 1);
  return (b / 1024 ** i).toFixed(i ? 1 : 0).replace('.', ',') + ' ' + u[i];
};

function toast(msg, erro) {
  const t = $('tToast');
  t.textContent = msg;
  t.className = 'toast' + (erro ? ' erro' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add('oculto'), erro ? 5000 : 2800);
}

async function chamar(bt, fn, ...args) {
  if (bt) bt.disabled = true;
  try {
    const r = await api[fn](...args);
    if (r && r.ok === false) { toast(r.error, true); return null; }
    return r && 'data' in r ? (r.data === undefined ? true : r.data) : r;
  } finally {
    if (bt) bt.disabled = false;
  }
}

async function carregarLista() {
  const logado = estado && (estado.status === 'conectado' || estado.status === 'montado');
  const lista = $('tLista');
  if (!logado) {
    lista.innerHTML = '<p class="vazio">Entre na sua conta do Telegram pela janela principal.</p>';
    return;
  }
  const termo = $('tBusca').value.trim();
  const r = await chamar(null, 'buscar', { termo, tipo: 'todos', ordem: 'recentes', limite: 25 });
  if (!r) return;
  ultimoTotal = estado ? estado.stats.files : ultimoTotal;
  if (!r.itens.length) {
    lista.innerHTML = '<p class="vazio">Nenhum arquivo encontrado.</p>';
    return;
  }
  lista.innerHTML = '';
  for (const it of r.itens) {
    const row = document.createElement('div');
    row.className = 'tray-item';
    row.innerHTML = '<div class="tray-item-meta"><div class="tray-item-nome"></div><div class="tray-item-sub"></div></div><div class="tray-item-acoes"><button class="sec t-open">Abrir</button><button class="sec t-rev">Finder</button></div>';
    row.querySelector('.tray-item-nome').textContent = it.name;
    const pastaTxt = it.parent === '/' ? 'Raiz' : it.parent.slice(1);
    row.querySelector('.tray-item-sub').textContent = it.type === 'file' ? `${pastaTxt} · ${fmt(it.size)}` : `${pastaTxt} · Pasta`;
    const btOpen = row.querySelector('.t-open');
    const btRev = row.querySelector('.t-rev');
    btOpen.onclick = async () => {
      if (await chamar(btOpen, 'abrirItemIndice', { path: it.path, revelar: false })) api.fecharPopover();
    };
    btRev.onclick = async () => {
      if (await chamar(btRev, 'abrirItemIndice', { path: it.path, revelar: true })) api.fecharPopover();
    };
    row.addEventListener('dblclick', async () => {
      if (await chamar(btOpen, 'abrirItemIndice', { path: it.path, revelar: false })) api.fecharPopover();
    });
    lista.appendChild(row);
  }
}

function renderTray(s) {
  estado = s;
  const logado = s.status === 'conectado' || s.status === 'montado';
  const m = s.mounted;
  const pill = $('tStatus');
  pill.textContent = m ? 'Montado' : logado ? 'Conectado' : 'Desconectado';
  pill.className = 'tray-pill' + (m ? ' ok' : '');

  if (logado && s.user) {
    const arqs = (s.stats?.files || 0).toLocaleString('pt-BR');
    $('tSub').textContent = `${s.user.name || s.user.phone} · ${arqs} arqs (${fmt(s.stats?.bytes || 0)})`;
  } else {
    $('tSub').textContent = s.status === 'reconectando' ? 'Reconectando ao Telegram…' : 'Aguardando login';
  }

  const acts = s.activity || [];
  if (acts.length) {
    const a = acts[0];
    const pct = a.total ? Math.min(100, (a.done / a.total) * 100) : 0;
    $('tAtiv').classList.remove('oculto');
    $('tAtivTipo').textContent = a.type === 'baixando' ? '↓' : '↑';
    $('tAtivNome').textContent = a.name;
    $('tAtivPct').textContent = a.total ? `${Math.round(pct)}%` : fmt(a.done);
    $('tAtivBar').style.width = `${pct.toFixed(1)}%`;
  } else {
    $('tAtiv').classList.add('oculto');
  }

  $('tBtFinder').disabled = !m;
  $('tBtSync').disabled = !logado || !!(s.sync && s.sync.rodando);
  $('tBtSync').textContent = s.sync && s.sync.rodando ? 'Sinc…' : 'Sincronizar';
  $('tBtMount').disabled = !logado;
  $('tBtMount').textContent = m ? 'Desmontar' : 'Montar';
  $('tBtEnviar').disabled = !logado;

  if (!logado || ultimoTotal !== (s.stats ? s.stats.files : -1)) {
    carregarLista();
  }
}

$('tBusca').addEventListener('input', () => {
  clearTimeout(buscaTimer);
  buscaTimer = setTimeout(carregarLista, 80);
});

$('tBtEnviar').onclick = () => chamar($('tBtEnviar'), 'enviarRapido');
$('tBtFinder').onclick = async () => {
  await chamar($('tBtFinder'), 'abrirUnidade');
  api.fecharPopover();
};
$('tBtSync').onclick = () => chamar($('tBtSync'), 'sincronizar');
$('tBtMount').onclick = () => chamar($('tBtMount'), estado && estado.mounted ? 'desmontar' : 'montar');
$('tBtJanela').onclick = () => api.mostrarJanela(false);
$('tBtSair').onclick = () => api.sairApp();

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') api.fecharPopover();
});

const dropEl = $('tDrop');
let dragDepth = 0;
document.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  dropEl.classList.add('ativo');
});
document.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});
document.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropEl.classList.remove('ativo');
});
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropEl.classList.remove('ativo');
  const files = [...(e.dataTransfer?.files || [])];
  const paths = files.map((f) => api.caminhoDeArquivo(f)).filter(Boolean);
  if (!paths.length) return;
  const r = await chamar($('tBtEnviar'), 'enviarCaminhos', paths);
  if (r && r.enviados) toast(`${r.enviados} arquivo(s) enviado(s)!`);
});

api.aoMudarEstado(renderTray);
chamar(null, 'estado').then((s) => s && renderTray(s));
