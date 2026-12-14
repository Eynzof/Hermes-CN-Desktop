"""Mask secrets before anything is written to evidence or reports."""
from __future__ import annotations

import re

PATTERNS = [
    (re.compile(r"(?i)(authorization\s*[:=]\s*\"?bearer\s+)[A-Za-z0-9._~+/=-]{8,}"), r"\1***"),
    (re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{16,}"), "Bearer ***"),
    (re.compile(r"\bsk-[A-Za-z0-9_-]{12,}"), "sk-***"),
    (re.compile(r"(?i)((?:token|ticket|secret|api[_-]?key|password)[\"']?\s*[:=]\s*[\"']?)[A-Za-z0-9._~+/=-]{12,}"), r"\1***"),
    (re.compile(r"([?&](?:token|ticket)=)[^&\s\"']+"), r"\1***"),
    (re.compile(r"(window\.\w+\s*=\s*\")[A-Za-z0-9_-]{24,}(\")"), r"\1***\2"),
]


def text(s: str, extra: list | None = None) -> str:
    for v in extra or []:
        if v and len(v) >= 8:
            s = s.replace(v, "***")
    for rx, rep in PATTERNS:
        s = rx.sub(rep, s)
    return s
