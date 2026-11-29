// Stand-in for `winston` inside the Worker bundle (wrangler.toml [alias],
// §7.2). The reused src/server code imports winston only for its Logger type
// (`import type`), plus a few modules that call `logger.child()`; this gives
// them a console logger with the same methods. Workers Logs picks up
// console output as structured lines.

type Meta = Record<string, unknown>;
type Level = "error" | "warn" | "info" | "debug";

const LEVELS: Record<Level, number> = { error: 0, warn: 1, info: 2, debug: 3 };

export interface Logger {
  error(message: string, ...meta: unknown[]): Logger;
  warn(message: string, ...meta: unknown[]): Logger;
  info(message: string, ...meta: unknown[]): Logger;
  debug(message: string, ...meta: unknown[]): Logger;
  log(level: string, message: string, ...meta: unknown[]): Logger;
  child(meta: Meta): Logger;
}

let threshold: number = LEVELS.info;

/** Sets the lowest level that is printed (default "info"). */
export function setLogLevel(level: Level): void {
  threshold = LEVELS[level];
}

function serialise(value: unknown): unknown {
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  if (typeof value === "bigint") return value.toString();
  return value;
}

class ConsoleLogger implements Logger {
  constructor(private readonly meta: Meta) {}

  log(level: string, message: string, ...rest: unknown[]): Logger {
    const lvl = (level in LEVELS ? level : "info") as Level;
    if (LEVELS[lvl] > threshold) return this;
    const fields: Meta = { ...this.meta };
    const extra: unknown[] = [];
    for (const r of rest) {
      if (r !== null && typeof r === "object" && !(r instanceof Error)) {
        for (const [k, v] of Object.entries(r)) fields[k] = serialise(v);
      } else if (r !== undefined) {
        extra.push(serialise(r));
      }
    }
    if (extra.length > 0) fields.extra = extra;
    const line =
      Object.keys(fields).length > 0
        ? `${message} ${safeJson(fields)}`
        : message;
    const out =
      lvl === "error"
        ? console.error
        : lvl === "warn"
          ? console.warn
          : lvl === "debug"
            ? console.debug
            : console.log;
    out(`[${lvl}] ${line}`);
    return this;
  }
  error(message: string, ...meta: unknown[]): Logger {
    return this.log("error", message, ...meta);
  }
  warn(message: string, ...meta: unknown[]): Logger {
    return this.log("warn", message, ...meta);
  }
  info(message: string, ...meta: unknown[]): Logger {
    return this.log("info", message, ...meta);
  }
  debug(message: string, ...meta: unknown[]): Logger {
    return this.log("debug", message, ...meta);
  }
  child(meta: Meta): Logger {
    return new ConsoleLogger({ ...this.meta, ...meta });
  }
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v, (_k, x) =>
      typeof x === "bigint" ? x.toString() : x,
    );
  } catch {
    return "[unserialisable]";
  }
}

export function createLogger(opts: { defaultMeta?: Meta } = {}): Logger {
  return new ConsoleLogger(opts.defaultMeta ?? {});
}

/** The root edge logger. */
export const edgeLogger: Logger = createLogger();

const winston = { createLogger, format: {}, transports: {} };
export default winston;
