//! GameOpt: measure first; apply only explicit operator changes.
mod cli;
mod connectivity;
mod evidence;
mod optimization;
mod recovery;

fn main() -> std::process::ExitCode {
    cli::run()
}
