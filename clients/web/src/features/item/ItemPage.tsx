// Item detail (doc 03 §3.4): movie, documentary, series → seasons → episodes, season, episode, extra. Never
// assumes a movie: what is shown follows the kind and what the item has (versions, children, extras).
import { Link, useNavigate } from '@tanstack/react-router';
import { Fragment, type ReactElement, useEffect, useId, useState } from 'react';
import { ApiError } from '../../api/problem.ts';
import { useChildren, useItem, useNextUp, useWatchState } from '../../api/queries.ts';
import type { ItemDetail, ItemSummary, MediaVersion } from '../../api/types.ts';
import { useRemoval } from '../../app/services.tsx';
import { formatBytes, formatClock, formatDuration } from '../../i18n/format.ts';
import { t, tMaybe } from '../../i18n/t.ts';
import { Icon, type IconName } from '../../ui/Icon.tsx';
import { itemSubtitle } from '../../ui/ItemCard.tsx';
import { pickImage } from '../../ui/images.ts';
import { ArtTitle } from '../../ui/TitleLogo.tsx';
import { errorMessage } from '../../ui/errors.ts';
import { ErrorView, Loading, QueryFallback } from '../../ui/Status.tsx';
import { trackLabel } from '../../ui/tracks.ts';
import { CardRow } from '../catalog/CardRow.tsx';
import styles from './item.module.css';

export function ItemPage({ itemId }: { itemId: string }): ReactElement {
  const navigate = useNavigate();
  // Removed from the library while the app is open: the item that took its place, or the usual not-found.
  const removal = useRemoval(itemId);
  const item = useItem(itemId, removal === undefined);
  useEffect(() => {
    if (removal) void navigate({ to: '/item/$itemId', params: { itemId: removal }, replace: true });
  }, [removal, navigate]);
  if (removal !== undefined) {
    return <div className="page">{removal === null ? <ErrorView error={new ApiError({ status: 404, code: 'NOT_FOUND' })} /> : <Loading />}</div>;
  }
  // A cached item stays on screen when a background refetch fails.
  if (!item.data) {
    return (
      <div className="page">
        <QueryFallback query={item} />
      </div>
    );
  }
  return <Detail key={item.data.id} item={item.data} />;
}

function kindLabel(item: ItemSummary): string {
  if (item.category === 'documentary') return t('kind.documentary');
  switch (item.kind) {
    case 'movie':
    case 'series':
    case 'season':
    case 'episode':
    case 'extra':
      return t(`kind.${item.kind}`);
    default:
      return item.kind;
  }
}

/** How many cast names the summary next to the overview shows; the full list is in "Cast e troupe". */
const CAST_SUMMARY = 6;

function Detail({ item }: { item: ItemDetail }): ReactElement {
  const backdrop = pickImage(item.images, ['backdrop', 'still'], 1920);
  const poster = pickImage(item.images, ['poster'], 640);
  // The title artwork is made to go over a backdrop; without one the plain title reads better.
  const logo = backdrop ? pickImage(item.images, ['logo'], 640) : null;
  const playable = item.versions.length > 0;
  const hasChildren = item.kind === 'series' || item.kind === 'season';
  const [fileId, setFileId] = useState<string | null>(item.versions.find((v) => v.available)?.fileId ?? item.versions[0]?.fileId ?? null);
  const duration = item.durationMs ?? item.versions[0]?.durationMs ?? null;
  const meta = [kindLabel(item), itemSubtitle(item), duration ? formatDuration(duration) : null].filter(Boolean);
  const names = (role: string) => item.credits.filter((c) => c.role === role).map((c) => c.name);
  const facts: [label: string, value: string][] = [];
  const directors = names('director');
  const creators = names('creator');
  const cast = names('actor');
  if (directors.length > 0) facts.push([t('item.fact.direction'), directors.join(', ')]);
  if (creators.length > 0) facts.push([t('item.fact.creators'), creators.join(', ')]);
  if (cast.length > 0) facts.push([t('item.fact.cast'), cast.slice(0, CAST_SUMMARY).join(', ') + (cast.length > CAST_SUMMARY ? '…' : '')]);
  if (item.genres.length > 0) facts.push([t('item.genres'), item.genres.join(', ')]);
  if (item.originalTitle && item.originalTitle !== item.title) facts.push([t('item.fact.originalTitle'), item.originalTitle]);
  if (item.editionLabel) facts.push([t('item.fact.edition'), item.editionLabel]);

  return (
    <article className={styles.detail}>
      <div className={`${styles.hero} ${backdrop ? '' : styles.heroPlain}`}>
        {backdrop ? (
          <img className={styles.backdrop} src={backdrop.src} srcSet={backdrop.srcSet} sizes="100vw" alt="" />
        ) : (
          // Without a backdrop the poster, out of focus, gives the page its colours.
          poster && <img className={styles.backdropBlur} src={poster.src} alt="" />
        )}
        <div className={styles.scrim} />
        <div className={styles.heroContent}>
          {!backdrop && poster && <img className={styles.poster} src={poster.src} srcSet={poster.srcSet} sizes="16rem" alt="" />}
          <div className={styles.heading}>
            {item.parent && (
              <Link to="/item/$itemId" params={{ itemId: item.parent.id }} className={styles.parent}>
                {t('item.partOf', { title: item.parent.title })}
              </Link>
            )}
            <h1 className={styles.title}>
              <ArtTitle title={item.title} logo={logo} logoClassName={styles.logo} sizes="(max-width: 720px) 70vw, 34rem" />
            </h1>
            <div className={styles.metaRow}>
              <p className={styles.meta}>{meta.join(' · ')}</p>
              {item.badges.length > 0 && (
                <ul className={styles.badges}>
                  {item.badges.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              )}
            </div>
            {!item.available && (
              <p className={styles.warning} role="note">
                <Icon name="warning" size={18} /> {t('item.unavailable')}
              </p>
            )}
            {item.provisional && (
              <p className={styles.note} role="note">
                {t('item.provisional')}
              </p>
            )}
            <Actions item={item} playable={playable} fileId={fileId} />
          </div>
        </div>
      </div>

      <div className={styles.body}>
        <div className={styles.about}>
          <section aria-labelledby="overview" className={styles.overviewSection}>
            <h2 id="overview" className="visually-hidden">
              {t('item.overview')}
            </h2>
            <p className={styles.overview}>{item.overview || t('item.noOverview')}</p>
          </section>
          {facts.length > 0 && (
            <dl className={styles.facts}>
              {facts.map(([label, value]) => (
                <div key={label}>
                  <dt>{label}:</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>

        {hasChildren && <Children item={item} />}

        {item.versions.length > 0 && <Versions versions={item.versions} fileId={fileId} onSelect={setFileId} />}

        {item.credits.length > 0 && (
          <section aria-labelledby="credits">
            <h2 id="credits" className={styles.sectionTitle}>
              {t('item.credits')}
            </h2>
            <ul className={styles.credits}>
              {item.credits.slice(0, 30).map((c, i) => (
                <li key={`${c.name}-${c.role}-${i}`}>
                  <span className={styles.creditName}>{c.name}</span>
                  <span className={styles.creditRole}>{c.character ? t('item.as', { character: c.character }) : tMaybe(`item.role.${c.role}`, c.role)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {item.attributions && item.attributions.length > 0 && <p className={styles.sources}>{t('item.sources', { sources: item.attributions.join(' · ') })}</p>}
      </div>

      {item.extras.length > 0 && <CardRow headingId="extras" title={t('item.extras')} items={item.extras} wide />}
    </article>
  );
}

function Actions({ item, playable, fileId }: { item: ItemDetail; playable: boolean; fileId: string | null }): ReactElement {
  const watch = useWatchState(item.id);
  const navigate = useNavigate();
  const nextUp = useNextUp(item.id, item.kind === 'series');
  const state = item.state;
  const resume = state?.resumePositionMs ?? null;
  const play = (target: string, from: number | undefined, file: string | null) =>
    void navigate({ to: '/watch/$itemId', params: { itemId: target }, search: { ...(file ? { fileId: file } : {}), ...(from !== undefined ? { t: from } : {}) } });
  const next = nextUp.data?.item ?? null;
  const mutations = Object.values(watch);
  const busy = mutations.some((m) => m.isPending);
  const failed = mutations.find((m) => m.isError)?.error ?? null;
  // One error at a time: the alert is about the last action.
  const run = (m: (typeof mutations)[number]) => {
    for (const other of mutations) if (other !== m) other.reset();
    m.mutate();
  };
  // Doc 01: the watchlist holds films, series and extras; a season or an episode is reached through its series.
  const listable = item.kind !== 'season' && item.kind !== 'episode';

  const resuming = playable && resume !== null && resume > 0;
  const inList = state?.inWatchlist ?? false;
  const watched = state?.watched ?? false;

  return (
    <div className={styles.actions}>
      {playable && (
        <button type="button" className="btn btn-light btn-lg" onClick={() => play(item.id, undefined, fileId)} disabled={!item.available}>
          <Icon name="play" size={28} /> {resuming ? t('item.resume', { time: formatClock(resume) }) : t('item.play')}
        </button>
      )}
      {next && (
        <button type="button" className="btn btn-light btn-lg" onClick={() => play(next.id, undefined, null)} disabled={!next.available}>
          <Icon name="play" size={28} />
          {next.seasonNumber != null && next.episodeNumber != null ? t('item.playEpisode', { season: next.seasonNumber, episode: next.episodeNumber }) : t('item.nextUp')}
        </button>
      )}
      {resuming && (
        <button type="button" className="btn btn-lg" onClick={() => play(item.id, 0, fileId)} disabled={!item.available}>
          <Icon name="restart" size={24} /> {t('item.fromStart')}
        </button>
      )}
      {/* Round buttons: the icon is the visible part, the label is the accessible name and the tooltip. */}
      {listable && (
        <RoundButton label={inList ? t('item.watchlistRemove') : t('item.watchlistAdd')} icon={inList ? 'check' : 'plus'} pressed={inList} disabled={busy} onClick={() => run(inList ? watch.removeFromWatchlist : watch.addToWatchlist)} />
      )}
      <RoundButton label={watched ? t('item.markUnwatched') : t('item.markWatched')} icon="eye" pressed={watched} filled disabled={busy} onClick={() => run(watched ? watch.markUnwatched : watch.markWatched)} />
      {resuming && (
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => run(watch.clearProgress)}>
          {t('item.clearProgress')}
        </button>
      )}
      {failed && (
        <p role="alert" className={styles.actionError}>
          {errorMessage(failed)}
        </p>
      )}
    </div>
  );
}

/** filled: the pressed state fills the button (a state that is on), instead of only changing its icon. */
function RoundButton({ label, icon, pressed, filled = false, disabled, onClick }: { label: string; icon: IconName; pressed: boolean; filled?: boolean; disabled: boolean; onClick: () => void }): ReactElement {
  return (
    <button type="button" className={`${styles.round} ${filled && pressed ? styles.roundOn : ''}`} aria-pressed={pressed} disabled={disabled} onClick={onClick} data-tip={label}>
      <Icon name={icon} size={24} />
      <span className="visually-hidden">{label}</span>
    </button>
  );
}

function Children({ item }: { item: ItemDetail }): ReactElement {
  const children = useChildren(item.id);
  const list = children.data?.pages.flatMap((p) => p.items) ?? (item.children.length ? item.children : []);
  const isSeries = item.kind === 'series';
  const headingId = useId();
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className={styles.sectionTitle}>
        {isSeries ? t('item.seasons') : t('item.episodes')}
      </h2>
      {!children.data && list.length === 0 && <QueryFallback query={children} />}
      <ol className={isSeries ? styles.seasons : styles.episodes}>
        {list.map((c) => (
          <li key={c.id}>
            <Link to="/item/$itemId" params={{ itemId: c.id }} className={styles.childLink}>
              <ChildArt item={c} season={isSeries} />
              <span className={styles.childTitle}>
                {isSeries
                  ? c.seasonNumber === 0
                    ? t('item.specials')
                    : c.seasonNumber != null
                      ? t('item.season', { number: c.seasonNumber })
                      : c.title
                  : `${c.episodeNumber != null ? `${c.episodeNumber}. ` : ''}${c.title}`}
              </span>
              <span className={styles.childMeta}>
                {[c.durationMs ? formatDuration(c.durationMs) : null, c.state?.watched ? t('item.watched') : null, c.state && c.state.progressPercent > 0 && c.state.progressPercent < 100 ? t('item.progress', { percent: Math.round(c.state.progressPercent) }) : null]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </Link>
          </li>
        ))}
      </ol>
      {children.hasNextPage && (
        <button type="button" className="btn" onClick={() => void children.fetchNextPage()}>
          {t('app.loadMore')}
        </button>
      )}
    </section>
  );
}

/** A season's poster or an episode's still, when the child has one. */
function ChildArt({ item, season }: { item: ItemSummary; season: boolean }): ReactElement | null {
  const art = pickImage(item.images, season ? ['poster'] : ['still', 'thumbnail', 'backdrop'], 320);
  if (!art) return null;
  return <img className={season ? styles.childPoster : styles.childStill} src={art.src} srcSet={art.srcSet} sizes="12rem" alt="" loading="lazy" decoding="async" />;
}

function Versions({ versions, fileId, onSelect }: { versions: MediaVersion[]; fileId: string | null; onSelect: (id: string) => void }): ReactElement {
  const name = useId();
  return (
    <section aria-labelledby={`${name}-title`}>
      <h2 id={`${name}-title`} className={styles.sectionTitle}>
        {t('item.versions')}
      </h2>
      <fieldset className={styles.versions}>
        <legend className="visually-hidden">{t('item.chooseVersion')}</legend>
        {versions.map((v) => {
          const audio = v.tracks.filter((tr) => tr.type === 'audio');
          const subs = v.tracks.filter((tr) => tr.type === 'subtitle');
          return (
            <label key={v.fileId} className={`${styles.version} ${fileId === v.fileId ? styles.versionSelected : ''}`}>
              {versions.length > 1 && <input type="radio" name={name} value={v.fileId} checked={fileId === v.fileId} onChange={() => onSelect(v.fileId)} disabled={!v.available} />}
              <span className={styles.versionBody}>
                <span className={styles.versionLabel}>
                  {v.label}
                  {v.sizeBytes ? <span className="muted"> · {formatBytes(v.sizeBytes)}</span> : null}
                </span>
                {!v.available && <span className={styles.warning}>{t('item.unavailable')}</span>}
                <TrackList label={t('item.audioTracks')} tracks={audio} />
                <TrackList label={t('item.subtitleTracks')} tracks={subs} />
              </span>
            </label>
          );
        })}
      </fieldset>
    </section>
  );
}

function TrackList({ label, tracks }: { label: string; tracks: MediaVersion['tracks'] }): ReactElement {
  return (
    <span className={styles.trackList}>
      <span className={styles.trackLabel}>{label}</span>
      {tracks.length > 0 ? (
        // The chips are told apart by their frames; the comma is for whoever reads the text.
        tracks.map((tr, i) => (
          <Fragment key={tr.id}>
            {i > 0 && <span className="visually-hidden">, </span>}
            <span className={styles.track}>{trackLabel(tr)}</span>
          </Fragment>
        ))
      ) : (
        <span className="muted">{t('item.noTracks')}</span>
      )}
    </span>
  );
}
