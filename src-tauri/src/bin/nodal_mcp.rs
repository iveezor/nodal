use std::process;

fn main() {
    let args: Vec<String> = std::env::args().collect();

    if args.iter().skip(1).any(|a| a == "--help" || a == "-h") {
        eprintln!(
            "nodal-mcp {} — Ultra-token-efficient stdio MCP server for Nodal workspaces\n\
             Usage: nodal-mcp [--workspace <path>]",
            env!("CARGO_PKG_VERSION")
        );
        return;
    }

    if args.iter().skip(1).any(|a| a == "--version" || a == "-V") {
        eprintln!("nodal-mcp {}", env!("CARGO_PKG_VERSION"));
        return;
    }

    let workspace_override = nodal_lib::mcp_server::parse_workspace_arg(&args);
    if let Err(err) = nodal_lib::mcp_server::run_stdio(workspace_override) {
        eprintln!("nodal-mcp error: {err}");
        process::exit(1);
    }
}
