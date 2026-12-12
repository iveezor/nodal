[← Nodal](README.md) &nbsp; / &nbsp; Contributing

# Contributing to Nodal

If you found a bug, describe the smallest board that shows it. Include your OS, what you did and what you expected. The [Sky Islands example](examples/Sky%20Islands.nodal) is a useful starting point for a reproducible report. Remove personal artwork, local paths, client configuration and access tokens before sharing files or screenshots.

## Set up a checkout

Use Node.js 22 with npm and a stable [Rust toolchain](https://rustup.rs/). Follow the [Tauri 2 setup guide](https://v2.tauri.app/start/prerequisites/) for your OS. Windows needs Microsoft C++ Build Tools and WebView2. macOS needs the Xcode Command Line Tools.

On Ubuntu, install the desktop build dependencies.

```sh
sudo apt-get update
sudo apt-get install -y build-essential pkg-config libwebkit2gtk-4.1-dev \
  libayatana-appindicator3-dev librsvg2-dev patchelf libssl-dev libgtk-3-dev
```

From the repository root, run `npm ci`, then choose a target.

| Command | Use it for |
| --- | --- |
| `npm run tauri dev` | Desktop app with filesystem access, imports and the Rust MCP server. The dev server uses port 1420. |
| `npm run dev` | Fast browser preview. This has its own IndexedDB workspace and simulated client integrations. |
| `npm run tauri build` | Native bundles for the current platform under `src-tauri/target/release/bundle/`. |
| `cargo build --locked --manifest-path src-tauri/Cargo.toml --bins` | Both Rust executables, `nodal` and `nodal-mcp`. Build the frontend first. |

The browser preview and desktop app use separate storage. Try a fresh test workspace for changes that affect imports or saves. Nodal requests its interface fonts from Google Fonts. Link previews and social imports also need network access.

<details>
<summary>Register local .nodal files on Linux</summary>

Make the `nodal` executable available on your PATH. The optional script installs a desktop entry and MIME icons for your user and sets Nodal as the default app for these files.

```sh
./packaging/linux/install-mime.sh
```

Run `./packaging/linux/install-mime.sh --uninstall` to remove those files.

</details>

## Find the relevant code

| Area | Start here |
| --- | --- |
| Canvas interactions, rendering and cards | [Canvas components](src/components/canvas) · [Geometry](src/lib/canvasMath.ts) · [State](src/state) |
| Home, search and settings | [Shell](src/components/shell) · [Theme tokens](src/styles/tokens.css) |
| Document model and desktop calls | [Types](src/types/nodal.ts) · [IPC](src/lib/ipc.ts) · [Rust commands](src-tauri/src/lib.rs) |
| Files and imports | [File format](docs/format.md) · [Workspace](src-tauri/src/workspace.rs) · [Link previews](src-tauri/src/link_preview.rs) · [Social import](src-tauri/src/social_import.rs) |
| AI integration | [MCP server](src-tauri/src/mcp_server.rs) · [Client setup](src-tauri/src/mcp_clients.rs) · [Live actions](src/state/aiChoreographer.ts) |

Keep Rust and TypeScript payloads in sync with camelCase JSON fields. Preserve compatibility with existing canvases and use the desktop save helper for file changes. Test workspace-relative paths against traversal and symlink escapes. For UI changes, check both themes, keyboard controls and reduced motion.

## Verify a change

```sh
npm audit
npm run typecheck
npm test
npm run build
cd src-tauri
cargo check --locked --all-targets
cargo test --locked
```

Open a focused pull request with a brief explanation and the checks you ran. Include screenshots for visual changes. Add a test that reproduces the issue when fixing a bug. Documentation-only edits can be checked by following their steps and opening the links.

The [CI workflow](.github/workflows/ci.yml) checks the frontend and runs Rust jobs on Linux, Windows and macOS. After a push to `main` passes all checks, the [release workflow](.github/workflows/release.yml) builds a shared draft with a patch number taken from the CI run number. The base major and minor come from `package.json`. Manual runs and stable version tags create drafts only.

After all desktop jobs pass, a separate publish job checks the draft assets and [signs seven update packages](packaging/updates/sign.mjs). Only this step receives the NODAL_UPDATER_KEY and NODAL_UPDATER_PASSWORD repository secrets. It verifies the signatures with the public key embedded in Nodal and uploads latest.json. The release also includes SHA256SUMS.txt. A failed build stays in draft. Rerun failed jobs for that commit to finish the draft.

The public key and release URL belong to the official Nodal builds. Distributors must use their own signing keys and endpoints. Keep an encrypted offline backup of the private key and its password separately. Never commit signing credentials or give them to a pull request build. Ordinary builds and tests need no secrets.

Each Mac job runs on the matching architecture. [The Mac release check](packaging/macos/verify-release.sh) downloads the draft DMG and app archive, checks their hashes, mounts the disk image and verifies the bundle and nested executables with codesign. It also starts the copied desktop executable and checks the MCP helper version. These tests cover package integrity and startup. They do not simulate a browser download or certify Gatekeeper acceptance. A verified public distribution needs [Developer ID signing and Apple notarization](https://v2.tauri.app/distribute/sign/macos/).

Contributions use the project’s [MIT license](LICENSE).
