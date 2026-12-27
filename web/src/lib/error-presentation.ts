// P0-3：把内核 / 模型服务的原始错误翻译成用户能照着做的中文。
// 原文不丢：放在「详情」里，方便反馈问题。

export interface ErrorPresentation {
  /** 一句话：发生了什么。 */
  title: string;
  /** 下一步该怎么做。 */
  hint: string;
  /** 原始错误文本（与 title 不同时才有）。 */
  detail?: string;
  /** 重试有没有意义（配置类错误重试也没用）。 */
  retryable: boolean;
}

interface Rule {
  test: RegExp;
  title: string;
  hint: string;
  retryable: boolean;
}

const RULES: Rule[] = [
  {
    test: /repetition loop|response stopped\s*[—-]\s*repetition detected|repetition detected/i,
    title: "模型输出陷入重复循环，已自动停止",
    hint: "可以重新发送消息，或切换模型后重试。",
    retryable: true,
  },
  {
    test: /declared by multiple configured providers/i,
    title: "这个模型在多个服务商下都有配置",
    hint: "内核无法确定该用哪一个。请在输入框的模型选择里明确选一个服务商，再重新发送。",
    retryable: false,
  },
  {
    test: /\b401\b|unauthori[sz]ed|invalid[_ ]api[_ ]key|incorrect api key|authentication|api key not valid|鉴权失败|密钥无效/i,
    title: "模型服务拒绝了 API Key",
    hint: "请到「模型」设置里检查这个服务商的 API Key 是否正确、是否过期。",
    retryable: false,
  },
  {
    test: /\b402\b|insufficient[_ ](balance|quota|credit)|余额不足|欠费|payment required/i,
    title: "模型服务的余额或额度不足",
    hint: "充值或换一个模型后重新发送。",
    retryable: false,
  },
  {
    test: /\b429\b|rate[_ ]?limit|too many requests|quota exceeded|请求过于频繁|限流/i,
    title: "请求太频繁，被模型服务限流了",
    hint: "稍等一会儿再重试，或者换一个模型。",
    retryable: true,
  },
  {
    test: /context[_ ]length|maximum context|context window|too many tokens|prompt is too long|上下文.*(超|过长)/i,
    title: "对话超出了模型的上下文长度",
    hint: "可以用 /compress 压缩上下文后重试，或者新开一个会话。",
    retryable: true,
  },
  {
    test: /\b404\b|model[_ ]not[_ ]found|does not exist|unknown model|no such model|模型不存在/i,
    title: "找不到这个模型",
    hint: "检查模型名称是否正确，或在模型选择里换一个。",
    retryable: false,
  },
  {
    test: /timed? ?out|timeout|deadline exceeded|超时/i,
    title: "模型响应超时",
    hint: "可以直接重试；如果反复超时，检查网络和代理，或换一个更快的模型。",
    retryable: true,
  },
  {
    test: /econnrefused|econnreset|enotfound|connection (refused|reset|error|aborted)|network|failed to fetch|getaddrinfo|ssl|certificate|连接失败|无法连接/i,
    title: "连不上模型服务",
    hint: "检查网络、代理设置和服务地址，然后重试。",
    retryable: true,
  },
  {
    test: /\b5\d\d\b|overloaded|bad gateway|service unavailable|internal server error|server error|服务不可用/i,
    title: "模型服务暂时不可用",
    hint: "通常是服务商那边临时故障，稍后重试即可。",
    retryable: true,
  },
  {
    test: /^连接已断开$|gateway.*disconnect|websocket.*clos/i,
    title: "与内核的连接断开了",
    hint: "连接恢复后可以重试这条消息。",
    retryable: true,
  },
];

export function presentError(raw: string | undefined | null): ErrorPresentation {
  const text = (raw ?? "").trim();
  const rule = RULES.find((candidate) => candidate.test.test(text));
  if (rule) {
    return { title: rule.title, hint: rule.hint, detail: text || undefined, retryable: rule.retryable };
  }
  return {
    title: "这次回复出错了",
    hint: "可以重试；如果反复出现，展开详情把原始错误反馈给我们。",
    detail: text || undefined,
    retryable: true,
  };
}
