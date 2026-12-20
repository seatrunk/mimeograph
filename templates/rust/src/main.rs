use std::process::ExitCode;

fn main() -> ExitCode {
    let output = app::run();
    println!("{output}");
    ExitCode::SUCCESS
}
