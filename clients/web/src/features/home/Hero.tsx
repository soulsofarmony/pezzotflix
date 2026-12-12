// The Home's hero: one featured work over its backdrop, with its title artwork, a few facts and the two actions.
import { Link } from '@tanstack/react-router';
import type { ReactElement } from 'react';
import { useItem } from '../../api/queries.ts';
import type { HomeRow, ItemSummary } from '../../api/types.ts';
import { formatClock, formatDuration } from '../../i18n/format.ts';
import { t } from '../../i18n/t.ts';
import { Icon } from '../../ui/Icon.tsx';
import { pickImage } from '../../ui/images.ts';
import { ArtTitle } from '../../ui/TitleLogo.tsx';
import styles from './home.module.css';

/** The newest additions take turns: one per day. */
const FEATURED_POOL = 10;

const featurable = (item: ItemSummary): boolean => (item.kind === 'movie' || item.kind === 'series') && item.available && (item.images?.some((i) => i.type === 'backdrop') ?? false);

/**
 * The featured work among the rows the server sent: one of the latest additions that has a backdrop, a different
 * one each day; without any, the first work with a backdrop in any row; null when no work has one.
 */
export function pickFeatured(rows: HomeRow[], day: number): ItemSummary | null {
  const recent = rows.find((r) => r.id === 'recently_added')?.items.filter(featurable).slice(0, FEATURED_POOL) ?? [];
  if (recent.length > 0) return recent[day % recent.length] ?? null;
  return rows.flatMap((r) => r.items).find(featurable) ?? null;
}

export function Hero({ item }: { item: ItemSummary }): ReactElement | null {
  // The summary has no overview: the detail adds it when it arrives (and is then cached for the item page).
  const detail = useItem(item.id);
  const backdrop = pickImage(item.images, ['backdrop'], 1920);
  const logo = pickImage(item.images, ['logo'], 640);
  if (!backdrop) return null;
  const resume = item.state?.resumePositionMs ?? null;
  const facts = [item.year ? String(item.year) : null, item.durationMs ? formatDuration(item.durationMs) : null].filter(Boolean);
  return (
    <section className={styles.hero} aria-labelledby="featured-title">
      <img className={styles.heroBackdrop} src={backdrop.src} srcSet={backdrop.srcSet} sizes="100vw" alt="" />
      <div className={styles.heroScrim} />
      <div className={styles.heroContent}>
        <p className={styles.heroKicker}>{t('home.featured')}</p>
        <h2 id="featured-title" className={styles.heroTitle}>
          <ArtTitle title={item.title} logo={logo} logoClassName={styles.heroLogo} sizes="(max-width: 720px) 70vw, 34rem" />
        </h2>
        <p className={styles.heroMeta}>
          {facts.length > 0 && <span>{facts.join(' · ')}</span>}
          {item.badges.map((b) => (
            <span key={b} className={styles.heroBadge}>
              {b}
            </span>
          ))}
        </p>
        {detail.data?.overview && <p className={styles.heroOverview}>{detail.data.overview}</p>}
        <div className={styles.heroActions}>
          {item.kind === 'movie' && (
            <Link to="/watch/$itemId" params={{ itemId: item.id }} className="btn btn-light btn-lg">
              <Icon name="play" size={28} />
              {resume !== null && resume > 0 ? t('item.resume', { time: formatClock(resume) }) : t('item.play')}
            </Link>
          )}
          <Link to="/item/$itemId" params={{ itemId: item.id }} className="btn btn-lg">
            <Icon name="info" size={26} />
            {t('home.moreInfo')}
          </Link>
        </div>
      </div>
    </section>
  );
}
