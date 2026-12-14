# Share a canvas

Two people can collaborate across Windows, macOS and Linux. Use a **shared project** to work together over time, or start a **temporary session** for a single visit. Both people should update Nodal first.

## Set up your profile

On first launch, pick a display name and a cursor color. A nickname is fine. Nodal stores these preferences in this device’s app data. There’s no account, email or password. Select your initials in the top bar to edit them. On a second device, set up a separate profile.

## Add a friend

1. Both editors open **Friends → Enable Friends** in the sidebar. This creates a private key on each device. Keep it in the app data directory.
2. Choose **Copy** beside your friend link and send it privately. The link identifies this installation. It lets someone request your friendship without granting access to a canvas.
3. Your friend opens the link or pastes it under **Friends → Add a friend** and chooses **Add**. Check that you recognize the request and choose **Accept**. Display names are self-chosen. Confirm the code with your friend if you’re unsure.

Requests and invitations wait on the sending device until both apps are online. Once connected, you can invite the same friend to multiple projects without sending another link.

## Share a project

- Open a canvas, choose **Share**, then **Invite** beside a trusted friend. They receive the project title and can accept or decline. Each canvas supports one friend at a time.
- Your friend chooses **Shared projects → Accept**. Nodal creates a new file in their workspace. Keep both apps online until the first sync finishes. Both editors can change, delete and export content. A connected AI tool with workspace access may also read the new file.
- Open your local copy at any time. **Shared projects** shows **Join** when your friend is editing and **Open** otherwise. Open the same project together to see live cursors and merge edits. Your camera, selection and file path stay local.
- Either person can edit offline. When you reopen a project with your friend online, you can fetch their last saved changes even if their project is closed. Open it together to exchange both sets of edits immediately. If the two apps never overlap online, changes stay on their respective devices. Two changes to the same property can resolve to one value. Keep backups of important work.
- Choose **Friends → Pause sync** to disconnect until you choose **Go online**. To end a project, select its arrow in **Shared projects** and choose **Stop sharing**. Removing a friend stops all projects with them. Both people keep the files already saved on their devices.

Each device keeps the friend list, identity, file association and merge history in local app data. Move or rename files inside Nodal so it can follow the change. Copying a file alone does not transfer its sharing relationship. If you clear app data or switch devices, keep a backup of the files, connect again and send a new invitation.

## Check the connection

When both editors have updated, **Live** shows the round trip between the two copies of Nodal. Hover over the bars for the connection quality. A lower number means quicker feedback. **Slow** appears when a reply takes more than three seconds. This measurement includes time waiting for either app to respond.

Each device automatically chooses a relay based on recent latency measurements and can switch to a direct connection when available. Friends can still find each other by the same friend codes across relay regions. No new invite is required.

During a live session, cursors and edits take priority over new image uploads. You may see a card before its image finishes loading. Keep both copies open until syncing finishes. Older versions can still connect with the original transfer format.

## Start a temporary session

1. Open the board. Choose **Share → Create temporary link**.
2. Choose **Copy link** and send it privately to one person you trust.
3. Keep the board open. When the guest joins, **Live** shows their initials. Select **Live** to see their name or stop sharing.

**Anyone with the link can be the guest.** They can read, edit, delete and export board contents. The first guest to connect occupies the editor slot. They can rejoin until the link expires. A display name is self-chosen. Confirm who joined through your original conversation. To change collaborators, stop sharing and create a fresh link. Keep a backup before sharing important work.

### Join a temporary session

Open the invite with Nodal and choose **Join canvas**. If a chat app or operating system does not recognize the link, copy the whole link, including everything after the # character. In Nodal, go to **Home → Join**, paste it and confirm. Only join a host you trust.

You’ll see the same cards, connections, embedded images and edits. Each person can pan, zoom and select independently. Undo in a live session applies to your own edits. The host’s normal save indicator tracks writes to disk. **Synced** on the guest means the host received the edits. Guests can use **Export copy** to save a separate local .nodal file. The copy does not stay connected.

### Disconnect or stop a temporary session

- **Guest** — Choose **Leave** to return to your workspace. While offline, use **Reconnect** to merge pending changes. Keep the window open until they sync, or export a copy before leaving. Closing without saving a copy can discard unsent changes.
- **Host** — Choose **Live → Stop sharing** to expire the link. Closing the canvas or quitting Nodal also ends the session. Previously shared copies stay with the other editor.
- **Can’t connect?** Check that the host is online, the canvas is still open, the guest slot is free and both apps are up to date. After a device sleeps, the connection may take a few seconds to time out. If the link expired, ask for a fresh one. A new session starts with the host’s saved board.
- **Large board?** The live sync limit is 64 MiB per transfer, including the encoded images and session data. Resize large images or share a smaller board. Ordinary local files can be larger.

## What travels over the network

Enabling Friends connects this installation to the relay each time Nodal opens, unless paused. Each friend can see your display name and color, online status, and which of your projects together are open. Requests include a display name and color. Keep your device key private.

Sharing sends the board title, cards, connections, referenced images, merge data, edits, display names, colors and live cursor positions to the other editor. Temporary sessions also share the host’s starting view. Both modes have a 64 MiB transfer limit. It gives them no access to your other canvases or MCP settings. Web media can contact external sites, and AI tools you already connected to the host board can see its changes.

Nodal uses [iroh](https://docs.iroh.computer/deployment/security-privacy) to establish an encrypted connection. Public relays operated by n0 help the devices connect and can forward encrypted traffic. The other editor can see your IP address. Relays can see connection metadata such as IP addresses, timing and traffic volume. There is no Nodal cloud copy or offline hosting service. Keep invites out of public posts, issue reports and screenshots.
