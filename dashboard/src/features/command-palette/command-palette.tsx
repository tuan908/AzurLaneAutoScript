import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@ui-sdk/react/command";
import type { CommandQueryChangeReason } from "@ui-sdk/react/command";
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogShortcut,
  DialogTitle,
  DialogTrigger,
  type DialogOpenChangeReason,
} from "@ui-sdk/react/dialog";
import { mergeProps } from "@ui-sdk/react/primitive";
import { createContext, use, type ComponentProps, type ReactNode } from "react";

import type { InstanceStatus } from "@/api/client";
import { useControllableState, type ChangeDetails } from "@/shared/hooks/use-controllable-state";
import { toneDot } from "@/shared/ui/status-badge";
import { THEMES, type Theme } from "@/shared/utils/theme";

import { TAB_LABELS, TABS, useDashboardRoute } from "../instances/navigation";
import { useInstances } from "../instances/queries";
import { healthTone } from "../instances/status";
import { useInstanceCommand } from "../instances/use-instance-command";
import { useLang } from "../settings/lang";
import { configSchemaQuery } from "../settings/queries";

type PaletteState = {
  open: boolean;
  query: string;
  // The instance whose page is open, if any
  current: InstanceStatus | undefined;
};

const PaletteContext = createContext<PaletteState | null>(null);

function usePalette() {
  const state = use(PaletteContext);
  if (!state) throw new Error("Palette parts must be inside <CommandPalette>");
  return state;
}

// "action": a command ran, which closes the palette
export type PaletteOpenReason = DialogOpenChangeReason | "action";
// "close": closing the palette clears what was typed
export type PaletteQueryReason = CommandQueryChangeReason | "close";

type CommandPaletteProps = {
  theme: Theme;
  onTheme: (t: Theme) => void;
  open?: boolean | undefined;
  defaultOpen?: boolean | undefined;
  onOpenChange?: ((open: boolean, details: ChangeDetails<PaletteOpenReason>) => void) | undefined;
  query?: string | undefined;
  defaultQuery?: string | undefined;
  onQueryChange?: ((query: string, details: ChangeDetails<PaletteQueryReason>) => void) | undefined;
};

export function CommandPalette({ theme, onTheme, ...props }: CommandPaletteProps) {
  const [open, setOpen] = useControllableState<boolean, PaletteOpenReason>({
    value: props.open,
    defaultValue: props.defaultOpen ?? false,
    onChange: props.onOpenChange,
  });
  const [query, setQuery] = useControllableState<string, PaletteQueryReason>({
    value: props.query,
    defaultValue: props.defaultQuery ?? "",
    onChange: props.onQueryChange,
  });
  const { instanceId } = useDashboardRoute();
  const current = useInstances().data?.find((i) => i.id === instanceId);

  return (
    <PaletteContext value={{ open, query, current }}>
      <Dialog
        open={open}
        onOpenChange={(next, details) => {
          setOpen(next, details.reason);
          if (!next) setQuery("", "close");
        }}
      >
        <DialogTrigger
          shortcut="mod+k"
          className="inline-flex h-7 min-h-0 items-center gap-2 rounded-full border border-edge bg-panel-2 px-2.5 text-control font-normal text-subtle hover:text-ink"
        >
          <SearchIcon className="size-3.5" />
          Search…
          <DialogShortcut className="rounded border border-edge bg-panel px-1 font-code text-micro" />
        </DialogTrigger>
        <DialogBackdrop className="fixed inset-0 z-40 bg-black/35 backdrop-blur-[2px]" />
        <DialogContent className="fixed top-[12vh] left-1/2 z-50 m-0 w-[min(600px,calc(100vw-24px))] max-w-none -translate-x-1/2 overflow-hidden rounded-xl border border-edge-strong bg-panel p-0 text-ink shadow-alas-lg">
          <DialogTitle className="sr-only">Command palette</DialogTitle>
          {/* Each item does its own work in onSelect, which runs before onAction; onAction closes */}
          <Command
            onAction={() => {
              setOpen(false, "action");
              setQuery("", "close");
            }}
            query={query}
            onQueryChange={(next, details) => setQuery(next, details.reason)}
            loop
            filter="contains"
            className="flex w-full max-w-none flex-col rounded-none border-0 bg-transparent shadow-none"
          >
            <div className="flex items-center gap-2.5 border-b border-edge px-3.5 has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-accent">
              <SearchIcon className="size-4 shrink-0 text-subtle" />
              <CommandInput
                aria-label="Search commands"
                placeholder="Go to an instance, a view, or a setting…"
                className="h-12 min-h-0 w-full rounded-none border-0 bg-transparent px-0 text-[14px] shadow-none outline-none ring-0 focus:shadow-none focus-visible:outline-none"
              />
            </div>
            <CommandEmpty className="px-4 py-6 text-center text-body text-subtle [&:not([data-empty])]:hidden">
              Nothing matches.
            </CommandEmpty>
            <CommandList className="max-h-[min(60vh,440px)] overflow-y-auto p-1.5">
              <InstancesGroup />
              <InstanceGroup />
              <SettingPagesGroup />
              <AppearanceGroup theme={theme} onTheme={onTheme} />
              <SearchSettingsGroup />
            </CommandList>
          </Command>
        </DialogContent>
      </Dialog>
    </PaletteContext>
  );
}

// --- Styled parts over ui-sdk's Command ---

// A separator leads each group; the list's first one has nothing above it to separate
function Group({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <>
      <CommandSeparator className="my-1 border-t border-edge first:hidden" />
      <CommandGroup>
        <CommandGroupLabel className="px-2.5 pt-2.5 pb-1 text-micro font-semibold tracking-[.06em] uppercase text-subtle">
          {label}
        </CommandGroupLabel>
        {children}
      </CommandGroup>
    </>
  );
}

function Item(props: ComponentProps<typeof CommandItem>) {
  return (
    <CommandItem
      {...mergeProps(
        {
          className:
            "flex h-auto min-h-9 w-full items-center gap-2.5 rounded-alas-sm border-0 bg-transparent px-2.5 py-1.5 text-left text-body text-ink data-highlighted:bg-accent-soft data-highlighted:text-accent",
        },
        props,
      )}
    />
  );
}

function SearchIcon({ className }: { className: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
    >
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.5 10.5 3 3" />
    </svg>
  );
}

function useOpenSettings() {
  const { current } = usePalette();
  const navigate = useNavigate();
  return (search: { q: string; task: string }) => {
    if (!current) return;
    void navigate({ to: "/$instanceId/settings", params: { instanceId: current.id }, search });
  };
}

// --- Groups. Item values only need to be unique, and searchable. ---

function InstancesGroup() {
  const instances = useInstances().data ?? [];
  const { go } = useDashboardRoute();
  return (
    <Group label="Instances">
      {instances.map((instance) => {
        const tone = healthTone(instance);
        return (
          <Item
            key={instance.id}
            value={`go:${instance.id}`}
            keywords={["instance", "profile"]}
            onSelect={() => go(instance.id)}
          >
            <span
              className={`size-2 shrink-0 rounded-full ${toneDot(tone.tone)}`}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 truncate">{instance.id}</span>
            <span className="text-micro text-subtle">{tone.label}</span>
          </Item>
        );
      })}
    </Group>
  );
}

function InstanceGroup() {
  const { current } = usePalette();
  const { go } = useDashboardRoute();
  if (!current) return null;
  return (
    <Group label={current.id}>
      {TABS.map((tab) => (
        <Item key={tab} value={`tab:${tab}`} keywords={[tab]} onSelect={() => go(current.id, tab)}>
          Open {TAB_LABELS[tab]}
        </Item>
      ))}
      <WorkerItems status={current} />
    </Group>
  );
}

const WORKER_ACTIONS = {
  start: "Start",
  stop: "Stop",
  restart: "Restart",
} as const;

function WorkerItems({ status }: { status: InstanceStatus }) {
  const command = useInstanceCommand(status.id);
  const busy =
    status.unmanaged ||
    command.isPending ||
    status.state === "starting" ||
    status.state === "stopping";
  const alive = status.state === "running" || status.state === "starting";
  const actions = alive ? (["stop", "restart"] as const) : (["start", "restart"] as const);
  return actions.map((action) => (
    <Item
      key={action}
      value={`cmd:${action}`}
      disabled={busy}
      keywords={["worker", "automation"]}
      data-agent-confirm={`${WORKER_ACTIONS[action]} this automation worker`}
      onSelect={() => command.mutate(action)}
    >
      {WORKER_ACTIONS[action]} {status.id}
    </Item>
  ));
}

function SettingPagesGroup() {
  const { open, current } = usePalette();
  const lang = useLang();
  const openSettings = useOpenSettings();
  const schema = useQuery({
    ...configSchemaQuery(current?.id ?? "", lang),
    enabled: open && current !== undefined,
  });
  const pages =
    schema.data?.menus.flatMap((menu) => menu.tasks.map((task) => ({ menu: menu.name, task }))) ??
    [];
  if (pages.length === 0) return null;
  return (
    <Group label="Setting pages">
      {pages.map(({ menu, task }) => (
        <Item
          key={task.id}
          value={`task:${task.id}`}
          keywords={[task.id, menu, "settings"]}
          onSelect={() => openSettings({ q: "", task: task.id })}
        >
          <span className="min-w-0 flex-1 truncate">{task.name}</span>
          <span className="text-micro text-subtle">{menu}</span>
        </Item>
      ))}
    </Group>
  );
}

const THEME_ACTIONS: Record<Theme, string> = {
  system: "Use the system theme",
  light: "Switch to light theme",
  dark: "Switch to dark theme",
};

function AppearanceGroup({ theme, onTheme }: { theme: Theme; onTheme: (t: Theme) => void }) {
  return (
    <Group label="Appearance">
      {THEMES.filter((t) => t !== theme).map((t) => (
        <Item
          key={t}
          value={`theme:${t}`}
          keywords={["theme", "appearance"]}
          onSelect={() => onTheme(t)}
        >
          {THEME_ACTIONS[t]}
        </Item>
      ))}
    </Group>
  );
}

function SearchSettingsGroup() {
  const { current, query } = usePalette();
  const openSettings = useOpenSettings();
  const q = query.trim();
  if (!current || !q) return null;
  return (
    <Group label={`Settings of ${current.id}`}>
      <Item
        value="search:settings"
        keywords={[query]}
        onSelect={() => openSettings({ q, task: "" })}
      >
        <span>Search settings for “{q}”</span>
      </Item>
    </Group>
  );
}
