# Security and privacy

## Get the current desktop build

Use the [latest GitHub release](https://github.com/iveezor/nodal/releases/latest). The first public release is **v0.3.7**. Use the latest version for file safeguards and MCP access checks.

The project does not currently code-sign Windows installers or notarize macOS builds. Your operating system may warn about the publisher or block installation. You can also [build from source](CONTRIBUTING.md).

Each new release includes `SHA256SUMS.txt`. Compare the value for your exact filename with the output of the appropriate command below. A match checks the download against the release files. It does not independently verify the publisher.

| System | Command |
| --- | --- |
| Linux | `sha256sum <file>` |
| macOS | `shasum -a 256 <file>` |
| Windows PowerShell | `Get-FileHash -Algorithm SHA256 <file>` |

## In-app updates

Nodal fetches the latest stable release manifest from GitHub at startup and hourly. Requests contain no canvas or profile data. GitHub and its download service can see network metadata such as your IP address. **Settings → Updates** lets you turn off automatic downloads or keep downloads on and disable installation on quit. Older versions through 0.3.11 only open the release page and need one manual installation.

Nodal accepts a newer version for the current platform and installer format. The [Tauri updater](https://v2.tauri.app/plugin/updater/) verifies the package against the public key embedded in Nodal. Nodal also checks the signed filename and version. It verifies the cached package again before installation. These update signatures are separate from Apple notarization and Windows Authenticode.

Nodal finishes saving before applying an update on normal window close. A manual restart waits for you to finish any live session. Debian and RPM installations use the system authorization prompt through polkit. If you cancel or installation fails, Nodal keeps the existing download for a manual retry. A failed verification requires a fresh download.

## macOS

Use the [latest release](https://github.com/iveezor/nodal/releases/latest). In **Apple menu → About This Mac**, choose the **aarch64** DMG for an Apple silicon chip or the **x64** DMG for an Intel processor. Copy Nodal into Applications and eject the disk image before opening the app.

If macOS reports that Nodal is damaged, stop. The v0.3.7 Mac bundles lacked a complete app signature. Replace older downloads with a fresh DMG from the latest release and check its SHA-256 digest against that release’s checksum file. Keep your workspace and canvases. If the digest differs or the damaged alert persists, do not run that copy. [Report the issue](https://github.com/iveezor/nodal/issues/new) with your macOS version, Mac chip, installer filename and exact alert.

New builds use [ad hoc signatures](https://v2.tauri.app/distribute/sign/macos/#ad-hoc-signing) on the app and its MCP helper. These allow integrity checks but do not establish a verified developer identity. Apple has not notarized the app. macOS may still block the download or show a separate unverified developer warning. See [Apple’s explanation of Mac app alerts](https://support.apple.com/en-us/102445). Keep Gatekeeper enabled.

## What can leave your device

- **Friends and shared projects** are optional. Enabling Friends stores an installation key in local app data and reconnects through a public iroh relay when Nodal opens. Protect the key like a password. Friends see your online status and activity on projects shared with them. **Pause sync** disconnects Friends across restarts. A friend link allows requests. A project invitation grants the selected friend access to that board. They keep their local copy after sharing ends. Accepted files can be indexed by AI clients with workspace access. The project directory and sync history are stored on each device.
- **Local profiles and temporary sessions** use a device-local nickname and color. Starting or joining a session connects to [iroh’s public relays](https://docs.iroh.computer/deployment/security-privacy). Relays can see connection metadata and peers may see each other’s IP addresses. The other editor receives your display name, color, cursor and the shared board, including images and edits. Treat the invite as a private edit key. Anyone with it can join an open slot until the host stops sharing. Profiles do not verify identity. Invite trusted people only. [Review what is shared](docs/live.md#what-travels-over-the-network).
- **Workspace files** live in your chosen folder. A shared `.nodal` file can include notes, links, code, and full embedded images. Review it before sharing. Keep a backup of important work.
- **Link previews and social imports** contact external sites. Opening a canvas may load remote images, icons or videos. Only open files from sources you trust.
- **AI clients** can read workspace boards and embedded images by default once connected. Pins are shared between clients. An external canvas must be explicitly pinned. Disable unwanted permissions in **Settings → MCP Servers** and use a dedicated workspace for private projects. Clients may send results to their model providers. [Review the MCP controls](docs/mcp.md#choose-what-the-client-can-do).
- **Write-back** starts off. Turn it on only for trusted clients. Save local edits before asking an AI to modify a canvas. Review the changes afterward.

## Report a security issue

Use the repository’s [private reporting form](https://github.com/iveezor/nodal/security/advisories/new). Include the platform, version, expected behavior, and a minimal example using synthetic data. Keep credentials, private artwork and personal filesystem paths out of reports. Use public issues for ordinary bugs.
