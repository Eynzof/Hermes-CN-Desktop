import { isImeComposingKeyboardEvent } from "@/lib/shortcut-keys";
import { useEffect, useMemo, useState } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { useNavigate } from "react-router-dom";
import { Badge, Button, Field, Input, LoadingState, Textarea } from "@hermes/shared-ui";
import {
  ChatSearchIcon,
  CtrlArrowLeftIcon,
  CtrlArrowRightIcon,
  CtrlCloseIcon,
  CtrlPlusIcon,
} from "@hermes/icons";
import type { McpServerCreate, SkillHubResult } from "@hermes/protocol";
import { useCreateProfile, useProfiles } from "@/hooks/use-profiles";
import { useSkills, useSkillsHubSearch } from "@/hooks/use-skills";
import {
  hasNonAsciiChars,
  isValidProfileSlug,
  setProfileCustomLabel,
  slugifyProfileName,
} from "@/lib/profile-display";
import {
  resolveSkillCategory,
  translateCategory,
  translateSkill,
} from "@/lib/skill-translations";
import {
  parseModelChoiceKey,
  ProfileModelSelect,
  useModelChoices,
} from "@/components/profiles/profile-model-select";
import { SectionShell } from "./section-shell";
import s from "@/components/profiles/profile-builder.module.css";

const STEPS = [
  { id: "identity", label: "身份" },
  { id: "model", label: "模型" },
  { id: "skills", label: "技能" },
  { id: "mcp", label: "MCP" },
  { id: "review", label: "预览" },
] as const;
type StepId = (typeof STEPS)[number]["id"];

export function ProfileBuilderRoute() {
  const navigate = useNavigate();
  const profilesQuery = useProfiles();
  const create = useCreateProfile();
  const { choices, loading: modelLoading } = useModelChoices();
  const skillsQuery = useSkills();
  const hubSearch = useSkillsHubSearch();

  const [step, setStep] = useState<StepId>("identity");
  const [name, setName] = useState("");
  const [customSlug, setCustomSlug] = useState("");
  const [description, setDescription] = useState("");
  const [modelKey, setModelKey] = useState("");

  const [keepAll, setKeepAll] = useState(true);
  const [keptSkills, setKeptSkills] = useState<Set<string>>(new Set());
  const [skillFilter, setSkillFilter] = useState("");

  const [hubQuery, setHubQuery] = useState("");
  const [hubResults, setHubResults] = useState<SkillHubResult[]>([]);
  const [hubSkills, setHubSkills] = useState<SkillHubResult[]>([]);

  const [mcpServers, setMcpServers] = useState<McpServerCreate[]>([]);
  const [mcpDraft, setMcpDraft] = useState({ name: "", url: "", command: "", args: "" });

  const [error, setError] = useState<string | null>(null);

  const skills = skillsQuery.data ?? [];
  const existingSlugs = useMemo(
    () => (profilesQuery.data ?? []).map((p) => p.name),
    [profilesQuery.data],
  );
  const nameTrimmed = name.trim();
  const usesChineseDisplay = hasNonAsciiChars(nameTrimmed);
  const autoSlug = useMemo(
    () => (usesChineseDisplay ? slugifyProfileName(nameTrimmed, existingSlugs) : nameTrimmed),
    [existingSlugs, nameTrimmed, usesChineseDisplay],
  );
  const resolvedSlug = usesChineseDisplay && customSlug.trim() ? customSlug.trim() : autoSlug;
  const nameValid = nameTrimmed.length > 0 && isValidProfileSlug(resolvedSlug);
  const duplicate = existingSlugs.some((slug) => slug === resolvedSlug);
  const picked = parseModelChoiceKey(modelKey);

  // 技能列表到达后，默认勾选当前所有启用的技能（REPLACE 语义的初值）。
  useEffect(() => {
    if (skillsQuery.data && keptSkills.size === 0) {
      setKeptSkills(new Set(skillsQuery.data.filter((sk) => sk.enabled).map((sk) => sk.name)));
    }
  }, [skillsQuery.data, keptSkills.size]);

  const filteredSkills = useMemo(() => {
    const f = skillFilter.trim().toLowerCase();
    if (!f) return skills;
    return skills.filter((sk) => {
      const tr = translateSkill(sk.name, sk.description);
      const cnCategory = translateCategory(resolveSkillCategory(sk.name, sk.category));
      return (
        sk.name.toLowerCase().includes(f) ||
        tr.displayName.toLowerCase().includes(f) ||
        (sk.description || "").toLowerCase().includes(f) ||
        tr.description.toLowerCase().includes(f) ||
        (sk.category || "").toLowerCase().includes(f) ||
        cnCategory.toLowerCase().includes(f)
      );
    });
  }, [skills, skillFilter]);

  const toggleKept = (skillName: string) => {
    setKeptSkills((prev) => {
      const next = new Set(prev);
      if (next.has(skillName)) next.delete(skillName);
      else next.add(skillName);
      return next;
    });
  };

  const runHubSearch = () => {
    const q = hubQuery.trim();
    if (!q) return;
    hubSearch.mutate({ q }, { onSuccess: (r) => setHubResults(r.results) });
  };

  const addHubSkill = (sk: SkillHubResult) => {
    setHubSkills((prev) =>
      prev.some((h) => h.identifier === sk.identifier) ? prev : [...prev, sk],
    );
  };
  const removeHubSkill = (identifier: string) =>
    setHubSkills((prev) => prev.filter((h) => h.identifier !== identifier));

  const addMcpDraft = () => {
    const n = mcpDraft.name.trim();
    if (!n) {
      setError("请给 MCP 服务起个名字");
      return;
    }
    if (!mcpDraft.url.trim() && !mcpDraft.command.trim()) {
      setError("请填写 MCP 服务的 URL 或启动命令");
      return;
    }
    setError(null);
    const entry: McpServerCreate = { name: n };
    if (mcpDraft.url.trim()) entry.url = mcpDraft.url.trim();
    if (mcpDraft.command.trim()) {
      entry.command = mcpDraft.command.trim();
      const args = mcpDraft.args.trim();
      if (args) entry.args = args.split(/\s+/);
    }
    setMcpServers((prev) => [...prev.filter((srv) => srv.name !== n), entry]);
    setMcpDraft({ name: "", url: "", command: "", args: "" });
  };

  const submit = () => {
    setError(null);
    if (!nameValid) {
      setStep("identity");
      setError("名称只能用小写字母、数字、- 和 _，以字母或数字开头，最多 64 个字符");
      return;
    }
    if (duplicate) {
      setStep("identity");
      setError("已经有同名的档案了");
      return;
    }
    create.mutate(
      {
        name: resolvedSlug,
        description: description.trim() || undefined,
        provider: picked?.provider,
        model: picked?.model,
        mcp_servers: mcpServers.length ? mcpServers : undefined,
        keep_skills: keepAll ? undefined : Array.from(keptSkills),
        hub_skills: hubSkills.length ? hubSkills.map((h) => h.identifier) : undefined,
      },
      {
        onSuccess: () => {
          if (nameTrimmed !== resolvedSlug) {
            setProfileCustomLabel(resolvedSlug, nameTrimmed);
          }
          navigate("/profiles");
        },
        onError: (err) => setError(formatOperationError(err, "创建档案")),
      },
    );
  };

  const stepIndex = STEPS.findIndex((st) => st.id === step);
  const goNext = () => {
    if (step === "identity" && (!nameValid || duplicate)) {
      setError(
        duplicate
          ? "已经有同名的档案了"
          : "名称只能用小写字母、数字、- 和 _，以字母或数字开头，最多 64 个字符",
      );
      return;
    }
    setError(null);
    const next = STEPS[Math.min(stepIndex + 1, STEPS.length - 1)];
    setStep(next.id);
  };
  const goBack = () => {
    setError(null);
    setStep(STEPS[Math.max(stepIndex - 1, 0)].id);
  };

  const modelLabel = picked
    ? choices.find((c) => c.key === modelKey)?.label ?? `${picked.provider} · ${picked.model}`
    : "默认（稍后再设）";

  return (
    <SectionShell
      title={(
        <span className={s.titleWithBack}>
          <button
            type="button"
            className={s.backButton}
            aria-label="返回档案"
            title="返回档案"
            onClick={() => navigate("/profiles")}
          >
            <CtrlArrowLeftIcon size={16} />
          </button>
          <span className={s.titleText}>新建档案</span>
        </span>
      )}
      sub="按步骤创建"
    >
      <div className={s.wrap}>
        <div className={s.stepper}>
          {STEPS.map((st, i) => (
            <span key={st.id} style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              {i > 0 && <span className={s.stepSep} />}
              <button
                type="button"
                className={s.stepBtn}
                data-active={st.id === step ? "true" : undefined}
                disabled={i > 0 && !nameValid}
                onClick={() => setStep(st.id)}
              >
                <span className={s.stepNum}>{i + 1}</span>
                {st.label}
              </button>
            </span>
          ))}
        </div>

        {step === "identity" && (
          <div className={s.panel}>
            <Field label="名称" required hint="支持中文显示名（自动生成底层目录标识）或小写字母 / 数字 / - / _">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如 我的工作助手（或例如 work / sandbox）"
                autoFocus
                invalid={Boolean(name) && (!nameValid || duplicate)}
              />
            </Field>
            {usesChineseDisplay && (
              <Field label="底层目录标识（可选微调）" hint={`将保存为目录 ${resolvedSlug}，界面始终显示「${nameTrimmed}」。`}>
                <Input
                  value={customSlug}
                  onChange={(e) => setCustomSlug(e.target.value)}
                  placeholder={autoSlug}
                  mono
                  controlSize="sm"
                />
              </Field>
            )}
            <Field label="描述（可选）">
              <Textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="用一两句话说明这个档案是做什么的。"
                style={{ minHeight: 80 }}
              />
            </Field>
          </div>
        )}

        {step === "model" && (
          <div className={s.panel}>
            <p className={s.panelHint}>给这个档案选服务商和模型。不选则用默认，之后也可以再设。</p>
            <Field label="模型">
              <ProfileModelSelect
                value={modelKey}
                onChange={setModelKey}
                choices={choices}
                noneLabel={modelLoading ? "加载中…" : "默认（稍后再设）"}
              />
            </Field>
          </div>
        )}

        {step === "skills" && (
          <div className={s.panel}>
            <label className={s.skillRow} style={{ cursor: "pointer" }}>
              <input type="checkbox" checked={keepAll} onChange={(e) => setKeepAll(e.target.checked)} />
              <span className={s.skillMain}>
                <span className={s.skillName}>从完整默认技能包开始（推荐）</span>
                <span className={s.skillDesc}>取消勾选后可以自己挑选要保留的技能。hermes-agent 是必需的，会一直保留；没选中的技能在新档案里会被停用。</span>
              </span>
            </label>

            {!keepAll && (
              <>
                <Input
                  value={skillFilter}
                  onChange={(e) => setSkillFilter(e.target.value)}
                  placeholder="按名称、描述或分类筛选技能"
                  controlSize="sm"
                />
                <div className={s.list}>
                  {skillsQuery.isLoading ? (
                    <LoadingState variant="block" label="正在加载技能…" />
                  ) : filteredSkills.length === 0 ? (
                    <div className={s.emptyHint}>没有匹配的技能</div>
                  ) : (
                    filteredSkills.map((sk) => {
                      const tr = translateSkill(sk.name, sk.description);
                      const effectiveCategory = resolveSkillCategory(sk.name, sk.category);
                      const cnCategory = translateCategory(effectiveCategory);
                      return (
                        <label key={sk.name} className={s.skillRow}>
                          <input
                            type="checkbox"
                            checked={sk.name === "hermes-agent" || keptSkills.has(sk.name)}
                            disabled={sk.name === "hermes-agent"}
                            onChange={() => toggleKept(sk.name)}
                          />
                          <span className={s.skillMain}>
                            <span className={s.skillName}>
                              {tr.displayName}
                              {sk.name === "hermes-agent" && <Badge size="sm">必需</Badge>}
                              {(sk.category || effectiveCategory !== "other") && (
                                <Badge variant="outline" size="sm">
                                  {cnCategory}
                                </Badge>
                              )}
                            </span>
                            {tr.description && <span className={s.skillDesc}>{tr.description}</span>}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </>
            )}

            <Field label="从技能中心添加" hint="搜索并安装技能中心里的技能，如 linear、hyperliquid。">
              <div className={s.searchRow}>
                <Input
                  value={hubQuery}
                  onChange={(e) => setHubQuery(e.target.value)}
                  placeholder="搜索技能中心…"
                  controlSize="sm"
                  onKeyDown={(e) => {
                    if (isImeComposingKeyboardEvent(e)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      runHubSearch();
                    }
                  }}
                />
                <Button
                  variant="outline"
                  size="sm"
                  leadingIcon={<ChatSearchIcon size={12} />}
                  onClick={runHubSearch}
                  loading={hubSearch.isPending}
                >
                  搜索
                </Button>
              </div>
            </Field>
            {hubResults.length > 0 && (
              <div className={s.list}>
                {hubResults.map((r) => (
                  <div key={r.identifier} className={s.hubResult}>
                    <span className={s.skillMain}>
                      <span className={s.skillName}>
                        {r.name}
                        <Badge variant="outline" size="sm">
                          {r.source}
                        </Badge>
                      </span>
                      {r.description && <span className={s.skillDesc}>{r.description}</span>}
                    </span>
                    <Button variant="soft" size="xs" onClick={() => addHubSkill(r)}>
                      添加
                    </Button>
                  </div>
                ))}
              </div>
            )}
            {hubSkills.length > 0 && (
              <div className={s.chips}>
                {hubSkills.map((h) => (
                  <span key={h.identifier} className={s.chip}>
                    {h.name}
                    <button
                      type="button"
                      className={s.chipRemove}
                      onClick={() => removeHubSkill(h.identifier)}
                      aria-label={`移除 ${h.name}`}
                    >
                      <CtrlCloseIcon size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {step === "mcp" && (
          <div className={s.panel}>
            <p className={s.panelHint}>给这个档案添加 MCP 服务：HTTP 类型填 URL，stdio 类型填命令和参数。不需要的话可以跳过。</p>
            <div className={s.mcpGrid}>
              <Field label="名称">
                <Input
                  value={mcpDraft.name}
                  onChange={(e) => setMcpDraft((d) => ({ ...d, name: e.target.value }))}
                  controlSize="sm"
                />
              </Field>
              <Field label="URL（HTTP）">
                <Input
                  value={mcpDraft.url}
                  onChange={(e) => setMcpDraft((d) => ({ ...d, url: e.target.value }))}
                  controlSize="sm"
                  mono
                />
              </Field>
              <Field label="启动命令（stdio）">
                <Input
                  value={mcpDraft.command}
                  onChange={(e) => setMcpDraft((d) => ({ ...d, command: e.target.value }))}
                  controlSize="sm"
                  mono
                />
              </Field>
              <Field label="参数（用空格分隔）">
                <Input
                  value={mcpDraft.args}
                  onChange={(e) => setMcpDraft((d) => ({ ...d, args: e.target.value }))}
                  controlSize="sm"
                  mono
                />
              </Field>
            </div>
            <div>
              <Button variant="outline" size="sm" leadingIcon={<CtrlPlusIcon size={12} />} onClick={addMcpDraft}>
                添加服务
              </Button>
            </div>
            {mcpServers.length > 0 && (
              <div className={s.mcpList}>
                {mcpServers.map((srv) => (
                  <div key={srv.name} className={s.mcpItem}>
                    <span className={s.mcpItemMain}>
                      <span className={s.mcpItemName}>{srv.name}</span>{" "}
                      <span className={s.mcpItemMeta}>
                        {srv.url ?? `${srv.command ?? ""} ${(srv.args ?? []).join(" ")}`.trim()}
                      </span>
                    </span>
                    <button
                      type="button"
                      className={s.chipRemove}
                      onClick={() => setMcpServers((prev) => prev.filter((p) => p.name !== srv.name))}
                      aria-label={`移除 ${srv.name}`}
                    >
                      <CtrlCloseIcon size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {step === "review" && (
          <div className={s.panel}>
            <ReviewRow
              label="名称"
              value={
                nameTrimmed && nameTrimmed !== resolvedSlug
                  ? `${nameTrimmed} (${resolvedSlug})`
                  : resolvedSlug || "—"
              }
            />
            <ReviewRow label="描述" value={description.trim() || "—"} />
            <ReviewRow label="模型" value={modelLabel} />
            <ReviewRow
              label="技能"
              value={
                keepAll
                  ? "完整默认技能包"
                  : `保留 ${keptSkills.size} 个技能`
              }
            />
            {hubSkills.length > 0 && (
              <ReviewRow label="技能中心" value={hubSkills.map((h) => h.name).join("、")} />
            )}
            <ReviewRow
              label="MCP"
              value={mcpServers.length ? mcpServers.map((m) => m.name).join("、") : "无"}
            />
          </div>
        )}

        {error && <div className={s.formError}>{error}</div>}

        <div className={s.nav}>
          <Button
            variant="outline"
            leadingIcon={<CtrlArrowLeftIcon size={16} />}
            onClick={goBack}
            disabled={stepIndex === 0 || create.isPending}
          >
            上一步
          </Button>
          <div className={s.navRight}>
            {step === "review" ? (
              <Button
                variant="solid"
                tone="accent"
                onClick={submit}
                loading={create.isPending}
                disabled={!nameValid || duplicate}
              >
                创建档案
              </Button>
            ) : (
              <Button
                variant="solid"
                tone="accent"
                trailingIcon={<CtrlArrowRightIcon size={16} />}
                onClick={goNext}
              >
                下一步
              </Button>
            )}
          </div>
        </div>
      </div>
    </SectionShell>
  );
}

function ReviewRow({ label, value }: { label: string; value: string }) {
  return (
    <div className={s.reviewRow}>
      <span className={s.reviewLabel}>{label}</span>
      <span className={s.reviewValue}>{value}</span>
    </div>
  );
}
