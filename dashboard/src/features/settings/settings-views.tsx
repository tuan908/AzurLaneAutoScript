import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import type { ReactNode } from "react";

import type { ConfigField, ConfigSchema, ConfigTask } from "@/api/client";
import { Button } from "@/shared/ui/button";
import { Card } from "@/shared/ui/card";
import { EmptyState } from "@/shared/ui/empty-state";
import { SectionLabel } from "@/shared/ui/section-label";

import { MenuOverview, menuAbout } from "./menu-overview";
import { SettingHelp } from "./setting-help";
import { EditableField, useIsDifferent, useSettingsEditor } from "./settings-editor";
import { TaskHeader } from "./task-header";
import { ADVANCED_GROUPS, headerPaths, slotsOf } from "./task-state";

type Menu = ConfigSchema["menus"][number];
type Group = ConfigTask["groups"][number];
export type Hit = { task: ConfigTask; field: ConfigField };
export type Hits = { strong: Hit[]; weak: Hit[] };

export const MAX_SEARCH_HITS = 200;
const STACK = "flex flex-col gap-4";
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function SettingsView({
  title,
  meta,
  intro,
  children,
}: {
  title: ReactNode;
  meta?: ReactNode;
  intro?: ReactNode;
  children: ReactNode;
}) {
  const { revision, notice } = useSettingsEditor();
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <h2 className="text-lg">{title}</h2>
        {meta && <span className="text-xs text-subtle">{meta}</span>}
        <span className="ml-auto font-code text-micro text-subtle" title="Config file revision">
          rev {revision}
        </span>
      </div>
      {intro}
      <p className={notice ? "text-body text-ok" : "sr-only"} role="status">
        {notice}
      </p>
      {children}
    </>
  );
}

export function SearchView({ hits, changedOnly }: { hits: Hits; changedOnly: boolean }) {
  const count = hits.strong.length + hits.weak.length;
  const title = `${count}${count >= MAX_SEARCH_HITS ? "+" : ""} ${changedOnly ? "changed" : "matching"} setting${count === 1 ? "" : "s"}`;
  return (
    <SettingsView title={title}>
      {(hits.strong.length > 0 || count === 0) && (
        <Card className="[&_h3]:mb-0.5">
          {count === 0 && (
            <EmptyState>
              {changedOnly ? "No setting differs from its default." : "No setting matches."}
            </EmptyState>
          )}
          <HitList hits={hits.strong} />
        </Card>
      )}
      {hits.weak.length > 0 && (
        <Card heading="Mentioned in help or options" className="[&_h3]:mb-0.5">
          <HitList hits={hits.weak} />
        </Card>
      )}
    </SettingsView>
  );
}

function HitList({ hits }: { hits: Hit[] }) {
  return hits.map(({ task, field }, i) => (
    <div key={field.path}>
      {hits[i - 1]?.task.id !== task.id && (
        <div className="mt-3.5 first:mt-0">
          <SectionLabel>{task.name}</SectionLabel>
        </div>
      )}
      <EditableField field={field} />
    </div>
  ));
}

export function MenuView({ menu }: { menu: Menu }) {
  return (
    <SettingsView
      title={menu.name}
      intro={
        <p className="text-body text-secondary">
          {menuAbout(menu)} Turn tasks on or off here, or open one to change how it runs.
        </p>
      }
    >
      <MenuOverview menu={menu} />
    </SettingsView>
  );
}

export function taskGroups(task: ConfigTask) {
  const inHeader = headerPaths(task);
  const all = task.groups
    .map((g) => ({ ...g, fields: g.fields.filter((f) => !inHeader.has(f.path)) }))
    .filter((g) => g.fields.length > 0);
  return {
    all,
    main: all.filter((g) => !ADVANCED_GROUPS.has(g.id)),
    advanced: all.filter((g) => ADVANCED_GROUPS.has(g.id)),
  };
}

export function TaskView({ task, tasks }: { task: ConfigTask; tasks: ConfigTask[] }) {
  const groups = taskGroups(task);
  const fieldCount = groups.all.reduce((n, g) => n + g.fields.length, 0);
  return (
    <SettingsView
      title={task.name}
      meta={`${fieldCount} settings in ${plural(groups.all.length, "group")}`}
      intro={
        <>
          {task.help && <SettingHelp text={task.help} about={task.name} />}
          <SlotsNote task={task} tasks={tasks} />
          <TaskHeader task={task} />
        </>
      }
    >
      <div className={STACK}>
        {groups.main.map((group) => (
          <GroupCard key={group.id} group={group} />
        ))}
      </div>
      {groups.advanced.length > 0 && <AdvancedGroups key={task.id} groups={groups.advanced} />}
    </SettingsView>
  );
}

function GroupCard({ group }: { group: Group }) {
  return (
    <Card className="@container scroll-mt-36 [&_h3]:mb-0.5">
      <h3 id={`group-${group.id}`}>{group.name}</h3>
      {group.help && <SettingHelp className="mb-1.5" text={group.help} about={group.name} />}
      <div className="mt-2 grid grid-cols-1 gap-x-8 @4xl:grid-cols-2">
        {group.fields.map((field) => (
          <EditableField key={field.path} field={field} />
        ))}
      </div>
    </Card>
  );
}

// Folded away unless one of its fields needs attention
function AdvancedGroups({ groups }: { groups: Group[] }) {
  const { isEdited, errorOf } = useSettingsEditor();
  const isDifferent = useIsDifferent();
  const fields = groups.flatMap((g) => g.fields);
  const attention = fields.some((f) => isEdited(f) || errorOf(f) !== undefined);
  const changed = fields.filter(isDifferent).length;
  return (
    <Collapsible defaultOpen={attention} className={STACK}>
      <CollapsibleTrigger className="flex h-auto w-full items-center gap-2 rounded-alas border border-dashed border-edge-strong bg-transparent px-4.5 py-3 text-left text-body font-semibold text-secondary hover:bg-panel-2 hover:text-ink">
        Advanced
        <span className="font-normal text-subtle">{groups.map((g) => g.name).join(" · ")}</span>
        {changed > 0 && (
          <span className="ml-auto text-micro font-medium text-accent">{changed} changed</span>
        )}
      </CollapsibleTrigger>
      <CollapsiblePanel hiddenUntilFound className={STACK}>
        {groups.map((group) => (
          <GroupCard key={group.id} group={group} />
        ))}
      </CollapsiblePanel>
    </Collapsible>
  );
}

function SlotsNote({ task, tasks }: { task: ConfigTask; tasks: ConfigTask[] }) {
  const slots = slotsOf(task, tasks);
  if (!slots) return null;
  return (
    <p className="text-xs text-subtle">
      {slots.isSlot ? (
        <>
          An extra slot of <TaskLink task={slots.root} />. It keeps its own copy of every setting
          and its own schedule, so it can farm a different stage.
        </>
      ) : (
        <>
          Has extra slots with their own settings and schedule:{" "}
          {slots.slots.map((slot, i) => (
            <span key={slot.id}>
              {i > 0 && ", "}
              <TaskLink task={slot} />
            </span>
          ))}
          .
        </>
      )}
    </p>
  );
}

function TaskLink({ task }: { task: { id: string; name: string } }) {
  const { goTask } = useSettingsEditor();
  return (
    <Button
      variant="ghost"
      size="small"
      className="inline h-auto min-h-0 p-0 align-baseline text-xs font-semibold text-accent hover:bg-transparent hover:underline"
      onClick={() => goTask(task.id)}
    >
      {task.name}
    </Button>
  );
}
