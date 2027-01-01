import type {
  ConfigSchemaResponse,
  CoreNetworkProxyStatus,
  PairingListResponse,
  SkillHubResult,
} from "@hermes/protocol";
import type { ComputerUseStatus } from "@/lib/computer-use";
import type { NetworkProxyStatus } from "@/lib/tauri-bridge";
import type { WebappAccessStatus } from "@/lib/webapp-access-api";
import {
  createDemoSkillsHubSeed,
  type DemoOfficialSkillBundle,
  type DemoRawSkillScanReport,
} from "./skills-hub";

export type { DemoOfficialSkillBundle };

export interface DemoConfigIssue {
  readonly severity: "error" | "warning" | "info";
  readonly message: string;
  readonly hint: string;
  readonly field_path: string;
  readonly line: number;
  readonly code: string;
}

export interface DemoImPlatformSettings {
  groupPolicy: string;
  allowAllUsers: boolean;
  allowedUsers: string;
  openToAll: boolean;
  dmPolicy: string;
}

export interface DemoV111State {
  officialSkills: DemoOfficialSkillBundle[];
  cnRegistrySkills: SkillHubResult[];
  hubFilesByIdentifier: Record<string, Record<string, string>>;
  hubScansByIdentifier: Record<string, DemoRawSkillScanReport>;
  computerUseStatus: ComputerUseStatus;
  networkProxyStatus: NetworkProxyStatus;
  coreNetworkProxyStatus: CoreNetworkProxyStatus;
  webappAccessStatus: WebappAccessStatus;
  configRawYaml: string;
  configIssues: DemoConfigIssue[];
  configSchema: ConfigSchemaResponse;
  pairing: PairingListResponse;
  imPlatformSettings: Record<string, DemoImPlatformSettings>;
}

function buildSyntheticWavDataUrl(): string {
  const sampleRate = 8000;
  const numSamples = 2000;
  const dataBytes = numSamples * 2;
  const buffer = new Uint8Array(44 + dataBytes);
  const view = new DataView(buffer.buffer);

  const writeStr = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      buffer[offset + i] = value.charCodeAt(i);
    }
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const envelope = Math.min(1, i / 160) * Math.min(1, (numSamples - i) / 240);
    const sample = Math.round(Math.sin(2 * Math.PI * 523.25 * t) * 5200 * envelope);
    view.setInt16(44 + i * 2, sample, true);
  }

  let binary = "";
  for (let i = 0; i < buffer.length; i += 1) {
    binary += String.fromCharCode(buffer[i]!);
  }
  const base64 =
    typeof btoa === "function" ? btoa(binary) : Buffer.from(buffer).toString("base64");
  return `data:audio/wav;base64,${base64}`;
}

export const DEMO_SYNTHETIC_WAV_DATA_URL = buildSyntheticWavDataUrl();

export const DEMO_CONFIG_RAW_YAML = [
  "# Hermes 中文社区桌面版配置（演示沙箱）",
  "model:",
  "  default: deepseek-flash",
  "  provider: deepseek",
  "  supports_vision: true",
  "fallback_providers:",
  "  - provider: dashscope",
  "    model: qwen3.5-plus",
  "  - provider: zhipu",
  "    model: glm-5",
  "  - provider: moonshot",
  "    timeout: 45",
  "    model: kimi-k2.5",
  "memory:",
  "  provider: wander_memory_core",
  "  memory_enabled: false",
  "  user_profile_enabled: false",
  "stt:",
  "  provider: doubao",
  "  streaming: true",
  "tts:",
  "  provider: doubao",
  "voice:",
  "  voice_chat_mode: doubao-live",
  "",
].join("\n");

function buildConfigSchema(): ConfigSchemaResponse {
  return {
    category_order: ["voice", "stt", "tts", "model", "memory", "approvals"],
    fields: {
      "voice.voice_chat_mode": {
        type: "string",
        description: "实时语音对话引擎",
        category: "voice",
        options: ["doubao-live", "openai", "elevenlabs", "chained"],
      },
      "voice.doubao_live.resource_id": {
        type: "string",
        description: "豆包实时语音资源 ID",
        category: "voice",
        options: ["volc.speech.dialog"],
      },
      "voice.doubao_live.speaker": {
        type: "string",
        description: "豆包实时语音默认音色",
        category: "voice",
        options: [
          "zh_female_vv_jupiter_bigtts",
          "zh_male_yunzhou_jupiter_bigtts",
          "zh_female_xiaohe_jupiter_bigtts",
        ],
      },
      "voice.doubao_live.model": { type: "string", description: "豆包实时语音模型版本", category: "voice" },
      "voice.doubao_live.instructions": { type: "string", description: "豆包实时语音系统指令", category: "voice" },
      "voice.auto_tts": { type: "boolean", description: "自动朗读助手回复", category: "voice" },
      "voice.auto_tts_mode": {
        type: "string",
        description: "自动朗读触发模式",
        category: "voice",
        options: ["all", "voice_only"],
      },
      "voice.max_recording_seconds": {
        type: "integer",
        description: "单次最长录音秒数",
        category: "voice",
        minimum: 1,
        maximum: 600,
      },
      "stt.enabled": { type: "boolean", description: "启用语音输入转写", category: "stt" },
      "stt.provider": {
        type: "string",
        description: "语音识别服务商",
        category: "stt",
        options: ["doubao", "local", "openai", "groq", "xai", "elevenlabs"],
      },
      "stt.streaming": { type: "boolean", description: "开启豆包流式边说边转写", category: "stt" },
      "stt.doubao.resource_id": {
        type: "string",
        description: "豆包流式语音识别资源 ID",
        category: "stt",
        options: [
          "volc.seedasr.sauc.duration",
          "volc.seedasr.sauc.concurrent",
          "volc.bigasr.sauc.duration",
        ],
      },
      "tts.provider": {
        type: "string",
        description: "回复朗读语音合成服务商",
        category: "tts",
        options: ["doubao", "edge", "openai", "elevenlabs", "neutts"],
      },
      "tts.doubao.resource_id": {
        type: "string",
        description: "豆包 V3 语音合成资源 ID",
        category: "tts",
        options: ["seed-tts-2.0", "volc.service_type.10029"],
      },
      "tts.doubao.speaker": {
        type: "string",
        description: "豆包 V3 合成音色",
        category: "tts",
        options: [
          "zh_female_shuangkuaisisi_moon_bigtts",
          "zh_female_wenroutaozi_moon_bigtts",
          "zh_male_yangguangazhe_moon_bigtts",
          "zh_female_zhixinglinxi_moon_bigtts",
        ],
      },
      "tts.speed": { type: "number", description: "朗读语速", category: "tts", minimum: 0.5, maximum: 2 },
    },
  };
}

export function createDemoV111State(): DemoV111State {
  const skillsSeed = createDemoSkillsHubSeed();

  const computerUseStatus: ComputerUseStatus = {
    platform: "darwin",
    platform_supported: true,
    installed: true,
    version: "0.4.2",
    ready: true,
    can_grant: true,
    accessibility: true,
    screen_recording: true,
    screen_recording_capturable: true,
    checks: [
      { label: "CuaDriver 可执行文件", status: "pass", message: "已安装于 /Applications/CuaDriver.app（v0.4.2）" },
      { label: "辅助功能权限（Accessibility）", status: "pass", message: "系统辅助功能已授权，可安全执行点击与键入" },
      { label: "屏幕录制权限（Screen Recording）", status: "pass", message: "屏幕画面捕获正常，可识别窗口元素" },
      { label: "安全护栏拦截规则", status: "pass", message: "锁屏、强制退出与高危终端输入默认硬拦截" },
    ],
    source: {
      binary: "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
      bundle_id: "com.trycua.driver",
    },
    error: null,
  };

  const networkProxyStatus: NetworkProxyStatus = {
    config: {
      schemaVersion: 1,
      mode: "system",
      manual: { scheme: "http", host: "127.0.0.1", port: 7890, credentialRef: null },
      bypass: ["localhost", "127.0.0.1", "*.local", "*.wanderminds.cn"],
    },
    savedVersion: 1,
    desktopVersion: 1,
    system: { source: "macos", configured: true, scheme: "http", pacOrComplex: false },
    conflicts: [],
    managed: true,
    gatewayRunning: true,
    gatewayVersion: 1,
    gatewayRestartRequired: false,
    gatewayError: null,
    excludedTransports: ["tauriUpdater", "webView"],
  };

  const coreNetworkProxyStatus: CoreNetworkProxyStatus = {
    managedVersion: "1",
    mode: "system",
    effectiveScheme: "http",
    stackCapabilities: {
      httpx: ["http", "https", "socks5", "socks5h"],
      requests: ["http", "https", "socks5", "socks5h"],
      ddgs: ["http", "https", "socks5", "socks5h"],
      aiohttp: ["http", "https", "socks5"],
      mcpHttp: ["http", "https", "socks5", "socks5h"],
    },
    conflicts: [],
    loopbackEnforced: true,
  };

  const webappAccessStatus: WebappAccessStatus = {
    enabled: false,
    mode: "lan",
    port: 9120,
    gateway: { state: "off", url: null, bind_host: "127.0.0.1", auth_required: true },
    lan_address: "192.168.50.18",
    public_url: "",
    nous_signed_in: false,
    basic_auth_configured: false,
    managed_by_desktop: true,
  };

  const configIssues: DemoConfigIssue[] = [
    {
      severity: "warning",
      message: "fallback_providers[2].timeout 为已淘汰字段，当前内核会忽略该参数",
      hint: "删除第 12 行的 timeout 字段或在「模型配置」中重新保存回退链即可消除提醒。",
      field_path: "fallback_providers[2].timeout",
      line: 12,
      code: "deprecated_field",
    },
  ];

  const pairing: PairingListResponse = {
    pending: [
      {
        platform: "feishu",
        request_id: "pair-feishu-01",
        code: "482910",
        user_id: "ou_demo_pm_02",
        user_name: "周宁（产品协作）",
        age_minutes: 6,
      },
      {
        platform: "telegram",
        request_id: "pair-tg-01",
        code: "739104",
        user_id: "100862002",
        user_name: "陈默（移动测试）",
        age_minutes: 12,
      },
    ],
    approved: [
      { platform: "feishu", user_id: "ou_demo_ops_01", user_name: "林晨（演示）" },
      { platform: "weixin", user_id: "wx_demo_user_01", user_name: "林晨（微信）" },
      { platform: "telegram", user_id: "100861001", user_name: "林晨（Telegram）" },
    ],
  };

  const imPlatformSettings: Record<string, DemoImPlatformSettings> = {
    feishu: { groupPolicy: "disabled", allowAllUsers: false, allowedUsers: "", openToAll: false, dmPolicy: "pairing" },
    weixin: { groupPolicy: "disabled", allowAllUsers: false, allowedUsers: "", openToAll: false, dmPolicy: "pairing" },
    telegram: { groupPolicy: "mention", allowAllUsers: false, allowedUsers: "100861001", openToAll: false, dmPolicy: "allowlist" },
    dingtalk: { groupPolicy: "pairing", allowAllUsers: false, allowedUsers: "", openToAll: false, dmPolicy: "pairing" },
    wecom: { groupPolicy: "pairing", allowAllUsers: false, allowedUsers: "", openToAll: false, dmPolicy: "pairing" },
    qqbot: { groupPolicy: "pairing", allowAllUsers: false, allowedUsers: "", openToAll: false, dmPolicy: "pairing" },
  };

  return {
    ...skillsSeed,
    computerUseStatus,
    networkProxyStatus,
    coreNetworkProxyStatus,
    webappAccessStatus,
    configRawYaml: DEMO_CONFIG_RAW_YAML,
    configIssues,
    configSchema: buildConfigSchema(),
    pairing,
    imPlatformSettings,
  };
}
