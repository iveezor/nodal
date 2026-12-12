import { useRef, useState, type ReactNode } from 'react';
import {
  Check,
  Copy,
  FolderSync,
  UserPlus,
  Users,
  ChevronRight,
  Link2,
  UserMinus,
} from 'lucide-react';
import { isTauriRuntime } from '../lib/ipc';
import { useWorkspace } from '../state/workspaceStore';
import { Avatar, useLive } from './LiveSession';
import { friendLink, type Contact, type Project, type FriendBook } from './friends';
import './friends.css';

export function FriendsNav() {
  const live = useLive();
  if (!isTauriRuntime() || !live) return null;
  const book = live.book;
  const requests = book?.people.filter((p) => p.state === 'incoming').length ?? 0;
  const invites = book?.projects.filter((p) => !p.path).length ?? 0;
  const busy = book?.projects.some((p) => book.remote(p)?.open);
  return (
    <>
      <button type="button" className="nodal-nav-row" onClick={() => live.open('friends')}>
        <Users size={15} />
        <span>Friends</span>
        {requests > 0 && <span className="friends-count">{requests}</span>}
      </button>
      <button type="button" className="nodal-nav-row" onClick={() => live.open('projects')}>
        <FolderSync size={15} />
        <span>Shared projects</span>
        {invites > 0 ? (
          <span className="friends-count">{invites}</span>
        ) : busy ? (
          <span className="friends-online" aria-label="Friend editing" />
        ) : null}
      </button>
    </>
  );
}
export function Person({
  contact,
  book,
  children,
  detail,
}: {
  contact: Contact;
  book: FriendBook;
  children?: ReactNode;
  detail?: string;
}) {
  const online = book.connected(contact.peer);
  return (
    <div className="friend-row">
      <div className="friend-portrait">
        <Avatar profile={contact.profile ?? { name: '?', color: 'indigo' }} />
        {online && <span className="friends-online" />}
      </div>
      <div className="friend-name">
        <strong>{contact.profile?.name ?? 'New friend'}</strong>
        <span title={contact.peer}>
          {detail ?? (online ? 'Online' : 'Offline')} · {contact.peer.slice(0, 8)}
        </span>
      </div>
      {children}
    </div>
  );
}
export function FriendShare({
  book,
  invite,
}: {
  book?: FriendBook;
  invite: (peer: string) => Promise<void>;
}) {
  const live = useLive()!;
  const friends = book?.people.filter((p) => p.state === 'friend') ?? [];
  return (
    <>
      <div className="friends-caption">
        Shared project
        <button type="button" onClick={() => live.open('friends')}>
          <UserPlus size={14} /> {friends.length ? 'Manage' : 'Add a friend'}
        </button>
      </div>
      <p>
        Invite a friend you trust. You’ll both have a local file and can edit, delete and export its
        contents.
      </p>
      {book &&
        friends.map((p) => (
          <Person key={p.peer} contact={p} book={book}>
            <Action primary onClick={() => void invite(p.peer)}>
              Invite
            </Action>
          </Person>
        ))}
      <div className="friends-caption friends-rule">Temporary session</div>
    </>
  );
}
function Action({
  children,
  onClick,
  primary = false,
  danger = false,
  title,
}: {
  children: ReactNode;
  onClick: () => void;
  primary?: boolean;
  danger?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      className={'friend-action' + (primary ? ' primary' : '') + (danger ? ' danger' : '')}
    >
      {children}
    </button>
  );
}
export function FriendsPanel({
  tab,
  book,
  enable,
  code,
  setCode,
  invite,
  accept,
  leave,
  remove,
  warning,
}: {
  tab: 'friends' | 'projects';
  book?: FriendBook;
  enable: () => Promise<void>;
  code: string;
  setCode: (s: string) => void;
  invite: (peer: string) => Promise<void>;
  accept: (p: Project) => Promise<void>;
  leave: (p: Project) => void;
  remove: (p: Contact) => void;
  warning: (s: string) => void;
}) {
  const live = useLive()!;
  const { view, activeCanvas, openCanvasByPath, pushToast } = useWorkspace();
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const link = useRef<HTMLInputElement>(null);
  if (!book)
    return (
      <>
        <p>
          Connect with friends and invite them to canvases. Each device keeps its own files and
          friend list.
        </p>
        <p>
          Enabling Friends creates a local identity and connects to iroh when Nodal opens. Friends
          can see when you’re online and which projects you have open together. Peers and relays can
          see your IP address.
        </p>
        <button type="button" className="live-primary" onClick={() => void enable()}>
          <Users size={16} /> Enable Friends
        </button>
      </>
    );
  const requests = book.people.filter((p) => p.state === 'incoming');
  const contacts = book.people.filter((p) => p.state !== 'incoming');
  const projects = book.projects.filter((p) => p.path);
  const invitations = book.projects.filter((p) => !p.path);
  const copy = async () => {
    link.current?.select();
    try {
      await navigator.clipboard.writeText(friendLink(book.self));
      setCopied(true);
    } catch {
      if (document.execCommand('copy')) setCopied(true);
      else warning('Select and copy the friend link manually.');
    }
  };
  const send = () => {
    try {
      book.request(code);
      setCode('');
      warning('');
      pushToast({
        title: 'Friend request saved',
        description: 'Requests are delivered when both of you have Nodal open.',
      });
    } catch (e) {
      warning(String((e as Error).message));
    }
  };
  const projectRow = (p: Project) => {
    const person = book.contact(p.peer);
    const remote = book.remote(p);
    const current = activeCanvas?.path === p.path && view === 'canvas';
    const detail = !p.path
      ? 'Invitation'
      : current && remote?.open
        ? 'Working together'
        : remote?.open
          ? 'Editing now'
          : !book.connected(p.peer)
            ? 'Offline'
            : remote
              ? 'Online'
              : p.owner
                ? 'Invite sent'
                : 'Ready';
    return (
      <div key={p.id}>
        <div className="friend-row">
          <div className="friend-portrait">
            <Avatar profile={person?.profile ?? { name: '?', color: 'blue' }} />
            {remote?.open && <span className="friends-online" />}
          </div>
          <div className="friend-name">
            <strong title={p.title}>{p.title}</strong>
            <span>
              {person?.profile?.name} · {detail}
            </span>
          </div>
          {!p.path ? (
            <>
              <Action onClick={() => leave(p)}>Decline</Action>
              <button
                type="button"
                disabled={busy}
                className="friend-action primary"
                onClick={async () => {
                  setBusy(true);
                  try {
                    await accept(p);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Accept
              </button>
            </>
          ) : (
            <>
              <Action
                primary={!current}
                onClick={async () => {
                  if (!current) await openCanvasByPath(p.path!);
                  live.open(null);
                }}
              >
                {current ? 'Back' : remote?.open ? 'Join' : 'Open'}
              </Action>
              <Action
                onClick={() => setConfirm(confirm === p.id ? '' : p.id)}
                title={'Manage ' + p.title}
              >
                <ChevronRight size={15} />
              </Action>
            </>
          )}
        </div>
        {confirm === p.id && (
          <div className="friend-confirm">
            End sync for both people? Local files stay on each device.
            <Action danger onClick={() => leave(p)}>
              Stop sharing
            </Action>
          </div>
        )}
      </div>
    );
  };
  return (
    <>
      <div className="friends-tabs">
        <button type="button" aria-pressed={tab === 'friends'} onClick={() => live.open('friends')}>
          Friends {book.people.filter((p) => p.state === 'friend').length}
        </button>
        <button
          type="button"
          aria-pressed={tab === 'projects'}
          onClick={() => live.open('projects')}
        >
          Shared projects {projects.length + invitations.length}
        </button>
      </div>
      {book.paused && (
        <div className="friend-confirm">
          Friends and project sync are paused.
          <Action primary onClick={() => void book.start()}>
            Go online
          </Action>
        </div>
      )}
      {book.error && (
        <div className="friend-confirm">
          {book.error}
          <Action onClick={() => void book.start()}>Retry</Action>
        </div>
      )}
      {tab === 'friends' ? (
        <>
          {book.ready && (
            <div className="friend-confirm">
              Friends is online
              <Action
                onClick={() => void book.pause().catch(() => warning('Could not pause Friends.'))}
              >
                Pause sync
              </Action>
            </div>
          )}
          {requests.length > 0 && <div className="friends-caption">Friend requests</div>}
          {requests.map((p) => (
            <Person key={p.peer} contact={p} book={book} detail="Friend request">
              <Action onClick={() => remove(p)}>Decline</Action>
              <Action primary onClick={() => book.accept(p.peer)}>
                Accept
              </Action>
            </Person>
          ))}
          <label>
            Your friend link
            <div className="friends-input">
              <input
                ref={link}
                readOnly
                onFocus={(e) => e.target.select()}
                value={friendLink(book.self)}
              />
              <Action onClick={() => void copy()}>
                {copied ? <Check size={14} /> : <Copy size={14} />}
                {copied ? 'Copied' : 'Copy'}
              </Action>
            </div>
          </label>
          <label>
            Add a friend
            <div className="friends-input">
              <input
                autoComplete="off"
                spellCheck={false}
                placeholder="Paste a friend link or code"
                value={code}
                onChange={(e) => {
                  warning('');
                  setCode(e.target.value);
                }}
              />
              <button
                className="friend-action primary"
                type="submit"
                disabled={!code.trim()}
                onClick={(e) => {
                  e.preventDefault();
                  send();
                }}
              >
                <UserPlus size={14} />
                Add
              </button>
            </div>
          </label>
          <p>Share your link privately. Requests arrive when both apps are open.</p>
          {contacts.length > 0 && <div className="friends-caption">Your friends</div>}
          {contacts.map((p) => (
            <div key={p.peer}>
              <Person
                book={book}
                contact={p}
                detail={p.state === 'requested' ? 'Request sent' : undefined}
              >
                {p.state === 'friend' && view === 'canvas' && !live.room && (
                  <Action primary onClick={() => void invite(p.peer)}>
                    Invite
                  </Action>
                )}
                <Action
                  title={p.state === 'requested' ? 'Cancel request' : 'Remove friend'}
                  onClick={() => setConfirm(confirm === p.peer ? '' : p.peer)}
                >
                  {p.state === 'requested' ? 'Cancel' : <UserMinus size={14} />}
                </Action>
              </Person>
              {confirm === p.peer && (
                <div className="friend-confirm">
                  {p.state === 'requested'
                    ? 'Cancel this request?'
                    : 'Remove this friend and stop syncing your projects together?'}
                  <Action danger onClick={() => remove(p)}>
                    Confirm
                  </Action>
                </div>
              )}
            </div>
          ))}
          {view === 'canvas' && !live.room && contacts.some((p) => p.state === 'friend') && (
            <p className="friends-help">
              Invite shares <strong>{activeCanvas?.document.title}</strong>. Both people can edit,
              delete and export its contents.
            </p>
          )}
        </>
      ) : (
        <>
          {invitations.length > 0 && (
            <>
              <div className="friends-caption">Invitations</div>
              <p>
                Accept to save a copy in your workspace. Both apps need to be online for the first
                sync. Only accept trusted projects. Web media may load and connected AI tools can
                read the file.
              </p>
              {invitations.map(projectRow)}
            </>
          )}
          {projects.length > 0 && (
            <>
              <div className="friends-caption">Your projects</div>
              {projects.map(projectRow)}
              <p className="friends-help">
                Open your copy anytime. When both editors have the project open, Nodal merges
                changes automatically.
              </p>
            </>
          )}
          {!book.projects.length && (
            <div className="friends-empty">
              <FolderSync size={26} />
              <strong>No shared projects yet</strong>
              <p>
                Open a canvas and choose Share to invite a friend. Accepted projects will appear
                here.
              </p>
              {view === 'canvas' && !live.room && (
                <Action primary onClick={() => live.open('share')}>
                  <Link2 size={14} />
                  Share this canvas
                </Action>
              )}
            </div>
          )}
        </>
      )}
    </>
  );
}
