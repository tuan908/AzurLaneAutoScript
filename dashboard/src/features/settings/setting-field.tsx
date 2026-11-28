import { Input } from "@ui-sdk/react/input";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { Textarea } from "@ui-sdk/react/textarea";
import { createContext, use, type ReactNode } from "react";

import type { ConfigField, ConfigValue } from "@/api/client";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { Select } from "@/shared/ui/select";

import { Highlight } from "./highlight";
import { SettingHelp } from "./setting-help";

/*
 * A setting row is a compound component: <SettingField.Root> holds the field's state in
 * context and its parts (Label, Path, Control, ...) read it, so a caller composes a row
 * from the parts it needs instead of switching them on with boolean props. <SettingField>
 * is the standard row composed from them.
 */

type Tone = "idle" | "edited" | "error";

type SettingFieldState = {
  field: ConfigField;
  value: ConfigValue;
  disabled: boolean;
  /** Search text to mark in the label and path */
  highlight: string;
  error: string | undefined;
  onChange: (v: ConfigValue) => void;
  ids: { control: string; path: string; error: string };
};

const SettingFieldContext = createContext<SettingFieldState | null>(null);

function useSettingField() {
  const state = use(SettingFieldContext);
  if (!state) throw new Error("SettingField parts must be inside <SettingField.Root>");
  return state;
}

const TONE_CLASS: Record<Tone, string> = {
  idle: "",
  edited: "bg-warn-soft/70 shadow-[inset_3px_0_0_var(--warn)]",
  error: "bg-bad-soft/70 shadow-[inset_3px_0_0_var(--bad)]",
};

type RootProps = Omit<SettingFieldState, "ids" | "highlight" | "error"> & {
  highlight?: string;
  error?: string | undefined;
  tone?: Tone;
  children: ReactNode;
};

function Root({ tone = "idle", children, highlight = "", error, ...state }: RootProps) {
  const id = `f-${state.field.path}`;
  const ids = { control: id, path: `${id}-path`, error: `${id}-error` };
  return (
    <SettingFieldContext value={{ ...state, highlight, error, ids }}>
      <div
        className={cn(
          "-mx-2 grid grid-cols-1 gap-x-6 gap-y-1.5 rounded-alas-sm border-t border-edge px-2 py-3 split:grid-cols-[minmax(0,1fr)_minmax(16rem,40%)]",
          TONE_CLASS[tone],
        )}
      >
        {children}
      </div>
    </SettingFieldContext>
  );
}

/** The left column: the label line on top, the config path below it */
function Heading({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-0.5 text-body font-semibold">{children}</div>;
}

/** Only the label text goes in <label>: siblings in this line (badge, Reset) stay out of the name */
function LabelLine({ children }: { children: ReactNode }) {
  return <span className="inline-flex flex-wrap items-center gap-x-2">{children}</span>;
}

function Label({ title }: { title?: string | undefined }) {
  const { field, highlight, ids } = useSettingField();
  return (
    <label htmlFor={ids.control} title={title}>
      <Highlight text={field.label} query={highlight} />
    </label>
  );
}

function defaultLabelOf(field: ConfigField) {
  return (
    field.options?.find((o) => String(o.value) === String(field.default))?.label ??
    String(field.default)
  );
}

function ChangedBadge() {
  const { field } = useSettingField();
  return (
    <span
      className="inline-flex items-center gap-1 text-micro font-medium text-accent before:size-1.5 before:rounded-full before:bg-accent"
      title={`Default: ${defaultLabelOf(field)}`}
    >
      Changed
    </span>
  );
}

/** Puts the default back; absent while the field is disabled */
function Reset() {
  const { field, disabled, onChange } = useSettingField();
  if (disabled) return null;
  const defaultLabel = defaultLabelOf(field);
  return (
    <Button
      variant="ghost"
      size="small"
      className="-my-1 min-h-6 px-1.5 text-micro text-accent"
      aria-label={`Reset ${field.label} to default (${defaultLabel})`}
      title={`Reset to default: ${defaultLabel}`}
      onClick={() => onChange(field.default)}
    >
      Reset
    </Button>
  );
}

/** The config path. It always describes the control; `visible` shows it to sighted users too. */
function Path({ visible }: { visible: boolean }) {
  const { field, highlight, ids } = useSettingField();
  return (
    <span
      id={ids.path}
      className={
        visible
          ? "wrap-anywhere font-code text-micro leading-[1.4] font-normal text-subtle"
          : "sr-only"
      }
    >
      <Highlight text={field.path} query={highlight} />
    </span>
  );
}

function ErrorMessage() {
  const { error, ids } = useSettingField();
  if (!error) return null;
  return (
    <div id={ids.error} className="col-span-full text-xs text-bad">
      {error}
    </div>
  );
}

function Help() {
  const { field } = useSettingField();
  if (!field.help) return null;
  return <SettingHelp className="col-span-full" text={field.help} about={field.label} />;
}

// --- Controls: one explicit component per field type, picked from a table ---

/** The label names the control; its config path and any error describe it */
function useControlProps() {
  const { disabled, error, ids } = useSettingField();
  return {
    id: ids.control,
    disabled,
    "aria-invalid": error ? (true as const) : undefined,
    "aria-describedby": error ? `${ids.path} ${ids.error}` : ids.path,
  };
}

const asText = (v: ConfigValue) => (v === null ? "" : String(v));

/** "2020-01-01 00:00:00" -> datetime-local "2020-01-01T00:00:00" */
const toLocalInput = (v: ConfigValue) =>
  typeof v === "string" ? v.replace(" ", "T").slice(0, 19) : "";

// Handlers pass on the value only, not ui-sdk's change details.

function SwitchControl() {
  const { field, value, onChange } = useSettingField();
  return (
    <Switch
      {...useControlProps()}
      aria-label={field.label}
      checked={value === true}
      onCheckedChange={(checked) => onChange(checked)}
    >
      <SwitchThumb />
    </Switch>
  );
}

function SelectControl() {
  const { field, value, onChange } = useSettingField();
  const options = field.options ?? [];
  const current = String(value);
  const known = options.some((o) => String(o.value) === current);
  // A value the schema doesn't list stays pickable, so the select can show it
  const items = [
    ...(known ? [] : [{ value: current, label: current }]),
    ...options.map((o) => ({ value: String(o.value), label: o.label })),
  ];
  return (
    <Select
      {...useControlProps()}
      label={field.label}
      items={items}
      value={current}
      onValueChange={(next) => {
        const picked = options.find((o) => String(o.value) === next);
        onChange(picked ? picked.value : next);
      }}
    />
  );
}

function DateTimeControl() {
  const { value, onChange } = useSettingField();
  return (
    <Input
      {...useControlProps()}
      type="datetime-local"
      step={1}
      value={toLocalInput(value)}
      onValueChange={(next) => onChange(next)}
    />
  );
}

function TextareaControl() {
  const { value, onChange } = useSettingField();
  return (
    <Textarea
      {...useControlProps()}
      rows={4}
      value={asText(value)}
      onValueChange={(next) => onChange(next)}
    />
  );
}

function TextControl() {
  const { value, onChange } = useSettingField();
  return (
    <Input
      {...useControlProps()}
      type="text"
      value={asText(value)}
      onValueChange={(next) => onChange(next)}
    />
  );
}

function ReadOnlyValue() {
  const { value } = useSettingField();
  return (
    <span className="font-code text-control text-subtle">
      {value === null ? "—" : String(value)}
    </span>
  );
}

/** Field types without an entry here edit as a line of text */
const CONTROLS: Partial<Record<ConfigField["type"], () => ReactNode>> = {
  checkbox: SwitchControl,
  select: SelectControl,
  datetime: DateTimeControl,
  textarea: TextareaControl,
};

/** The right column: the editor for the field's type, or its value as text when read-only */
function Control() {
  const { field } = useSettingField();
  const Editor = field.readOnly ? ReadOnlyValue : (CONTROLS[field.type] ?? TextControl);
  return (
    <div className="flex min-w-0 items-center **:data-[slot=select-trigger]:w-full">
      <Editor />
    </div>
  );
}

// --- The standard row ---

type SettingFieldProps = {
  field: ConfigField;
  value: ConfigValue;
  /** Edited in this draft, not yet saved */
  edited: boolean;
  /** Differs from the default */
  changed: boolean;
  showKey: boolean;
  highlight?: string;
  disabled: boolean;
  error?: string | undefined;
  onChange: (v: ConfigValue) => void;
};

function toneOf({ error, edited }: Pick<SettingFieldProps, "error" | "edited">): Tone {
  if (error) return "error";
  if (edited) return "edited";
  return "idle";
}

export function SettingField({ edited, changed, showKey, ...state }: SettingFieldProps) {
  return (
    <Root {...state} tone={toneOf({ error: state.error, edited })}>
      <Heading>
        <LabelLine>
          {/* With the path hidden, hovering the label shows it */}
          <Label title={showKey ? undefined : state.field.path} />
          {changed && (
            <>
              <ChangedBadge />
              <Reset />
            </>
          )}
        </LabelLine>
        <Path visible={showKey} />
      </Heading>
      <Control />
      <ErrorMessage />
      <Help />
    </Root>
  );
}

SettingField.Root = Root;
SettingField.Heading = Heading;
SettingField.LabelLine = LabelLine;
SettingField.Label = Label;
SettingField.ChangedBadge = ChangedBadge;
SettingField.Reset = Reset;
SettingField.Path = Path;
SettingField.Control = Control;
SettingField.Error = ErrorMessage;
SettingField.Help = Help;
