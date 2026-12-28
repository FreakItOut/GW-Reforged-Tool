import type { AppEventMap, AppEventName } from '@shared/contracts';

/** Typed broadcast sink injected into every service (Electron glue provided by ipc.ts). */
export type EmitFn = <K extends AppEventName>(event: K, payload: AppEventMap[K]) => void;

/** No-op emitter for unit tests and headless construction. */
export const noopEmit: EmitFn = () => {
  /* intentionally empty */
};

/** Minimal logger surface used by services (implemented by services/logger.ts). */
export interface LoggerLike {
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
  debug(message: string, meta?: unknown): void;
}

/** Console fallback logger for tests and very early boot errors. */
export const consoleLogger: LoggerLike = {
  info: (m) => console.log(m),
  warn: (m) => console.warn(m),
  error: (m) => console.error(m),
  debug: () => {
    /* silent */
  },
};

/** Serializable snapshot helper used for change detection (ignores nothing; callers strip volatile fields). */
export function stableStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Serializes async tasks (single-flight queue). Each task starts only after the previous one
 * settled (resolved or rejected).
 */
export class SerialQueue {
  private tail: Promise<void> = Promise.resolve();

  run<T>(task: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(task, task);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

/** Returns a promise that resolves after `ms` milliseconds. */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Extract a short message from an unknown thrown value without leaking stack traces. */
export function shortError(err: unknown): string {
  if (err instanceof Error) return err.message || err.name || 'Error';
  if (typeof err === 'string') return err;
  return 'Unexpected error';
}
