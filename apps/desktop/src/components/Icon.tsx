import type { CSSProperties, ReactNode } from 'react';

export type IconName =
  | 'mic' | 'image' | 'link' | 'plus' | 'send' | 'search' | 'spark' | 'check' | 'clock'
  | 'back' | 'chev' | 'pen' | 'folder' | 'bulb' | 'book' | 'list' | 'chart' | 'calendar'
  | 'refresh' | 'more' | 'scan' | 'up' | 'play' | 'pause' | 'inbox' | 'tag' | 'settings' | 'palette' | 'lock' | 'info' | 'keyboard' | 'eye' | 'eye-off' | 'sun' | 'fragments' | 'bird' | 'file' | 'trash';

const ICON_PATHS: Record<IconName, ReactNode> = {
  mic: <g><rect x="9" y="3" width="6" height="11" rx="3"></rect><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0"></path><path d="M12 18v3"></path></g>,
  image: <g><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"></rect><circle cx="9" cy="10" r="1.6"></circle><path d="M4.5 17.5l4.5-4.5 3.5 3.5 3-3 4 4"></path></g>,
  file: <g><path d="M6 3h8l4 4v14H6V3z"></path><path d="M14 3v4h4"></path><path d="M9 12h6M9 16h6"></path></g>,
  trash: <g><path d="M4 7h16"></path><path d="M9 7V4h6v3"></path><path d="M6.5 7l1 13h9l1-13"></path><path d="M10 11v5M14 11v5"></path></g>,
  link: <g><path d="M10 14a4.2 4.2 0 0 0 6 0l3-3a4.24 4.24 0 0 0-6-6l-1.2 1.2"></path><path d="M14 10a4.2 4.2 0 0 0-6 0l-3 3a4.24 4.24 0 0 0 6 6l1.2-1.2"></path></g>,
  plus: <g><path d="M12 5v14M5 12h14"></path></g>,
  send: <g><path d="M4 12l16-7-4.5 14-3.5-5.5L4 12z"></path><path d="M12 13.5L20 5"></path></g>,
  search: <g><circle cx="11" cy="11" r="6.5"></circle><path d="M16 16l4.5 4.5"></path></g>,
  spark: <g><path d="M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2L5 10.5l5.2-1.8L12 3.5z"></path><path d="M18.5 16.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z"></path></g>,
  check: <g><path d="M5 12.5l4.5 4.5L19 7.5"></path></g>,
  clock: <g><circle cx="12" cy="12" r="8.5"></circle><path d="M12 7.5V12l3 2.5"></path></g>,
  back: <g><path d="M14.5 5.5L8 12l6.5 6.5"></path></g>,
  chev: <g><path d="M9.5 5.5L16 12l-6.5 6.5"></path></g>,
  pen: <g><path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1z"></path><path d="M14.5 6.5l3 3"></path></g>,
  folder: <g><path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7z"></path></g>,
  bulb: <g><path d="M9 18h6M10 21h4"></path><path d="M12 3a6 6 0 0 1 3.5 10.9c-.8.6-1.5 1.3-1.5 2.1h-4c0-.8-.7-1.5-1.5-2.1A6 6 0 0 1 12 3z"></path></g>,
  book: <g><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5V5.5z"></path><path d="M4 18a2.5 2.5 0 0 1 2.5-2.5H20"></path></g>,
  bird: <g><path d="M16 7h.01"></path><path d="M3.4 18H12a8 8 0 0 0 8-8V7a4 4 0 0 0-7.28-2.3L2 20"></path><path d="m20 7 2 .5-2 .5"></path><path d="M10 18v3"></path><path d="M14 17.75V21"></path><path d="M7 18a6 6 0 0 0 3.84-10.61"></path></g>,
  fragments: <g><rect x="3.8" y="4.6" width="6.2" height="5.8" rx="2" transform="rotate(-8 6.9 7.5)"></rect><ellipse cx="16.2" cy="7.2" rx="4.2" ry="2.9" transform="rotate(7 16.2 7.2)"></ellipse><circle cx="7.4" cy="16.4" r="2.9"></circle><rect x="12.4" y="12.2" width="7.4" height="6.2" rx="2.2" transform="rotate(-6 16.1 15.3)"></rect></g>,
  list: <g><path d="M8.5 6h12M8.5 12h12M8.5 18h12"></path><circle cx="4" cy="6" r="1"></circle><circle cx="4" cy="12" r="1"></circle><circle cx="4" cy="18" r="1"></circle></g>,
  chart: <g><path d="M4 20V4"></path><path d="M4 20h16"></path><path d="M8.5 16v-5M13 16V8M17.5 16v-3"></path></g>,
  calendar: <g><rect x="3.5" y="5" width="17" height="15.5" rx="2"></rect><path d="M3.5 9.5h17M8 3v4M16 3v4"></path></g>,
  refresh: <g><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"></path><path d="M19.5 3.5v3.7h-3.7"></path></g>,
  more: <g><circle cx="5" cy="12" r="1.1"></circle><circle cx="12" cy="12" r="1.1"></circle><circle cx="19" cy="12" r="1.1"></circle></g>,
  scan: <g><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"></path><path d="M4 12h16"></path></g>,
  up: <g><path d="M7 17L17 7M9 7h8v8"></path></g>,
  pause: <g><rect x="7" y="5" width="3.4" height="14" rx="1"></rect><rect x="13.6" y="5" width="3.4" height="14" rx="1"></rect></g>,
  play: <g><path d="M8 5.5l10 6.5-10 6.5v-13z"></path></g>,
  inbox: <g><path d="M4 13l2.5-7.5h11L20 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-5z"></path><path d="M4 13h5l1.5 2.5h3L15 13h5"></path></g>,
  tag: <g><path d="M4 4h7l9 9-7 7-9-9V4z"></path><circle cx="8.5" cy="8.5" r="1.3"></circle></g>,
  palette: <g><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.8-.8 1.8-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.4-.7-.4-1.1 0-.9.7-1.7 1.7-1.7H17a4 4 0 0 0 4-4c0-4.6-4-8.3-9-8.3z"></path><circle cx="7.7" cy="11.5" r="1"></circle><circle cx="10.2" cy="7.6" r="1"></circle><circle cx="14.6" cy="7.6" r="1"></circle></g>,
  lock: <g><rect x="5" y="10.5" width="14" height="9.5" rx="2"></rect><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"></path></g>,
  info: <g><circle cx="12" cy="12" r="8.5"></circle><path d="M12 11v5"></path><path d="M12 7.8v.2"></path></g>,
  keyboard: <g><rect x="2.5" y="6" width="19" height="12" rx="2"></rect><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M7 14h10"></path></g>,
  eye: <g><path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"></path><circle cx="12" cy="12" r="2.8"></circle></g>,
  sun: <g><circle cx="12" cy="12" r="4"></circle><path d="M12 2.5v2M12 19.5v2M4.3 4.3l1.4 1.4M18.3 18.3l1.4 1.4M2.5 12h2M19.5 12h2M4.3 19.7l1.4-1.4M18.3 5.7l1.4-1.4"></path></g>,
  'eye-off': <g><path d="M3 3l18 18"></path><path d="M10.6 6.2A9.6 9.6 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-3.2 3.9"></path><path d="M6.3 7.4A16.3 16.3 0 0 0 2.5 12s3.5 6 9.5 6c1.4 0 2.7-.3 3.9-.8"></path><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"></path></g>,
  settings: <g><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.56-1.11 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.08a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.08a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.56 1.03z"></path></g>,
};

export function Icon({
  name,
  size = 20,
  sw = 1.7,
  color = 'currentColor',
  fill = false,
  style,
}: {
  name: IconName;
  size?: number;
  sw?: number;
  color?: string;
  fill?: boolean;
  style?: CSSProperties;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={fill ? 'currentColor' : 'none'}
      stroke={fill ? 'none' : 'currentColor'}
      strokeWidth={sw}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ color, flexShrink: 0, display: 'block', ...style }}
    >
      {ICON_PATHS[name]}
    </svg>
  );
}
