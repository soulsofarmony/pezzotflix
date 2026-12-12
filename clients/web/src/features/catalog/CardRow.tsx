// A horizontal row of cards with arrow-key movement (roving tabindex) and a grid for list pages.
import { Link } from '@tanstack/react-router';
import { type ReactElement, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { ItemSummary } from '../../api/types.ts';
import { t } from '../../i18n/t.ts';
import { Icon } from '../../ui/Icon.tsx';
import { cardLabel, ItemCardBody } from '../../ui/ItemCard.tsx';
import { useRovingFocus } from '../../ui/useRovingFocus.ts';
import styles from './catalog.module.css';

export function ItemLink({ item, wide, tabIndex, onFocus }: { item: ItemSummary; wide?: boolean; tabIndex?: number; onFocus?: () => void }): ReactElement {
  return (
    <Link to="/item/$itemId" params={{ itemId: item.id }} className={styles.cardLink} tabIndex={tabIndex} onFocus={onFocus} data-roving-item="" aria-label={cardLabel(item)}>
      <ItemCardBody item={item} wide={wide ?? false} />
    </Link>
  );
}

interface Edges {
  prev: boolean;
  next: boolean;
}

/**
 * The row scrolls natively (touch, trackpad, keyboard focus); with a mouse it is paged by two buttons, shown only
 * on the side that has more cards. The buttons are not Tab stops: the keyboard moves through the cards.
 */
function useRowPaging(count: number): { listRef: React.RefObject<HTMLUListElement | null>; edges: Edges; measure: () => void; page: (direction: 1 | -1) => void } {
  const listRef = useRef<HTMLUListElement>(null);
  const [edges, setEdges] = useState<Edges>({ prev: false, next: false });

  const measure = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const prev = el.scrollLeft > 4;
    const next = el.scrollLeft < max - 4;
    setEdges((e) => (e.prev === prev && e.next === next ? e : { prev, next }));
  }, []);

  // The observer reports once when it starts, then at every change of the row's size.
  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);

  // More or fewer cards change what there is to scroll, not the row's size: the observer does not see it.
  useEffect(measure, [measure, count]);

  // One page is the visible cards: the row's width without its side padding, plus the gap the last card leaves.
  const page = (direction: 1 | -1) => {
    const el = listRef.current;
    if (!el) return;
    const style = getComputedStyle(el);
    const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    const gap = parseFloat(style.columnGap) || 0;
    el.scrollBy({ left: direction * (el.clientWidth - padding + gap) });
  };

  return { listRef, edges, measure, page };
}

export function CardRow({ title, items, wide, action, headingId }: { title: string; items: ItemSummary[]; wide?: boolean; action?: ReactNode; headingId: string }): ReactElement {
  const roving = useRovingFocus(items.length);
  const { listRef, edges, measure, page } = useRowPaging(items.length);
  return (
    <section className={styles.row} aria-labelledby={headingId}>
      <div className={styles.rowHeader}>
        <h2 id={headingId} className={styles.rowTitle}>
          {title}
        </h2>
        {action}
      </div>
      <div className={styles.rowBody}>
        {edges.prev && (
          <button type="button" className={`${styles.rowNav} ${styles.rowPrev}`} tabIndex={-1} onClick={() => page(-1)} aria-label={t('home.rowPrev', { title })}>
            <Icon name="back" size={36} />
          </button>
        )}
        {/* The list handles the arrow keys for the links it contains (roving tabindex). */}
        {/* eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions */}
        <ul ref={listRef} className={`${styles.rowList} ${wide ? styles.rowWide : ''}`} onKeyDown={roving.onKeyDown} onScroll={measure}>
          {items.map((item, i) => (
            <li key={item.id}>
              <ItemLink item={item} wide={wide ?? false} tabIndex={roving.tabIndexOf(i)} onFocus={() => roving.onFocusItem(i)} />
            </li>
          ))}
        </ul>
        {edges.next && (
          <button type="button" className={`${styles.rowNav} ${styles.rowNext}`} tabIndex={-1} onClick={() => page(1)} aria-label={t('home.rowNext', { title })}>
            <Icon name="forward" size={36} />
          </button>
        )}
      </div>
    </section>
  );
}

export function CardGrid({ items, label }: { items: ItemSummary[]; label: string }): ReactElement {
  return (
    <ul className={styles.grid} aria-label={label}>
      {items.map((item) => (
        <li key={item.id}>
          <ItemLink item={item} />
        </li>
      ))}
    </ul>
  );
}
