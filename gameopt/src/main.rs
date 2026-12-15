//! Read-only host discovery for the ALAS GameOpt baseline.
mod bench;
mod capabilities;
mod discovery;
mod journal;
mod mumu;
mod network;
mod policy;
mod recovery;
mod schedule;
mod telemetry;
mod trial;
mod tuning;
mod tunnel;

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

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let stdout = io::stdout();
    let mut out = stdout.lock();
    let result = match args.as_slice() {
        [] => writeln!(out, "{USAGE}"),
        [arg] if arg == "--help" || arg == "-h" => writeln!(out, "{USAGE}"),
        [arg] if arg == "discover" => discovery::collect().write_text(&mut out),
        [arg, flag] if arg == "discover" && flag == "--json" => {
            serde_json::to_writer(&mut out, &discovery::collect())
                .map_err(io::Error::other)
                .and_then(|()| writeln!(out))
        }
        [command, rest @ ..] if command == "capabilities" => capabilities::run(rest, &mut out),
        [command, rest @ ..] if command == "observe" => telemetry::run(rest, &mut out),
        [command, sub, rest @ ..] if command == "bench" && sub == "trial" => {
            trial::run(rest, &mut out)
        }
        [command, rest @ ..] if command == "bench" => bench::run(rest, &mut out),
        [command, rest @ ..] if command == "network" => network::run(rest, &mut out),
        [command, rest @ ..] if command == "policy" => policy::run(rest, &mut out),
        [command, rest @ ..] if command == "journal" => journal::run(rest, &mut out),
        [command, rest @ ..] if command == "recover" => recovery::run(rest, &mut out),
        [command, rest @ ..] if command == "schedule" => schedule::run(rest, &mut out),
        [command, rest @ ..] if command == "tune" => tuning::run(rest, &mut out),
        [command, rest @ ..] if command == "tunnel" => tunnel::run(rest, &mut out),
        [command, rest @ ..] if command == "mumu" => mumu::run(rest, &mut out),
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
