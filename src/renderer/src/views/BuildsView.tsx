import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  ChevronDown,
  Clock,
  Copy,
  Crown,
  Download,
  Plus,
  Radar,
  Save,
  Search,
  Swords,
  Trash2,
  TriangleAlert,
  X,
  Zap,
} from 'lucide-react';
import type { BuildAttribute, BuildCatalog, BuildInput, BuildRecord, CatalogAttribute, CatalogSkill } from '@shared/contracts';
import { validateBuildInput } from '@shared/domain/buildValidation';
import { useAppStore } from '@renderer/store';
import { useT, useLocale } from '@renderer/i18n';
import { rpc } from '@renderer/lib/bridge';
import {
  MAX_ATTRIBUTE_POINTS,
  MAX_RANK,
  decodeBuild,
  encodeBuild,
  normalizeAttributes,
  normalizeSkills,
  rankStepCost,
  usedPoints,
} from '@renderer/lib/domain';
import { formatRelativeTime } from '@renderer/lib/format';
import { useClock, useOnClickOutside } from '@renderer/lib/hooks';
import { useLiveProvider } from '@renderer/lib/useLive';
import { profColorVar, profCombo } from '@renderer/lib/professions';
import { localizeBuildError, localizeBackendError } from '@renderer/lib/errors';
import { SkillIcon } from '@renderer/components/SkillIcon';
import { Modal } from '@renderer/components/Modal';
import {
  Badge,
  Button,
  CopyButton,
  EmptyState,
  IconButton,
  Input,
  PageHeader,
  Ring,
  Stepper,
  Textarea,
  cx,
} from '@renderer/components/ui';

/* ───────────────────────────── Draft model ───────────────────────────── */

interface Draft {
  key: string;
  id: string | null;
  name: string;
  primary: number;
  secondary: number;
  ranks: Record<number, number>;
  skills: number[];
  notes: string;
  tags: string[];
  createdAt: string | null;
  updatedAt: string | null;
  savedSnapshot: string;
}

const NEW_KEY = '__new__';

function ranksToAttributes(ranks: Record<number, number>): BuildAttribute[] {
  return Object.entries(ranks)
    .map(([id, rank]) => ({ attributeId: Number(id), rank: Number(rank) || 0 }))
    .filter((a) => a.rank > 0)
    .sort((a, b) => a.attributeId - b.attributeId);
}

function attributesToRanks(attrs: BuildAttribute[]): Record<number, number> {
  const out: Record<number, number> = {};
  for (const a of attrs) if (a.rank > 0) out[a.attributeId] = Math.min(MAX_RANK, a.rank);
  return out;
}

function snapshotOf(d: Pick<Draft, 'name' | 'primary' | 'secondary' | 'ranks' | 'skills' | 'notes' | 'tags'>): string {
  return JSON.stringify({
    name: d.name.trim(),
    primary: d.primary,
    secondary: d.secondary,
    attributes: ranksToAttributes(d.ranks),
    skills: normalizeSkills(d.skills),
    notes: d.notes.trim(),
    tags: d.tags.map((x) => x.trim()).filter(Boolean),
  });
}

function makeBlankDraft(): Draft {
  const base = {
    key: NEW_KEY,
    id: null,
    name: '',
    primary: 1,
    secondary: 0,
    ranks: {} as Record<number, number>,
    skills: normalizeSkills([]),
    notes: '',
    tags: [] as string[],
    createdAt: null,
    updatedAt: null,
  };
  return { ...base, savedSnapshot: snapshotOf(base) };
}

function draftFromRecord(rec: BuildRecord): Draft {
  const base = {
    key: rec.id,
    id: rec.id,
    name: rec.name,
    primary: rec.primary,
    secondary: rec.secondary,
    ranks: attributesToRanks(rec.attributes),
    skills: normalizeSkills(rec.skills),
    notes: rec.notes ?? '',
    tags: [...(rec.tags ?? [])],
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
  };
  return { ...base, savedSnapshot: snapshotOf(base) };
}

function isDirty(d: Draft): boolean {
  return snapshotOf(d) !== d.savedSnapshot;
}

/** Attributes investable for a profession combo: primary gets all, secondary excludes its primary attribute. */
function allowedAttributes(catalog: BuildCatalog, primary: number, secondary: number): CatalogAttribute[] {
  const byId = new Map(catalog.attributes.map((a) => [a.id, a]));
  const prim = catalog.professions.find((p) => p.id === primary);
  const sec = secondary ? catalog.professions.find((p) => p.id === secondary) : null;
  const out: CatalogAttribute[] = [];
  const seen = new Set<number>();
  for (const id of prim?.attributes ?? []) {
    const a = byId.get(id);
    if (a && !seen.has(id)) {
      seen.add(id);
      out.push(a);
    }
  }
  if (sec) {
    for (const id of sec.attributes) {
      if (id === sec.primaryAttributeId) continue;
      const a = byId.get(id);
      if (a && !seen.has(id)) {
        seen.add(id);
        out.push(a);
      }
    }
  }
  return out;
}

function filterRanksToAllowed(ranks: Record<number, number>, allowed: CatalogAttribute[]): Record<number, number> {
  const ids = new Set(allowed.map((a) => a.id));
  const out: Record<number, number> = {};
  for (const [id, rank] of Object.entries(ranks)) {
    if (ids.has(Number(id)) && rank > 0) out[Number(id)] = Math.min(MAX_RANK, rank);
  }
  return out;
}

/* ───────────────────────────── Profession picker ───────────────────────────── */

function ProfessionPicker({
  kind,
  value,
  exclude,
  allowNone,
  catalog,
  onChange,
}: {
  kind: 'primary' | 'secondary';
  value: number;
  exclude: number;
  allowNone: boolean;
  catalog: BuildCatalog;
  onChange: (id: number) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useOnClickOutside(ref, () => setOpen(false), open);
  const prof = catalog.professions.find((p) => p.id === value) ?? null;
  const label = kind === 'primary' ? t('builds.primaryProfession') : t('builds.secondaryProfession');

  return (
    <div className={cx('prof-picker', open && 'is-open')} ref={ref}>
      <span className="prof-picker-label eyebrow">{kind === 'primary' ? t('builds.primaryShort') : t('builds.secondaryShort')}</span>
      <button
        type="button"
        className="prof-picker-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
        }}
      >
        <span className="prof-dot" style={{ background: prof ? profColorVar(prof.id) : 'var(--track)' }} aria-hidden="true" />
        <span className={cx('prof-picker-name', !prof && 'is-none')}>{prof ? prof.name : t('builds.noProfession')}</span>
        {prof && <span className="prof-picker-alias">{prof.alias}</span>}
        <ChevronDown size={14} className="prof-picker-chevron" aria-hidden="true" />
      </button>
      {open && (
        <div className="prof-menu" role="listbox" aria-label={label}>
          {allowNone && (
            <button
              type="button"
              role="option"
              aria-selected={value === 0}
              className={cx('prof-option', value === 0 && 'is-selected')}
              onClick={() => {
                onChange(0);
                setOpen(false);
              }}
            >
              <span className="prof-dot prof-dot-none" aria-hidden="true" />
              <span className="prof-option-name">{t('builds.noProfession')}</span>
            </button>
          )}
          {catalog.professions.map((p) => (
            <button
              key={p.id}
              type="button"
              role="option"
              aria-selected={p.id === value}
              disabled={p.id === exclude}
              title={p.id === exclude ? t('builds.professionTaken') : undefined}
              className={cx('prof-option', p.id === value && 'is-selected')}
              onClick={() => {
                onChange(p.id);
                setOpen(false);
              }}
            >
              <span className="prof-dot" style={{ background: profColorVar(p.id) }} aria-hidden="true" />
              <span className="prof-option-name">{p.name}</span>
              <span className="prof-option-alias">{p.alias}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ───────────────────────────── Skill picker modal ───────────────────────────── */

function SkillPickerModal({
  slot,
  draft,
  catalog,
  skillsById,
  skillIds,
  primaryName,
  secondaryName,
  onSelect,
  onClose,
}: {
  slot: number;
  draft: Draft;
  catalog: BuildCatalog;
  skillsById: Map<number, CatalogSkill>;
  skillIds: Set<number>;
  primaryName: string;
  secondaryName: string;
  onSelect: (skillId: number) => void;
  onClose: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'fit' | 'all'>('fit');
  const [attribute, setAttribute] = useState<string>('all');
  const [eliteOnly, setEliteOnly] = useState(false);
  const [limit, setLimit] = useState(120);
  const listRef = useRef<HTMLDivElement>(null);

  const allowed = useMemo(() => allowedAttributes(catalog, draft.primary, draft.secondary), [catalog, draft.primary, draft.secondary]);
  const attrName = useMemo(() => new Map(catalog.attributes.map((a) => [a.id, a.name])), [catalog]);
  const currentSkill = draft.skills[slot] ?? 0;

  const attrOptions = useMemo(() => {
    const list = scope === 'fit' ? allowed : catalog.attributes;
    return list
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, locale === 'de' ? 'de' : 'en'))
      .map((a) => ({ id: String(a.id), name: a.name }));
  }, [scope, allowed, catalog.attributes, locale]);

  useEffect(() => {
    setAttribute('all');
  }, [scope]);

  useEffect(() => {
    setLimit(120);
    listRef.current?.scrollTo({ top: 0 });
  }, [query, scope, attribute, eliteOnly]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const attrId = attribute === 'all' ? null : attribute === 'none' ? -1 : Number(attribute);
    const out: CatalogSkill[] = [];
    for (const s of catalog.skills) {
      if (/monster skill/i.test(s.name)) continue;
      if (scope === 'fit' && s.profession !== 0 && s.profession !== draft.primary && !(draft.secondary !== 0 && s.profession === draft.secondary)) continue;
      if (eliteOnly && !s.elite) continue;
      if (attrId !== null && s.attribute !== attrId) continue;
      if (q) {
        const inName = s.name.toLowerCase().includes(q);
        if (!inName) {
          const attr = (attrName.get(s.attribute) ?? '').toLowerCase();
          const type = s.type.join(' ').toLowerCase();
          const desc = (s.concise || s.description || '').toLowerCase();
          if (!attr.includes(q) && !type.includes(q) && !desc.includes(q)) continue;
        }
      }
      out.push(s);
    }
    // Primary-profession skills first, then secondary, then neutral skills; prefix matches lead.
    const profRank = (s: CatalogSkill) => (s.profession === draft.primary ? 0 : s.profession === 0 ? 2 : 1);
    out.sort((a, b) => {
      if (q) {
        const ap = a.name.toLowerCase().startsWith(q) ? 0 : 1;
        const bp = b.name.toLowerCase().startsWith(q) ? 0 : 1;
        if (ap !== bp) return ap - bp;
      }
      const ar = profRank(a);
      const br = profRank(b);
      if (ar !== br) return ar - br;
      return a.name.localeCompare(b.name, locale === 'de' ? 'de' : 'en');
    });
    return out;
  }, [catalog.skills, scope, eliteOnly, attribute, query, draft.primary, draft.secondary, attrName, locale]);

  const visible = results.slice(0, limit);

  // Keyboard navigation in the result list.
  const [activeIdx, setActiveIdx] = useState(0);
  useEffect(() => {
    setActiveIdx(0);
  }, [query, scope, attribute, eliteOnly]);
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-skill-idx="${activeIdx}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx]);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => Math.min(visible.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const pick = visible[activeIdx];
      if (pick) onSelect(pick.id);
    }
  };

  const eliteCount = useMemo(() => catalog.skills.filter((s) => s.elite).length, [catalog.skills]);

  return (
    <Modal open onClose={onClose} size="xl" hideClose className="skill-picker-modal" labelledBy="skill-picker-title">
      <div className="picker-head">
        <div className="picker-title-wrap">
          <span className="picker-slot-badge mono">{String(slot + 1).padStart(2, '0')}</span>
          <div>
            <h2 id="skill-picker-title" className="picker-title">
              {t('builds.picker.title')}
            </h2>
            <div className="picker-sub">
              {t('builds.picker.slotLabel', { slot: slot + 1 })} · {primaryName}
              {secondaryName ? ` / ${secondaryName}` : ''}
            </div>
          </div>
        </div>
        <IconButton label={t('common.close')} size="sm" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </IconButton>
      </div>

      <div className="picker-toolbar">
        <Input
          data-autofocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={t('builds.picker.searchPlaceholder')}
          aria-label={t('builds.picker.searchLabel')}
          icon={<Search size={16} aria-hidden="true" />}
          suffix={
            query ? (
              <button type="button" className="input-clear" aria-label={t('common.clear')} onClick={() => setQuery('')}>
                <X size={13} aria-hidden="true" />
              </button>
            ) : undefined
          }
        />
        <div className="picker-filters">
          <div className="chip-select" role="group" aria-label={t('builds.picker.scopeLabel')}>
            <button type="button" className={cx('chip-toggle', scope === 'fit' && 'is-on')} aria-pressed={scope === 'fit'} onClick={() => setScope('fit')}>
              {t('builds.picker.scopeFit')}
            </button>
            <button type="button" className={cx('chip-toggle', scope === 'all')} aria-pressed={scope === 'all'} onClick={() => setScope('all')}>
              {t('builds.picker.scopeAll')}
            </button>
          </div>
          <div className="select-wrap select-sm picker-attr-select">
            <select
              className="select"
              aria-label={t('builds.picker.attributeLabel')}
              value={attribute}
              onChange={(e) => setAttribute(e.target.value)}
            >
              <option value="all">{t('builds.picker.allAttributes')}</option>
              <option value="none">{t('builds.picker.noAttribute')}</option>
              {attrOptions.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <ChevronDown className="select-chevron" size={14} aria-hidden="true" />
          </div>
          <button
            type="button"
            className={cx('chip-toggle', eliteOnly && 'is-on')}
            aria-pressed={eliteOnly}
            onClick={() => setEliteOnly((v) => !v)}
            title={t('builds.picker.eliteHint', { count: eliteCount })}
          >
            <Crown size={13} aria-hidden="true" /> {t('builds.picker.eliteOnly')}
          </button>
        </div>
      </div>

      <div className="picker-list" ref={listRef} role="listbox" aria-label={t('builds.picker.title')}>
        {visible.length === 0 ? (
          <div className="picker-empty">
            <div className="empty-title">{t('builds.picker.noResults')}</div>
            <div className="empty-text">{t('builds.picker.noResultsHint')}</div>
          </div>
        ) : (
          visible.map((s, idx) => {
            const inSlot = draft.skills.indexOf(s.id);
            const isCurrent = s.id === currentSkill;
            const attr = s.attribute >= 0 ? attrName.get(s.attribute) : null;
            return (
              <button
                key={s.id}
                type="button"
                role="option"
                aria-selected={isCurrent}
                data-skill-idx={idx}
                className={cx('picker-row', idx === activeIdx && 'is-active', isCurrent && 'is-current')}
                onMouseMove={() => {
                  if (activeIdx !== idx) setActiveIdx(idx);
                }}
                onClick={() => onSelect(s.id)}
              >
                <span className="picker-row-bar" style={{ background: profColorVar(s.profession) }} aria-hidden="true" />
                <SkillIcon skill={s} size={32} className="picker-row-icon" />
                <span className="picker-row-main">
                  <span className="picker-row-name">
                    {s.elite && <Crown size={13} className="elite-icon" aria-label={t('builds.elite')} />}
                    <span className="truncate">{s.name}</span>
                    {s.pveOnly && <span className="mini-tag">{t('builds.pveOnly')}</span>}
                    {s.pvp && <span className="mini-tag mini-tag-pvp">PvP</span>}
                  </span>
                  <span className="picker-row-sub">
                    {attr ?? t('builds.picker.noAttribute')} · {s.type.join(', ') || '–'} · {s.campaign}
                  </span>
                </span>
                {inSlot >= 0 && !isCurrent && <span className="picker-row-used">{t('builds.picker.inSlot', { slot: inSlot + 1 })}</span>}
                <span className="picker-row-stats mono">
                  {s.energy !== null && (
                    <span title={t('builds.stat.energy')}>
                      <Zap size={11} aria-hidden="true" />
                      {s.energy}
                    </span>
                  )}
                  {s.adrenaline !== null && (
                    <span title={t('builds.stat.adrenaline')}>
                      <Crown size={11} aria-hidden="true" />
                      {s.adrenaline}
                    </span>
                  )}
                  {s.recharge !== null && s.recharge > 0 && (
                    <span title={t('builds.stat.recharge')}>
                      <Clock size={11} aria-hidden="true" />
                      {s.recharge}s
                    </span>
                  )}
                </span>
              </button>
            );
          })
        )}
        {results.length > limit && (
          <div className="picker-more">
            <Button variant="secondary" size="sm" onClick={() => setLimit((l) => l + 120)}>
              {t('builds.picker.showMore', { shown: visible.length, total: results.length })}
            </Button>
          </div>
        )}
      </div>

      <div className="picker-foot">
        <span>
          {t('builds.picker.count', { shown: visible.length, total: results.length })}
          {visible.length > 0 && activeIdx < visible.length && (
            <span className="dim">
              {' '}
              · {t('builds.picker.enterHint')}
            </span>
          )}
        </span>
        <span className="picker-foot-keys">
          <kbd className="kbd">↑</kbd>
          <kbd className="kbd">↓</kbd>
          <kbd className="kbd">↵</kbd>
          <kbd className="kbd">Esc</kbd>
        </span>
      </div>
    </Modal>
  );
}

/* ───────────────────────────── Attribute row ───────────────────────────── */

function AttributeRow({
  attr,
  rank,
  totalUsed,
  maxPoints,
  onSet,
}: {
  attr: CatalogAttribute;
  rank: number;
  totalUsed: number;
  maxPoints: number;
  onSet: (rank: number) => void;
}) {
  const t = useT();
  // Maximum affordable rank for this attribute given the points already spent elsewhere.
  const othersUsed = totalUsed - usedPoints([{ rank }]);
  let maxAffordable = rank;
  let running = othersUsed;
  while (maxAffordable < MAX_RANK) {
    const next = rankStepCost(maxAffordable + 1);
    if (running + next > maxPoints) break;
    running += next;
    maxAffordable++;
  }
  const invested = usedPoints([{ rank }]);
  const nextCost = rank < MAX_RANK ? rankStepCost(rank + 1) : 0;

  return (
    <div className={cx('attr-row', rank > 0 && 'is-ranked')}>
      <div className="attr-info">
        <span className="attr-name">{attr.name}</span>
        <span className="attr-cost tiny dim">
          {rank > 0
            ? t('builds.attr.invested', { cost: invested })
            : rank < MAX_RANK
              ? t('builds.attr.nextCost', { cost: nextCost })
              : ''}
        </span>
      </div>
      <div className="attr-control">
        <div className="attr-bar" aria-hidden="true">
          <span style={{ width: `${(rank / MAX_RANK) * 100}%`, background: profColorVar(attr.profession) }} />
        </div>
        <Stepper
          value={rank}
          min={0}
          max={maxAffordable}
          onChange={onSet}
          size="sm"
          decreaseLabel={t('builds.attr.decrease', { name: attr.name })}
          increaseLabel={t('builds.attr.increase', { name: attr.name })}
          label={attr.name}
        />
      </div>
    </div>
  );
}

/* ───────────────────────────── Builds view ───────────────────────────── */

export function BuildsView() {
  const t = useT();
  const locale = useLocale();
  const clock = useClock();
  const buildsState = useAppStore((s) => s.builds);
  const live = useLiveProvider();
  const buildsSubtitle = t(live.mode === 'off' ? 'builds.subtitleNeutral' : 'builds.subtitleOwn');
  const setBuilds = useAppStore((s) => s.setBuilds);
  const pushToast = useAppStore((s) => s.pushToast);
  const openConfirm = useAppStore((s) => s.openConfirm);
  const buildsOpenRequest = useAppStore((s) => s.buildsOpenRequest);
  const buildsNewRequest = useAppStore((s) => s.buildsNewRequest);
  const buildsImportRequest = useAppStore((s) => s.buildsImportRequest);

  const catalog = buildsState?.catalog ?? null;
  const builds = useMemo(() => buildsState?.builds ?? [], [buildsState?.builds]);
  const maxPoints = buildsState?.maxPoints ?? MAX_ATTRIBUTE_POINTS;

  const skillsById = useMemo(() => new Map<number, CatalogSkill>((catalog?.skills ?? []).map((s) => [s.id, s])), [catalog]);
  const skillIds = useMemo(() => new Set<number>((catalog?.skills ?? []).map((s) => s.id)), [catalog]);
  const attrById = useMemo(() => new Map<number, CatalogAttribute>((catalog?.attributes ?? []).map((a) => [a.id, a])), [catalog]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const draftRef = useRef<Draft | null>(null);
  draftRef.current = draft;

  const [libQuery, setLibQuery] = useState('');
  const [pickerSlot, setPickerSlot] = useState<number | null>(null);
  const [detailSkillId, setDetailSkillId] = useState<number | null>(null);
  const [tagInput, setTagInput] = useState('');
  const [codeInput, setCodeInput] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [emptyCode, setEmptyCode] = useState('');
  const [emptyError, setEmptyError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const nameRef = useRef<HTMLInputElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const emptyImportRef = useRef<HTMLInputElement>(null);
  const didInit = useRef(false);

  const primaryName = useMemo(() => catalog?.professions.find((p) => p.id === draft?.primary)?.name ?? '', [catalog, draft?.primary]);
  const secondaryName = useMemo(
    () => (draft?.secondary ? (catalog?.professions.find((p) => p.id === draft.secondary)?.name ?? '') : ''),
    [catalog, draft?.secondary],
  );

  /* ── Selection helpers ── */
  const selectBuild = useCallback(
    (id: string) => {
      const cur = draftRef.current;
      const nextDrafts = cur && isDirty(cur) ? { ...drafts, [cur.key]: cur } : drafts;
      setDrafts(nextDrafts);
      setSelectedId(id);
      setSaveError(null);
      setCodeError(null);
      const rec = builds.find((b) => b.id === id);
      const savedDraft = nextDrafts[id];
      if (savedDraft) setDraft(savedDraft);
      else if (rec) setDraft(draftFromRecord(rec));
      setDetailSkillId(null);
    },
    [builds, drafts],
  );

  // Initial auto-select: open the most recently updated build if the library is not empty.
  useEffect(() => {
    if (didInit.current || !buildsState) return;
    didInit.current = true;
    if (builds.length > 0 && !draftRef.current) {
      setSelectedId(builds[0].id);
      setDraft(draftFromRecord(builds[0]));
      setDetailSkillId(builds[0].skills.find((s) => s > 0) ?? null);
    }
  }, [buildsState, builds]);

  const startNew = useCallback(() => {
    const cur = draftRef.current;
    if (cur && isDirty(cur)) setDrafts((d) => ({ ...d, [cur.key]: cur }));
    const blank = makeBlankDraft();
    setDraft(blank);
    setSelectedId(null);
    setDetailSkillId(null);
    setSaveError(null);
    setCodeError(null);
    setCodeInput('');
    setTagInput('');
    window.setTimeout(() => nameRef.current?.focus(), 40);
  }, []);

  // Keep detail skill valid when the draft changes.
  useEffect(() => {
    if (!draft) {
      setDetailSkillId(null);
      return;
    }
    setDetailSkillId((prev) => {
      if (prev && draft.skills.includes(prev)) return prev;
      return draft.skills.find((s) => s > 0) ?? null;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.key]);

  // External requests from the command palette.
  useEffect(() => {
    if (buildsNewRequest > 0) startNew();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildsNewRequest]);
  useEffect(() => {
    if (buildsOpenRequest && builds.some((b) => b.id === buildsOpenRequest.id)) {
      selectBuild(buildsOpenRequest.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildsOpenRequest?.tick]);
  useEffect(() => {
    if (buildsImportRequest > 0) {
      const target = draftRef.current ? importRef.current : emptyImportRef.current;
      window.setTimeout(() => {
        target?.focus();
        target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }, 60);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildsImportRequest]);

  /* ── Derived draft data ── */
  const allowed = useMemo(
    () => (catalog && draft ? allowedAttributes(catalog, draft.primary, draft.secondary) : []),
    [catalog, draft?.primary, draft?.secondary],
  );
  const attrs = useMemo(() => (draft ? ranksToAttributes(draft.ranks) : []), [draft]);
  const used = useMemo(() => usedPoints(attrs), [attrs]);
  const liveCode = useMemo(
    () => (draft ? encodeBuild({ primary: draft.primary, secondary: draft.secondary, attributes: attrs, skills: draft.skills }) : ''),
    [draft?.primary, draft?.secondary, attrs, draft?.skills],
  );
  const validation = useMemo(() => {
    if (!draft || !catalog) return null;
    return validateBuildInput(
      {
        name: draft.name,
        primary: draft.primary,
        secondary: draft.secondary,
        attributes: attrs,
        skills: normalizeSkills(draft.skills),
        notes: draft.notes,
        tags: draft.tags,
      },
      catalog,
    );
  }, [draft, catalog, attrs]);

  const dirty = draft ? isDirty(draft) : false;
  const valid = validation?.ok === true;
  const validationError = validation && !validation.ok ? localizeBuildError(validation.error, t) : null;
  const skillsFilled = draft ? draft.skills.filter((s) => s > 0).length : 0;
  const budgetTone = used > maxPoints ? 'danger' : used >= maxPoints * 0.85 ? 'warning' : 'accent';

  const filteredBuilds = useMemo(() => {
    const q = libQuery.trim().toLowerCase();
    if (!q) return builds;
    return builds.filter((b) => {
      const hay = `${b.name} ${b.tags.join(' ')} ${profCombo(b.primary, b.secondary)} ${b.code}`.toLowerCase();
      return hay.includes(q);
    });
  }, [builds, libQuery]);

  /* ── Draft mutations ── */
  const patchDraft = (patch: Partial<Draft>) => {
    setDraft((d) => (d ? { ...d, ...patch } : d));
    setSaveError(null);
  };

  const changePrimary = (id: number) => {
    if (!draft || !catalog) return;
    const secondary = draft.secondary === id ? 0 : draft.secondary;
    const nextAllowed = allowedAttributes(catalog, id, secondary);
    patchDraft({ primary: id, secondary, ranks: filterRanksToAllowed(draft.ranks, nextAllowed) });
  };

  const changeSecondary = (id: number) => {
    if (!draft || !catalog) return;
    if (id !== 0 && id === draft.primary) return;
    const nextAllowed = allowedAttributes(catalog, draft.primary, id);
    patchDraft({ secondary: id, ranks: filterRanksToAllowed(draft.ranks, nextAllowed) });
  };

  const setRank = (attributeId: number, rank: number) => {
    if (!draft) return;
    const next = { ...draft.ranks };
    if (rank <= 0) delete next[attributeId];
    else next[attributeId] = Math.min(MAX_RANK, Math.max(0, Math.round(rank)));
    patchDraft({ ranks: next });
  };

  const selectSkill = useCallback(
    (slot: number, skillId: number) => {
      const cur = draftRef.current;
      if (!cur) return;
      const skills = [...cur.skills];
      // A skill can only be equipped once: remove it from any other slot.
      for (let i = 0; i < skills.length; i++) {
        if (i !== slot && skills[i] === skillId) skills[i] = 0;
      }
      skills[slot] = skillId;
      const next = { ...cur, skills };
      draftRef.current = next;
      setDraft(next);
      setDetailSkillId(skillId);
      const nextEmpty = skills.findIndex((s) => s === 0);
      setPickerSlot(nextEmpty >= 0 ? nextEmpty : null);
    },
    [],
  );

  const clearSlot = (slot: number) => {
    if (!draft) return;
    const skills = [...draft.skills];
    skills[slot] = 0;
    patchDraft({ skills });
  };

  const addTag = () => {
    if (!draft) return;
    const raw = tagInput.trim().replace(/,$/, '').trim();
    if (!raw) return;
    if (draft.tags.length >= 8) {
      pushToast({ kind: 'warning', title: t('builds.tags.limit') });
      return;
    }
    if (draft.tags.some((x) => x.toLowerCase() === raw.toLowerCase())) {
      setTagInput('');
      return;
    }
    patchDraft({ tags: [...draft.tags, raw.slice(0, 24)] });
    setTagInput('');
  };

  /* ── Template import ── */
  const decodeInto = useCallback(
    (code: string): { ok: true; data: { primary: number; secondary: number; ranks: Record<number, number>; skills: number[] } } | { ok: false; error: string } => {
      if (!catalog) return { ok: false, error: t('builds.import.invalid') };
      const dec = decodeBuild(code);
      if (!dec) return { ok: false, error: t('builds.import.invalid') };
      const primary = dec.primary;
      let secondary = dec.secondary;
      if (!catalog.professions.some((p) => p.id === primary)) return { ok: false, error: t('builds.import.invalid') };
      if (secondary === primary) secondary = 0;
      if (secondary !== 0 && !catalog.professions.some((p) => p.id === secondary)) return { ok: false, error: t('builds.import.invalid') };
      const allowedIds = new Set(allowedAttributes(catalog, primary, secondary).map((a) => a.id));
      const ranks: Record<number, number> = {};
      for (const a of normalizeAttributes(dec.attributes)) {
        if (allowedIds.has(a.attributeId) && a.rank > 0) ranks[a.attributeId] = Math.min(MAX_RANK, a.rank);
      }
      const skills = normalizeSkills(dec.skills).map((id) => (skillIds.has(id) ? id : 0));
      return { ok: true, data: { primary, secondary, ranks, skills } };
    },
    [catalog, skillIds, t],
  );

  const applyImportToDraft = () => {
    if (!draft) return;
    const res = decodeInto(codeInput);
    if (!res.ok) {
      setCodeError(res.error);
      return;
    }
    setCodeError(null);
    patchDraft({ primary: res.data.primary, secondary: res.data.secondary, ranks: res.data.ranks, skills: res.data.skills });
    setDetailSkillId(res.data.skills.find((s) => s > 0) ?? null);
    setCodeInput('');
    pushToast({ kind: 'success', title: t('builds.import.applied'), message: t('builds.import.appliedDetail', { count: res.data.skills.filter((s) => s > 0).length }) });
  };

  const applyImportEmpty = () => {
    const res = decodeInto(emptyCode);
    if (!res.ok) {
      setEmptyError(res.error);
      return;
    }
    setEmptyError(null);
    const cur = draftRef.current;
    if (cur && isDirty(cur)) setDrafts((d) => ({ ...d, [cur.key]: cur }));
    const base = {
      key: NEW_KEY,
      id: null,
      name: t('builds.import.defaultName'),
      primary: res.data.primary,
      secondary: res.data.secondary,
      ranks: res.data.ranks,
      skills: res.data.skills,
      notes: '',
      tags: [] as string[],
      createdAt: null,
      updatedAt: null,
    };
    const next: Draft = { ...base, savedSnapshot: snapshotOf(makeBlankDraft()) };
    setDraft(next);
    draftRef.current = next;
    setSelectedId(null);
    setDetailSkillId(res.data.skills.find((s) => s > 0) ?? null);
    setEmptyCode('');
    setSaveError(null);
    pushToast({ kind: 'success', title: t('builds.import.applied'), message: t('builds.import.appliedDetail', { count: res.data.skills.filter((s) => s > 0).length }) });
    window.setTimeout(() => nameRef.current?.focus(), 50);
  };

  /* ── Save / delete / duplicate / apply ── */
  const saveBuild = async () => {
    if (!draft || !validation || !validation.ok || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const input: BuildInput = {
        id: draft.id,
        name: validation.build.name,
        primary: validation.build.primary,
        secondary: validation.build.secondary,
        attributes: validation.build.attributes,
        skills: validation.build.skills,
        notes: validation.build.notes,
        tags: validation.build.tags,
      };
      const res = await rpc('builds:save', { build: input });
      if (!res.ok || !res.build) {
        const msg = localizeBuildError(res.error, t);
        setSaveError(msg);
        pushToast({ kind: 'error', title: t('builds.saveFailed'), message: msg });
        return;
      }
      const savedRec = res.build;
      const savedDraft = draftFromRecord(savedRec);
      setDrafts((d) => {
        const n = { ...d };
        delete n[draft.key];
        delete n[savedRec.id];
        return n;
      });
      setDraft(savedDraft);
      draftRef.current = savedDraft;
      setSelectedId(savedRec.id);
      const cur = useAppStore.getState().builds;
      if (cur) {
        const list = [savedRec, ...cur.builds.filter((b) => b.id !== savedRec.id)].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
        setBuilds({ ...cur, builds: list });
      }
      pushToast({ kind: 'success', title: t('builds.saved'), message: savedRec.name });
    } catch (err) {
      const msg = localizeBackendError(err, t);
      setSaveError(msg);
      pushToast({ kind: 'error', title: t('builds.saveFailed'), message: msg });
    } finally {
      setSaving(false);
    }
  };

  const deleteBuild = () => {
    if (!draft?.id) return;
    const id = draft.id;
    const name = draft.name.trim() || t('builds.untitled');
    openConfirm({
      title: t('builds.delete.title'),
      body: t('builds.delete.body', { name }),
      confirmLabel: t('builds.delete.confirm'),
      tone: 'danger',
      icon: 'warning',
      onConfirm: async () => {
        setDeleting(true);
        try {
          const state = await rpc('builds:delete', { id });
          if (state && Array.isArray(state.builds)) setBuilds(state);
          setDrafts((d) => {
            const n = { ...d };
            delete n[id];
            return n;
          });
          const remaining = (useAppStore.getState().builds?.builds ?? []).filter((b) => b.id !== id);
          if (remaining.length > 0) {
            setSelectedId(remaining[0].id);
            const next = draftFromRecord(remaining[0]);
            setDraft(next);
            draftRef.current = next;
          } else {
            setSelectedId(null);
            setDraft(null);
            draftRef.current = null;
          }
          pushToast({ kind: 'success', title: t('builds.deleted'), message: name });
        } finally {
          setDeleting(false);
        }
      },
    });
  };

  const duplicateBuild = () => {
    if (!draft) return;
    const cur = draft;
    if (isDirty(cur)) setDrafts((d) => ({ ...d, [cur.key]: cur }));
    const base = {
      key: NEW_KEY,
      id: null,
      name: `${cur.name.trim() || t('builds.untitled')} ${t('builds.copySuffix')}`.slice(0, 80),
      primary: cur.primary,
      secondary: cur.secondary,
      ranks: { ...cur.ranks },
      skills: [...cur.skills],
      notes: cur.notes,
      tags: [...cur.tags],
      createdAt: null,
      updatedAt: null,
    };
    const copy: Draft = { ...base, savedSnapshot: snapshotOf(makeBlankDraft()) };
    setDraft(copy);
    draftRef.current = copy;
    setSelectedId(null);
    setSaveError(null);
    pushToast({ kind: 'info', title: t('builds.duplicated'), message: t('builds.duplicatedHint') });
  };

  const applyInGame = async () => {
    if (!validation || !validation.ok || applying) return;
    if (live.provider !== 'bridge') {
      pushToast({ kind: 'warning', title: t('builds.apply.disconnectedOwn') });
      return;
    }
    setApplying(true);
    try {
      const res = await rpc('bridge:applyBuild', { code: validation.build.code });
      if (res.ok) {
        pushToast({ kind: 'success', title: t('builds.apply.success'), message: draft?.name.trim() || undefined });
      } else {
        const raw = res.error ?? '';
        const msg = /503/.test(raw) ? t('builds.apply.notReadyOwn') : raw || t('common.unknownError');
        pushToast({ kind: 'error', title: t('builds.apply.failed'), message: msg });
      }
    } catch (err) {
      pushToast({ kind: 'error', title: t('builds.apply.failed'), message: localizeBackendError(err, t) });
    } finally {
      setApplying(false);
    }
  };

  /* ── Loading / missing catalog ── */
  if (!buildsState || !catalog) {
    return (
      <div className="view builds-view">
        <PageHeader eyebrow={t('nav.group.play')} title={t('builds.title')} subtitle={buildsSubtitle} />
        <div className="card">
          <EmptyState compact icon={<Swords size={20} aria-hidden="true" />} title={t('common.loading')} />
        </div>
      </div>
    );
  }

  const primAttrs = allowed.filter((a) => a.profession === draft?.primary);
  const secAttrs = allowed.filter((a) => a.profession !== draft?.primary);
  const detailSkill = detailSkillId ? (skillsById.get(detailSkillId) ?? null) : null;
  const detailAttr = detailSkill && detailSkill.attribute >= 0 ? attrById.get(detailSkill.attribute) : null;
  const liveConnected = live.provider === 'bridge';
  const applyDisabled = applying || !valid || !liveConnected;
  const applyTitle = !liveConnected
    ? t('builds.apply.disconnectedHintOwn')
    : !valid
      ? t('builds.apply.invalidHint')
      : t('builds.apply.hintOwn');

  return (
    <div className="view builds-view">
      <PageHeader
        eyebrow={t('nav.group.play')}
        title={t('builds.title')}
        subtitle={buildsSubtitle}
        actions={
          <>
            <Badge tone={liveConnected ? 'success' : 'neutral'} dot>
              {liveConnected ? t('builds.bridgeConnected') : t('builds.apply.disconnectedOwn')}
            </Badge>
            <Button variant="primary" icon={<Plus size={15} aria-hidden="true" />} onClick={startNew}>
              {t('builds.new')}
            </Button>
          </>
        }
      />

      <div className="builds-layout">
        {/* ───────── Library pane ───────── */}
        <aside className="builds-library" aria-label={t('builds.library.title')}>
          <div className="card library-card">
            <div className="library-head">
              <div>
                <div className="eyebrow">{t('builds.library.title')}</div>
                <div className="library-count">{t('builds.library.count', { count: builds.length })}</div>
              </div>
              <Button variant="secondary" size="sm" icon={<Plus size={14} aria-hidden="true" />} onClick={startNew}>
                {t('builds.newShort')}
              </Button>
            </div>
            <Input
              inputSize="sm"
              value={libQuery}
              onChange={(e) => setLibQuery(e.target.value)}
              placeholder={t('builds.library.search')}
              aria-label={t('builds.library.search')}
              icon={<Search size={14} aria-hidden="true" />}
              suffix={
                libQuery ? (
                  <button type="button" className="input-clear" aria-label={t('common.clear')} onClick={() => setLibQuery('')}>
                    <X size={12} aria-hidden="true" />
                  </button>
                ) : undefined
              }
            />
            {builds.length === 0 ? (
              <EmptyState
                compact
                icon={<Swords size={20} aria-hidden="true" />}
                title={t('builds.library.emptyTitle')}
                text={t('builds.library.emptyText')}
                action={
                  <Button variant="primary" size="sm" icon={<Plus size={14} aria-hidden="true" />} onClick={startNew}>
                    {t('builds.new')}
                  </Button>
                }
              />
            ) : filteredBuilds.length === 0 ? (
              <EmptyState compact icon={<Search size={18} aria-hidden="true" />} title={t('builds.library.noMatch')} />
            ) : (
              <ul className="library-list">
                {filteredBuilds.map((b) => {
                  const active = selectedId === b.id;
                  const hasDraft = !!drafts[b.id];
                  return (
                    <li key={b.id}>
                      <button
                        type="button"
                        className={cx('library-item', active && 'is-selected')}
                        aria-current={active ? 'true' : undefined}
                        onClick={() => selectBuild(b.id)}
                      >
                        <div className="library-item-top">
                          <span className="library-item-name truncate" title={b.name}>
                            {b.name}
                          </span>
                          {hasDraft && <span className="draft-pill">{t('builds.library.draft')}</span>}
                        </div>
                        <div className="library-item-prof">
                          <span className="library-prof-dots" aria-hidden="true">
                            <span style={{ background: profColorVar(b.primary) }} />
                            {b.secondary > 0 && <span style={{ background: profColorVar(b.secondary) }} />}
                          </span>
                          <span className="library-prof-combo">{profCombo(b.primary, b.secondary)}</span>
                          <span className="library-item-dot">·</span>
                          <span className="library-item-time">{formatRelativeTime(b.updatedAt, locale, clock)}</span>
                        </div>
                        {b.tags.length > 0 && (
                          <div className="library-item-tags">
                            {b.tags.slice(0, 3).map((tag) => (
                              <span className="mini-tag" key={tag}>
                                {tag}
                              </span>
                            ))}
                            {b.tags.length > 3 && <span className="mini-tag mini-tag-more">+{b.tags.length - 3}</span>}
                          </div>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>

        {/* ───────── Editor pane ───────── */}
        <section className="builds-editor" aria-label={t('builds.editor.label')}>
          {!draft ? (
            <div className="card editor-empty">
              <div className="editor-empty-art" aria-hidden="true">
                <span className="editor-empty-ring" />
                <span className="empty-icon">
                  <Swords size={26} />
                </span>
              </div>
              <h2 className="editor-empty-title">{t('builds.empty.title')}</h2>
              <p className="editor-empty-text">{t('builds.empty.text')}</p>
              <div className="editor-empty-import">
                <label className="field-label" htmlFor="empty-import-code">
                  {t('builds.empty.importLabel')}
                </label>
                <div className="import-row">
                  <Input
                    id="empty-import-code"
                    ref={emptyImportRef}
                    mono
                    value={emptyCode}
                    spellCheck={false}
                    invalid={!!emptyError}
                    placeholder={t('builds.code.importPlaceholder')}
                    onChange={(e) => {
                      setEmptyCode(e.target.value);
                      setEmptyError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') applyImportEmpty();
                    }}
                    icon={<Download size={15} aria-hidden="true" />}
                  />
                  <Button variant="primary" disabled={!emptyCode.trim()} onClick={applyImportEmpty}>
                    {t('builds.code.apply')}
                  </Button>
                </div>
                {emptyError && (
                  <div className="inline-error" role="alert">
                    <TriangleAlert size={13} aria-hidden="true" /> {emptyError}
                  </div>
                )}
              </div>
              <div className="editor-empty-or">
                <span>{t('builds.empty.or')}</span>
              </div>
              <Button variant="secondary" icon={<Plus size={15} aria-hidden="true" />} onClick={startNew}>
                {t('builds.new')}
              </Button>
            </div>
          ) : (
            <div className="card editor-card">
              {/* Editor head */}
              <div className="editor-head">
                <div className="editor-title-row">
                  <input
                    ref={nameRef}
                    className="editor-name"
                    value={draft.name}
                    maxLength={80}
                    placeholder={t('builds.untitled')}
                    aria-label={t('builds.nameLabel')}
                    spellCheck={false}
                    onChange={(e) => patchDraft({ name: e.target.value })}
                  />
                  <div className="editor-actions">
                    {dirty && <Badge tone="warning" dot className="editor-dirty">{t('builds.unsaved')}</Badge>}
                    <span title={applyTitle}>
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<Radar size={15} aria-hidden="true" />}
                        loading={applying}
                        disabled={applyDisabled}
                        onClick={() => void applyInGame()}
                      >
                        {t('builds.applyInGame')}
                      </Button>
                    </span>
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<Save size={15} aria-hidden="true" />}
                      loading={saving}
                      disabled={!dirty || !valid || saving}
                      onClick={() => void saveBuild()}
                    >
                      {t('builds.save')}
                    </Button>
                    <IconButton label={t('builds.duplicate')} variant="secondary" size="md" onClick={duplicateBuild}>
                      <Copy size={15} aria-hidden="true" />
                    </IconButton>
                    <IconButton
                      label={t('builds.delete.label')}
                      variant="secondary"
                      size="md"
                      tone="danger"
                      disabled={!draft.id || deleting}
                      onClick={deleteBuild}
                    >
                      <Trash2 size={15} aria-hidden="true" />
                    </IconButton>
                  </div>
                </div>

                <div className="editor-meta-row">
                  <div className="editor-profs">
                    <ProfessionPicker kind="primary" value={draft.primary} exclude={0} allowNone={false} catalog={catalog} onChange={changePrimary} />
                    <span className="editor-prof-slash" aria-hidden="true">
                      /
                    </span>
                    <ProfessionPicker kind="secondary" value={draft.secondary} exclude={draft.primary} allowNone catalog={catalog} onChange={changeSecondary} />
                  </div>

                  <div className={cx('budget', `budget-${budgetTone}`)} aria-label={t('builds.budget.label')}>
                    <Ring
                      value={used / maxPoints}
                      size={52}
                      stroke={5}
                      tone={budgetTone}
                      label={t('builds.budget.ringLabel', { used, max: maxPoints })}
                    >
                      <span className="budget-pct mono">{Math.round((used / maxPoints) * 100)}%</span>
                    </Ring>
                    <div className="budget-text">
                      <div className="budget-value mono">
                        {used} <span className="budget-sep">/</span> {maxPoints}
                      </div>
                      <div className="budget-label">{t('builds.budget.points')}</div>
                    </div>
                  </div>

                  <div className="editor-validation" aria-live="polite">
                    {validationError ? (
                      <span className="editor-issue is-error">
                        <TriangleAlert size={13} aria-hidden="true" /> {validationError}
                      </span>
                    ) : (
                      <>
                        <span className={cx('editor-issue', skillsFilled === 8 ? 'is-ok' : 'is-info')}>
                          {t('builds.issue.skills', { count: skillsFilled })}
                        </span>
                        {draft.secondary === 0 && <span className="editor-issue is-info">{t('builds.issue.noSecondary')}</span>}
                      </>
                    )}
                  </div>
                </div>
                {saveError && (
                  <div className="inline-error editor-save-error" role="alert">
                    <TriangleAlert size={13} aria-hidden="true" /> {saveError}
                  </div>
                )}
              </div>

              {/* Attributes */}
              <div className="editor-section">
                <div className="editor-section-head">
                  <h3 className="editor-section-title">{t('builds.attributes.title')}</h3>
                  <span className="dim tiny">{t('builds.attributes.hint')}</span>
                </div>
                <div className="attrs-grid">
                  <div className="attrs-col">
                    <div className="attrs-col-head">
                      <span className="prof-dot" style={{ background: profColorVar(draft.primary) }} aria-hidden="true" />
                      <span>{primaryName}</span>
                      <span className="dim tiny">{t('builds.primaryLabel')}</span>
                    </div>
                    {primAttrs.map((a) => (
                      <AttributeRow key={a.id} attr={a} rank={draft.ranks[a.id] ?? 0} totalUsed={used} maxPoints={maxPoints} onSet={(r) => setRank(a.id, r)} />
                    ))}
                  </div>
                  <div className={cx('attrs-col', !draft.secondary && 'is-empty')}>
                    <div className="attrs-col-head">
                      {draft.secondary > 0 ? (
                        <>
                          <span className="prof-dot" style={{ background: profColorVar(draft.secondary) }} aria-hidden="true" />
                          <span>{secondaryName}</span>
                          <span className="dim tiny">{t('builds.secondaryLabel')}</span>
                        </>
                      ) : (
                        <span className="dim">{t('builds.attributes.noSecondary')}</span>
                      )}
                    </div>
                    {draft.secondary > 0 &&
                      secAttrs.map((a) => (
                        <AttributeRow key={a.id} attr={a} rank={draft.ranks[a.id] ?? 0} totalUsed={used} maxPoints={maxPoints} onSet={(r) => setRank(a.id, r)} />
                      ))}
                  </div>
                </div>
              </div>

              {/* Skills */}
              <div className="editor-section">
                <div className="editor-section-head">
                  <h3 className="editor-section-title">{t('builds.skills.title')}</h3>
                  <span className="dim tiny">{t('builds.skills.hint')}</span>
                </div>
                <div className="skill-grid">
                  {draft.skills.map((skillId, slot) => {
                    const s = skillId > 0 ? skillsById.get(skillId) : null;
                    const slotLabel = String(slot + 1).padStart(2, '0');
                    if (!s) {
                      return (
                        <button
                          key={slot}
                          type="button"
                          className="skill-slot skill-slot-empty"
                          aria-label={t('builds.skills.chooseSlot', { slot: slot + 1 })}
                          onClick={() => setPickerSlot(slot)}
                        >
                          <span className="skill-slot-num mono">{slotLabel}</span>
                          <Plus size={18} className="skill-slot-plus" aria-hidden="true" />
                          <span className="skill-slot-empty-text">{t('builds.skills.choose')}</span>
                        </button>
                      );
                    }
                    return (
                      <div
                        key={slot}
                        className={cx(
                          'skill-slot',
                          'skill-slot-filled',
                          s.elite && 'is-elite',
                          detailSkillId === s.id && 'is-detail',
                        )}
                        style={{ ['--slot-color' as string]: profColorVar(s.profession) }}
                      >
                        <button
                          type="button"
                          className="skill-slot-main"
                          onClick={() => setPickerSlot(slot)}
                          title={`${s.name} – ${t('builds.skills.changeSlot', { slot: slot + 1 })}`}
                        >
                          <span className="skill-slot-num mono">{slotLabel}</span>
                          <span className="skill-slot-name">
                            {s.elite && <Crown size={13} className="elite-icon" aria-label={t('builds.elite')} />}
                            <span className="truncate">{s.name}</span>
                          </span>
                          <span className="skill-slot-sub">
                            <span className="truncate">{s.attribute >= 0 ? (attrById.get(s.attribute)?.shortName ?? attrById.get(s.attribute)?.name ?? '') : t('builds.skills.noAttr')}</span>
                          </span>
                          <span className="skill-slot-stats mono">
                            {s.energy !== null && (
                              <span>
                                <Zap size={11} aria-hidden="true" />
                                {s.energy}
                              </span>
                            )}
                            {s.adrenaline !== null && (
                              <span>
                                <Crown size={11} aria-hidden="true" />
                                {s.adrenaline}
                              </span>
                            )}
                            {s.recharge !== null && s.recharge > 0 && (
                              <span>
                                <Clock size={11} aria-hidden="true" />
                                {s.recharge}s
                              </span>
                            )}
                          </span>
                        </button>
                        <div className="skill-slot-tools">
                          <SkillIcon skill={s} size={26} className="skill-slot-icon" />
                          <button
                            type="button"
                            className="skill-slot-clear"
                            aria-label={t('builds.skills.clearSlot', { slot: slot + 1 })}
                            title={t('builds.skills.clearSlot', { slot: slot + 1 })}
                            onClick={() => clearSlot(slot)}
                          >
                            <X size={12} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="skill-detail">
                  {detailSkill ? (
                    <>
                      <SkillIcon skill={detailSkill} size={46} className="skill-detail-icon" />
                      <div className="skill-detail-main">
                        <div className="skill-detail-name-row">
                          <span className="skill-detail-name">{detailSkill.name}</span>
                          {detailSkill.elite && (
                            <span className="skill-detail-elite">
                              <Crown size={12} aria-hidden="true" /> {t('builds.elite')}
                            </span>
                          )}
                          {detailSkill.pveOnly && <span className="mini-tag">{t('builds.pveOnly')}</span>}
                          {detailSkill.pvp && <span className="mini-tag mini-tag-pvp">PvP</span>}
                        </div>
                        <div className="skill-detail-meta">
                          {detailSkill.attribute >= 0 ? (detailAttr?.name ?? attrById.get(detailSkill.attribute)?.name ?? '–') : t('builds.skills.noAttr')}
                          <span className="sep">·</span>
                          {detailSkill.type.join(', ') || '–'}
                          <span className="sep">·</span>
                          {detailSkill.campaign}
                        </div>
                        <p className="skill-detail-desc selectable">{detailSkill.concise || detailSkill.description}</p>
                      </div>
                      <div className="skill-detail-stats mono">
                        {detailSkill.energy !== null && (
                          <span>
                            <Zap size={12} aria-hidden="true" /> {detailSkill.energy} {t('builds.stat.energyShort')}
                          </span>
                        )}
                        {detailSkill.adrenaline !== null && (
                          <span>
                            <Crown size={12} aria-hidden="true" /> {detailSkill.adrenaline} {t('builds.stat.adrenalineShort')}
                          </span>
                        )}
                        {detailSkill.activation !== null && (
                          <span>
                            <Clock size={12} aria-hidden="true" /> {detailSkill.activation}s {t('builds.stat.activationShort')}
                          </span>
                        )}
                        {detailSkill.recharge !== null && (
                          <span>
                            <Clock size={12} aria-hidden="true" /> {detailSkill.recharge}s {t('builds.stat.rechargeShort')}
                          </span>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="skill-detail-empty">
                      <SkillIcon skill={null} size={38} />
                      <span>{t('builds.skills.detailEmpty')}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Notes & tags */}
              <div className="editor-section">
                <div className="editor-notes-grid">
                  <div>
                    <label className="field-label" htmlFor="build-notes">
                      {t('builds.notes.label')}
                    </label>
                    <Textarea
                      id="build-notes"
                      rows={3}
                      maxLength={4000}
                      value={draft.notes}
                      placeholder={t('builds.notes.placeholder')}
                      onChange={(e) => patchDraft({ notes: e.target.value })}
                      className="editor-notes"
                    />
                  </div>
                  <div>
                    <label className="field-label" htmlFor="build-tags">
                      {t('builds.tags.label')}
                    </label>
                    <div className="tags-editor">
                      {draft.tags.map((tag) => (
                        <span className="tag-chip" key={tag}>
                          {tag}
                          <button
                            type="button"
                            className="tag-chip-x"
                            aria-label={t('builds.tags.remove', { tag })}
                            title={t('builds.tags.remove', { tag })}
                            onClick={() => patchDraft({ tags: draft.tags.filter((x) => x !== tag) })}
                          >
                            <X size={11} aria-hidden="true" />
                          </button>
                        </span>
                      ))}
                      {draft.tags.length < 8 && (
                        <input
                          id="build-tags"
                          className="tags-input"
                          value={tagInput}
                          maxLength={24}
                          placeholder={draft.tags.length === 0 ? t('builds.tags.placeholder') : t('builds.tags.add')}
                          onChange={(e) => setTagInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ',') {
                              e.preventDefault();
                              addTag();
                            } else if (e.key === 'Backspace' && !tagInput && draft.tags.length > 0) {
                              patchDraft({ tags: draft.tags.slice(0, -1) });
                            }
                          }}
                          onBlur={() => {
                            if (tagInput.trim()) addTag();
                          }}
                        />
                      )}
                    </div>
                    <div className="field-hint">{t('builds.tags.hint', { count: draft.tags.length })}</div>
                  </div>
                </div>
              </div>

              {/* Template code */}
              <div className="editor-section editor-template">
                <div className="editor-section-head">
                  <h3 className="editor-section-title">{t('builds.code.title')}</h3>
                  <span className="dim tiny">{t('builds.code.hint')}</span>
                </div>
                <div className="template-bar">
                  <code className="template-code mono selectable" title={liveCode} aria-label={t('builds.code.label')}>
                    {liveCode || '–'}
                  </code>
                  <CopyButton
                    text={liveCode}
                    label={t('builds.code.copy')}
                    copiedLabel={t('common.copied')}
                    variant="secondary"
                    size="md"
                    onResult={(ok) => pushToast(ok ? { kind: 'success', title: t('builds.code.copied'), message: liveCode } : { kind: 'error', title: t('builds.code.copyFailed') })}
                  />
                </div>
                <div className="import-row template-import-row">
                  <Input
                    ref={importRef}
                    mono
                    inputSize="sm"
                    value={codeInput}
                    spellCheck={false}
                    invalid={!!codeError}
                    placeholder={t('builds.code.importPlaceholder')}
                    aria-label={t('builds.code.importLabel')}
                    onChange={(e) => {
                      setCodeInput(e.target.value);
                      setCodeError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') applyImportToDraft();
                    }}
                    icon={<Download size={14} aria-hidden="true" />}
                  />
                  <Button variant="secondary" size="sm" disabled={!codeInput.trim()} onClick={applyImportToDraft}>
                    {t('builds.code.apply')}
                  </Button>
                </div>
                {codeError && (
                  <div className="inline-error" role="alert">
                    <TriangleAlert size={13} aria-hidden="true" /> {codeError}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {pickerSlot !== null && draft && (
        <SkillPickerModal
          slot={pickerSlot}
          draft={draft}
          catalog={catalog}
          skillsById={skillsById}
          skillIds={skillIds}
          primaryName={primaryName}
          secondaryName={secondaryName}
          onSelect={(skillId) => selectSkill(pickerSlot, skillId)}
          onClose={() => setPickerSlot(null)}
        />
      )}
    </div>
  );
}

export default BuildsView;
