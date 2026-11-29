// The slice of a winston Logger that portable server code uses, so a module
// can take any logger with these methods (winston on Node, the console logger
// in edge/src/shim/winston.ts on Cloudflare) without importing winston.

export interface LoggerLike {
  info(message: string, ...meta: unknown[]): unknown;
  warn(message: string, ...meta: unknown[]): unknown;
  error(message: string, ...meta: unknown[]): unknown;
  debug(message: string, ...meta: unknown[]): unknown;
  child(meta: Record<string, unknown>): LoggerLike;
}
