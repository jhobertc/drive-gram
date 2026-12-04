'use strict';
// Tela do Drive Gram no Android.
const { Motor, mensagemErro } = require('./motor');
const { categoria, nomeSeguro, caminhoLivre } = require('../../app_src/src/sync');
const { baseOf, parentOf, norm } = require('../../app_src/src/index-store');
const { buscarNovaVersao } = require('../../app_src/src/versao');

const $ = (id) => document.getElementById(id);

// ---------- ícones (traço 24x24) ----------
const P = {
  pasta: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/>',
  foto: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m21 15-4.5-4.5L7 20"/>',
  video: '<rect x="3" y="5" width="13" height="14" rx="3"/><path d="m16 10 5-3v10l-5-3"/>',
  musica: '<path d="M9 18V6l11-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
  doc: '<path d="M14 3H7.5A2.5 2.5 0 0 0 5 5.5v13A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  app: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8v8M8 12h8"/>',
  zip: '<path d="M14 3H7.5A2.5 2.5 0 0 0 5 5.5v13A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V8z"/><path d="M11 3v2h2v2h-2v2h2v2h-2v3"/>',
  arquivo: '<path d="M14 3H7.5A2.5 2.5 0 0 0 5 5.5v13A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V8z"/><path d="M14 3v5h5"/>',
  busca: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  voltar: '<path d="M15 18l-6-6 6-6"/>',
  mais: '<circle cx="12" cy="5" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="19" r="1.3" fill="currentColor"/>',
  enviar: '<path d="M12 15V4M7 9l5-5 5 5M5 20h14"/>',
  baixar: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  novaPasta: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/><path d="M12 10.5v5M9.5 13h5"/>',
  lixo: '<path d="M4 7h16M10 11v6M14 11v6M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  restaurar: '<path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5"/>',
  abrir: '<path d="M14 4h6v6M20 4l-9 9M19 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 4 18.5v-12A1.5 1.5 0 0 1 5.5 5H10"/>',
  editar: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  relogio: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  arquivos: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/>',
  atualizar: '<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/>',
  fechar: '<path d="M6 6l12 12M18 6 6 18"/>',
  sair: '<path d="M15 4h3.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H15M10 17l-5-5 5-5M5 12h11"/>',
  nuvem: '<path d="M7 18a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 9.5a4 4 0 0 1-.5 8.5z"/>',
};
const ic = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${P[n]}</svg>`;

const TIPOS = {
  Fotos: ['foto', '#f25c78'], 'Vídeos': ['video', '#8b5cf6'], 'Músicas': ['musica', '#f59e0b'], Documentos: ['doc', '#3b82f6'],
  Programas: ['app', '#10b981'], Compactados: ['zip', '#b7791f'],
};
const PASTA = ['pasta', '#2aabee'];
function tipoDe(n) { return n.type === 'dir' ? PASTA : TIPOS[categoria(n.path, '')] || ['arquivo', '#64748b']; }
const tile = ([i, c]) => `<span class="tile" style="--c:${c}">${ic(i)}</span>`;

// ---------- formatação ----------
function fmt(b) {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(b) / Math.log(1024)));
  return `${(b / 1024 ** i).toFixed(i ? 1 : 0).replace('.', ',')} ${u[i]}`;
}
function duracao(s) {
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')} min`;
}
function quando(t) {
  if (!t) return '';
  const d = new Date(t), hoje = new Date();
  const dias = Math.floor((new Date(hoje.toDateString()) - new Date(d.toDateString())) / 86400000);
  if (dias === 0) return `hoje, ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
  if (dias === 1) return 'ontem';
  if (dias < 7) return d.toLocaleDateString('pt-BR', { weekday: 'long' });
  return d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', year: d.getFullYear() === hoje.getFullYear() ? undefined : 'numeric' });
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nItens = (n) => `${n} ${n === 1 ? 'item' : 'itens'}`;
const iniciais = (nome) => (String(nome || '?').trim().split(/\s+/).slice(0, 2).map((p) => p[0]).join('') || '?').toUpperCase();

let tToast;
function toast(msg, erro) {
  const t = $('toast');
  t.textContent = msg; t.className = erro ? 'erro' : ''; t.onclick = null;
  clearTimeout(tToast); tToast = setTimeout(() => t.classList.add('oculto'), erro ? 6000 : 3200);
}
async function tentar(fn, ok) {
  try { const r = await fn(); if (ok) toast(typeof ok === 'function' ? ok(r) : ok); return r; } catch (e) { toast(mensagemErro(e), true); return null; }
}

// ---------- estado da navegação ----------
let estado = null;
let aba = 'arquivos';     // arquivos | recentes | lixeira
let pasta = '/';
let termo = '';
let filtro = null;        // categoria (Fotos, Vídeos...) aberta a partir dos atalhos
let paraSalvar = null;    // arquivos recebidos pelo Compartilhar, esperando a pasta
const motor = new (globalThis.MotorDemo || Motor)(render);

function render(s) {
  estado = s;
  const pronto = s.status === 'pronto';
  $('app').classList.toggle('oculto', !pronto);
  $('telaEspera').classList.toggle('oculto', pronto || ['telefone', 'codigo', 'senha'].includes(s.status));
  $('telaLogin').classList.toggle('oculto', !['telefone', 'codigo', 'senha'].includes(s.status));
  if (!pronto) {
    render.rev = null;
    if ($('telaLogin').classList.contains('oculto')) {
      $('msgEspera').textContent = s.status === 'erro' ? s.erro : s.status === 'carregando' ? 'Carregando seus arquivos…' : 'Conectando ao Telegram…';
      $('btTentar').classList.toggle('oculto', s.status !== 'erro');
      $('girando').classList.toggle('oculto', s.status === 'erro');
    } else renderLogin(s);
    return;
  }
  $('btConta').textContent = iniciais(s.me && s.me.name);
  $('nLixeira').textContent = s.lixeira;
  $('nLixeira').classList.toggle('oculto', !s.lixeira);
  renderTransf(s);
  if (render.rev !== s.rev) { render.rev = s.rev; desenhar(); if (typeof Android !== 'undefined' && Android.mudou) Android.mudou(); }
  else atualizarSub();
}

// ---------- login ----------
function renderLogin(s) {
  const campo = $('loginCampo');
  const cfg = {
    telefone: ['Entre com seu Telegram', 'Digite o número da sua conta, com DDD. O Telegram manda um código para você.', 'tel', '+55 11 91234-5678', 'tel'],
    codigo: ['Digite o código', 'Abra o app do Telegram: o código chegou na conversa "Telegram".', 'text', '•••••', 'one-time-code'],
    senha: ['Senha de verificação', 'Sua conta tem verificação em duas etapas. Digite a senha extra do Telegram.', 'password', 'Senha', 'current-password'],
  }[s.status];
  $('loginTitulo').textContent = cfg[0];
  $('loginDica').textContent = cfg[1];
  const ordem = ['telefone', 'codigo', 'senha'];
  document.querySelectorAll('.passos i').forEach((i) => i.classList.toggle('feito', ordem.indexOf(i.dataset.p) <= ordem.indexOf(s.status)));
  $('btOutroNumero').classList.toggle('oculto', s.status === 'telefone');
  if (campo.dataset.etapa !== s.status) {
    campo.dataset.etapa = s.status; campo.type = cfg[2]; campo.placeholder = cfg[3]; campo.autocomplete = cfg[4];
    campo.inputMode = s.status === 'codigo' ? 'numeric' : s.status === 'telefone' ? 'tel' : 'text';
    campo.value = s.status === 'telefone' ? '+55 ' : '';
    setTimeout(() => campo.focus(), 80);
  }
  $('loginErro').textContent = s.erro || '';
  $('btLogin').disabled = false;
  $('btLogin').textContent = s.status === 'senha' ? 'Entrar' : 'Continuar';
}
$('formLogin').onsubmit = async (e) => {
  e.preventDefault();
  $('btLogin').disabled = true; $('btLogin').textContent = 'Aguarde…'; $('loginErro').textContent = '';
  const v = $('loginCampo').value;
  if (estado.status === 'telefone') await motor.telefone(v);
  else if (estado.status === 'codigo') await motor.codigo(v);
  else await motor.senha(v);
};
$('btOutroNumero').onclick = () => motor.voltarTelefone();
$('btTentar').onclick = () => motor.iniciar();

// ---------- transferências ----------
function renderTransf(s) {
  const el = $('transf');
  el.innerHTML = '';
  const lista = s.atividade.slice(0, 2);
  for (const a of lista) {
    const d = document.createElement('div');
    d.className = 'tr';
    const pct = a.total ? Math.min(100, Math.round((a.done / a.total) * 100)) : 0;
    const partes = [`${pct}%`];
    if (a.vel > 1) partes.push(`${fmt(a.vel)}/s`);
    if (a.eta != null && a.done < a.total) partes.push(`falta ${duracao(a.eta)}`);
    d.innerHTML = `${tile([a.type === 'enviando' ? 'enviar' : 'baixar', '#2aabee'])}<div class="tx"><div class="nome">${esc(a.name)}</div><div class="det">${a.type === 'enviando' ? 'Enviando' : 'Baixando'} · ${partes.join(' · ')}${s.atividade.length > 2 && a === lista[1] ? ` · +${s.atividade.length - 2} na fila` : ''}</div><div class="barra"><i style="width:${pct}%"></i></div></div>`;
    el.appendChild(d);
  }
  $('fab').classList.toggle('oculto', aba !== 'arquivos' || !!termo || !!filtro || !!paraSalvar);
}

// ---------- telas ----------
function atualizarSub() {
  const st = motor.index.stats();
  if (aba === 'arquivos' && pasta === '/' && !termo && !filtro) {
    $('subtitulo').textContent = `${st.files.toLocaleString('pt-BR')} arquivos · ${fmt(st.bytes)}${estado && estado.salvando ? ' · salvando…' : ''}`;
  }
}

function desenhar() {
  document.querySelectorAll('#abas button').forEach((b) => b.classList.toggle('ativa', b.dataset.aba === aba));
  const dentro = aba === 'arquivos' && (pasta !== '/' || !!filtro) && !termo;
  $('btVoltar').classList.toggle('oculto', !dentro && !termo);
  $('topo').classList.toggle('dentro', dentro);
  $('barraBusca').classList.toggle('oculto', aba === 'lixeira' || dentro);
  $('btLimparBusca').classList.toggle('oculto', !termo);
  $('subtitulo').textContent = '';
  renderTransf(estado);
  const c = $('conteudo');
  c.innerHTML = '';
  if (termo) return telaBusca(c);
  if (aba === 'recentes') return telaRecentes(c);
  if (aba === 'lixeira') return telaLixeira(c);
  if (filtro) return telaCategoria(c);
  telaPasta(c);
}

function listaDe(nos, extra) {
  const l = document.createElement('div');
  l.className = 'lista';
  for (const n of nos.slice(0, 800)) l.appendChild(linha(n, extra));
  return l;
}

function linha(n, extra) {
  const d = document.createElement('div');
  d.className = 'item';
  const dir = n.type === 'dir';
  const det = dir ? [nItens(motor.index.list(n.path).length)] : [fmt(n.size), quando(n.mtime)];
  if (extra) det.push(parentOf(n.path) === '/' ? 'Início' : baseOf(parentOf(n.path)));
  d.innerHTML = `${tile(tipoDe(n))}<div class="tx"><div class="nome">${esc(baseOf(n.path))}</div><div class="det">${esc(det.join(' · '))}</div></div><button class="bt-ic" aria-label="Opções">${ic('mais')}</button>`;
  d.onclick = () => (dir ? abrirPasta(n.path) : (paraSalvar ? opcoes(n) : baixar(n, true)));
  d.querySelector('button').onclick = (e) => { e.stopPropagation(); opcoes(n); };
  d.oncontextmenu = (e) => { e.preventDefault(); opcoes(n); };
  return d;
}

function vazio(c, icone, cor, titulo, texto) {
  c.insertAdjacentHTML('beforeend', `<div class="vazio">${tile([icone, cor])}<b>${esc(titulo)}</b><span>${esc(texto)}</span></div>`);
}

function telaPasta(c) {
  if (pasta === '/') {
    $('titulo').textContent = 'Drive Gram';
    atualizarSub();
    const chips = document.createElement('div');
    chips.className = 'chips';
    for (const [nome, t] of Object.entries(TIPOS)) {
      const b = document.createElement('button');
      b.className = 'chip';
      b.style.setProperty('--c', t[1]);
      b.innerHTML = `<span style="color:${t[1]};display:grid">${ic(t[0])}</span>${esc(nome)}`;
      b.onclick = () => { filtro = nome; desenhar(); };
      chips.appendChild(b);
    }
    c.appendChild(chips);
  } else {
    $('titulo').textContent = baseOf(pasta);
    const segs = pasta.split('/').filter(Boolean);
    const tr = document.createElement('div');
    tr.className = 'trilha';
    const add = (nome, p) => { const b = document.createElement('button'); b.textContent = nome; b.onclick = () => abrirPasta(p); tr.appendChild(b); };
    add('Início', '/');
    segs.forEach((s, i) => { tr.append('›'); add(s, '/' + segs.slice(0, i + 1).join('/')); });
    c.appendChild(tr);
    setTimeout(() => { tr.scrollLeft = tr.scrollWidth; }, 0);
  }
  const itens = motor.listar(pasta);
  if (!itens.length) return vazio(c, 'nuvem', '#2aabee', 'Pasta vazia', paraSalvar ? 'Toque em "Salvar aqui" para guardar nesta pasta.' : 'Toque em Enviar para guardar arquivos do celular aqui.');
  const nP = itens.filter((n) => n.type === 'dir').length;
  c.insertAdjacentHTML('beforeend', `<div class="secao"><span>${nP ? `${nP} pasta${nP > 1 ? 's' : ''} · ` : ''}${itens.length - nP} arquivo${itens.length - nP === 1 ? '' : 's'}</span></div>`);
  c.appendChild(listaDe(itens));
}

function telaCategoria(c) {
  $('titulo').textContent = filtro;
  const itens = motor.recentes(filtro, 500);
  $('subtitulo').textContent = `${itens.length} arquivo${itens.length === 1 ? '' : 's'}, mais novos primeiro`;
  if (!itens.length) return vazio(c, TIPOS[filtro][0], TIPOS[filtro][1], `Nenhum arquivo em ${filtro}`, 'Quando você guardar, eles aparecem aqui.');
  c.appendChild(listaDe(itens, true));
}

function telaRecentes(c) {
  $('titulo').textContent = 'Recentes';
  const itens = motor.recentes(null, 150);
  if (!itens.length) return vazio(c, 'relogio', '#2aabee', 'Nada por aqui ainda', 'Os arquivos que você guardar aparecem aqui.');
  const grupos = new Map();
  for (const n of itens) {
    const dias = Math.floor((new Date(new Date().toDateString()) - new Date(new Date(n.mtime || 0).toDateString())) / 86400000);
    const g = dias <= 0 ? 'Hoje' : dias === 1 ? 'Ontem' : dias < 7 ? 'Últimos 7 dias' : dias < 31 ? 'Este mês' : 'Mais antigos';
    if (!grupos.has(g)) grupos.set(g, []);
    grupos.get(g).push(n);
  }
  for (const [g, nos] of grupos) {
    c.insertAdjacentHTML('beforeend', `<div class="secao"><span>${g}</span></div>`);
    c.appendChild(listaDe(nos, true));
  }
}

function telaBusca(c) {
  $('titulo').textContent = 'Busca';
  const itens = motor.buscar(termo);
  if (!itens.length) return vazio(c, 'busca', '#64748b', 'Nada encontrado', `Nenhum arquivo com "${termo}".`);
  c.insertAdjacentHTML('beforeend', `<div class="secao"><span>${itens.length >= 300 ? '300+' : itens.length} resultado${itens.length === 1 ? '' : 's'}</span></div>`);
  c.appendChild(listaDe(itens, true));
}

function telaLixeira(c) {
  $('titulo').textContent = 'Lixeira';
  const l = motor.recursos.lixeira();
  if (!l.length) return vazio(c, 'lixo', '#64748b', 'Lixeira vazia', 'O que você apagar fica aqui por 30 dias e pode voltar.');
  c.insertAdjacentHTML('beforeend', '<p class="aviso">Itens ficam aqui por 30 dias. Para apagar de vez, use o Drive Gram no computador.</p>');
  const lista = document.createElement('div');
  lista.className = 'lista';
  for (const x of l) {
    const d = document.createElement('div');
    d.className = 'item';
    const dias = Math.max(0, Math.ceil((x.expira - Date.now()) / 86400000));
    const det = [fmt(x.size), x.type === 'dir' ? `${x.arquivos} arquivos` : '', `some em ${dias} dia${dias === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
    d.innerHTML = `${tile(tipoDe(x))}<div class="tx"><div class="nome">${esc(x.nome)}</div><div class="det">${esc(det)}</div></div><button class="bt-ic" aria-label="Restaurar">${ic('restaurar')}</button>`;
    const restaurar = () => tentar(() => motor.recursos.restaurar(x.id), (r) => `"${x.nome}" voltou para ${parentOf(r.path) === '/' ? 'o Início' : baseOf(parentOf(r.path))}.`);
    d.querySelector('button').onclick = (e) => { e.stopPropagation(); restaurar(); };
    d.onclick = () => folha(cabecalho(x, x.nome, det), [{ i: 'restaurar', t: 'Restaurar', fn: restaurar }]);
    lista.appendChild(d);
  }
  c.appendChild(lista);
}

function abrirPasta(p) {
  termo = ''; $('busca').value = ''; filtro = null; aba = 'arquivos'; pasta = norm(p);
  desenhar();
  $('conteudo').scrollTop = 0;
}

// ---------- folhas ----------
function fecharFolha() { $('folha').classList.add('oculto'); $('fundo').classList.add('oculto'); if (fecharFolha.aoFechar) { const f = fecharFolha.aoFechar; fecharFolha.aoFechar = null; f(); } }
$('fundo').onclick = fecharFolha;
function mostrarFolha(html) {
  const f = $('folha');
  f.innerHTML = '<div class="alca"></div>' + html;
  f.classList.remove('oculto'); $('fundo').classList.remove('oculto');
  return f;
}
const cabecalho = (n, titulo, det) => `<div class="cab">${tile(tipoDe(n))}<div class="tx"><b>${esc(titulo)}</b><span>${esc(det || '')}</span></div></div>`;
function folha(cab, ops) {
  const f = mostrarFolha(cab);
  for (const o of ops) {
    const b = document.createElement('button');
    b.className = 'op' + (o.perigo ? ' perigo' : '');
    b.innerHTML = `${ic(o.i)}<span>${esc(o.t)}</span>`;
    b.onclick = () => { fecharFolha(); o.fn(); };
    f.appendChild(b);
  }
}
function pergunta(titulo, valor, botao) {
  return new Promise((res) => {
    const f = mostrarFolha(`<form><h3>${esc(titulo)}</h3><input required><div class="botoes"><button type="button" class="bt texto">Cancelar</button><button type="submit" class="bt cheio">${esc(botao || 'OK')}</button></div></form>`);
    const inp = f.querySelector('input');
    inp.value = valor || '';
    let feito = false;
    fecharFolha.aoFechar = () => { if (!feito) res(null); };
    f.querySelector('form').onsubmit = (e) => { e.preventDefault(); feito = true; fecharFolha(); res(inp.value.trim()); };
    f.querySelector('.texto').onclick = () => fecharFolha();
    setTimeout(() => { inp.focus(); const ponto = inp.value.lastIndexOf('.'); inp.setSelectionRange(0, ponto > 0 ? ponto : inp.value.length); }, 60);
  });
}
function confirmar(titulo, texto, botao) {
  return new Promise((res) => {
    const f = mostrarFolha(`<form><h3>${esc(titulo)}</h3><p class="dica">${esc(texto)}</p><div class="botoes"><button type="button" class="bt texto">Cancelar</button><button type="submit" class="bt perigo">${esc(botao)}</button></div></form>`);
    let feito = false;
    fecharFolha.aoFechar = () => { if (!feito) res(false); };
    f.querySelector('form').onsubmit = (e) => { e.preventDefault(); feito = true; fecharFolha(); res(true); };
    f.querySelector('.texto').onclick = () => fecharFolha();
  });
}

function opcoes(n) {
  const nome = baseOf(n.path);
  const dir = n.type === 'dir';
  const ops = dir
    ? [{ i: 'pasta', t: 'Abrir pasta', fn: () => abrirPasta(n.path) }]
    : [{ i: 'abrir', t: 'Abrir', fn: () => baixar(n, true) }, { i: 'baixar', t: 'Salvar em Downloads', fn: () => baixar(n, false) }];
  if (termo || filtro || aba === 'recentes') ops.push({ i: 'pasta', t: 'Mostrar na pasta', fn: () => abrirPasta(parentOf(n.path)) });
  ops.push(
    { i: 'editar', t: 'Renomear', fn: async () => { const v = await pergunta('Renomear', nome, 'Salvar'); if (v && v !== nome) tentar(() => motor.renomear(n.path, v), 'Renomeado.'); } },
    { i: 'lixo', t: 'Mover para a Lixeira', perigo: true, fn: () => tentar(() => motor.apagar(n.path), `"${nome}" foi para a Lixeira.`) },
  );
  folha(cabecalho(n, nome, dir ? nItens(motor.index.list(n.path).length) : `${fmt(n.size)} · ${quando(n.mtime)}`), ops);
}

async function baixar(n, abrir) {
  const nome = baseOf(n.path);
  toast(abrir ? `Abrindo "${nome}"…` : `Baixando "${nome}"…`);
  const uri = await tentar(() => motor.baixar(n.path));
  if (!uri) return;
  if (abrir) { if (!Android.abrir(uri, Android.mimeDe(nome))) toast('Salvo em Downloads/Drive Gram. Nenhum app do celular abre esse tipo de arquivo.'); else $('toast').classList.add('oculto'); }
  else toast(`Salvo em Downloads/Drive Gram.`);
}

function conta() {
  const st = motor.index.stats();
  const me = estado.me || {};
  const h = motor.recursos.historico();
  const f = mostrarFolha(`<div class="conta"><span class="avatar">${esc(iniciais(me.name))}</span><b>${esc(me.name || 'Sua conta')}</b><span class="dica">${esc([me.username ? '@' + me.username : '', me.phone ? '+' + me.phone : ''].filter(Boolean).join(' · '))}</span></div>
    <div class="numeros"><div><b>${st.files.toLocaleString('pt-BR')}</b><span>arquivos</span></div><div><b>${fmt(st.bytes)}</b><span>no Telegram</span></div><div><b>${fmt(h.resumo.enviadosHoje + h.resumo.baixadosHoje)}</b><span>transferidos hoje</span></div></div>`);
  for (const o of [
    { i: 'atualizar', t: 'Buscar mudanças do computador', fn: () => tentar(() => motor.buscarMudancas(), 'Tudo atualizado.') },
    { i: 'relogio', t: 'Registro (para diagnóstico)', fn: registro },
    { i: 'sair', t: 'Sair da conta', perigo: true, fn: async () => { if (await confirmar('Sair da conta?', 'Seus arquivos continuam no Telegram. Para voltar, é só entrar de novo com o número.', 'Sair')) motor.sair(); } },
  ]) {
    const b = document.createElement('button');
    b.className = 'op' + (o.perigo ? ' perigo' : '');
    b.innerHTML = `${ic(o.i)}<span>${esc(o.t)}</span>`;
    b.onclick = () => { fecharFolha(); o.fn(); };
    f.appendChild(b);
  }
}

/** Últimas linhas do log do motor: mostra o que aconteceu num envio que travou ou deu erro. */
function registro() {
  const txt = motor.logs.slice(-150).join('\n') || 'Nada registrado ainda.';
  const f = mostrarFolha(`<h3>Registro</h3><pre class="registro">${esc(txt)}</pre><div class="botoes"><button type="button" class="bt texto">Fechar</button><button type="button" class="bt cheio">Copiar</button></div>`);
  f.querySelector('.registro').scrollTop = 1e9;
  f.querySelector('.texto').onclick = () => fecharFolha();
  f.querySelector('.cheio').onclick = () => navigator.clipboard.writeText(txt).then(() => toast('Registro copiado.'), () => toast('Não consegui copiar.', true));
}
// erros soltos também vão para o registro
window.addEventListener('error', (e) => motor.log('Erro:', e.message));
window.addEventListener('unhandledrejection', (e) => motor.log('Erro:', mensagemErro(e.reason)));

// ---------- enviar ----------
$('fab').innerHTML = `${ic('enviar')}Enviar`;
$('fab').onclick = () => {
  const f = mostrarFolha(`<div class="cab"><div class="tx"><b>Adicionar em ${esc(pasta === '/' ? 'Início' : baseOf(pasta))}</b></div></div><div class="grade"><button data-o="arq">${tile(['enviar', '#2aabee'])}Enviar arquivos</button><button data-o="pasta">${tile(['novaPasta', '#f59e0b'])}Nova pasta</button></div>`);
  f.querySelector('[data-o=arq]').onclick = () => {
    fecharFolha();
    if (typeof Android !== 'undefined' && Android.escolher && Android.escolher()) return; // seletor do Android (lê por posição, rápido)
    $('escolher').click();
  };
  f.querySelector('[data-o=pasta]').onclick = async () => { fecharFolha(); const v = await pergunta('Nova pasta', '', 'Criar'); if (v) tentar(() => motor.novaPasta(pasta, v)); };
};
async function enviarPara(arqs, destino) {
  toast(`Enviando ${arqs.length} arquivo${arqs.length > 1 ? 's' : ''} para ${destino === '/' ? 'o Início' : baseOf(destino)}…`);
  const r = await motor.enviar(arqs, destino);
  if (r.erros.length) toast(`${r.ok} enviado(s), ${r.erros.length} com erro. ${r.erros[0]}`, true);
  else toast(`${r.ok} arquivo${r.ok > 1 ? 's' : ''} guardado${r.ok > 1 ? 's' : ''} no Telegram.`);
}
$('escolher').onchange = () => {
  const arqs = [...$('escolher').files];
  $('escolher').value = '';
  if (arqs.length) enviarPara(arqs, pasta);
};

// ---------- receber do Compartilhar (Chrome, Galeria...) ----------
/** Arquivo de outro app, lido por trechos via MainActivity (/compartilhado/n com Range): não carrega tudo na memória. */
class ArquivoCompartilhado {
  constructor(url, size, name, ini = 0, token = null) { this.url = url; this.size = size; this.name = name; this.ini = ini; this.token = token; this.lastModified = Date.now(); }
  slice(a = 0, b = this.size) { b = Math.min(b, this.size); return new ArquivoCompartilhado(this.url, Math.max(0, b - a), this.name, this.ini + a, this.token); }
  async arrayBuffer() {
    if (!this.size) return new ArrayBuffer(0);
    // com token: o Java lê direto pela posição (o fetch pelo interceptador do WebView falhava com muitos pedaços)
    if (this.token && typeof Android !== 'undefined' && Android.ler) {
      for (let t = 0; ; t++) {
        const b64 = Android.ler(this.token, this.ini, this.size);
        const b = b64 ? Buffer.from(b64, 'base64') : null;
        if (b && b.length === this.size) return b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
        if (t >= 4) throw new Error('Não consegui ler o arquivo: ' + (b ? 'leitura incompleta' : Android.erroLeitura()));
        await new Promise((ok) => setTimeout(ok, 300 * (t + 1)));
      }
    }
    // a leitura às vezes falha sozinha ("Failed to fetch") com muitos pedaços ao mesmo tempo: tenta de novo antes de desistir
    for (let t = 0; ; t++) {
      try {
        const r = await fetch(this.url, { headers: { Range: `bytes=${this.ini}-${this.ini + this.size - 1}` } }).catch((e) => { throw new Error(`leitura alternativa (sem token): ${e.message}`); });
        if (r.status === 404) throw Object.assign(new Error('Não consegui ler o arquivo (o outro app tirou a permissão?).'), { fim: true });
        if (!r.ok) throw new Error(`leitura deu ${r.status}`);
        const b = await r.arrayBuffer();
        if (b.byteLength !== this.size) throw new Error('leitura incompleta');
        return b;
      } catch (e) {
        if (e.fim || t >= 4) throw e;
        await new Promise((ok) => setTimeout(ok, 300 * (t + 1)));
      }
    }
  }
}
/** Arquivos escolhidos no seletor do Android (MainActivity): sobem para a pasta aberta. */
window.aoEscolher = (lista) => {
  const destino = pasta;
  const arqs = lista.filter((x) => x.tamanho >= 0).map((x) => new ArquivoCompartilhado(x.url, x.tamanho, x.nome, 0, x.token));
  lista.filter((x) => !(x.tamanho >= 0)).forEach((x) => Android.soltar(x.token));
  if (arqs.length < lista.length) toast(`${lista.length - arqs.length} item(ns) não puderam ser lidos.`, true);
  if (arqs.length) enviarPara(arqs, destino).finally(() => arqs.forEach((a) => Android.soltar(a.token)));
};
window.aoCompartilhar = () => {
  if (typeof Android === 'undefined' || !Android.compartilhados) return;
  const lista = JSON.parse(Android.compartilhados() || '[]');
  if (!lista.length) return;
  const ruins = lista.filter((x) => !(x.tamanho >= 0));
  paraSalvar = lista.filter((x) => x.tamanho >= 0).map((x) => new ArquivoCompartilhado(x.url, x.tamanho, x.nome, 0, x.token));
  if (ruins.length) toast(`${ruins.length} item(ns) não puderam ser lidos.`, true);
  if (!paraSalvar.length) { paraSalvar = null; Android.limparCompartilhados(); return; }
  aba = 'arquivos'; termo = ''; filtro = null;
  desenharSalvar();
  if (estado && estado.status === 'pronto') desenhar();
};
function desenharSalvar() {
  const el = $('salvarAqui');
  el.classList.toggle('oculto', !paraSalvar);
  if (!paraSalvar) return;
  const total = paraSalvar.reduce((s, f) => s + f.size, 0);
  const nome = paraSalvar.length === 1 ? `"${paraSalvar[0].name}"` : `${paraSalvar.length} arquivos`;
  el.innerHTML = `<p><b>Salvar ${esc(nome)}</b>${fmt(total)} · abra a pasta onde quer guardar</p><div class="acoes"><button class="bt leve" data-o="nao">Cancelar</button><button class="bt cheio" data-o="sim">Salvar aqui</button></div>`;
  el.querySelector('[data-o=nao]').onclick = () => { paraSalvar.forEach((a) => a.token && Android.soltar(a.token)); paraSalvar = null; Android.limparCompartilhados(); desenharSalvar(); desenhar(); };
  el.querySelector('[data-o=sim]').onclick = async () => {
    const arqs = paraSalvar;
    paraSalvar = null; desenharSalvar(); desenhar();
    await enviarPara(arqs, pasta);
    arqs.forEach((a) => a.token && Android.soltar(a.token));
    if (!paraSalvar) Android.limparCompartilhados();
  };
}

// ---------- navegação ----------
document.querySelectorAll('#abas button').forEach((b) => {
  b.innerHTML = `<span>${ic(b.dataset.aba === 'arquivos' ? 'arquivos' : b.dataset.aba === 'recentes' ? 'relogio' : 'lixo')}</span>` + b.innerHTML.replace('<span></span>', '');
  b.onclick = () => {
    if (aba === b.dataset.aba && aba === 'arquivos') { abrirPasta('/'); return; }
    aba = b.dataset.aba; termo = ''; $('busca').value = ''; filtro = null; desenhar(); $('conteudo').scrollTop = 0;
  };
});
$('btVoltar').innerHTML = ic('voltar');
$('btVoltar').onclick = () => voltar();
$('btConta').onclick = () => conta();
document.querySelector('.ic-busca').outerHTML = ic('busca');
$('btLimparBusca').innerHTML = ic('fechar');
$('btLimparBusca').onclick = () => { termo = ''; $('busca').value = ''; desenhar(); };
let tBusca;
$('busca').oninput = () => { clearTimeout(tBusca); tBusca = setTimeout(() => { termo = $('busca').value.trim(); if (aba === 'lixeira') aba = 'arquivos'; desenhar(); }, 200); };
$('busca').onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); };

/** Botão voltar do Android: true = tratado aqui; false = o app vai para o fundo. */
function voltar() {
  if (!$('folha').classList.contains('oculto')) { fecharFolha(); return true; }
  if (termo) { termo = ''; $('busca').value = ''; desenhar(); return true; }
  if (filtro) { filtro = null; desenhar(); return true; }
  if (aba !== 'arquivos') { aba = 'arquivos'; desenhar(); return true; }
  if (pasta !== '/') { abrirPasta(parentOf(pasta)); return true; }
  return false;
}
window.voltar = voltar;

// app indo para o fundo: salva o índice já (o Android pode fechar o app depois)
document.addEventListener('visibilitychange', () => {
  if (!estado || estado.status !== 'pronto') return;
  if (document.hidden) { if (estado.salvando) motor.salvarIndice().catch(() => {}); }
  else motor.buscarMudancas().catch(() => {});
});

// ---------- ponte para o provedor de documentos (Provedor.java: Drive Gram no app Arquivos e no "Salvar em") ----------
// Cada função devolve algo serializável (nunca undefined: o Java lê undefined como "não logado").
const junta = (pai, nome) => (pai === '/' ? `/${nome}` : `${pai}/${nome}`);
const doc = (n) => (n ? { path: n.path, type: n.type, size: n.size || 0, mtime: n.mtime || 0 } : null);
window.dg = {
  pronto: () => !!estado && estado.status === 'pronto',
  info: (p) => doc(motor.index.get(p)),
  listar: (p) => motor.listar(p).map(doc),
  buscar: (t) => motor.buscar(t).map(doc),
  criarPasta: (pai, nome) => motor.novaPasta(pai, nome).path,
  caminhoLivre: (pai, nome) => caminhoLivre(motor.index, junta(pai, nomeSeguro(nome, 'arquivo'))),
  apagar: (p) => { motor.apagar(p); return true; },
  renomear: (p, nome) => { motor.renomear(p, nome); return junta(parentOf(p), nomeSeguro(nome, '')); },
  /** Baixa para o arquivo que o Java abriu (id); o Java espera o Android.concluir/cancelar. */
  baixarPara: (p, id) => { motor.baixar(p, id).catch(() => {}); return true; },
  /** Envia o arquivo que outro app gravou (servido pelo Java em /local/<token>) para o caminho exato. */
  enviar: (url, size, p, token) => {
    motor._enviarUm(new ArquivoCompartilhado(url, size, baseOf(p), 0, token), parentOf(p), p)
      .then(() => Android.fimEnvio(token, true), (e) => { toast(`Não consegui salvar "${baseOf(p)}": ${mensagemErro(e)}`, true); Android.fimEnvio(token, false); });
    return true;
  },
};

motor.iniciar();
window.aoCompartilhar();

// aviso de versão nova: só avisa; a pessoa baixa pela página da Release
buscarNovaVersao(__VERSAO_APP__).then((v) => {
  if (!v) return;
  toast(`Versão ${v.versao} disponível. Toque aqui para baixar.`);
  const t = $('toast');
  t.onclick = () => Android.abrirLink(v.url);
  clearTimeout(tToast); tToast = setTimeout(() => t.classList.add('oculto'), 15000);
});
