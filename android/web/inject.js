// Globais do Node que o código compartilhado espera (Buffer, process). O esbuild injeta onde forem usados.
import { Buffer } from 'buffer';
const process = globalThis.process || { env: {}, platform: 'android', versions: {}, browser: true, nextTick: (f, ...a) => queueMicrotask(() => f(...a)) };
globalThis.Buffer = Buffer;
globalThis.process = process;
export { Buffer, process };
