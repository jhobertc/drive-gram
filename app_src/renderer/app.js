// Interface do Drive Gram (sem Node: só window.api via preload)
const $ = (id) => document.getElementById(id);
const api = window.api;
let estado = null;
let telaAtual = 'unidade';
let aba = 'qr';
let qrPedido = false;

const fmt = (b) => {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(Math.floor(Math.log(b) / Math.log(1024)), u.length - 1);
  return (b / 1024 ** i).toFixed(i ? 1 : 0).replace('.', ',') + ' ' + u[i];
};

function toast(msg, erro) {
  const t = $('toast');
  t.textContent = msg; t.className = 'toast' + (erro ? ' erro' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('oculto'), erro ? 7000 : 3500);
}

async function chamar(botao, fn, ...args) {
  if (botao) botao.disabled = true;
  const erroEl = botao && botao.closest('.cartao') ? botao.closest('.cartao').querySelector('.erro-inline') : null;
  if (erroEl) erroEl.classList.add('oculto');
  try {
    const r = await api[fn](...args);
    if (!r.ok) { toast(r.error, true); if (erroEl) { erroEl.textContent = r.error; erroEl.classList.remove('oculto'); } return null; }
    return r.data === undefined ? true : r.data;
  } finally { if (botao) botao.disabled = false; }
}

function mostrar(id) {
  for (const s of document.querySelectorAll('.tela')) s.classList.toggle('oculto', s.id !== id);
}

function render(s) {
  estado = s;
  const logado = s.status === 'conectado' || s.status === 'montado';
  document.querySelector('nav').classList.toggle('oculto', !logado);
  $('usuario').innerHTML = s.user ? `Conectado como<br><b></b>` : '';
  if (s.user) $('usuario').querySelector('b').textContent = s.user.name || s.user.phone;

  $('semChave').classList.toggle('oculto', !!s.hasApi);
  if (!logado) {
    mostrar('telaLogin');
    const reconectando = s.status === 'reconectando';
    $('passoReconectando').classList.toggle('oculto', !reconectando);
    $('dicaReconectando').textContent = s.semRede ? 'Sem internet ou o Telegram não respondeu. Tentando de novo sozinho... (o login continua salvo)' : 'Usando o login salvo. Não precisa escanear de novo.';
    const inicio = s.status === 'desconectado' || s.status === 'aguardando-qr';
    $('abas').classList.toggle('oculto', !inicio);
    $('passoQr').classList.toggle('oculto', !(inicio && aba === 'qr'));
    $('passoTel').classList.toggle('oculto', !(inicio && aba === 'tel'));
    $('passoCod').classList.toggle('oculto', s.status !== 'aguardando-codigo');
    $('passoSenha').classList.toggle('oculto', s.status !== 'aguardando-senha');
    document.querySelectorAll('.aba').forEach((x) => x.classList.toggle('ativo', x.dataset.aba === aba));
    if (s.qr) { $('qrImg').src = s.qr.dataUrl; $('qrCarregando').classList.add('oculto'); }
    else { $('qrImg').removeAttribute('src'); $('qrCarregando').classList.remove('oculto'); }
    // QR Code começa sozinho, sem clicar em nada
    if (s.hasApi && aba === 'qr' && s.status === 'desconectado' && !qrPedido) { qrPedido = true; api.qrIniciar(); }
    if (s.status === 'aguardando-qr') qrPedido = true;
  } else {
    qrPedido = false;
    mostrar({ unidade: 'telaUnidade', busca: 'telaBusca', sync: 'telaSync', armazenamento: 'telaArmazenamento', lixeira: 'telaLixeira', opcoes: 'telaOpcoes', registro: 'telaRegistro' }[telaAtual]);
    renderSync(s.sync);
    if (telaAtual === 'busca' && ultimoTotalBusca !== s.stats.files) {
      ultimoTotalBusca = s.stats.files;
      executarBusca();
    }
  }

  // painel da unidade
  const isMac = s.platform === 'darwin';
  const m = s.mounted;
  $('disco').classList.toggle('montado', !!m);
  $('discoTitulo').textContent = m ? (isMac ? 'Jhobert - Drive Gram (~/Jhobert - Drive Gram)' : `Jhobert - Drive Gram (${m.letter}:)`) : 'Jhobert - Drive Gram';
  $('discoSub').textContent = m
    ? (isMac ? `Montado em ${m.mountPath || '~/Jhobert - Drive Gram'} — abra pelo Finder como um disco comum` : 'Montado — abra pelo Explorador de Arquivos como um HD comum')
    : (logado ? 'Pronto para montar' : 'Desconectado');
  $('discoUso').textContent = `${fmt(s.stats.bytes)} usados · espaço ilimitado`;
  $('btMontar').classList.toggle('oculto', !!m);
  $('btAbrir').classList.toggle('oculto', !m);
  $('btAbrir').textContent = isMac ? 'Abrir no Finder' : 'Abrir no Explorador';
  $('btDesmontar').classList.toggle('oculto', !m);
  const letraWrap = $('letra').closest('.letra');
  if (letraWrap) letraWrap.classList.toggle('oculto', isMac);
  $('letra').disabled = !!m;
  if (!isMac) {
    const sel = $('letra');
    const letras = [...new Set([...(m ? [m.letter] : []), ...s.freeLetters])].sort();
    const atual = m ? m.letter : (sel.value || s.letter);
    if (sel.dataset.l !== letras.join()) {
      sel.innerHTML = letras.map((L) => `<option value="${L}">${L}:</option>`).join('');
      sel.dataset.l = letras.join();
    }
    sel.value = letras.includes(atual) ? atual : (letras.includes(s.letter) ? s.letter : letras[letras.length - 1] || '');
  }
  const autoStartLbl = $('optAutoStart')?.parentElement;
  if (autoStartLbl && isMac) {
    const txt = [...autoStartLbl.childNodes].find((n) => n.nodeType === 3 && n.textContent.includes('Windows'));
    if (txt) txt.textContent = ' Iniciar com o Mac (minimizado na barra de menus)';
  }
  $('nArq').textContent = s.stats.files.toLocaleString('pt-BR');
  $('nPastas').textContent = s.stats.dirs.toLocaleString('pt-BR');
  $('nUso').textContent = fmt(s.stats.bytes);
  $('nModo').textContent = m ? (m.mode === 'rclone' ? 'Completo' : 'Nativo') : '—';
  $('avisoWinfsp').classList.toggle('oculto', isMac || s.winfsp);
  if (s.channel) $('nomeCanal').textContent = s.channel.title;
  const mi = s.miniaturas;
  $('infoMiniaturas').textContent = isMac ? 'No macOS as prévias e miniaturas são geradas sob demanda pelo Finder.'
    : (!mi || !mi.ligado ? 'Desligado.' : !s.mounted ? 'Começa quando a unidade estiver montada.'
    : mi.total ? `${mi.feitos.toLocaleString('pt-BR')} de ${mi.total.toLocaleString('pt-BR')} prontos${mi.rodando ? ' — preparando...' : mi.feitos >= mi.total ? ' ✓' : ''}` : (mi.ativo ? 'Começando...' : ''));
  $('infoPrevias').textContent = s.previas ? `Em uso: ${fmt(s.previas.bytes)} (${s.previas.arquivos.toLocaleString('pt-BR')} prévias)` : '';

  const at = $('atividade');
  if (!s.activity.length) at.innerHTML = '<p class="vazio">Nenhuma transferência agora.</p>';
  else {
    at.innerHTML = '';
    for (const a of s.activity) {
      const pct = a.total ? Math.min(100, (a.done / a.total) * 100) : 0;
      const el = document.createElement('div');
      el.className = 'item';
      el.innerHTML = `<span class="tipo"></span><span class="nome"></span><span></span><div class="barra"><i style="width:${pct.toFixed(1)}%"></i></div>`;
      el.children[0].textContent = TIPO[a.type] || a.type;
      el.children[1].textContent = a.name;
      const partes = [a.total ? `${fmt(a.done)} / ${fmt(a.total)}` : fmt(a.done)];
      if (a.dedup) partes.push('já estava no Telegram');
      else if (a.vel > 1) partes.push(`${fmt(a.vel)}/s`);
      if (!a.dedup && a.eta != null && a.done < a.total) partes.push(`falta ${duracao(a.eta)}`);
      el.children[2].textContent = partes.join(' · ');
      at.appendChild(el);
    }
  }
  // terminou uma transferência: atualiza o histórico e o que estiver aberto
  if (s.activity.length < (render.nAtiv || 0)) { carregarHistorico(); if (telaAtual === 'armazenamento') carregarArmazenamento(); }
  render.nAtiv = s.activity.length;
  $('nLixeira').textContent = s.lixeira || '';
  $('nLixeira').classList.toggle('oculto', !s.lixeira);
  if (telaAtual === 'lixeira' && s.lixeira !== render.nLix) carregarLixeira();
  render.nLix = s.lixeira;
  const log = $('log');
  const fim = log.scrollTop + log.clientHeight >= log.scrollHeight - 10;
  log.textContent = s.log.join('\n');
  if (fim) log.scrollTop = log.scrollHeight;
}

// ---------- eventos ----------
let tipoBuscaAtual = 'todos';
let buscaTimer = null;
let ultimoTotalBusca = -1;

function irParaTela(nome) {
  telaAtual = nome;
  document.querySelectorAll('.nav').forEach((x) => x.classList.toggle('ativo', x.dataset.tela === nome));
  if (nome === 'opcoes') carregarOpcoes();
  if (nome === 'sync' && !conversas) carregarConversas();
  if (nome === 'armazenamento') carregarArmazenamento();
  if (nome === 'lixeira') carregarLixeira();
  if (nome === 'unidade') carregarHistorico();
  if (estado) render(estado);
  if (nome === 'busca') {
    executarBusca();
    setTimeout(() => $('campoBusca')?.focus(), 40);
  }
}

document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', () => irParaTela(b.dataset.tela)));
api.aoAbrirBusca(() => {
  if (estado && (estado.status === 'conectado' || estado.status === 'montado')) irParaTela('busca');
});
window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (estado && (estado.status === 'conectado' || estado.status === 'montado')) irParaTela('busca');
  }
});

async function executarBusca() {
  const termo = $('campoBusca') ? $('campoBusca').value : '';
  const ordem = $('ordemBusca') ? $('ordemBusca').value : 'recentes';
  const r = await chamar(null, 'buscar', { termo, tipo: tipoBuscaAtual, ordem, limite: 150 });
  if (!r) return;
  ultimoTotalBusca = estado ? estado.stats.files : ultimoTotalBusca;
  const resumo = $('resumoBusca');
  resumo.textContent = termo.trim() || tipoBuscaAtual !== 'todos'
    ? `${r.total.toLocaleString('pt-BR')} resultado(s) encontrado(s)${r.total > r.itens.length ? ` (exibindo ${r.itens.length})` : ''}.`
    : `Mostrando os ${r.itens.length} itens mais recentes de ${r.total.toLocaleString('pt-BR')} no índice.`;
  const lista = $('listaBusca');
  if (!r.itens.length) {
    lista.innerHTML = '<p class="vazio">Nenhum arquivo ou pasta encontrado para essa busca.</p>';
    return;
  }
  lista.innerHTML = '';
  for (const it of r.itens) {
    const row = document.createElement('div');
    row.className = 'item-busca';
    row.innerHTML = '<span class="badge-cat"></span><div class="busca-meta"><div class="busca-nome"></div><div class="busca-sub"></div></div><div class="acoes"><button class="sec bt-abrir-item">Abrir</button><button class="sec bt-revelar-item">No Finder</button></div>';
    row.querySelector('.badge-cat').textContent = it.cat;
    row.querySelector('.busca-nome').textContent = it.name;
    const pastaTxt = it.parent === '/' ? 'Raiz' : it.parent.slice(1);
    const infoParts = [pastaTxt];
    if (it.type === 'file') infoParts.push(fmt(it.size));
    if (it.mtime) infoParts.push(quando(it.mtime));
    row.querySelector('.busca-sub').textContent = infoParts.join(' · ');
    const btAbrir = row.querySelector('.bt-abrir-item');
    const btFinder = row.querySelector('.bt-revelar-item');
    btAbrir.onclick = () => chamar(btAbrir, 'abrirItemIndice', { path: it.path, revelar: false });
    btFinder.onclick = () => chamar(btFinder, 'abrirItemIndice', { path: it.path, revelar: true });
    row.addEventListener('dblclick', () => chamar(btAbrir, 'abrirItemIndice', { path: it.path, revelar: false }));
    lista.appendChild(row);
  }
}

$('campoBusca').addEventListener('input', () => {
  clearTimeout(buscaTimer);
  buscaTimer = setTimeout(executarBusca, 80);
});
$('ordemBusca').addEventListener('change', executarBusca);
document.querySelectorAll('#filtrosBusca .pilula').forEach((p) => p.addEventListener('click', () => {
  tipoBuscaAtual = p.dataset.tipo;
  document.querySelectorAll('#filtrosBusca .pilula').forEach((x) => x.classList.toggle('ativo', x === p));
  executarBusca();
}));
$('btEnviarRapido').onclick = () => chamar($('btEnviarRapido'), 'enviarRapido');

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
    if (resto.length !== 10 && resto.length !== 11) return null;
  }
  if (d.length < 8) return null;
  return '+' + d;
}

const previa = () => { const v = $('tel').value.trim(); const n = normalizaTelefone(v); $('telPrevia').textContent = v ? (n ? 'O código vai para: ' + n : 'Número incompleto: digite DDD + número.') : ''; };
$('tel').addEventListener('input', previa);
document.querySelectorAll('.aba').forEach((b) => b.addEventListener('click', () => {
  aba = b.dataset.aba;
  document.querySelectorAll('.aba').forEach((x) => x.classList.toggle('ativo', x === b));
  if (aba === 'tel') { api.qrCancelar(); setTimeout(() => $('tel').focus(), 50); }
  else qrPedido = false; // volta a gerar o QR
  if (estado) render(estado);
}));
api.aoErro((m) => { toast(m, true); qrPedido = aba === 'qr'; setTimeout(() => { qrPedido = false; if (estado) render(estado); }, 5000); });
$('btCodigo').onclick = async () => {
  const r = await chamar($('btCodigo'), 'enviarCodigo', $('tel').value);
  if (r) { $('dicaCod').textContent = r.viaApp ? 'O código chegou no app do Telegram (conversa "Telegram").' : 'O código foi enviado por SMS.'; setTimeout(() => $('cod').focus(), 50); }
};
$('btVoltarTel').onclick = () => { aba = 'tel'; render({ ...estado, status: 'desconectado' }); };
$('btEntrar').onclick = async () => {
  const r = await chamar($('btEntrar'), 'entrar', $('cod').value);
  if (r && !r.needPassword) toast('Conectado! Montando a unidade...');
  if (r && r.needPassword) setTimeout(() => $('senha').focus(), 50);
};
$('btSenha').onclick = async () => {
  const r = await chamar($('btSenha'), 'senha', $('senha').value);
  $('senha').value = '';
  if (r) toast('Conectado! Montando a unidade...');
};
for (const [inp, bt] of [['tel', 'btCodigo'], ['cod', 'btEntrar'], ['senha', 'btSenha']]) {
  $(inp).addEventListener('keydown', (e) => { if (e.key === 'Enter') $(bt).click(); });
}

$('btMontar').onclick = async () => {
  toast('Montando a unidade...');
  const target = estado && estado.platform === 'darwin' ? undefined : $('letra').value;
  if (await chamar($('btMontar'), 'montar', target)) {
    toast(estado && estado.platform === 'darwin' ? 'Unidade montada! Abra pelo Finder em ~/Jhobert - Drive Gram.' : 'Unidade montada! Abra o Explorador de Arquivos.');
  }
};
$('btAbrir').onclick = () => api.abrirUnidade();
$('btOutraConta').onclick = () => { qrPedido = false; api.pararReconexao(); };
$('btWinfsp').onclick = async () => { toast('Instalando o WinFsp... confirme a permissão do Windows.'); if (await chamar($('btWinfsp'), 'instalarWinfsp')) toast('WinFsp instalado! A unidade agora aceita arquivos de qualquer tamanho.'); };
$('btDesmontar').onclick = () => chamar($('btDesmontar'), 'desmontar');
$('letra').addEventListener('focus', () => api.letras());

async function carregarOpcoes() {
  const o = await chamar(null, 'opcoes');
  if (!o) return;
  $('optAutoMount').checked = o.autoMount;
  $('optAutoStart').checked = o.autoStart;
  $('optCache').value = o.cacheSizeGB;
  $('optMiniaturas').checked = o.miniaturas;
  $('optApiId').value = o.apiId || '';
  $('optApiHash').value = '';
  $('optApiHash').placeholder = o.hasCustomApi ? 'Salvo (digite para trocar)' : '32 caracteres hexadecimais';
  $('infoApiCustom').textContent = o.hasCustomApi
    ? `Usando sua chave própria (API ID ${o.apiId}). Se acabou de alterar, saia da conta e entre novamente para atualizar o nome em Sessões Ativas.`
    : 'Usando a chave embutida padrão. Para mudar o nome em Sessões Ativas no Telegram, cadastre sua própria chave de my.telegram.org.';
  $('btLimparApi').classList.toggle('oculto', !o.hasCustomApi);
}
$('btSalvarOpc').onclick = async () => {
  if (await chamar($('btSalvarOpc'), 'salvarOpcoes', { autoMount: $('optAutoMount').checked, autoStart: $('optAutoStart').checked, cacheSizeGB: Number($('optCache').value), miniaturas: $('optMiniaturas').checked })) toast('Opções salvas.');
};
$('btSalvarApi').onclick = async () => {
  if (await chamar($('btSalvarApi'), 'salvarOpcoes', { apiId: $('optApiId').value, apiHash: $('optApiHash').value })) {
    toast('Chave da API salva! Saia da conta e entre novamente para aparecer como Drive Gram nas Sessões Ativas.');
    carregarOpcoes();
  }
};
$('btLimparApi').onclick = async () => {
  if (await chamar($('btLimparApi'), 'salvarOpcoes', { clearCustomApi: true })) {
    toast('Chave padrão restaurada.');
    carregarOpcoes();
  }
};
$('btBackup').onclick = async () => { if (await chamar($('btBackup'), 'backup')) toast('Índice salvo no canal.'); };
$('btDados').onclick = () => api.abrirDados();
$('btLimparPrevias').onclick = async () => { if (await chamar($('btLimparPrevias'), 'limparPrevias')) toast('Cache de carregamento limpo.'); };
$('btSair').onclick = async () => {
  if (!confirm('Sair da conta? A unidade será desmontada. Os arquivos continuam no canal do Telegram.')) return;
  await chamar($('btSair'), 'sair');
};

// ---------- sincronização ----------
let conversas = null;
const quando = (t) => (t ? new Date(t).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '');
function renderSync(sy) {
  if (!sy) return;
  const st = $('syncStatus');
  if (sy.rodando) {
    const p = sy.progresso;
    st.textContent = p ? `Sincronizando "${p.conversa}"... ${p.vistos} verificados, ${p.novos} novos` : 'Sincronizando...';
  } else if (sy.ultimo) st.textContent = `Última sincronização: ${quando(sy.ultimo)} · ${sy.marcadas} conversa(s) marcada(s)`;
  else st.textContent = sy.marcadas ? `${sy.marcadas} conversa(s) marcada(s). Clique em Sincronizar agora.` : 'Ainda não sincronizado. Marque as conversas abaixo e clique em Sincronizar agora.';
  $('syncBarra').classList.toggle('oculto', !sy.rodando);
  $('btSincronizar').disabled = !!sy.rodando;
  if (document.activeElement !== $('optSyncAuto')) $('optSyncAuto').checked = sy.auto;
  desenharPastas(sy.pastas || []);
}
let pastasAssin = '';
function desenharPastas(lista) {
  const assin = JSON.stringify(lista);
  if (assin === pastasAssin) return;
  pastasAssin = assin;
  const el = $('listaPastas');
  if (!lista.length) { el.innerHTML = '<p class="vazio">Nenhuma pasta ainda. Crie uma pasta na unidade ou um canal privado no Telegram.</p>'; return; }
  el.innerHTML = '';
  for (const p of lista) {
    const row = document.createElement('div');
    row.className = 'conv';
    row.innerHTML = '<span class="t"></span><span class="tag"></span>';
    row.querySelector('.t').textContent = p.path.slice(1) + (p.title && p.title !== p.path.slice(1) ? `  (canal "${p.title}")` : '');
    row.querySelector('.tag').textContent = p.apagado ? 'canal apagado no Telegram' : p.off ? 'fora da unidade' : `${p.arquivos} arquivo(s) · sincronizada`;
    if (p.off && !p.apagado) {
      const b = document.createElement('button');
      b.className = 'sec'; b.textContent = 'Trazer de volta';
      b.onclick = async () => { if (await chamar(b, 'reativarPasta', p.chave)) toast('Pasta de volta na unidade. Os arquivos vão aparecendo.'); };
      row.appendChild(b);
    }
    el.appendChild(row);
  }
}
const rotulo = { salvas: 'Mensagens Salvas', canal: 'Canal', grupo: 'Grupo' };
function desenharConversas() {
  const lista = $('listaConv');
  const f = $('filtroConv').value.trim().toLowerCase();
  lista.innerHTML = '';
  const mostrar = conversas.filter((c) => !f || c.title.toLowerCase().includes(f));
  if (!mostrar.length) { lista.innerHTML = '<p class="vazio">Nenhuma conversa encontrada.</p>'; return; }
  for (const c of mostrar) {
    const el = document.createElement('label');
    el.className = 'conv';
    el.innerHTML = '<input type="checkbox"><span class="t"></span><span class="tag"></span>';
    el.querySelector('input').checked = c.on;
    el.querySelector('input').onchange = (e) => { c.on = e.target.checked; };
    el.querySelector('.t').textContent = c.title;
    el.querySelector('.tag').textContent = [rotulo[c.kind], c.kind !== 'salvas' && c.criador ? 'seu' : '', c.jaSincronizada ? 'sincronizada' : ''].filter(Boolean).join(' · ');
    lista.appendChild(el);
  }
}
async function carregarConversas() {
  $('listaConv').innerHTML = '<p class="vazio">Carregando suas conversas...</p>';
  const r = await chamar(null, 'conversas');
  if (!r) { $('listaConv').innerHTML = '<p class="vazio">Não consegui carregar as conversas.</p>'; return; }
  conversas = r;
  desenharConversas();
}
const escolha = () => (conversas || []).map(({ key, title, kind, ref, on }) => ({ key, title, kind, ref, on }));
$('filtroConv').addEventListener('input', () => conversas && desenharConversas());
$('btMarcarMeus').onclick = () => { if (!conversas) return; conversas.forEach((c) => { c.on = c.kind === 'salvas' || c.criador; }); desenharConversas(); };
$('btDesmarcar').onclick = () => { if (!conversas) return; conversas.forEach((c) => { c.on = false; }); desenharConversas(); };
$('btSalvarConv').onclick = async () => { if (conversas && await chamar($('btSalvarConv'), 'salvarSync', { conversas: escolha() })) toast('Escolha salva.'); };
$('optSyncAuto').onchange = () => chamar(null, 'salvarSync', { conversas: [], auto: $('optSyncAuto').checked });
$('btSincronizar').onclick = async () => {
  if (conversas && !(await chamar($('btSincronizar'), 'salvarSync', { conversas: escolha() }))) return;
  if (conversas && !conversas.some((c) => c.on)) return toast('Marque pelo menos uma conversa.', true);
  if (await chamar($('btSincronizar'), 'sincronizar')) toast('Sincronizando... os arquivos vão aparecendo na pasta Jhobert - Drive Gram da unidade.');
};
$('btBuscar').onclick = async () => {
  const r = await chamar($('btBuscar'), 'buscarMudancas');
  if (r !== null) toast(r === true ? 'Mudanças do outro computador aplicadas.' : 'Já está tudo igual.');
};

// ---------- velocidade, histórico, lixeira, armazenamento, duplicados ----------
const TIPO = { enviando: 'Enviando', recebendo: 'Preparando', baixando: 'Baixando' };
function duracao(seg) {
  seg = Math.max(0, Math.round(seg));
  if (seg < 60) return `${seg} s`;
  if (seg < 3600) return `${Math.floor(seg / 60)} min ${String(seg % 60).padStart(2, '0')} s`;
  return `${Math.floor(seg / 3600)} h ${String(Math.floor((seg % 3600) / 60)).padStart(2, '0')} min`;
}
const linha = (cls, html) => { const el = document.createElement('div'); el.className = cls; el.innerHTML = html; return el; };

async function carregarHistorico() {
  const h = await chamar(null, 'historico');
  if (!h) return;
  const r = h.resumo;
  $('resumoHist').textContent = `Últimas 24 h: ${fmt(r.enviadosHoje)} enviados, ${fmt(r.baixadosHoje)} baixados` + (r.economizado ? ` · ${fmt(r.economizado)} não reenviados (idênticos)` : '');
  const el = $('listaHist');
  if (!h.itens.length) { el.innerHTML = '<p class="vazio">Nada enviado ou baixado ainda.</p>'; return; }
  el.innerHTML = '';
  for (const x of h.itens.slice(0, 30)) {
    const it = linha('item', '<span class="tipo"></span><span class="nome"></span><span></span>');
    it.children[0].textContent = x.ok ? (x.tipo === 'baixando' ? 'Baixado' : 'Enviado') : 'Falhou';
    it.children[1].textContent = x.nome;
    it.children[2].textContent = [fmt(x.bytes), x.dedup ? 'reaproveitado' : `${fmt(x.vel)}/s`, quando(x.em)].join(' · ');
    el.appendChild(it);
  }
}
$('btLimparHist').onclick = async () => { if (await chamar($('btLimparHist'), 'limparHistorico')) carregarHistorico(); };

async function carregarLixeira() {
  const l = await chamar(null, 'lixeira');
  if (!l) return;
  const el = $('listaLixeira');
  $('btEsvaziar').disabled = !l.length;
  if (!l.length) { el.innerHTML = '<p class="vazio">Lixeira vazia.</p>'; return; }
  el.innerHTML = '';
  for (const x of l) {
    const row = linha('conv', '<span class="t"></span><span class="tag"></span><button class="sec">Restaurar</button><button class="perigo">Apagar</button>');
    row.querySelector('.t').textContent = x.nome + (x.type === 'dir' ? '/' : '');
    const dias = Math.max(0, Math.ceil((x.expira - Date.now()) / 86400000));
    row.querySelector('.tag').textContent = [x.pasta === '/' ? 'Raiz' : x.pasta.slice(1), x.type === 'dir' ? `${x.arquivos} arquivo(s)` : '', fmt(x.size), `apagado ${quando(x.em)}`, `some em ${dias} dia(s)`].filter(Boolean).join(' · ');
    const [btR, btA] = row.querySelectorAll('button');
    btR.onclick = async () => { const r = await chamar(btR, 'restaurarLixeira', x.id); if (r) { toast(`Restaurado em ${r.path}.`); carregarLixeira(); } };
    btA.onclick = async () => {
      if (!confirm(`Apagar "${x.nome}" de vez? Ele será apagado do Telegram e não dá para desfazer.`)) return;
      if (await chamar(btA, 'apagarDaLixeira', [x.id])) carregarLixeira();
    };
    el.appendChild(row);
  }
}
$('btEsvaziar').onclick = async () => {
  if (!confirm('Esvaziar a lixeira? Tudo que está nela será apagado do Telegram e não dá para desfazer.')) return;
  const n = await chamar($('btEsvaziar'), 'esvaziarLixeira');
  if (n !== null) { toast(`${n} item(ns) apagado(s) de vez.`); carregarLixeira(); }
};

async function carregarArmazenamento() {
  const a = await chamar(null, 'armazenamento');
  if (a) {
    const total = a.total.bytes || 1;
    const cats = $('listaCategorias');
    cats.innerHTML = a.categorias.length ? '' : '<p class="vazio">Nenhum arquivo ainda.</p>';
    for (const c of a.categorias) {
      const it = linha('item', `<span class="tipo"></span><span class="nome"></span><span></span><div class="barra"><i style="width:${(c.bytes / total * 100).toFixed(1)}%"></i></div>`);
      it.children[0].textContent = c.nome;
      it.children[1].textContent = `${c.arquivos.toLocaleString('pt-BR')} arquivo(s)`;
      it.children[2].textContent = fmt(c.bytes);
      cats.appendChild(it);
    }
    const mai = $('listaMaiores');
    mai.innerHTML = '';
    for (const m of a.maiores) {
      const it = linha('item', '<span class="tipo"></span><span class="nome"></span><span></span>');
      it.children[0].textContent = fmt(m.size);
      it.children[1].textContent = m.nome;
      it.children[2].textContent = m.pasta === '/' ? 'Raiz' : m.pasta.slice(1);
      mai.appendChild(it);
    }
    const c = a.cache;
    $('infoCache').textContent = `Arquivos abertos: ${fmt(c.arquivos.bytes)} (limite ${c.limiteGB} GB) · prévias: ${fmt(c.previas.bytes)} · temporários: ${fmt(c.temp.bytes)} · lixeira: ${a.lixeira.itens} item(ns), ${fmt(a.lixeira.bytes)}`;
  }
  const d = await chamar(null, 'duplicados');
  if (!d) return;
  $('resumoDup').textContent = d.total ? `${d.total} grupo(s) de arquivos repetidos · ${fmt(d.desperdicio)} em cópias` : 'Nenhum arquivo duplicado.';
  const el = $('listaDup');
  el.innerHTML = '';
  for (const g of d.grupos.slice(0, 50)) {
    const cab = linha('conv grupo-dup', '<span class="t"></span><span class="tag"></span><button class="sec">Remover cópias</button>');
    cab.querySelector('.t').textContent = `${g.nome} (${g.itens.length}×)`;
    cab.querySelector('.tag').textContent = `${g.certeza} · ${fmt(g.size)} cada`;
    const bt = cab.querySelector('button');
    bt.onclick = async () => {
      const copias = g.itens.slice(1).map((x) => x.path);
      if (!confirm(`Mandar ${copias.length} cópia(s) de "${g.nome}" para a Lixeira? Fica o arquivo em ${g.itens[0].path}.`)) return;
      if (await chamar(bt, 'removerCopias', copias) !== null) { toast('Cópias na Lixeira.'); carregarArmazenamento(); }
    };
    el.appendChild(cab);
    for (const x of g.itens) {
      const r = linha('conv', '<span class="t"></span><span class="tag"></span>');
      r.querySelector('.t').textContent = '  ' + x.path.slice(1);
      r.querySelector('.tag').textContent = quando(x.mtime);
      el.appendChild(r);
    }
  }
}
$('btLimparCache').onclick = async () => {
  if (!confirm('Limpar o cache local? A unidade será desmontada e montada de novo. Nada é apagado do Telegram.')) return;
  const r = await chamar($('btLimparCache'), 'limparCache');
  if (r) { toast(`Cache limpo: ${fmt(r.liberado)} liberados.`); carregarArmazenamento(); }
};

// ---------- arrastar e soltar arquivos na janela ----------
let arrasto = 0;
const temArquivos = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
const logado = () => estado && (estado.status === 'conectado' || estado.status === 'montado');
document.addEventListener('dragenter', (e) => { if (!temArquivos(e) || !logado()) return; arrasto++; $('soltar').classList.remove('oculto'); });
document.addEventListener('dragover', (e) => { if (!temArquivos(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = logado() ? 'copy' : 'none'; });
document.addEventListener('dragleave', () => { arrasto = Math.max(0, arrasto - 1); if (!arrasto) $('soltar').classList.add('oculto'); });
document.addEventListener('drop', async (e) => {
  if (!temArquivos(e)) return;
  e.preventDefault();
  arrasto = 0; $('soltar').classList.add('oculto');
  if (!logado()) return;
  const paths = [...e.dataTransfer.files].map((f) => api.caminhoDeArquivo(f)).filter(Boolean);
  if (!paths.length) return;
  toast(`Enviando ${paths.length} item(ns) para o Telegram...`);
  const r = await chamar(null, 'enviarCaminhos', paths);
  if (r) toast(r.enviados ? `${r.enviados} arquivo(s) enviado(s) para a raiz da unidade.` : 'Nada enviado: pastas ainda não são aceitas aqui, arraste os arquivos.', !r.enviados);
});

api.aoMudarEstado(render);
chamar(null, 'estado').then((s) => s && render(s));
carregarHistorico();
