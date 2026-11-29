import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { mergeProps, renderElement, type PartProps } from "@ui-sdk/react/primitive";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { useState, type ReactNode } from "react";
import type * as z from "zod";

import { firstIssue } from "./policy-input";

// One recovery option in ui-sdk's shape: a Field whose label and description sit on the left,
// its control on the right, and its error under both. Field wires the label, description and
// error to the control, so no part passes ids around.

function Root({
  invalid,
  disabled,
  children,
}: {
  invalid?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Field
      disabled={disabled ?? false}
      {...(invalid ? { invalid: true } : {})}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 border-b border-edge py-3 last-of-type:border-b-0"
    >
      {children}
    </Field>
  );
}

// The label and description, stacked in the left column
function Text({ render, ...props }: PartProps<"div">) {
  return renderElement("div", mergeProps({ className: "flex flex-col gap-0.5" }, props), render);
}

function Label({ children }: { children: ReactNode }) {
  return <FieldLabel className="text-body font-semibold">{children}</FieldLabel>;
}

function Description({ children }: { children: ReactNode }) {
  return <FieldDescription className="m-0 text-xs text-subtle">{children}</FieldDescription>;
}

function ErrorMessage({ children }: { children: ReactNode }) {
  return (
    <FieldError match role="alert" className="col-span-full text-xs text-bad">
      {children}
    </FieldError>
  );
}

export const PolicyOption = { Root, Text, Label, Description, Error: ErrorMessage };

type OptionText = { label: ReactNode; description: ReactNode; disabled?: boolean };

// A policy that is on or off. It changes only when the server takes it: the switch asks, the
// saved policy answers.
export function SwitchOption({
  label,
  description,
  disabled,
  checked,
  onChange,
}: OptionText & { checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <Root disabled={disabled ?? false}>
      <Text>
        <Label>{label}</Label>
        <Description>{description}</Description>
      </Text>
      <Switch
        checked={checked}
        onCheckedChange={(next, details) => {
          details.cancel();
          onChange(next);
        }}
      >
        <SwitchThumb />
      </Switch>
    </Root>
  );
}

// A whole number that is checked and saved when the field is left. What is typed stays a draft
// until then, and an invalid draft stays on screen with its error.
export function NumberOption({
  label,
  description,
  disabled,
  value,
  max,
  schema,
  onCommit,
}: OptionText & {
  value: number;
  max: number;
  schema: z.ZodType<number, string>;
  onCommit: (next: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const text = draft ?? String(value);
  const commit = () => {
    const parsed = schema.safeParse(text);
    if (!parsed.success) return setError(firstIssue(parsed.error));
    setError(null);
    setDraft(null);
    if (parsed.data !== value) onCommit(parsed.data);
  };
  return (
    <Root invalid={error !== null} disabled={disabled ?? false}>
      <Text>
        <Label>{label}</Label>
        <Description>{description}</Description>
      </Text>
      <Input
        type="number"
        className="w-22.5"
        min={0}
        max={max}
        value={text}
        onValueChange={setDraft}
        onBlur={commit}
      />
      {error && <ErrorMessage>{error}</ErrorMessage>}
    </Root>
  );
}
