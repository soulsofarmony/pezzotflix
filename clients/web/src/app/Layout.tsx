// App shell: header with the main navigation, search, the admin link with the "Da verificare" badge and the
// profile switch. The header lies over the top of the page (a hero shows through it) and turns solid on scroll.
import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { type ReactElement, useEffect, useState } from 'react';
import { useServerInfo } from '../api/queries.ts';
import { t } from '../i18n/t.ts';
import { Avatar } from '../ui/Avatar.tsx';
import { Icon } from '../ui/Icon.tsx';
import styles from './Layout.module.css';
import { useProfile } from './services.tsx';

const active = { className: styles.active, 'aria-current': 'page' as const };

/** True once the page is scrolled away from its top. */
function useScrolled(): boolean {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  return scrolled;
}

export function Layout(): ReactElement {
  const profile = useProfile();
  const server = useServerInfo();
  const scrolled = useScrolled();
  // "Chi guarda?" stands alone: no catalog navigation, and no "Cambia profilo" link to itself.
  const choosing = useRouterState({ select: (s) => s.location.pathname === '/profiles' });
  const needsReview = server.data?.ingest.needsReview ?? 0;
  return (
    <>
      <a className="skip-link" href="#main">
        {t('app.skipToContent')}
      </a>
      <header className={`${styles.header} ${scrolled ? styles.solid : ''}`}>
        <Link to="/" className={styles.brand}>
          {t('app.name')}
        </Link>
        {profile && !choosing ? (
          <nav aria-label={t('nav.main')} className={styles.nav}>
            <Link to="/" activeOptions={{ exact: true, includeSearch: false }} activeProps={active}>
              {t('nav.home')}
            </Link>
            <Link to="/browse" search={{ kind: 'movie', category: 'film' }} activeOptions={{ includeSearch: true }} activeProps={active}>
              {t('nav.movies')}
            </Link>
            <Link to="/browse" search={{ kind: 'series' }} activeOptions={{ includeSearch: true }} activeProps={active}>
              {t('nav.series')}
            </Link>
            <Link to="/browse" search={{ category: 'documentary' }} activeOptions={{ includeSearch: true }} activeProps={active}>
              {t('nav.documentaries')}
            </Link>
            <Link to="/browse" search={{ inWatchlist: true }} activeOptions={{ includeSearch: true }} activeProps={active}>
              {t('nav.watchlist')}
            </Link>
          </nav>
        ) : (
          <span className={styles.spacer} />
        )}
        <div className={styles.tools}>
          {profile && !choosing && (
            <Link to="/search" className={styles.iconLink} activeProps={active} title={t('nav.search')}>
              <Icon name="search" />
              <span className="visually-hidden">{t('nav.search')}</span>
            </Link>
          )}
          <Link to="/admin/cases" className={styles.iconLink} activeProps={active} title={t('admin.title')}>
            <Icon name="settings" />
            <span className="visually-hidden">{t('nav.admin')}</span>
            {needsReview > 0 && (
              <span className={styles.badge}>
                <span aria-hidden="true">{needsReview}</span>
                <span className="visually-hidden">{t('nav.adminBadge', { count: needsReview })}</span>
              </span>
            )}
          </Link>
          {(profile || !choosing) && (
            <Link to="/profiles" className={styles.profile} title={t('nav.switchProfile')}>
              {profile ? (
                <>
                  <Avatar name={profile.name} className={styles.avatar} />
                  <span className={styles.profileName}>{profile.name}</span>
                  <span className="visually-hidden">{t('nav.switchProfile')}</span>
                </>
              ) : (
                <span>{t('nav.switchProfile')}</span>
              )}
            </Link>
          )}
        </div>
      </header>
      <main id="main" tabIndex={-1} className={styles.main}>
        <Outlet />
      </main>
      <footer className={styles.footer}>
        <span className={styles.footerBrand}>{t('app.name')}</span>
        <Link to="/about">{t('nav.about')}</Link>
      </footer>
    </>
  );
}
