import type { ReactNode } from "react";
import type { CatalogBrandSvgId } from "./catalog-icon-types";

/**
 * Crisp multi-tone brand & real-world tool vectors on a 24x24 optical grid.
 * Official brand palettes, clean transparent backgrounds (no white sticker boxes),
 * and adaptive `--cat-ink` contrast for dark/light neutral marks.
 */
export function renderCatalogBrandSvg(id: CatalogBrandSvgId, uid: string): ReactNode {
  switch (id) {
    case "gmail":
      return (
        <g>
          {/* Left vertical blue leg */}
          <path d="M2.5 7.2v10.3c0 1.1.9 2 2 2h2.3v-8.4L2.5 7.2z" fill="#4285F4" />
          {/* Right vertical green leg */}
          <path d="M17.2 11.1v8.4h2.3c1.1 0 2-.9 2-2V7.2l-4.3 3.9z" fill="#34A853" />
          {/* Center M red V */}
          <path d="M6.8 11.1V6.8L12 10.7l5.2-3.9v4.3L12 15l-5.2-3.9z" fill="#EA4335" />
          {/* Top-left dark crimson shoulder */}
          <path d="M2.5 7.2c0-1.6 1.8-2.5 3.1-1.5l1.2.9v4.5L2.5 7.2z" fill="#C5221F" />
          {/* Top-right golden yellow shoulder */}
          <path d="M17.2 6.6l1.2-.9c1.3-1 3.1-.1 3.1 1.5l-4.3 3.9V6.6z" fill="#FBBC04" />
        </g>
      );

    case "google-workspace":
      return (
        <g>
          <path d="M21.4 12.2c0-.7-.1-1.4-.2-2H12v3.9h5.3c-.2 1.2-.9 2.3-2 3v2.5h3.2c1.9-1.7 2.9-4.3 2.9-7.4z" fill="#4285F4" />
          <path d="M12 21.8c2.6 0 4.9-.9 6.5-2.4l-3.2-2.5c-.9.6-2 1-3.3 1-2.5 0-4.7-1.7-5.5-4H3.2v2.6c1.6 3.2 4.9 5.3 8.8 5.3z" fill="#34A853" />
          <path d="M6.5 13.9c-.2-.6-.3-1.2-.3-1.9s.1-1.3.3-1.9V7.5H3.2C2.5 8.9 2.1 10.4 2.1 12s.4 3.1 1.1 4.5l3.3-2.6z" fill="#FBBC04" />
          <path d="M12 6.1c1.4 0 2.7.5 3.7 1.5l2.8-2.8C16.9 3.2 14.6 2.2 12 2.2c-3.9 0-7.2 2.1-8.8 5.3l3.3 2.6c.8-2.3 3-4 5.5-4z" fill="#EA4335" />
        </g>
      );

    case "google-calendar":
      return (
        <g>
          <rect x="3" y="3" width="18" height="18" rx="2" fill="#4285F4" />
          <rect x="6.5" y="6.5" width="11" height="11" rx="1" fill="#FFFFFF" />
          <path d="M17.5 3h1.5a2 2 0 012 2v12.5h-3.5V3z" fill="#FBBC04" />
          <path d="M6.5 17.5h11V21H5a2 2 0 01-2-2v-1.5h3.5z" fill="#34A853" />
          <path d="M17.5 17.5H21L17.5 21v-3.5z" fill="#EA4335" />
          <path d="M9.4 10h2.4l-1.3 1.7c.9.1 1.5.7 1.5 1.6 0 1-.8 1.7-2 1.7-.8 0-1.4-.3-1.8-.8l.7-.8c.3.3.6.5 1 .5.5 0 .9-.3.9-.7 0-.5-.4-.7-1-.7h-.5v-.9l1-1.1H9.4V10zm4.1 0h1.4v5h-1.2v-3.7l-.9.5-.4-.9 1.1-.9z" fill="#1A73E8" />
        </g>
      );

    case "google-drive":
      return (
        <g>
          <path d="M8.5 3.5h7l6 10.4h-7l-6-10.4z" fill="#FBBC04" />
          <path d="M2.5 13.9l6-10.4 3.5 6.1-6 10.4-3.5-6.1z" fill="#34A853" />
          <path d="M6 20l3.5-6.1h12L18 20H6z" fill="#4285F4" />
          <path d="M14.5 13.9h7L18 20l-3.5-6.1z" fill="#EA4335" opacity="0.22" />
        </g>
      );

    case "notion":
      return (
        <g>
          <path d="M4.2 5.2L15.4 4c.9-.1 1.2.1 1.8.6l2.4 1.7c.4.3.5.4.5.8v11.8c0 .8-.3 1.3-1.3 1.4L7.2 21c-.8.1-1.2-.1-1.6-.6l-2-2.6c-.4-.6-.6-1-.6-1.6V6.5c0-.7.3-1.2 1.2-1.3z" fill="var(--cat-ink)" />
          <path d="M6.4 7.3L17.4 6.5c.6 0 .8.2.8.8v10.6c0 .6-.2.9-.8.9L7.1 19.5c-.6 0-.9-.2-.9-.8V8.1c0-.5.2-.7.2-.8z" fill="var(--cat-surface)" />
          <path d="M8.8 10.1v7.2h1.6v-4.5l3.5 4.3h1.6V9.7h-1.6v4.3l-3.4-4.2-1.7.3z" fill="var(--cat-ink)" />
        </g>
      );

    case "obsidian": {
      const g1 = `${uid}-obs1`;
      const g2 = `${uid}-obs2`;
      return (
        <g>
          <defs>
            <linearGradient id={g1} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#A855F7" />
              <stop offset="100%" stopColor="#5B21B6" />
            </linearGradient>
            <linearGradient id={g2} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#DDD6FE" />
              <stop offset="100%" stopColor="#7C3AED" />
            </linearGradient>
          </defs>
          <path d="M14.4 2.3L7.2 5.9 4.5 14l4.6 7.5 6.8.5 3.6-5.2-2.1-9.6-3-4.9z" fill={`url(#${g1})`} />
          <path d="M14.4 2.3L9.7 9.4l7.7-2.2-3-4.9z" fill={`url(#${g2})`} />
          <path d="M9.7 9.4l-5.2 4.6 4.6 7.5 3.2-7.1-2.6-5z" fill="#6D28D9" />
          <path d="M12.3 14.4l3.6 7.6 3.6-5.2-2.1-9.6-5.1 7.2z" fill="#8B5CF6" />
        </g>
      );
    }

    case "siyuan":
      return (
        <g>
          <path d="M3 9.2L8.4 4.2l5.6 5v6.4l-5.6-5L3 15.6V9.2z" fill="#D23F31" />
          <path d="M10 14.8l5.6 5 5.4-5V8.4l-5.4 5-5.6-5v6.4z" fill="#EF4444" />
          <path d="M8.4 4.2l5.6 5-3.2 2.8-5.6-5 3.2-2.8z" fill="#B91C1C" opacity="0.45" />
          <path d="M14 9.2l5.4-5L21 8.4l-5.4 5-1.6-4.2z" fill="#FCA5A5" opacity="0.45" />
        </g>
      );

    case "whatsapp":
      return (
        <g>
          <path d="M12 2.2A9.8 9.8 0 003.4 16.7L2.2 21.8l5.2-1.2A9.8 9.8 0 1012 2.2z" fill="#25D366" />
          <path d="M16.5 14.6c-.2.6-1.2 1.1-1.7 1.2-.5.1-1 .1-1.7-.1-1.8-.6-3.7-2.2-4.6-3.8-.5-.8-.9-1.7-.9-2.4 0-.7.4-1.3.8-1.6.2-.2.5-.2.7-.2h.5c.2 0 .4.1.5.4l.7 1.6c.1.2.1.4 0 .6l-.5.6c-.1.1-.2.3-.1.5.4.8 1.2 1.6 2.1 2.1.2.1.4.1.5-.1l.6-.7c.2-.2.4-.2.6-.1l1.5.7c.2.1.4.2.4.4 0 .2 0 .6-.3.9z" fill="#FFFFFF" />
        </g>
      );

    case "teams":
      return (
        <g>
          <circle cx="17.8" cy="7.5" r="2.2" fill="#7B83EB" />
          <path d="M15.5 10.6h4.2c.7 0 1.3.6 1.3 1.3v4.4c0 1.5-1.2 2.7-2.7 2.7h-.5c-1.3 0-2.3-1-2.3-2.3v-6.1z" fill="#505AC9" />
          <circle cx="12.6" cy="6.2" r="2.7" fill="#505AC9" />
          <path d="M8.5 10h7.8c.7 0 1.2.5 1.2 1.2v5.4c0 2.5-2 4.4-4.5 4.4s-4.5-1.9-4.5-4.4V10z" fill="#7B83EB" />
          <rect x="2.5" y="7.5" width="9.5" height="9.5" rx="2" fill="#464EB8" />
          <path d="M5 10.3h4.5v1.3H8v3.9H6.5v-3.9H5v-1.3z" fill="#FFFFFF" />
        </g>
      );

    case "imessage":
      return (
        <g>
          <path d="M12 3C6.8 3 2.5 6.7 2.5 11.2c0 2.3 1.1 4.4 2.9 5.9-.2 1.4-.9 2.7-1.6 3.5 1.8-.1 3.6-.7 4.9-1.5 1 .3 2.1.4 3.3.4 5.2 0 9.5-3.7 9.5-8.3S17.2 3 12 3z" fill="#34C759" />
          <circle cx="8.5" cy="11.2" r="1.2" fill="#FFFFFF" />
          <circle cx="12" cy="11.2" r="1.2" fill="#FFFFFF" />
          <circle cx="15.5" cy="11.2" r="1.2" fill="#FFFFFF" />
        </g>
      );

    case "apple-notes":
      return (
        <g>
          <rect x="3.5" y="3" width="17" height="18" rx="2" fill="#FEF9C3" stroke="#EAB308" strokeWidth="1" />
          <path d="M3.5 5a2 2 0 012-2h13a2 2 0 012 2v3H3.5V5z" fill="#FACC15" />
          <path d="M6.5 11.5h11M6.5 14.8h11M6.5 18h7.5" stroke="#A16207" strokeWidth="1.4" strokeLinecap="round" opacity="0.65" />
        </g>
      );

    case "apple-reminders":
      return (
        <g>
          <rect x="3" y="3" width="18" height="18" rx="2" fill="var(--cat-surface)" stroke="#CBD5E1" strokeWidth="1" />
          <circle cx="7.2" cy="7.8" r="1.5" fill="#3B82F6" />
          <circle cx="7.2" cy="12" r="1.5" fill="#EF4444" />
          <circle cx="7.2" cy="16.2" r="1.5" fill="#F97316" />
          <path d="M10.5 7.8h7.2M10.5 12h7.2M10.5 16.2h5.2" stroke="var(--cat-ink)" strokeWidth="1.5" strokeLinecap="round" opacity="0.72" />
        </g>
      );

    case "apple":
      return (
        <g>
          <path d="M16.8 12.7c0-2.1 1.7-3.1 1.8-3.2-1-1.4-2.5-1.6-3-1.7-1.3-.1-2.5.8-3.2.8-.7 0-1.7-.7-2.8-.7-1.5 0-2.8.9-3.6 2.2-1.5 2.6-.4 6.5 1.1 8.6.7 1 1.6 2.2 2.7 2.1 1.1 0 1.5-.7 2.8-.7s1.7.7 2.8.7c1.2 0 1.9-1 2.6-2.1.8-1.2 1.2-2.4 1.2-2.4-.1 0-2.4-.9-2.4-3.6z" fill="var(--cat-ink)" />
          <path d="M14.6 6.2c.6-.7 1-1.7.9-2.7-.9 0-1.9.6-2.5 1.3-.5.6-1 1.6-.9 2.6 1 .1 1.9-.5 2.5-1.2z" fill="#34C759" />
        </g>
      );

    case "linear":
      return (
        <g>
          <circle cx="12" cy="12" r="9.2" fill="#5E6AD2" />
          <path d="M4.2 14.1l5.7 5.7a9.3 9.3 0 01-5.7-5.7zM3.1 11.4l9.5 9.5c-.6.1-1.3.1-2 .1L3 13.4c0-.7 0-1.4.1-2zm.7-2.6l11.4 11.4c-.5.2-1 .4-1.6.5L3.3 10.4c.1-.6.3-1.1.5-1.6z" fill="#FFFFFF" />
        </g>
      );

    case "jira":
      return (
        <g>
          <path d="M20.3 3.2h-8.5c0 2.1 1.7 3.8 3.8 3.8h1.5v1.5c0 2.1 1.7 3.8 3.8 3.8V3.8c0-.3-.3-.6-.6-.6z" fill="#2684FF" />
          <path d="M16 7.5H7.5c0 2.1 1.7 3.8 3.8 3.8h1.5v1.5c0 2.1 1.7 3.8 3.8 3.8V8.1c0-.3-.3-.6-.6-.6z" fill="#0065FF" />
          <path d="M11.7 11.8H3.2c0 2.1 1.7 3.8 3.8 3.8h1.5v1.5c0 2.1 1.7 3.8 3.8 3.8v-8.5c0-.3-.3-.6-.6-.6z" fill="#0052CC" />
        </g>
      );

    case "airtable":
      return (
        <g>
          <path d="M11.3 3.4L3.2 6.8c-.4.2-.4.7 0 .9l8.1 3.4c.5.2 1 .2 1.5 0l8.1-3.4c.4-.2.4-.7 0-.9l-8.1-3.4c-.5-.2-1-.2-1.5 0z" fill="#FCB400" />
          <path d="M12.7 12.6v7.6c0 .4.4.7.8.5l7.9-3.1c.3-.1.5-.4.5-.7V9.4c0-.4-.4-.7-.8-.5l-8.1 3.2c-.2.1-.3.3-.3.5z" fill="#18BFFF" />
          <path d="M11.2 12.7L3.1 9.5c-.4-.2-.8.1-.8.5v7.2c0 .3.2.6.5.7l7.9 3.1c.4.2.8-.1.8-.5v-7.3c0-.2-.1-.4-.3-.5z" fill="#F82B60" />
        </g>
      );

    case "figma":
      return (
        <g>
          <path d="M8.5 2.5H12v6.3H8.5a3.15 3.15 0 010-6.3z" fill="#F24E1E" />
          <path d="M12 2.5h3.5a3.15 3.15 0 010 6.3H12V2.5z" fill="#FF7262" />
          <path d="M8.5 8.8H12v6.3H8.5a3.15 3.15 0 010-6.3z" fill="#A259FF" />
          <circle cx="15.2" cy="12" r="3.15" fill="#1ABCFE" />
          <path d="M8.5 15.1H12v3.2a3.15 3.15 0 11-3.5-3.2z" fill="#0ACF83" />
        </g>
      );

    case "sketch":
      return (
        <g>
          <path d="M6.6 4.4L12 3.8l5.4.6 4.1 5.6L12 20.6 2.5 10l4.1-5.6z" fill="#FDB300" />
          <path d="M2.5 10L12 20.6 6.4 10H2.5zm19 0L12 20.6 17.6 10h3.9z" fill="#EA6C00" />
          <path d="M6.4 10h11.2L12 20.6 6.4 10z" fill="#FDAD00" />
          <path d="M12 3.8L6.4 10h11.2L12 3.8z" fill="#FEEEB7" />
          <path d="M6.6 4.4L2.5 10h3.9l.2-5.6zm10.8 0L21.5 10h-3.9l-.2-5.6z" fill="#FDD231" />
        </g>
      );

    case "excalidraw":
      return (
        <g>
          <rect x="3" y="3" width="18" height="18" rx="2" fill="#6965DB" />
          <path d="M7.5 16.5l1.3-3.9 6.5-6.5c.6-.6 1.5-.6 2.1 0l.5.5c.6.6.6 1.5 0 2.1l-6.5 6.5-3.9 1.3z" fill="#FFFFFF" />
          <path d="M14.3 7.1l2.6 2.6" stroke="#6965DB" strokeWidth="1.4" />
        </g>
      );

    case "tldraw":
      return (
        <g>
          <rect x="3" y="3" width="18" height="18" rx="2" fill="#2F80ED" />
          <rect x="6.5" y="6.5" width="6.5" height="6.5" rx="1" fill="#FFFFFF" />
          <circle cx="15.2" cy="14.8" r="3.4" fill="#34D399" stroke="#FFFFFF" strokeWidth="1.3" />
          <path d="M13 8.8h4.5" stroke="#FDE047" strokeWidth="1.8" strokeLinecap="round" />
        </g>
      );

    case "excel":
      return (
        <g>
          <rect x="8.5" y="3.5" width="12.5" height="17" rx="2" fill="#21A366" />
          <path d="M14.8 3.5H19a2 2 0 012 2V9h-6.2V3.5z" fill="#33C481" />
          <path d="M8.5 14.5H21v4a2 2 0 01-2 2H8.5v-6z" fill="#107C41" />
          <rect x="3" y="6.8" width="10.4" height="10.4" rx="2" fill="#185C37" />
          <path d="M6.2 9.4l4 5.2m0-5.2l-4 5.2" stroke="#FFFFFF" strokeWidth="1.7" strokeLinecap="round" />
        </g>
      );

    case "powerpoint":
      return (
        <g>
          <circle cx="13.8" cy="12" r="7.6" fill="#D24726" />
          <path d="M13.8 4.4A7.6 7.6 0 0121.4 12h-7.6V4.4z" fill="#FF8F6B" />
          <path d="M13.8 4.4A7.6 7.6 0 006.2 12h7.6V4.4z" fill="#ED6C47" />
          <rect x="2.8" y="6.8" width="10.4" height="10.4" rx="2" fill="#C43E1C" />
          <path d="M6.4 15V9.2h2.2c1.2 0 1.9.7 1.9 1.8s-.7 1.8-1.9 1.8H7.8V15H6.4zm1.4-3.3h.7c.5 0 .8-.3.8-.7s-.3-.7-.8-.7h-.7v1.4z" fill="#FFFFFF" />
        </g>
      );

    case "office":
      return (
        <g>
          <rect x="3.5" y="3.5" width="7.8" height="7.8" rx="1.5" fill="#F25022" />
          <rect x="12.7" y="3.5" width="7.8" height="7.8" rx="1.5" fill="#7FBA00" />
          <rect x="3.5" y="12.7" width="7.8" height="7.8" rx="1.5" fill="#00A4EF" />
          <rect x="12.7" y="12.7" width="7.8" height="7.8" rx="1.5" fill="#FFB900" />
        </g>
      );

    case "pdf":
      return (
        <g>
          <path d="M5.5 2.8h8.7L19.5 8v12.2a1 1 0 01-1 1h-13a1 1 0 01-1-1V3.8a1 1 0 011-1z" fill="#EF4444" />
          <path d="M14.2 2.8V7a1 1 0 001 1h4.3l-5.3-5.2z" fill="#FCA5A5" />
          <rect x="3.5" y="12.2" width="14" height="5.4" rx="1.2" fill="#991B1B" />
          <path d="M6.2 16.3v-2.8h1.2c.6 0 1 .4 1 .9s-.4 1-1 1h-.5v.9h-.7zm.7-1.5h.4c.2 0 .4-.1.4-.4s-.2-.3-.4-.3h-.4v.7zm2.5 1.5v-2.8h1.1c.9 0 1.4.6 1.4 1.4s-.5 1.4-1.4 1.4H9.4zm.7-.6h.4c.5 0 .7-.3.7-.8s-.2-.8-.7-.8h-.4v1.6zm2.8.6v-2.8h2v.6h-1.3v.5h1.1v.6h-1.1v1.1h-.7z" fill="#FFFFFF" />
        </g>
      );

    case "github":
      return (
        <path
          d="M12 2.3A9.7 9.7 0 008.9 21.2c.5.1.7-.2.7-.5v-1.8c-2.7.6-3.3-1.2-3.3-1.2-.4-1.1-1.1-1.4-1.1-1.4-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.3 1.1 2.8.8.1-.6.3-1.1.6-1.3-2.2-.2-4.5-1.1-4.5-4.9 0-1.1.4-2 1-2.6-.1-.2-.4-1.3.1-2.6 0 0 .8-.3 2.7 1a9.4 9.4 0 015 0c1.9-1.3 2.7-1 2.7-1 .5 1.3.2 2.4.1 2.6.6.7 1 1.5 1 2.6 0 3.8-2.3 4.6-4.5 4.9.4.3.7.9.7 1.8v2.7c0 .3.2.6.7.5A9.7 9.7 0 0012 2.3z"
          fill="var(--cat-ink)"
        />
      );

    case "git":
      return (
        <g>
          <path d="M21.2 11.1L12.9 2.8a1.3 1.3 0 00-1.8 0L9.4 4.5l2.2 2.2a1.5 1.5 0 011.9 1.9l2.1 2.1a1.5 1.5 0 11-.9.9l-2-2v5.2a1.5 1.5 0 11-1.2 0V9.5a1.5 1.5 0 01-.8-2L8.5 5.4 2.8 11.1a1.3 1.3 0 000 1.8l8.3 8.3a1.3 1.3 0 001.8 0l8.3-8.3a1.3 1.3 0 000-1.8z" fill="#F05032" />
        </g>
      );

    case "docker":
      return (
        <g>
          <rect x="6.5" y="7.5" width="2.4" height="2.2" rx="0.4" fill="#0EA5E9" />
          <rect x="9.6" y="7.5" width="2.4" height="2.2" rx="0.4" fill="#0EA5E9" />
          <rect x="9.6" y="4.8" width="2.4" height="2.2" rx="0.4" fill="#38BDF8" />
          <rect x="12.7" y="7.5" width="2.4" height="2.2" rx="0.4" fill="#0EA5E9" />
          <rect x="3.4" y="10.2" width="2.4" height="2.2" rx="0.4" fill="#38BDF8" />
          <rect x="6.5" y="10.2" width="2.4" height="2.2" rx="0.4" fill="#2496ED" />
          <rect x="9.6" y="10.2" width="2.4" height="2.2" rx="0.4" fill="#2496ED" />
          <rect x="12.7" y="10.2" width="2.4" height="2.2" rx="0.4" fill="#2496ED" />
          <path d="M2.2 13.2h15.5c.7-.9 1.6-1.4 2.7-1.4.4 0 .9.1 1.4.3-.3 1.1-.9 1.9-1.8 2.4-.9 3.6-4.1 5.7-8.7 5.7-5.1 0-9.1-2.5-9.1-7z" fill="#2496ED" />
          <circle cx="15.2" cy="15.6" r="0.9" fill="#FFFFFF" />
        </g>
      );

    case "kubernetes":
      return (
        <g>
          <path d="M12 2.4l7.8 3.8 1.9 8.4-5.4 6.7H7.7l-5.4-6.7 1.9-8.4L12 2.4z" fill="#326CE5" />
          <circle cx="12" cy="12" r="4.2" stroke="#FFFFFF" strokeWidth="1.5" fill="none" />
          <circle cx="12" cy="12" r="1.4" fill="#FFFFFF" />
          <path d="M12 5.4v2.4M12 16.2v2.4M6.3 8.8l2.1 1.2M15.6 14l2.1 1.2M17.7 8.8l-2.1 1.2M8.4 14l-2.1 1.2" stroke="#FFFFFF" strokeWidth="1.5" strokeLinecap="round" />
        </g>
      );

    case "jupyter":
      return (
        <g>
          <path d="M4.6 9.3c2-2.7 12.8-2.7 14.8 0-2.6-1.6-12.2-1.6-14.8 0z" fill="#F37626" stroke="#F37626" strokeWidth="1.4" strokeLinejoin="round" />
          <path d="M4.6 14.7c2 2.7 12.8 2.7 14.8 0-2.6 1.6-12.2 1.6-14.8 0z" fill="#F37626" stroke="#F37626" strokeWidth="1.4" strokeLinejoin="round" />
          <circle cx="18.3" cy="5.1" r="1.8" fill="#767677" />
          <circle cx="5.7" cy="18.7" r="2.1" fill="#616262" />
          <circle cx="6.2" cy="5.8" r="1.2" fill="#9E9E9E" />
        </g>
      );

    case "vscode":
      return (
        <g>
          <path d="M17.2 3.1l4.3 2.1v13.6l-4.3 2.1-10.3-9 10.3-8.8z" fill="#007ACC" />
          <path d="M17.2 3.1v17.8l4.3-2.1V5.2l-4.3-2.1z" fill="#1F9CF0" />
          <path d="M2.6 8.6l2-1.6 12.6 9.9v4L4.6 11.4 2.6 8.6z" fill="#0065A9" />
          <path d="M2.6 15.4l2 1.6L17.2 7.1v-4L4.6 12.6l-2 2.8z" fill="#1F9CF0" />
        </g>
      );

    case "cursor":
      return (
        <g>
          <path d="M12 2.5L20.2 7.2v9.6L12 21.5 3.8 16.8V7.2L12 2.5z" fill="var(--cat-ink)" />
          <path d="M12 2.5L20.2 7.2 12 12 3.8 7.2 12 2.5z" fill="#38BDF8" opacity="0.85" />
          <path d="M12 12l8.2-4.8v9.6L12 21.5V12z" fill="#6366F1" opacity="0.85" />
          <path d="M8.8 8.8l8.6 3.2-4.3 1.7-1.7 4.3-2.6-9.2z" fill="#FFFFFF" />
        </g>
      );

    case "antigravity": {
      const grad = `${uid}-agy`;
      return (
        <g>
          <defs>
            <linearGradient id={grad} x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#4285F4" />
              <stop offset="45%" stopColor="#9333EA" />
              <stop offset="100%" stopColor="#34D399" />
            </linearGradient>
          </defs>
          <path d="M12 2.6L20.5 19.6a1 1 0 01-.9 1.4h-3.4c-.5 0-.9-.3-1.1-.7L12 13.8l-3.1 6.5c-.2.4-.6.7-1.1.7H4.4a1 1 0 01-.9-1.4L12 2.6z" fill={`url(#${grad})`} />
          <circle cx="12" cy="18.2" r="1.9" fill="#FACC15" />
        </g>
      );
    }

    case "comfyui":
      return (
        <g>
          <path d="M8.5 7.5c3.5 0 3.5 9 7 9" stroke="#38BDF8" strokeWidth="2" fill="none" strokeLinecap="round" />
          <path d="M8.5 16.5c3.5 0 3.5-9 7-9" stroke="#F59E0B" strokeWidth="2" fill="none" strokeLinecap="round" />
          <rect x="2.5" y="4.5" width="6.5" height="5.5" rx="1.5" fill="#2563EB" />
          <rect x="2.5" y="14" width="6.5" height="5.5" rx="1.5" fill="#10B981" />
          <rect x="15" y="4.5" width="6.5" height="5.5" rx="1.5" fill="#8B5CF6" />
          <rect x="15" y="14" width="6.5" height="5.5" rx="1.5" fill="#F97316" />
        </g>
      );

    case "huggingface":
      return (
        <g>
          <circle cx="12" cy="11.5" r="8.5" fill="#FFD21E" />
          <circle cx="9" cy="10" r="1.2" fill="#18181B" />
          <circle cx="15" cy="10" r="1.2" fill="#18181B" />
          <path d="M8.8 13.5c.9 1.3 2 1.9 3.2 1.9s2.3-.6 3.2-1.9" stroke="#18181B" strokeWidth="1.5" strokeLinecap="round" fill="none" />
          <path d="M3.4 16.5a2.8 2 0 105.6 0 2.8 2 0 10-5.6 0z" fill="#F59E0B" />
          <path d="M15 16.5a2.8 2 0 105.6 0 2.8 2 0 10-5.6 0z" fill="#F59E0B" />
        </g>
      );

    case "pytorch":
      return (
        <g>
          <path d="M16.9 7.3a7 7 0 11-9.8 0L12 2.4v2.8L8.6 8.6a4.8 4.8 0 106.8 0l1.5-1.3z" fill="#EE4C2C" />
          <circle cx="15.3" cy="5.4" r="1.4" fill="#EE4C2C" />
        </g>
      );

    case "python":
      return (
        <g>
          <path d="M11.9 2.5c-4.5 0-4.2 1.9-4.2 1.9v2h4.3v.7H6c-2.2 0-3.5 1.5-3.5 4.2s1.2 4.1 3.3 4.1h1.5v-2.1c0-1.6 1.4-2.9 3-2.9h4.1c1.3 0 2.3-1.1 2.3-2.4V4.8c0-1.4-1.3-2.3-4.8-2.3zm-2.3 1.7a.9.9 0 110 1.8.9.9 0 010-1.8z" fill="#3776AB" />
          <path d="M12.1 21.5c4.5 0 4.2-1.9 4.2-1.9v-2H12v-.7h6c2.2 0 3.5-1.5 3.5-4.2s-1.2-4.1-3.3-4.1h-1.5v2.1c0 1.6-1.4 2.9-3 2.9H9.6c-1.3 0-2.3 1.1-2.3 2.4v3.2c0 1.4 1.3 2.3 4.8 2.3zm2.3-1.7a.9.9 0 110-1.8.9.9 0 010 1.8z" fill="#FFD43B" />
        </g>
      );

    case "nodejs":
      return (
        <g>
          <path d="M12 2.4l8.3 4.8v9.6L12 21.6l-8.3-4.8V7.2L12 2.4z" fill="#5FA04E" />
          <path d="M12 6.8l4.5 2.6v5.2L12 17.2l-4.5-2.6V9.4L12 6.8z" fill="#FFFFFF" opacity="0.22" />
          <path d="M9.6 14.5v-5l4.8 5v-5" stroke="#FFFFFF" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </g>
      );

    case "react":
      return (
        <g>
          <ellipse cx="12" cy="12" rx="10" ry="4" stroke="#06B6D4" strokeWidth="1.6" fill="none" />
          <ellipse cx="12" cy="12" rx="10" ry="4" stroke="#06B6D4" strokeWidth="1.6" fill="none" transform="rotate(60 12 12)" />
          <ellipse cx="12" cy="12" rx="10" ry="4" stroke="#06B6D4" strokeWidth="1.6" fill="none" transform="rotate(120 12 12)" />
          <circle cx="12" cy="12" r="2.1" fill="#0891B2" />
        </g>
      );

    case "vercel":
      return <path d="M12 3.6L21.4 19.8H2.6L12 3.6z" fill="var(--cat-ink)" />;

    case "playwright":
      return (
        <g>
          <path d="M2.8 7.6c0-1.4 4.8-2.4 7.8-.8l-.6 7.4c-.3 2.5-2.7 3.8-4.8 2.9-2-.9-2.8-3.4-2.4-9.5z" fill="#E2574C" />
          <path d="M11.6 6.2c3.4-1.8 9.6-.5 9.6 1.2-.2 6.7-1.4 10.1-4.8 10.9-3.1.8-5.7-1.2-5.9-4.5l1.1-7.6z" fill="#2EAD33" />
          <circle cx="14.5" cy="10.4" r="1" fill="#FFFFFF" />
          <circle cx="18" cy="10.7" r="1" fill="#FFFFFF" />
          <path d="M14.2 13.6c1.2 1.1 2.7 1.1 3.8 0" stroke="#FFFFFF" strokeWidth="1.3" strokeLinecap="round" fill="none" />
        </g>
      );

    case "postgres":
      return (
        <g>
          <path d="M4.8 6.2a7.2 3 0 1014.4 0 7.2 3 0 10-14.4 0z" fill="#60A5FA" />
          <path d="M4.8 6.2v5.2c0 1.7 3.2 3 7.2 3s7.2-1.3 7.2-3V6.2c0 1.7-3.2 3-7.2 3s-7.2-1.3-7.2-3z" fill="#336791" />
          <path d="M4.8 11.4v5.2c0 1.7 3.2 3 7.2 3s7.2-1.3 7.2-3v-5.2c0 1.7-3.2 3-7.2 3s-7.2-1.3-7.2-3z" fill="#1E40AF" />
          <circle cx="16.4" cy="16.4" r="2.2" fill="#38BDF8" />
        </g>
      );

    case "supabase":
      return (
        <g>
          <path d="M13.5 21.1c-.6.7-1.7.3-1.7-.6V13h7.6c1 0 1.6 1.2.9 2l-6.8 6.1z" fill="#3ECF8E" />
          <path d="M10.5 2.9c.6-.7 1.7-.3 1.7.6V11H4.6c-1 0-1.6-1.2-.9-2l6.8-6.1z" fill="#24B47E" />
        </g>
      );

    case "mysql":
      return (
        <g>
          <path d="M4.8 6.2a7.2 2.9 0 1014.4 0 7.2 2.9 0 10-14.4 0z" fill="#38BDF8" />
          <path d="M4.8 6.2v5.1c0 1.6 3.2 2.9 7.2 2.9s7.2-1.3 7.2-2.9V6.2c0 1.6-3.2 2.9-7.2 2.9s-7.2-1.3-7.2-2.9z" fill="#00758F" />
          <path d="M4.8 11.3v5.1c0 1.6 3.2 2.9 7.2 2.9s7.2-1.3 7.2-2.9v-5.1c0 1.6-3.2 2.9-7.2 2.9s-7.2-1.3-7.2-2.9z" fill="#F29111" />
        </g>
      );

    case "redis":
      return (
        <g>
          <path d="M12 13.6L3 16.9l9 3.6 9-3.6-9-3.3z" fill="#A41E11" />
          <path d="M12 9.4L3 12.7l9 3.6 9-3.6-9-3.3z" fill="#DC382D" />
          <path d="M12 5L3 8.3l9 3.6 9-3.6L12 5z" fill="#EF4444" />
          <circle cx="12" cy="8.3" r="1.3" fill="#FFFFFF" />
        </g>
      );

    case "cloudflare":
      return (
        <g>
          <path d="M17.2 15.8H5.5a3.3 3.3 0 01-.4-6.6 5.2 5.2 0 019.9-1.1 3.7 3.7 0 012.2 7.7z" fill="#F38020" />
          <path d="M17.3 15.8h2.9a2.1 2.1 0 00.2-4.2 3.1 3.1 0 00-3.1-2.5c-.6 0-1.1.2-1.6.5a3.7 3.7 0 011.6 6.2z" fill="#FBAE40" />
        </g>
      );

    case "aws":
      return (
        <g>
          <path d="M12 3.5l7.2 3.8v7.4L12 18.5l-7.2-3.8V7.3L12 3.5z" fill="#FF9900" />
          <path d="M12 3.5l7.2 3.8L12 11.1 4.8 7.3 12 3.5z" fill="#FBBF24" />
          <path d="M5.5 18.2c3.8 2.4 9.2 2.4 13 0" stroke="#EA580C" strokeWidth="1.9" strokeLinecap="round" fill="none" />
          <path d="M16.6 17.5l2.3.5-.8 2.1" stroke="#EA580C" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </g>
      );

    case "stripe":
      return (
        <g>
          <rect x="3" y="3" width="18" height="18" rx="2" fill="#635BFF" />
          <path d="M11.1 9.6c0-.7.6-1 1.5-1 1.3 0 2.9.4 4.1 1.1V6.3C15.4 5.8 14 5.5 12.6 5.5c-3.1 0-5.1 1.6-5.1 4.3 0 4.2 5.8 3.5 5.8 5.3 0 .8-.7 1.1-1.7 1.1-1.5 0-3.4-.6-4.8-1.4v3.4c1.6.7 3.2 1 4.8 1 3.2 0 5.3-1.6 5.3-4.3 0-4.5-5.8-3.7-5.8-5.3z" fill="#FFFFFF" />
        </g>
      );

    case "1password":
      return (
        <g>
          <circle cx="12" cy="12" r="9.4" fill="#0094F5" />
          <circle cx="12" cy="12" r="6.5" fill="#FFFFFF" />
          <circle cx="12" cy="12" r="4.2" fill="#1D4ED8" />
          <rect x="10.8" y="8.4" width="2.4" height="7.2" rx="1" fill="#FFFFFF" />
        </g>
      );

    case "twilio":
      return (
        <g>
          <circle cx="12" cy="12" r="9.2" stroke="#F22F46" strokeWidth="2.4" fill="none" />
          <circle cx="9.2" cy="9.2" r="1.9" fill="#F22F46" />
          <circle cx="14.8" cy="9.2" r="1.9" fill="#F22F46" />
          <circle cx="9.2" cy="14.8" r="1.9" fill="#F22F46" />
          <circle cx="14.8" cy="14.8" r="1.9" fill="#F22F46" />
        </g>
      );

    case "box":
      return (
        <g>
          <rect x="2.8" y="4.5" width="18.4" height="15" rx="2" fill="#0061D5" />
          <circle cx="8.2" cy="12" r="2.7" stroke="#FFFFFF" strokeWidth="1.9" fill="none" />
          <circle cx="15.8" cy="12" r="2.7" stroke="#FFFFFF" strokeWidth="1.9" fill="none" />
        </g>
      );

    case "solana": {
      const grad = `${uid}-sol`;
      return (
        <g>
          <defs>
            <linearGradient id={grad} x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#00FFA3" />
              <stop offset="50%" stopColor="#03E1FF" />
              <stop offset="100%" stopColor="#DC1FFF" />
            </linearGradient>
          </defs>
          <path d="M5.6 6.2L7.7 4h12.2c.4 0 .6.5.3.8l-2.1 2.2H5.9c-.4 0-.6-.5-.3-.8z" fill={`url(#${grad})`} />
          <path d="M18.4 10.7l-2.1-2.2H4.1c-.4 0-.6.5-.3.8l2.1 2.2h12.2c.4 0 .6-.5.3-.8z" fill={`url(#${grad})`} />
          <path d="M5.6 17.8l2.1-2.2h12.2c.4 0 .6.5.3.8l-2.1 2.2H5.9c-.4 0-.6-.5-.3-.8z" fill={`url(#${grad})`} />
        </g>
      );
    }

    case "ethereum":
      return (
        <g>
          <path d="M12 2.4L6.2 12.1 12 15.5V2.4z" fill="#8C9EFF" />
          <path d="M12 2.4l5.8 9.7L12 15.5V2.4z" fill="#627EEA" />
          <path d="M12 16.9L6.2 13.5 12 21.6v-4.7z" fill="#8C9EFF" />
          <path d="M12 16.9l5.8-3.4L12 21.6v-4.7z" fill="#4F46E5" />
        </g>
      );

    case "polymarket":
      return (
        <g>
          <rect x="3" y="3" width="18" height="18" rx="2" fill="#2E5CFF" />
          <path d="M7.5 16.8V7.2l9 4.8-9 4.8z" stroke="#FFFFFF" strokeWidth="1.9" strokeLinejoin="round" fill="none" />
          <circle cx="15.8" cy="12" r="1.4" fill="#38BDF8" />
        </g>
      );

    case "youtube":
      return (
        <g>
          <rect x="2.2" y="5.4" width="19.6" height="13.2" rx="4" fill="#FF0000" />
          <path d="M10.1 9.1l5.4 2.9-5.4 2.9V9.1z" fill="#FFFFFF" />
        </g>
      );

    case "bilibili":
      return (
        <g>
          <path d="M8 3.6l2.3 2.6M16 3.6l-2.3 2.6" stroke="#FB7299" strokeWidth="1.7" strokeLinecap="round" />
          <rect x="3" y="6.2" width="18" height="13.2" rx="4" fill="#00A1D6" />
          <rect x="5.4" y="8.4" width="13.2" height="8.8" rx="2" fill="#FFFFFF" />
          <path d="M8.5 11.4v2.6M15.5 11.4v2.6" stroke="#FB7299" strokeWidth="1.9" strokeLinecap="round" />
        </g>
      );

    case "x-social":
      return (
        <path
          d="M17.5 3.6h2.9l-6.4 7.3L21.5 20.4h-5.8l-4.6-6-5.2 6H3l6.8-7.8L2.6 3.6h6l4.1 5.5 4.8-5.5zm-1 15.1h1.6L7.6 5.2H5.9l10.6 13.5z"
          fill="var(--cat-ink)"
        />
      );

    case "reddit":
      return (
        <g>
          <circle cx="12" cy="12" r="9.4" fill="#FF4500" />
          <path d="M12.6 8.3l1-3.1 2.7.6" stroke="#FFFFFF" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          <circle cx="17.2" cy="6.1" r="1.2" fill="#FFFFFF" />
          <path d="M6.4 13.3a5.6 3.9 0 1011.2 0 5.6 3.9 0 10-11.2 0z" fill="#FFFFFF" />
          <circle cx="10" cy="12.9" r="1" fill="#FF4500" />
          <circle cx="14" cy="12.9" r="1" fill="#FF4500" />
          <path d="M10.1 15.2c1 .7 2.8.7 3.8 0" stroke="#FF4500" strokeWidth="1.2" strokeLinecap="round" fill="none" />
        </g>
      );

    case "spotify":
      return (
        <g>
          <circle cx="12" cy="12" r="9.4" fill="#1DB954" />
          <path d="M7.2 9.4c3.1-.9 6.8-.7 9.6.9M7.9 12.6c2.6-.7 5.6-.5 8 .8M8.6 15.6c2.1-.5 4.5-.3 6.4.7" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" fill="none" />
        </g>
      );

    case "arxiv":
      return (
        <g>
          <rect x="4" y="3" width="16" height="18" rx="2" fill="#B31B1B" />
          <path d="M8 7.5l8 9M16 7.5l-8 9" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" />
          <circle cx="16.5" cy="6.8" r="1.4" fill="#FCA5A5" />
        </g>
      );

    case "maps":
      return (
        <g>
          <path d="M12 2.6c-3.9 0-7 3-7 6.8 0 4.8 5.8 10.6 6.4 11.2.3.3.9.3 1.2 0 .6-.6 6.4-6.4 6.4-11.2 0-3.8-3.1-6.8-7-6.8z" fill="#EA4335" />
          <path d="M12 2.6c3.9 0 7 3 7 6.8 0 1.7-.6 3.5-1.6 5.1L12 9.4V2.6z" fill="#4285F4" />
          <path d="M5 9.4c0 1.7.6 3.5 1.6 5.1l5.4 6.1 5.4-6.1L12 9.4H5z" fill="#34A853" />
          <path d="M12 2.6v6.8H5c0-3.8 3.1-6.8 7-6.8z" fill="#FBBC04" />
          <circle cx="12" cy="9.4" r="2.7" fill="#FFFFFF" />
        </g>
      );

    case "minecraft":
      return (
        <g>
          <rect x="3.5" y="3.5" width="17" height="17" rx="2" fill="#8B5A2B" />
          <path d="M3.5 5.5a2 2 0 012-2h13a2 2 0 012 2v4.3h-3.2v2.2h-2.8V9.8h-5v2.2H6.7V9.8H3.5V5.5z" fill="#52A535" />
          <rect x="7" y="13.5" width="3" height="3" fill="#6D431D" />
          <rect x="14" y="15" width="3" height="2.5" fill="#6D431D" />
        </g>
      );
  }
}
