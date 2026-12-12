# Share a canvas

Nodal connects two desktop editors over the internet. Both people need a version with **Share** and **Join**. A link works across Windows, macOS and Linux while the host has the canvas open.

## Set up your profile

On first launch, pick a display name and a cursor color. A nickname is fine. Nodal stores these preferences in this device’s app data. There’s no account, email or password. Select your initials in the top bar to edit them. On a second device, set up a separate profile.

## Invite someone

1. Open the board. Choose **Share → Create invite link**.
2. Choose **Copy link** and send it privately to one person you trust.
3. Keep the board open. When the guest joins, **Live** shows their initials. Select **Live** to see their name or stop sharing.

**Anyone with the link can be the guest.** They can read, edit, delete and export board contents. The first guest to connect occupies the editor slot. They can rejoin until the link expires. A display name is self-chosen. Confirm who joined through your original conversation. To change collaborators, stop sharing and create a fresh link. Keep a backup before sharing important work.

## Join a board

Open the invite with Nodal and choose **Join canvas**. If a chat app or operating system does not recognize the link, copy the whole link, including everything after the # character. In Nodal, go to **Home → Join**, paste it and confirm. Only join a host you trust.

You’ll see the same cards, connections, embedded images and edits. Each person can pan, zoom and select independently. Undo in a live session applies to your own edits. The host’s normal save indicator tracks writes to disk. **Synced** on the guest means the host received the edits. Guests can use **Export copy** to save a separate local .nodal file. The copy does not stay connected.

## Disconnect or stop sharing

- **Guest** — Choose **Leave** to return to your workspace. While offline, use **Reconnect** to merge pending changes. Keep the window open until they sync, or export a copy before leaving. Closing without saving a copy can discard unsent changes.
- **Host** — Choose **Live → Stop sharing** to expire the link. Closing the canvas or quitting Nodal also ends the session. Previously shared copies stay with the other editor.
- **Can’t connect?** Check that the host is online, the canvas is still open, the guest slot is free and both apps are up to date. After a device sleeps, the connection may take a few seconds to time out. If the link expired, ask for a fresh one. A new session starts with the host’s saved board.
- **Large board?** The live sync limit is 64 MiB per transfer, including the encoded images and session data. Resize large images or share a smaller board. Ordinary local files can be larger.

## What travels over the network

Sharing sends the board title, starting view, cards, connections, referenced images, session edits, display names, colors and live cursor positions to the other editor. It gives them no access to your other canvases or MCP settings. Web media can contact external sites, and AI tools you already connected to the host board can see its changes.

Nodal uses [iroh](https://docs.iroh.computer/deployment/security-privacy) to establish an encrypted connection. Public relays operated by n0 help the devices connect and can forward encrypted traffic. The other editor can see your IP address. Relays can see connection metadata such as IP addresses, timing and traffic volume. There is no Nodal cloud copy or offline hosting service. Keep invites out of public posts, issue reports and screenshots.
