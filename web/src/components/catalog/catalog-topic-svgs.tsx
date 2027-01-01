import type { ReactNode } from "react";
import type { CatalogTopicSvgId } from "./catalog-icon-types";

/**
 * Colorful multi-tone topic illustrations covering all 26 live CN Curated Skills,
 * major Hermes capabilities, and category fallback tiles (24x24 optical grid).
 */
export function renderCatalogTopicSvg(id: CatalogTopicSvgId, uid: string): ReactNode {
  switch (id) {
    // ── 26 CN Curated Skills & Dedicated Topics ────────────────────────
    case "merge-arbiter":
      return (
        <g>
          <path d="M6.5 6v12M6.5 14c0-3.2 5.5-2.5 5.5-6M17.5 6v6c0 2.8-5.5 2.4-5.5 6" stroke="#7C3AED" strokeWidth="2" strokeLinecap="round" fill="none" />
          <circle cx="6.5" cy="5.8" r="2.2" fill="#10B981" />
          <circle cx="17.5" cy="5.8" r="2.2" fill="#F59E0B" />
          <path d="M12 15.2l2.6 2.6-2.6 2.6-2.6-2.6 2.6-2.6z" fill="#6366F1" />
        </g>
      );

    case "comic":
      return (
        <g>
          <rect x="2.8" y="3.2" width="8.5" height="8.2" rx="1.5" fill="#FACC15" />
          <rect x="12.7" y="3.2" width="8.5" height="8.2" rx="1.5" fill="#38BDF8" />
          <rect x="2.8" y="12.6" width="18.4" height="8.2" rx="1.5" fill="#FB7185" />
          <path d="M5.5 7.4l1.7-2 1.2 1.4 1.3-1.2-.5 2.8-3.7-1z" fill="#EF4444" />
          <circle cx="17" cy="7.3" r="1.9" fill="#FFFFFF" />
          <path d="M6.2 16.7h11.6" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" />
        </g>
      );

    case "blogwatcher":
      return (
        <g>
          <path d="M2.6 12s3.5-5.6 9.4-5.6 9.4 5.6 9.4 5.6-3.5 5.6-9.4 5.6-9.4-5.6-9.4-5.6z" fill="#FEF3C7" stroke="#F97316" strokeWidth="1.6" />
          <circle cx="12" cy="12" r="3.4" fill="#EA580C" />
          <circle cx="13.2" cy="10.8" r="1.1" fill="#FFFFFF" />
          <path d="M16.5 4.2a5.2 5.2 0 013.8 3.8" stroke="#F97316" strokeWidth="1.6" strokeLinecap="round" fill="none" />
        </g>
      );

    case "code-wiki":
      return (
        <g>
          <path d="M3 5.5a2 2 0 012-2h5.5c1.1 0 1.5.7 1.5 1.5v14.8c0-.8-.9-1.5-2-1.5H5a2 2 0 01-2-2V5.5z" fill="#4F46E5" />
          <path d="M21 5.5a2 2 0 00-2-2h-5.5c-1.1 0-1.5.7-1.5 1.5v14.8c0-.8.9-1.5 2-1.5H19a2 2 0 002-2V5.5z" fill="#818CF8" />
          <path d="M7.8 9.2L5.8 11l2 1.8M16.2 9.2l2 1.8-2 1.8" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          <path d="M14.5 3.5h3v4l-1.5-1-1.5 1v-4z" fill="#FBBF24" />
        </g>
      );

    case "ideation":
      return (
        <g>
          <path d="M12 4.2a5.8 5.8 0 00-3.8 10.2c.6.5 1 1.2 1.1 2h5.4c.1-.8.5-1.5 1.1-2A5.8 5.8 0 0012 4.2z" fill="#F59E0B" />
          <path d="M9.6 18.2h4.8v1.2a1.2 1.2 0 01-1.2 1.2h-2.4a1.2 1.2 0 01-1.2-1.2v-1.2z" fill="#6366F1" />
          <path d="M12 1.8v1.3M4.4 5.2l1 1M19.6 5.2l-1 1M2.8 11h1.5M19.7 11h1.5" stroke="#EC4899" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="12" cy="9.8" r="2" fill="#FEF08A" />
        </g>
      );

    case "questionnaire":
      return (
        <g>
          <rect x="4.2" y="4.2" width="15.6" height="17" rx="2" fill="#0EA5E9" />
          <rect x="8.2" y="2.4" width="7.6" height="3.2" rx="1.2" fill="#1D4ED8" />
          <path d="M7.6 10.6l1.3 1.3 2.3-2.5M7.6 15.6l1.3 1.3 2.3-2.5" stroke="#86EFAC" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          <path d="M13.2 10.6h3.8M13.2 15.6h3.8" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" />
        </g>
      );

    case "design-md":
      return (
        <g>
          <rect x="3" y="4.2" width="18" height="15.6" rx="2" fill="#EC4899" />
          <path d="M3 6.2a2 2 0 012-2h7v15.6H5a2 2 0 01-2-2V6.2z" fill="#8B5CF6" />
          <path d="M6.2 15V9l2.4 3.2L11 9v6" stroke="#FFFFFF" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          <circle cx="16.4" cy="9.4" r="1.8" fill="#FDE047" />
          <path d="M16.4 13v3.2m0 0l-1.5-1.4m1.5 1.4l1.5-1.4" stroke="#FFFFFF" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );

    case "typography":
      return (
        <g>
          <path d="M4.2 17.5L8.4 6.8h2l4.2 10.7h-2.1l-.9-2.4H7.2l-.9 2.4H4.2zm3.7-4.1h3l-1.5-4.1-1.5 4.1z" fill="#7C3AED" />
          <path d="M14.5 14.5l4.2-8.2 2.4 1.3-4.2 8.2-2.8 1.5.4-2.8z" fill="#F97316" />
          <circle cx="15.4" cy="18.2" r="1.3" fill="#EC4899" />
        </g>
      );

    case "workflow":
      return (
        <g>
          <path d="M8.5 7.5h4.5c1.5 0 2 1 2 2.5v4c0 1.5.5 2.5 2 2.5h1M8.5 16.5h4.5" stroke="#0EA5E9" strokeWidth="1.8" strokeLinecap="round" fill="none" />
          <rect x="3" y="4.5" width="6" height="6" rx="1.5" fill="#2563EB" />
          <rect x="3" y="13.5" width="6" height="6" rx="1.5" fill="#10B981" />
          <rect x="15" y="13.5" width="6" height="6" rx="1.5" fill="#8B5CF6" />
          <circle cx="18" cy="7.5" r="2.8" fill="#F59E0B" />
        </g>
      );

    case "grill-me":
      return (
        <g>
          <path d="M12.2 2.6c1.1 2.4-.7 4.2-.7 5.8 0 1 .7 1.7 1.5 1.7 1.1 0 1.9-1.1 2-2.7 2.5 1.7 4 4.3 4 7.1a7 7 0 11-14 0c0-3.4 2.3-6.5 4.9-8.8.8-.7 1.7-1.9 2.3-3.1z" fill="#F97316" />
          <path d="M12 10.6c1.8 1.5 2.8 3.2 2.8 4.8a2.8 2.8 0 11-5.6 0c0-1.6 1-3.3 2.8-4.8z" fill="#FDE047" />
          <circle cx="12" cy="16.2" r="1.2" fill="#DC2626" />
        </g>
      );

    case "hermes-skill": {
      const grad = `${uid}-hsk`;
      return (
        <g>
          <defs>
            <linearGradient id={grad} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#FF7A3D" />
              <stop offset="100%" stopColor="#D946EF" />
            </linearGradient>
          </defs>
          <path d="M12 2.8l8 4.6v9.2l-8 4.6-8-4.6V7.4l8-4.6z" fill={`url(#${grad})`} />
          <path d="M12 6.8l1.2 3.3 3.3 1.2-3.3 1.2-1.2 3.3-1.2-3.3-3.3-1.2 3.3-1.2L12 6.8z" fill="#FFFFFF" />
        </g>
      );
    }

    case "dashboard":
      return (
        <g>
          <rect x="2.8" y="3.8" width="18.4" height="16.4" rx="2" fill="#0F766E" />
          <rect x="5.4" y="12.2" width="2.8" height="5.2" rx="1" fill="#34D399" />
          <rect x="10.2" y="9.4" width="2.8" height="8" rx="1" fill="#38BDF8" />
          <rect x="15" y="7.2" width="2.8" height="10.2" rx="1" fill="#FBBF24" />
          <circle cx="17.8" cy="6.2" r="2.2" fill="#EF4444" stroke="#FFFFFF" strokeWidth="1" />
        </g>
      );

    case "mcp":
      return (
        <g>
          <path d="M7.5 16.5L16.5 7.5" stroke="#0284C7" strokeWidth="2.2" strokeLinecap="round" />
          <path d="M12.5 5.2l3.8-2.2a2.2 2.2 0 013.1 3.1l-2.2 3.8-4.7-4.7z" fill="#0EA5E9" />
          <path d="M11.5 18.8l-3.8 2.2a2.2 2.2 0 01-3.1-3.1l2.2-3.8 4.7 4.7z" fill="#6366F1" />
          <circle cx="12" cy="12" r="2.4" fill="#14B8A6" stroke="#FFFFFF" strokeWidth="1.2" />
        </g>
      );

    case "flashcards":
      return (
        <g>
          <rect x="5.5" y="3.2" width="15" height="12.5" rx="2" fill="#F59E0B" transform="rotate(6 13 9.5)" />
          <rect x="3.5" y="6.8" width="15.5" height="13.2" rx="2" fill="#0EA5E9" />
          <path d="M11.2 10.2l.9 2 2.2.3-1.6 1.5.4 2.2-1.9-1.1-1.9 1.1.4-2.2-1.6-1.5 2.2-.3.9-2z" fill="#FEF08A" />
        </g>
      );

    case "one-three-one":
      return (
        <g>
          <rect x="3" y="3.5" width="4.5" height="17" rx="1.5" fill="#2563EB" />
          <rect x="9.7" y="3.5" width="4.6" height="4.6" rx="1.2" fill="#F59E0B" />
          <rect x="9.7" y="9.7" width="4.6" height="4.6" rx="1.2" fill="#EC4899" />
          <rect x="9.7" y="15.9" width="4.6" height="4.6" rx="1.2" fill="#8B5CF6" />
          <rect x="16.5" y="7.5" width="4.5" height="9" rx="1.5" fill="#10B981" />
        </g>
      );

    case "page-agent":
      return (
        <g>
          <rect x="2.8" y="3.8" width="18.4" height="14.4" rx="2" fill="#2563EB" />
          <rect x="4.6" y="7.6" width="14.8" height="8.8" rx="1" fill="#EFF6FF" />
          <circle cx="5.4" cy="5.7" r="0.8" fill="#F87171" />
          <circle cx="7.8" cy="5.7" r="0.8" fill="#FBBF24" />
          <circle cx="10.2" cy="5.7" r="0.8" fill="#34D399" />
          <path d="M12.6 10.6l6.8 3.2-3 1.2-1.3 3.1-2.5-7.5z" fill="#F97316" stroke="#FFFFFF" strokeWidth="1" strokeLinejoin="round" />
        </g>
      );

    case "pr-lens":
      return (
        <g>
          <circle cx="10.5" cy="10.5" r="6.8" fill="#EDE9FE" stroke="#7C3AED" strokeWidth="2" />
          <path d="M15.6 15.6l4.6 4.6" stroke="#7C3AED" strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="8.2" cy="8.2" r="1.5" fill="#10B981" />
          <circle cx="8.2" cy="13" r="1.5" fill="#10B981" />
          <circle cx="12.8" cy="12.5" r="1.5" fill="#3B82F6" />
          <path d="M8.2 9.7v1.8M9.5 8.5c2 0 3.3 1 3.3 2.5" stroke="#6D28D9" strokeWidth="1.4" strokeLinecap="round" fill="none" />
        </g>
      );

    case "rss-feeds":
      return (
        <g>
          <rect x="3" y="3" width="18" height="18" rx="4" fill="#F97316" />
          <circle cx="7.8" cy="16.2" r="1.8" fill="#FFFFFF" />
          <path d="M6.5 11.4a6.2 6.2 0 016.1 6.1M6.5 7.2a10.4 10.4 0 0110.3 10.3" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" fill="none" />
        </g>
      );

    case "wizard":
      return (
        <g>
          <rect x="3" y="5" width="18" height="14.5" rx="2" fill="#1E293B" />
          <path d="M6.5 10.4l2.4 2-2.4 2M10.8 14.4h3.5" stroke="#38BDF8" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          <path d="M17.2 2.4l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z" fill="#FACC15" />
        </g>
      );

    case "simple-english":
      return (
        <g>
          <rect x="3" y="4" width="18" height="16" rx="2" fill="#0284C7" />
          <path d="M6.2 14.8l2.2-5.6h1.2l2.2 5.6h-1.3l-.4-1.2H7.9l-.4 1.2H6.2zm2.1-2.2h1.4L9 10.5l-.7 2.1z" fill="#FFFFFF" />
          <path d="M13 12h4.8m0 0l-1.7-1.7M17.8 12l-1.7 1.7" stroke="#86EFAC" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );

    case "content-calendar":
      return (
        <g>
          <rect x="3" y="4.8" width="18" height="16" rx="2" fill="#FFF1F2" stroke="#F43F5E" strokeWidth="1.4" />
          <path d="M3 6.8a2 2 0 012-2h14a2 2 0 012 2v2.4H3V6.8z" fill="#F43F5E" />
          <path d="M8 3.2v3M16 3.2v3" stroke="#E11D48" strokeWidth="1.8" strokeLinecap="round" />
          <rect x="5.8" y="11.6" width="5" height="2.6" rx="1" fill="#3B82F6" />
          <rect x="12.2" y="11.6" width="6" height="2.6" rx="1" fill="#F59E0B" />
          <rect x="5.8" y="15.8" width="8.2" height="2.6" rx="1" fill="#10B981" />
        </g>
      );

    case "audio-spectrum":
      return (
        <g>
          <rect x="3.2" y="10.5" width="2.6" height="6.8" rx="1.2" fill="#06B6D4" />
          <rect x="7" y="6.2" width="2.6" height="11.6" rx="1.2" fill="#3B82F6" />
          <rect x="10.7" y="3.8" width="2.6" height="16.4" rx="1.2" fill="#8B5CF6" />
          <rect x="14.4" y="7.5" width="2.6" height="10.2" rx="1.2" fill="#EC4899" />
          <rect x="18.2" y="10" width="2.6" height="7.4" rx="1.2" fill="#F59E0B" />
        </g>
      );

    case "subagents":
      return (
        <g>
          <path d="M12 8.2v3.6M12 11.8L6.2 16M12 11.8l5.8 4.2" stroke="#6366F1" strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="12" cy="6.2" r="3" fill="#4F46E5" />
          <circle cx="5.8" cy="17.2" r="2.6" fill="#06B6D4" />
          <circle cx="12" cy="18.2" r="2.6" fill="#10B981" />
          <circle cx="18.2" cy="17.2" r="2.6" fill="#F59E0B" />
        </g>
      );

    case "kanban":
      return (
        <g>
          <rect x="3" y="4" width="5" height="16" rx="1.5" fill="#3B82F6" />
          <rect x="9.5" y="4" width="5" height="11.5" rx="1.5" fill="#F59E0B" />
          <rect x="16" y="4" width="5" height="14" rx="1.5" fill="#10B981" />
        </g>
      );

    case "wander-memory":
      return (
        <g>
          <path d="M6 15.6l6-9.1 6.2 5.4-5.4 6.9-6.8-3.2z" stroke="#818CF8" strokeWidth="1.9" fill="none" strokeLinejoin="round" />
          <path d="M12 6.5l.8 12.3" stroke="#38BDF8" strokeWidth="1.7" />
          <circle cx="12" cy="6.4" r="2.8" fill="#6366F1" />
          <circle cx="6" cy="15.6" r="2.3" fill="#06B6D4" />
          <circle cx="18.2" cy="11.9" r="2.4" fill="#F59E0B" />
          <circle cx="12.8" cy="18.6" r="2.1" fill="#EC4899" />
        </g>
      );

    case "webhook":
      return (
        <g>
          <path d="M12 5.2a3.2 3.2 0 113.1 4l-3.1 5.4M7.2 15.5a3.2 3.2 0 112.1 2.9h6.2M16.8 15.5a3.2 3.2 0 11-2-3" stroke="#EA580C" strokeWidth="1.8" strokeLinecap="round" fill="none" />
          <circle cx="12" cy="6.4" r="2" fill="#F97316" />
          <circle cx="7.4" cy="16.4" r="2" fill="#3B82F6" />
          <circle cx="16.6" cy="16.4" r="2" fill="#10B981" />
        </g>
      );

    case "email":
      return (
        <g>
          <rect x="2.8" y="5.2" width="18.4" height="13.6" rx="2" fill="#3B82F6" />
          <path d="M3.6 6.4l8.4 6.4 8.4-6.4" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          <circle cx="18.4" cy="6.4" r="2.6" fill="#EF4444" stroke="#FFFFFF" strokeWidth="1" />
        </g>
      );

    case "smart-home":
      return (
        <g>
          <path d="M12 3.5a6 6 0 00-4 10.5c.6.6 1 1.4 1 2.2h6c0-.8.4-1.6 1-2.2a6 6 0 00-4-10.5z" fill="#F97316" />
          <circle cx="12" cy="9.4" r="2.8" fill="#FEF08A" />
          <rect x="9.5" y="17.6" width="5" height="2.4" rx="1" fill="#6366F1" />
        </g>
      );

    case "pixel-art":
      return (
        <g>
          <rect x="4" y="4" width="5" height="5" rx="0.8" fill="#EC4899" />
          <rect x="9.5" y="4" width="5" height="5" rx="0.8" fill="#F59E0B" />
          <rect x="15" y="4" width="5" height="5" rx="0.8" fill="#38BDF8" />
          <rect x="4" y="9.5" width="5" height="5" rx="0.8" fill="#8B5CF6" />
          <rect x="9.5" y="9.5" width="5" height="5" rx="0.8" fill="#10B981" />
          <rect x="15" y="9.5" width="5" height="5" rx="0.8" fill="#EF4444" />
          <rect x="9.5" y="15" width="5" height="5" rx="0.8" fill="#3B82F6" />
        </g>
      );

    // ── Category Illustrated Fallbacks ─────────────────────────────────
    case "cat-agents":
      return (
        <g>
          <rect x="4" y="6.2" width="16" height="12.6" rx="4" fill="#7C3AED" />
          <path d="M12 3.2v3" stroke="#A78BFA" strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="12" cy="3" r="1.5" fill="#FACC15" />
          <circle cx="9.2" cy="12" r="1.6" fill="#38BDF8" />
          <circle cx="14.8" cy="12" r="1.6" fill="#34D399" />
          <path d="M9.5 15.6h5" stroke="#FFFFFF" strokeWidth="1.5" strokeLinecap="round" />
        </g>
      );

    case "cat-creative":
      return (
        <g>
          <path d="M12 3.2a8.8 8.8 0 000 17.6c1.5 0 2.4-.8 2.4-1.9 0-.6-.2-1-.4-1.3-.3-.3-.4-.7-.4-1.1 0-.9.7-1.6 1.6-1.6h2c2.1 0 3.6-1.6 3.6-3.7 0-4.5-3.9-8-8.8-8z" fill="#EC4899" />
          <circle cx="8" cy="10.2" r="1.5" fill="#FEF08A" />
          <circle cx="11.5" cy="7.5" r="1.5" fill="#38BDF8" />
          <circle cx="15.8" cy="9.2" r="1.5" fill="#34D399" />
          <circle cx="8.8" cy="14.8" r="1.5" fill="#FFFFFF" />
        </g>
      );

    case "cat-code":
      return (
        <g>
          <rect x="2.8" y="4.2" width="18.4" height="15.6" rx="2" fill="#2563EB" />
          <path d="M8.8 9.2L5.8 12l3 2.8M15.2 9.2l3 2.8-3 2.8" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          <path d="M13 8.5l-2 7" stroke="#FDE047" strokeWidth="1.8" strokeLinecap="round" />
        </g>
      );

    case "cat-productivity":
      return (
        <g>
          <rect x="3.5" y="3.5" width="17" height="17" rx="4" fill="#0D9488" />
          <path d="M8 12.2l2.8 2.8 5.4-5.8" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          <circle cx="17.8" cy="6.2" r="2" fill="#FACC15" />
        </g>
      );

    case "cat-data":
      return (
        <g>
          <rect x="3.5" y="13.5" width="3.8" height="6.8" rx="1" fill="#38BDF8" />
          <rect x="10.1" y="9.2" width="3.8" height="11.1" rx="1" fill="#6366F1" />
          <rect x="16.7" y="4.5" width="3.8" height="15.8" rx="1" fill="#10B981" />
          <path d="M5.4 10.6l6.6-4.2 6.6-2.4" stroke="#F59E0B" strokeWidth="1.8" strokeLinecap="round" fill="none" />
        </g>
      );

    case "cat-research":
      return (
        <g>
          <circle cx="10.6" cy="10.6" r="6.4" fill="#E0F2FE" stroke="#0284C7" strokeWidth="2" />
          <path d="M15.4 15.4l4.8 4.8" stroke="#0284C7" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M10.6 7.4l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z" fill="#F59E0B" />
        </g>
      );

    case "cat-communication":
      return (
        <g>
          <path d="M4 5.2h11a2 2 0 012 2v6.6a2 2 0 01-2 2H8.4L4.8 18.6v-2.8H4a2 2 0 01-2-2V7.2a2 2 0 012-2z" fill="#10B981" />
          <path d="M10 10.2h10a2 2 0 012 2v5.4a2 2 0 01-2 2h-.8v2.2l-3-2.2H10a2 2 0 01-2-2v-5.4a2 2 0 012-2z" fill="#3B82F6" />
          <circle cx="12.5" cy="14.8" r="1" fill="#FFFFFF" />
          <circle cx="15.5" cy="14.8" r="1" fill="#FFFFFF" />
          <circle cx="18.5" cy="14.8" r="1" fill="#FFFFFF" />
        </g>
      );

    case "cat-devops":
      return (
        <g>
          <circle cx="9.2" cy="12" r="5" stroke="#0891B2" strokeWidth="2.4" fill="none" />
          <circle cx="16.2" cy="12" r="4" stroke="#6366F1" strokeWidth="2.4" fill="none" />
          <circle cx="9.2" cy="12" r="1.8" fill="#06B6D4" />
          <circle cx="16.2" cy="12" r="1.5" fill="#818CF8" />
        </g>
      );

    case "cat-finance":
      return (
        <g>
          <rect x="3" y="4.5" width="18" height="15" rx="2" fill="#059669" />
          <path d="M6.2 15.2l4-4 3 2.4 4.8-5.2" stroke="#FEF08A" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          <path d="M14.8 8.4h3.2v3.2" stroke="#FEF08A" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </g>
      );

    case "cat-media":
      return (
        <g>
          <rect x="3" y="4.2" width="18" height="15.6" rx="4" fill="#E11D48" />
          <path d="M10 8.8l5.6 3.2-5.6 3.2V8.8z" fill="#FFFFFF" />
          <circle cx="18" cy="6.6" r="1.8" fill="#FBBF24" />
        </g>
      );

    case "cat-notes":
      return (
        <g>
          <rect x="4.2" y="3" width="15.6" height="18" rx="2" fill="#F59E0B" />
          <rect x="6.8" y="6" width="10.4" height="12" rx="1" fill="#FFFBEB" />
          <path d="M8.8 9.2h6.4M8.8 12.2h6.4M8.8 15.2h4" stroke="#D97706" strokeWidth="1.5" strokeLinecap="round" />
        </g>
      );

    case "cat-security":
      return (
        <g>
          <path d="M12 2.8l7.5 3.1v5.6c0 4.6-3.2 8.4-7.5 9.8-4.3-1.4-7.5-5.2-7.5-9.8V5.9L12 2.8z" fill="#DC2626" />
          <path d="M9.1 12.2l2 2 4-4.2" stroke="#FFFFFF" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </g>
      );

    case "cat-blockchain":
      return (
        <g>
          <path d="M12 3L19.5 7.3v8.7L12 20.4 4.5 16V7.3L12 3z" fill="#8B5CF6" />
          <path d="M12 3l7.5 4.3L12 11.7 4.5 7.3 12 3z" fill="#C4B5FD" />
          <path d="M12 11.7v8.7l7.5-4.4V7.3L12 11.7z" fill="#06B6D4" />
        </g>
      );

    case "cat-web":
      return (
        <g>
          <circle cx="12" cy="12" r="8.8" fill="#2563EB" />
          <ellipse cx="12" cy="12" rx="4" ry="8" stroke="#93C5FD" strokeWidth="1.4" fill="none" />
          <path d="M3.6 9.2h16.8M3.6 14.8h16.8" stroke="#93C5FD" strokeWidth="1.4" />
        </g>
      );

    case "cat-health":
      return (
        <g>
          <path d="M12 20.2s-7.8-4.9-7.8-10.3a4.6 4.6 0 018-3.1 4.6 4.6 0 017.6 3.1c0 5.4-7.8 10.3-7.8 10.3z" fill="#F43F5E" />
          <path d="M7.5 11.8h2.2l1.2-2.6 2 5 1.2-2.4h2.4" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </g>
      );

    case "cat-gaming":
      return (
        <g>
          <path d="M6.4 7.5h11.2c2.1 0 3.7 1.8 3.5 4l-.6 4.2a2.6 2.6 0 01-4.3 1.6l-1.9-1.6H9.7l-1.9 1.6a2.6 2.6 0 01-4.3-1.6l-.6-4.2c-.2-2.2 1.4-4 3.5-4z" fill="#9333EA" />
          <path d="M7.5 11.5h3M9 10v3" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="15.2" cy="10.6" r="1" fill="#FACC15" />
          <circle cx="16.8" cy="12.2" r="1" fill="#34D399" />
        </g>
      );

    case "cat-social":
      return (
        <g>
          <path d="M4.2 10.5v3a1.5 1.5 0 001.5 1.5H8l8.8 3.8V5.2L8 9H5.7a1.5 1.5 0 00-1.5 1.5z" fill="#F43F5E" />
          <path d="M18.5 9.2a3.4 3.4 0 010 5.6" stroke="#FB923C" strokeWidth="1.8" strokeLinecap="round" fill="none" />
          <path d="M7.5 15l1.2 4.2h2.2L9.8 15H7.5z" fill="#FB7185" />
        </g>
      );

    case "cat-memory":
      return (
        <g>
          <circle cx="12" cy="12" r="8.8" fill="#4F46E5" />
          <circle cx="9.2" cy="9.6" r="2" fill="#38BDF8" />
          <circle cx="15.2" cy="9.8" r="1.8" fill="#FACC15" />
          <circle cx="12.2" cy="15.2" r="2" fill="#34D399" />
          <path d="M9.2 9.6l6 .2-3 5.4-3-5.6z" stroke="#FFFFFF" strokeWidth="1.2" fill="none" opacity="0.85" />
        </g>
      );

    case "cat-platforms":
      return (
        <g>
          <rect x="3" y="3.5" width="7.8" height="7.8" rx="2" fill="#3B82F6" />
          <rect x="13.2" y="3.5" width="7.8" height="7.8" rx="2" fill="#10B981" />
          <rect x="3" y="13" width="7.8" height="7.8" rx="2" fill="#F59E0B" />
          <rect x="13.2" y="13" width="7.8" height="7.8" rx="2" fill="#8B5CF6" />
        </g>
      );

    case "cat-desktop":
      return (
        <g>
          <rect x="2.8" y="4.2" width="18.4" height="12.6" rx="2" fill="#2563EB" />
          <rect x="4.8" y="6.4" width="14.4" height="8.2" rx="1" fill="#DBEAFE" />
          <path d="M8.8 19.8h6.4M12 16.8v3" stroke="#3B82F6" strokeWidth="2" strokeLinecap="round" />
          <circle cx="7.4" cy="9.4" r="1.2" fill="#F97316" />
          <rect x="10" y="8.4" width="6.6" height="2" rx="0.8" fill="#3B82F6" />
        </g>
      );

    case "cat-automation":
      return (
        <g>
          <circle cx="12" cy="12" r="9" fill="#F59E0B" />
          <path d="M13 5.4L7.4 13h4.2l-.8 5.6 5.8-7.6h-4.2l.6-5.6z" fill="#FFFFFF" />
        </g>
      );

    case "cat-models":
      return (
        <g>
          <path d="M12 2.8l8.2 4.6-8.2 4.6-8.2-4.6L12 2.8z" fill="#A855F7" />
          <path d="M3.8 12l8.2 4.6 8.2-4.6" stroke="#6366F1" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          <path d="M3.8 16.2l8.2 4.6 8.2-4.6" stroke="#06B6D4" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </g>
      );

    case "cat-database":
      return (
        <g>
          <path d="M4.8 6.2a7.2 2.8 0 1014.4 0 7.2 2.8 0 10-14.4 0z" fill="#38BDF8" />
          <path d="M4.8 6.2v5.2c0 1.6 3.2 2.8 7.2 2.8s7.2-1.2 7.2-2.8V6.2c0 1.6-3.2 2.8-7.2 2.8s-7.2-1.2-7.2-2.8z" fill="#0284C7" />
          <path d="M4.8 11.4v5.2c0 1.6 3.2 2.8 7.2 2.8s7.2-1.2 7.2-2.8v-5.2c0 1.6-3.2 2.8-7.2 2.8s-7.2-1.2-7.2-2.8z" fill="#1D4ED8" />
        </g>
      );

    case "cat-testing":
      return (
        <g>
          <path d="M9.4 3.5h5.2M10.4 3.5v4.6l-4.9 8.4a2 2 0 001.7 3h9.6a2 2 0 001.7-3l-4.9-8.4V3.5" fill="#DCFCE7" stroke="#16A34A" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M7.6 14.5h8.8l1.6 2.6a1 1 0 01-.9 1.5H6.9a1 1 0 01-.9-1.5l1.6-2.6z" fill="#22C55E" />
          <circle cx="10.8" cy="12.2" r="1.1" fill="#16A34A" />
        </g>
      );

    case "cat-tools":
      return (
        <g>
          <path d="M14.7 6.3a4.6 4.6 0 00-5.4 6.1L4.2 17.5a1.8 1.8 0 002.5 2.5l5.1-5.1a4.6 4.6 0 006.1-5.4l-2.4 2.4-2.4-2.4 2.4-2.4z" fill="#EA580C" />
          <circle cx="17.2" cy="17.2" r="2.8" fill="#FBBF24" />
        </g>
      );

    case "cat-general": {
      const grad = `${uid}-gen`;
      return (
        <g>
          <defs>
            <linearGradient id={grad} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#6366F1" />
              <stop offset="50%" stopColor="#3B82F6" />
              <stop offset="100%" stopColor="#14B8A6" />
            </linearGradient>
          </defs>
          <path d="M12 2.8l2.5 6.7 6.7 2.5-6.7 2.5L12 21.2l-2.5-6.7L2.8 12l6.7-2.5L12 2.8z" fill={`url(#${grad})`} />
          <circle cx="12" cy="12" r="2.4" fill="#FFFFFF" />
        </g>
      );
    }
  }
}
