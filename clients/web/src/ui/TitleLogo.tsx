// The title artwork of a work (a transparent "logo" image), shown over dark artwork in place of the plain title.
import { type ReactElement, useState } from 'react';
import type { PickedImage } from './images.ts';
import styles from './TitleLogo.module.css';

/**
 * Mean relative luminance (0–1, WCAG) under which a logo counts as dark: on the darkened artwork it is drawn over
 * (luminance around 0.03) it would have a contrast under about 2.2:1. A saturated red stays above it, a navy blue
 * or a black logo does not.
 */
const DARK_LUMINANCE = 0.13;
/**
 * Share of opaque pixels from which an image is a picture with its own background, not title artwork: over the
 * backdrop it would be a box (and a white one, if dark). Real logos are far below it.
 */
const OPAQUE_SHARE = 0.97;
const SAMPLE_WIDTH = 48;

type LogoTone = 'light' | 'dark' | 'boxed';

/** sRGB channel (0–255) to linear light. */
const linear = (channel: number): number => {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/**
 * How the image can be drawn over dark artwork: as it is, in white (its opaque pixels are dark on average), or
 * not at all (it has no transparency). The images come from the same origin (GetImage), so the canvas can be
 * read; anything that prevents the measure (no canvas, a tainted image) means "as it is".
 */
export function logoTone(img: HTMLImageElement): LogoTone {
  try {
    if (!img.naturalWidth || !img.naturalHeight) return 'light';
    const w = SAMPLE_WIDTH;
    const h = Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * w));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return 'light';
    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    let luminance = 0;
    let weight = 0;
    let opaque = 0;
    for (let i = 0; i < data.length; i += 4) {
      const alpha = (data[i + 3] ?? 0) / 255;
      if (alpha < 0.25) continue;
      opaque++;
      luminance += (0.2126 * linear(data[i] ?? 0) + 0.7152 * linear(data[i + 1] ?? 0) + 0.0722 * linear(data[i + 2] ?? 0)) * alpha;
      weight += alpha;
    }
    if (opaque / (w * h) >= OPAQUE_SHARE) return 'boxed';
    return weight > 0 && luminance / weight < DARK_LUMINANCE ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/**
 * The image is decoration for assistive technology and for text extraction: the title is written next to it,
 * visibly or as visually hidden text. A dark logo is drawn in white: the artwork under it is always darkened.
 * onUnusable: the image did not load, or it is not title artwork (no transparency); it is then not shown.
 * lazy: for the many logos of a row of cards.
 */
export function TitleLogo({ image, className, sizes, lazy = false, onUnusable }: { image: PickedImage; className?: string; sizes?: string; lazy?: boolean; onUnusable?: () => void }): ReactElement {
  // Keyed by the image, so the measure of one logo never applies to the next.
  const [measured, setMeasured] = useState<{ src: string; tone: LogoTone } | null>(null);
  const tone = measured?.src === image.src ? measured.tone : 'light';
  return (
    <img
      className={`${styles.logo} ${tone === 'dark' ? styles.dark : ''} ${className ?? ''}`}
      src={image.src}
      srcSet={image.srcSet}
      sizes={sizes}
      alt=""
      hidden={tone === 'boxed'}
      loading={lazy ? 'lazy' : undefined}
      decoding="async"
      onLoad={(e) => {
        const next = logoTone(e.currentTarget);
        setMeasured({ src: image.src, tone: next });
        if (next === 'boxed') onUnusable?.();
      }}
      onError={onUnusable}
    />
  );
}

/**
 * The content of a title heading over artwork: the title artwork when the work has one, else the plain title.
 * With the artwork the title stays in the heading as visually hidden text, for the heading's name and for whoever
 * reads the text; if the image cannot be used (it fails to load, or has no transparency) the text shows again.
 */
export function ArtTitle({ title, logo, logoClassName, sizes }: { title: string; logo: PickedImage | null; logoClassName?: string; sizes?: string }): ReactElement {
  const [failed, setFailed] = useState<string | null>(null);
  const shown = logo !== null && failed !== logo.src;
  return (
    <>
      {shown && <TitleLogo image={logo} className={logoClassName} sizes={sizes} onUnusable={() => setFailed(logo.src)} />}
      <span className={shown ? 'visually-hidden' : undefined}>{title}</span>
    </>
  );
}
