// One small line-icon set, 20 px grid, drawn with currentColor.
const paths = {
  open: 'M3 15.5V5.5A1.5 1.5 0 0 1 4.5 4h3l2 2h6A1.5 1.5 0 0 1 17 7.5v8a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 15.5Z',
  undo: 'M4 8h8a4 4 0 0 1 0 8H8M4 8l3.5-3.5M4 8l3.5 3.5',
  redo: 'M16 8H8a4 4 0 0 0 0 8h4M16 8l-3.5-3.5M16 8l-3.5 3.5',
  compare: 'M10 3v14M4 5h4v10H4zM12 5h4v10h-4z',
  guides: 'M10 2.5V6M10 14v3.5M2.5 10H6M14 10h3.5M14 10a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  more: 'M4.5 10h.01M10 10h.01M15.5 10h.01',
  export: 'M10 3v9M6.5 8.5 10 12l3.5-3.5M4 14v1.5A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5V14',
  plus: 'M10 4.5v11M4.5 10h11',
  minus: 'M4.5 10h11',
  reset: 'M4.5 10a5.5 5.5 0 1 0 1.8-4.1M4.5 3.5v3h3',
  trash: 'M4 6h12M8 6V4h4v2M6 6l.7 10h6.6L14 6',
} as const;
export type IconName = keyof typeof paths;
export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
      <path d={paths[name]} strokeWidth={name === 'more' ? 2.6 : 1.6} />
    </svg>
  );
}
