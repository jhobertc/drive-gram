'use strict';
// Módulos do Node que o GramJS e o código do desktop citam, mas que não rodam no WebView.
// No navegador o GramJS usa WebSocket; "crypto" aponta para telegram/crypto/crypto.js (ver build.sh).
module.exports = {
  // os
  type: () => 'Android', release: () => '', hostname: () => 'android', platform: () => 'android', EOL: '\n',
  // util
  inspect: Object.assign(() => '', { custom: Symbol.for('nodejs.util.inspect.custom') }),
};
