import { createContext, use, type ReactNode } from "react";

import type { ConfigField, ConfigTask, ConfigValue } from "@/api/client";

import { SettingField } from "./setting-field";
import { isChanged, schedulerOf } from "./task-state";

export type SettingsEditor = {
  instanceId: string;
  revision: string;
  notice: string | null;
  valueOf: (field: ConfigField) => ConfigValue;
  change: (field: ConfigField, value: ConfigValue) => void;
  disabled: boolean;
  isEdited: (field: ConfigField) => boolean;
  errorOf: (field: ConfigField) => string | undefined;
  showKeys: boolean;
  highlight: string;
  goTask: (taskId: string) => void;
  goMenu: (menuId: string) => void;
};

const SettingsEditorContext = createContext<SettingsEditor | null>(null);

export function SettingsEditorProvider({
  value,
  children,
}: {
  value: SettingsEditor;
  children: ReactNode;
}) {
  return <SettingsEditorContext value={value}>{children}</SettingsEditorContext>;
}

export function useSettingsEditor() {
  const editor = use(SettingsEditorContext);
  if (!editor) throw new Error("Settings parts must be inside <SettingsEditorProvider>");
  return editor;
}

export function useIsDifferent() {
  const { isEdited, valueOf } = useSettingsEditor();
  return (field: ConfigField) => isEdited(field) || isChanged(field, valueOf(field));
}

// null for a task without a schedule
export function useTaskEnabled() {
  const { valueOf } = useSettingsEditor();
  return (task: ConfigTask) => {
    const scheduler = schedulerOf(task);
    return scheduler ? valueOf(scheduler.enable) === true : null;
  };
}

export function EditableField({ field }: { field: ConfigField }) {
  const editor = useSettingsEditor();
  const value = editor.valueOf(field);
  return (
    <SettingField
      field={field}
      value={value}
      disabled={editor.disabled}
      edited={editor.isEdited(field)}
      changed={isChanged(field, value)}
      showKey={editor.showKeys}
      highlight={editor.highlight}
      error={editor.errorOf(field)}
      onChange={(v) => editor.change(field, v)}
    />
  );
}
