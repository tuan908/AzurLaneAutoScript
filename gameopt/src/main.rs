//! Read-only host discovery for the ALAS GameOpt baseline.
mod discovery;

use std::io::{self, Write};
use std::process::ExitCode;

const USAGE: &str = "Usage: gameopt discover [--json]";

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
