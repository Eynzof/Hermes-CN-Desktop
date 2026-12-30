import { useMemo, useState } from "react";
import { useAtomValue } from "jotai";
import {
  AiMcpIcon,
  ChatCopyIcon,
  ChatSearchIcon,
  CtrlPlusIcon,
  NavExternalIcon,
} from "@hermes/icons";
import {
  isPublicHttpsUrl,
  type RemoteMcpDirectoryEntry,
} from "@hermes/protocol";
import { Badge, Button } from "@hermes/shared-ui";
import { CopyButton } from "@/components/ui/copy-button";
import { openExternalUrl } from "@/lib/external-links";
import {
  isCommunityFeaturesEnabled,
  remoteConfigExtensionsAtom,
} from "@/lib/remote-config";
import type { McpAddDialogInitialValues } from "./mcp-add-dialog";
import s from "./mcp-directory-panel.module.css";

type CategoryFilter = "all" | RemoteMcpDirectoryEntry["category"];
type RegionFilter = "all" | RemoteMcpDirectoryEntry["region"];

const CATEGORY_OPTIONS: readonly { value: CategoryFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "search", label: "搜索" },
  { value: "docs", label: "文档" },
  { value: "dev", label: "开发" },
  { value: "office", label: "办公" },
  { value: "data", label: "数据" },
  { value: "media", label: "媒体" },
  { value: "community", label: "社区" },
];

const CATEGORY_LABEL_MAP: Record<RemoteMcpDirectoryEntry["category"], string> = {
  search: "搜索",
  docs: "文档",
  dev: "开发",
  office: "办公",
  data: "数据",
  media: "媒体",
  community: "社区",
};

const REGION_OPTIONS: readonly { value: RegionFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "cn", label: "国内优先" },
  { value: "global", label: "全球" },
];

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|webp|svg\+xml);base64,([A-Za-z0-9+/]+=*)$/;

function isSafeRenderableIconDataUri(value: string | undefined): value is string {
  if (!value || value.length > 16_384) return false;
  const match = SAFE_DATA_IMAGE_RE.exec(value);
  if (!match) return false;
  if (match[1] !== "svg+xml") return true;
  try {
    const decoded = atob(match[2]!);
    if (/<(?:script|iframe|foreignObject|image|use|style|animate|set|object|embed|a\b)/i.test(decoded)) {
      return false;
    }
    return !/javascript\s*:|xlink:href|href\s*=|on[a-z]+\s*=/i.test(decoded);
  } catch {
    return false;
  }
}

function badgeLabel(badge: RemoteMcpDirectoryEntry["badge"]): string | null {
  switch (badge) {
    case "official":
      return "官方";
    case "community_pick":
      return "社区精选";
    case "recommended":
      return "推荐";
    default:
      return null;
  }
}

export function sanitizeMcpServerName(rawId: string): string {
  const cleaned = rawId.trim().replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "mcp-server";
}

export function formatMcpRecipeCommand(
  entry: Extract<RemoteMcpDirectoryEntry, { kind: "recipe" }>,
): string {
  const quoteArg = (arg: string) => (/\s/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg);
  return [entry.recipe.command, ...entry.recipe.args.map(quoteArg)].join(" ");
}

export function formatMcpRecipeConfigJson(
  entry: Extract<RemoteMcpDirectoryEntry, { kind: "recipe" }>,
): string {
  const payload: {
    name: string;
    command: string;
    args: string[];
    env?: Record<string, string>;
  } = {
    name: sanitizeMcpServerName(entry.id),
    command: entry.recipe.command,
    args: entry.recipe.args,
  };
  if (entry.recipe.envTemplate && Object.keys(entry.recipe.envTemplate).length > 0) {
    payload.env = entry.recipe.envTemplate;
  }
  return JSON.stringify(payload, null, 2);
}

export function buildRemotePrefillValues(
  entry: Extract<RemoteMcpDirectoryEntry, { kind: "remote" }>,
): McpAddDialogInitialValues {
  return {
    name: sanitizeMcpServerName(entry.id),
    transport: "http",
    url: entry.url,
    authHint: entry.authHint,
    headerName: entry.headerName,
    envKeyHint: entry.envKeyHint,
    docsUrl: entry.docsUrl,
  };
}

export interface McpDirectoryPanelProps {
  /** Opens and prefills the existing Add MCP Server dialog for explicit user review. */
  onPrefillRemote: (initialValues: McpAddDialogInitialValues) => void;
}

export function McpDirectoryPanel({ onPrefillRemote }: McpDirectoryPanelProps) {
  const extensions = useAtomValue(remoteConfigExtensionsAtom);
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [region, setRegion] = useState<RegionFilter>("all");
  const [search, setSearch] = useState("");

  const entries = useMemo<RemoteMcpDirectoryEntry[]>(() => {
    if (!isCommunityFeaturesEnabled() || !extensions?.verified || !extensions.mcpDirectory) {
      return [];
    }
    return extensions.mcpDirectory.entries;
  }, [extensions]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (category !== "all" && entry.category !== category) return false;
      if (region !== "all" && entry.region !== region) return false;
      if (!q) return true;
      const haystack = [
        entry.id,
        entry.name,
        entry.summary,
        CATEGORY_LABEL_MAP[entry.category],
        ...entry.tags,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [category, entries, region, search]);

  if (entries.length === 0) return null;

  return (
    <section
      className={s.section}
      aria-label="推荐 MCP 目录"
      data-testid="mcp-directory-panel"
    >
      <div className={s.sectionHead}>
        <AiMcpIcon size={16} aria-hidden="true" />
        <span className={s.sectionTitle}>推荐 MCP 目录</span>
        <span className={s.sectionCount}>{entries.length}</span>
      </div>
      <p className={s.sectionDesc}>
        精选国内与常用 MCP 服务。远程服务仅预填表单供你确认后保存；本地命令配方仅提供复制，不会自动执行。
      </p>

      <div className={s.toolbar}>
        <div className={s.searchInput}>
          <ChatSearchIcon size={16} className={s.searchIcon} aria-hidden="true" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索 MCP 名称、简介或标签…"
            aria-label="搜索推荐 MCP 目录"
          />
        </div>

        <div className={s.seg} role="group" aria-label="区域筛选">
          {REGION_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              data-active={region === opt.value}
              onClick={() => setRegion(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className={s.categoryBar} role="group" aria-label="分类筛选">
        {CATEGORY_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            className={s.categoryChip}
            data-active={category === opt.value}
            onClick={() => setCategory(opt.value)}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className={s.emptyPane}>
          <span>没有符合筛选条件的推荐 MCP 服务。</span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => {
              setCategory("all");
              setRegion("all");
              setSearch("");
            }}
          >
            重置筛选
          </Button>
        </div>
      ) : (
        <div className={s.grid} role="list" aria-label="推荐 MCP 列表">
          {filtered.map((entry) => {
            const badgeText = badgeLabel(entry.badge);
            const docsUrl =
              entry.docsUrl && isPublicHttpsUrl(entry.docsUrl) ? entry.docsUrl : undefined;
            const iconUri = isSafeRenderableIconDataUri(entry.iconDataUri)
              ? entry.iconDataUri
              : undefined;

            return (
              <article
                key={entry.id}
                className={s.card}
                role="listitem"
                data-testid={`mcp-directory-card-${entry.id}`}
                data-kind={entry.kind}
              >
                <div className={s.cardHead}>
                  <div className={s.cardIdentity}>
                    {iconUri ? (
                      <img
                        src={iconUri}
                        alt=""
                        aria-hidden="true"
                        className={s.cardIcon}
                        width={28}
                        height={28}
                      />
                    ) : null}
                    <div className={s.cardTitleWrap}>
                      <div className={s.cardTitleRow}>
                        <h3 className={s.cardTitle}>{entry.name}</h3>
                        {badgeText ? (
                          <Badge
                            tone={entry.badge === "official" ? "accent" : "info"}
                            variant="soft"
                            size="sm"
                          >
                            {badgeText}
                          </Badge>
                        ) : null}
                      </div>
                      <div className={s.cardBadges}>
                        <Badge tone="neutral" variant="soft" size="sm">
                          {CATEGORY_LABEL_MAP[entry.category]}
                        </Badge>
                        <Badge tone="neutral" variant="soft" size="sm">
                          {entry.region === "cn" ? "国内优先" : "全球"}
                        </Badge>
                        <Badge
                          tone={entry.kind === "remote" ? "success" : "warning"}
                          variant="soft"
                          size="sm"
                        >
                          {entry.kind === "remote"
                            ? entry.transport === "sse"
                              ? "远程 SSE"
                              : "远程 HTTP"
                            : "本地配方 · 仅复制"}
                        </Badge>
                      </div>
                    </div>
                  </div>
                </div>

                <p className={s.summary}>{entry.summary}</p>

                {entry.kind === "remote" ? (
                  <div className={s.metaBox}>
                    <pre className={s.codeBlock}>{entry.url}</pre>
                    {entry.authHint ? (
                      <p className={s.hintLine}>认证提示：{entry.authHint}</p>
                    ) : null}
                    {entry.headerName ? (
                      <p className={s.hintLine}>
                        请求头：<code>{entry.headerName}</code>
                      </p>
                    ) : null}
                    {entry.envKeyHint ? (
                      <p className={s.hintLine}>
                        密钥环境变量：<code>{entry.envKeyHint}</code>
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <div className={s.metaBox}>
                    <pre className={s.codeBlock}>{formatMcpRecipeCommand(entry)}</pre>
                    {entry.recipe.envTemplate &&
                    Object.keys(entry.recipe.envTemplate).length > 0 ? (
                      <p className={s.hintLine}>
                        环境变量模板：
                        {Object.entries(entry.recipe.envTemplate).map(([key, val], idx) => (
                          <span key={key}>
                            {idx > 0 ? " · " : " "}
                            <code>
                              {key}={val || "<your-value>"}
                            </code>
                          </span>
                        ))}
                      </p>
                    ) : null}
                    {entry.recipe.mirrorHint ? (
                      <p className={s.mirrorTip}>国内加速提示：{entry.recipe.mirrorHint}</p>
                    ) : null}
                  </div>
                )}

                {entry.tags.length > 0 ? (
                  <div className={s.tagsRow}>
                    {entry.tags.map((tag) => (
                      <span key={tag} className={s.tag}>
                        #{tag}
                      </span>
                    ))}
                  </div>
                ) : null}

                <div className={s.cardFoot}>
                  <div className={s.cardActions}>
                    {entry.kind === "remote" ? (
                      <Button
                        type="button"
                        variant="solid"
                        tone="accent"
                        size="sm"
                        leadingIcon={<CtrlPlusIcon size={12} />}
                        onClick={() => onPrefillRemote(buildRemotePrefillValues(entry))}
                      >
                        填入表单
                      </Button>
                    ) : (
                      <>
                        <CopyButton
                          text={formatMcpRecipeCommand(entry)}
                          className={s.copyBtn}
                        >
                          <ChatCopyIcon size={12} />
                          复制命令
                        </CopyButton>
                        <CopyButton
                          text={formatMcpRecipeConfigJson(entry)}
                          className={s.copyBtn}
                        >
                          <ChatCopyIcon size={12} />
                          复制配置
                        </CopyButton>
                      </>
                    )}
                  </div>

                  {docsUrl ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      trailingIcon={<NavExternalIcon size={12} />}
                      onClick={() => void openExternalUrl(docsUrl)}
                    >
                      查看文档
                    </Button>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
