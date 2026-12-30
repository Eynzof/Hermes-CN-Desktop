import type { ReactNode } from "react";
import s from "./external-access.module.css";

interface CodeSnippetBoxProps {
  pathLabel: string;
  meta?: string;
  code: string;
  format: "json" | "toml";
  testId?: string;
}

function renderJsonTokens(code: string): ReactNode[] {
  const tokenPattern =
    /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g;
  const parts: ReactNode[] = [];
  let cursor = 0;
  let index = 0;

  for (const match of code.matchAll(tokenPattern)) {
    const start = match.index ?? 0;
    if (start > cursor) {
      parts.push(
        <span key={`t-${index++}`} className={s.synPunc}>
          {code.slice(cursor, start)}
        </span>,
      );
    }
    const token = match[0];
    if (token.startsWith('"')) {
      if (token.endsWith(":")) {
        parts.push(
          <span key={`k-${index++}`} className={s.synProp}>
            {token.slice(0, -1)}
          </span>,
        );
        parts.push(
          <span key={`c-${index++}`} className={s.synPunc}>
            :
          </span>,
        );
      } else {
        parts.push(
          <span key={`s-${index++}`} className={s.synStr}>
            {token}
          </span>,
        );
      }
    } else if (token === "true" || token === "false" || token === "null") {
      parts.push(
        <span key={`b-${index++}`} className={s.synKey}>
          {token}
        </span>,
      );
    } else {
      parts.push(
        <span key={`n-${index++}`} className={s.synNum}>
          {token}
        </span>,
      );
    }
    cursor = start + token.length;
  }

  if (cursor < code.length) {
    parts.push(
      <span key={`e-${index++}`} className={s.synPunc}>
        {code.slice(cursor)}
      </span>,
    );
  }
  return parts;
}

function renderTomlLine(line: string, lineIndex: number): ReactNode {
  const trimmed = line.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return (
      <span key={`l-${lineIndex}`} className={s.synProp}>
        {line}
      </span>
    );
  }
  const eqIndex = line.indexOf("=");
  if (eqIndex <= 0) {
    return <span key={`l-${lineIndex}`}>{line}</span>;
  }
  const key = line.slice(0, eqIndex);
  const rest = line.slice(eqIndex + 1);
  return (
    <span key={`l-${lineIndex}`}>
      <span className={s.synKey}>{key}</span>
      <span className={s.synPunc}>=</span>
      {renderJsonTokens(rest)}
    </span>
  );
}

function renderTomlTokens(code: string): ReactNode[] {
  const lines = code.split("\n");
  const out: ReactNode[] = [];
  lines.forEach((line, idx) => {
    out.push(renderTomlLine(line, idx));
    if (idx < lines.length - 1) out.push("\n");
  });
  return out;
}

export function CodeSnippetBox({ pathLabel, meta, code, format, testId }: CodeSnippetBoxProps) {
  return (
    <div className={s.codeBox} data-testid={testId}>
      <div className={s.codeBoxHead}>
        <span className={s.codePath} title={pathLabel}>
          {pathLabel}
        </span>
        {meta ? <span className={s.codeMeta}>{meta}</span> : null}
      </div>
      <pre className={s.codePre}>
        <code>{format === "toml" ? renderTomlTokens(code) : renderJsonTokens(code)}</code>
      </pre>
    </div>
  );
}
