import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { ArrowUpRight, Check, Copy, Link2, Loader2, Users, X } from 'lucide-react';
import { isTauriRuntime } from '../lib/ipc';
import { useWorkspace } from '../state/workspaceStore';
import type { CanvasWorkspaceHandle } from '../components/canvas/CanvasWorkspace';
import { Room, MAX_SYNC } from './room';
import { SharedBoard } from './board';
import {
  FriendBook,
  hasFriendsSetup,
  projectFileName,
  PREFIX,
  type Project,
  type Contact,
} from './friends';
import { FriendsPanel, FriendShare, Person } from './FriendsPanel';
import { loadCheckpoint, restoreBoard, checkpoint, forgetProject } from './projectStore';
import { profileSchema, type Profile } from './schema';
import './live.css';

const PROFILE_KEY = 'nodal.profile.v1';
export const colors = {
  blue: '#3979dc',
  violet: '#8856cd',
  teal: '#168174',
  rose: '#ca4665',
  amber: '#b56612',
  indigo: '#575dc9',
};
type Panel = 'friends' | 'projects' | 'profile' | 'join' | 'share' | 'session' | 'leave' | null;
export function loadProfile(): Profile | null {
  try {
    return (
      profileSchema.safeParse(JSON.parse(localStorage.getItem(PROFILE_KEY) ?? 'null')).data ?? null
    );
  } catch {
    return null;
  }
}
function suggested(): Profile {
  return { name: 'Creator ' + crypto.randomUUID().slice(0, 4).toUpperCase(), color: 'blue' };
}
export function Avatar({ profile }: { profile: Profile }) {
  const words = profile.name.trim().split(/\s+/);
  const letters = [...words[0]]
    .slice(0, 1)
    .concat(words.length > 1 ? [...words.at(-1)!][0] : [])
    .join('');
  return (
    <span className="live-avatar" style={{ background: colors[profile.color] }}>
      {letters.toUpperCase()}
    </span>
  );
}
type Controls = {
  book?: FriendBook;
  room?: Room;
  profile: Profile;
  open: (panel: Panel) => void;
  stop: () => void;
};
const LiveContext = createContext<Controls | null>(null);
export const useLive = () => useContext(LiveContext);
const idle = () => undefined;
const emptySub = () => () => {};
export function useRoomStatus(room?: Room) {
  return useSyncExternalStore(room?.subscribe ?? emptySub, room?.get ?? idle);
}

export function useGuestView(room?: Room) {
  return useSyncExternalStore(room?.subscribe ?? emptySub, room?.getView ?? idle);
}
function ConnectionQuality({ room }: { room: Room }) {
  const rtt = useSyncExternalStore(room.subscribeLatency, room.getLatency);
  if (rtt === null) return null;
  const quality = rtt === 'slow' || rtt >= 250 ? 'Slow' : rtt >= 120 ? 'Fair' : 'Good';
  const label =
    rtt === 'slow' ? 'Waiting for a reply' : `${quality} connection · ${rtt} ms round trip`;
  return (
    <span
      className="live-quality"
      data-quality={quality}
      title={label}
      aria-label={label}
      role="img"
    >
      <span aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      {rtt === 'slow' ? 'Slow' : rtt + ' ms'}
    </span>
  );
}

export function LiveControls() {
  const live = useLive();
  const { view } = useWorkspace();
  const status = useRoomStatus(live?.room);
  if (!live || !isTauriRuntime()) return null;
  const sharing = !!live.room;
  const label = sharing
    ? status?.phase === 'live'
      ? 'Live'
      : status?.phase === 'waiting'
        ? live.room?.project
          ? 'Shared'
          : 'Sharing'
        : 'Session'
    : view === 'canvas'
      ? 'Share'
      : 'Join';
  return (
    <>
      <button
        type="button"
        className={'nodal-btn-ghost live-button' + (sharing ? ' is-live' : '')}
        data-tauri-drag-region="false"
        title={
          sharing
            ? 'Manage live session'
            : view === 'canvas'
              ? 'Share canvas'
              : 'Join a shared canvas'
        }
        onClick={() => live.open(sharing ? 'session' : view === 'canvas' ? 'share' : 'join')}
      >
        {status?.peer ? (
          <Avatar profile={status.peer} />
        ) : sharing ? (
          <Users size={14} />
        ) : (
          <Link2 size={14} />
        )}
        <span className="live-label">{label}</span>
        {live.room && status?.phase === 'live' && <ConnectionQuality room={live.room} />}
      </button>
      <button
        type="button"
        className="live-me"
        aria-label="Edit local profile"
        title={live.profile.name + ' · Local profile'}
        data-tauri-drag-region="false"
        onClick={() => live.open('profile')}
      >
        <Avatar profile={live.profile} />
      </button>
    </>
  );
}

export function LiveProvider({
  children,
  canvasRef,
  roomRef,
}: {
  children: ReactNode;
  canvasRef: RefObject<CanvasWorkspaceHandle | null>;
  roomRef: RefObject<Room | undefined>;
}) {
  const { view, activeCanvas, pushToast, createNewCanvas } = useWorkspace();
  const [saved, setSaved] = useState(loadProfile);
  const [profile, setProfile] = useState<Profile>(() => saved ?? suggested());
  const [draft, setDraft] = useState<Profile>(profile);
  const [panel, setPanel] = useState<Panel>(() => (!saved && isTauriRuntime() ? 'profile' : null));
  const [invite, setInvite] = useState('');
  const [room, setRoom] = useState<Room>();
  const [warning, setWarning] = useState('');
  const [copied, setCopied] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const linkField = useRef<HTMLInputElement>(null);
  const status = useRoomStatus(panel === 'session' || panel === 'leave' ? room : undefined);
  const first = !saved;
  const [book, setBook] = useState<FriendBook>();
  const [code, setCode] = useState('');
  const [ending, setEnding] = useState(false);
  const bookRef = useRef<FriendBook | undefined>(undefined);
  const initializing = useRef(false);
  const pendingFriend = useRef(false);
  const profileRef = useRef(profile);
  profileRef.current = profile;
  useSyncExternalStore(book?.subscribe ?? emptySub, book?.getRevision ?? idle);
  const project =
    view === 'canvas' ? book?.match(activeCanvas?.path, activeCanvas?.document.id) : undefined;
  const claimed = useRef(false);
  async function enable() {
    if (initializing.current || bookRef.current) return;
    initializing.current = true;
    try {
      const self = await invoke<string>('friend_identity');
      const next = new FriendBook(self, profileRef.current, (title) =>
        pushToast({ title, variant: 'info' }),
      );
      bookRef.current = next;
      setBook(next);
      if (!next.paused) await next.start();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      pushToast({ title: 'Could not open Friends', description: message, variant: 'error' });
      setWarning(message);
    } finally {
      initializing.current = false;
    }
  }
  useEffect(() => {
    if (isTauriRuntime() && hasFriendsSetup()) void enable();
    function relocate(event: Event) {
      const { from, to } = (event as CustomEvent<{ from: string; to: string | null }>).detail;
      bookRef.current?.relocate(from, to);
    }
    window.addEventListener('nodal:project-path', relocate);
    return () => {
      window.removeEventListener('nodal:project-path', relocate);
      bookRef.current?.close();
      bookRef.current = undefined;
    };
  }, []);

  useEffect(() => {
    const confirmLeave = () => setPanelNow('leave');
    window.addEventListener('nodal:confirm-leave', confirmLeave);
    return () => window.removeEventListener('nodal:confirm-leave', confirmLeave);
  }, []);
  const pendingInvite = useRef(false);
  const setPanelNow = (p: Panel) => {
    setWarning('');
    setCopied(false);
    setEnding(false);
    setPanel(p);
  };
  const open = (p: Panel) => {
    if (p === 'profile') setDraft(profile);
    setPanelNow(p);
  };
  const stop = () => {
    roomRef.current?.close();
    roomRef.current = undefined;
    setRoom(undefined);
    setPanelNow(null);
    setInvite('');
  };
  const joining = useRef(false);
  const start = (next: Room, link?: string) => {
    joining.current = !next.host;
    roomRef.current?.close();
    roomRef.current = next;
    setRoom(next);
    setPanelNow('session');
    next.start(link);
  };
  useLayoutEffect(() => {
    if (
      room?.host &&
      (view !== 'canvas' ||
        activeCanvas?.path !== room.host.path ||
        (room.project && project?.id !== room.project.id))
    ) {
      room.close();
      roomRef.current = undefined;
      setRoom(undefined);
      if (panel === 'session') setPanelNow(null);
    }
  }, [view, activeCanvas?.path, room, project?.id]);
  useEffect(() => {
    if (!book || !project || !project.path || room) return;
    let cancelled = false;
    const path = project.path;
    void loadCheckpoint(project.id)
      .then((bytes) => {
        const snap = canvasRef.current?.getSnapshot();
        if (cancelled || roomRef.current || !snap || snap.document.id !== project.docId) return;
        const { document: doc, assets } = snap;
        const board = restoreBoard(bytes, { nodes: doc.nodes, edges: doc.edges, assets });
        const next = new Room(
          board,
          profileRef.current,
          { path, title: doc.title, viewport: doc.viewport },
          () => book.wire(project, board),
          project,
        );
        roomRef.current = next;
        setRoom(next);
      })
      .catch(() => {
        if (!cancelled)
          pushToast({
            title: 'Project sync unavailable',
            description: 'Your local file is safe. Check local storage before reconnecting.',
            variant: 'error',
          });
      });
    return () => {
      cancelled = true;
    };
  }, [book, project?.id, project?.path, room, canvasRef, pushToast]);
  // Attach canvas listeners before announcing our presence to the other editor.
  useEffect(() => {
    if (room?.project) room.start();
  }, [room]);
  useEffect(
    () => () => {
      roomRef.current?.close();
    },
    [roomRef],
  );

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    const receive = (value: string | null) => {
      if (disposed || !value || value.length > 240) return;
      if (value.startsWith(PREFIX)) {
        setCode(value);
        if (loadProfile()) setPanelNow('friends');
        else pendingFriend.current = true;
        return;
      }
      if (!value.startsWith('nodal://join/')) return;
      if (roomRef.current) {
        pushToast({ title: 'Leave your current session before joining another.', variant: 'info' });
        return;
      }
      setInvite(value);
      if (loadProfile()) setPanelNow('join');
      else pendingInvite.current = true;
    };
    const off = listen<string[]>('deep-link://new-url', (e) => receive(e.payload[0]));
    void off
      .then(() => invoke<string | null>('startup_invite'))
      .then(receive)
      .catch(() => {});
    return () => {
      disposed = true;
      void off.then((fn) => fn());
    };
  }, [roomRef, pushToast]);
  useEffect(() => {
    if (panel === 'session' && room?.guestCanvas && status?.phase === 'live' && joining.current) {
      joining.current = false;
      setPanelNow(null);
    }
  }, [room?.guestCanvas, status?.phase]);
  useEffect(() => {
    const el = dialog.current;
    if (!panel || !el) return;
    el.showModal();
    const input = el.querySelector<HTMLInputElement>('input:not([readonly])');
    input?.select();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!first) {
          if (room && !room.host && !room.guestCanvas) stop();
          else setPanelNow(null);
        }
      }
      e.stopPropagation();
    };
    el.addEventListener('keydown', onKey);
    return () => {
      el.removeEventListener('keydown', onKey);
      el.close();
    };
  }, [panel, first, room]);
  function saveProfile() {
    const parsed = profileSchema.safeParse(draft);
    if (!parsed.success) return setWarning('Choose a display name between 1 and 32 characters.');
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(parsed.data));
    } catch {
      return setWarning('Could not save your profile on this device.');
    }
    setSaved(parsed.data);
    setProfile(parsed.data);
    room?.setProfile(parsed.data);
    book?.updateProfile(parsed.data);
    setPanelNow(pendingFriend.current ? 'friends' : pendingInvite.current ? 'join' : null);
    pendingFriend.current = false;
    pendingInvite.current = false;
  }
  async function inviteFriend(peer: string) {
    if (!book || !activeCanvas || view !== 'canvas' || room || claimed.current) return;
    claimed.current = true;
    const id = crypto.randomUUID();
    try {
      const handle = canvasRef.current;
      if (!handle || (await handle.saveIfDirty()) === false)
        throw Error('Save your canvas before inviting a friend.');
      const { document: doc, assets } = handle.getSnapshot();
      if (handle !== canvasRef.current || doc.id !== activeCanvas.document.id)
        throw Error('The active file changed. Try again.');
      const board = new SharedBoard({ nodes: doc.nodes, edges: doc.edges, assets });
      try {
        board.read();
        await checkpoint(id, board.diff());
      } finally {
        board.destroy();
      }
      book.invite(peer, doc.title, { path: activeCanvas.path, docId: doc.id }, id);
      setPanelNow(null);
      pushToast({
        title: 'Project invitation saved',
        description: 'The invitation will arrive when you both have Nodal open.',
        variant: 'success',
      });
    } catch (e) {
      void forgetProject(id).catch(() => {});
      setWarning(e instanceof Error ? e.message : String(e));
    } finally {
      claimed.current = false;
    }
  }
  async function acceptProject(p: Project) {
    if (!book || claimed.current) return;
    if (room && !room.project)
      return setWarning('Leave the temporary session before accepting a project.');
    claimed.current = true;
    try {
      if (!book.projects.some((x) => x.id === p.id && !x.path))
        throw Error('This invitation has expired.');
      const empty = new SharedBoard();
      try {
        await checkpoint(p.id, empty.diff());
      } finally {
        empty.destroy();
      }
      const name = projectFileName(p.title);
      const canvas = await createNewCanvas('', name, 'blank');
      if (!canvas)
        throw Error('Could not create a local copy. Check your workspace and try again.');
      book.join(p.id, { path: canvas.path, docId: canvas.document.id });
      setPanelNow(null);
      if (!book.connected(p.peer))
        pushToast({
          title: 'Waiting for the first sync',
          description: 'Your friend needs to open Nodal. You can start adding cards now.',
          variant: 'info',
        });
    } catch (e) {
      if (!book.projects.some((x) => x.id === p.id && x.path))
        void forgetProject(p.id).catch(() => {});
      setWarning(e instanceof Error ? e.message : String(e));
    } finally {
      claimed.current = false;
    }
  }
  function leaveProject(p: Project) {
    book?.leave(p.id);
    if (panel === 'session') setPanelNow(null);
  }
  function removeFriend(p: Contact) {
    book?.remove(p.peer);
  }
  async function share() {
    if (project || room)
      return setWarning('Stop sharing this project before creating a temporary session.');
    const path = activeCanvas?.path;
    const handle = canvasRef.current;
    if (!path || !handle || (await handle.saveIfDirty()) === false)
      return setWarning('Save this canvas before sharing it.');
    if (handle !== canvasRef.current) return setWarning('Canvas changed. Try sharing again.');
    const { document: doc, assets } = handle.getSnapshot();
    try {
      const board = new SharedBoard({ nodes: doc.nodes, edges: doc.edges, assets });
      board.read();
      if (board.diff().length > MAX_SYNC) {
        board.destroy();
        return setWarning(
          'This canvas exceeds the 64 MB sync limit. Reduce embedded images and try again.',
        );
      }
      start(new Room(board, profile, { path, title: doc.title, viewport: doc.viewport }));
    } catch {
      setWarning('Some cards could not be prepared for sharing. Check the canvas and try again.');
    }
  }
  async function join() {
    const link = invite.trim();
    if (link.startsWith(PREFIX)) {
      setCode(link);
      setPanelNow('friends');
      return;
    }
    if (!link.startsWith('nodal://join/v1/') || link.length > 240)
      return setWarning('Paste a Nodal invite beginning with nodal://join/v1/.');
    if ((await canvasRef.current?.saveIfDirty()) === false)
      return setWarning('Save your current canvas before joining.');
    start(new Room(new SharedBoard(), profile), link);
  }
  async function copy() {
    if (!room?.link) return;
    linkField.current?.select();
    try {
      if (!navigator.clipboard) throw Error();
      await navigator.clipboard.writeText(room.link);
      setCopied(true);
    } catch {
      if (document.execCommand('copy')) setCopied(true);
      else setWarning('Select the invite and press Ctrl+C or ⌘C to copy it.');
    }
  }
  const closingGuest = room && !room.host && !room.guestCanvas;
  const close = () => (closingGuest ? stop() : setPanelNow(null));
  const busy = status?.phase === 'connecting' || status?.phase === 'syncing';
  const guest = room && !room.host;
  const title =
    panel === 'friends'
      ? 'Friends'
      : panel === 'projects'
        ? 'Shared projects'
        : panel === 'session' && room?.project
          ? 'Shared project'
          : panel === 'profile'
            ? first
              ? 'Create your local profile'
              : 'Your local profile'
            : panel === 'join'
              ? 'Join a canvas'
              : panel === 'share'
                ? 'Share this canvas'
                : panel === 'leave'
                  ? 'Leave this canvas?'
                  : status?.phase === 'error'
                    ? 'Connection interrupted'
                    : busy
                      ? 'Connecting…'
                      : status?.phase === 'offline'
                        ? 'Host disconnected'
                        : status?.phase === 'live'
                          ? 'Working together'
                          : 'Invite an editor';

  return (
    <LiveContext.Provider value={{ room, profile, open, stop, book }}>
      {children}
      {panel && (
        <dialog
          key={panel}
          ref={dialog}
          className={
            'live-dialog' +
            (['friends', 'projects', 'share'].includes(panel) ? ' friends-dialog' : '')
          }
          aria-labelledby="live-title"
          onCancel={(e) => e.preventDefault()}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (panel === 'profile') saveProfile();
              if (panel === 'share') void share();
              if (panel === 'join') void join();
            }}
          >
            <div className="live-heading">
              {panel === 'profile' ? (
                <Avatar profile={draft.name.trim() ? draft : profile} />
              ) : (
                <span className="live-symbol">
                  <Users size={21} />
                </span>
              )}
              {!first && (
                <button type="button" className="nodal-icon-btn" onClick={close} aria-label="Close">
                  <X size={16} />
                </button>
              )}
            </div>
            <h2 id="live-title">{title}</h2>
            {(panel === 'friends' || panel === 'projects') && (
              <FriendsPanel
                tab={panel}
                book={book}
                enable={enable}
                code={code}
                setCode={setCode}
                invite={inviteFriend}
                accept={acceptProject}
                leave={leaveProject}
                remove={removeFriend}
                warning={setWarning}
              />
            )}
            {panel === 'profile' && (
              <>
                <p>
                  Pick a name and cursor color. Your profile stays on this device. Other editors see
                  these two details when you collaborate.
                </p>
                <label>
                  Display name
                  <input
                    value={draft.name}
                    maxLength={32}
                    placeholder="Your name"
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                </label>
                <fieldset>
                  <legend>Cursor color</legend>
                  {(Object.keys(colors) as Profile['color'][]).map((color) => (
                    <button
                      type="button"
                      key={color}
                      style={{ background: colors[color] }}
                      aria-label={color}
                      title={color}
                      aria-pressed={draft.color === color}
                      onClick={() => setDraft({ ...draft, color })}
                    >
                      {draft.color === color && <Check size={16} />}
                    </button>
                  ))}
                </fieldset>
                <button className="live-primary" type="submit">
                  {first ? 'Continue to Nodal' : 'Save profile'}
                </button>
              </>
            )}
            {panel === 'share' && (
              <>
                <FriendShare book={book} invite={inviteFriend} />
                <p>
                  Anyone with this link can edit and export{' '}
                  <strong>{activeCanvas?.document.title}</strong> while it’s open. Only your file is
                  saved. Share privately.
                </p>
                <button className="live-primary" type="submit">
                  <Link2 size={16} />
                  Create temporary link
                </button>
              </>
            )}
            {panel === 'join' && (
              <>
                <p>
                  Only join someone you trust. You’ll see each other’s names, cursors and edits. The
                  host saves the canvas. Remote media may load from the web.
                </p>
                <label>
                  Invite link
                  <input
                    value={invite}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="nodal://join/…"
                    onChange={(e) => setInvite(e.target.value)}
                  />
                </label>
                <button type="submit" className="live-primary" disabled={!invite.trim()}>
                  Join canvas <ArrowUpRight size={16} />
                </button>
              </>
            )}
            {panel === 'leave' && (
              <>
                <p>
                  {status?.waitingForAck || status?.phase !== 'live'
                    ? 'Some edits may not have reached the host. Export a copy before leaving to keep your work.'
                    : 'The host keeps the shared file. You can rejoin with the same link if the host is still sharing.'}
                </p>
                <div className="live-row">
                  <button type="button" className="live-secondary" onClick={close}>
                    Stay
                  </button>
                  <button type="button" className="live-secondary live-danger" onClick={stop}>
                    Leave canvas
                  </button>
                </div>
              </>
            )}
            {panel === 'session' && room?.project && book && (
              <>
                <p>
                  Each editor saves a local copy. Open this project together to edit live. Saved
                  changes sync when you reopen it with your friend online.
                </p>
                {book.contact(room.project.peer) && (
                  <Person
                    contact={book.contact(room.project.peer)!}
                    book={book}
                    detail={
                      status?.phase === 'live'
                        ? status.waitingForAck
                          ? 'Syncing…'
                          : 'Editing together'
                        : status?.phase === 'syncing'
                          ? 'Syncing…'
                          : book.connected(room.project.peer)
                            ? book.remote(room.project)
                              ? 'Project closed'
                              : 'Invite sent'
                            : 'Offline'
                    }
                  />
                )}
                {status?.error && <p role="alert">{status.error}</p>}
                {status?.phase === 'error' && !room.invalid && (
                  <button type="button" className="live-secondary" onClick={() => room.start()}>
                    Reconnect
                  </button>
                )}
                <button type="button" className="live-secondary" onClick={() => open('projects')}>
                  All shared projects
                </button>
                {ending ? (
                  <div className="friend-confirm">
                    Local files stay on both devices.
                    <button
                      className="friend-action danger"
                      type="button"
                      onClick={() => leaveProject(room.project!)}
                    >
                      Confirm stop
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="live-secondary live-danger"
                    onClick={() => setEnding(true)}
                  >
                    Stop sharing
                  </button>
                )}
              </>
            )}
            {panel === 'session' && room && !room.project && (
              <>
                {busy && (
                  <p className="live-row">
                    <Loader2 size={16} className="live-spin" />
                    {status?.phase === 'syncing'
                      ? 'Syncing the canvas…'
                      : 'Finding an encrypted connection…'}
                  </p>
                )}
                {status?.peer && (
                  <div className="live-person">
                    <Avatar profile={status.peer} />
                    <strong>{status.peer.name}</strong> · {room.host ? 'Editor' : 'Host'}
                  </div>
                )}
                {status?.error && <p role="alert">{status.error}</p>}
                {room.host && room.link && status?.phase !== 'error' && (
                  <>
                    <p>
                      One editor can join. Closing this board or stopping sharing expires the link.
                    </p>
                    <label>
                      Private invite
                      <input
                        ref={linkField}
                        onFocus={(e) => e.target.select()}
                        readOnly
                        value={room.link}
                      />
                    </label>
                    <button type="button" className="live-primary" onClick={copy}>
                      {copied ? <Check size={15} /> : <Copy size={15} />}
                      {copied ? 'Copied' : 'Copy link'}
                    </button>
                  </>
                )}
                {guest && status?.phase === 'offline' && (
                  <p>
                    Keep this window open and reconnect, or export your own copy before leaving.
                  </p>
                )}
                {!room.invalid && (status?.phase === 'error' || status?.phase === 'offline') && (
                  <button
                    type="button"
                    className="live-primary"
                    onClick={() => {
                      joining.current = !!guest;
                      room.start(guest ? room.link : '');
                    }}
                  >
                    {guest ? 'Reconnect' : 'Create a new link'}
                  </button>
                )}
                {guest && !room.guestCanvas && !busy && (
                  <button
                    type="button"
                    className="live-secondary"
                    onClick={() => {
                      stop();
                      setPanelNow('join');
                    }}
                  >
                    Use another link
                  </button>
                )}
                <button
                  type="button"
                  className="live-secondary live-danger"
                  onClick={() => (room.guestCanvas ? setPanelNow('leave') : stop())}
                >
                  {busy ? 'Cancel' : guest ? 'Leave session' : 'Stop sharing'}
                </button>
              </>
            )}
            {warning && <p role="alert">{warning}</p>}
            {panel !== 'profile' && panel !== 'leave' && (
              <small>Encrypted by iroh · Peers and relays can see your IP</small>
            )}
          </form>
        </dialog>
      )}
    </LiveContext.Provider>
  );
}
