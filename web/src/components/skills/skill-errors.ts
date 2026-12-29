interface ParsedHttpError {
  status: number | null;
  detail: string;
}

export function parseSkillHttpError(error: unknown): ParsedHttpError {
  const raw = error instanceof Error ? error.message : String(error || "未知错误");
  const match = raw.match(/^HTTP (\d{3}):\s*([\s\S]*)$/);
  if (!match) return { status: null, detail: raw };
  const status = Number(match[1]);
  const body = (match[2] ?? "").trim();
  if (!body) return { status, detail: raw };
  try {
    const parsed = JSON.parse(body) as { detail?: unknown; message?: unknown };
    if (typeof parsed.detail === "string" && parsed.detail.trim()) {
      return { status, detail: parsed.detail.trim() };
    }
    if (
      parsed.detail &&
      typeof parsed.detail === "object" &&
      "message" in parsed.detail &&
      typeof (parsed.detail as { message?: unknown }).message === "string"
    ) {
      return { status, detail: String((parsed.detail as { message: string }).message).trim() };
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return { status, detail: parsed.message.trim() };
    }
  } catch {
    // Plain-text body: fall through to raw body string.
  }
  return { status, detail: body };
}

export function formatOfficialSkillInstallError(displayName: string, error: unknown): string {
  const { status, detail } = parseSkillHttpError(error);
  if (status === 404 || status === 405 || status === 501) {
    if (status === 404 && /official skill|not found/i.test(detail) && !/^not found$/i.test(detail)) {
      return `未在本地官方技能包中找到「${displayName}」：${detail}`;
    }
    return "当前内核版本不支持离线官方技能安装，请升级到 Core cn.17 或更新版本。";
  }
  if (status === 409) {
    return `无法安装「${displayName}」：目标目录或同名技能存在冲突（${detail}）。`;
  }
  if (status === 422) {
    return `无法离线安装「${displayName}」：${detail}`;
  }
  return `安装「${displayName}」失败：${detail}`;
}

export function formatSkillDeleteError(skillName: string, error: unknown): {
  message: string;
  shouldRefetch: boolean;
} {
  const { status, detail } = parseSkillHttpError(error);
  if (status === 405 || status === 501 || (status === 404 && /^not found$/i.test(detail))) {
    return {
      message: "当前内核版本不支持在界面删除技能，请升级到 Core cn.17 或更新版本，或前往技能目录手动删除。",
      shouldRefetch: false,
    };
  }
  if (status === 404) {
    return {
      message: `技能「${skillName}」已不存在，已为你刷新列表。`,
      shouldRefetch: true,
    };
  }
  if (status === 403) {
    return {
      message: `无法删除「${skillName}」：该技能受系统保护或位于外部目录（${detail}）。`,
      shouldRefetch: false,
    };
  }
  if (status === 409) {
    return {
      message: `无法删除「${skillName}」：技能已锁定、已固定或存在同名冲突（${detail}）。`,
      shouldRefetch: false,
    };
  }
  return {
    message: `删除技能「${skillName}」失败：${detail}`,
    shouldRefetch: false,
  };
}
