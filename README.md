<a href="https://github.com/iveezor/nodal/raw/refs/heads/main/docs/media/nodal.mp4">
  <img src="docs/media/nodal.webp" width="100%" alt="Nodal — Your visual space for references and AI. Watch the 48-second film.">
</a>

<p align="center">
  <a href="#run-nodal"><strong>Start</strong></a> &nbsp;·&nbsp;
  <a href="docs/canvas.md">Canvas</a> &nbsp;·&nbsp;
  <a href="docs/mcp.md">Connect AI</a> &nbsp;·&nbsp;
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

**Nodal** is a free, [MIT-licensed](LICENSE) desktop canvas for collecting references and working through ideas. Put a sketch beside the code it inspired, connect a color palette to a screenshot, or turn a design note into a checklist. Save the whole board, including embedded images, in one local `.nodal` file.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/sky-islands-dark.png">
  <img src="docs/media/sky-islands-light.png" width="100%" alt="Sky Islands in Nodal. Six connected cards show the crystal, level artwork, color palette, Luau code, motion notes and pickup checklist.">
</picture>

<p align="center">
  <a href="https://github.com/iveezor/nodal/raw/refs/heads/main/examples/Sky%20Islands.nodal"><strong>Get Sky Islands.nodal</strong></a>
  &nbsp;·&nbsp; <a href="docs/media/sky-islands-light.png">Light</a> / <a href="docs/media/sky-islands-dark.png">Dark</a>
</p>

## From a reference to Roblox Studio

What happens when a player collects a crystal? In Sky Islands, the motion notes call for a blue flash and a bounce in the score counter. The Luau module adds a point and removes the gem. Ask your AI to compare the two cards and it can spot the missing effects.

<p align="center">
  <a href="docs/mcp.md"><img width="49%" src="docs/media/clients.webp" alt="Nodal’s Rust MCP server connects to Claude Code, Antigravity for Gemini, and Codex for ChatGPT."></a>
  <a href="https://github.com/iveezor/nodal/raw/refs/heads/main/docs/media/nodal.mp4"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/media/playtest.webp"><img width="49%" src="docs/media/sky-islands.webp" alt="Animated preview from the film. A player jumps between floating islands and collects blue crystals."></picture></a>
</p>

Nodal’s **Rust MCP server** gives your AI client a short outline first. The client can then request individual cards or images. On one 11-card reference board, the initial outline used **293 text tokens** compared with **1,986** for the compact JSON. [See the measurement](docs/mcp.md#what-the-film-measured).

In the film, Codex reads the canvas through Nodal and works on the game through Roblox Studio’s separate MCP server. You can use Nodal on its own, with no AI connection.

[Watch the film with sound ↗](https://github.com/iveezor/nodal/raw/refs/heads/main/docs/media/nodal.mp4) &nbsp; 48 seconds · 1080p60 · MP4 &nbsp; / &nbsp; [Follow the workflow](docs/mcp.md)

## Work together

Choose a local display name and cursor color. In the sidebar, open **Friends → Enable Friends** and share your friend link privately. Once you’ve connected, open any canvas and choose **Share → Invite** next to your friend. They can accept under **Shared projects**.

Each editor keeps a local copy and can work offline. Open the project together to merge edits and see each other’s cursors. For a one-time session, choose **Share → Create temporary link** instead. [Learn how to invite a friend, rejoin or stop sharing](docs/live.md).

## Run Nodal

[Download Nodal](https://github.com/iveezor/nodal/releases/latest) for Windows, macOS or Linux. If you’re on 0.3.11 or earlier, install an updater-enabled version once. Save your work and quit Nodal first.

Nodal checks for newer versions at startup and hourly. By default it downloads the matching signed update in the background and installs it when you quit. Open **Settings → Updates** to choose **Update & restart**, turn off installation on quit, or switch to manual downloads. You can keep working while an update downloads. Your operating system may ask for approval during installation.

No GitHub account is needed to check for public updates. Download **Setup.exe** or **MSI** for Windows x64, the **aarch64 DMG** for Apple Silicon or **x64 DMG** for Intel Macs, and the **AppImage** or **deb** for Linux x64. Windows installers have no Authenticode signature. The Mac app uses an ad hoc signature and has no Apple notarization. If macOS reports that Nodal is damaged, stop and [check the download](SECURITY.md#macos). See [release checks and data access](SECURITY.md) before installing or connecting an AI client.

### Build from source

For Linux, macOS or Windows, install Node.js 22, stable Rust and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your system. Then run the desktop app from source.

```sh
git clone https://github.com/iveezor/nodal.git
cd nodal
npm ci
npm run tauri dev
```

1. On [**Home**](docs/canvas.md#home), choose **Import .nodal** and select [examples/Sky Islands.nodal](examples/Sky%20Islands.nodal). Press <kbd>F</kbd> to see the entire board.
2. Press <kbd>Ctrl</kbd> + <kbd>K</kbd> or <kbd>⌘</kbd> + <kbd>K</kbd> and type `gem` to find the pickup code. Drag in a new reference or press <kbd>Shift</kbd> + <kbd>A</kbd> to add a card.
3. To try AI, open **Settings → MCP Servers**, connect a client and follow the [read-only walkthrough](docs/mcp.md#try-a-read-only-handoff). Edits through MCP are off by default.

## Work on Nodal

The desktop shell runs on Tauri 2. React and TypeScript draw the canvas. Rust handles local files, imports and the MCP server. Use `npm run dev` for a browser preview with separate IndexedDB storage.

[Development and builds](CONTRIBUTING.md) &nbsp; · &nbsp; [File format](docs/format.md) &nbsp; · &nbsp; [Film and credits](docs/film.md) &nbsp; · &nbsp; [MIT license](LICENSE)
