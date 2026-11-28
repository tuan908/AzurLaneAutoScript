// Times and durations as the dashboard shows them.
//
// ALAS writes server-local times as "YYYY-MM-DD HH:mm:ss" (task next runs, config values);
// the API's own times are ISO with an offset. The server runs on the browser's machine, so
// local times are read in the browser's time zone.
import dayjs from "dayjs";
import customParseFormat from "dayjs/plugin/customParseFormat";
import duration from "dayjs/plugin/duration";

dayjs.extend(customParseFormat);
dayjs.extend(duration);

const ALAS_FORMAT = "YYYY-MM-DD HH:mm:ss";
const ALAS_FORMATS = [ALAS_FORMAT, "YYYY-MM-DD HH:mm"];

/** Milliseconds since the epoch, NaN when the text is not a time. */
export function parseTime(value: string): number {
  const local = dayjs(value, ALAS_FORMATS, true);
  return (local.isValid() ? local : dayjs(value)).valueOf();
}

/** The ALAS local format, "2026-11-26 21:05:09". */
export function formatAlasTime(t: number): string {
  return dayjs(t).format(ALAS_FORMAT);
}

/** The two largest units: "2d 5h", "3m 12s". */
export function formatDuration(seconds: number): string {
  const d = dayjs.duration(Math.max(0, Math.floor(seconds)), "seconds");
  const days = Math.floor(d.asDays());
  if (days) return `${days}d ${d.hours()}h`;
  if (d.hours()) return `${d.hours()}h ${d.minutes()}m`;
  if (d.minutes()) return `${d.minutes()}m ${d.seconds()}s`;
  return `${d.seconds()}s`;
}

/** Time elapsed since `value`, "—" without a time. */
export function since(value: string | null | undefined, now: number): string {
  if (!value) return "—";
  return formatDuration((now - parseTime(value)) / 1000);
}

/** "in 2h 5m", or "due now" once the time has passed. */
export function untilNextRun(value: string, now: number): string {
  const t = parseTime(value);
  if (Number.isNaN(t)) return value;
  const seconds = (t - now) / 1000;
  return seconds <= 0 ? "due now" : `in ${formatDuration(seconds)}`;
}

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

/** Localised relative time: "in 2 hours", "5 minutes ago". */
export function relativeTime(t: number, now: number): string {
  const seconds = Math.round((t - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return relative.format(seconds, "second");
  if (abs < 3600) return relative.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return relative.format(Math.round(seconds / 3600), "hour");
  return relative.format(Math.round(seconds / 86400), "day");
}
