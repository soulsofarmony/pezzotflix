// Poster card of an item summary: image (or a generated placeholder), title, progress, watched mark, badges.
import type { ReactElement } from 'react';
import type { ItemSummary } from '../api/types.ts';
import { t } from '../i18n/t.ts';
import styles from './ItemCard.module.css';
import { Icon } from './Icon.tsx';
import { pickImage, placeholderHue } from './images.ts';
import { TitleLogo } from './TitleLogo.tsx';

/** "S1E3", or null without both numbers. */
export function episodeCode(item: ItemSummary): string | null {
  const { seasonNumber: season, episodeNumber: episode } = item;
  return season !== null && season !== undefined && episode !== null && episode !== undefined ? t('item.episodeCode', { season, episode }) : null;
}

const seriesOf = (item: ItemSummary): string | null => (item.kind === 'episode' && item.seriesTitle ? item.seriesTitle : null);

/** Second line of a card or of the item page: "Serie · S1E3" for an episode, the year for a work. */
export function itemSubtitle(item: ItemSummary): string | null {
  if (item.kind === 'episode') {
    const code = episodeCode(item);
    const series = seriesOf(item);
    if (series && code) return t('item.episodeOf', { series, code });
    return series ?? code;
  }
  if (item.kind === 'season') return item.seasonNumber !== null && item.seasonNumber !== undefined ? t('item.season', { number: item.seasonNumber }) : null;
  return item.year ? String(item.year) : null;
}

export interface ItemCardProps {
  item: ItemSummary;
  /** Rendered as a link by the caller (router-specific), this is its content. */
  wide?: boolean;
}

/** The two text lines of a card. An episode card leads with its series: "Serie" over "S1E3 · Titolo episodio". */
function cardLines(item: ItemSummary): { heading: string; sub: string | null } {
  const series = seriesOf(item);
  const code = episodeCode(item);
  const heading = series ?? item.title;
  const sub = series ? (code ? t('item.episodeLine', { code, title: item.title }) : item.title) : itemSubtitle(item);
  return { heading, sub };
}

/** Progress shown on a card: started and not finished, else null. Under half a percent there is nothing to draw. */
function cardProgress(item: ItemSummary): number | null {
  const p = Math.round(item.state?.progressPercent ?? 0);
  return p > 0 && p < 100 ? p : null;
}

/**
 * Accessible name of a card link: its visible lines, in order ("Blade Runner 2049 · 2017"), so that the name
 * contains the visible label (WCAG 2.5.3, axe label-content-name-mismatch); then what the card only draws (the
 * watched mark, the progress bar, the unavailable marker), which the name would otherwise hide; last, an item
 * still waiting for its identification, whose title comes from the file name.
 */
export function cardLabel(item: ItemSummary): string {
  const { heading, sub } = cardLines(item);
  const progress = cardProgress(item);
  return [
    heading,
    sub,
    item.state?.watched ? t('item.watched') : null,
    progress !== null ? t('item.progress', { percent: progress }) : null,
    item.available ? null : t('item.unavailableShort'),
    item.provisional ? t('item.provisionalShort') : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The visual part of a card; the caller wraps it in its link element. */
export function ItemCardBody({ item, wide = false }: ItemCardProps): ReactElement {
  const img = pickImage(item.images, wide ? ['backdrop', 'still', 'thumbnail', 'poster'] : ['poster', 'thumbnail', 'still'], wide ? 640 : 320);
  // A backdrop carries no title: the title artwork goes over it, when the work has one.
  const logo = wide && item.images?.some((i) => i.type === 'backdrop') ? pickImage(item.images, ['logo'], 320) : null;
  const { heading, sub } = cardLines(item);
  const progress = cardProgress(item);
  return (
    <div className={`${styles.card} ${wide ? styles.wide : ''}`}>
      <div className={styles.media} style={img ? undefined : { ['--hue' as string]: placeholderHue(item.title) }}>
        {img ? (
          <img
            className={styles.art}
            src={img.src}
            srcSet={img.srcSet}
            sizes={wide ? '(min-width: 1700px) 20vw, (min-width: 1100px) 25vw, (min-width: 800px) 33vw, 50vw' : '(min-width: 1700px) 12vw, (min-width: 1100px) 16vw, (min-width: 800px) 20vw, 30vw'}
            alt=""
            loading="lazy"
            decoding="async"
          />
        ) : (
          // The title on the placeholder is drawn by CSS (attr): text here would repeat the title in the visible
          // label of the link and break label-in-name.
          <span className={styles.placeholder} data-text={heading} aria-hidden="true" />
        )}
        {logo && <TitleLogo image={logo} className={styles.logo} sizes="12rem" lazy />}
        {wide && (
          <span className={styles.playHint} aria-hidden="true">
            <Icon name="play" size={28} />
          </span>
        )}
        {item.state?.watched && (
          <span className={styles.watched} title={t('item.watched')}>
            <Icon name="check" size={14} />
            <span className="visually-hidden">{t('item.watched')}</span>
          </span>
        )}
        {progress !== null && (
          <span className={styles.progress} aria-hidden="true">
            <span style={{ width: `${progress}%` }} />
          </span>
        )}
        {!item.available && (
          <span className={styles.unavailable} title={t('item.unavailableShort')} aria-hidden="true">
            !
          </span>
        )}
        {/* Drawn by CSS like the placeholder title, so the visible label of the link stays its two lines; the
            name says it in full (cardLabel). */}
        {item.provisional && <span className={styles.provisional} data-text={t('item.provisionalBadge')} title={t('item.provisionalShort')} aria-hidden="true" />}
      </div>
      <span className={styles.title}>{heading}</span>
      {/* The space keeps the lines apart in the visible text ("Titolo 2017", not "Titolo2017"); the flex layout
          does not render it. */}
      {sub && (
        <>
          {' '}
          <span className={styles.sub}>{sub}</span>
        </>
      )}
      {progress !== null && <span className="visually-hidden">{t('item.progress', { percent: progress })}</span>}
    </div>
  );
}

