import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";

import { useInstances } from "@/features/instances/queries";
import { Button } from "@/shared/ui/button";
import { Metric } from "@/shared/ui/metric";

import { type ArtifactSummary, MAX_FILE_BYTES, summarizeArtifact } from "./artifacts";

const panel = "min-w-0 rounded-alas border border-edge bg-panel px-4 py-4 shadow-alas";
const linkClass =
  "inline-flex min-h-8 items-center rounded-alas-sm px-2 text-sm text-accent hover:bg-fill";

type ImportState =
  | { kind: "empty" | "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; summary: ArtifactSummary };

export function GameOptPage() {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 p-4 sm:p-6">
      <header>
        <p className="text-xs font-semibold tracking-wide text-subtle uppercase">Windows · MuMu</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-ink">GameOpt</h1>
        <p className="mt-2 max-w-2xl text-sm text-subtle">
          Collect a baseline, compare measured changes, and decide what to test next. This dashboard
          never starts a probe or changes emulator, network, or recovery settings.
        </p>
      </header>
      <ArtifactWorkspace />
      <RecoveryLinks />
    </div>
  );
}

function ArtifactWorkspace() {
  const [state, setState] = useState<ImportState>({ kind: "empty" });
  const [pid, setPid] = useState<number | null>(null);
  const request = useRef(0);

  async function choose(file: File) {
    const sequence = ++request.current;
    setPid(null);
    if (file.size > MAX_FILE_BYTES) {
      setState({ kind: "error", message: "Choose a GameOpt file no larger than 2 MiB." });
      return;
    }
    setState({ kind: "loading" });
    let text: string;
    try {
      text = await file.text();
    } catch {
      if (sequence === request.current) {
        setState({ kind: "error", message: "Could not read the selected file." });
      }
      return;
    }
    if (sequence !== request.current) return;
    try {
      setState({ kind: "ready", summary: summarizeArtifact(text) });
    } catch (error) {
      setState({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not validate the report.",
      });
    }
  }

  function clear() {
    request.current += 1;
    setState({ kind: "empty" });
    setPid(null);
  }

  return (
    <>
      <section className={panel} aria-labelledby="gameopt-artifact-title">
        <h2 id="gameopt-artifact-title" className="text-base font-semibold">
          Evidence
        </h2>
        <p id="gameopt-artifact-hint" className="mt-1 text-sm text-subtle">
          Open a discovery, observation, benchmark comparison, policy, or network report (JSON or
          JSON Lines, up to 2 MiB). Only a limited summary stays in this view. No file is uploaded
          or saved by the dashboard.
        </p>
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="grid max-w-full gap-1 text-sm font-medium">
            Open a GameOpt report
            <input
              className="w-full max-w-96 cursor-pointer rounded-alas-sm border border-edge px-2 py-1.5 text-sm file:mr-2 file:cursor-pointer file:rounded-alas-sm file:border-0 file:bg-fill file:px-2 file:py-1 file:text-ink"
              type="file"
              accept=".json,.jsonl,application/json,application/x-ndjson"
              aria-describedby="gameopt-artifact-hint"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                // Clear the native filename display and allow reopening the same file.
                event.currentTarget.value = "";
                if (file) void choose(file);
              }}
            />
          </label>
          <Button type="button" size="small" disabled={state.kind === "empty"} onClick={clear}>
            Clear report
          </Button>
        </div>
        {state.kind === "loading" && (
          <p className="mt-3 text-sm text-subtle" role="status">
            Reading report…
          </p>
        )}
        {state.kind === "error" && (
          <p className="mt-3 text-sm text-bad" role="alert">
            {state.message}
          </p>
        )}
        {state.kind === "ready" && (
          <ArtifactResult summary={state.summary} pid={pid} onSelectPid={setPid} />
        )}
      </section>
      <LocalCommands pid={pid} />
    </>
  );
}

function ArtifactResult({
  summary,
  pid,
  onSelectPid,
}: {
  summary: ArtifactSummary;
  pid: number | null;
  onSelectPid: (value: number) => void;
}) {
  return (
    <div className="mt-4 grid gap-3 border-t border-edge pt-4">
      <div>
        <h3 className="font-semibold" role="status">
          {summary.headline}
        </h3>
        <p className="text-sm text-subtle">{summary.detail}</p>
      </div>
      <dl className="grid gap-2 sm:grid-cols-2">
        {summary.metrics.map(({ label, value }) => (
          <Metric
            key={label}
            label={label}
            className="[&_dd]:text-base [&_dd]:break-words [&_dd]:whitespace-normal"
          >
            {value}
          </Metric>
        ))}
      </dl>
      {summary.pids && summary.pids.length > 0 && (
        <fieldset className="min-w-0">
          <legend className="mb-1 text-sm font-semibold">
            Put a candidate PID in the observe command
          </legend>
          <ul className="flex max-h-40 flex-wrap gap-1 overflow-y-auto">
            {summary.pids.map(({ pid: candidate, role }) => (
              <li key={candidate}>
                <Button
                  type="button"
                  size="small"
                  aria-pressed={candidate === pid}
                  onClick={() => onSelectPid(candidate)}
                >
                  PID {candidate} ({role})
                </Button>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
    </div>
  );
}

function LocalCommands({ pid }: { pid: number | null }) {
  return (
    <section className={panel} aria-labelledby="gameopt-cli-title">
      <h2 id="gameopt-cli-title" className="text-base font-semibold">
        Collect evidence on Windows
      </h2>
      <p className="mt-1 text-sm text-subtle">
        Run these from the repository root in PowerShell 7.4+ so redirection preserves UTF-8. Each
        copy button copies text only. Replace placeholders and use fresh filenames to avoid
        overwriting old evidence.
      </p>
      <ol className="mt-4 grid gap-3">
        <Command
          label="Build and discover"
          command={
            "cargo build --locked --release --manifest-path gameopt/Cargo.toml\n$g = '.\\gameopt\\target\\release\\gameopt.exe'\n& $g discover --json > discover.json"
          }
        />
        <Command
          label="Observe a PID you verified in Task Manager"
          command={
            "& $g observe --pid " +
            (pid ?? "PID") +
            " --duration 61 --interval-ms 1000 > observation.jsonl"
          }
        />
        <Command
          label="Summarize one trial with measured counts and capture p95"
          command="& $g bench trial 1 observation.jsonl COMPLETED FAILURES CAPTURE_P95_MS > trial.json"
        />
        <Command
          label="Compare 7 or more paired trials"
          command="& $g bench compare baseline.json candidate.json > comparison.json"
        />
        <Command
          label="Generate dry-run policy advice from prepared evidence"
          command="& $g policy advise evidence.json > policy.json"
        />
        <Command
          label="Probe one literal TCP endpoint you are authorized to test"
          command="& $g network probe direct 'IP:PORT' 30 500 > direct.json"
        />
      </ol>
      <details className="mt-4 rounded-alas-sm border border-edge px-3 py-2">
        <summary className="cursor-pointer text-sm font-semibold">Host and tunnel handoffs</summary>
        <p className="mt-2 text-sm text-subtle">
          Inspect first. For guarded schedule or display changes, follow the apply and restore steps
          in <code>doc/modernization/gameopt.md</code> on your workstation. Recheck process identity
          for scheduling, and save the guest boot ID and expected display state before changing
          display size.
        </p>
        <ol className="mt-3 grid gap-3">
          <Command
            label="Check an explicitly selected MuMu executable"
            command="&amp; $g mumu --exe 'ABSOLUTE_EXE'"
          />
          <Command
            label="Inspect scheduling state without applying a change"
            command="&amp; $g schedule inspect PID 'EXPECTED_IMAGE_PATH'"
          />
          <Command
            label="Read the display size of a local ADB device"
            command="&amp; $g tune display-size '127.0.0.1:PORT'"
          />
          <Command
            label="Review a tunnel plan without installing a tunnel"
            command="&amp; $g tunnel plan PLAN.json"
          />
        </ol>
        <p className="mt-2 flex flex-wrap gap-2 text-sm">
          <a className={linkClass} href="https://www.wireguard.com/install/">
            Official WireGuard clients
          </a>
          <a className={linkClass} href="https://www.wireguard.com/quickstart/">
            WireGuard peer setup
          </a>
        </p>
      </details>
    </section>
  );
}

function Command({ label, command }: { label: string; command: string }) {
  const [announcement, setAnnouncement] = useState("");
  async function copy() {
    try {
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(command);
      setAnnouncement("Copied.");
    } catch {
      setAnnouncement("Clipboard unavailable. Select the command text to copy it manually.");
    }
  }
  return (
    <li className="grid min-w-0 gap-1">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h3 className="text-sm font-medium">{label}</h3>
        <Button
          type="button"
          size="small"
          aria-label={"Copy: " + label}
          onClick={() => void copy()}
        >
          Copy
        </Button>
      </div>
      <pre className="min-w-0 overflow-x-auto rounded-alas-sm bg-fill p-2 text-xs">
        <code>{command}</code>
      </pre>
      <span role="status" className="text-xs text-subtle">
        {announcement}
      </span>
    </li>
  );
}

function RecoveryLinks() {
  const { data: profiles } = useInstances();
  return (
    <section className={panel} aria-labelledby="gameopt-health-title">
      <h2 id="gameopt-health-title" className="text-base font-semibold">
        ALAS recovery
      </h2>
      <p className="mt-1 text-sm text-subtle">
        Use a profile’s existing Health page to inspect or configure recovery. GameOpt advice never
        changes recovery settings, and a discovered Windows PID is not an ALAS profile.
      </p>
      {(profiles?.length ?? 0) === 0 ? (
        <p className="mt-2 text-sm text-subtle">No profiles are available.</p>
      ) : (
        <ul className="mt-2 flex flex-wrap gap-1">
          {profiles?.map(({ id }) => (
            <li key={id}>
              <Link to="/$instanceId/health" params={{ instanceId: id }} className={linkClass}>
                {id} Health
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
