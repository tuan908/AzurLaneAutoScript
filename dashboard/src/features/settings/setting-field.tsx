import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxList,
  ComboboxTrigger,
} from "@ui-sdk/react/combobox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { mergeProps, renderElement, type PartProps } from "@ui-sdk/react/primitive";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { Textarea } from "@ui-sdk/react/textarea";
import { createContext, use, type ReactNode } from "react";

import type { ConfigField, ConfigValue } from "@/api/client";
import { Button } from "@/shared/ui/button";

import { Highlight } from "./highlight";
import { SettingHelp } from "./setting-help";

// A setting row in ui-sdk's shape: a root and its parts. ui-sdk's Field wires the label,
// description and error to the control; this context adds the setting's value and change.

type SettingFieldState = {
  field: ConfigField;
  value: ConfigValue;
  disabled: boolean;
  highlight: string;
  onChange: (v: ConfigValue) => void;
};

const SettingFieldContext = createContext<SettingFieldState | null>(null);

function useSettingField() {
  const state = use(SettingFieldContext);
  if (!state) throw new Error("SettingField parts must be inside <SettingField.Root>");
  return state;
}

// The control's id holds the config path, so a page or a test can find a setting by it
const controlId = (field: ConfigField) => `f-${field.path}`;

type RootProps = Omit<SettingFieldState, "highlight"> & {
  highlight?: string;
  invalid?: boolean;
  edited?: boolean;
  children: ReactNode;
};

function Root({ invalid, edited, children, highlight = "", ...state }: RootProps) {
  return (
    <SettingFieldContext value={{ ...state, highlight }}>
      <Field
        disabled={state.disabled}
        {...(invalid ? { invalid: true } : {})}
        data-edited={edited || undefined}
        className="-mx-2 grid grid-cols-1 gap-x-6 gap-y-1.5 rounded-alas-sm border-t border-edge px-2 py-3 split:grid-cols-[minmax(0,1fr)_minmax(16rem,40%)] data-edited:not-data-invalid:bg-warn-soft/70 data-edited:not-data-invalid:shadow-[inset_3px_0_0_var(--warn)] data-invalid:bg-bad-soft/70 data-invalid:shadow-[inset_3px_0_0_var(--bad)]"
      >
        {children}
      </Field>
    </SettingFieldContext>
  );
}

function Heading({ render, ...props }: PartProps<"div">) {
  return renderElement(
    "div",
    mergeProps({ className: "flex flex-col gap-0.5 text-body font-semibold" }, props),
    render,
  );
}

// The badge and Reset sit beside the <label>, not in it, so they stay out of the name
function LabelLine({ render, ...props }: PartProps<"span">) {
  return renderElement(
    "span",
    mergeProps({ className: "inline-flex flex-wrap items-center gap-x-2" }, props),
    render,
  );
}

function Label({ title }: { title?: string | undefined }) {
  const { field, highlight } = useSettingField();
  return (
    <FieldLabel className="text-body font-semibold text-ink" title={title}>
      <Highlight text={field.label} query={highlight} />
    </FieldLabel>
  );
}

function defaultLabelOf(field: ConfigField) {
  return (
    field.options?.find((o) => Object.is(o.value, field.default))?.label ?? String(field.default)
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

// The config path always describes the control; `visible` shows it to sighted users too
function Path({ visible }: { visible: boolean }) {
  const { field, highlight } = useSettingField();
  return (
    <FieldDescription
      className={
        visible
          ? "m-0 wrap-anywhere font-code text-micro leading-[1.4] font-normal text-subtle"
          : "sr-only"
      }
    >
      <Highlight text={field.path} query={highlight} />
    </FieldDescription>
  );
}

function ErrorMessage({ children }: { children: ReactNode }) {
  return (
    <FieldError match className="col-span-full text-xs text-bad">
      {children}
    </FieldError>
  );
}

function Help() {
  const { field } = useSettingField();
  if (!field.help) return null;
  return <SettingHelp className="col-span-full" text={field.help} about={field.label} />;
}

const asText = (v: ConfigValue) => (v === null ? "" : String(v));

// "2020-01-01 00:00:00" -> datetime-local "2020-01-01T00:00:00"
const toLocalInput = (v: ConfigValue) =>
  typeof v === "string" ? v.replace(" ", "T").slice(0, 19) : "";

// Handlers pass on the value only, not ui-sdk's change details

function SwitchControl() {
  const { field, value, onChange } = useSettingField();
  return (
    <Switch
      id={controlId(field)}
      checked={value === true}
      onCheckedChange={(checked) => onChange(checked)}
    >
      <SwitchThumb />
    </Switch>
  );
}

function SelectControl() {
  const { field, value, disabled, onChange } = useSettingField();
  const options = field.options ?? [];
  // Use typed identities so, for example, 3 and "3" stay distinct.
  const current = JSON.stringify(value);
  const choices = new Map(options.map((option) => [JSON.stringify(option.value), option]));
  if (!choices.has(current)) choices.set(current, { value, label: String(value) });
  const items = [...choices].map(([key, option]) => ({
    value: key,
    label: option.label,
    keywords: [String(option.value)],
  }));

  return (
    <Combobox
      items={items}
      value={current}
      disabled={disabled}
      onValueChange={(next) => {
        const picked = next === null ? undefined : choices.get(next);
        if (picked) onChange(picked.value);
      }}
    >
      <div className="flex w-full min-w-0">
        <ComboboxInput id={controlId(field)} placeholder="Search options…" />
        <ComboboxTrigger aria-label={`Show options for ${field.label}`} />
      </div>
      <ComboboxContent>
        <ComboboxEmpty>No matching options.</ComboboxEmpty>
        <ComboboxList />
      </ComboboxContent>
    </Combobox>
  );
}

function DateTimeControl() {
  const { field, value, onChange } = useSettingField();
  return (
    <Input
      id={controlId(field)}
      type="datetime-local"
      step={1}
      value={toLocalInput(value)}
      onValueChange={(next) => onChange(next)}
    />
  );
}

function TextareaControl() {
  const { field, value, onChange } = useSettingField();
  return (
    <Textarea
      id={controlId(field)}
      rows={4}
      value={asText(value)}
      onValueChange={(next) => onChange(next)}
    />
  );
}

function TextControl() {
  const { field, value, onChange } = useSettingField();
  return (
    <Input
      id={controlId(field)}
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

// Field types without an entry edit as a line of text
const CONTROLS: Partial<Record<ConfigField["type"], () => ReactNode>> = {
  checkbox: SwitchControl,
  select: SelectControl,
  datetime: DateTimeControl,
  textarea: TextareaControl,
};

function Control() {
  const { field } = useSettingField();
  const Editor = field.readOnly ? ReadOnlyValue : (CONTROLS[field.type] ?? TextControl);
  return (
    <div className="flex min-w-0 items-center">
      <Editor />
    </div>
  );
}

type SettingFieldProps = {
  field: ConfigField;
  value: ConfigValue;
  // Edited in this draft, not yet saved
  edited: boolean;
  // Differs from the default
  changed: boolean;
  showKey: boolean;
  highlight?: string;
  disabled: boolean;
  error?: string | undefined;
  onChange: (v: ConfigValue) => void;
};

export function SettingField({ edited, changed, showKey, error, ...state }: SettingFieldProps) {
  return (
    <Root {...state} invalid={!!error} edited={edited}>
      <Heading>
        <LabelLine>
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
      {error && <ErrorMessage>{error}</ErrorMessage>}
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
