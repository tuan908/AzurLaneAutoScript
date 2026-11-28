import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Input } from "@ui-sdk/react/input";
import { mergeProps, renderElement, type PartProps } from "@ui-sdk/react/primitive";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import {
  createContext,
  use,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import type { LogLine } from "@/api/client";
import { useControllableState, type ChangeDetails } from "@/shared/hooks/use-controllable-state";
import { Button } from "@/shared/ui/button";
import { Icon } from "@/shared/ui/icon";
import { downloadText } from "@/shared/utils/download";

import { LogText } from "./log-highlight";
import { logTone, type Severity } from "./log-severity";
import { LOG_LEVELS, type LogsSearch } from "./search";

// A log viewer in ui-sdk's shape: <LogViewer> owns the scroll position and whether it follows
// new lines, and its parts (toolbar controls, the lines, Jump to latest) read it from context.

type LogLevel = LogsSearch["level"];

type LogViewerState = {
  lines: readonly LogLine[];
  severities: ReadonlyMap<number, Severity>;
  total: number;
  follow: boolean;
  newLines: number;
  pause: () => void;
  jumpToLatest: (reason?: FollowChangeReason) => void;
  onScroll: () => void;
  scrollRegion: RefObject<HTMLDivElement | null>;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
};

const LogViewerContext = createContext<LogViewerState | null>(null);

function useLogViewer() {
  const state = use(LogViewerContext);
  if (!state) throw new Error("LogViewer parts must be inside <LogViewer>");
  return state;
}

// What turned following on or off
export type FollowChangeReason = "scroll" | "toggle" | "jump";
type FollowProps = {
  follow?: boolean | undefined;
  defaultFollow?: boolean | undefined;
  onFollowChange?:
    | ((follow: boolean, details: ChangeDetails<FollowChangeReason>) => void)
    | undefined;
};

// Follows the end of the list until the reader scrolls up, and counts what arrived since
function useFollow(lines: readonly LogLine[], props: FollowProps) {
  "use no memo";
  const [follow, setFollow] = useControllableState<boolean, FollowChangeReason>({
    value: props.follow,
    defaultValue: props.defaultFollow ?? true,
    onChange: props.onFollowChange,
  });
  const [pausedAfter, setPausedAfter] = useState(0);
  const scrollRegion = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line react/incompatible-library -- This hook opts out of React Compiler and keeps the virtualizer local.
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollRegion.current,
    getItemKey: (index) => lines[index]?.seq ?? `missing-${index}`,
    estimateSize: () => 22,
    overscan: 12,
    useFlushSync: false,
  });

  useEffect(() => {
    if (follow && lines.length > 0) virtualizer.scrollToIndex(lines.length - 1, { align: "end" });
  }, [lines, follow, virtualizer]);

  const setPaused = (paused: boolean, reason: FollowChangeReason) => {
    if (paused === !follow) return;
    setFollow(!paused, reason);
    if (paused) setPausedAfter(lines.at(-1)?.seq ?? 0);
  };
  return {
    follow,
    newLines: follow ? 0 : lines.filter((line) => line.seq > pausedAfter).length,
    scrollRegion,
    virtualizer,
    pause: () => setPaused(true, "toggle"),
    jumpToLatest: (reason: FollowChangeReason = "jump") => {
      setPaused(false, reason);
      if (lines.length) virtualizer.scrollToIndex(lines.length - 1, { align: "end" });
    },
    onScroll: () => {
      const region = scrollRegion.current;
      if (!region) return;
      setPaused(region.scrollHeight - region.scrollTop - region.clientHeight > 48, "scroll");
    },
  };
}

export function LogViewer({
  lines,
  severities,
  total,
  children,
  ...followProps
}: FollowProps & {
  lines: readonly LogLine[];
  severities: ReadonlyMap<number, Severity>;
  // Lines before filtering
  total: number;
  children: ReactNode;
}) {
  "use no memo";
  const follow = useFollow(lines, followProps);
  return (
    <LogViewerContext value={{ lines, severities, total, ...follow }}>
      <section
        data-fill-height
        className="flex min-h-0 flex-col overflow-hidden rail:flex-1 rounded-alas border border-edge bg-terminal shadow-alas"
      >
        {children}
      </section>
    </LogViewerContext>
  );
}

function Toolbar({ render, ...props }: PartProps<"div">) {
  return renderElement(
    "div",
    mergeProps(
      {
        className:
          "flex flex-wrap items-center gap-2 border-b border-terminal-bar-edge bg-terminal-bar px-2.5 py-2 text-terminal-dim [&_input:not([type=checkbox])]:min-h-7 [&_input:not([type=checkbox])]:border-terminal-field-edge [&_input:not([type=checkbox])]:bg-terminal-field [&_input:not([type=checkbox])]:text-control [&_input:not([type=checkbox])]:text-terminal-text [&_label]:inline-flex [&_label]:items-center [&_label]:gap-1.5 [&_label]:text-xs",
      },
      props,
    ),
    render,
  );
}

function Filter({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  return (
    <Input
      className="min-h-7 min-w-40 flex-1 border-terminal-field-edge bg-terminal-field text-control text-terminal-text max-phone:basis-full"
      type="search"
      aria-label="Filter logs"
      placeholder="Filter…"
      value={value}
      onValueChange={onChange}
    />
  );
}

const LEVEL_LABELS: Record<LogLevel, string> = { all: "All", warn: "Warnings+", error: "Errors" };

function Level({ value, onChange }: { value: LogLevel; onChange: (next: LogLevel) => void }) {
  return (
    <SegmentedControl
      className="inline-flex rounded-full border-0 bg-white/10 p-0.5 [&_button]:h-5.5 [&_button]:rounded-full [&_button]:border-0 [&_button]:bg-transparent [&_button]:px-2.5 [&_button]:text-xs [&_button]:text-terminal-dim [&_button[data-checked]]:text-terminal-text **:data-[slot=segmented-control-indicator]:rounded-full **:data-[slot=segmented-control-indicator]:bg-terminal-knob **:data-[slot=segmented-control-indicator]:shadow-none"
      aria-label="Log level"
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <SegmentedControlIndicator />
      {LOG_LEVELS.map((level) => (
        <SegmentedControlItem key={level} value={level}>
          {LEVEL_LABELS[level]}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}

function FollowToggle() {
  const { follow, pause, jumpToLatest } = useLogViewer();
  return (
    <label htmlFor="follow-logs">
      <Checkbox
        id="follow-logs"
        aria-label="Follow logs"
        checked={follow}
        onCheckedChange={(next) => (next === true ? jumpToLatest("toggle") : pause())}
      >
        <CheckboxIndicator />
      </Checkbox>
      Follow
    </label>
  );
}

// Saves the lines the filter shows
function Export({ fileName }: { fileName: string }) {
  const { lines } = useLogViewer();
  return (
    <Button
      size="small"
      className="border-transparent bg-white/12 text-terminal-text hover:bg-white/18"
      onClick={() => downloadText(fileName, lines.map((line) => line.text).join("\n"))}
    >
      <Icon name="download" />
      Export
    </Button>
  );
}

function LineCount() {
  const { lines, total } = useLogViewer();
  return (
    <span className="text-xs tabular-nums">
      {lines.length.toLocaleString()} / {total.toLocaleString()} lines
    </span>
  );
}

function Lines() {
  "use no memo";
  const { lines, total, severities, onScroll, scrollRegion, virtualizer } = useLogViewer();
  return (
    <div
      onScroll={onScroll}
      className="relative overflow-auto py-2 font-code text-log leading-[1.6] text-terminal-text focus-visible:-outline-offset-2 h-[70vh] min-h-90 rail:h-auto rail:flex-1"
      ref={scrollRegion}
      role="region"
      aria-label="Recent log lines"
      tabIndex={0}
    >
      {lines.length === 0 ? (
        <div className="px-3.5 py-6 text-terminal-dim">
          {total ? "No line matches the filter." : "No log lines yet."}
        </div>
      ) : (
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const line = lines[item.index];
            if (!line) return null;
            return (
              <div
                key={item.key}
                ref={virtualizer.measureElement}
                data-index={item.index}
                className={`absolute top-0 left-0 w-full px-3.5 whitespace-pre-wrap wrap-break-word hover:bg-terminal-sel ${logTone(severities.get(line.seq) ?? "")}`}
                style={{ transform: `translateY(${item.start}px)` }}
              >
                <LogText text={line.text} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function JumpToLatest() {
  const { follow, newLines, jumpToLatest } = useLogViewer();
  if (follow) return null;
  return (
    <Button
      size="small"
      variant="primary"
      className="absolute right-5 bottom-3 shadow-alas-lg"
      onClick={() => jumpToLatest()}
    >
      <Icon name="download" />
      {newLines > 0 ? `Jump to latest (${newLines.toLocaleString()} new)` : "Jump to latest"}
    </Button>
  );
}

// The lines with Jump to latest floating over them
function Body({ children }: { children: ReactNode }) {
  return <div className="relative flex min-h-0 flex-col rail:flex-1">{children}</div>;
}

LogViewer.Toolbar = Toolbar;
LogViewer.Filter = Filter;
LogViewer.Level = Level;
LogViewer.FollowToggle = FollowToggle;
LogViewer.Export = Export;
LogViewer.LineCount = LineCount;
LogViewer.Body = Body;
LogViewer.Lines = Lines;
LogViewer.JumpToLatest = JumpToLatest;
