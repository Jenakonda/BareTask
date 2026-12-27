#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(exit_code) = baretask_lib::run_elevated_op(std::env::args()) {
        std::process::exit(exit_code);
    }
    baretask_lib::run();
}
