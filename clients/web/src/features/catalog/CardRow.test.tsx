import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderApp } from '../../test/renderApp.tsx';

const variants = (key: string) => Object.fromEntries([160, 320, 640].map((w) => [String(w), `/video/media/images/${key}?w=${w}`]));
const item = (id: string, title: string) => ({ id, kind: 'movie', title, year: 2020, badges: [], available: true, images: [{ type: 'poster', url: `/video/media/images/k-${id}`, variants: variants(`k-${id}`) }] });

const HOME = {
  rows: [
    { id: 'movies', title: 'Film', items: [item('a', 'Alien'), item('b', 'Blade Runner'), item('c', 'Contact')], nextCursor: 'x', query: { kind: 'movie', category: 'film' } },
    { id: 'series', title: 'Serie', items: [item('d', 'Dark')], nextCursor: null },
  ],
};

const profile = { id: 'p1', name: 'Simone', token: 't' };

describe('Home rows', () => {
  it('one tab stop per row; arrows, Home and End move inside it', async () => {
    const app = renderApp('/', { 'GET /video/api/v1/home': () => HOME }, { profile });
    const row = (await screen.findByRole('heading', { name: 'Film' })).closest('section');
    if (!row) throw new Error('row');
    const links = within(row).getAllByRole('link', { name: /Alien|Blade Runner|Contact/ });
    expect(links.map((l) => l.tabIndex)).toEqual([0, -1, -1]);

    links[0]?.focus();
    await app.user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(links[1]);
    expect(links.map((l) => l.tabIndex)).toEqual([-1, 0, -1]);
    await app.user.keyboard('{End}');
    expect(document.activeElement).toBe(links[2]);
    await app.user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(links[2]);
    await app.user.keyboard('{Home}');
    expect(document.activeElement).toBe(links[0]);
  });

  it('next up comes after Continue watching; an episode card names its series', async () => {
    const ep = (id: string, title: string, season: number, episode: number) => ({ ...item(id, title), kind: 'episode', year: null, seasonNumber: season, episodeNumber: episode, seriesTitle: 'Dark' });
    const home = {
      rows: [
        { id: 'continue_watching', title: 'Continua a guardare', items: [ep('e2', 'Bugie', 1, 2)], nextCursor: null, query: { continueWatching: 'true', sort: 'last_played', order: 'desc' } },
        { id: 'next_up', title: 'Prossimi episodi', items: [ep('e3', 'Passato e presente', 1, 3)], nextCursor: null },
      ],
    };
    renderApp('/', { 'GET /video/api/v1/home': () => home }, { profile });
    const row = (await screen.findByRole('heading', { name: 'Prossimi episodi' })).closest('section');
    if (!row) throw new Error('row');
    expect(screen.getAllByRole('heading', { level: 2 }).map((x) => x.textContent)).toEqual(['Continua a guardare', 'Prossimi episodi']);
    const link = within(row).getByRole('link', { name: 'Dark · S1E3 · Passato e presente' });
    expect(within(link).getByText('Dark')).toBeTruthy();
    expect(within(link).getByText('S1E3 · Passato e presente')).toBeTruthy();
    expect(within(row).queryByRole('link', { name: /Vedi tutti/ })).toBeNull();
  });

  it('a card link is named by its visible lines (label in name); a placeholder draws its title with CSS', async () => {
    const noImage = { ...item('n', 'Nosferatu'), images: [] };
    renderApp('/', { 'GET /video/api/v1/home': () => ({ rows: [{ id: 'movies', title: 'Film', items: [noImage], nextCursor: null }] }) }, { profile });
    const link = await screen.findByRole('link', { name: 'Nosferatu · 2020' });
    // The title is text once (the placeholder holds it in an attribute), and the lines are apart: the visible label
    // is "Nosferatu 2020", inside the name.
    expect(link.textContent).toBe('Nosferatu 2020');
    expect(link.querySelector('[data-text]')?.getAttribute('data-text')).toBe('Nosferatu');
  });

  it('after the visible lines, the name says what the card only draws: watched, progress, unavailable', async () => {
    const state = (watched: boolean, progressPercent: number) => ({ watched, progressPercent, inWatchlist: false });
    const items = [
      { ...item('w', 'Wall-E'), state: state(true, 0) },
      { ...item('s', 'Solaris'), state: state(false, 42.4) },
      { ...item('g', 'Gattaca'), available: false },
      { ...item('f', 'Fargo'), state: state(true, 100) },
      { ...item('t', 'Tenet'), state: state(false, 0.2) },
    ];
    renderApp('/', { 'GET /video/api/v1/home': () => ({ rows: [{ id: 'movies', title: 'Film', items, nextCursor: null }] }) }, { profile });
    expect(await screen.findByRole('link', { name: 'Wall-E · 2020 · Visto' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Solaris · 2020 · Visto al 42%' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Gattaca · 2020 · Non disponibile' })).toBeTruthy();
    // A finished item shows no progress bar, so its name has no percentage either.
    expect(screen.getByRole('link', { name: 'Fargo · 2020 · Visto' })).toBeTruthy();
    // A few seconds of a film are not a progress worth a bar.
    expect(screen.getByRole('link', { name: 'Tenet · 2020' })).toBeTruthy();
    // Label in name: the visible lines still lead the name.
    for (const name of ['Wall-E', 'Solaris', 'Gattaca']) expect(screen.getByRole('link', { name: new RegExp(`^${name}`) }).getAttribute('aria-label')).toMatch(new RegExp(`^${name} · 2020 · `));
  });

  it('an item waiting for its identification says so in its name, after what the card draws', async () => {
    const items = [
      { ...item('p', 'Dune'), provisional: true },
      { ...item('q', 'Arrival'), provisional: true, available: false },
      { ...item('r', 'Contact'), provisional: false },
    ];
    renderApp('/', { 'GET /video/api/v1/home': () => ({ rows: [{ id: 'recently_added', title: 'Aggiunti di recente', items, nextCursor: null }] }) }, { profile });
    expect(await screen.findByRole('link', { name: 'Dune · 2020 · In attesa di identificazione' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Arrival · 2020 · Non disponibile · In attesa di identificazione' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Contact · 2020' })).toBeTruthy();
    // The card draws a small "In attesa" badge (CSS, from data-text): the visible lines of the link are the same.
    const dune = screen.getByRole('link', { name: /^Dune/ });
    expect(dune.textContent).toBe('Dune 2020');
    expect(dune.querySelector('[data-text]')?.getAttribute('data-text')).toBe('In attesa');
    expect(screen.getByRole('link', { name: /^Contact/ }).querySelector('[data-text="In attesa"]')).toBeNull();
  });

  it('"Vedi tutti" reproduces the row query in Browse; images use the w variants', async () => {
    renderApp('/', { 'GET /video/api/v1/home': () => HOME }, { profile });
    const seeAll = await screen.findByRole('link', { name: /Vedi tutti/ });
    expect(seeAll.getAttribute('href')).toBe('/browse?kind=movie&category=film');
    const img = document.querySelector('img');
    expect(img?.getAttribute('src')).toBe('/video/media/images/k-a?w=320');
    expect(img?.getAttribute('srcset')).toMatch(/w=160 160w/);
  });
});

describe('Home rows: wide cards', () => {
  it('a backdrop card carries the title artwork; a poster used as a fallback does not', async () => {
    const art = (type: string, key: string) => ({ type, url: `/video/media/images/${key}`, variants: variants(key) });
    const items = [
      { ...item('a', 'Alien'), images: [art('backdrop', 'b-a'), art('logo', 'l-a')] },
      { ...item('b', 'Blade Runner'), images: [art('poster', 'p-b'), art('logo', 'l-b')] },
    ];
    renderApp('/', { 'GET /video/api/v1/home': () => ({ rows: [{ id: 'continue_watching', title: 'Continua a guardare', items, nextCursor: null }] }) }, { profile });
    const alien = await screen.findByRole('link', { name: 'Alien · 2020' });
    expect([...alien.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual(['/video/media/images/b-a?w=640', '/video/media/images/l-a?w=320']);
    // The artwork is decoration here: the title is written under the card.
    expect(alien.textContent).toBe('Alien 2020');
    const blade = screen.getByRole('link', { name: 'Blade Runner · 2020' });
    expect([...blade.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual(['/video/media/images/p-b?w=640']);
  });
});

describe('row paging', () => {
  // jsdom lays nothing out: the sizes of the row and the observer of its size are stood in for.
  let scrollWidth = 0;
  const scrollBy = vi.fn();

  beforeEach(() => {
    scrollWidth = 0;
    scrollBy.mockClear();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private readonly report: () => void;
        constructor(report: () => void) {
          this.report = report;
        }
        observe(): void {
          this.report();
        }
        disconnect(): void {}
      },
    );
    Object.defineProperty(HTMLUListElement.prototype, 'scrollWidth', { configurable: true, get: () => scrollWidth });
    Object.defineProperty(HTMLUListElement.prototype, 'clientWidth', { configurable: true, get: () => 1000 });
    Object.defineProperty(HTMLUListElement.prototype, 'scrollBy', { configurable: true, value: scrollBy });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const key of ['scrollWidth', 'clientWidth', 'scrollBy']) Reflect.deleteProperty(HTMLUListElement.prototype, key);
  });

  const filmRow = async () => {
    const row = (await screen.findByRole('heading', { name: 'Film' })).closest('section');
    if (!row) throw new Error('row');
    return row;
  };

  it('a row with more cards than fit is paged by a button on the side that has more; the buttons are not tab stops', async () => {
    scrollWidth = 3000;
    const app = renderApp('/', { 'GET /video/api/v1/home': () => HOME }, { profile });
    const row = await filmRow();
    const next = await within(row).findByRole('button', { name: 'Scorri avanti: Film' });
    expect(next.tabIndex).toBe(-1);
    expect(within(row).queryByRole('button', { name: 'Scorri indietro: Film' })).toBeNull();
    await app.user.click(next);
    const left = () => (scrollBy.mock.lastCall?.[0] as { left: number }).left;
    // About one row of cards forward (the exact amount depends on the gutters, which jsdom does not lay out).
    expect(left()).toBeGreaterThan(500);
    expect(left()).toBeLessThanOrEqual(1000);

    // Scrolled to the end: only the way back is left.
    const list = within(row).getByRole('list');
    Object.defineProperty(list, 'scrollLeft', { configurable: true, value: 2000 });
    fireEvent.scroll(list);
    const prev = await within(row).findByRole('button', { name: 'Scorri indietro: Film' });
    expect(within(row).queryByRole('button', { name: 'Scorri avanti: Film' })).toBeNull();
    await app.user.click(prev);
    expect(left()).toBeLessThan(-500);
  });

  it('a row that fits has no buttons, until a refresh brings more cards than fit', async () => {
    let items = [item('a', 'Alien')];
    scrollWidth = 1000;
    const app = renderApp('/', { 'GET /video/api/v1/home': () => ({ rows: [{ id: 'movies', title: 'Film', items, nextCursor: null }] }) }, { profile });
    const row = await filmRow();
    expect(within(row).queryByRole('button')).toBeNull();

    // The row keeps its size; only what there is to scroll grows.
    items = [item('a', 'Alien'), item('b', 'Blade Runner'), item('c', 'Contact')];
    scrollWidth = 3000;
    await act(() => app.services.queryClient.invalidateQueries());
    await waitFor(() => expect(within(row).getAllByRole('listitem')).toHaveLength(3));
    expect(await within(row).findByRole('button', { name: 'Scorri avanti: Film' })).toBeTruthy();
  });
});
