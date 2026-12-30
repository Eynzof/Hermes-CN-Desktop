import { forwardRef } from "react";
import type { IconName } from "./icon-names";
import type { HermesIconComponent, HermesIconProps } from "./types";
import { NavNewChatIcon } from "./icons/nav-new-chat";
import { NavHistoryIcon } from "./icons/nav-history";
import { NavProjectIcon } from "./icons/nav-project";
import { NavKanbanIcon } from "./icons/nav-kanban";
import { NavArtifactsIcon } from "./icons/nav-artifacts";
import { NavGroupsIcon } from "./icons/nav-groups";
import { NavAgentIcon } from "./icons/nav-agent";
import { NavWorkbenchIcon } from "./icons/nav-workbench";
import { NavMarketplaceIcon } from "./icons/nav-marketplace";
import { NavGuideIcon } from "./icons/nav-guide";
import { NavDocsIcon } from "./icons/nav-docs";
import { NavExternalIcon } from "./icons/nav-external";
import { NavUserIcon } from "./icons/nav-user";
import { AiModelIcon } from "./icons/ai-model";
import { AiSkillsIcon } from "./icons/ai-skills";
import { AiMcpIcon } from "./icons/ai-mcp";
import { AiProfilesIcon } from "./icons/ai-profiles";
import { AiSoulIcon } from "./icons/ai-soul";
import { AiTerminalIcon } from "./icons/ai-terminal";
import { AiCodingAgentIcon } from "./icons/ai-coding-agent";
import { AiVoiceIcon } from "./icons/ai-voice";
import { AiAudioIcon } from "./icons/ai-audio";
import { AiVideoIcon } from "./icons/ai-video";
import { AiMemoryIcon } from "./icons/ai-memory";
import { AiMemoryExtIcon } from "./icons/ai-memory-ext";
import { AiDatabaseIcon } from "./icons/ai-database";
import { AiReasoningIcon } from "./icons/ai-reasoning";
import { AiContextIcon } from "./icons/ai-context";
import { AiCronIcon } from "./icons/ai-cron";
import { AiBackupIcon } from "./icons/ai-backup";
import { AiMigrationIcon } from "./icons/ai-migration";
import { AiToolsIcon } from "./icons/ai-tools";
import { AiTurboIcon } from "./icons/ai-turbo";
import { AiGitBranchIcon } from "./icons/ai-git-branch";
import { AiGitReviewIcon } from "./icons/ai-git-review";
import { ChatSendIcon } from "./icons/chat-send";
import { ChatStopIcon } from "./icons/chat-stop";
import { ChatAttachIcon } from "./icons/chat-attach";
import { ChatImageAddIcon } from "./icons/chat-image-add";
import { ChatMentionIcon } from "./icons/chat-mention";
import { ChatForkIcon } from "./icons/chat-fork";
import { ChatSubsessionIcon } from "./icons/chat-subsession";
import { ChatReplyIcon } from "./icons/chat-reply";
import { ChatUndoIcon } from "./icons/chat-undo";
import { ChatCopyIcon } from "./icons/chat-copy";
import { ChatEditIcon } from "./icons/chat-edit";
import { ChatDescIcon } from "./icons/chat-desc";
import { ChatSaveIcon } from "./icons/chat-save";
import { ChatBookmarkIcon } from "./icons/chat-bookmark";
import { ChatPinIcon } from "./icons/chat-pin";
import { ChatPinOffIcon } from "./icons/chat-pin-off";
import { ChatArchiveIcon } from "./icons/chat-archive";
import { ChatUnarchiveIcon } from "./icons/chat-unarchive";
import { ChatDeleteIcon } from "./icons/chat-delete";
import { ChatShareIcon } from "./icons/chat-share";
import { ChatPrintIcon } from "./icons/chat-print";
import { ChatExpandIcon } from "./icons/chat-expand";
import { ChatCollapseIcon } from "./icons/chat-collapse";
import { ChatWrapIcon } from "./icons/chat-wrap";
import { ChatSearchIcon } from "./icons/chat-search";
import { ChatSidebarCloseIcon } from "./icons/chat-sidebar-close";
import { ChatSidebarOpenIcon } from "./icons/chat-sidebar-open";
import { ChatPreviewRailIcon } from "./icons/chat-preview-rail";
import { ChatMoreIcon } from "./icons/chat-more";
import { ChatSpeakerIcon } from "./icons/chat-speaker";
import { ChatMuteIcon } from "./icons/chat-mute";
import { ChatPlayIcon } from "./icons/chat-play";
import { ChatPauseIcon } from "./icons/chat-pause";
import { ChatStarIcon } from "./icons/chat-star";
import { DocHtmlIcon } from "./icons/doc-html";
import { DocSlidesIcon } from "./icons/doc-slides";
import { DocMarkdownIcon } from "./icons/doc-markdown";
import { DocSvgIcon } from "./icons/doc-svg";
import { DocCodeIcon } from "./icons/doc-code";
import { DocPdfIcon } from "./icons/doc-pdf";
import { DocFileIcon } from "./icons/doc-file";
import { DocFileConfigIcon } from "./icons/doc-file-config";
import { DocImageIcon } from "./icons/doc-image";
import { DocImageBrokenIcon } from "./icons/doc-image-broken";
import { DocBundleIcon } from "./icons/doc-bundle";
import { DocLinkIcon } from "./icons/doc-link";
import { DocFolderIcon } from "./icons/doc-folder";
import { DocFolderOpenIcon } from "./icons/doc-folder-open";
import { DocFolderAddIcon } from "./icons/doc-folder-add";
import { DocFolderMoveIcon } from "./icons/doc-folder-move";
import { DocListIcon } from "./icons/doc-list";
import { DocTreeIcon } from "./icons/doc-tree";
import { DocChecklistIcon } from "./icons/doc-checklist";
import { DocFilterIcon } from "./icons/doc-filter";
import { DocDownloadIcon } from "./icons/doc-download";
import { DocUploadIcon } from "./icons/doc-upload";
import { ImQrScanIcon } from "./icons/im-qr-scan";
import { ImChatBubbleIcon } from "./icons/im-chat-bubble";
import { ImChatTextIcon } from "./icons/im-chat-text";
import { ImChatMultiIcon } from "./icons/im-chat-multi";
import { ImPairingIcon } from "./icons/im-pairing";
import { ImConnectIcon } from "./icons/im-connect";
import { ImDisconnectIcon } from "./icons/im-disconnect";
import { ImNetworkIcon } from "./icons/im-network";
import { ImCloudIcon } from "./icons/im-cloud";
import { ImGatewayIcon } from "./icons/im-gateway";
import { ImDriveIcon } from "./icons/im-drive";
import { ImDesktopIcon } from "./icons/im-desktop";
import { ImMobileIcon } from "./icons/im-mobile";
import { ImRefreshIcon } from "./icons/im-refresh";
import { ImResetIcon } from "./icons/im-reset";
import { SysShieldIcon } from "./icons/sys-shield";
import { SysShieldOkIcon } from "./icons/sys-shield-ok";
import { SysShieldAlertIcon } from "./icons/sys-shield-alert";
import { SysWarnIcon } from "./icons/sys-warn";
import { SysSuccessIcon } from "./icons/sys-success";
import { SysFailIcon } from "./icons/sys-fail";
import { SysOfflineIcon } from "./icons/sys-offline";
import { SysLockIcon } from "./icons/sys-lock";
import { SysUnlockIcon } from "./icons/sys-unlock";
import { SysKeyIcon } from "./icons/sys-key";
import { SysHealthIcon } from "./icons/sys-health";
import { SysActivityIcon } from "./icons/sys-activity";
import { SysAnalyticsIcon } from "./icons/sys-analytics";
import { SysLogsIcon } from "./icons/sys-logs";
import { SysDebugIcon } from "./icons/sys-debug";
import { SysGaugeIcon } from "./icons/sys-gauge";
import { SysPowerIcon } from "./icons/sys-power";
import { SysInfoIcon } from "./icons/sys-info";
import { SysHelpIcon } from "./icons/sys-help";
import { SysClockIcon } from "./icons/sys-clock";
import { SysEnvIcon } from "./icons/sys-env";
import { UiSunIcon } from "./icons/ui-sun";
import { UiMoonIcon } from "./icons/ui-moon";
import { UiPaletteIcon } from "./icons/ui-palette";
import { UiBellIcon } from "./icons/ui-bell";
import { UiBellRingIcon } from "./icons/ui-bell-ring";
import { UiSlidersIcon } from "./icons/ui-sliders";
import { UiSettingsIcon } from "./icons/ui-settings";
import { UiOrgIcon } from "./icons/ui-org";
import { UiCommunityIcon } from "./icons/ui-community";
import { UiUpdateIcon } from "./icons/ui-update";
import { UiLanguageIcon } from "./icons/ui-language";
import { UiEyeIcon } from "./icons/ui-eye";
import { UiEyeOffIcon } from "./icons/ui-eye-off";
import { CtrlChevronUpIcon } from "./icons/ctrl-chevron-up";
import { CtrlChevronDownIcon } from "./icons/ctrl-chevron-down";
import { CtrlChevronLeftIcon } from "./icons/ctrl-chevron-left";
import { CtrlChevronRightIcon } from "./icons/ctrl-chevron-right";
import { CtrlChevronsYIcon } from "./icons/ctrl-chevrons-y";
import { CtrlArrowUpIcon } from "./icons/ctrl-arrow-up";
import { CtrlArrowDownIcon } from "./icons/ctrl-arrow-down";
import { CtrlArrowLeftIcon } from "./icons/ctrl-arrow-left";
import { CtrlArrowRightIcon } from "./icons/ctrl-arrow-right";
import { CtrlSwapIcon } from "./icons/ctrl-swap";
import { CtrlPlusIcon } from "./icons/ctrl-plus";
import { CtrlMinusIcon } from "./icons/ctrl-minus";
import { CtrlCloseIcon } from "./icons/ctrl-close";
import { CtrlCheckIcon } from "./icons/ctrl-check";
import { CtrlCheckboxIcon } from "./icons/ctrl-checkbox";
import { CtrlSpinnerIcon } from "./icons/ctrl-spinner";

export const ICON_MAP: Readonly<Record<IconName, HermesIconComponent>> = {
  "nav-new-chat": NavNewChatIcon,
  "nav-history": NavHistoryIcon,
  "nav-project": NavProjectIcon,
  "nav-kanban": NavKanbanIcon,
  "nav-artifacts": NavArtifactsIcon,
  "nav-groups": NavGroupsIcon,
  "nav-agent": NavAgentIcon,
  "nav-workbench": NavWorkbenchIcon,
  "nav-marketplace": NavMarketplaceIcon,
  "nav-guide": NavGuideIcon,
  "nav-docs": NavDocsIcon,
  "nav-external": NavExternalIcon,
  "nav-user": NavUserIcon,
  "ai-model": AiModelIcon,
  "ai-skills": AiSkillsIcon,
  "ai-mcp": AiMcpIcon,
  "ai-profiles": AiProfilesIcon,
  "ai-soul": AiSoulIcon,
  "ai-terminal": AiTerminalIcon,
  "ai-coding-agent": AiCodingAgentIcon,
  "ai-voice": AiVoiceIcon,
  "ai-audio": AiAudioIcon,
  "ai-video": AiVideoIcon,
  "ai-memory": AiMemoryIcon,
  "ai-memory-ext": AiMemoryExtIcon,
  "ai-database": AiDatabaseIcon,
  "ai-reasoning": AiReasoningIcon,
  "ai-context": AiContextIcon,
  "ai-cron": AiCronIcon,
  "ai-backup": AiBackupIcon,
  "ai-migration": AiMigrationIcon,
  "ai-tools": AiToolsIcon,
  "ai-turbo": AiTurboIcon,
  "ai-git-branch": AiGitBranchIcon,
  "ai-git-review": AiGitReviewIcon,
  "chat-send": ChatSendIcon,
  "chat-stop": ChatStopIcon,
  "chat-attach": ChatAttachIcon,
  "chat-image-add": ChatImageAddIcon,
  "chat-mention": ChatMentionIcon,
  "chat-fork": ChatForkIcon,
  "chat-subsession": ChatSubsessionIcon,
  "chat-reply": ChatReplyIcon,
  "chat-undo": ChatUndoIcon,
  "chat-copy": ChatCopyIcon,
  "chat-edit": ChatEditIcon,
  "chat-desc": ChatDescIcon,
  "chat-save": ChatSaveIcon,
  "chat-bookmark": ChatBookmarkIcon,
  "chat-pin": ChatPinIcon,
  "chat-pin-off": ChatPinOffIcon,
  "chat-archive": ChatArchiveIcon,
  "chat-unarchive": ChatUnarchiveIcon,
  "chat-delete": ChatDeleteIcon,
  "chat-share": ChatShareIcon,
  "chat-print": ChatPrintIcon,
  "chat-expand": ChatExpandIcon,
  "chat-collapse": ChatCollapseIcon,
  "chat-wrap": ChatWrapIcon,
  "chat-search": ChatSearchIcon,
  "chat-sidebar-close": ChatSidebarCloseIcon,
  "chat-sidebar-open": ChatSidebarOpenIcon,
  "chat-preview-rail": ChatPreviewRailIcon,
  "chat-more": ChatMoreIcon,
  "chat-speaker": ChatSpeakerIcon,
  "chat-mute": ChatMuteIcon,
  "chat-play": ChatPlayIcon,
  "chat-pause": ChatPauseIcon,
  "chat-star": ChatStarIcon,
  "doc-html": DocHtmlIcon,
  "doc-slides": DocSlidesIcon,
  "doc-markdown": DocMarkdownIcon,
  "doc-svg": DocSvgIcon,
  "doc-code": DocCodeIcon,
  "doc-pdf": DocPdfIcon,
  "doc-file": DocFileIcon,
  "doc-file-config": DocFileConfigIcon,
  "doc-image": DocImageIcon,
  "doc-image-broken": DocImageBrokenIcon,
  "doc-bundle": DocBundleIcon,
  "doc-link": DocLinkIcon,
  "doc-folder": DocFolderIcon,
  "doc-folder-open": DocFolderOpenIcon,
  "doc-folder-add": DocFolderAddIcon,
  "doc-folder-move": DocFolderMoveIcon,
  "doc-list": DocListIcon,
  "doc-tree": DocTreeIcon,
  "doc-checklist": DocChecklistIcon,
  "doc-filter": DocFilterIcon,
  "doc-download": DocDownloadIcon,
  "doc-upload": DocUploadIcon,
  "im-qr-scan": ImQrScanIcon,
  "im-chat-bubble": ImChatBubbleIcon,
  "im-chat-text": ImChatTextIcon,
  "im-chat-multi": ImChatMultiIcon,
  "im-pairing": ImPairingIcon,
  "im-connect": ImConnectIcon,
  "im-disconnect": ImDisconnectIcon,
  "im-network": ImNetworkIcon,
  "im-cloud": ImCloudIcon,
  "im-gateway": ImGatewayIcon,
  "im-drive": ImDriveIcon,
  "im-desktop": ImDesktopIcon,
  "im-mobile": ImMobileIcon,
  "im-refresh": ImRefreshIcon,
  "im-reset": ImResetIcon,
  "sys-shield": SysShieldIcon,
  "sys-shield-ok": SysShieldOkIcon,
  "sys-shield-alert": SysShieldAlertIcon,
  "sys-warn": SysWarnIcon,
  "sys-success": SysSuccessIcon,
  "sys-fail": SysFailIcon,
  "sys-offline": SysOfflineIcon,
  "sys-lock": SysLockIcon,
  "sys-unlock": SysUnlockIcon,
  "sys-key": SysKeyIcon,
  "sys-health": SysHealthIcon,
  "sys-activity": SysActivityIcon,
  "sys-analytics": SysAnalyticsIcon,
  "sys-logs": SysLogsIcon,
  "sys-debug": SysDebugIcon,
  "sys-gauge": SysGaugeIcon,
  "sys-power": SysPowerIcon,
  "sys-info": SysInfoIcon,
  "sys-help": SysHelpIcon,
  "sys-clock": SysClockIcon,
  "sys-env": SysEnvIcon,
  "ui-sun": UiSunIcon,
  "ui-moon": UiMoonIcon,
  "ui-palette": UiPaletteIcon,
  "ui-bell": UiBellIcon,
  "ui-bell-ring": UiBellRingIcon,
  "ui-sliders": UiSlidersIcon,
  "ui-settings": UiSettingsIcon,
  "ui-org": UiOrgIcon,
  "ui-community": UiCommunityIcon,
  "ui-update": UiUpdateIcon,
  "ui-language": UiLanguageIcon,
  "ui-eye": UiEyeIcon,
  "ui-eye-off": UiEyeOffIcon,
  "ctrl-chevron-up": CtrlChevronUpIcon,
  "ctrl-chevron-down": CtrlChevronDownIcon,
  "ctrl-chevron-left": CtrlChevronLeftIcon,
  "ctrl-chevron-right": CtrlChevronRightIcon,
  "ctrl-chevrons-y": CtrlChevronsYIcon,
  "ctrl-arrow-up": CtrlArrowUpIcon,
  "ctrl-arrow-down": CtrlArrowDownIcon,
  "ctrl-arrow-left": CtrlArrowLeftIcon,
  "ctrl-arrow-right": CtrlArrowRightIcon,
  "ctrl-swap": CtrlSwapIcon,
  "ctrl-plus": CtrlPlusIcon,
  "ctrl-minus": CtrlMinusIcon,
  "ctrl-close": CtrlCloseIcon,
  "ctrl-check": CtrlCheckIcon,
  "ctrl-checkbox": CtrlCheckboxIcon,
  "ctrl-spinner": CtrlSpinnerIcon,
};

export interface HermesIconByNameProps extends HermesIconProps {
  name: IconName;
}

export const HermesIcon = forwardRef<SVGSVGElement, HermesIconByNameProps>(
  function HermesIcon({ name, ...props }, ref) {
    const Component = ICON_MAP[name];
    return <Component ref={ref} {...props} />;
  },
);

HermesIcon.displayName = "HermesIcon";
