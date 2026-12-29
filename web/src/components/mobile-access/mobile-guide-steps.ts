import step1WelcomeImg from "@/assets/mobile-guide/01-welcome.webp";
import step2DirectPasswordImg from "@/assets/mobile-guide/02-direct-password.webp";
import step3ChooseAgentsImg from "@/assets/mobile-guide/03-choose-agents.webp";
import step4ChatWssImg from "@/assets/mobile-guide/04-chat-wss.webp";

export interface MobileGuideCallout {
  enLabel: string;
  zhHint: string;
}

export interface MobileGuideStep {
  id: "welcome" | "direct-password" | "choose-agents" | "chat-wss";
  stepNumber: number;
  title: string;
  summary: string;
  caution?: string;
  imageSrc: string;
  imageAlt: string;
  callouts: readonly MobileGuideCallout[];
}

export const OFFICIAL_MOBILE_APP_INFO = {
  appName: "Hermes Agent",
  publisher: "Nous Research",
  androidPackage: "ai.nousresearch.hermes.mobile",
  iosStoreNote:
    "iOS 请在海外区 App Store（如美区 / 加区 / 英区）搜索 Hermes Agent by Nous Research，具体可用性随商店地区而定（中国大陆区商店通常不可见）",
  androidStoreNote: "Android 需通过 Google Play 下载（包名 ai.nousresearch.hermes.mobile）",
  languageNote: "官方手机 App 当前仅提供英文界面，请按下方中英文按钮对照操作。",
  mainlandFallbackNote:
    "如果你没有海外应用商店账号，或更习惯全中文界面，可以直接使用「在手机浏览器打开中文网页版」，零门槛访问同一套 Hermes。",
} as const;

export const MOBILE_GUIDE_STEPS: readonly MobileGuideStep[] = [
  {
    id: "welcome",
    stepNumber: 1,
    title: "打开自托管入口",
    summary:
      "安装并打开官方 Hermes Agent 后，不要点击 Google 登录，直接点欢迎页最下方的自托管入口。",
    imageSrc: step1WelcomeImg,
    imageAlt: "官方 Hermes Agent 欢迎页，底部为 Connect to a Self-Hosted Server 按钮",
    callouts: [
      {
        enLabel: "Connect to a Self-Hosted Server",
        zhHint: "连接自托管服务器（页面最底部文字链接）",
      },
    ],
  },
  {
    id: "direct-password",
    stepNumber: 2,
    title: "选择 Direct 并用密码登录",
    summary:
      "顶部保持 Direct，把电脑端显示的完整地址粘贴到 Address，Method 选择 Password，输入远程访问用户名与密码后点击 Connect。",
    caution:
      "不要照抄示例截图里的 https://hermes.example，不要填写电脑回环地址 127.0.0.1，也不要在密码框填写模型 API Key。",
    imageSrc: step2DirectPasswordImg,
    imageAlt: "官方 App Direct 连接页面，包含 Address、Method（Password）、Username、Password 与 Connect",
    callouts: [
      { enLabel: "Direct", zhHint: "直连模式（不要切到 SSH）" },
      { enLabel: "Address", zhHint: "粘贴电脑显示的完整地址（优先推荐 https://）" },
      { enLabel: "Password", zhHint: "登录方式选 Password（与网页版账号一致）" },
      { enLabel: "Connect", zhHint: "确认无误后点击连接" },
    ],
  },
  {
    id: "choose-agents",
    stepNumber: 3,
    title: "选择要显示的档案",
    summary:
      "登录成功后进入 Choose Agents，勾选希望在这台手机上显示的档案，然后点击底部 Continue（从设置新增实例时按钮可能显示为 Done）。",
    caution:
      "关闭某个档案的开关只会在当前手机隐藏其对话、通知和快捷方式，档案仍保留在服务器上，不属于权限撤销。",
    imageSrc: step3ChooseAgentsImg,
    imageAlt: "官方 App Choose Agents 页面，可切换 Hermes 和 work 等档案后点击 Continue",
    callouts: [
      { enLabel: "Choose Agents", zhHint: "勾选本机需要显示的档案" },
      { enLabel: "Continue", zhHint: "保存并进入聊天列表（设置入口中可能叫 Done）" },
    ],
  },
  {
    id: "chat-wss",
    stepNumber: 4,
    title: "新建对话并验证流式回复",
    summary:
      "点击右下角新建会话（New Session），选择对应档案并发送一条测试消息。看到底部出现 Writing... 并收到完整回复，即说明聊天通道已连通。",
    caution:
      "收到完整回复后，建议切到后台或重新打开一次 App 验证恢复。未安装推送插件不影响聊天与审批。",
    imageSrc: step4ChatWssImg,
    imageAlt: "官方 App 对话界面，顶部显示 New Session，底部状态栏显示 Writing... 正在流式生成",
    callouts: [
      { enLabel: "New Session", zhHint: "新建测试对话并确认顶部档案头像" },
      { enLabel: "Writing...", zhHint: "正在通过 WebSocket 接收流式回复" },
    ],
  },
] as const;
