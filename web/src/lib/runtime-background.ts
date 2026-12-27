export interface AutostartStatus {
  enabled: boolean;
  unavailable?: string;
}

export type CloseWindowBehavior = "keep-background" | "hide-only" | "quit-all";

export interface BackgroundSettings {
  closeBehavior: CloseWindowBehavior;
  preventAppNap: boolean;
  preventSleepDuringWork: boolean;
  preventSleepOnAcGateway: boolean;
  wakeReconnectEnabled: boolean;
  confirmBeforeQuit: boolean;
}

export type BackgroundSettingsPatch = Partial<BackgroundSettings>;

export interface PlatformConnectionSummary {
  id: string;
  state: string;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface BackgroundDashboardStatus {
  connectionMode: string;
  running: boolean;
  ownsProcess: boolean;
  apiBaseUrl: string;
  port?: number | null;
  pid?: number | null;
  kernelVersion?: string | null;
  autoRestartCount: number;
  supervisorPaused: boolean;
  lastError?: string | null;
}

export interface BackgroundGatewayStatus {
  running: boolean;
  state: string;
  watchdogPhase: "off" | "starting" | "running" | "paused" | "stopped";
  pid?: number | null;
  restarting: boolean;
  platforms: PlatformConnectionSummary[];
  activeSessions: number;
  activeAgents: number;
  lastStatusAtMs?: number | null;
  lastWakeAtMs?: number | null;
  lastWakeReason?: string | null;
}

export interface SleepGuardStatus {
  appNapGuarded: boolean;
  idleSleepPrevented: boolean;
  activeWorkLeases: number;
  externalActiveTasks: number;
  acGatewayActive: boolean;
  onAcPower?: boolean | null;
  activeReasons: string[];
}

export interface BackgroundActivityItem {
  id: string;
  kind: string;
  sessionId: string;
  pid: number;
  started?: number | null;
}

export interface BackgroundServiceSnapshot {
  settings: BackgroundSettings;
  dashboard: BackgroundDashboardStatus;
  gateway: BackgroundGatewayStatus;
  sleepGuard: SleepGuardStatus;
  autostart: AutostartStatus;
  activeTurns: number;
  activeTurnsUnknown?: boolean;
  activities: BackgroundActivityItem[];
  trayAvailable: boolean;
}

export interface WakeReconnectResult {
  woken: boolean;
  coreWakeAcknowledged: boolean;
  timestampMs: number;
}

export interface QuitConfirmPayload {
  activeTurns: number;
  activeTasks: number;
  gatewayRunning: boolean;
  connectedPlatforms: string[];
  reopenedFromTray: boolean;
}

export interface TrayNavigatePayload {
  path: string;
}

export interface HermesDesktopBackgroundBridge {
  autostartStatus?(): Promise<AutostartStatus>;
  setAutostart?(enabled: boolean): Promise<AutostartStatus>;
  onAutostartChanged?(handler: (status: AutostartStatus) => void): () => void;
  backgroundStatus?(): Promise<BackgroundServiceSnapshot>;
  getBackgroundSettings?(): Promise<BackgroundSettings>;
  saveBackgroundSettings?(input: BackgroundSettingsPatch): Promise<BackgroundSettings>;
  backgroundWakeReconnect?(): Promise<WakeReconnectResult>;
  backgroundNotifyNetworkOnline?(): Promise<boolean>;
  backgroundRequestQuit?(): Promise<void>;
  backgroundConfirmQuit?(input?: { dontAskAgain?: boolean }): Promise<void>;
  backgroundCancelQuit?(input?: { keepInBackground?: boolean }): Promise<void>;
  takePendingTrayRoute?(): Promise<string | null>;
  consumePendingTrayRoute?(): string | null;
  onTrayNavigate?(handler: (payload: TrayNavigatePayload) => void): () => void;
  onQuitConfirmRequested?(handler: (payload: QuitConfirmPayload) => void): () => void;
  onBackgroundSettingsChanged?(handler: (settings: BackgroundSettings) => void): () => void;
}
