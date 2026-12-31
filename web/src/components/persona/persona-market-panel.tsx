import { useEffect, useMemo, useState } from "react";
import {
  AiSoulIcon,
  ChatBookmarkIcon,
  ChatSearchIcon,
  CtrlCheckIcon,
  CtrlChevronRightIcon,
  CtrlCloseIcon,
  NavExternalIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { Button, Dialog, Select } from "@hermes/shared-ui";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import {
  filterPersonaMarket,
  loadPersonaPrompt,
  personaMarketCategories,
  personaMarketItems,
  personaMarketSource,
  type PersonaMarketItem,
} from "@/lib/persona-market";
import { formatOperationError } from "@/lib/error-normalizer";
import s from "./persona-market-panel.module.css";

const PAGE_SIZE = 24;
export const PERSONA_OVERWRITE_DIALOG_TITLE = "覆盖当前人格？";
export const PERSONA_OVERWRITE_DIALOG_DESCRIPTION = "当前已经设置了人格，应用这个模板会替换掉现有的 SOUL.md。原来的内容会自动存进历史版本，之后随时可以恢复。";

export function shouldConfirmPersonaOverwrite(currentSoul: string, dirty: boolean): boolean {
  return currentSoul.trim().length > 0 || dirty;
}

interface PersonaMarketPanelProps {
  profile: string;
  currentSoul: string;
  dirty: boolean;
  applying: boolean;
  onApply(prompt: string, persona: PersonaMarketItem): Promise<void>;
  /** 把市场人格另存为当前档案的用户预设（不改 SOUL.md）。 */
  onSaveAsPreset?(prompt: string, persona: PersonaMarketItem): Promise<void>;
}

export function PersonaMarketPanel({
  profile,
  currentSoul,
  dirty,
  applying,
  onApply,
  onSaveAsPreset,
}: PersonaMarketPanelProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<PersonaMarketItem | null>(null);
  const [prompt, setPrompt] = useState("");
  const [loadingPrompt, setLoadingPrompt] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [appliedId, setAppliedId] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [presetSavedId, setPresetSavedId] = useState<string | null>(null);
  const [savingPreset, setSavingPreset] = useState(false);

  const savePreset = async () => {
    if (!selected || !prompt || !onSaveAsPreset || savingPreset) return;
    setSavingPreset(true);
    setDialogError(null);
    try {
      await onSaveAsPreset(prompt, selected);
      setPresetSavedId(selected.id);
    } catch (error) {
      setDialogError(formatOperationError(error, "保存人格预设"));
    } finally {
      setSavingPreset(false);
    }
  };

  const filtered = useMemo(() => filterPersonaMarket(query, category), [query, category]);
  const visible = filtered.slice(0, visibleCount);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [query, category]);

  useEffect(() => {
    if (!selected) {
      setPrompt("");
      setDialogError(null);
      return;
    }
    let cancelled = false;
    setLoadingPrompt(true);
    setDialogError(null);
    void loadPersonaPrompt(selected.id)
      .then((content) => {
        if (!cancelled) setPrompt(content);
      })
      .catch((error: unknown) => {
        if (!cancelled) setDialogError(formatOperationError(error, "读取人格模板"));
      })
      .finally(() => {
        if (!cancelled) setLoadingPrompt(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  const applySelected = async () => {
    if (!selected || !prompt || applying) return;

    setDialogError(null);
    try {
      await onApply(prompt, selected);
      setAppliedId(selected.id);
      setConfirmOpen(false);
    } catch (error) {
      setDialogError(formatOperationError(error, "应用人格模板"));
    }
  };

  const handleApply = () => {
    if (!selected || !prompt || applying) return;
    if (shouldConfirmPersonaOverwrite(currentSoul, dirty)) {
      setConfirmOpen(true);
      return;
    }
    void applySelected();
  };

  const openPersona = (persona: PersonaMarketItem) => {
    setPrompt("");
    setLoadingPrompt(true);
    setDialogError(null);
    setSelected(persona);
  };

  return (
    <div className={s.market}>
      <div className={s.marketIntro}>
        <div>
          <span className={s.eyebrow}>内置人格市场</span>
          <h2>为 Hermes 选择一位专业搭档</h2>
          <p>
            215 个中文专业人格，都已改写成 SOUL.md 格式。挑一个角色，看看完整提示词，就能直接应用到当前档案。
          </p>
        </div>
        <div className={s.marketCount}>
          <strong>{personaMarketItems.length}</strong>
          <span>个人格</span>
        </div>
      </div>

      <div className={s.filters}>
        <label className={s.searchBox}>
          <ChatSearchIcon size={16} aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索角色、能力或关键词"
            aria-label="搜索人格"
          />
          {query && (
            <button type="button" onClick={() => setQuery("")} aria-label="清空搜索">
              <CtrlCloseIcon size={16} />
            </button>
          )}
        </label>
        <label className={s.categorySelect}>
          <span>领域</span>
          <Select fullWidth={false} value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="all">全部领域</option>
            {personaMarketCategories.map((item) => (
              <option key={item.id} value={item.id}>{item.label}</option>
            ))}
          </Select>
        </label>
      </div>

      <div className={s.resultBar}>
        <span>找到 {filtered.length} 个人格</span>
        {(query || category !== "all") && (
          <button type="button" onClick={() => { setQuery(""); setCategory("all"); }}>
            重置筛选
          </button>
        )}
      </div>

      {visible.length ? (
        <div className={s.grid}>
          {visible.map((persona) => (
            <button
              type="button"
              key={persona.id}
              className={s.card}
              onClick={() => openPersona(persona)}
            >
              <span className={s.emoji} aria-hidden="true">{persona.emoji}</span>
              <span className={s.cardBody}>
                <span className={s.cardMeta}>{persona.categoryLabel}</span>
                <strong>{persona.name}</strong>
                <span className={s.description}>{persona.description}</span>
              </span>
              <span className={s.cardArrow} aria-hidden="true"><CtrlChevronRightIcon size={16} /></span>
            </button>
          ))}
        </div>
      ) : (
        <div className={s.empty}>没有匹配的人格，换个关键词试试。</div>
      )}

      {visibleCount < filtered.length && (
        <div className={s.loadMore}>
          <Button type="button" variant="outline" onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>
            查看更多 · 还剩 {filtered.length - visibleCount} 个
          </Button>
        </div>
      )}

      <div className={s.attribution}>
        <span>提示词源自 MIT 许可的 Agency Agents，并采用社区中文译本。</span>
        <a href={personaMarketSource.upstreamRepository} target="_blank" rel="noreferrer">
          官方项目 <NavExternalIcon size={12} />
        </a>
        <a href={personaMarketSource.translationRepository} target="_blank" rel="noreferrer">
          中文译本 <NavExternalIcon size={12} />
        </a>
      </div>

      <Dialog.Root
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) {
            setConfirmOpen(false);
            setSelected(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay />
          <Dialog.Content className={s.dialog} aria-describedby="persona-detail-description">
            {selected && (
              <>
                <header className={s.dialogHead}>
                  <span className={s.dialogEmoji} aria-hidden="true">{selected.emoji}</span>
                  <div>
                    <span>{selected.categoryLabel}</span>
                    <Dialog.Title>{selected.name}</Dialog.Title>
                    <Dialog.Description id="persona-detail-description">
                      {selected.description}
                    </Dialog.Description>
                  </div>
                  <Dialog.Close asChild>
                    <button type="button" className={s.closeButton} aria-label="关闭人格详情"><CtrlCloseIcon size={16} /></button>
                  </Dialog.Close>
                </header>

                <div className={s.promptMeta}>
                  <span><AiSoulIcon size={12} /> 完整中文提示词</span>
                  <span>{selected.characterCount.toLocaleString()} 字符</span>
                </div>
                <div className={s.promptPreview}>
                  {loadingPrompt ? (
                    <div className={s.promptState}>正在载入提示词…</div>
                  ) : prompt ? (
                    <MarkdownText text={prompt} />
                  ) : (
                    <div className={s.promptState}>提示词加载失败</div>
                  )}
                </div>

                {dialogError && <div className={s.dialogError}>{dialogError}</div>}
                {appliedId === selected.id && (
                  <div className={s.applied}><CtrlCheckIcon size={16} /> 已应用到档案 {profile}</div>
                )}
                {presetSavedId === selected.id && appliedId !== selected.id && (
                  <div className={s.applied}><CtrlCheckIcon size={16} /> 已存为预设，可以在「Hermes 人格」里切换</div>
                )}

                <footer className={s.dialogFooter}>
                  <span>应用后会替换当前档案的 SOUL.md，原内容会留在历史版本里</span>
                  <Dialog.Close asChild><Button type="button" variant="outline">取消</Button></Dialog.Close>
                  {onSaveAsPreset && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!prompt || loadingPrompt || savingPreset || presetSavedId === selected.id}
                      loading={savingPreset}
                      onClick={() => void savePreset()}
                    >
                      <ChatBookmarkIcon size={16} />
                      {presetSavedId === selected.id ? "已存为预设" : "存为预设"}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="solid"
                    tone="accent"
                    disabled={!prompt || loadingPrompt || applying}
                    onClick={handleApply}
                  >
                    <AiSoulIcon size={16} />
                    {applying ? "应用中…" : appliedId === selected.id ? "再次应用" : "立即应用"}
                  </Button>
                </footer>
              </>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={confirmOpen} onOpenChange={setConfirmOpen}>
        <Dialog.Portal>
          <Dialog.Overlay />
          <Dialog.Content
            className={s.confirmDialog}
            aria-describedby="persona-overwrite-description"
            data-testid="persona-overwrite-dialog"
          >
            <div className={s.confirmIcon}><SysWarnIcon size={24} /></div>
            <Dialog.Title>{PERSONA_OVERWRITE_DIALOG_TITLE}</Dialog.Title>
            <Dialog.Description id="persona-overwrite-description">
              {PERSONA_OVERWRITE_DIALOG_DESCRIPTION}
            </Dialog.Description>
            <div className={s.confirmContext}>
              <span>即将应用</span>
              <strong>{selected?.name ?? "所选人格"}</strong>
              <small>
                档案：{profile}{dirty ? " · 有未保存的修改" : ""}
              </small>
            </div>
            <div className={s.confirmActions}>
              <Button type="button" variant="outline" onClick={() => setConfirmOpen(false)}>
                取消
              </Button>
              <Button
                type="button"
                variant="solid"
                tone="accent"
                disabled={applying}
                onClick={() => void applySelected()}
              >
                {applying ? "应用中…" : "覆盖并应用"}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
