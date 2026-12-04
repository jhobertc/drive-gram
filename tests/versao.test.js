// Aviso de versão nova: compara versões e ignora pre-release, rascunho, erro e link fora do repositório.
const test = require('node:test');
const assert = require('node:assert');
const { maisNova, buscarNovaVersao } = require('../app_src/src/versao');

test('compara versões', () => {
  assert.ok(maisNova('v1.0.0', '0.9.2'));
  assert.ok(maisNova('0.10.0', '0.9.9'));
  assert.ok(maisNova('0.9.3', '0.9.2'));
  assert.ok(!maisNova('v0.9.2', '0.9.2'));
  assert.ok(!maisNova('0.9.1', '0.9.2'));
  assert.ok(!maisNova('1.0', '1.0.0'));
});

const resposta = (j, ok = true) => async () => ({ ok, json: async () => j });
const pagina = 'https://github.com/jhobertc/drive-gram/releases/tag/v1.0.0';

test('acha versão nova e devolve o link da Release', async () => {
  assert.deepStrictEqual(await buscarNovaVersao('0.9.2', resposta({ tag_name: 'v1.0.0', html_url: pagina })), { versao: '1.0.0', url: pagina });
});

test('não avisa: mesma versão, pre-release, rascunho, erro HTTP ou sem internet', async () => {
  assert.strictEqual(await buscarNovaVersao('1.0.0', resposta({ tag_name: 'v1.0.0', html_url: pagina })), null);
  assert.strictEqual(await buscarNovaVersao('0.9.2', resposta({ tag_name: 'v1.0.0', prerelease: true })), null);
  assert.strictEqual(await buscarNovaVersao('0.9.2', resposta({ tag_name: 'v1.0.0', draft: true })), null);
  assert.strictEqual(await buscarNovaVersao('0.9.2', resposta({}, false)), null);
  assert.strictEqual(await buscarNovaVersao('0.9.2', async () => { throw new Error('offline'); }), null);
});

test('link fora do repositório vira a página de Releases', async () => {
  const r = await buscarNovaVersao('0.9.2', resposta({ tag_name: 'v1.0.0', html_url: 'https://exemplo.com/x' }));
  assert.strictEqual(r.url, 'https://github.com/jhobertc/drive-gram/releases/latest');
});
