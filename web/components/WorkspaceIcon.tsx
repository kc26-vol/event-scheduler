// Outlined symbols share a 24px grid with the navigation and toolbar.
const paths = {
  home: "M3 10 12 3l9 7v10h-6v-7H9v7H3z",
  profile:
    "M4 4h16v16H4z M8 16c0-4 8-4 8 0 M14.5 9a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z",
  shifts: "M8 4H5v17h14V4h-3 M9 2h6v4H9z M8 13l3 3 5-6",
  schedule: "M3 6h18v15H3z M3 10h18 M7 3v5 M17 3v5 M7 14h3 M14 17h3",
  members:
    "M13 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0z M3 20v-2c0-6 14-6 14 0v2 M16 5a3 3 0 0 1 0 6 M19 14q3 1 3 5",
  staff:
    "M3 5h18v14H3z M7 10a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0 M6 16q2-4 5 0 M14 10h4 M14 14h4",
  pin: "M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0z M14.5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0z",
  sessions: "M3 4h18v13H3z M8 21l4-4 4 4 M7 8h10 M7 12h6",
  mail: "M3 5h18v14H3z M3 6l9 7 9-7",
  bell: "M18 10a6 6 0 0 0-12 0c0 4-1 5.5-2 7h16c-1-1.5-2-3-2-7z M10 20a2.3 2.3 0 0 0 4 0 M12 2v2",
  door: "M4 21h16 M6 20V4h12v16 M14 12h1",
  map: "M3 5l6-2 6 3 6-2v15l-6 2-6-3-6 2z M9 3v15 M15 6v15",
  group: "M9 3h6v5H9z M4 16h5v5H4z M15 16h5v5h-5z M12 8v4 M6.5 16v-4h11v4",
  tag: "M3 3h8l10 10-8 8L3 11z M7 7h.1",
  list: "M8 6h13 M8 12h13 M8 18h13 M3 6h.1 M3 12h.1 M3 18h.1",
  assign: "M3 5h5v5H3z M16 14h5v5h-5z M11 7h7v4 M13 17H6v-4",
  sliders: "M3 7h4 M12 7h9 M3 17h10 M18 17h3 M7 4h5v6H7z M13 14h5v6h-5z",
  transfer: "M8 19V4L4 8 M8 4l4 4 M16 5v15l-4-4 M16 20l4-4",
  backup: "M4 4h16v5H4z M6 9v11h12V9 M10 13h4",
  code: "m8 7-5 5 5 5 m8-10 5 5-5 5 m-3-14-2 18",
  settings:
    "M4 7h8 M16 7h4 M4 17h2 M10 17h10 M16 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0z M10 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0z",
  help: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M9.5 9a2.5 2.5 0 1 1 4.2 1.8c-.9.8-1.7 1.2-1.7 3 M12 17h.01",
  logout: "M10 4H4v16h6 M8 12h13 M17 8l4 4-4 4",
  menu: "M3 6h18 M3 12h18 M3 18h18",
  close: "M5 5l14 14 M19 5 5 19",
  refresh: "M20 10a8 8 0 1 0-.5 6 M20 4v6h-6",
};

export type WorkspaceSymbol = keyof typeof paths;

export default function WorkspaceIcon({ name }: { name: WorkspaceSymbol }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
