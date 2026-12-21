use std::collections::BTreeMap;
use std::env;
use std::io::{self, Write};
use std::process::ExitCode;

use mimeograph::core::adoption::{
    CommandOptions, CoreConfig, SUPPRESSION_ADVICE, init, scan, update,
};
use mimeograph::core::config::read_config;
use mimeograph::core::error::{CoreError, Outcome};
use mimeograph::packs::{available_pack_ids, load_packs};

const VERSION: &str = concat!("mimeograph ", env!("CARGO_PKG_VERSION"));
const USAGE: &str = "usage: mimeograph scan | init | update";

fn exit_code(code: i32) -> ExitCode {
    match u8::try_from(code) {
        Ok(value) => ExitCode::from(value),
        Err(_) => ExitCode::from(2),
    }
}

fn write_error(error: &CoreError) {
    let mut stderr = io::stderr().lock();
    if writeln!(stderr, "adoption: {error}").is_err() {
        return;
    }
}

fn run_command_inner(command: &str) -> Result<i32, CoreError> {
    let cwd = env::current_dir().map_err(|error| CoreError::new(error.to_string()))?;
    let env_map: BTreeMap<String, String> = env::vars().collect();
    let repository_config = match read_config(&cwd, available_pack_ids()) {
        Outcome::Value(config) => config,
        Outcome::Failure(error) => return Err(error),
    };
    let packs = match load_packs(&repository_config.packs) {
        Outcome::Value(packs) => packs,
        Outcome::Failure(error) => return Err(error),
    };
    let config = CoreConfig {
        source_root: repository_config.source_root,
        suppression_advice: Some(SUPPRESSION_ADVICE.to_owned()),
    };
    let stdout_handle = io::stdout();
    let stderr_handle = io::stderr();
    let mut stdout = stdout_handle.lock();
    let mut stderr = stderr_handle.lock();
    let mut options = CommandOptions {
        cwd: cwd.as_path(),
        env: &env_map,
        config: &config,
        packs: &packs,
        stdout: &mut stdout,
        stderr: &mut stderr,
    };
    let outcome = match command {
        "scan" => scan(&mut options),
        "init" => init(&mut options),
        _ => update(&mut options),
    };
    match outcome {
        Outcome::Value(status) => Ok(status),
        Outcome::Failure(error) => Err(error),
    }
}

fn run_command(command: &str) -> Outcome<i32> {
    match run_command_inner(command) {
        Ok(status) => Outcome::Value(status),
        Err(error) => Outcome::Failure(error),
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    match args.as_slice() {
        [flag] if flag == "--version" || flag == "-V" => {
            println!("{VERSION}");
            ExitCode::SUCCESS
        }
        [flag] if flag == "--help" || flag == "-h" => {
            println!("{USAGE}");
            ExitCode::SUCCESS
        }
        [command] if command == "scan" || command == "init" || command == "update" => {
            match run_command(command) {
                Outcome::Value(status) => exit_code(status),
                Outcome::Failure(error) => {
                    write_error(&error);
                    ExitCode::from(2)
                }
            }
        }
        _ => {
            println!("{USAGE}");
            ExitCode::from(2)
        }
    }
}
