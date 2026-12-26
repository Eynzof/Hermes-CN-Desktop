import {
  dingtalkSessionAtom,
  useQrImOnboarding,
  type QrImSave,
} from "@/hooks/use-qr-im-onboarding";

export { dingtalkSessionAtom };
export type DingtalkSave = QrImSave;
export type DingtalkManualCredentials = { clientId: string; clientSecret: string };

export function useDingtalkOnboarding() {
  return useQrImOnboarding<DingtalkManualCredentials>("dingtalk");
}
