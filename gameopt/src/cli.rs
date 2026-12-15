//! Command-line composition: map commands to context entry points.
use crate::{connectivity, evidence, optimization, recovery};

use std::io::{self, Write};
use std::process::ExitCode;

const USAGE: &str = "Usage: gameopt <command> [options]

  mumu                Verify MuMu file version and instance evidence
  discover [--json]    Read-only Windows host and MuMu snapshot
  capabilities        Inspect optional local MuMu and ADB evidence
  observe             Sample one Windows process without mutating it
  bench               Validate or compare repeated benchmark trials
  network             Probe one endpoint or compare measured routes
  policy              Return dry-run health and tuning advice
  journal             Record and check manual configuration rollback evidence
  recover             Configure opt-in stall recovery through localhost alasd
  schedule            Read or reversibly change Windows VM process priority
  tune                Read or reversibly change a MuMu guest display override
  tunnel              Prepare scoped WireGuard configurations

See doc/modernization/gameopt.md for command options and assumptions.";

pub(crate) fn run() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let stdout = io::stdout();
    let mut out = stdout.lock();
    let result = match args.as_slice() {
        [] => writeln!(out, "{USAGE}"),
        [arg] if arg == "--help" || arg == "-h" => writeln!(out, "{USAGE}"),
        [arg] if arg == "discover" => evidence::discover(false, &mut out),
        [arg, flag] if arg == "discover" && flag == "--json" => evidence::discover(true, &mut out),
        [command, rest @ ..] if command == "capabilities" => evidence::capabilities(rest, &mut out),
        [command, rest @ ..] if command == "observe" => evidence::observe(rest, &mut out),
        [command, sub, rest @ ..] if command == "bench" && sub == "trial" => {
            evidence::trial(rest, &mut out)
        }
        [command, rest @ ..] if command == "bench" => evidence::benchmark(rest, &mut out),
        [command, rest @ ..] if command == "network" => connectivity::network(rest, &mut out),
        [command, rest @ ..] if command == "policy" => optimization::advise(rest, &mut out),
        [command, rest @ ..] if command == "journal" => optimization::journal(rest, &mut out),
        [command, rest @ ..] if command == "recover" => recovery::run(rest, &mut out),
        [command, rest @ ..] if command == "schedule" => optimization::schedule(rest, &mut out),
        [command, rest @ ..] if command == "tune" => optimization::tune(rest, &mut out),
        [command, rest @ ..] if command == "tunnel" => connectivity::tunnel(rest, &mut out),
        [command, rest @ ..] if command == "mumu" => evidence::mumu(rest, &mut out),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("gameopt: {error}");
            ExitCode::FAILURE
        }
    }
}
