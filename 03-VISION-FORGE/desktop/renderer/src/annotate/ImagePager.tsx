/**
 * Moving through a Project's pictures in the Annotation Studio (BT-04.04): the list is read from the host one
 * page at a time around the current picture, so every picture is reachable however many there are (earlier only
 * the first 200 were), and the pager jumps to any picture by number.
 */
import { useCallback, useState } from 'react';
import type { ForgeResult, ImageFilter, ImageItem } from '../../../shared/ipc';
import { useT } from '../i18n';
import { call, useLoad } from '../work/work';

export const PAGE_SIZE = 200;

interface Page {
  offset: number;
  total: number;
  items: ImageItem[];
}

/** Picture numbers to show around ``at`` (0-based); null marks a gap ("…"). */
export function pageNumbers(at: number, total: number, around = 2): (number | null)[] {
  if (total <= 0) return [];
  const want = new Set<number>([0, total - 1]);
  for (let i = at - around; i <= at + around; i++) if (i >= 0 && i < total) want.add(i);
  const sorted = [...want].sort((a, b) => a - b);
  const out: (number | null)[] = [];
  sorted.forEach((n, k) => {
    const prev = sorted[k - 1];
    if (prev !== undefined && n - prev > 1) out.push(n - prev === 2 ? n - 1 : null);
    out.push(n);
  });
  return out;
}

export function usePagedImages(filter: ImageFilter) {
  const [index, setIndex] = useState(0);
  const [total, setTotal] = useState(0); // from the last list read (the page to read depends on it)
  // Fewer pictures than before (labelled ones leave a filtered list, pictures removed): stay on the last one.
  const at = total > 0 ? Math.max(0, Math.min(index, total - 1)) : 0;
  const offset = Math.floor(at / PAGE_SIZE) * PAGE_SIZE;
  const load = useCallback(async (): Promise<ForgeResult<Page>> => {
    const res = await call('dataset.list', { offset, limit: PAGE_SIZE, filter });
    if (!res.ok) return res;
    setTotal(res.value.total);
    return { ok: true, value: { ...res.value, offset } };
  }, [offset, filter]);
  const { value, error, reload } = useLoad(load);
  // While the next page loads, the old page is not shown as if it were the new one.
  const page = value?.offset === offset ? value : null;
  const items = page?.items ?? [];
  const item = items[at - offset] ?? null;

  const go = useCallback(
    (i: number) => {
      setIndex(Math.max(0, total > 0 ? Math.min(i, total - 1) : 0));
    },
    [total],
  );
  return {
    at,
    total,
    item,
    items,
    offset,
    previous: items[at - offset - 1] ?? null,
    go,
    setIndex,
    reload,
    error,
    loading: !page,
  };
}

export function ImagePager({
  at,
  total,
  onGo,
}: {
  at: number;
  total: number;
  onGo: (index: number) => void;
}) {
  const tr = useT();
  const [typed, setTyped] = useState('');
  if (total <= 1) return null;
  const submit = (e: { preventDefault: () => void }) => {
    e.preventDefault();
    const n = Number.parseInt(typed, 10);
    if (Number.isFinite(n) && n >= 1) onGo(Math.min(n, total) - 1);
    setTyped('');
  };
  return (
    <nav
      className="pager"
      aria-label={tr('เลือกรูป', 'Choose image')}
      data-testid="image-pager"
      onKeyDown={(e) => {
        e.stopPropagation(); // typing a number here is not a class shortcut of the editor around it
      }}
    >
      {pageNumbers(at, total).map((n, k) =>
        n === null ? (
          <span key={`gap-${String(k)}`} className="pager__gap" aria-hidden="true">
            …
          </span>
        ) : (
          <button
            key={n}
            type="button"
            className={`pager__num${n === at ? ' pager__num--on' : ''}`}
            aria-current={n === at ? 'true' : undefined}
            data-testid={`pager-${String(n + 1)}`}
            onClick={() => {
              onGo(n);
            }}
          >
            {n + 1}
          </button>
        ),
      )}
      <form className="pager__go" onSubmit={submit}>
        <label>
          <span className="pager__label">{tr('ไปที่รูป', 'Go to image')}</span>
          <input
            type="number"
            min={1}
            max={total}
            inputMode="numeric"
            className="bt-input pager__input"
            value={typed}
            placeholder={String(at + 1)}
            data-testid="pager-input"
            onChange={(e) => {
              setTyped(e.target.value);
            }}
          />
        </label>
        <button type="submit" className="bt-btn bt-btn--ghost" data-testid="pager-go" disabled={typed === ''}>
          {tr('ไป', 'Go')}
        </button>
      </form>
    </nav>
  );
}
