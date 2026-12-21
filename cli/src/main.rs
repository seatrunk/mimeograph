use std::env;
use std::process::ExitCode;

const VERSION: &str = concat!("mimeograph ", env!("CARGO_PKG_VERSION"));
const USAGE: &str = "usage: mimeograph [--version | -V] [--help | -h]";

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
        _ => {
            println!("{USAGE}");
            ExitCode::from(2)
        }
    }
}
