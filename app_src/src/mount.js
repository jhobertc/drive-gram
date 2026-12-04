'use strict';
// Monta o servidor WebDAV local como unidade de disco.
// Windows: rclone + WinFsp (ou net use reserva).
// macOS: rclone nfsmount (usa /sbin/mount_nfs nativo do macOS, sem precisar de macFUSE/kext).
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const IS_MAC = process.platform === 'darwin';

function winfspInstalled() {
  if (IS_MAC) return true;
  const candidates = [
    'C:\\Program Files (x86)\\WinFsp\\bin\\winfsp-x64.dll',
    'C:\\Program Files\\WinFsp\\bin\\winfsp-x64.dll',
  ];
  return candidates.some((p) => fs.existsSync(p));
}

function defaultMacMountPath() {
  return path.join(os.homedir(), 'Jhobert - Drive Gram');
}

function expandMacPath(p) {
  if (!p) return defaultMacMountPath();
  let s = String(p).trim();
  if (s === '~') return os.homedir();
  if (s.startsWith('~/')) return path.join(os.homedir(), s.slice(2));
  if (s.startsWith('/')) return path.resolve(s);
  return path.join(os.homedir(), s.length > 1 ? s : 'Jhobert - Drive Gram');
}

function resolveMountTarget(p) {
  const abs = path.resolve(p);
  const dir = path.dirname(abs);
  const base = path.basename(abs);
  try { return path.join(fs.realpathSync(dir), base); } catch { return abs; }
}

function isMacMounted(mountPath) {
  const target = resolveMountTarget(mountPath);
  return new Promise((resolve) => {
    execFile('/sbin/mount', [], { timeout: 3000 }, (err, stdout) => {
      if (err) return resolve(false);
      const lines = String(stdout || '').split('\n');
      for (const line of lines) {
        const m = /\son\s(.+?)\s\(([^)]+)\)\s*$/.exec(line);
        if (m && (m[1] === target || resolveMountTarget(m[1]) === target)) return resolve(true);
      }
      resolve(false);
    });
  });
}

// IMPORTANTE: nunca usar fs.*Sync em letras de unidade / ponto de montagem — este mesmo processo
// serve os arquivos da unidade montada e uma chamada síncrona trava tudo (deadlock).
const driveExists = (L) => {
  if (IS_MAC) return isMacMounted(expandMacPath(L));
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(t); resolve(v); } };
    const t = setTimeout(() => finish(true), 3000); // sem resposta = considera ocupada
    fs.promises.access(`${L}:\\`).then(() => finish(true), (e) => finish(e.code !== 'ENOENT'));
  });
};

async function freeLetters(skip) {
  if (IS_MAC) return [defaultMacMountPath()];
  const letters = [];
  for (let c = 68; c <= 90; c++) letters.push(String.fromCharCode(c));
  const used = await Promise.all(letters.map((L) => (L === skip ? true : driveExists(L))));
  return letters.filter((L, i) => !used[i]);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Mounter {
  constructor({ rclonePath, cacheDir, log }) {
    this.rclonePath = rclonePath;
    this.cacheDir = cacheDir;
    this.log = log || (() => {});
    this.proc = null;
    this.mode = null;
    this.letter = null;
    this.mountPath = null;
  }

  _emptyConf() { const p = path.join(this.cacheDir, 'rclone-vazio.conf'); if (!fs.existsSync(p)) fs.writeFileSync(p, ''); return p; }

  hasRclone() { return fs.existsSync(this.rclonePath); }

  defaultMountPath() { return IS_MAC ? defaultMacMountPath() : 'T'; }

  async mount({ letter, port, token, label, cacheSizeGB }) {
    if (IS_MAC) return this._mountMac({ mountTarget: letter, port, token, label, cacheSizeGB });
    letter = String(letter || 'T').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 1) || 'T';
    if (await driveExists(letter)) throw new Error(`A letra ${letter}: já está em uso. Escolha outra.`);
    if (this.hasRclone() && winfspInstalled()) return this._mountRclone({ letter, port, token, label, cacheSizeGB });
    if (!winfspInstalled()) this.log('WinFsp não encontrado — usando modo nativo do Windows (limite de 50 MB por arquivo).');
    return this._mountNetUse({ letter, port });
  }

  async _mountMac({ mountTarget, port, token, cacheSizeGB }) {
    if (!this.hasRclone()) throw new Error('Binário do rclone não encontrado em: ' + this.rclonePath);
    const mountPath = expandMacPath(mountTarget);
    if (await isMacMounted(mountPath)) {
      this.log('Desmontando montagem anterior em', mountPath);
      await this._run('/sbin/umount', ['-f', mountPath]);
      await sleep(500);
      if (await isMacMounted(mountPath)) throw new Error(`O caminho ${mountPath} já está montado.`);
    }
    fs.mkdirSync(this.cacheDir, { recursive: true });
    fs.mkdirSync(mountPath, { recursive: true });

    const args = [
      'serve', 'nfs', ':webdav:',
      '--addr=127.0.0.1:0',
      `--webdav-url=http://127.0.0.1:${port}/`,
      `--webdav-bearer-token=${token}`,
      '--webdav-vendor=other',
      '--vfs-cache-mode=full',
      `--vfs-cache-max-size=${cacheSizeGB || 10}G`,
      '--vfs-cache-max-age=168h',
      '--vfs-write-back=2s',
      '--vfs-read-chunk-size=16M',
      '--vfs-read-chunk-size-limit=256M',
      '--vfs-read-chunk-streams=4', // vídeo: 4 pedaços de 16 MB baixando ao mesmo tempo (o limite de 256M é ignorado)
      '--buffer-size=1M',
      '--dir-cache-time=10s',
      '--poll-interval=0',
      '--timeout=2h',
      '--contimeout=30s',
      '--low-level-retries=20',
      '--transfers=4',
      `--cache-dir=${this.cacheDir}`,
      '--log-level=NOTICE',
      '--no-checksum',
      `--config=${this._emptyConf()}`,
    ];
    this.log('Montando com rclone serve nfs em', mountPath);
    const proc = spawn(this.rclonePath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = proc;
    let lastErr = '';
    let nfsPort = null;
    const onData = (d) => {
      const s = d.toString().trim();
      if (!s) return;
      lastErr = s;
      this.log('[rclone]', s);
      const m = /127\.0\.0\.1:(\d+)/.exec(s);
      if (m && !nfsPort) nfsPort = m[1];
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    let exited = false;
    proc.on('exit', (code) => {
      exited = true;
      this.log('rclone saiu com código', code);
      if (this.proc === proc) {
        this.proc = null; this.mode = null; this.letter = null; this.mountPath = null;
        if (this.onUnexpectedExit) this.onUnexpectedExit(code);
      }
    });
    for (let i = 0; i < 50; i++) {
      if (exited) throw new Error('rclone não conseguiu iniciar NFS: ' + lastErr);
      if (nfsPort) break;
      await sleep(300);
    }
    if (!nfsPort) {
      await this.unmount();
      throw new Error('Tempo esgotado esperando servidor NFS local. ' + lastErr);
    }
    const mres = await this._run('/sbin/mount_nfs', [
      '-o', `nobrowse,nolocks,vers=3,tcp,port=${nfsPort},mountport=${nfsPort}`,
      'localhost:/', mountPath,
    ]);
    if (!mres.ok) {
      await this.unmount();
      throw new Error('Falha ao montar NFS: ' + mres.out.trim());
    }
    if (!(await isMacMounted(mountPath))) {
      await this.unmount();
      throw new Error('Tempo esgotado esperando a unidade aparecer. ' + lastErr);
    }
    this.mode = 'rclone';
    this.letter = mountPath;
    this.mountPath = mountPath;
    // o Finder tira o atalho dos Favoritos quando a unidade desmonta: põe de volta a cada montagem
    const sidebar = path.join(path.dirname(this.rclonePath), 'sidebar');
    if (fs.existsSync(sidebar)) this._run(sidebar, ['add', mountPath]).then((r) => { if (!r.ok) this.log('Não consegui pôr a pasta nos Favoritos do Finder:', r.out.trim()); });
    return { mode: 'rclone', letter: mountPath, mountPath };
  }

  async _mountRclone({ letter, port, token, label, cacheSizeGB }) {
    fs.mkdirSync(this.cacheDir, { recursive: true });
    const args = [
      'mount', ':webdav:', `${letter}:`,
      `--webdav-url=http://127.0.0.1:${port}/`,
      `--webdav-bearer-token=${token}`,
      '--webdav-vendor=other',
      '--vfs-cache-mode=full',
      `--vfs-cache-max-size=${cacheSizeGB || 10}G`,
      '--vfs-cache-max-age=168h',
      '--vfs-write-back=2s',
      '--vfs-read-chunk-size=16M',
      '--vfs-read-chunk-size-limit=256M',
      '--vfs-read-chunk-streams=4', // vídeo: 4 pedaços de 16 MB baixando ao mesmo tempo (o limite de 256M é ignorado)
      '--buffer-size=1M', // ícones/miniaturas leem pouco: não puxar 16 MB adiantados de cada arquivo
      '--dir-cache-time=10s',
      '--poll-interval=0',
      '--timeout=2h',
      '--contimeout=30s',
      '--low-level-retries=20',
      '--transfers=4',
      `--cache-dir=${this.cacheDir}`,
      `--volname=${label || 'Jhobert - Drive Gram'}`,
      '-o', 'FileSystemName=DriveGram',
      '--log-level=NOTICE',
      '--no-checksum',
      `--config=${this._emptyConf()}`,
    ];
    this.log('Montando com rclone em', `${letter}:`);
    const proc = spawn(this.rclonePath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = proc;
    let lastErr = '';
    const onData = (d) => { const s = d.toString().trim(); if (s) { lastErr = s; this.log('[rclone]', s); } };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    let exited = false;
    proc.on('exit', (code) => { exited = true; this.log('rclone saiu com código', code); if (this.proc === proc) { this.proc = null; this.mode = null; this.letter = null; this.mountPath = null; if (this.onUnexpectedExit) this.onUnexpectedExit(code); } });
    for (let i = 0; i < 60; i++) {
      if (exited) throw new Error('rclone não conseguiu montar: ' + lastErr);
      if (await driveExists(letter)) { this.mode = 'rclone'; this.letter = letter; this.mountPath = `${letter}:\\`; return { mode: 'rclone', letter, mountPath: this.mountPath }; }
      await sleep(500);
    }
    this.unmount();
    throw new Error('Tempo esgotado esperando a unidade aparecer. ' + lastErr);
  }

  _run(cmd, args) {
    return new Promise((resolve) => execFile(cmd, args, { windowsHide: true }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout) + String(stderr) })));
  }

  async _mountNetUse({ letter, port }) {
    await this._run('sc', ['start', 'WebClient']);
    const r = await this._run('net', ['use', `${letter}:`, `http://127.0.0.1:${port}/`, '/persistent:no']);
    if (!r.ok) throw new Error('Falha no modo nativo (net use): ' + r.out.trim() + '\nInstale o WinFsp (winfsp.dev) para o modo completo.');
    this.mode = 'netuse'; this.letter = letter; this.mountPath = `${letter}:\\`;
    return { mode: 'netuse', letter, mountPath: this.mountPath };
  }

  async unmount() {
    const letter = this.letter;
    const mountPath = this.mountPath;
    if (IS_MAC) {
      const p = this.proc;
      this.proc = null;
      this.mode = null; this.letter = null; this.mountPath = null;
      if (mountPath && await isMacMounted(mountPath)) {
        await this._run('/sbin/umount', [mountPath]);
        if (await isMacMounted(mountPath)) await this._run('/sbin/umount', ['-f', mountPath]);
      }
      if (p && p.exitCode === null) {
        const exited = new Promise((r) => p.once('exit', r));
        try { p.kill('SIGTERM'); } catch {}
        await Promise.race([exited, sleep(3000)]);
        if (p.exitCode === null) {
          try { p.kill('SIGKILL'); } catch {}
        }
      }
      return;
    }
    if (this.mode === 'netuse' && letter) await this._run('net', ['use', `${letter}:`, '/delete', '/y']);
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      try { p.kill(); } catch {}
      // garante que o processo saiu (o WinFsp desmonta junto)
      await this._run('taskkill', ['/PID', String(p.pid), '/T', '/F']);
    }
    this.mode = null; this.letter = null; this.mountPath = null;
  }
}

module.exports = { Mounter, winfspInstalled, freeLetters, driveExists, isMacMounted, defaultMacMountPath };
