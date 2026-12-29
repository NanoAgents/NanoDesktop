#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod goose_nano_shell;

fn main() -> Result<(), tauri::Error> {
    #[cfg(target_os = "linux")]
    if let Some(code) = piui_desktop_lib::run_terminal_command() {
        std::process::exit(code);
    }
    #[cfg(windows)]
    goose_nano_shell::dispatch(
        piui_runtime::acp_nano::GOOSE_NANO_SHELL_ENV,
        piui_runtime::acp_nano::GOOSE_NANO_KEY_ENV,
    );
    let mut args = std::env::args_os().skip(1);
    let flag = args.next();
    let helper: Option<fn(u32, &std::path::Path) -> std::io::Result<()>> = match flag.as_deref() {
        Some(flag) if *flag == *piui_desktop_lib::COMPUTER_USE_HELPER_FLAG => {
            Some(piui_desktop_lib::run_computer_use_helper)
        }
        Some(flag) if *flag == *piui_desktop_lib::BROWSER_HELPER_FLAG => {
            Some(piui_desktop_lib::run_browser_helper)
        }
        _ => None,
    };
    if let Some(helper) = helper {
        let pid = args
            .next()
            .and_then(|pid| pid.to_str()?.parse::<u32>().ok());
        let status = match (pid, args.next(), args.next()) {
            (Some(pid), Some(lease), None) => helper(pid, std::path::Path::new(&lease)),
            _ => Err(std::io::Error::other("Invalid helper invocation.")),
        };
        std::process::exit(i32::from(status.is_err()));
    }
    piui_desktop_lib::run()
}
