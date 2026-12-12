# Security and privacy

## Get the current desktop build

Use the [latest GitHub release](https://github.com/iveezor/nodal/releases/latest). The first public release is **v0.3.6**. Earlier test builds lack some of the file safeguards and MCP access checks described below.

The project does not currently code-sign Windows installers or notarize macOS builds. Your operating system may warn about the publisher or block installation. You can also [build from source](CONTRIBUTING.md).

Each new release includes `SHA256SUMS.txt`. Compare the value for your exact filename with the output of the appropriate command below. A match checks the download against the release files. It does not independently verify the publisher.

| System | Command |
| --- | --- |
| Linux | `sha256sum <file>` |
| macOS | `shasum -a 256 <file>` |
| Windows PowerShell | `Get-FileHash -Algorithm SHA256 <file>` |

**Settings → Updates** controls automatic checks. They request public release metadata from GitHub at startup and about once an hour. Nodal compares versions on your device. It does not send your canvas contents or silently install updates.

## What can leave your device

- **Workspace files** live in your chosen folder. A shared `.nodal` file can include notes, links, code, and full embedded images. Review it before sharing. Keep a backup of important work.
- **Link previews and social imports** contact external sites. Opening a canvas may load remote images, icons or videos. Only open files from sources you trust.
- **AI clients** can read workspace boards and embedded images by default once connected. Pins are shared between clients. An external canvas must be explicitly pinned. Disable unwanted permissions in **Settings → MCP Servers** and use a dedicated workspace for private projects. Clients may send results to their model providers. [Review the MCP controls](docs/mcp.md#choose-what-the-client-can-do).
- **Write-back** starts off. Turn it on only for trusted clients. Save local edits before asking an AI to modify a canvas. Review the changes afterward.

## Report a security issue

Use the repository’s [private reporting form](https://github.com/iveezor/nodal/security/advisories/new). Include the platform, version, expected behavior, and a minimal example using synthetic data. Keep credentials, private artwork and personal filesystem paths out of reports. Use public issues for ordinary bugs.
