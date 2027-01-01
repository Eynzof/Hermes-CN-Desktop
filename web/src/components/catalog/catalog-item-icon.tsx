import { useId, useMemo, useState, type CSSProperties } from "react";
import { ImPlatformIcon, ModelBrandIcon } from "@hermes/icons";
import { CATALOG_ASSET_ICONS } from "./catalog-asset-icons";
import { renderCatalogBrandSvg } from "./catalog-brand-svgs";
import type { CatalogIconInput, CatalogIconSize } from "./catalog-icon-types";
import { renderCatalogTopicSvg } from "./catalog-topic-svgs";
import { isSafeCatalogImageUrl, resolveCatalogIcon } from "./resolve-catalog-icon";
import s from "./catalog-item-icon.module.css";

export interface CatalogItemIconProps extends CatalogIconInput {
  size?: CatalogIconSize;
  className?: string;
}

/**
 * Colorful app-style squircle icon for Skills Market, Official Skills, and Plugin cards.
 *
 * Resolution order:
 * 1. Valid `imageUrl` (`<img>` with instant `onError` fallback to Tier 2/3)
 * 2. Offline colorful brand / tool / curated-skill vector icon (zero network)
 * 3. Vibrant category-coded illustrated topic tile
 */
export function CatalogItemIcon({
  name,
  title,
  description,
  category,
  tags,
  imageUrl,
  size = 40,
  className,
}: CatalogItemIconProps) {
  const uid = useId();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  const safeImageUrl = useMemo(() => {
    const trimmed = (imageUrl ?? "").trim();
    return isSafeCatalogImageUrl(trimmed) ? trimmed : null;
  }, [imageUrl]);

  const showImage = Boolean(safeImageUrl && failedSrc !== safeImageUrl);

  const resolved = useMemo(
    () => resolveCatalogIcon({ name, title, description, category, tags }),
    [name, title, description, category, tags],
  );

  const glyphSize = size === 36 ? 20 : 24;
  const tileStyle = showImage
    ? undefined
    : ({ "--cat-accent": resolved.accent } as CSSProperties);

  const rootClassName = className ? `${s.tile} ${className}` : s.tile;

  return (
    <span
      className={rootClassName}
      style={tileStyle}
      data-size={size}
      data-image={showImage ? "true" : undefined}
      data-neutral={!showImage && resolved.neutral ? "true" : undefined}
      data-catalog-icon={showImage ? "image" : resolved.id}
      data-catalog-icon-tier={showImage ? "image" : resolved.tier}
      aria-hidden="true"
    >
      {showImage && safeImageUrl ? (
        <img
          src={safeImageUrl}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className={s.remoteImg}
          onError={() => setFailedSrc(safeImageUrl)}
        />
      ) : resolved.kind === "im" ? (
        <ImPlatformIcon
          platform={resolved.id}
          size={glyphSize}
          variant="color"
          className={s.glyph}
        />
      ) : resolved.kind === "model" ? (
        <ModelBrandIcon
          brand={resolved.id}
          size={glyphSize}
          variant="color"
          className={s.glyph}
        />
      ) : resolved.kind === "asset" ? (
        <img
          src={CATALOG_ASSET_ICONS[resolved.id].src}
          alt=""
          width={glyphSize}
          height={glyphSize}
          className={s.assetImg}
          data-mono={CATALOG_ASSET_ICONS[resolved.id].mono ? "true" : undefined}
        />
      ) : (
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width={glyphSize}
          height={glyphSize}
          viewBox="0 0 24 24"
          fill="none"
          className={s.glyph}
          aria-hidden="true"
        >
          {resolved.kind === "brand-svg"
            ? renderCatalogBrandSvg(resolved.id, uid)
            : renderCatalogTopicSvg(resolved.id, uid)}
        </svg>
      )}
    </span>
  );
}
