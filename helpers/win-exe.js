'use strict';
// Troca ícone e nome/versão do .exe do Electron para Windows (sem wine). Uso: node win-exe.js <exe> <icon.ico> <versão>
const fs = require('fs');
const ResEdit = require('resedit');

const [exe, ico, versao] = process.argv.slice(2);
const bin = ResEdit.NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true });
const r = ResEdit.NtExecutableResource.from(bin);

const icone = ResEdit.Data.IconFile.from(fs.readFileSync(ico));
const grupos = ResEdit.Resource.IconGroupEntry.fromEntries(r.entries);
const id = grupos.length ? grupos[0].id : 1;
const lang = grupos.length ? grupos[0].lang : 1033;
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(r.entries, id, lang, icone.icons.map((i) => i.data));

const [vi] = ResEdit.Resource.VersionInfo.fromEntries(r.entries);
const [a, b, c] = versao.split('.').map(Number);
vi.setFileVersion(a, b, c, 0, 1033);
vi.setProductVersion(a, b, c, 0, 1033);
for (const l of vi.getAllLanguagesForStringValues()) {
  vi.setStringValues(l, {
    FileDescription: 'Drive Gram', ProductName: 'Drive Gram', InternalName: 'Drive Gram',
    OriginalFilename: 'Drive Gram.exe', CompanyName: 'Jhobert', LegalCopyright: '',
    FileVersion: versao, ProductVersion: versao,
  });
}
vi.outputToResourceEntries(r.entries);
r.outputResource(bin);
fs.writeFileSync(exe, Buffer.from(bin.generate()));
