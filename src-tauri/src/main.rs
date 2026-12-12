// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if nodal_lib::mcp_server::should_run_mcp_from_args(&args) {
        let workspace_override = nodal_lib::mcp_server::parse_workspace_arg(&args);
        if let Err(err) = nodal_lib::mcp_server::run_stdio(workspace_override) {
            eprintln!("nodal --mcp error: {err}");
            std::process::exit(1);
        }
        return;
    }

    nodal_lib::run();
}
