import { Button as SdkButton } from "@ui-sdk/react/button";
import { Input } from "@ui-sdk/react/input";
import { mergeProps, renderElement, type PartProps } from "@ui-sdk/react/primitive";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import type { ReactNode } from "react";

import type { ConfigSchema } from "@/api/client";

import { useSettingsEditor, useTaskEnabled } from "./settings-editor";

type Menu = ConfigSchema["menus"][number];

const rowClass =
  "flex h-auto w-full items-center gap-2 rounded-alas-sm border-0 bg-transparent px-2.5 py-1.5 text-left leading-snug whitespace-normal hover:bg-fill aria-[current=page]:bg-accent-fill aria-[current=page]:text-white";

export function SettingsNav({ render, ...props }: PartProps<"aside">) {
  return renderElement(
    "aside",
    mergeProps(
      {
        "aria-label": "Settings menu",
        className:
          "flex max-h-100 flex-col gap-2.5 overflow-hidden rounded-alas border border-edge bg-panel p-3 shadow-alas split:sticky split:top-30 split:max-h-[calc(100vh-140px)]",
      },
      props,
    ),
    render,
  );
}

function Search({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  return (
    <Input
      type="search"
      aria-label="Search settings"
      placeholder="Search settings…"
      value={value}
      onValueChange={onChange}
    />
  );
}

function Menus({
  menus,
  openMenuId,
  currentTaskId,
  outline,
}: {
  menus: Menu[];
  openMenuId: string | undefined;
  currentTaskId: string | undefined;
  outline?: ReactNode;
}) {
  const { goMenu, goTask } = useSettingsEditor();
  const enabledOf = useTaskEnabled();
  return (
    <nav aria-label="Setting categories" className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {menus.map((menu) => {
          const states = menu.tasks.map(enabledOf).filter((v) => v !== null);
          const on = states.filter(Boolean).length;
          const open = menu.id === openMenuId;
          return (
            <li key={menu.id}>
              <SdkButton
                className={`${rowClass} text-log font-semibold text-ink`}
                aria-current={open && !currentTaskId ? "page" : undefined}
                aria-expanded={open}
                onClick={() => goMenu(menu.id)}
              >
                <span className="min-w-0 flex-1">{menu.name}</span>
                {states.length > 0 && (
                  <span
                    className="text-micro font-normal whitespace-nowrap tabular-nums opacity-70"
                    title={`${on} of ${states.length} tasks turned on`}
                  >
                    {on} of {states.length} on
                  </span>
                )}
              </SdkButton>
              {open && (
                <ul className="m-0 mt-0.5 mb-1.5 ml-2.5 flex list-none flex-col gap-0.5 border-l border-edge p-0 pl-1.5">
                  {menu.tasks.map((task) => (
                    <li key={task.id}>
                      <SdkButton
                        className={`${rowClass} text-body text-secondary hover:text-ink aria-[current=page]:font-semibold`}
                        aria-current={currentTaskId === task.id ? "page" : undefined}
                        onClick={() => goTask(task.id)}
                      >
                        <span className="min-w-0 flex-1">{task.name}</span>
                        <TaskDot enabled={enabledOf(task)} />
                      </SdkButton>
                      {task.id === currentTaskId && outline}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function Outline({
  groups,
  activeGroup,
}: {
  groups: { id: string; name: string }[];
  activeGroup: string | null;
}) {
  if (groups.length <= 2) return null;
  return (
    <ol className="my-1 ml-3 flex list-none flex-col border-l border-edge p-0">
      {groups.map((group) => (
        <li key={group.id}>
          <a
            href={`#group-${group.id}`}
            aria-current={activeGroup === group.id ? "location" : undefined}
            className="-ml-px block border-l-2 border-transparent py-1 pr-2 pl-3 text-xs text-subtle no-underline hover:text-ink aria-[current=location]:border-accent aria-[current=location]:font-semibold aria-[current=location]:text-ink"
            onClick={(event) => {
              // The URL hash belongs to the router.
              event.preventDefault();
              document
                .getElementById(`group-${group.id}`)
                ?.closest("section")
                ?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
          >
            {group.name}
          </a>
        </li>
      ))}
    </ol>
  );
}

function Options({ render, ...props }: PartProps<"div">) {
  return renderElement(
    "div",
    mergeProps(
      {
        className:
          "flex flex-wrap gap-x-4 gap-y-1.5 border-t border-edge pt-2.5 text-control text-secondary [&_label]:inline-flex [&_label]:items-center [&_label]:gap-1.5",
      },
      props,
    ),
    render,
  );
}

function Toggle({
  id,
  label,
  title,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  title?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label htmlFor={id} title={title}>
      <Switch id={id} checked={checked} onCheckedChange={onChange}>
        <SwitchThumb />
      </Switch>
      {label}
    </label>
  );
}

function TaskDot({ enabled }: { enabled: boolean | null }) {
  if (enabled === null) return null;
  return (
    <>
      <span
        aria-hidden="true"
        className={`size-2 shrink-0 rounded-full ${enabled ? "bg-ok" : "border border-current opacity-40"}`}
      />
      <span className="sr-only">{enabled ? "(on)" : "(off)"}</span>
    </>
  );
}

SettingsNav.Search = Search;
SettingsNav.Menus = Menus;
SettingsNav.Outline = Outline;
SettingsNav.Options = Options;
SettingsNav.Toggle = Toggle;
