'use strict';
// "fs" falso para o código do desktop rodar no WebView do Android.
//  - Arquivos escolhidos no celular (File/Blob) entram por registrar(caminho, blob) e são lidos por pedaços.
//  - O resto (índice, base da mescla, histórico, JSON do backup) é texto guardado no localStorage.
// shortcut: localStorage guarda ~5 MB de texto (índice de dezenas de milhares de arquivos); passar para IndexedDB se faltar.
const P = 'fs:';
const blobs = new Map();
const nao = (p) => Object.assign(new Error('ENOENT: ' + p), { code: 'ENOENT' });
const texto = (p) => localStorage.getItem(P + p);
const enc = new TextEncoder();

function registrar(p, blob) { blobs.set(p, blob); }
function soltar(p) { blobs.delete(p); }

function statSync(p) {
  const b = blobs.get(p);
  if (b) return { size: b.size, isFile: () => true, isDirectory: () => false };
  const s = texto(p);
  if (s === null) throw nao(p);
  return { size: enc.encode(s).length, isFile: () => true, isDirectory: () => false };
}

function readFileSync(p) {
  const s = texto(p);
  if (s === null) throw nao(p);
  return s;
}

function writeFileSync(p, data) { localStorage.setItem(P + p, typeof data === 'string' ? data : new TextDecoder().decode(data)); }
function renameSync(a, b) { const s = texto(a); if (s === null) throw nao(a); localStorage.setItem(P + b, s); localStorage.removeItem(P + a); }
function unlinkSync(p) { localStorage.removeItem(P + p); blobs.delete(p); }
const existsSync = (p) => blobs.has(p) || texto(p) !== null;
const mkdirSync = () => {};

async function open(p) {
  const b = blobs.get(p) || (texto(p) !== null ? new Blob([enc.encode(texto(p))]) : null);
  if (!b) throw nao(p);
  return {
    async read(buf, off, len, pos) {
      const u = new Uint8Array(await b.slice(pos, pos + len).arrayBuffer());
      buf.set(u, off);
      return { bytesRead: u.length, buffer: buf };
    },
    async close() {},
  };
}

module.exports = {
  registrar, soltar, statSync, readFileSync, writeFileSync, renameSync, unlinkSync, existsSync, mkdirSync,
  promises: {
    open,
    stat: async (p) => statSync(p),
    readFile: async (p) => readFileSync(p),
    writeFile: async (p, d) => writeFileSync(p, d),
    unlink: async (p) => unlinkSync(p),
    mkdir: async () => {},
    readdir: async () => [],
    rm: async () => {},
  },
};
