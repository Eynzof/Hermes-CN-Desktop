import { writeWorkspacePath } from "@/lib/workspaces";
import ReactDOMServer from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { SAVED_MICROPHONE_BLOCK } from "@/lib/microphone-permission";
import { ComposerErrorMessage, GooseComposer, isComposerComposing } from "./goose-composer";
import { ModelPickerReasoningBar, resolveModelReasoningSupport } from "./goose-composer-reasoning";

function renderComposer(element: ReactElement): string {
  return ReactDOMServer.renderToStaticMarkup(
    <MemoryRouter>
      {element}
    </MemoryRouter>,
  );
}

describe("ComposerErrorMessage", () => {
  it("offers microphone recovery only for a saved application block", () => {
    const render = (message: string) => ReactDOMServer.renderToStaticMarkup(<ComposerErrorMessage message={message} />);
    expect(render(SAVED_MICROPHONE_BLOCK)).toContain("重新请求麦克风权限");
    for (const message of ["请检查 Windows 的麦克风访问设置。", "没有找到可用麦克风。", "麦克风正被其它应用占用。"]) {
      expect(render(message)).not.toContain("重新请求麦克风权限");
    }
  });

  it("shows a voice setup action for missing STT provider errors", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <ComposerErrorMessage
        message="语音识别尚未配置可用提供方。请到“语音”设置选择本地识别。"
        onConfigureVoice={() => {}}
      />,
    );

    expect(html).toContain("语音识别尚未配置可用提供方");
    expect(html).toContain("去配置语音");
  });

  it("does not show a voice setup action for generic composer errors", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <ComposerErrorMessage message="发送失败" onConfigureVoice={() => {}} />,
    );

    expect(html).toContain("发送失败");
    expect(html).not.toContain("去配置语音");
  });
});

describe("GooseComposer IME guard", () => {
  it("keeps keydown handlers suspended until the delayed composition state resets", () => {
    expect(isComposerComposing({ tracked: true, native: false })).toBe(true);
    expect(isComposerComposing({ tracked: false, native: true })).toBe(true);
    expect(isComposerComposing({ tracked: false, native: false })).toBe(false);
  });
});

describe("GooseComposer slash hints", () => {
  it("renders new-task slash hints without the compress command", () => {
    const html = renderComposer(
      <GooseComposer
        hints={[
          { kbd: "/skill", label: "选择 Skill" },
          { kbd: "/", label: "输入指令" },
          { label: "把文件拖入此处直接附加" },
        ]}
        showCompressCommand={false}
      />,
    );

    expect(html).toContain("/skill");
    expect(html).toContain("选择 Skill");
    expect(html).toContain("输入指令");
    expect(html).toContain("把文件拖入此处直接附加");
    expect(html).not.toContain("/compress");
  });

  it("renders session slash hints with the compress command", () => {
    const html = renderComposer(
      <GooseComposer
        hints={[
          { kbd: "/skill", label: "选择 Skill" },
          { kbd: "/", label: "输入指令" },
          { kbd: "/compress", label: "触发会话压缩" },
        ]}
      />,
    );

    expect(html).toContain("/skill");
    expect(html).toContain("输入指令");
    expect(html).toContain("/compress");
    expect(html).toContain("触发会话压缩");
  });
});

describe("GooseComposer workspace picker", () => {
  it("renders initial draft text in the textarea", () => {
    const html = renderComposer(<GooseComposer initial="恢复的草稿" />);

    expect(html).toContain("恢复的草稿");
  });

  it("shows an existing session's directory without an editable default or clear button", () => {
    const html = renderComposer(<GooseComposer sessionWorkspacePath="/actual/project-A" />);
    expect(html).toContain("/actual/project-A");
    expect(html).not.toContain("不使用默认工作区");
    expect(html).not.toContain("选择工作区");
  });

  it("lets an existing session change its directory when the page wires it", () => {
    const html = renderComposer(
      <GooseComposer sessionWorkspacePath="/actual/project-A" onChangeSessionWorkspace={async () => {}} />,
    );
    expect(html).toContain("更改工作目录，当前：/actual/project-A");
    expect(html).not.toContain("要换的话请新建对话");
  });

  it("warns when the session's folder no longer exists and offers to pick it again", () => {
    const html = renderComposer(
      <GooseComposer
        sessionWorkspacePath="/moved/project"
        sessionWorkspaceMissing
        onChangeSessionWorkspace={async () => {}}
      />,
    );
    expect(html).toContain("文件夹不存在：/moved/project");
    expect(html).toContain("重新选择文件夹");
    expect(html).toContain('data-missing="true"');
  });

  it("ignores the new-chat default in an existing unbound session", () => {
    writeWorkspacePath("/some-other-session");
    try {
      const html = renderComposer(<GooseComposer sessionWorkspacePath="" />);
      expect(html).toContain("未设置工作区");
      expect(html).not.toContain("some-other-session");
      expect(renderComposer(<GooseComposer />)).toContain("some-other-session");
    } finally {
      writeWorkspacePath("");
    }
  });

  it("renders a clear workspace action when a workspace is selected", () => {
    const html = renderComposer(
      <GooseComposer initialWorkspacePath="/Users/enzo/Project" />,
    );

    expect(html).toContain("Project");
    expect(html).toContain("不使用默认工作区：/Users/enzo/Project");
  });

  it("does not render the clear workspace action without a selected workspace", () => {
    const html = renderComposer(<GooseComposer />);

    expect(html).not.toContain("不使用默认工作区：");
  });
});

describe("GooseComposer busy submissions", () => {
  it("keeps Stop available alongside Send-now on a normal busy turn", () => {
    const html = renderComposer(<GooseComposer loading busySubmitMode="queue" onStop={() => {}} initial="下一步" />);
    expect(html).toContain('aria-label="停止回复"');
    // 回复进行中，纯文字消息默认「立即发送」（steer）。
    expect(html).toMatch(/data-ready="true"[^>]*aria-label="立即发送"/);
  });

  it("keeps the send action for a pending clarification and an immediate command", () => {
    for (const composer of [
      <GooseComposer loading busySubmitMode="follow-up" onStop={() => {}} initial="下一步" />,
      <GooseComposer loading busySubmitMode="queue" onStop={() => {}} initial="/compress" />,
    ]) {
      const html = renderComposer(composer);
      expect(html).toContain('aria-label="停止回复"');
      expect(html).toMatch(/data-ready="true"[^>]*aria-label="发送消息"/);
    }
  });

  it("keeps an unsupported command in the composer and explains when it can be sent", () => {
    const html = renderComposer(<GooseComposer loading busySubmitMode="queue" initial="/skill example" />);
    expect(html).toMatch(/disabled=""[^>]*aria-label="排队发送"/);
    expect(html).toContain("请等这次回复结束后再发送这个指令");
    expect(html).toContain("/skill example");
  });
});

describe("GooseComposer model picker button", () => {
  it("displays the active model name directly without a duplicate 模型 prefix while preserving accessible name", () => {
    const html = renderComposer(
      <GooseComposer
        modelPicker={{
          selected: { model: "qwen4-35b-a3b-ultra", provider: "dashscope" },
          loadOptions: async () => ({
            model: "qwen4-35b-a3b-ultra",
            provider: "dashscope",
            providers: [],
          }),
          onSelect: async () => {},
        }}
      />,
    );

    expect(html).toContain('data-role="model-picker"');
    expect(html).toContain('aria-label="模型：qwen4-35b-a3b-ultra"');
    expect(html).toContain('title="qwen4-35b-a3b-ultra"');
    expect(html).toContain(">qwen4-35b-a3b-ultra</span>");
    expect(html).not.toContain(">模型</span>");
  });

  it("falls back to 选择模型 when no model is configured yet", () => {
    const html = renderComposer(
      <GooseComposer
        modelPicker={{
          selected: null,
          loadOptions: async () => ({ model: "", provider: "", providers: [] }),
          onSelect: async () => {},
        }}
      />,
    );

    expect(html).toContain('data-role="model-picker"');
    expect(html).toContain('aria-label="模型：选择模型"');
    expect(html).toContain(">选择模型</span>");
  });

  it("keeps the + attachment button and removes the redundant clipboard-image and slash-hint toolbar controls", () => {
    const html = renderComposer(<GooseComposer />);
    expect(html).toContain('aria-label="添加附件"');
    expect(html).not.toContain("添加剪贴板图片");
    expect(html).not.toContain("使用命令或技能");
  });

  it("merges reasoning effort into the unified model button with full long local model name and removes standalone thinking button", () => {
    const longLocalModel = "huihui-qwen4-35b-a3b-abliterated-ud-q6_k_xl";
    const html = renderComposer(
      <GooseComposer
        modelPicker={{
          selected: { model: longLocalModel, provider: "custom:local" },
          loadOptions: async () => ({
            model: longLocalModel,
            provider: "custom:local",
            providers: [],
          }),
          onSelect: async () => {},
        }}
        reasoningPicker={{
          value: null,
          onSelect: async () => {},
        }}
      />,
    );

    expect(html).toContain('data-role="model-picker"');
    expect(html).toContain(`>${longLocalModel}</span>`);
    expect(html).toContain(">·</span>");
    expect(html).toContain(">默认</span>");
    expect(html).not.toContain("默认·中");
    expect(html).toContain(`aria-label="模型：${longLocalModel}，思考强度：默认"`);
    expect(html).toContain(`title="${longLocalModel} · 思考强度：默认"`);
    expect(html).not.toContain(">思考<");
    expect(html).not.toContain("使用命令或技能");
  });

  it("omits the reasoning effort suffix on the toolbar button when the model explicitly does not support reasoning", () => {
    const html = renderComposer(
      <GooseComposer
        modelPicker={{
          selected: { model: "plain-chat-model", provider: "demo" },
          initialOptions: {
            model: "plain-chat-model",
            provider: "demo",
            providers: [
              {
                slug: "demo",
                name: "Demo",
                authenticated: true,
                models: ["plain-chat-model"],
                capabilities: {
                  "plain-chat-model": {
                    supports_reasoning: false,
                    supports_reasoning_control: false,
                  },
                },
              },
            ],
          },
          onSelect: async () => {},
        }}
        reasoningPicker={{
          value: "high",
          onSelect: async () => {},
        }}
      />,
    );

    expect(html).toContain('aria-label="模型：plain-chat-model"');
    expect(html).not.toContain(">高</span>");
    expect(html).not.toContain(">·</span>");
  });

  it("displays MoA · <preset> with structured icon and omits misleading global reasoning suffix when provider is moa", () => {
    const html = renderComposer(
      <GooseComposer
        modelPicker={{
          selected: { model: "Neon x Astra", provider: "moa" },
          initialOptions: {
            model: "Neon x Astra",
            provider: "moa",
            providers: [
              {
                slug: "moa",
                name: "Mixture of Agents",
                authenticated: true,
                models: ["default", "Neon x Astra"],
              },
            ],
          },
          onSelect: async () => {},
        }}
        reasoningPicker={{
          value: null,
          onSelect: async () => {},
        }}
      />,
    );

    expect(html).toContain('data-role="model-picker"');
    expect(html).toContain('data-moa="true"');
    expect(html).toContain('data-moa-icon="true"');
    expect(html).toContain(">MoA · Neon x Astra</span>");
    expect(html).toContain('aria-label="模型：MoA · Neon x Astra"');
    expect(html).not.toContain("默认·中");
    expect(html).not.toContain(">默认</span>");
  });

  it("renders MoA slot reasoning guidance and settings link in ModelPickerReasoningBar instead of global radio controls", () => {
    const support = resolveModelReasoningSupport(
      { model: "Neon x Astra", provider: "moa" },
      null,
      undefined,
      { value: null, onSelect: async () => {} },
    );
    expect(support.supported).toBe(false);
    expect(support.isMoa).toBe(true);

    const html = renderComposer(
      <ModelPickerReasoningBar
        reasoningPicker={{ value: null, onSelect: async () => {} }}
        support={support}
        moaPreset={{
          enabled: true,
          reference_models: [
            { provider: "google-ai-ultra", model: "gemini-4-neon", reasoning_effort: "xhigh" },
            { provider: "openai-codex", model: "gpt-6.3-astra", reasoning_effort: "xhigh" },
          ],
          aggregator: { provider: "google-ai-ultra", model: "gemini-4-neon", reasoning_effort: "xhigh" },
        }}
      />,
    );

    expect(html).toContain('data-moa="true"');
    expect(html).toContain("参考席：gemini-4-neon(xhigh)、gpt-6.3-astra(xhigh)");
    expect(html).toContain("前往 MoA 预设配置");
    expect(html).toContain('href="/models#moa"');
    expect(html).not.toContain('role="radiogroup"');
  });

  it("shows a concise loading placeholder without duplicating the elapsed timer suffix", () => {
    const html = renderComposer(
      <GooseComposer
        loading
        loadingPlaceholderPrefix="Claudia 思考中"
        loadingTurnStartedAt={Date.now() - 447_000}
      />,
    );

    expect(html).toContain('placeholder="Claudia 思考中…"');
    expect(html).not.toContain("Claudia 思考中 ·");
    expect(html).not.toContain("7:27");
  });

  it("H340b: renders the real-time live voice call button beside the mic button and disables dictation while live call is active", () => {
    const htmlIdle = renderComposer(
      <GooseComposer
        voiceConfig={{ stt: { enabled: true } }}
        liveVoiceCall={{ visible: true, active: false, onToggle: () => {} }}
      />,
    );
    expect(htmlIdle).toContain('data-testid="composer-live-voice-btn"');
    expect(htmlIdle).toContain('aria-label="实时语音通话"');
    expect(htmlIdle).toContain('aria-label="语音输入（最多 120 秒）"');

    const htmlActive = renderComposer(
      <GooseComposer
        voiceConfig={{ stt: { enabled: true } }}
        liveVoiceCall={{ visible: true, active: true, onToggle: () => {} }}
      />,
    );
    expect(htmlActive).toContain('data-testid="composer-live-voice-btn"');
    expect(htmlActive).toContain('aria-label="结束实时语音通话"');
    expect(htmlActive).toContain('aria-label="实时语音通话进行中"');
  });
});
