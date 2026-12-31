import { ImConnectIcon, ModelBrandIcon } from "@hermes/icons";
import {
  CapabilityBrandIcon,
  resolveCapabilityBrand,
} from "@/components/settings/capability-brand-icon";
import s from "./voice-brand-icon.module.css";

export interface VoiceBrandIconProps {
  providerId: string;
  size?: 16 | 20;
}

export function VoiceBrandIcon({ providerId, size = 20 }: VoiceBrandIconProps) {
  const key = providerId.trim().toLowerCase();
  if (key === "doubao" || key === "doubao-live" || key.includes("volc")) {
    return (
      <span className={s.wrap} data-size={size} aria-hidden="true">
        <ModelBrandIcon brand="doubao" size={16} />
      </span>
    );
  }
  if (key === "chained") {
    return (
      <span className={s.wrap} data-size={size} aria-hidden="true">
        <ImConnectIcon size={16} />
      </span>
    );
  }
  return (
    <CapabilityBrandIcon
      brand={resolveCapabilityBrand(providerId, false, "voice")}
      fallback="voice"
      size={size}
    />
  );
}
