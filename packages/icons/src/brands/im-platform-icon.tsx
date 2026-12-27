import { forwardRef, useId } from "react";
import { ImChatBubbleIcon } from "../icons/im-chat-bubble";
import { renderImPlatformGlyph } from "./im-glyphs";
import { resolveImPlatform } from "./resolve-model-brand";
import type { ImPlatformIconProps } from "./types";

export const ImPlatformIcon = forwardRef<SVGSVGElement, ImPlatformIconProps>(
  function ImPlatformIcon(
    {
      platform,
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
    const resolved = resolveImPlatform(platform);

    if (!resolved) {
      return (
        <ImChatBubbleIcon
          ref={ref}
          size={size}
          color={color}
          width={width}
          height={height}
          className={className}
          style={style}
          role={role}
          aria-hidden={ariaHidden}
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
        data-im-platform={resolved}
        data-brand-variant={variant}
        {...rest}
      >
        {renderImPlatformGlyph(resolved, variant, uid)}
      </svg>
    );
  },
);

ImPlatformIcon.displayName = "ImPlatformIcon";
