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


def _text_of(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(
            part.get("text", "")
            for part in content
            if isinstance(part, dict) and part.get("type") == "text"
        )
    return ""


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


_PERF_PARAGRAPH = (
    "这是性能基准的流式回复段落，用来模拟真实模型输出的 Markdown 正文。"
    "其中包含**加粗**、`行内代码`和中英文混排 mixed English words。\n\n"
    "- 列表项一：检查会话切换时的缓存命中；\n"
    "- 列表项二：确认流式输出不会让整列重新渲染。\n\n"
)


def _perf_stream_spec(text: str) -> tuple[int, float, str] | None:
    """`perf-stream:<chars>[:<chunk_ms>][:<tag>]` -> (chars, seconds between chunks, tag).

    Used by scripts/perf (the Desktop smoothness benchmark): a long, steady,
    markdown-heavy stream of a known length. The optional tag makes the
    begin/end markers unique, so a session that already holds an earlier
    benchmark reply can't satisfy the next run's wait.
    """
    match = re.search(r"perf-stream:(\d+)(?::(\d+(?:\.\d+)?))?(?::([A-Za-z0-9_]+))?", text)
    if match is None:
        return None
    chars = max(64, min(int(match.group(1)), 50_000))
    chunk_ms = float(match.group(2)) if match.group(2) else 8.0
    return chars, chunk_ms / 1000.0, match.group(3) or ""


def _perf_stream_text(chars: int, tag: str = "") -> str:
    suffix = f"-{tag}" if tag else ""
    head, tail = f"PERF-STREAM-BEGIN{suffix}\n\n", f"\n\nPERF-STREAM-END{suffix}"
    body_len = max(0, chars - len(head) - len(tail))
    body = (_PERF_PARAGRAPH * (body_len // len(_PERF_PARAGRAPH) + 1))[:body_len]
    return head + body + tail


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
    perf = _perf_stream_spec(text)
    if perf is not None:
        return _perf_stream_text(perf[0], perf[2])
    if text.startswith("return-image-e2e:"):
        path = text.split(":", 1)[1].strip()
        return f"模型生成图片：![生成图]({path})"
    if text == "scroll-follow-e2e":
        return " ".join(f"scroll-follow-token-{index}" for index in range(300))
    # Echo a stable marker plus the prompt so specs can assert on either.
    return f"PONG: 收到「{text}」"


def _chunk(delta: dict[str, Any], finish: str | None = None) -> str:
    payload = {
        "id": f"chatcmpl-{uuid.uuid4().hex[:24]}",
        "object": "chat.completion.chunk",
        "created": 1,  # fixed for determinism
        "model": MODEL_ID,
        "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
    }
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


# 1×1 PNG returned by the fake image API.
_IMAGE_PNG_B64 = base64.b64encode(bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4"
    "890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082"
)).decode()
IMAGE_GEN_MARKER = "image-gen-e2e:"
_image_requests: list[dict[str, Any]] = []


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

    delegate_args = _delegate_request(messages)
    tool_name = "terminal"
    last_user = next((m for m in reversed(messages) if m.get("role") == "user"), {})
    user_text = _text_of(last_user.get("content")).strip()
    after_tool = messages and messages[-1].get("role") == "tool"
    if user_text.startswith(IMAGE_GEN_MARKER) and not after_tool:
        tool_name = "image_generate"
        delegate_args = {"prompt": user_text[len(IMAGE_GEN_MARKER):].strip() or "a red square"}
    elif user_text == "clarify-batch-e2e" and not after_tool:
        tool_name = "clarify"
        delegate_args = {"questions": [
            {"question": "选择平台", "choices": ["Mac", "Windows"], "multi_select": True},
            {"question": "填写验收标记"},
        ]}
    elif user_text == "v090-subagent-control" and not after_tool:
        tool_name = "delegate_task"
        delegate_args = {"tasks": [{"goal": "v090-child-wait: 验证桌面子任务控制。", "toolsets": ["terminal"]}]}
    elif user_text.startswith("v090-child-wait:") and not after_tool:
        # Keep a real child agent in a provider step long enough to steer/stop
        # through the Desktop. The agent and gateway lifecycle remain real.
        await asyncio.sleep(15)
    if delegate_args is not None:
        tool_call = _tool_call_payload(delegate_args, tool_name)
        if body.get("stream"):

            async def tool_gen():
                yield _chunk({"role": "assistant"})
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
                })
                yield _chunk({}, finish="tool_calls")
                yield "data: [DONE]\n\n"

            return StreamingResponse(tool_gen(), media_type="text/event-stream")
        return JSONResponse(
            {
                "id": f"chatcmpl-{uuid.uuid4().hex[:24]}",
                "object": "chat.completion",
                "created": int(time.time()),
                "model": MODEL_ID,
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

    if after_tool and user_text.startswith(IMAGE_GEN_MARKER):
        reply = "IMAGE-GEN-E2E-DONE：" + _text_of(messages[-1].get("content"))[:400]
    elif after_tool and user_text == "clarify-batch-e2e":
        reply = "Clarify result: " + _text_of(messages[-1].get("content"))
    elif messages and messages[-1].get("role") == "tool":
        reply = "DELEGATION-E2E-DONE：外部编码代理已完成任务。"
    else:
        reply = _reply_for(messages)

    if body.get("stream"):

        async def gen():
            if reply.startswith("scroll-follow-token-0"):
                await asyncio.sleep(0.25)
            yield _chunk({"role": "assistant"})
            perf = _perf_stream_spec(user_text)
            if perf is not None and reply.startswith("PERF-STREAM-BEGIN"):
                # 4 characters per chunk at a fixed cadence: a steady token
                # stream whose length and duration are known up front.
                for offset in range(0, len(reply), 4):
                    yield _chunk({"content": reply[offset : offset + 4]})
                    await asyncio.sleep(perf[1])
                yield _chunk({}, finish="stop")
                yield "data: [DONE]\n\n"
                return
            if reply == STREAM_ORDER_REPLY:
                # Span many 33ms Core coalescing windows. Two-character chunks
                # plus a small delay make overlapping timer/completion batches
                # likely in the real gateway while keeping the test fast.
                for offset in range(0, len(reply), 2):
                    yield _chunk({"content": reply[offset : offset + 2]})
                    await asyncio.sleep(0.004)
                yield _chunk({}, finish="stop")
                yield "data: [DONE]\n\n"
                return
            # Stream by token so the UI exercises its streaming render path.
            for token in reply.split(" "):
                yield _chunk({"content": token + " "})
                if reply.startswith("scroll-follow-token-0"):
                    await asyncio.sleep(0.005)
            yield _chunk({}, finish="stop")
            yield "data: [DONE]\n\n"

        return StreamingResponse(gen(), media_type="text/event-stream")

    return JSONResponse(
        {
            "id": f"chatcmpl-{uuid.uuid4().hex[:24]}",
            "object": "chat.completion",
            "created": int(time.time()),
            "model": MODEL_ID,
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
