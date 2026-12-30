import { classifyOperationError, formatOperationError } from "@/lib/error-normalizer";
import { httpErrorDetailOf, httpStatusOf } from "@/lib/http-error";

interface ParsedHttpError {
  status: number | null;
  detail: string;
}

export function parseSkillHttpError(error: unknown): ParsedHttpError {
  const status = httpStatusOf(error);
  if (status !== null) {
    return { status, detail: httpErrorDetailOf(error) ?? "" };
  }
  return { status: null, detail: formatOperationError(error, "未知错误") };
}

function fallbackHttpDetail(error: unknown, detail: string): string {
  return detail || classifyOperationError(error, { domain: "operation", fallbackTitle: "请稍后重试" }).title;
}

export function formatOfficialSkillInstallError(displayName: string, error: unknown): string {
  const { status, detail } = parseSkillHttpError(error);
  if (status === null) {
    return classifyOperationError(error, {
      domain: "operation",
      action: `启用「${displayName}」`,
    }).title;
  }
  const safeDetail = fallbackHttpDetail(error, detail);
  if (status === 404 || status === 405 || status === 501) {
    if (status === 404 && /official skill|not found/i.test(detail) && !/^not found$/i.test(detail)) {
      return `未在官方技能库中找到「${displayName}」：${safeDetail}`;
    }
    return "当前内核版本暂不支持启用官方技能，请升级内核后再试。";
  }
  if (status === 409) {
    return `无法启用「${displayName}」：目标目录或同名技能存在冲突（${safeDetail}）。`;
  }
  if (status === 422) {
    return `无法启用「${displayName}」：${safeDetail}`;
  }
  return `启用「${displayName}」失败：${safeDetail}`;
}

export function formatSkillDeleteError(skillName: string, error: unknown): {
  message: string;
  shouldRefetch: boolean;
} {
  const { status, detail } = parseSkillHttpError(error);
  if (status === null) {
    return {
      message: classifyOperationError(error, {
        domain: "operation",
        action: `删除技能「${skillName}」`,
      }).title,
      shouldRefetch: false,
    };
  }
  const safeDetail = fallbackHttpDetail(error, detail);
  if (status === 405 || status === 501 || (status === 404 && /^not found$/i.test(detail))) {
    return {
      message: "当前内核版本不支持在界面删除技能，请升级内核，或前往技能目录手动删除。",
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
      message: `无法删除「${skillName}」：该技能受系统保护或位于外部目录（${safeDetail}）。`,
      shouldRefetch: false,
    };
  }
  if (status === 409) {
    return {
      message: `无法删除「${skillName}」：技能已锁定、已固定或存在同名冲突（${safeDetail}）。`,
      shouldRefetch: false,
    };
  }
  return {
    message: `删除技能「${skillName}」失败：${safeDetail}`,
    shouldRefetch: false,
  };
}

function isRouteNotFoundDetail(detail: string): boolean {
  const trimmed = detail.trim();
  return !trimmed || /^(?:not found|http 404:?)$/i.test(trimmed);
}

export function isUnsupportedLockEndpointError(error: unknown): boolean {
  const { status, detail } = parseSkillHttpError(error);
  if (status === 405 || status === 501) return true;
  if (status === 404 && isRouteNotFoundDetail(detail)) return true;
  return false;
}

export function formatSkillLockError(
  skillName: string,
  nextLocked: boolean,
  error: unknown,
): {
  message: string;
  unsupported: boolean;
  shouldRefetch: boolean;
} {
  const { status, detail } = parseSkillHttpError(error);
  const verb = nextLocked ? "锁定" : "解锁";
  if (isUnsupportedLockEndpointError(error)) {
    return {
      message: "当前内核版本不支持防改写锁定，请升级内核。",
      unsupported: true,
      shouldRefetch: false,
    };
  }
  if (status === null) {
    return {
      message: classifyOperationError(error, {
        domain: "operation",
        action: `${verb}技能「${skillName}」`,
      }).title,
      unsupported: false,
      shouldRefetch: false,
    };
  }
  const safeDetail = fallbackHttpDetail(error, detail);
  if (status === 404) {
    return {
      message: `技能「${skillName}」已不存在，已为你刷新列表。`,
      unsupported: false,
      shouldRefetch: true,
    };
  }
  if (status === 500) {
    return {
      message: `${verb}技能「${skillName}」失败：服务端无法写入锁定记录（${safeDetail}）。`,
      unsupported: false,
      shouldRefetch: false,
    };
  }
  return {
    message: `${verb}技能「${skillName}」失败：${safeDetail}`,
    unsupported: false,
    shouldRefetch: false,
  };
}

export function formatSkillContentSaveError(
  skillName: string,
  error: unknown,
): {
  message: string;
  shouldRefetch: boolean;
  unsupported: boolean;
} {
  const { status, detail } = parseSkillHttpError(error);
  if (status === 405 || status === 501 || (status === 404 && isRouteNotFoundDetail(detail))) {
    return {
      message: "当前内核版本不支持页内保存 SKILL.md，请升级内核或前往技能目录手动编辑。",
      shouldRefetch: false,
      unsupported: true,
    };
  }
  if (status === null) {
    return {
      message: classifyOperationError(error, {
        domain: "operation",
        action: `保存技能「${skillName}」`,
      }).title,
      shouldRefetch: false,
      unsupported: false,
    };
  }
  const safeDetail = fallbackHttpDetail(error, detail);
  if (status === 400) {
    return {
      message: `保存失败，SKILL.md 格式或内容未通过内核校验：${safeDetail}`,
      shouldRefetch: false,
      unsupported: false,
    };
  }
  if (status === 404) {
    return {
      message: `保存失败：技能「${skillName}」已不存在，已为你刷新列表。`,
      shouldRefetch: true,
      unsupported: false,
    };
  }
  if (status === 500) {
    return {
      message: `保存失败：内核写入 SKILL.md 时发生错误（${safeDetail}）。`,
      shouldRefetch: false,
      unsupported: false,
    };
  }
  return {
    message: `保存技能「${skillName}」失败：${safeDetail}`,
    shouldRefetch: false,
    unsupported: false,
  };
}
