/** Paths, in a 24 x 24 square. An icon made of named parts can move them one by one: see motion/acts.ts and chrome.css. */
const PATHS = {
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'm15 14 5-5-5-5m5 5H10a6 6 0 0 0 0 12h3',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  fit: { tl: 'M4 9V4h5', tr: 'M20 9V4h-5', bl: 'M4 15v5h5', br: 'M20 15v5h-5' },
  rotate: 'M20 11a8 8 0 1 0-2.3 6.2M20 4v7h-7',
  mirror: 'M12 3v18M8 7l-5 10h5zM16 7l5 10h-5z',
  copy: { front: 'M9 9h11v11H9z', behind: 'M5 15H4V4h11v1' },
  trash: { lid: 'M4 7h16M9 7V4h6v3', bin: 'M6 7l1 13h10l1-13' },
  down: 'm6 9 6 6 6-6',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zm5-2 4 4',
  help: 'M9.2 9a3 3 0 1 1 4 2.8c-.8.4-1.2 1-1.2 2.2M12 17.5v.1',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  close: 'M6 6l12 12M18 6 6 18',
  open: 'M3 19V5h6l2 3h9v3M3 19l3-8h16l-3 8z',
  export: { arrow: 'M12 15V4m-4 4 4-4 4 4', tray: 'M5 12v8h14v-8' },
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9v.1',
  alert: 'M12 4 2.5 20h19zM12 10v4.5M12 17.3v.1',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  layers: { top: 'm12 4 9 5-9 5-9-5z', under: 'M3 14l9 5 9-5' },
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  eyeOff: 'M4 4l16 16M9.8 5.8a9 9 0 0 1 2.2-.3c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.9 3.6M6.4 7.4A16.5 16.5 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4.4-1.2M9.9 9.9a3 3 0 0 0 4.2 4.2',
  pencil: 'm4 20 1-4L16.5 4.5l3 3L8 19zM14 7l3 3',
  chevron: 'm9 6 6 6-6 6',
  bundle: 'M3 6c8 0 8 3 18 3M3 12h18M3 18c8 0 8-3 18-3',
  ungroup: 'M9 7H6.5a5 5 0 0 0 0 10H9M15 7h2.5a5 5 0 0 1 0 10H15M12 4v3M12 17v3',
  symbol: 'M2 12h5m10 0h5M7 8h10v8H7z',
  breadboard: 'M3 5h18v14H3zM3 12h18M7 8.5v.1M12 8.5v.1M17 8.5v.1M7 15.5v.1M12 15.5v.1M17 15.5v.1',
  wire: 'M4 6h8v12h8',
  // Four corners each, so that one can become the other.
  play: 'M7 4.5L19 12L19 12L7 19.5Z',
  stop: 'M6 6L18 6L18 18L6 18Z',
  sun: 'M12 16.2a4.2 4.2 0 1 0 0-8.4 4.2 4.2 0 0 0 0 8.4zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4',
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z',
} as const satisfies Record<string, string | Readonly<Record<string, string>>>

export type IconName = keyof typeof PATHS

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const paths: string | Readonly<Record<string, string>> = PATHS[name]
  return (
    <svg className="icon" data-icon={name} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {typeof paths === 'string' ? <path d={paths} /> : Object.entries(paths).map(([part, d]) => <path key={part} className={part} d={d} />)}
    </svg>
  )
}
