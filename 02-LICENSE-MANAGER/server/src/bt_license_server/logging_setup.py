"""Structured JSON logging with secret redaction (DEVELOPMENT_STANDARD §5, BT-03.01.34)."""
from __future__ import annotations

import json
import logging
import re
from datetime import UTC, datetime

SENSITIVE_KEYS = re.compile(r"pass(word)?|secret|token|authorization|cookie|signature|private|totp|csrf|key$", re.I)
# Bearer tokens, opaque tokens in download URLs and anything that looks like a long base64url secret.
SENSITIVE_TEXT = [
    (re.compile(r"(?i)bearer\s+[A-Za-z0-9._~+/=-]+"), "Bearer [REDACTED]"),
    (re.compile(r"(/v1/downloads/)[A-Za-z0-9_-]+"), r"\1[REDACTED]"),
    (re.compile(r"(token=)[A-Za-z0-9_-]+"), r"\1[REDACTED]"),
]
_STD = set(vars(logging.LogRecord("", 0, "", 0, "", None, None))) | {"message", "asctime", "taskName"}


def redact_text(text: str) -> str:
    for pattern, repl in SENSITIVE_TEXT:
        text = pattern.sub(repl, text)
    return text


def redact(value):
    if isinstance(value, dict):
        return {k: "[REDACTED]" if SENSITIVE_KEYS.search(str(k)) else redact(v) for k, v in value.items()}
    if isinstance(value, list | tuple):
        return [redact(v) for v in value]
    if isinstance(value, str):
        return redact_text(value)
    return value


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        out = {
            "ts": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
            "level": record.levelname.lower(),
            "logger": record.name,
            "msg": redact_text(record.getMessage()),
        }
        for key, value in vars(record).items():
            if key not in _STD and not key.startswith("_"):
                out[key] = "[REDACTED]" if SENSITIVE_KEYS.search(key) else redact(value)
        if record.exc_info:
            out["exc"] = redact_text(self.formatException(record.exc_info))
        return json.dumps(out, ensure_ascii=False, default=str)


def configure_logging(level: str = "INFO") -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger("bt_license")
    root.handlers[:] = [handler]
    root.setLevel(level)
    root.propagate = False
