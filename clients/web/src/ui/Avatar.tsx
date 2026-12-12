// A profile's avatar: a coloured tile with the initial of the name (no uploaded pictures in the MVP).
import type { ReactElement } from 'react';
import styles from './Avatar.module.css';
import { placeholderHue } from './images.ts';

/**
 * The initial is drawn by CSS (attr): as text it would be part of the visible label of the control around it
 * ("S Simone"), which then no longer matches its accessible name (WCAG 2.5.3, axe label-content-name-mismatch).
 * The size follows the font size of the element (className).
 */
export function Avatar({ name, className }: { name: string; className?: string }): ReactElement {
  return (
    <span
      className={`${styles.avatar} ${className ?? ''}`}
      style={{ ['--hue' as string]: placeholderHue(name) }}
      data-initial={name.trim().charAt(0).toLocaleUpperCase('it-IT')}
      aria-hidden="true"
    />
  );
}
