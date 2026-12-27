import { forwardRef, useId } from "react";
import { AiModelIcon } from "../icons/ai-model";
import { renderModelBrandGlyph } from "./model-glyphs";
import { resolveModelBrand } from "./resolve-model-brand";
import type { ModelBrandIconProps } from "./types";

export const ModelBrandIcon = forwardRef<SVGSVGElement, ModelBrandIconProps>(
  function ModelBrandIcon(
    {
      brand,
      model,
      provider,
      baseUrl,
      size = 16,
      variant = "color",
      color,
      width,
      height,
      className,
      style,
      role,
      "aria-hidden": ariaHidden,
      ...rest
    },
    ref,
  ) {
    const uid = useId();
    const resolvedBrand =
      brand ?? resolveModelBrand({ model, provider, baseUrl });

    if (resolvedBrand === "unknown") {
      return (
        <AiModelIcon
          ref={ref}
          size={size}
          color={color}
          width={width}
          height={height}
          className={className}
          style={style}
          role={role}
          aria-hidden={ariaHidden}
          data-model-brand="unknown"
          {...rest}
        />
      );
    }

    const hasAccessibleLabel = Boolean(
      rest["aria-label"] || rest["aria-labelledby"],
    );
    const resolvedAriaHidden =
      ariaHidden !== undefined
        ? ariaHidden
        : hasAccessibleLabel
          ? undefined
          : true;
    const resolvedRole = role ?? (hasAccessibleLabel ? "img" : undefined);

    return (
      <svg
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        width={width ?? size}
        height={height ?? size}
        viewBox="0 0 24 24"
        fill="none"
        color={color}
        className={className}
        style={style}
        role={resolvedRole}
        aria-hidden={resolvedAriaHidden}
        data-model-brand={resolvedBrand}
        data-brand-variant={variant}
        {...rest}
      >
        {renderModelBrandGlyph(resolvedBrand, variant, uid)}
      </svg>
    );
  },
);

ModelBrandIcon.displayName = "ModelBrandIcon";

/** Convenience alias matching sidebar / session-row naming ("ModelFamilyIcon"). */
export const ModelFamilyIcon = ModelBrandIcon;
