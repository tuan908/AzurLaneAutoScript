import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { Field, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { useState, type ReactNode } from "react";

import { instanceService, type InstanceStatus } from "@/api/client";
import { queryKeys } from "@/api/query-keys";
import { ProfileNameSchema } from "@/api/schemas";
import { Button } from "@/shared/ui/button";
import { Select } from "@/shared/ui/select";

import { applyInstanceUpdate } from "./instance-cache";

// Profile names cannot contain ":" (ProfileNameSchema), so this never names a profile
const DEFAULT_SOURCE = ":default";

export default function ProfileDialog({
  instances,
  onClose,
  onCreate,
}: {
  instances: InstanceStatus[];
  onClose: () => void;
  onCreate: (id: string) => void;
}) {
  const qc = useQueryClient();
  const [source, setSource] = useState(DEFAULT_SOURCE);
  const [nameError, setNameError] = useState<string | null>(null);
  const create = useMutation({
    meta: { invalidates: [queryKeys.instances, queryKeys.health] },
    mutationFn: (id: string) =>
      instanceService.create(id, source === DEFAULT_SOURCE ? null : source),
    onSuccess: (profile) => {
      applyInstanceUpdate(qc, profile);
      onCreate(profile.id);
      onClose();
    },
  });
  return (
    <Dialog
      open={true}
      onOpenChange={(open, details) => {
        if (!open && create.isPending) {
          details.cancel();
          return;
        }
        if (!open) onClose();
      }}
    >
      <DialogBackdrop />
      <DialogContent className="max-h-[calc(100dvh-32px)] w-[min(440px,calc(100vw-32px))] overflow-auto p-6">
        <DialogTitle>New automation profile</DialogTitle>
        <DialogDescription>
          Create a worker profile with default or copied settings.
        </DialogDescription>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const name = ProfileNameSchema.safeParse(
              new FormData(event.currentTarget).get("name") ?? "",
            );
            if (!name.success) {
              setNameError(name.error.issues[0]?.message ?? "Invalid profile name");
              return;
            }
            setNameError(null);
            create.mutate(name.data);
          }}
        >
          <DialogField label="Profile name" error={nameError}>
            <Input
              name="name"
              required
              maxLength={48}
              className="w-full"
              onValueChange={() => setNameError(null)}
            />
          </DialogField>
          <DialogField label="Copy from">
            <Select
              className="w-full"
              items={[
                { value: DEFAULT_SOURCE, label: "Default settings" },
                ...instances.map((s) => ({ value: s.id, label: s.id })),
              ]}
              value={source}
              onValueChange={setSource}
            />
          </DialogField>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" size="small" disabled={create.isPending}>
              Create
            </Button>
            <Button
              type="button"
              size="small"
              disabled={create.isPending}
              onClick={() => {
                create.reset();
                onClose();
              }}
            >
              Cancel
            </Button>
          </div>
          {create.error && (
            <p role="alert" className="text-bad text-xs">
              {create.error.message}
            </p>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}

// Field names its control and ties the error to it, so the parts need no ids
function DialogField({
  label,
  error = null,
  children,
}: {
  label: string;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <Field {...(error ? { invalid: true } : {})} className="grid gap-1.5">
      <FieldLabel className="text-xs font-semibold text-secondary">{label}</FieldLabel>
      {children}
      {error && (
        <FieldError match role="alert" className="text-xs text-bad">
          {error}
        </FieldError>
      )}
    </Field>
  );
}
