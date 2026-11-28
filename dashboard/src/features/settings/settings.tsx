import { useQuery } from "@tanstack/react-query";
import { getRouteApi, useBlocker } from "@tanstack/react-router";
import { confirm } from "@ui-sdk/react/alert-dialog";
import { useEffect, useEffectEvent, useMemo, useState } from "react";

import type { ConfigField, ConfigTask } from "@/api/client";
import { useUrlState } from "@/shared/hooks/use-url-state";
import { QueryNotice } from "@/shared/ui/query-content";

import { readShowKeys, saveShowKeys, useLang } from "./lang";
import { configSchemaQuery } from "./queries";
import { SaveBar } from "./save-bar";
import { SettingsEditorProvider, type SettingsEditor } from "./settings-editor";
import { SettingsNav } from "./settings-nav";
import {
  MAX_SEARCH_HITS,
  MenuView,
  SearchView,
  TaskView,
  taskGroups,
  type Hit,
  type Hits,
} from "./settings-views";
import { isChanged, matchField } from "./task-state";
import { useActiveGroup } from "./use-active-group";
import { useConfigEditor } from "./use-config-editor";

const route = getRouteApi("/$instanceId/settings");

function searchFields(
  tasks: ConfigTask[],
  query: string,
  changedOnly: boolean,
  isDifferent: (field: ConfigField) => boolean,
): Hits | null {
  const q = query.trim().toLowerCase();
  if (!q && !changedOnly) return null;
  const strong: Hit[] = [];
  const weak: Hit[] = [];
  for (const task of tasks)
    for (const group of task.groups)
      for (const field of group.fields) {
        if (changedOnly && !isDifferent(field)) continue;
        const match = matchField(field, q);
        if (match === "strong") strong.push({ task, field });
        else if (match === "weak") weak.push({ task, field });
      }
  return { strong: strong.slice(0, MAX_SEARCH_HITS), weak: weak.slice(0, MAX_SEARCH_HITS) };
}

export function Settings() {
  const { instanceId: id } = route.useParams();
  const { q, task: taskId, menu: menuId, changed: changedOnly } = route.useSearch();
  const navigate = route.useNavigate();
  const setSearch = (patch: { q?: string; changed?: boolean }) =>
    void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });
  const [search, setSearchText] = useUrlState(q, (next) => setSearch({ q: next }));
  const lang = useLang();
  const [showKeys, setShowKeys] = useState(readShowKeys);
  const editor = useConfigEditor(id);
  const { doc, edits, errors } = editor;
  const schema = useQuery(configSchemaQuery(id, lang));
  const dirty = Object.keys(edits).length > 0;

  useBlocker({
    // Leaving the page with edits asks first; closing the tab gets the browser's own prompt
    shouldBlockFn: async ({ next }) =>
      next.pathname !== `/${encodeURIComponent(id)}/settings` &&
      !(await confirm({
        title: "Discard unsaved settings?",
        description: "Your changes on this page have not been saved.",
        confirmLabel: "Discard",
        cancelLabel: "Keep editing",
      })),
    enableBeforeUnload: () => dirty,
    disabled: !dirty,
  });

  // Ctrl+S / Cmd+S saves. An effect event sees the latest editor without re-subscribing.
  const onSaveKey = useEffectEvent((event: KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      editor.submit();
    }
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => onSaveKey(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const tasks = useMemo(() => schema.data?.menus.flatMap((m) => m.tasks) ?? [], [schema.data]);
  const menus = schema.data?.menus ?? [];
  const current = taskId ? tasks.find((t) => t.id === taskId) : undefined;
  const currentMenu =
    (current && menus.find((m) => m.tasks.some((t) => t.id === current.id))) ??
    menus.find((m) => m.id === menuId) ??
    menus[0];
  const isEdited = (field: ConfigField) => field.path in edits;
  const hits = searchFields(
    tasks,
    search,
    changedOnly,
    (field) => isEdited(field) || isChanged(field, editor.valueOf(field)),
  );
  const outline = current && !hits ? taskGroups(current).main : [];
  const activeGroup = useActiveGroup(outline.map((g) => g.id));

  const notices = (
    <>
      <QueryNotice query={schema} label="settings schema" />
      <QueryNotice query={doc} label="configuration" />
    </>
  );
  if (!schema.data || !doc.data) return notices;

  const settingsEditor: SettingsEditor = {
    instanceId: id,
    revision: doc.data.revision,
    notice: editor.notice,
    valueOf: editor.valueOf,
    change: editor.change,
    disabled: editor.blocked || schema.isError,
    isEdited,
    errorOf: (field) => errors[field.path],
    showKeys,
    highlight: search,
    goTask: (next) => void navigate({ search: { q: "", task: next, menu: "", changed: false } }),
    goMenu: (next) => void navigate({ search: { q: "", task: "", menu: next, changed: false } }),
  };

  let view = null;
  if (hits) view = <SearchView hits={hits} changedOnly={changedOnly} />;
  else if (current) view = <TaskView task={current} tasks={tasks} />;
  else if (currentMenu) view = <MenuView menu={currentMenu} />;

  return (
    <SettingsEditorProvider value={settingsEditor}>
      {notices}
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 split:grid-cols-[250px_minmax(0,1fr)]">
        <SettingsNav>
          <SettingsNav.Search value={search} onChange={setSearchText} />
          <SettingsNav.Menus
            menus={menus}
            openMenuId={hits ? undefined : currentMenu?.id}
            currentTaskId={current?.id}
            outline={<SettingsNav.Outline groups={outline} activeGroup={activeGroup} />}
          />
          <SettingsNav.Options>
            <SettingsNav.Toggle
              id="settings-changed-only"
              label="Only changed"
              checked={changedOnly}
              onChange={(changed) => setSearch({ changed })}
            />
            <SettingsNav.Toggle
              id="settings-show-keys"
              label="Show keys"
              title="Show the config file name of each setting"
              checked={showKeys}
              onChange={(next) => {
                setShowKeys(next);
                saveShowKeys(next);
              }}
            />
          </SettingsNav.Options>
        </SettingsNav>

        <section className="@container flex min-w-0 flex-col gap-4">
          {view}
          <div className="sticky bottom-4 z-10 empty:hidden">
            <SaveBar editor={editor} saveBlocked={schema.isError} />
          </div>
        </section>
      </div>
    </SettingsEditorProvider>
  );
}
