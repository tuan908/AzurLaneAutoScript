import { Input } from "@ui-sdk/react/input";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { Textarea } from "@ui-sdk/react/textarea";

import type { ConfigField, ConfigValue } from "@/api/client";
import { Button } from "@/shared/ui/button";
import { Select } from "@/shared/ui/select";

import { Highlight } from "./highlight";
import { SettingHelp } from "./setting-help";

/** "2020-01-01 00:00:00" <-> datetime-local "2020-01-01T00:00:00" */
const toLocalInput = (v: ConfigValue) =>
  typeof v === "string" ? v.replace(" ", "T").slice(0, 19) : "";

export function SettingField({
  field,
  value,
  edited,
  changed,
  showKey,
  highlight = "",
  disabled,
  error,
  onChange,
}: {
  field: ConfigField;
  value: ConfigValue;
  edited: boolean;
  changed: boolean;
  showKey: boolean;
  highlight?: string;
  disabled: boolean;
  error: string | undefined;
  onChange: (v: ConfigValue) => void;
}) {
  const id = `f-${field.path}`;
  const errorId = `${id}-error`;
  const pathId = `${id}-path`;
  // The label names the control; its config path and any error describe it. Handlers pass on
  // the value only, not ui-sdk's change details.
  const validation = {
    "aria-invalid": error ? (true as const) : undefined,
    "aria-describedby": error ? `${pathId} ${errorId}` : pathId,
  };
  let control;
  if (field.readOnly) {
    control = (
      <span className="font-code text-control text-subtle">
        {value === null ? "—" : String(value)}
      </span>
    );
  } else if (field.type === "checkbox") {
    control = (
      <Switch
        {...validation}
        disabled={disabled}
        id={id}
        aria-label={field.label}
        checked={value === true}
        onCheckedChange={(checked) => onChange(checked)}
      >
        <SwitchThumb />
      </Switch>
    );
  } else if (field.type === "select") {
    const options = field.options ?? [];
    const known = options.some((o) => String(o.value) === String(value));
    control = (
      <Select
        {...validation}
        id={id}
        label={field.label}
        disabled={disabled}
        items={[
          ...(!known ? [{ value: String(value), label: String(value) }] : []),
          ...options.map((o) => ({ value: String(o.value), label: o.label })),
        ]}
        value={String(value)}
        onValueChange={(next) => {
          const picked = options.find((o) => String(o.value) === next);
          onChange(picked ? picked.value : next);
        }}
      />
    );
  } else if (field.type === "datetime") {
    control = (
      <Input
        {...validation}
        disabled={disabled}
        id={id}
        type="datetime-local"
        step={1}
        value={toLocalInput(value)}
        onValueChange={(next) => onChange(next)}
      />
    );
  } else if (field.type === "textarea") {
    control = (
      <Textarea
        {...validation}
        disabled={disabled}
        id={id}
        rows={4}
        value={value === null ? "" : String(value)}
        onValueChange={(next) => onChange(next)}
      />
    );
  } else {
    control = (
      <Input
        {...validation}
        disabled={disabled}
        id={id}
        type="text"
        value={value === null ? "" : String(value)}
        onValueChange={(next) => onChange(next)}
      />
    );
  }
  const defaultLabel =
    field.options?.find((o) => String(o.value) === String(field.default))?.label ??
    String(field.default);
  return (
    <div
      className={`-mx-2 grid grid-cols-1 gap-x-6 gap-y-1.5 rounded-alas-sm border-t border-edge px-2 py-3 split:grid-cols-[minmax(0,1fr)_minmax(16rem,40%)] ${error ? "bg-bad-soft/70 shadow-[inset_3px_0_0_var(--bad)]" : edited ? "bg-warn-soft/70 shadow-[inset_3px_0_0_var(--warn)]" : ""}`}
    >
      {/* Only the label text is in <label>: the badge and Reset button would join the name */}
      <div className="flex flex-col gap-0.5 text-body font-semibold">
        <span className="inline-flex flex-wrap items-center gap-x-2">
          <label htmlFor={id} title={showKey ? undefined : field.path}>
            <Highlight text={field.label} query={highlight} />
          </label>
          {changed && (
            <span
              className="inline-flex items-center gap-1 text-micro font-medium text-accent before:size-1.5 before:rounded-full before:bg-accent"
              title={`Default: ${defaultLabel}`}
            >
              Changed
            </span>
          )}
          {changed && !disabled && (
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
          )}
        </span>
        <span
          id={pathId}
          className={
            showKey
              ? "wrap-anywhere font-code text-micro leading-[1.4] font-normal text-subtle"
              : "sr-only"
          }
        >
          <Highlight text={field.path} query={highlight} />
        </span>
      </div>
      <div className="flex min-w-0 items-center **:data-[slot=select-trigger]:w-full">
        {control}
      </div>
      {error && (
        <div id={errorId} className="col-span-full text-xs text-bad">
          {error}
        </div>
      )}
      {field.help && (
        <SettingHelp className="col-span-full" text={field.help} about={field.label} />
      )}
    </div>
  );
}
