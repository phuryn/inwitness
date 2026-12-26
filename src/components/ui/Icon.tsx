import type { ReactNode } from "react";

export type IconName =
  | "brand"
  | "brightlineLogo"
  | "pen"
  | "hourglass"
  | "checkCircle"
  | "check"
  | "list"
  | "plus"
  | "chevronDown"
  | "chevronRight"
  | "search"
  | "upload"
  | "send"
  | "file"
  | "folder"
  | "library"
  | "info"
  | "alertCircle"
  | "bell"
  | "close"
  | "menu"
  | "globe"
  | "sun"
  | "moon"
  | "signature"
  | "calendar"
  | "eye"
  | "download"
  | "user"
  | "arrowRight"
  | "arrowLeft"
  | "refresh"
  | "initials"
  | "mail"
  | "building"
  | "briefcase"
  | "dateSigned"
  | "textField"
  | "checkbox"
  | "trash"
  | "copy"
  | "replace"
  | "more"
  | "help"
  | "clock"
  | "grip"
  | "code"
  | "smartphone"
  | "monitor";

const ICON_PATHS: Record<IconName, ReactNode> = {
  bell: <path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0" />,
  grip: <path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" strokeWidth="3" />,
  brand: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="5" className="hb-brand-tile" />
      <path d="M7 15c1.5 0 2.5-6 4.5-6s.5 6 2.5 6 2-2.5 3-3.5" className="hb-brand-stroke" />
    </>
  ),
  brightlineLogo: (
    <>
      <path d="M3 16.5h18" />
      <path d="M8 16.5a4 4 0 0 1 8 0" />
      <path d="M12 8.5V6M6.6 10.6L5 9M17.4 10.6L19 9" />
    </>
  ),
  pen: (
    <>
      <path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3z" />
      <path d="M14 8l3 3" />
    </>
  ),
  hourglass: (
    <path d="M7 3h10M7 21h10M8 3v3a4 4 0 0 0 1.6 3.2L12 11l2.4-1.8A4 4 0 0 0 16 6V3M8 21v-3a4 4 0 0 1 1.6-3.2L12 13l2.4 1.8A4 4 0 0 1 16 18v3" />
  ),
  checkCircle: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12.5l2.7 2.7L16 9.8" />
    </>
  ),
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  list: <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />,
  plus: <path d="M12 5v14M5 12h14" />,
  chevronDown: <path d="M7 10l5 5 5-5" />,
  chevronRight: <path d="M7 10l5 5 5-5" transform="rotate(-90 12 12)" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M20 20l-4.2-4.2" />
    </>
  ),
  upload: (
    <>
      <path d="M12 15V4M7.5 8.5L12 4l4.5 4.5" />
      <path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" />
    </>
  ),
  send: (
    <>
      <path d="M4 12L20 4l-5 16-3.2-6.8z" />
      <path d="M11.8 13.2L20 4" />
    </>
  ),
  file: (
    <>
      <path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z" />
      <path d="M14 3v5h5" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5M12 7.5h.01" />
    </>
  ),
  alertCircle: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5.5M12 16.5h.01" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2.5M12 19v2.5M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M2.5 12H5M19 12h2.5M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" />
    </>
  ),
  moon: <path d="M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10z" />,
  signature: (
    <>
      <path d="M3 16c2.5 0 3.5-7 6-7s1 7 3.5 7 2.5-3 4-3 1.5 2 4.5 2" />
      <path d="M3 20h18" />
    </>
  ),
  calendar: (
    <>
      <rect x="4" y="5.5" width="16" height="14.5" rx="2" />
      <path d="M4 10h16M8.5 3.5v4M15.5 3.5v4" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.8" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5" />
      <path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="3.6" />
      <path d="M5 20c0-3.8 3.1-6.2 7-6.2s7 2.4 7 6.2" />
    </>
  ),
  arrowRight: <path d="M5 12h14M13 6l6 6-6 6" />,
  arrowLeft: <path d="M19 12H5M11 6l-6 6 6 6" />,
  refresh: (
    <>
      <path d="M20 12a8 8 0 1 1-2.3-5.6" />
      <path d="M20 4v5h-5" />
    </>
  ),
  initials: (
    <path d="M3.5 17l3.5-10 3.5 10M4.8 13.5h4.4M14 7v10M14 7h3a2.2 2.2 0 0 1 0 4.4h-3M14 11.4h3.5a2.3 2.3 0 0 1 0 4.6H14" />
  ),
  mail: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M3.5 6.5L12 13l8.5-6.5" />
    </>
  ),
  building: (
    <>
      <path d="M5 21V5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v16M15 10h3a1 1 0 0 1 1 1v10M3 21h18" />
      <path d="M8.5 8h3M8.5 12h3M8.5 16h3" />
    </>
  ),
  briefcase: (
    <>
      <rect x="3.5" y="7.5" width="17" height="12" rx="2" />
      <path d="M9 7.5V6a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 6v1.5M3.5 12.5h17" />
    </>
  ),
  dateSigned: (
    <>
      <rect x="4" y="5.5" width="16" height="14.5" rx="2" />
      <path d="M4 10h16M8.5 3.5v4M15.5 3.5v4M9.5 15l1.8 1.8 3.5-3.5" />
    </>
  ),
  textField: <path d="M5 7V5h14v2M12 5v14M9 19h6" />,
  checkbox: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M8.5 12.2l2.4 2.4 4.6-4.8" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 7h15M10 4h4M6.5 7l1 13h9l1-13" />
      <path d="M10 11v5M14 11v5" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8" />
    </>
  ),
  replace: <path d="M7 7h13l-3-3M17 17H4l3 3" />,
  folder: <path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4.2l2 2H19a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" />,
  library: <path d="M4 5h4v15H4zM10 5h4v15h-4zM15.5 6.2l3.8-1 3.6 14.4-3.8 1z" />,
  more: (
    <path
      d="M5 12h.01M12 12h.01M19 12h.01"
      strokeWidth={3}
    />
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.6 9.2a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5v.5M12 17h.01" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5.2l3.2 2" />
    </>
  ),
  code: <path d="M8 8l-4 4 4 4M16 8l4 4-4 4" />,
  smartphone: (
    <>
      <rect x="7" y="2.5" width="10" height="19" rx="2" />
      <path d="M12 18h.01" />
    </>
  ),
  monitor: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </>
  ),
};

export interface IconProps {
  name: IconName;
  size?: "sm" | "md" | "lg";
  className?: string;
}

export function Icon({ name, size = "md", className }: IconProps) {
  const sizeClass =
    size === "sm" ? "hb-icon-sm" : size === "lg" ? "hb-icon-lg" : "";
  const classes = ["hb-icon", sizeClass, className].filter(Boolean).join(" ");
  return (
    <svg
      className={classes}
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-icon={name}
    >
      {ICON_PATHS[name]}
    </svg>
  );
}
