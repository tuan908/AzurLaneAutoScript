import { Field, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { useRef, useState, type RefObject } from "react";

import { Button } from "../shared/ui/button";
import { Brand } from "./brand";

type Unlock = (password: string) => Promise<string | null>;

// Sends the password once at a time. A rejection's message stays until the next try or
// edit, and puts the focus back on the field so the password can be typed again.
function useUnlock(onUnlock: Unlock, field: RefObject<HTMLInputElement | null>) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const unlock = async (password: string) => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const message = await onUnlock(password);
      setError(message);
      if (message) field.current?.focus();
    } finally {
      setPending(false);
    }
  };
  return { error, pending, unlock, clearError: () => setError(null) };
}

export function Login({ onUnlock }: { onUnlock: Unlock }) {
  const [password, setPassword] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const { error, pending, unlock, clearError } = useUnlock(onUnlock, field);
  return (
    <div className="grid h-full place-items-center p-6">
      <form
        className="grid w-full max-w-95 gap-3.5 rounded-[14px] border border-edge bg-panel p-7 shadow-alas-lg"
        onSubmit={(e) => {
          e.preventDefault();
          void unlock(password);
        }}
      >
        <Brand />
        <div>
          <h2>Password required</h2>
          <p className="text-subtle text-xs">
            This server is protected. The password is kept for this browser tab only.
          </p>
        </div>
        <PasswordField
          ref={field}
          value={password}
          error={error}
          readOnly={pending}
          onChange={(next) => {
            setPassword(next);
            clearError();
          }}
        />
        <Button variant="primary" type="submit" disabled={pending}>
          {pending ? "Unlocking…" : "Unlock"}
        </Button>
      </form>
    </div>
  );
}

// Field names the input and ties the error to it, which describes the input while it shows
function PasswordField({
  ref,
  value,
  error,
  readOnly,
  onChange,
}: {
  ref: RefObject<HTMLInputElement | null>;
  value: string;
  error: string | null;
  readOnly: boolean;
  onChange: (next: string) => void;
}) {
  return (
    <Field {...(error ? { invalid: true } : {})}>
      <FieldLabel className="sr-only">Password</FieldLabel>
      <Input
        ref={ref}
        name="password"
        type="password"
        autoComplete="current-password"
        data-agent-secret
        required
        readOnly={readOnly}
        placeholder="Password"
        value={value}
        onValueChange={onChange}
      />
      {error && (
        <FieldError match role="alert" className="mt-2 text-sm text-bad">
          {error}
        </FieldError>
      )}
    </Field>
  );
}
