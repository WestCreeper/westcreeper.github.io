#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod disk;
mod sol;
#[cfg(test)]
mod tests;
#[cfg(windows)]
mod window;

#[cfg(windows)]
fn main() {
    if let Err(error) = window::run(std::env::args_os().nth(1).map(Into::into)) {
        native_windows_gui::error_message("Windows SOL 编辑器", &error);
    }
}

#[cfg(not(windows))]
fn main() {}
