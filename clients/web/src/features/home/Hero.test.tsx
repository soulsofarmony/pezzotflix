import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { HomeRow } from '../../api/types.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { pickFeatured } from './Hero.tsx';

const image = (type: string, key: string) => ({ type, url: `/video/media/images/${key}`, variants: { '640': `/video/media/images/${key}?w=640`, '1920': `/video/media/images/${key}?w=1920` } });
const item = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ id, kind: 'movie', title, year: 2020, badges: [], available: true, provisional: false, images: [image('poster', `p-${id}`), image('backdrop', `b-${id}`)], ...extra });
const row = (id: string, items: unknown[]): HomeRow => ({ id, title: id, items, nextCursor: null }) as HomeRow;

const profile = { id: 'p1', name: 'Simone', token: 't' };

describe('pickFeatured', () => {
  const rows = [row('continue_watching', [item('c', 'Contact')]), row('recently_added', [item('a', 'Alien'), item('n', 'Nosferatu', { images: [] }), item('b', 'Blade Runner')])];

  it('the latest additions with a backdrop take turns, one per day', () => {
    expect(pickFeatured(rows, 0)?.id).toBe('a');
    expect(pickFeatured(rows, 1)?.id).toBe('b');
    expect(pickFeatured(rows, 2)?.id).toBe('a');
  });

  it('skips what cannot be featured: no backdrop, a missing file, an episode', () => {
    const recent = [item('x', 'X', { available: false }), item('e', 'Episodio', { kind: 'episode' }), item('n', 'Nosferatu', { images: [image('poster', 'p-n')] }), item('ok', 'Arrival')];
    for (const day of [0, 1, 2, 3]) expect(pickFeatured([row('recently_added', recent)], day)?.id).toBe('ok');
  });

  it('without a recent candidate, the first work with a backdrop in any row; none when no work has one', () => {
    expect(pickFeatured([row('recently_added', [item('n', 'Nosferatu', { images: [] })]), row('movies', [item('m', 'Metropolis')])], 5)?.id).toBe('m');
    expect(pickFeatured([row('movies', [item('n', 'Nosferatu', { images: [] })])], 5)).toBeNull();
    expect(pickFeatured([], 5)).toBeNull();
  });
});

describe('Home hero', () => {
  const home = (items: unknown[]) => ({ rows: [{ id: 'recently_added', title: 'Aggiunti di recente', items, nextCursor: null }] });
  const detail = (s: ReturnType<typeof item>) => ({ ...s, genres: [], credits: [], children: [], extras: [], versions: [], overview: 'Una trama.' });

  it('features a film with its title, overview and the two actions', async () => {
    const alien = item('a', 'Alien', { durationMs: 117 * 60_000, badges: ['4K'] });
    renderApp('/', { 'GET /video/api/v1/home': () => home([alien]), 'GET /video/api/v1/items/{itemId}': () => detail(alien) }, { profile });
    const hero = (await screen.findByRole('heading', { level: 2, name: 'Alien' })).closest('section');
    if (!hero) throw new Error('hero');
    expect(within(hero).getByText('2020 · 1 h 57 min')).toBeTruthy();
    expect(within(hero).getByText('4K')).toBeTruthy();
    expect(await within(hero).findByText('Una trama.')).toBeTruthy();
    expect(within(hero).getByRole('link', { name: 'Riproduci' }).getAttribute('href')).toBe('/watch/a');
    expect(within(hero).getByRole('link', { name: 'Altre info' }).getAttribute('href')).toBe('/item/a');
    // The row under the hero still has the card.
    expect(screen.getByRole('link', { name: 'Alien · 2020' })).toBeTruthy();
  });

  it('the title artwork stands for the title; a started film resumes; a series has no direct play', async () => {
    const started = item('a', 'Alien', { images: [image('backdrop', 'b-a'), image('logo', 'l-a')], state: { watched: false, progressPercent: 10, resumePositionMs: 125_000, inWatchlist: false } });
    const first = renderApp('/', { 'GET /video/api/v1/home': () => home([started]) }, { profile });
    const heading = await screen.findByRole('heading', { level: 2, name: 'Alien' });
    expect(heading.querySelector('img')?.getAttribute('src')).toBe('/video/media/images/l-a?w=640');
    expect(heading.textContent).toBe('Alien');
    expect(screen.getByRole('link', { name: 'Riprendi da 2:05' }).getAttribute('href')).toBe('/watch/a');
    first.unmount();

    renderApp('/', { 'GET /video/api/v1/home': () => home([item('s', 'Dark', { kind: 'series' })]) }, { profile });
    await screen.findByRole('heading', { level: 2, name: 'Dark' });
    expect(screen.queryByRole('link', { name: 'Riproduci' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Altre info' }).getAttribute('href')).toBe('/item/s');
  });

  it('no hero without a backdrop: the rows start the page', async () => {
    renderApp('/', { 'GET /video/api/v1/home': () => home([item('n', 'Nosferatu', { images: [] })]) }, { profile });
    await screen.findByRole('heading', { level: 2, name: 'Aggiunti di recente' });
    expect(screen.queryByRole('link', { name: 'Altre info' })).toBeNull();
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1);
  });
});
