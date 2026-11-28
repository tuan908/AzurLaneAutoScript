import type { ReactNode } from "react";

import { type Level, parseLogLine } from "./log-format";

// Apple dark-mode system colors; the console background is dark in both themes.
const LEVEL: Record<Level, string> = {
  DEBUG: "text-terminal-dim",
  INFO: "text-log-info",
  WARNING: "text-terminal-warn font-semibold",
  ERROR: "text-terminal-bad font-semibold",
  CRITICAL: "text-terminal-bad font-bold",
};

const TOKENS =
  /(<<<.*?>>>)|(`[^`\n]*`)|('[^'\n]*'|"[^"\n]*")|(\[[^\]\n]{1,48}\])|(@ ?[A-Z][A-Z0-9_]{2,})|\b(True|False|None)\b|(-?\b\d+(?:\.\d+)?%?)/g;

const TOKEN_CLASS = [
  "text-log-section font-semibold", // <<< SECTION >>>
  "text-log-task", // `Task`
  "text-log-quote", // 'quoted'
  "text-log-tag", // [TAG]
  "text-log-button", // @ BUTTON_NAME
  "text-log-literal", // True / False / None
  "text-log-number", // numbers
];

function message(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKENS)) {
    const at = match.index ?? 0;
    if (at > last) parts.push(text.slice(last, at));
    const group = match.slice(1).findIndex((g) => g !== undefined);
    parts.push(
      <span key={at} className={TOKEN_CLASS[group]}>
        {match[0]}
      </span>,
    );
    last = at + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export function LogText({ text }: { text: string }) {
  const line = parseLogLine(text);
  if (line.kind === "rule") return <span className="font-semibold text-log-section">{text}</span>;
  if (line.kind === "text")
    return line.exception ? (
      <span className="font-bold text-terminal-bad">{text}</span>
    ) : (
      <>{message(text)}</>
    );
  const { indent, date, time, level, gap, body } = line;
  return (
    <>
      {indent}
      {line.format === "console" ? (
        <>
          <span className={LEVEL[level]}>{level}</span>
          {gap}
          <span className="text-terminal-dim">{time}</span>
        </>
      ) : (
        <>
          <span className="text-terminal-dim">
            {date}
            {time}
          </span>{" "}
          <span className={LEVEL[level]}>{level.padEnd(8)}</span>
        </>
      )}
      <span className="text-terminal-knob"> │ </span>
      {message(body)}
    </>
  );
}
