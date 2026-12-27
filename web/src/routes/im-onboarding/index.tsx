import { Navigate, useLocation } from "react-router-dom";
import { useDingtalkSupported, useQqbotSupported, useWecomSupported } from "@/hooks/use-im-onboarding";
import { IM_PLATFORM_TABS, ImPlatformTabs } from "./platform-tabs";
import { FeishuRoute, FeishuScanSaveAction } from "./feishu";
import { WeixinRoute } from "./weixin";
import {
  DINGTALK_SENDABLE_FILES,
  DingtalkRoute,
  localizeDingtalkPlatform,
  localizeDingtalkTest,
} from "./dingtalk";
import {
  WecomRoute,
  localizeWecomPlatform,
  localizeWecomTest,
} from "./wecom";
import {
  QqRoute,
  localizeQqPlatform,
  localizeQqTest,
} from "./qq";
import {
  FEISHU_GROUP_SCOPE,
  FEISHU_RECOMMENDED_SCOPES,
  FEISHU_REQUIRED_SCOPES,
  MetaStrip,
  railPanels,
  sectionFromPath,
  startSerialPolling,
  statusText,
  uniqueAllowedUserCount,
  type GatewayStartControl,
} from "./shared";

export {
  DINGTALK_SENDABLE_FILES,
  FEISHU_GROUP_SCOPE,
  FEISHU_RECOMMENDED_SCOPES,
  FEISHU_REQUIRED_SCOPES,
  FeishuScanSaveAction,
  IM_PLATFORM_TABS,
  ImPlatformTabs,
  MetaStrip,
  localizeDingtalkPlatform,
  localizeDingtalkTest,
  localizeQqPlatform,
  localizeQqTest,
  localizeWecomPlatform,
  localizeWecomTest,
  railPanels,
  sectionFromPath,
  startSerialPolling,
  statusText,
  uniqueAllowedUserCount,
  type GatewayStartControl,
};

/** 内核不支持时不露出钉钉页面，直接输入地址也回到飞书。 */
function DingtalkGate() {
  const supported = useDingtalkSupported();
  if (supported === undefined) return null;
  return supported ? <DingtalkRoute /> : <Navigate to="/im/feishu" replace />;
}

/** 旧内核（WECOM_SECRET.required !== true）不露出企业微信页面，直接输入地址也回到飞书。 */
function WecomGate() {
  const supported = useWecomSupported();
  if (supported === undefined) return null;
  return supported ? <WecomRoute /> : <Navigate to="/im/feishu" replace />;
}

/** 旧内核（qqbot 缺少 QQ_DM_POLICY）不露出 QQ 接入页面，直接输入地址也回到飞书。 */
function QqGate() {
  const supported = useQqbotSupported();
  if (supported === undefined) return null;
  return supported ? <QqRoute /> : <Navigate to="/im/feishu" replace />;
}

export function ImOnboardingRoute() {
  const { pathname } = useLocation();
  const section = sectionFromPath(pathname);
  if (!section) return <Navigate to="/im/feishu" replace />;
  if (section === "feishu") return <FeishuRoute />;
  if (section === "weixin") return <WeixinRoute />;
  if (section === "dingtalk") return <DingtalkGate />;
  if (section === "wecom") return <WecomGate />;
  return <QqGate />;
}
