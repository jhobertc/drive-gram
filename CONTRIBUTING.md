# Como contribuir

Obrigado por querer ajudar o Drive Gram! Toda ajuda conta: relatar um problema, sugerir uma ideia, melhorar o texto ou mexer no código.

## Relatar um problema ou sugerir uma ideia

Abra uma [issue](https://github.com/jhobertc/drive-gram/issues/new/choose) e escolha o formulário:
- **Relatar um problema:** diga o sistema, a versão do app e como repetir o problema.
- **Sugerir uma ideia:** conte o que você quer e por que seria útil.

**Nunca publique** seu número de telefone, códigos de login, a sessão do Telegram nem nomes de arquivos pessoais. Revise o registro do app antes de colar.

## Mudar o código

1. Faça um **fork** do repositório (botão Fork, no alto da página) e clone a sua cópia.
2. Crie uma branch para a mudança:
   ```bash
   git checkout -b corrige-envio-grande
   ```
3. Instale as dependências e rode os testes:
   ```bash
   cd app_src && npm ci && cd ..
   ```
   ```bash
   node --test tests/*.test.js
   ```
4. Faça a mudança. Se ela tiver lógica nova (um `if`, um laço, um cálculo), inclua um teste em `tests/`.
5. Rode os testes de novo e, se der, teste no app de verdade. As instruções de build estão no [README](README.md#compilar).
6. Envie para o seu fork e abra um **pull request** para a branch `main` daqui. Preencha o modelo: o que muda e como você testou.

Os testes rodam sozinhos em todo pull request. O pull request só entra depois que eles passam e a mudança é revisada.

## Onde fica cada parte

A tabela em [Como funciona](README.md#como-funciona) mostra onde fica cada parte do app. Em resumo:
- `app_src/src/`: o motor, usado pelo desktop e pelo Android (Telegram, WebDAV, índice, sincronia).
- `app_src/main.js` e `app_src/renderer/`: o app desktop (Electron).
- `android/`: o app Android (tela em `web/`, Java em `app/src/main/java/`).

## Boas práticas

- Uma mudança por pull request. Mudanças pequenas são revisadas mais rápido.
- Siga o estilo do código ao redor: nomes e comentários em português, sem dependências novas sem necessidade.
- Nunca inclua chaves (`chave-api.dat`, keystore), sessões ou dados pessoais. Esses arquivos já estão no `.gitignore`.

## Licença

Ao contribuir, você concorda que sua contribuição é publicada sob a [licença MIT](LICENSE) do projeto.
