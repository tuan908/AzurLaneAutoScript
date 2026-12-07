import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LogText } from "../log-highlight";

const html = (text: string) => renderToStaticMarkup(createElement(LogText, { text }));
const plain = (markup: string) => markup.replace(/<[^>]+>/g, "").replaceAll("&quot;", '"');

describe("LogText", () => {
  it("colors the level, time, button and numbers of a streamed line", () => {
    const out = html("INFO     21:14:22.713 | Click ( 223,  176) @ OPPONENT_0_0");
    expect(out).toContain('<span class="text-log-info">INFO</span>');
    expect(out).toContain('<span class="text-terminal-dim">21:14:22.713</span>');
    expect(out).toContain('<span class="text-log-button">@ OPPONENT_0_0</span>');
    expect(out).toContain('<span class="text-log-number">223</span>');
    expect(plain(out)).toContain("Click ( 223,  176) @ OPPONENT_0_0");
  });
});
