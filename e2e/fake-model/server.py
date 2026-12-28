"""Deterministic, free, OpenAI-compatible fake model for end-to-end tests.

This is the "determinism knob" of the E2E harness. The real Core backend runs
unchanged; only the *model* it talks to is replaced by this server, so the whole
chat loop (WebSocket gateway, session lifecycle, streaming, image/vision routing)
stays real while being repeatable and costing nothing.

It speaks just enough of the OpenAI Chat Completions API for Core's "custom"
provider:

  * POST /v1/chat/completions  — streaming (SSE) and non-streaming.
  * GET  /v1/models            — some clients probe this on startup.
  * POST /v1/images/generations — stands in for a 中转站's OpenAI image API;
    every request is recorded and readable at GET /e2e/image-requests.
  * GET  /health               — readiness probe for the harness.

Vision proof: when the last user message carries an `image_url` content part,
the reply embeds the DECODED image byte count. A passing assertion on that number
proves the image bytes actually traversed frontend -> gateway -> provider, i.e.
the model genuinely "read" the image rather than the test faking it.

Group chat: a member turn (the prompt opens with `[Discussion: "..."] You are
@<handle>,`) is answered with `GROUP-E2E-REPLY <handle>：<the user's words>`,
never containing an `@`, so a reply cannot pull another member into the next
round. `group-slow-e2e` in the user's words makes the reply stream slowly;
`slow-reply-e2e` does the same in an ordinary chat.

Run: uvicorn server:app --host 127.0.0.1 --port 8099
"""

from __future__ import annotations

import asyncio
import base64
import json
import re
import time
import uuid
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse

app = FastAPI()

MODEL_ID = "fake-model"
STREAM_ORDER_MARKER = "stream-order-marker"
STREAM_ORDER_REPLY = (
    "STREAM-ORDER-BEGIN|"
    + "".join(f"{index:02d}|" for index in range(64))
    + "STREAM-ORDER-END"
)


def _extract_image_bytes(content: Any) -> int:
    """Sum decoded bytes of every base64 data-URL image in a message content.

    Core sends multimodal content as a list of parts; image parts look like
    {"type": "image_url", "image_url": {"url": "data:image/png;base64,...."}}.
    Returns 0 when there is no image (plain string content or text-only parts).
    """
    if not isinstance(content, list):
        return 0
    total = 0
    for part in content:
        if not isinstance(part, dict) or part.get("type") != "image_url":
            continue
        url = (part.get("image_url") or {}).get("url", "")
        if "," in url:
            url = url.split(",", 1)[1]
        try:
            total += len(base64.b64decode(url))
        except Exception:
            pass
    return total


# v0.23 内核会在安装后的第一条用户消息末尾追加 "\n\n[System note: ...]"
# （agent/onboarding.py 的首条消息引导），配置开关只能换掉内容、去不掉。
# 触发词要整句匹配，所以识别前先把这段剥掉。
_SYSTEM_NOTE_SUFFIX = re.compile(r"\s*\[System note:.*\]\s*$", re.S)


def _text_of(content: Any) -> str:
    if isinstance(content, str):
        text = content
    elif isinstance(content, list):
        text = " ".join(
            part.get("text", "")
            for part in content
            if isinstance(part, dict) and part.get("type") == "text"
        )
    else:
        return ""
    return _SYSTEM_NOTE_SUFFIX.sub("", text)


DELEGATE_MARKER = "delegate-cli-e2e:"


def _delegate_request(messages: list[dict[str, Any]]) -> dict[str, Any] | None:
    """CLI 委派冒烟边门（P-047）。

    最后一条 user 文本形如 `delegate-cli-e2e:{"command": "claude -p ...", ...}`
    时，第一轮回一个 terminal tool_call（让真 Core 真正执行该命令，从而驱动
    delegation.cli.* 事件链路）；工具结果回来的第二轮走普通文本总结。
    """
    if messages and messages[-1].get("role") == "tool":
        return None  # 第二轮：工具已执行，回总结文本。
    last_user = next(
        (m for m in reversed(messages) if m.get("role") == "user"),
        None,
    )
    if last_user is None:
        return None
    text = _text_of(last_user.get("content")).strip()
    if not text.startswith(DELEGATE_MARKER):
        return None
    try:
        spec = json.loads(text[len(DELEGATE_MARKER):])
    except Exception:
        return None
    if not isinstance(spec, dict) or not spec.get("command"):
        return None
    args: dict[str, Any] = {"command": spec["command"]}
    for key in ("background", "pty", "workdir", "timeout", "notify_on_complete"):
        if spec.get(key) is not None:
            args[key] = spec[key]
    return args


def _tool_call_payload(args: dict[str, Any], name: str = "terminal") -> dict[str, Any]:
    return {
        "id": f"call_e2e_{uuid.uuid4().hex[:12]}",
        "type": "function",
        "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)},
    }


# 群聊成员回合：内核把一轮讨论包成一条 user 消息，开头是
# `[Discussion: "<群名>"] You are @<handle>, one participant with @<别人>...`，
# 用户的话在 `User (user): <原话>` 行里（Core gateway/hosted_room_discussion.py 的 _build_prompt）。
# 普通回显会把整段提示词连同 @别人 原样带回去，内核把成员回复里的 @handle 当点名，
# 被点到的人会被拉进下一轮，“只有被 @ 的人回复”就测不出来。所以群聊回复不带任何 @。
_GROUP_PROMPT_RE = re.compile(r'\[Discussion: "[^"]*"\] You are @([A-Za-z0-9][A-Za-z0-9._:-]*),')
_GROUP_USER_LINE_RE = re.compile(r"^\s*User \(user\): (.*)$", re.M)
_MENTION_TOKEN_RE = re.compile(r"@[A-Za-z0-9][A-Za-z0-9._:-]*\s*")
# 用户的话里带这个标记时成员慢慢流式回复（约 20 秒），留出在“正在回复…”时点停止的时间。
GROUP_SLOW_MARKER = "group-slow-e2e"
GROUP_SLOW_CHUNKS = 40
GROUP_SLOW_INTERVAL_S = 0.5
# 普通对话里带这个标记也慢速回复（同样约 20 秒），用来测“回复进行中”的限制（如改工作目录被拒）。
CHAT_SLOW_MARKER = "slow-reply-e2e"


# 内核把群里发的文件写成这样一行附在成员的提示词后面（session_rules/media.py 的 HOSTED_DOCUMENT_LINE）。
_GROUP_SHARED_FILE_RE = re.compile(r"^\[Shared attachment\] file: (.+)$", re.M)


def _group_reply(text: str, content: Any = None) -> tuple[str, bool] | None:
    """群聊成员的确定回复：`GROUP-E2E-REPLY <handle>：<去掉 @ 的用户原话>`，以及要不要慢速回复。

    群里发了图片时补一句看到的图片字节数，发了文件时补一句看到几个文件：证明附件真的交到了成员手里。
    """
    match = _GROUP_PROMPT_RE.search(text)
    if match is None:
        return None
    said = _GROUP_USER_LINE_RE.findall(text)
    latest = _MENTION_TOKEN_RE.sub("", said[-1] if said else "").strip()
    reply = f"GROUP-E2E-REPLY {match.group(1)}：{latest}"
    image_bytes = _extract_image_bytes(content)
    if image_bytes > 0:
        reply += f"（看到图片 {image_bytes} 字节）"
    files = _GROUP_SHARED_FILE_RE.findall(text)
    if files:
        reply += f"（看到 {len(files)} 个文件）"
    return reply, GROUP_SLOW_MARKER in latest


def _reply_for(messages: list[dict[str, Any]]) -> str:
    """Deterministic reply derived from the last user message.

    - With an image: "我看到一张图片，共 <N> 字节" — N proves bytes arrived.
    - Plain text echo so a test can assert the reply matches its prompt.
    """
    last_user = next(
        (m for m in reversed(messages) if m.get("role") == "user"),
        {"content": ""},
    )
    image_bytes = _extract_image_bytes(last_user.get("content"))
    if image_bytes > 0:
        return f"我看到一张图片，共 {image_bytes} 字节。"
    text = _text_of(last_user.get("content")).strip()
    if STREAM_ORDER_MARKER in text:
        return STREAM_ORDER_REPLY
    if text.startswith("return-image-e2e:"):
        path = text.split(":", 1)[1].strip()
        return f"模型生成图片：![生成图]({path})"
    if text == "scroll-follow-e2e":
        return " ".join(f"scroll-follow-token-{index}" for index in range(300))
    # Echo a stable marker plus the prompt so specs can assert on either.
    return f"PONG: 收到「{text}」"


LONG_TASK_MARKER = "long-task-e2e"
_BACKGROUND_NOTICE = "[IMPORTANT: Background process"


def _long_task_step(messages: list[dict[str, Any]]) -> tuple[str, dict[str, Any] | None] | None:
    """长任务剧本：每一步先说一句唯一的话，再真的执行一条命令。

    返回（这一步的正文，工具参数或 None）；不是这个剧本时返回 None。第一轮会起两个后台
    进程，它们结束后由内核自己开新回合，正好覆盖「用户没发消息也来了回复」的情形。
    """
    openings = [
        index for index, message in enumerate(messages)
        if message.get("role") == "user"
        and (LONG_TASK_MARKER in _text_of(message.get("content")) or _BACKGROUND_NOTICE in _text_of(message.get("content")))
    ]
    if not openings or not any(LONG_TASK_MARKER in _text_of(messages[i].get("content")) for i in openings):
        return None
    last = messages[-1]
    before = messages[-2] if len(messages) > 1 else {}
    if (last.get("role") == "user" and len(messages) - 1 not in openings
            and before.get("role") == "assistant" and not before.get("tool_calls")):
        # 补充到得晚，上一轮已经说完：内核把它当成新的一轮。
        return "补充已收到。", None
    start = openings[-1]
    turn = len(openings)
    done = sum(1 for message in messages[start:] if message.get("role") == "tool")
    notice = _BACKGROUND_NOTICE in _text_of(messages[start].get("content"))
    asked = sum(1 for i in openings if LONG_TASK_MARKER in _text_of(messages[i].get("content")))
    label = f"轮{turn}步{done + 1}说明" + ("·后台" if notice else f"·事{asked}")
    if done >= (1 if notice else 5):
        return f"{label}，这一轮结束。", None
    if turn == 1 and done in (0, 2):
        return label, {"command": f"sleep {4 + done}; echo bg-{done}", "background": True, "notify_on_complete": True}
    return label, {"command": f"sleep 0.6; echo out-{turn}-{done}"}


def _chunk(delta: dict[str, Any], finish: str | None = None, model_id: str = MODEL_ID) -> str:
    payload = {
        "id": f"chatcmpl-{uuid.uuid4().hex[:24]}",
        "object": "chat.completion.chunk",
        "created": 1,  # fixed for determinism
        "model": model_id,
        "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
    }
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


# 1×1 PNG returned by the fake image API.
_IMAGE_PNG_B64 = base64.b64encode(bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4"
    "890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082"
)).decode()
IMAGE_GEN_MARKER = "image-gen-e2e:"

# 触发词 -> (工具名, 参数)。sudo 用 `sudo -n true`：免密探测失败就会向用户要密码，
# 拿到密码后命令仍带 -n，sudo 不会真的校验密码，测试机不留失败的提权记录。
SERVER_REQUEST_TOOL_CALLS: dict[str, tuple[str, dict[str, Any]]] = {
    "approval-e2e": ("terminal", {"command": "rm -rf /tmp/hermes-e2e-approval-probe-does-not-exist"}),
    "sudo-e2e": ("terminal", {"command": "sudo -n true"}),
    "secret-e2e": ("skill_view", {"name": "e2e-secret-skill"}),
}
_image_requests: list[dict[str, Any]] = []
_chat_requests: list[dict[str, Any]] = []


@app.post("/v1/images/generations")
async def images_generations(request: Request) -> dict[str, Any]:
    body = await request.json()
    _image_requests.append({
        "model": body.get("model"),
        "prompt": body.get("prompt"),
        "has_quality": "quality" in body,
        "authorization": request.headers.get("authorization", ""),
    })
    return {"created": int(time.time()), "data": [{"b64_json": _IMAGE_PNG_B64}]}


@app.get("/e2e/image-requests")
async def image_requests() -> list[dict[str, Any]]:
    return _image_requests


@app.delete("/e2e/image-requests")
async def clear_image_requests() -> dict[str, bool]:
    _image_requests.clear()
    return {"ok": True}


@app.get("/e2e/chat-requests")
async def chat_requests() -> dict[str, Any]:
    """Read-only E2E inspection endpoint recording every inference request's actual model & path."""
    return {
        "count": len(_chat_requests),
        "models": [entry["model"] for entry in _chat_requests],
        "last_model": _chat_requests[-1]["model"] if _chat_requests else None,
        "requests": list(_chat_requests),
    }


@app.delete("/e2e/chat-requests")
async def clear_chat_requests() -> dict[str, bool]:
    _chat_requests.clear()
    return {"ok": True}


@app.get("/health")
async def health() -> dict[str, bool]:
    return {"ok": True}


@app.get("/v1/models")
async def models() -> dict[str, Any]:
    return {
        "object": "list",
        "data": [{"id": MODEL_ID, "object": "model", "owned_by": "e2e"}],
    }


@app.post("/v1/chat/completions")
async def chat_completions(request: Request):
    body = await request.json()
    messages = body.get("messages") or []
    requested_model = body.get("model") if isinstance(body.get("model"), str) and body.get("model").strip() else MODEL_ID
    _chat_requests.append({
        "index": len(_chat_requests) + 1,
        "path": str(request.url.path),
        "model": body.get("model"),
        "stream": bool(body.get("stream")),
        "message_count": len(messages),
        "timestamp": time.time(),
    })

    long_task = _long_task_step(messages)
    if long_task is not None and body.get("stream") and body.get("tools"):
        text, args = long_task

        async def long_task_gen():
            yield _chunk({"role": "assistant"}, model_id=requested_model)
            for offset in range(0, len(text), 2):
                yield _chunk({"content": text[offset : offset + 2]}, model_id=requested_model)
                await asyncio.sleep(0.03)
            if args is not None:
                call = _tool_call_payload(args)
                yield _chunk({"tool_calls": [{"index": 0, "id": call["id"], "type": "function", "function": call["function"]}]}, model_id=requested_model)
            yield _chunk({}, finish="tool_calls" if args is not None else "stop", model_id=requested_model)
            yield "data: [DONE]\n\n"

        return StreamingResponse(long_task_gen(), media_type="text/event-stream")

    delegate_args = _delegate_request(messages)
    tool_name = "terminal"
    last_user = next((m for m in reversed(messages) if m.get("role") == "user"), {})
    user_text = _text_of(last_user.get("content")).strip()
    # Detail prepends the session's workspace to follow-up prompts.
    if user_text.startswith("[Hermes UI Workspace]") and "[/Hermes UI Workspace]" in user_text:
        user_text = user_text.split("[/Hermes UI Workspace]", 1)[1].strip()
    after_tool = messages and messages[-1].get("role") == "tool"
    if user_text.startswith(IMAGE_GEN_MARKER) and not after_tool:
        tool_name = "image_generate"
        delegate_args = {"prompt": user_text[len(IMAGE_GEN_MARKER):].strip() or "a red square"}
    elif user_text == "clarify-single-e2e" and not after_tool:
        tool_name = "clarify"
        delegate_args = {"questions": [{"question": "选择平台", "choices": ["Mac", "Windows"]}]}
    elif user_text == "clarify-batch-e2e" and not after_tool:
        tool_name = "clarify"
        delegate_args = {"questions": [
            {"question": "选择平台", "choices": ["Mac", "Windows"], "multi_select": True},
            {"question": "填写验收标记"},
        ]}
    elif user_text in SERVER_REQUEST_TOOL_CALLS and not after_tool:
        # 驱动 Core 向 Desktop 要答案：审批（危险命令）、sudo 密码、技能缺的密钥。
        # 旧内核走 *.request 事件 + *.respond，新内核走服务端 JSON-RPC 请求。
        tool_name, delegate_args = SERVER_REQUEST_TOOL_CALLS[user_text]
    elif user_text == "v090-subagent-control" and not after_tool:
        tool_name = "delegate_task"
        delegate_args = {"tasks": [{"goal": "v090-child-wait: 验证桌面子任务控制。", "toolsets": ["terminal"]}]}
    elif "v090-child-wait:" in user_text and not after_tool:
        # Keep a real child agent in a provider step long enough to steer/stop
        # through the Desktop. Core cn.11+ prepends the parent's verbatim request
        # ahead of the delegated goal, so match by substring rather than prefix.
        await asyncio.sleep(15)
    if delegate_args is not None:
        tool_call = _tool_call_payload(delegate_args, tool_name)
        if body.get("stream"):

            async def tool_gen():
                yield _chunk({"role": "assistant"}, model_id=requested_model)
                yield _chunk({
                    "tool_calls": [{
                        "index": 0,
                        "id": tool_call["id"],
                        "type": "function",
                        "function": {
                            "name": tool_name,
                            "arguments": tool_call["function"]["arguments"],
                        },
                    }],
                }, model_id=requested_model)
                yield _chunk({}, finish="tool_calls", model_id=requested_model)
                yield "data: [DONE]\n\n"

            return StreamingResponse(tool_gen(), media_type="text/event-stream")
        return JSONResponse(
            {
                "id": f"chatcmpl-{uuid.uuid4().hex[:24]}",
                "object": "chat.completion",
                "created": int(time.time()),
                "model": requested_model,
                "choices": [
                    {
                        "index": 0,
                        "message": {
                            "role": "assistant",
                            "content": None,
                            "tool_calls": [tool_call],
                        },
                        "finish_reason": "tool_calls",
                    }
                ],
                "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
            }
        )

    group = None if after_tool else _group_reply(user_text, last_user.get("content"))
    group_slow = False
    if after_tool and user_text.startswith(IMAGE_GEN_MARKER):
        reply = "IMAGE-GEN-E2E-DONE：" + _text_of(messages[-1].get("content"))[:400]
    elif after_tool and user_text in SERVER_REQUEST_TOOL_CALLS:
        reply = f"{user_text} result: " + _text_of(messages[-1].get("content"))[:600]
    elif after_tool and user_text in ("clarify-single-e2e", "clarify-batch-e2e"):
        reply = "Clarify result: " + _text_of(messages[-1].get("content"))
    elif messages and messages[-1].get("role") == "tool":
        reply = "DELEGATION-E2E-DONE：外部编码代理已完成任务。"
    elif group is not None:
        reply, group_slow = group
    else:
        reply = _reply_for(messages)
        group_slow = not after_tool and CHAT_SLOW_MARKER in user_text

    if body.get("stream"):

        async def gen():
            if reply.startswith("scroll-follow-token-0"):
                await asyncio.sleep(0.25)
            yield _chunk({"role": "assistant"}, model_id=requested_model)
            if group_slow:
                # 一点点往外吐，内核每收到一块都会检查停止请求。
                yield _chunk({"content": reply}, model_id=requested_model)
                for index in range(GROUP_SLOW_CHUNKS):
                    await asyncio.sleep(GROUP_SLOW_INTERVAL_S)
                    yield _chunk({"content": f" 慢速片段{index}"}, model_id=requested_model)
                yield _chunk({}, finish="stop", model_id=requested_model)
                yield "data: [DONE]\n\n"
                return
            if reply == STREAM_ORDER_REPLY:
                # Span many 33ms Core coalescing windows. Two-character chunks
                # plus a small delay make overlapping timer/completion batches
                # likely in the real gateway while keeping the test fast.
                for offset in range(0, len(reply), 2):
                    yield _chunk({"content": reply[offset : offset + 2]}, model_id=requested_model)
                    await asyncio.sleep(0.004)
                yield _chunk({}, finish="stop", model_id=requested_model)
                yield "data: [DONE]\n\n"
                return
            # Stream by token so the UI exercises its streaming render path.
            for token in reply.split(" "):
                yield _chunk({"content": token + " "}, model_id=requested_model)
                if reply.startswith("scroll-follow-token-0"):
                    await asyncio.sleep(0.005)
            yield _chunk({}, finish="stop", model_id=requested_model)
            yield "data: [DONE]\n\n"

        return StreamingResponse(gen(), media_type="text/event-stream")

    if group_slow:
        await asyncio.sleep(GROUP_SLOW_CHUNKS * GROUP_SLOW_INTERVAL_S)
    return JSONResponse(
        {
            "id": f"chatcmpl-{uuid.uuid4().hex[:24]}",
            "object": "chat.completion",
            "created": int(time.time()),
            "model": requested_model,
            "choices": [
                {
                    "index": 0,
                    "message": {"role": "assistant", "content": reply},
                    "finish_reason": "stop",
                }
            ],
            "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
        }
    )
