<p align="center"><img src="app_src/assets/icon.png" width="120" alt="Drive Gram"></p>

<h1 align="center">Drive Gram</h1>

<p align="center">Use o Telegram como um disco na nuvem sem limite de espaço, no <b>Mac</b>, no <b>Windows</b> e no <b>Android</b>.</p>

https://github.com/user-attachments/assets/3f79a308-e44d-431a-8657-ab82f4e92368

<p align="center"><sub>Narração: ElevenLabs · Música: "Infinity", de Arulo (Mixkit)</sub></p>

---

O Drive Gram guarda seus arquivos num canal privado da sua própria conta do Telegram e mostra tudo como uma pasta comum do computador. Você arrasta arquivos para o Finder ou o Explorer e eles sobem para o Telegram. Abre um vídeo e ele toca sem precisar baixar o arquivo inteiro antes.

> Projeto independente, sem ligação com o Telegram. Use por sua conta e risco e respeite os [Termos de Serviço do Telegram](https://telegram.org/tos).

## Baixar

Baixe o app pronto na página de [**Releases**](https://github.com/jhobertc/drive-gram/releases/latest). Não precisa de chave nem de configuração: é só instalar e entrar com a sua conta do Telegram, pelo QR Code ou pelo número de telefone.

| Sistema | Arquivo | Como instalar |
|---|---|---|
| **Mac** (Apple Silicon: M1 ou mais novo) | `Drive-Gram-Mac-<versão>.dmg` | Abra o `.dmg` e arraste o Drive Gram para Aplicativos. |
| **Windows** 10 ou 11 (64 bits) | `Drive-Gram-Windows-<versão>.zip` | Descompacte e abra `Drive Gram.exe`. Na primeira vez, ele pede para instalar o WinFsp, que cria a unidade de disco. |
| **Android** 10 ou mais novo | `Drive-Gram-Android-<versão>.apk` | Abra o `.apk` no celular e permita a instalação de apps desta fonte. |

O app ainda não tem assinatura da Apple nem da Microsoft, então o sistema avisa na primeira vez que você abre:
- **Mac:** se aparecer que o app não pode ser aberto, vá em Ajustes do Sistema → Privacidade e Segurança e clique em **Abrir Mesmo Assim**.
- **Windows:** na tela azul do SmartScreen, clique em **Mais informações** → **Executar assim mesmo**.

## O que ele faz

- **Pasta no computador**
  - **Mac:** a pasta `~/Jhobert - Drive Gram` aparece no Finder, inclusive na barra lateral.
  - **Windows:** aparece uma unidade de disco, por exemplo `T:`, sem limite de espaço.
- **Sem limite de tamanho**
  - Arquivos acima de 1,9 GB são divididos em partes automaticamente.
  - Cada parte sobe assim que fica pronta. Por isso, mesmo um arquivo de 20 GB ocupa no máximo uns 4 GB de espaço temporário.
- **Vídeo sem baixar tudo**
  - O vídeo é lido em pedaços, vários ao mesmo tempo.
  - O que você já assistiu fica num cache local de 10 GB.
- **Envio rápido**
  - O envio usa várias conexões em paralelo, e o número se ajusta sozinho à velocidade da sua internet.
- **Mac, Windows e celular em sincronia**
  - A lista de arquivos (o índice) fica no próprio canal.
  - Cada aparelho junta as mudanças dos outros.
  - Se um arquivo sumir da lista mas continuar no canal, ele é recuperado.
- **App Android**
  - Envio em segundo plano, que continua com a tela apagada.
  - Botão "Compartilhar" de outros apps.
  - O Drive Gram aparece no app **Arquivos** e no "Salvar em".
- **Pastas viram canais:** cada pasta que você cria na raiz vira um canal privado separado.
- **Trazer arquivos das conversas:** fotos, vídeos e documentos das suas conversas (por exemplo, as Mensagens Salvas) entram na unidade organizados por tipo.
- **Lixeira, busca e prévias:** você pode desfazer exclusões e buscar pelo nome, e fotos e vídeos mostram miniaturas.
- **Login com QR Code ou pelo número de telefone:** a sessão fica guardada só no seu aparelho (no desktop, cifrada).

## Como funciona

```
Finder / Explorer ──► rclone (NFS no Mac, WinFsp no Windows) ──► servidor WebDAV local ──► Telegram (MTProto, GramJS)
                       cache em disco                             índice + partes de 1,9 GB    canal privado
```

| Parte | Onde fica |
|---|---|
| App desktop (Electron) | `app_src/` — `main.js`, a tela em `renderer/` e o motor em `src/` |
| Conexão com o Telegram, envio paralelo | `app_src/src/telegram.js` |
| Servidor WebDAV local (o rclone fala com ele) | `app_src/src/webdav.js` |
| Montagem da unidade (rclone) | `app_src/src/mount.js` |
| Índice e sincronia entre aparelhos | `app_src/src/index-store.js`, `app_src/src/sync.js`, `app_src/src/engine.js` |
| App Android (WebView + Java) | `android/` — a tela em `web/`, o restante em `app/src/main/java/` |
| Testes | `tests/` |

## Compilar

Esta parte é só para quem quer gerar o próprio build. Para usar o app, basta [baixar](#baixar).

Os scripts rodam num **Mac com Apple Silicon**. É preciso ter o Node.js 20 ou mais novo.

### 1. Chave do Telegram

O app pronto já vem com uma chave. Quem compila precisa da sua própria, porque o Telegram dá uma chave por desenvolvedor. Crie um app em [my.telegram.org](https://my.telegram.org) para conseguir um `api_id` e um `api_hash`. Depois grave a chave no projeto. O arquivo `app_src/src/chave-api.dat` não vai para o git.

```bash
node -e "require('./app_src/src/chave-api').gravarChaveEmbutida(123456, '0123456789abcdef0123456789abcdef')"
```

Há duas outras formas de passar a chave:
- as variáveis `DRIVEGRAM_API_ID` e `DRIVEGRAM_API_HASH`;
- no app desktop, em Opções → chave própria.

### 2. Dependências

```bash
cd app_src && npm install && cd ..
```

```bash
clang -O2 -framework CoreServices -framework CoreFoundation helpers/sidebar.c -o helpers/sidebar
```

Os binários de terceiros ficam em `vendor/`, que não vai para o git:

| Arquivo | De onde vem |
|---|---|
| `vendor/rclone` | [rclone](https://rclone.org/downloads/) v1.76 ou mais novo, macOS arm64 |
| `vendor/win/rclone.exe` | rclone, Windows amd64 |
| `vendor/win/winfsp.msi` e `vendor/win/LICENSE-winfsp.txt` | [WinFsp](https://winfsp.dev/rel/) |
| `vendor/win/electron/` | Electron v44, win32-x64 (o conteúdo do zip, sem pastas a mais) |

O build do Mac usa o zip do Electron (darwin-arm64) que fica no cache do Electron em `~/Library/Caches/electron/`. Para baixá-lo, basta rodar `npx electron@44 --version` uma vez.

### 3. Gerar

```bash
bash build_mac_app.sh            # dist/Drive Gram.app (com --instalar copia para /Applications)
```

```bash
bash build_win.sh                # dist/Drive Gram-Windows-<versão>.zip
```

```bash
bash android/build.sh            # dist/Drive Gram.apk (precisa do Android SDK, do JDK 17 e do Gradle 8.11.1)
```

### Testes

```bash
node --test tests/*.test.js
```

## Privacidade

- Seus arquivos vão direto do seu aparelho para a sua conta do Telegram. Não existe servidor intermediário.
- A sessão do Telegram fica guardada só no seu aparelho. No Mac e no Windows, ela fica cifrada.
- O canal é privado: só a sua conta tem acesso a ele.

## Contribuir

Achou um problema ou tem uma ideia? Abra uma [issue](https://github.com/jhobertc/drive-gram/issues/new/choose). Quer mexer no código? Veja o [guia de contribuição](CONTRIBUTING.md).

## Licença

[MIT](LICENSE)
