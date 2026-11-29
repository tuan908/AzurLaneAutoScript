// The status colors every badge, dot and banner shares
export type Tone = "ok" | "warn" | "bad" | "accent" | "idle";

const DOT: Record<Tone, string> = {
  ok: "bg-ok",
  warn: "bg-warn",
  bad: "bg-bad",
  accent: "bg-accent",
  idle: "bg-idle",
};

const PILL: Record<Tone, string> = {
  ok: "bg-ok-soft text-ok",
  warn: "bg-warn-soft text-warn",
  bad: "bg-bad-soft text-bad",
  accent: "bg-accent-soft text-accent",
  idle: "bg-idle-soft text-idle",
};

const isTone = (tone: string): tone is Tone => Object.hasOwn(DOT, tone);

// A tone this set doesn't know shows as idle
export const toneDot = (tone: string) => DOT[isTone(tone) ? tone : "idle"];
export const tonePill = (tone: string) => PILL[isTone(tone) ? tone : "idle"];
