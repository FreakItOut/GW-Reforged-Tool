import type { AppConfig } from '@shared/contracts';
import type { LoggerLike } from './common';
import { shortError } from './common';

export const DISCORD_USER_AGENT = 'GW-Reforged-Tool/1.0';

/**
 * Discord webhook URL allow-list: HTTPS on discord.com / discordapp.com under `/api/webhooks/`.
 * Anything else is rejected (the URL itself is never logged).
 */
export function isAllowedWebhookUrl(url: string | null | undefined): boolean {
  if (typeof url !== 'string' || url.length === 0) return false;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'discord.com' && host !== 'discordapp.com') return false;
  return parsed.pathname.startsWith('/api/webhooks/') && parsed.pathname.length > '/api/webhooks/'.length;
}

export interface DiscordWebhookQueueOptions {
  getConfig: () => AppConfig;
  getDiscordWebhook?: () => string | null;
  fetchFn: typeof fetch;
  logger?: LoggerLike;
  now: () => Date;
  isDisposed: () => boolean;
  /** Minimum spacing between two posts in ms (default 1000). */
  minIntervalMs?: number;
  /** Per-request timeout in ms (default 8000). */
  timeoutMs?: number;
  /** Warning logged when the configured URL is not allow-listed. */
  notAllowedWarning?: string;
}

/**
 * Serialized Discord webhook sender: posts are queued (at most one in flight), spaced by
 * `minIntervalMs`, gated by `config.discord.enabled` + allow-listed URL, never throw and never
 * log the URL or token.
 */
export class DiscordWebhookQueue {
  private chain: Promise<void> = Promise.resolve();
  private lastPostAt = -Infinity;
  private readonly options: DiscordWebhookQueueOptions;

  constructor(options: DiscordWebhookQueueOptions) {
    this.options = options;
  }

  /** Queue one webhook JSON payload. */
  enqueue(payload: unknown): void {
    this.chain = this.chain.then(async () => {
      const opts = this.options;
      if (opts.isDisposed()) return;
      try {
        const config = opts.getConfig();
        if (!config.discord.enabled) return;
        const url = opts.getDiscordWebhook ? opts.getDiscordWebhook() : null;
        if (!url) return;
        if (!isAllowedWebhookUrl(url)) {
          opts.logger?.warn(opts.notAllowedWarning ?? 'Discord webhook URL is not allowed; skipping alert post');
          return;
        }
        const minInterval = opts.minIntervalMs ?? 1000;
        const waitMs = this.lastPostAt + minInterval - opts.now().getTime();
        if (waitMs > 0) {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, waitMs);
            t.unref?.();
          });
        }
        if (opts.isDisposed()) return;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000);
        timeout.unref?.();
        try {
          this.lastPostAt = opts.now().getTime();
          const res = await opts.fetchFn(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'User-Agent': DISCORD_USER_AGENT },
            body: JSON.stringify(payload),
            signal: controller.signal,
          });
          if (!res.ok) opts.logger?.warn(`Discord webhook post failed (HTTP ${res.status})`);
        } catch (err) {
          const isAbort = err instanceof Error && err.name === 'AbortError';
          opts.logger?.warn(`Discord webhook post failed: ${isAbort ? 'timed out' : shortError(err)}`);
        } finally {
          clearTimeout(timeout);
        }
      } catch (err) {
        opts.logger?.warn('Discord webhook post failed', shortError(err));
      }
    });
  }

  /** Resolves when all queued posts settled (tests / shutdown). */
  whenIdle(): Promise<void> {
    return this.chain;
  }
}
