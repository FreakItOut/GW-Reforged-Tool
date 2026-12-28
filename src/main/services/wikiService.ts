import type { WikiResult, WikiSearchResult } from '@shared/contracts';
import { stripWikiHtml } from '@shared/domain/trade';
import { errorMessage } from '@shared/domain/util';
import type { LoggerLike } from './common';

export interface WikiServiceOptions {
  fetchFn?: typeof fetch;
  logger?: LoggerLike;
  timeoutMs?: number;
}

const API_URL = 'https://wiki.guildwars.com/api.php';
const USER_AGENT = 'GW-Reforged-Tool/1.0';
const DEFAULT_TIMEOUT_MS = 10_000;
const LIMIT = 8;

function wikiUrlForTitle(title: string): string {
  return `https://wiki.guildwars.com/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
}

interface MediaWikiSearchResponse {
  query?: {
    search?: unknown;
  };
}

/**
 * Guild Wars Wiki search proxy (MediaWiki API, main process only). Never throws: all failures
 * resolve with `results: []` and an `error` string. Request timeout 10 s with timer cleanup.
 */
export class WikiService {
  private readonly fetchFn: typeof fetch;
  private readonly logger?: LoggerLike;
  private readonly timeoutMs: number;

  constructor(options: WikiServiceOptions = {}) {
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.logger = options.logger;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async search(input: unknown): Promise<WikiSearchResult> {
    const rawQuery = typeof input === 'string' ? input : input && typeof input === 'object' ? (input as { query?: unknown }).query : '';
    const query = typeof rawQuery === 'string' ? rawQuery.trim() : '';
    if (query.length === 0) return { query: '', results: [], error: null };

    const params = new URLSearchParams({
      action: 'query',
      list: 'search',
      srsearch: query,
      srlimit: String(LIMIT),
      srprop: 'snippet',
      format: 'json',
      origin: '*',
    });
    const url = `${API_URL}?${params.toString()}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchFn(url, {
        method: 'GET',
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) {
        return { query, results: [], error: `Wiki request failed (HTTP ${response.status})` };
      }
      const payload = (await response.json()) as MediaWikiSearchResponse;
      const rawResults = payload?.query?.search;
      const results: WikiResult[] = [];
      if (Array.isArray(rawResults)) {
        for (const item of rawResults) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          const title = typeof rec.title === 'string' ? rec.title : '';
          if (!title) continue;
          results.push({
            title,
            snippet: stripWikiHtml(typeof rec.snippet === 'string' ? rec.snippet : ''),
            url: wikiUrlForTitle(title),
          });
          if (results.length >= LIMIT) break;
        }
      }
      return { query, results, error: null };
    } catch (err) {
      const isAbort = err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
      const message = isAbort ? 'Wiki request timed out' : `Wiki request failed: ${errorMessage(err)}`;
      this.logger?.warn(`Wiki search failed: ${message}`);
      return { query, results: [], error: message };
    } finally {
      clearTimeout(timer);
    }
  }
}
