import { useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  ExternalLink,
  FileText,
  Loader2,
  Newspaper,
  Puzzle,
  RotateCw,
  Search,
  Sparkles,
  TriangleAlert,
  X,
} from 'lucide-react';
import type { WikiResult } from '@shared/contracts';
import { useAppStore } from '@renderer/store';
import { useT } from '@renderer/i18n';
import { rpc } from '@renderer/lib/bridge';
import { Button, Card, EmptyState, SectionHeader, cx } from '@renderer/components/ui';
import { localizeBackendError } from '@renderer/lib/errors';

interface QuickLink {
  id: string;
  url: string;
  icon: typeof BookOpen;
  tone: string;
  titleKey: 'wiki.link.wiki' | 'wiki.link.pvx' | 'wiki.link.gwtoolbox' | 'wiki.link.news';
  descKey: 'wiki.link.wikiDesc' | 'wiki.link.pvxDesc' | 'wiki.link.gwtoolboxDesc' | 'wiki.link.newsDesc';
}

const QUICK_LINKS: QuickLink[] = [
  { id: 'wiki', url: 'https://wiki.guildwars.com/wiki/Main_Page', icon: BookOpen, tone: 'accent', titleKey: 'wiki.link.wiki', descKey: 'wiki.link.wikiDesc' },
  { id: 'pvx', url: 'https://pvxwiki.com/wiki/Main_Page', icon: Sparkles, tone: 'violet', titleKey: 'wiki.link.pvx', descKey: 'wiki.link.pvxDesc' },
  { id: 'gwtoolbox', url: 'https://github.com/gwdevhub/GWToolboxpp/wiki', icon: Puzzle, tone: 'success', titleKey: 'wiki.link.gwtoolbox', descKey: 'wiki.link.gwtoolboxDesc' },
  { id: 'news', url: 'https://www.guildwars.com/', icon: Newspaper, tone: 'warning', titleKey: 'wiki.link.news', descKey: 'wiki.link.newsDesc' },
];

const POPULAR = ['Wintersday', 'Searing Flames', 'Chaos Axe', 'Hard mode', 'Dervish'];

function resultUrl(r: WikiResult): string {
  if (r.url && /^https?:\/\//i.test(r.url)) return r.url;
  return `https://wiki.guildwars.com/wiki/${encodeURIComponent(r.title.replace(/\s+/g, '_'))}`;
}

export function WikiView() {
  const t = useT();
  const pushToast = useAppStore((s) => s.pushToast);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<WikiResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const openExternal = async (url: string) => {
    try {
      await rpc('app:openExternal', { url });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  const runSearch = async (raw: string) => {
    const q = raw.trim();
    if (!q || loading) return;
    setLoading(true);
    setError(null);
    setSubmitted(q);
    try {
      const res = await rpc('wiki:search', { query: q });
      if (res.error) {
        setError(res.error);
        setResults([]);
      } else {
        setResults(res.results ?? []);
      }
    } catch (err) {
      setError(localizeBackendError(err, t));
      setResults([]);
    } finally {
      setLoading(false);
    }
  };

  const retry = () => {
    if (submitted) void runSearch(submitted);
  };

  const popular = useMemo(() => POPULAR, []);

  return (
    <div className="view wiki-view">
      <header className="wiki-hero">
        <div className="wiki-hero-glow" aria-hidden="true" />
        <div className="eyebrow wiki-eyebrow">
          <BookOpen size={13} aria-hidden="true" /> {t('wiki.eyebrow')}
        </div>
        <h1 className="wiki-title">{t('wiki.title')}</h1>
        <p className="wiki-sub">{t('wiki.subtitle')}</p>
        <form
          className="wiki-search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch(query);
          }}
        >
          <span className="wiki-search-icon" aria-hidden="true">
            {loading ? <Loader2 size={19} className="spin" /> : <Search size={19} />}
          </span>
          <input
            ref={inputRef}
            className="wiki-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('wiki.placeholder')}
            aria-label={t('wiki.placeholder')}
            autoComplete="off"
            spellCheck={false}
            maxLength={120}
          />
          {query && (
            <button
              type="button"
              className="wiki-search-clear"
              aria-label={t('common.clear')}
              title={t('common.clear')}
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
            >
              <X size={15} aria-hidden="true" />
            </button>
          )}
          <Button type="submit" variant="primary" size="md" loading={loading} disabled={!query.trim()}>
            {t('wiki.searchButton')}
          </Button>
        </form>
        <div className="wiki-popular">
          <span className="tiny dim">{t('wiki.popular')}</span>
          {popular.map((p) => (
            <button
              key={p}
              type="button"
              className="chip-toggle wiki-popular-chip"
              onClick={() => {
                setQuery(p);
                void runSearch(p);
              }}
            >
              {p}
            </button>
          ))}
        </div>
      </header>

      <section aria-labelledby="wiki-links-title">
        <SectionHeader title={t('wiki.linksTitle')} titleId="wiki-links-title" subtitle={t('wiki.linksSub')} />
        <div className="wiki-links">
          {QUICK_LINKS.map((l) => {
            const Icon = l.icon;
            return (
              <button key={l.id} type="button" className="card card-interactive wiki-link-card" onClick={() => void openExternal(l.url)}>
                <span className={cx('wiki-link-icon', `tile-${l.tone}`)}>
                  <Icon size={19} aria-hidden="true" />
                </span>
                <span className="wiki-link-body">
                  <span className="wiki-link-title">
                    {t(l.titleKey)} <ArrowUpRight size={14} aria-hidden="true" />
                  </span>
                  <span className="wiki-link-desc">{t(l.descKey)}</span>
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="wiki-results-title" className="wiki-results-section">
        <SectionHeader
          title={results === null ? t('wiki.results.titleIdle') : t('wiki.results.title', { query: submitted })}
          titleId="wiki-results-title"
          subtitle={results !== null && !error ? t('wiki.results.count', { count: results.length }) : t('wiki.results.sub')}
          actions={
            results !== null && !loading ? (
              <Button variant="ghost" size="sm" icon={<RotateCw size={14} aria-hidden="true" />} onClick={retry} disabled={!submitted}>
                {t('wiki.results.retry')}
              </Button>
            ) : undefined
          }
        />

        {loading ? (
          <div className="card wiki-state-card" role="status" aria-live="polite">
            <div className="wiki-skeleton-list">
              {[0, 1, 2].map((i) => (
                <div className="wiki-skeleton" key={i}>
                  <span className="skeleton wiki-skeleton-icon" />
                  <div className="grow">
                    <span className="skeleton" style={{ width: '38%', height: 15, display: 'block', marginBottom: 8 }} />
                    <span className="skeleton" style={{ width: '92%', height: 12, display: 'block', marginBottom: 6 }} />
                    <span className="skeleton" style={{ width: '64%', height: 12, display: 'block' }} />
                  </div>
                </div>
              ))}
            </div>
            <div className="wiki-searching">
              <span className="dot-loader" aria-hidden="true" /> {t('wiki.searching', { query: submitted })}
            </div>
          </div>
        ) : error ? (
          <Card className="wiki-state-card">
            <EmptyState
              icon={<TriangleAlert size={22} aria-hidden="true" />}
              title={t('wiki.error.title')}
              text={t('wiki.error.text')}
              action={
                <Button variant="primary" size="sm" icon={<RotateCw size={14} aria-hidden="true" />} onClick={retry}>
                  {t('wiki.error.retry')}
                </Button>
              }
            />
            <div className="wiki-error-detail tiny dim mono">{error}</div>
          </Card>
        ) : results === null ? (
          <Card className="wiki-state-card">
            <div className="wiki-idle">
              <span className="empty-icon">
                <FileText size={22} aria-hidden="true" />
              </span>
              <div className="empty-title">{t('wiki.idle.title')}</div>
              <div className="empty-text">{t('wiki.idle.text')}</div>
              <div className="wiki-tips">
                <span className="wiki-tip">
                  <kbd className="kbd">↵</kbd> {t('wiki.idle.tipEnter')}
                </span>
                <span className="wiki-tip">
                  <Sparkles size={13} aria-hidden="true" /> {t('wiki.idle.tipChips')}
                </span>
                <span className="wiki-tip">
                  <ExternalLink size={13} aria-hidden="true" /> {t('wiki.idle.tipExternal')}
                </span>
              </div>
            </div>
          </Card>
        ) : results.length === 0 ? (
          <Card className="wiki-state-card">
            <EmptyState
              icon={<Search size={22} aria-hidden="true" />}
              title={t('wiki.empty.title')}
              text={t('wiki.empty.text', { query: submitted })}
              action={
                <Button variant="secondary" size="sm" onClick={() => void openExternal(`https://wiki.guildwars.com/index.php?search=${encodeURIComponent(submitted)}`)}>
                  {t('wiki.empty.openSearch')}
                </Button>
              }
            />
          </Card>
        ) : (
          <ul className="wiki-results">
            {results.map((r, i) => (
              <li key={`${r.title}-${i}`}>
                <button type="button" className="card card-interactive wiki-result" onClick={() => void openExternal(resultUrl(r))}>
                  <span className="wiki-result-num mono">{String(i + 1).padStart(2, '0')}</span>
                  <span className="wiki-result-body">
                    <span className="wiki-result-title">{r.title}</span>
                    <span className="wiki-result-snippet">{r.snippet}</span>
                    <span className="wiki-result-url mono">{resultUrl(r).replace(/^https?:\/\//, '')}</span>
                  </span>
                  <ExternalLink size={16} className="wiki-result-arrow" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export default WikiView;
