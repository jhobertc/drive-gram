'use strict';
const { app, BrowserWindow, ipcMain, Tray, Menu, shell, safeStorage, nativeImage, dialog, Notification, screen } = require('electron');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const { Engine } = require('./src/engine');
const { spawn } = require('child_process');
const { winfspInstalled } = require('./src/mount');
const { buscarNovaVersao } = require('./src/versao');

app.setName('Drive Gram');
if (!process.argv.some((a) => a.startsWith('--user-data-dir='))) {
  app.setPath('userData', path.join(app.getPath('appData'), 'Jhobert - Drive Gram'));
}

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

// Versão portátil: guarda tudo ao lado do .exe
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
const dataDir = portableDir ? path.join(portableDir, 'Jhobert - Drive Gram-dados') : path.join(app.getPath('userData'), 'dados');
fs.mkdirSync(dataDir, { recursive: true });
const configFile = path.join(dataDir, 'config.json');
const IS_MAC = process.platform === 'darwin';
// Depois da migração (sem nenhum *Enc no config), o Chromium não precisa mais do Keychain: usar o mock keychain para nunca pedir senha.
try {
  const rawCfg = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : {};
  const temEnc = Object.keys(rawCfg).some((k) => k.endsWith('Enc'));
  if (IS_MAC && !temEnc) app.commandLine.appendSwitch('use-mock-keychain');
} catch {}
const rcloneBin = IS_MAC ? 'rclone' : 'rclone.exe';
const rcloneCandidates = app.isPackaged
  ? [path.join(process.resourcesPath, 'vendor', rcloneBin)]
  : [path.join(__dirname, 'vendor', rcloneBin), path.join(__dirname, '..', 'vendor', rcloneBin)];
const rclonePath = rcloneCandidates.find((p) => fs.existsSync(p)) || rcloneCandidates[0];
const iconPath = path.join(__dirname, 'assets', IS_MAC ? 'icon.png' : 'icon.ico');
const winfspMsi = app.isPackaged ? path.join(process.resourcesPath, 'vendor', 'winfsp.msi') : path.join(__dirname, 'vendor', 'winfsp.msi');

// ---------- Config com segredos cifrados (safeStorage / Keychain no Mac / DPAPI no Windows) ----------
const SECRET_KEYS = ['apiHash', 'session'];
// Registro em arquivo (dados/registro.log) — ajuda a entender problemas sem precisar de console.
const arqRegistro = path.join(dataDir, 'registro.log');
function registrar(line) {
  try {
    const st = fs.statSync(arqRegistro);
    if (st.size > 1024 * 1024) fs.renameSync(arqRegistro, arqRegistro + '.1');
  } catch {}
  try { fs.appendFileSync(arqRegistro, line + (IS_MAC ? '\n' : '\r\n')); } catch {}
}

const arqChaveLocal = path.join(dataDir, '.chave-local');
function obterChaveLocal() {
  try {
    const b = fs.readFileSync(arqChaveLocal);
    if (b.length === 32) return b;
  } catch {}
  const k = crypto.randomBytes(32);
  fs.writeFileSync(arqChaveLocal, k, { mode: 0o600 });
  try { fs.chmodSync(arqChaveLocal, 0o600); } catch {}
  return k;
}
function cifrarLocal(texto) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', obterChaveLocal(), iv);
  const enc = Buffer.concat([c.update(String(texto), 'utf8'), c.final()]);
  const tag = c.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}
function decifrarLocal(b64) {
  const buf = Buffer.from(b64, 'base64');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const enc = buf.subarray(28);
  const d = crypto.createDecipheriv('aes-256-gcm', obterChaveLocal(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

function loadConfig() {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') registrar('config.json ilegível: ' + e.message); }
  const cfg = { ...raw };
  let migrou = false;
  registrar(`--- Iniciando v${app.getVersion()} (${app.isPackaged ? 'instalado' : 'dev'}) dados=${dataDir} cifra=local-aes256`);
  for (const k of SECRET_KEYS) {
    if (raw[k + 'Local']) {
      try { cfg[k] = decifrarLocal(raw[k + 'Local']); registrar(`${k}: lido local (${cfg[k].length})`); }
      catch (e) { cfg[k] = ''; registrar(`${k}: NÃO consegui decifrar local: ${e.message}`); }
      delete cfg[k + 'Local'];
    } else if (raw[k + 'Enc']) {
      try { cfg[k] = safeStorage.decryptString(Buffer.from(raw[k + 'Enc'], 'base64')); registrar(`${k}: lido (${cfg[k].length})`); migrou = true; }
      catch (e) { cfg[k] = ''; registrar(`${k}: NÃO consegui decifrar: ${e.message}`); }
      delete cfg[k + 'Enc'];
    } else {
      registrar(`${k}: ${raw[k] ? 'em texto' : 'não salvo'}`);
    }
  }
  if (migrou) {
    try { saveConfig(cfg); registrar('segredos migrados do Keychain para chave local'); }
    catch (e) { registrar('falha migrando: ' + e.message); }
  }
  return cfg;
}
function saveConfig(cfg) {
  const out = { ...cfg };
  for (const k of SECRET_KEYS) {
    if (out[k]) { out[k + 'Local'] = cifrarLocal(out[k]); delete out[k]; }
    delete out[k + 'Enc'];
  }
  const tmp = configFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2));
  fs.renameSync(tmp, configFile);
}

let win = null;
let tray = null;
let trayWin = null;
let lastTrayBlur = 0;
let lastTrayMenuTpl = [];
let engine = null;
let quitting = false;
let config = {};

function send(ch, data) {
  for (const w of [win, trayWin]) {
    try {
      if (w && !w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) w.webContents.send(ch, data);
    } catch {}
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1040, height: 700, minWidth: 760, minHeight: 540,
    backgroundColor: '#EBF4FB',
    title: 'Drive Gram',
    icon: iconPath,
    autoHideMenuBar: true,
    show: !process.argv.includes('--oculto'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if (process.env.DRIVEGRAM_SHOT && !app.isPackaged) { // teste: salva print da janela e fecha
    win.webContents.on('did-finish-load', () => setTimeout(async () => {
      fs.writeFileSync(process.env.DRIVEGRAM_SHOT, (await win.webContents.capturePage()).toPNG());
      quitting = true; app.exit(0);
    }, 2500));
  }
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (!config.trayHintShown && tray && process.platform === 'win32' && typeof tray.displayBalloon === 'function') {
      tray.displayBalloon({ title: 'Drive Gram', content: 'Continua rodando aqui na bandeja. A unidade segue montada.', iconType: 'info' });
      config.trayHintShown = true; saveConfig(config);
    }
  });
}

function fmtBytes(b) {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(Math.floor(Math.log(b) / Math.log(1024)), u.length - 1);
  return (b / 1024 ** i).toFixed(i ? 1 : 0).replace('.', ',') + ' ' + u[i];
}

function notificar(titulo, corpo) {
  try {
    if (Notification.isSupported()) new Notification({ title: titulo, body: corpo }).show();
  } catch {}
}

function mostrarJanelaPrincipal(focarBusca = false) {
  if (trayWin && !trayWin.isDestroyed()) trayWin.hide();
  if (!win || win.isDestroyed()) createWindow();
  if (IS_MAC) {
    const cursorPt = screen.getCursorScreenPoint();
    const disp = screen.getDisplayNearestPoint(cursorPt);
    const wb = win.getBounds();
    const wa = disp.workArea;
    const cx = wb.x + wb.width / 2;
    const cy = wb.y + wb.height / 2;
    if (cx < disp.bounds.x || cx >= disp.bounds.x + disp.bounds.width || cy < disp.bounds.y || cy >= disp.bounds.y + disp.bounds.height) {
      win.setPosition(
        Math.round(wa.x + (wa.width - wb.width) / 2),
        Math.round(wa.y + (wa.height - wb.height) / 2)
      );
    }
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    app.focus({ steal: true });
    win.show();
    win.moveTop();
    win.focus();
    setTimeout(() => {
      try { if (win && !win.isDestroyed()) win.setVisibleOnAllWorkspaces(false); } catch {}
    }, 300);
  } else {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  if (focarBusca) send('abrirBusca', true);
}

function createTrayWindow() {
  if (!IS_MAC) return;
  trayWin = new BrowserWindow({
    width: 360,
    height: 480,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    type: 'panel',
    backgroundColor: '#F2F8FD',
    hasShadow: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  trayWin.setAlwaysOnTop(true, 'pop-up-menu');
  trayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  trayWin.loadFile(path.join(__dirname, 'renderer', 'tray.html'));
  trayWin.on('blur', () => {
    lastTrayBlur = Date.now();
    if (trayWin && !trayWin.isDestroyed()) trayWin.hide();
  });
  trayWin.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    trayWin.hide();
  });
}

function toggleTrayPopover(bounds) {
  if (!trayWin || trayWin.isDestroyed()) createTrayWindow();
  if (trayWin.isVisible() || Date.now() - lastTrayBlur < 220) {
    trayWin.hide();
    return;
  }
  const cursorPt = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursorPt);
  let anchorX = cursorPt.x;
  let anchorY = disp.workArea.y;
  if (bounds && bounds.width > 0 && bounds.x >= disp.bounds.x && bounds.x < disp.bounds.x + disp.bounds.width) {
    anchorX = Math.round(bounds.x + bounds.width / 2);
    anchorY = Math.round(bounds.y + bounds.height);
  }
  const pw = 360, ph = 480;
  const x = Math.max(disp.bounds.x + 8, Math.min(anchorX - Math.round(pw / 2), disp.bounds.x + disp.bounds.width - pw - 8));
  const y = Math.max(disp.workArea.y + 4, anchorY + 4);
  trayWin.setBounds({ x, y, width: pw, height: ph }, false);
  trayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  trayWin.setAlwaysOnTop(true, 'pop-up-menu');
  trayWin.showInactive();
  trayWin.focus();
  if (engine) send('estado', engine.state());
}

function abrirBuscaNaJanela() {
  mostrarJanelaPrincipal(true);
}

function abrirPastaMontada() {
  if (!engine || !engine.mounter.letter) return;
  if (trayWin && !trayWin.isDestroyed()) trayWin.hide();
  const target = IS_MAC ? (engine.mounter.mountPath || engine.mounter.letter) : `${engine.mounter.letter}:\\`;
  if (IS_MAC) spawn('/usr/bin/open', [target], { detached: true, stdio: 'ignore' }).unref();
  else shell.openPath(target);
}

async function enviarPeloDialogo() {
  if (trayWin && !trayWin.isDestroyed()) trayWin.hide();
  if (IS_MAC) app.focus({ steal: true });
  const parentWin = win && !win.isDestroyed() && win.isVisible() && win.isFocused() ? win : undefined;
  const opts = {
    title: 'Enviar arquivo(s) para o Drive Gram',
    buttonLabel: 'Enviar',
    properties: ['openFile', 'multiSelections'],
  };
  const r = parentWin ? await dialog.showOpenDialog(parentWin, opts) : await dialog.showOpenDialog(opts);
  if (r.canceled || !r.filePaths || !r.filePaths.length) return { enviados: 0 };
  const res = await engine.enviarArquivosLocais(r.filePaths, '/');
  if (res.enviados) notificar('Drive Gram', `${res.enviados} arquivo(s) enviado(s) com sucesso!`);
  return res;
}

let novaVersao = null; // { versao, url } quando há Release mais nova no GitHub

function updateTray(state) {
  if (!tray) return;
  const logado = state && (state.status === 'conectado' || state.status === 'montado');
  const m = state && state.mounted;
  const acts = (state && state.activity) || [];
  const targetLabel = m ? (IS_MAC ? (m.mountPath || m.letter) : `${m.letter}:`) : '';

  if (IS_MAC) {
    if (acts.length) {
      const a = acts[0];
      const pct = a.total ? Math.min(99, Math.round((a.done / a.total) * 100)) : 0;
      const arrow = a.type === 'baixando' ? '↓' : '↑';
      tray.setTitle(` ${arrow} ${pct}%`, { fontType: 'monospacedDigit' });
    } else if (state && state.sync && state.sync.rodando) {
      tray.setTitle(' ↻');
    } else {
      tray.setTitle('');
    }
  }

  tray.setToolTip(m ? `Drive Gram — ${targetLabel} montado` : 'Drive Gram');
  const tpl = [
    { label: `Jhobert - Drive Gram · ${m ? 'Montado' : logado ? 'Conectado' : 'Desconectado'}`, enabled: false },
  ];
  if (novaVersao) tpl.push({ label: `Baixar a versão ${novaVersao.versao}…`, click: () => shell.openExternal(novaVersao.url) });
  if (logado && state.user) {
    const arqs = (state.stats?.files || 0).toLocaleString('pt-BR');
    tpl.push({ label: `${state.user.name || state.user.phone} · ${arqs} arqs (${fmtBytes(state.stats?.bytes || 0)})`, enabled: false });
  }
  for (const a of acts.slice(0, 3)) {
    const arrow = a.type === 'baixando' ? '↓' : '↑';
    const prog = a.total ? `${Math.round((a.done / a.total) * 100)}%` : fmtBytes(a.done);
    tpl.push({ label: `${arrow} ${a.name} (${prog})`, enabled: false });
  }
  tpl.push(
    { type: 'separator' },
    { label: IS_MAC ? 'Abrir no Finder' : `Abrir unidade ${m ? m.letter + ':' : ''}`, enabled: !!m, click: abrirPastaMontada },
    { label: 'Buscar arquivos…', accelerator: 'CommandOrControl+K', enabled: !!logado, click: () => abrirBuscaNaJanela() },
    { label: 'Enviar arquivo(s) rápido…', enabled: !!logado, click: () => enviarPeloDialogo().catch((err) => notificar('Drive Gram — Erro', err.message)) },
    { type: 'separator' },
    { label: 'Sincronizar conversas agora', enabled: !!(logado && !(state.sync && state.sync.rodando)), click: () => engine.sincronizar().catch(() => {}) },
    { label: 'Buscar mudanças do Telegram', enabled: !!logado, click: () => engine.buscarMudancas().catch(() => {}) },
    { label: 'Salvar backup do índice', enabled: !!logado, click: () => engine.backupNow().catch(() => {}) },
    { type: 'separator' },
    m ? { label: 'Desmontar unidade', click: () => engine.unmount() } : { label: 'Montar unidade', enabled: !!logado, click: () => doMount() },
    { label: 'Abrir painel do Drive Gram', click: () => mostrarJanelaPrincipal(false) },
    { type: 'separator' },
    { label: 'Sair', accelerator: 'CommandOrControl+Q', click: () => quitApp() },
  );
  lastTrayMenuTpl = tpl;
  if (!IS_MAC) tray.setContextMenu(Menu.buildFromTemplate(tpl));
}

// ---------- WinFsp (vem junto no app): sem ele a unidade fica limitada a arquivos de 50 MB ----------
let instalandoWinfsp = null;
function instalarWinfsp() {
  if (winfspInstalled()) return Promise.resolve(true);
  if (!fs.existsSync(winfspMsi)) return Promise.resolve(false);
  if (instalandoWinfsp) return instalandoWinfsp;
  engine.log('Instalando o WinFsp (componente da unidade). Confirme a permissão do Windows...');
  instalandoWinfsp = new Promise((resolve) => {
    const p = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'msiexec.exe'), ['/i', winfspMsi, '/passive', '/norestart'], { windowsHide: false });
    p.on('error', () => resolve(-1));
    p.on('exit', (code) => resolve(code));
  }).then((code) => {
    const ok = winfspInstalled();
    engine.log(ok ? 'WinFsp instalado: unidade sem limite de tamanho.' : `O WinFsp não foi instalado (código ${code}). A unidade vai funcionar no modo limitado.`);
    instalandoWinfsp = null;
    engine._emit();
    return ok;
  });
  return instalandoWinfsp;
}

async function doMount(letter) {
  if (engine.mounter.letter) return engine.state();
  // primeira montagem sem WinFsp: instala sozinho (uma vez; depois só pelo botão)
  if (!winfspInstalled() && !config.winfspPerguntado) {
    config.winfspPerguntado = true; saveConfig(config);
    await instalarWinfsp();
  }
  try { return await engine.mount(letter); }
  catch (e) { engine.log('Erro ao montar:', e.message); throw e; }
}

async function quitApp() {
  const busy = engine && engine._atividadeVisivel().some((a) => a.type === 'enviando' || a.type === 'recebendo');
  if (busy) {
    const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Esperar', 'Sair mesmo assim'], defaultId: 0, cancelId: 0, title: 'Envio em andamento', message: 'Há arquivos sendo enviados ao Telegram. Se sair agora, eles serão reenviados na próxima vez que a unidade for montada.' });
    if (r.response === 0) return;
  }
  quitting = true;
  try { if (trayWin && !trayWin.isDestroyed()) trayWin.destroy(); } catch {}
  try { await engine.shutdown(); } catch {}
  app.quit();
}

app.whenReady().then(async () => {
  if (process.platform === 'win32') app.setAppUserModelId('com.drivegram.app');
  if (IS_MAC) {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      {
        label: 'Drive Gram',
        submenu: [
          { label: 'Sobre Drive Gram', role: 'about' },
          { type: 'separator' },
          { label: 'Buscar arquivos…', accelerator: 'Command+K', click: () => abrirBuscaNaJanela() },
          { type: 'separator' },
          { label: 'Ocultar', role: 'hide' },
          { type: 'separator' },
          { label: 'Sair', accelerator: 'Command+Q', click: () => quitApp() },
        ],
      },
      {
        label: 'Editar',
        submenu: [
          { label: 'Desfazer', role: 'undo' },
          { label: 'Refazer', role: 'redo' },
          { type: 'separator' },
          { label: 'Cortar', role: 'cut' },
          { label: 'Copiar', role: 'copy' },
          { label: 'Colar', role: 'paste' },
          { label: 'Selecionar tudo', role: 'selectAll' },
        ],
      },
      {
        label: 'Janela',
        submenu: [
          { label: 'Minimizar', role: 'minimize' },
          { label: 'Fechar', role: 'close' },
        ],
      },
    ]));
  }
  config = loadConfig();
  engine = new Engine({
    dataDir, rclonePath, config,
    saveConfig: (c) => { config = c; saveConfig(c); },
    log: (line) => { console.log(line); registrar(line); },
    onState: (s) => { send('estado', s); updateTray(s); },
  });
  // depois de qualquer login (QR, telefone ou reconexão) monta a unidade sozinho
  engine.onLoggedIn = () => { if (config.autoMount !== false) doMount().then(() => engine.refreshLetters()).catch(() => {}); };
  createWindow();
  createTrayWindow();
  const trayImg = IS_MAC
    ? nativeImage.createFromPath(path.join(__dirname, 'assets', 'trayTemplate.png'))
    : nativeImage.createFromPath(iconPath);
  if (IS_MAC) trayImg.setTemplateImage(true);
  tray = new Tray(trayImg);
  if (IS_MAC) {
    tray.on('click', (_e, bounds) => toggleTrayPopover(bounds));
    tray.on('right-click', () => {
      if (trayWin && !trayWin.isDestroyed()) trayWin.hide();
      tray.popUpContextMenu(Menu.buildFromTemplate(lastTrayMenuTpl));
    });
  } else {
    tray.on('click', () => mostrarJanelaPrincipal(false));
  }
  tray.on('drop-files', (_e, files) => {
    if (!files || !files.length) return;
    engine.enviarArquivosLocais(files, '/')
      .then((r) => { if (r.enviados) notificar('Drive Gram', `${r.enviados} arquivo(s) enviado(s) pela barra de menus!`); })
      .catch((err) => notificar('Drive Gram — Erro', err.message));
  });
  updateTray(engine.state());
  engine.refreshLetters();
  buscarNovaVersao(app.getVersion()).then((v) => {
    if (!v) return;
    novaVersao = v;
    updateTray(engine.state());
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: 'Drive Gram: versão nova', body: `A versão ${v.versao} está disponível. Clique para baixar.` });
    n.on('click', () => shell.openExternal(v.url));
    n.show();
  });

  // reconecta sozinho e monta se estava configurado
  try {
    await engine.resume();
  } catch (e) { engine.log('Não reconectou:', e.message); }
  engine.refreshLetters();
});

app.on('activate', () => mostrarJanelaPrincipal(false));
app.on('second-instance', () => mostrarJanelaPrincipal(false));
app.on('before-quit', (e) => { if (!quitting) { e.preventDefault(); quitApp(); } });

// ---------- IPC (só invoke; o renderer não tem Node) ----------
const wrap = (fn) => async (_e, ...args) => {
  try { return { ok: true, data: await fn(...args) }; }
  catch (e) { const m = traduz(e); if (engine) engine.log('Erro:', m); return { ok: false, error: m }; }
};
function traduz(e) {
  const m = e.errorMessage || e.message || String(e);
  const map = {
    PHONE_NUMBER_INVALID: 'Número de telefone inválido. Digite com DDD, ex.: +55 00 00000-0000',
    PHONE_CODE_INVALID: 'Código incorreto.',
    PHONE_CODE_EXPIRED: 'Código expirou. Peça outro.',
    PASSWORD_HASH_INVALID: 'Senha de verificação em duas etapas incorreta.',
    API_ID_INVALID: 'Esta cópia do Drive Gram está com a chave do app inválida.',
    FLOOD_WAIT: 'Muitas tentativas. Aguarde alguns minutos.',
    PHONE_NUMBER_BANNED: 'Esse número está banido pelo Telegram.',
  };
  for (const k of Object.keys(map)) if (m.includes(k)) return map[k];
  return m;
}

ipcMain.handle('estado', wrap(async () => engine.state()));
ipcMain.handle('enviarCodigo', wrap((phone) => engine.sendCode(phone)));
ipcMain.handle('entrar', wrap((code) => engine.signIn(code)));
ipcMain.handle('senha', wrap((pw) => engine.checkPassword(pw)));
ipcMain.handle('qrIniciar', wrap(() => { engine.startQr().catch((e) => send('erro', traduz(e))); return true; }));
ipcMain.handle('qrCancelar', wrap(() => engine.cancelQr()));
ipcMain.handle('pararReconexao', wrap(() => engine.pararReconexao()));
ipcMain.handle('limparPrevias', wrap(() => engine.limparPrevias()));
ipcMain.handle('montar', wrap((letter) => doMount(letter)));
ipcMain.handle('desmontar', wrap(() => engine.unmount()));
ipcMain.handle('instalarWinfsp', wrap(async () => {
  const ok = await instalarWinfsp();
  if (!ok) throw new Error('O WinFsp não foi instalado. Tente de novo e clique em "Sim" quando o Windows pedir permissão.');
  // estava no modo limitado: remonta no modo completo
  if (engine.mounter.letter && engine.mounter.mode !== 'rclone') { const L = engine.mounter.letter; await engine.unmount(); await doMount(L); }
  return true;
}));
ipcMain.handle('abrirUnidade', wrap(() => {
  abrirPastaMontada();
}));
ipcMain.handle('mostrarJanela', wrap((focarBusca) => {
  mostrarJanelaPrincipal(!!focarBusca);
  return true;
}));
ipcMain.handle('fecharPopover', wrap(() => {
  if (trayWin && !trayWin.isDestroyed()) trayWin.hide();
  return true;
}));
ipcMain.handle('sairApp', wrap(() => {
  quitApp();
  return true;
}));
ipcMain.handle('enviarCaminhos', wrap(async (paths) => {
  const valid = (paths || []).filter(Boolean);
  if (!valid.length) return { enviados: 0 };
  const r = await engine.enviarArquivosLocais(valid, '/');
  if (r.enviados) notificar('Drive Gram', `${r.enviados} arquivo(s) enviado(s) com sucesso!`);
  return r;
}));
ipcMain.handle('buscar', wrap((opts) => engine.buscarArquivos(opts || {})));
ipcMain.handle('enviarRapido', wrap(() => enviarPeloDialogo()));
ipcMain.handle('abrirItemIndice', wrap(async ({ path: relPath, revelar }) => {
  if (!engine.mounter.letter) await doMount();
  const rel = String(relPath || '').replace(/^\/+/, '');
  if (IS_MAC) {
    const fullPath = path.join(engine.mounter.mountPath || engine.mounter.letter, rel);
    spawn('/usr/bin/open', revelar ? ['-R', fullPath] : [fullPath], { detached: true, stdio: 'ignore' }).unref();
  } else {
    const fullPath = path.join(`${engine.mounter.letter}:\\`, rel.replace(/\//g, '\\'));
    if (revelar) spawn('explorer.exe', [`/select,${fullPath}`], { detached: true, stdio: 'ignore' }).unref();
    else shell.openPath(fullPath);
  }
  return true;
}));
ipcMain.handle('letras', wrap(() => engine.refreshLetters()));
ipcMain.handle('backup', wrap(() => engine.backupNow()));
ipcMain.handle('lixeira', wrap(() => engine.recursos.lixeira()));
ipcMain.handle('restaurarLixeira', wrap((id) => engine.recursos.restaurar(id)));
ipcMain.handle('apagarDaLixeira', wrap((ids) => engine.recursos.apagarDefinitivo(ids)));
ipcMain.handle('esvaziarLixeira', wrap(() => engine.recursos.esvaziar()));
ipcMain.handle('historico', wrap(() => engine.recursos.historico()));
ipcMain.handle('limparHistorico', wrap(() => engine.recursos.limparHistorico()));
ipcMain.handle('armazenamento', wrap(() => engine.recursos.armazenamento()));
ipcMain.handle('limparCache', wrap(() => engine.recursos.limparCache()));
ipcMain.handle('duplicados', wrap(() => engine.recursos.duplicados()));
ipcMain.handle('removerCopias', wrap((paths) => engine.recursos.removerCopias(paths)));
ipcMain.handle('conversas', wrap(() => engine.listarConversas()));
ipcMain.handle('salvarSync', wrap((o) => engine.salvarSync(o)));
ipcMain.handle('sincronizar', wrap(() => { engine.sincronizar().catch((e) => send('erro', traduz(e))); return true; }));
ipcMain.handle('buscarMudancas', wrap(() => engine.buscarMudancas()));
ipcMain.handle('reativarPasta', wrap((k) => engine.reativarPasta(k)));
ipcMain.handle('sair', wrap(async () => { await engine.logout(); }));
ipcMain.handle('abrirDados', wrap(() => shell.openPath(dataDir)));
ipcMain.handle('opcoes', wrap(() => ({
  autoMount: config.autoMount !== false,
  autoStart: app.getLoginItemSettings().openAtLogin,
  cacheSizeGB: config.cacheSizeGB || 10,
  miniaturas: config.miniaturas !== false,
  portable: !!portableDir,
  apiId: config.apiId || '',
  hasCustomApi: !!(config.apiId && config.apiHash),
})));
ipcMain.handle('salvarOpcoes', wrap((o) => {
  if ('autoMount' in o) config.autoMount = !!o.autoMount;
  if ('cacheSizeGB' in o) engine.setCacheSize(o.cacheSizeGB);
  if ('miniaturas' in o) engine.setMiniaturas(o.miniaturas);
  if ('autoStart' in o) app.setLoginItemSettings({ openAtLogin: !!o.autoStart, path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: ['--oculto'] });
  if (o.clearCustomApi) {
    delete config.apiId;
    delete config.apiHash;
  } else if ('apiId' in o || 'apiHash' in o) {
    const id = String(o.apiId || '').trim();
    const hash = String(o.apiHash || '').trim();
    if (!/^\d+$/.test(id)) throw new Error('API ID inválido: informe apenas números (obtido em my.telegram.org).');
    if (!/^[a-f0-9]{32}$/i.test(hash)) throw new Error('API Hash inválido: deve ter 32 caracteres hexadecimais (obtido em my.telegram.org).');
    config.apiId = id;
    config.apiHash = hash;
  }
  saveConfig(config);
  return true;
}));
