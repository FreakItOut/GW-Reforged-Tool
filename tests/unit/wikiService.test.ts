import { describe, expect, it, vi } from 'vitest';
import { WikiService } from '../../src/main/services/wikiService';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('WikiService', () => {
  it('returns an empty result for empty or non-string queries without touching the network', async () => {
    const fetchFn = vi.fn();
    const service = new WikiService({ fetchFn: fetchFn as unknown as typeof fetch });
    expect(await service.search({ query: '   ' })).toEqual({ query: '', results: [], error: null });
    expect(await service.search(undefined)).toEqual({ query: '', results: [], error: null });
    expect(await service.search('')).toEqual({ query: '', results: [], error: null });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('queries the MediaWiki API and maps results (cleaned snippets, encoded URLs)', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({
        query: {
          search: [
            { title: 'Wintersday', snippet: '<span class="searchmatch">Wintersday</span> is a &amp; festival' },
            { title: 'Frosty the Snowman', snippet: 'A   snowman' },
            { title: 'No snippet' },
            { snippet: 'missing title' },
          ],
        },
      }),
    );
    const service = new WikiService({ fetchFn: fetchFn as unknown as typeof fetch });
    const result = await service.search({ query: '  wintersday  ' });
    expect(result.query).toBe('wintersday');
    expect(result.error).toBeNull();
    expect(result.results).toEqual([
      {
        title: 'Wintersday',
        snippet: 'Wintersday is a & festival',
        url: 'https://wiki.guildwars.com/wiki/Wintersday',
      },
      { title: 'Frosty the Snowman', snippet: 'A snowman', url: 'https://wiki.guildwars.com/wiki/Frosty_the_Snowman' },
      { title: 'No snippet', snippet: '', url: 'https://wiki.guildwars.com/wiki/No_snippet' },
    ]);

    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('https://wiki.guildwars.com/api.php?');
    expect(url).toContain('action=query');
    expect(url).toContain('list=search');
    expect(url).toContain('srsearch=wintersday');
    expect(url).toContain('format=json');
    expect(url).toContain('origin=*');
    const headers = init.headers as Record<string, string>;
    expect(headers['User-Agent']).toBe('GW-Reforged-Tool/1.0');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('returns a friendly error for non-2xx responses', async () => {
    const fetchFn = vi.fn(async () => new Response('nope', { status: 503 }));
    const service = new WikiService({ fetchFn: fetchFn as unknown as typeof fetch });
    const result = await service.search({ query: 'ac' });
    expect(result).toEqual({ query: 'ac', results: [], error: 'Wiki request failed (HTTP 503)' });
  });

  it('never throws on network errors or malformed payloads', async () => {
    const throwing = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const service = new WikiService({ fetchFn: throwing as unknown as typeof fetch });
    const result = await service.search('test');
    expect(result.results).toEqual([]);
    expect(result.error).toContain('fetch failed');

    const weird = vi.fn(async () => jsonResponse({ query: { search: 'not-an-array' } }));
    const service2 = new WikiService({ fetchFn: weird as unknown as typeof fetch });
    expect(await service2.search({ query: 'x' })).toEqual({ query: 'x', results: [], error: null });
  });

  it('aborts on timeout and reports a timeout error', async () => {
    const fetchFn = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    );
    const service = new WikiService({ fetchFn: fetchFn as unknown as typeof fetch, timeoutMs: 20 });
    const result = await service.search({ query: 'slow query' });
    expect(result).toEqual({ query: 'slow query', results: [], error: 'Wiki request timed out' });
  });

  it('limits the number of results to 8', async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ title: `Page ${i}`, snippet: 's' }));
    const fetchFn = vi.fn(async () => jsonResponse({ query: { search: many } }));
    const service = new WikiService({ fetchFn: fetchFn as unknown as typeof fetch });
    const result = await service.search({ query: 'x' });
    expect(result.results).toHaveLength(8);
    expect(result.results[7].title).toBe('Page 7');
  });
});
