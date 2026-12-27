import { memo, useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { blobAvatar, type BlobSvgShape } from "@/lib/bots/blob-avatars";
import {
  blobPointerTracker,
  type BlobMotionState,
  type BlobMotionTier,
  type BlobTrackHandle,
} from "./blob-pointer-tracker";
import s from "./blob-avatar.module.css";

export type { BlobMotionState, BlobMotionTier } from "./blob-pointer-tracker";

export interface BlobAvatarProps {
  id: string;
  size?: number;
  state?: BlobMotionState;
  tier?: BlobMotionTier;
  /** 可传入外层行/卡片 ref，使鼠标移入整行即触发眼球追随与弹性歪头。 */
  trackRef?: RefObject<HTMLElement | null>;
  /** 群体错峰探头延迟（毫秒，例如群聊三团子 0 / 40 / 80）。 */
  enterDelayMs?: number;
  className?: string;
}

function renderShape(shape: BlobSvgShape, key: number) {
  if (shape.tag === "path") {
    return (
      <path
        key={key}
        d={shape.d}
        fill={shape.fill}
        stroke={shape.stroke}
        strokeWidth={shape.strokeWidth}
        strokeLinecap={shape.strokeLinecap as "round" | "butt" | "square" | "inherit" | undefined}
      />
    );
  }
  if (shape.tag === "circle") {
    return (
      <circle
        key={key}
        cx={shape.cx}
        cy={shape.cy}
        r={shape.r}
        fill={shape.fill}
        opacity={shape.opacity}
      />
    );
  }
  return (
    <ellipse
      key={key}
      cx={shape.cx}
      cy={shape.cy}
      rx={shape.rx}
      ry={shape.ry}
      fill={shape.fill}
      opacity={shape.opacity}
    />
  );
}

/**
 * 内置小团子内联分层头像组件：
 * - 直接内联渲染模块加载期解析好的身体、腮红/嘴部、左右眼与高光图层；
 * - 周期语义态走纯 CSS GPU 合成动画，交互目光追随与回弹接入单一全局指针调度器；
 * - 离开视口或标签隐藏自动暂停动画，完整尊重 `prefers-reduced-motion` 与全局动效设置。
 */
export const BlobAvatar = memo(function BlobAvatar({
  id,
  size = 28,
  state = "idle",
  tier = "static",
  trackRef,
  enterDelayMs = 0,
  className,
}: BlobAvatarProps) {
  const blob = blobAvatar(id);
  const { layers } = blob;

  const chipRef = useRef<HTMLSpanElement | null>(null);
  const bodyRef = useRef<SVGGElement | null>(null);
  const faceRef = useRef<SVGGElement | null>(null);
  const eyesRef = useRef<SVGGElement | null>(null);
  const eyeLeftRef = useRef<SVGGElement | null>(null);
  const eyeRightRef = useRef<SVGGElement | null>(null);
  const glintLeftRef = useRef<SVGGElement | null>(null);
  const glintRightRef = useRef<SVGGElement | null>(null);

  const handleRef = useRef<BlobTrackHandle | null>(null);
  const latestPropsRef = useRef({ layers, tier, state, enterDelayMs });
  latestPropsRef.current = { layers, tier, state, enterDelayMs };

  const needsVisibilityGuard =
    tier === "hero" || tier === "interactive" || state !== "idle";
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const chipEl = chipRef.current;
    if (!chipEl) return;
    const trackEl = trackRef?.current ?? chipEl;
    const handle = blobPointerTracker.register({
      chipEl,
      trackEl,
      refs: {
        body: bodyRef.current,
        face: faceRef.current,
        eyes: eyesRef.current,
        eyeLeft: eyeLeftRef.current,
        eyeRight: eyeRightRef.current,
        glintLeft: glintLeftRef.current,
        glintRight: glintRightRef.current,
      },
      ...latestPropsRef.current,
    });
    handleRef.current = handle;
    return () => {
      handleRef.current = null;
      handle.unregister();
    };
  }, [trackRef]);

  useEffect(() => {
    handleRef.current?.update({ layers, tier, state, enterDelayMs });
  }, [enterDelayMs, layers, state, tier]);

  useEffect(() => {
    if (!needsVisibilityGuard) {
      setVisible(true);
      return;
    }
    const chipEl = chipRef.current;
    if (!chipEl) return;
    return blobPointerTracker.observeVisibility(chipEl, setVisible);
  }, [needsVisibilityGuard]);

  const chipStyle = {
    width: size,
    height: size,
    "--blob-phase": layers.phaseSeed,
  } as CSSProperties;

  const leftEyeStyle = {
    "--eye-cx": `${layers.leftEye.cx}px`,
    "--eye-cy": `${layers.leftEye.cy}px`,
  } as CSSProperties;

  const rightEyeStyle = {
    "--eye-cx": `${layers.rightEye.cx}px`,
    "--eye-cy": `${layers.rightEye.cy}px`,
  } as CSSProperties;

  const chipClassName = className ? `${s.blobAvatar} ${className}` : s.blobAvatar;

  return (
    <span
      ref={chipRef}
      className={chipClassName}
      style={chipStyle}
      data-blob={blob.id}
      data-state={state}
      data-tier={tier}
      data-eye-kind={layers.eyeKind}
      data-size-compact={size <= 20 ? "true" : undefined}
      data-paused={needsVisibilityGuard && !visible ? "true" : undefined}
      aria-hidden="true"
    >
      <svg
        className={s.svg}
        viewBox="0 0 64 64"
        width={size}
        height={size}
        aria-hidden="true"
      >
        <g className={s.stateBody} data-part="body-state">
          <g ref={bodyRef} data-part="body">
            {layers.bodyShapes.map(renderShape)}
          </g>
        </g>
        <g className={s.stateFace} data-part="face-state">
          <g ref={faceRef} data-part="face">
            <g data-part="blush-mouth">
              {layers.blushShapes.map(renderShape)}
              {layers.mouthShapes.map(renderShape)}
            </g>
            <g className={s.stateEyes} data-part="eyes-state">
              <g ref={eyesRef} data-part="eyes">
                <g
                  className={s.eyeBlink}
                  data-eye-kind={layers.leftEye.kind}
                  style={leftEyeStyle}
                >
                  <g
                    ref={eyeLeftRef}
                    data-part="eye-left"
                    data-eye-kind={layers.leftEye.kind}
                  >
                    {renderShape(layers.leftEye.shape, 0)}
                    <g ref={glintLeftRef} data-part="glint-left">
                      {layers.leftEye.glintShapes.map(renderShape)}
                    </g>
                  </g>
                </g>
                <g
                  className={s.eyeBlink}
                  data-eye-kind={layers.rightEye.kind}
                  style={rightEyeStyle}
                >
                  <g
                    ref={eyeRightRef}
                    data-part="eye-right"
                    data-eye-kind={layers.rightEye.kind}
                  >
                    {renderShape(layers.rightEye.shape, 0)}
                    <g ref={glintRightRef} data-part="glint-right">
                      {layers.rightEye.glintShapes.map(renderShape)}
                    </g>
                  </g>
                </g>
              </g>
            </g>
          </g>
        </g>
      </svg>
    </span>
  );
});
