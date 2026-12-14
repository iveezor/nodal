import { Channel, invoke } from '@tauri-apps/api/core';
import { z } from 'zod';
import { profileSchema, type Profile } from './schema';
import { encode, decode, CHUNK, MAX_SYNC, Transfer, type Notice, type Wire } from './room';
import { SharedBoard } from './board';
import { loadCheckpoint, forgetProject } from './projectStore';

const KEY = 'nodal.friends.v1';
export const PREFIX = 'nodal://friend/v1/';
const peerId = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().uuid();
const label = z.string().min(1).max(200);
const contact = z.object({
  peer: peerId,
  profile: profileSchema.optional(),
  state: z.enum(['requested', 'incoming', 'friend', 'removed']),
});
const project = z.object({
  peer: peerId,
  id,
  title: label,
  owner: z.boolean(),
  path: z.string().optional(),
  docId: z.string().optional(),
  removed: z.boolean().optional(),
});
const directory = z.object({
  self: peerId,
  paused: z.boolean().optional(),
  people: z.array(contact),
  projects: z.array(project),
});
const summary = z.object({
  id,
  title: label,
  owner: z.boolean(),
  removed: z.boolean(),
  open: id.optional(),
});
const packet = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('request'), profile: profileSchema }),
  z.object({ kind: z.literal('removed') }),
  z.object({
    kind: z.literal('friends'),
    profile: profileSchema,
    projects: z.array(summary).max(128),
  }),
  z.object({
    kind: z.literal('pull'),
    id,
    from: id,
    request: id,
    vector: z.string().max(100000),
    paced: z.boolean().optional(),
  }),
  z.object({ kind: z.literal('next'), request: id }),
  z.object({
    kind: z.literal('snapshot'),
    paced: z.literal(true).optional(),
    id,
    to: id,
    request: id,
    part: z.string().max(131072),
    last: z.boolean(),
  }),
  z.object({ kind: z.literal('sync'), id, from: id, to: id, data: z.string().max(155000) }),
]);
export type Contact = z.infer<typeof contact>;
export type Project = z.infer<typeof project>;
type Directory = z.infer<typeof directory>;
type Packet = z.infer<typeof packet>;
type Summary = z.infer<typeof summary>;
export type FriendEvent = {
  peer: string;
  link: string;
  kind: 'up' | 'down' | 'message';
  data: string;
};
export interface Transport {
  start: (event: (value: FriendEvent) => void) => Promise<void>;
  stop: () => Promise<void>;
  connect: (peer: string) => Promise<void>;
  send: (peer: string, link: string, data: string) => Promise<void>;
  disconnect: (peer: string, link: string) => Promise<void>;
}
const native: Transport = {
  start: (onmessage) => invoke('friends_start', { events: new Channel<FriendEvent>(onmessage) }),
  stop: () => invoke('friends_stop'),
  connect: (peer) => invoke('friend_connect', { peer }),
  send: (peer, link, data) => invoke('friend_send', { peer, link, data }),
  disconnect: (peer, link) => invoke('friend_disconnect', { peer, link }),
};
type Online = {
  link: string;
  serving?: { request: string; project: string; token: string };
  resume?: () => void;
  queue: Promise<void>;
  projects?: Summary[];
};
type Active = {
  project: Project;
  board: SharedBoard;
  pull?: { link: string; request: string; incoming?: Transfer };
  token: string;
  remote?: string;
  notice: (n: Notice) => void;
};
export type Binding = { path: string; docId: string };
export const friendLink = (self: string) => PREFIX + self;
export function parseFriendCode(input: string) {
  return peerId.safeParse(
    input
      .trim()
      .replace(/^nodal:\/\/friend\/v1\//i, '')
      .replace(/\/$/, '')
      .toLowerCase(),
  ).data;
}
// The same invite may come from a file system with different name rules.
// Keep enough space for .nodal and the collision suffix on every desktop OS.
export function projectFileName(title: string) {
  const cleaned = Array.from(title.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, '_').trim())
    .slice(0, 56)
    .join('')
    .replace(/^[. ]+|[. ]+$/g, '');
  if (!cleaned) return 'Shared canvas';
  return /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/i.test(cleaned)
    ? '_' + cleaned
    : cleaned;
}
export function hasFriendsSetup() {
  try {
    return !!localStorage.getItem(KEY);
  } catch {
    return false;
  }
}

// Contact IDs are derived from the authenticated transport, never from JSON.
// The only state sent before mutual acceptance is a display name and color.
export class FriendBook {
  private directory: Directory;
  private online = new Map<string, Online>();
  private dialing = new Set<string>();
  private listeners = new Set<() => void>();
  private revision = 0;
  private active?: Active;
  private timer?: number;
  private retry?: number;
  private disposed = false;
  private starting = false;
  get paused() {
    return !!this.directory.paused;
  }
  error = '';
  ready = false;
  constructor(
    readonly self: string,
    private profile: Profile,
    private inform: (message: string) => void,
    private transport: Transport = native,
    private storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
    private load = loadCheckpoint,
  ) {
    peerId.parse(self);
    const saved = storage.getItem(KEY);
    this.directory = saved
      ? directory.parse(JSON.parse(saved))
      : { self, people: [], projects: [] };
    if (this.directory.self !== self)
      throw Error(
        'Your device identity has changed. Your files are still local. Restore your original app data to reconnect.',
      );
    storage.setItem(KEY, JSON.stringify(this.directory));
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  getRevision = () => this.revision;
  private notify() {
    this.revision++;
    this.listeners.forEach((fn) => fn());
  }
  get people() {
    return this.directory.people.filter((p) => p.state !== 'removed');
  }
  get projects() {
    return this.directory.projects.filter((p) => !p.removed);
  }
  get pending() {
    return (
      this.people.filter((p) => p.state === 'incoming').length +
      this.projects.filter((p) => !p.path).length
    );
  }
  contact(peer: string) {
    return this.directory.people.find((p) => p.peer === peer);
  }
  connected(peer: string) {
    return !!this.online.get(peer)?.projects;
  }
  remote(p: Project) {
    return this.online.get(p.peer)?.projects?.find((q) => q.id === p.id && !q.removed);
  }
  match(path?: string, docId?: string) {
    return path && docId
      ? this.projects.find((p) => p.path === path && p.docId === docId)
      : undefined;
  }
  private commit(people: Contact[], projects: Project[]) {
    const expired = this.projects.filter(
      (p) => p.path && !projects.some((q) => q.id === p.id && !q.removed),
    );
    const next = { ...this.directory, people, projects };
    this.storage.setItem(KEY, JSON.stringify(next));
    this.directory = next;
    for (const old of expired) void forgetProject(old.id).catch(() => {});
    this.notify();
  }
  private put(person: Contact, projects = this.directory.projects) {
    this.commit([...this.directory.people.filter((p) => p.peer !== person.peer), person], projects);
  }
  async pause() {
    if (!this.ready) return;
    const next = { ...this.directory, paused: true };
    this.storage.setItem(KEY, JSON.stringify(next));
    this.directory = next;
    this.ready = false;
    window.clearInterval(this.timer);
    window.clearTimeout(this.retry);
    for (const connection of this.online.values()) connection.resume?.();
    this.online.clear();
    this.refresh();
    this.notify();
    await this.transport.stop().catch(() => {});
  }
  async start() {
    if (this.ready || this.starting || this.disposed) return;
    this.starting = true;
    try {
      const next = { ...this.directory, paused: false };
      this.storage.setItem(KEY, JSON.stringify(next));
      this.directory = next;
      await this.transport.start((event) => {
        if (!this.disposed && !this.paused) this.receive(event);
      });
      if (this.disposed) return;
      this.ready = true;
      this.error = '';
      this.notify();
      this.dial();
      this.timer = window.setInterval(() => this.dial(), 9500);
    } catch {
      this.error = 'Friends is offline. Check your connection and retry.';
      this.notify();
    } finally {
      this.starting = false;
    }
  }
  close() {
    this.disposed = true;
    window.clearInterval(this.timer);
    window.clearTimeout(this.retry);
    for (const connection of this.online.values()) connection.resume?.();
    void this.transport.stop().catch(() => {});
  }
  private dial(only?: string) {
    if (!this.ready || this.disposed || this.paused) return;
    for (const p of this.people) {
      if (only && only !== p.peer) continue;
      if (p.state === 'incoming' || this.online.has(p.peer) || this.dialing.has(p.peer)) continue;
      // Requests always dial. With accepted contacts either side may have just restarted.
      this.dialing.add(p.peer);
      void this.transport
        .connect(p.peer)
        .catch(() => {})
        .finally(() => this.dialing.delete(p.peer));
    }
  }
  request(code: string) {
    const peer = parseFriendCode(code);
    if (!peer) throw Error('Paste a complete Nodal friend link or friend code.');
    if (peer === this.self) throw Error('That’s your own friend link.');
    const old = this.contact(peer);
    if (old?.state === 'friend') throw Error('You’re already friends.');
    if (old?.state === 'requested') throw Error('You’ve already sent a request.');
    if (old?.state === 'incoming') {
      this.accept(peer);
      return;
    }
    if (this.people.length >= 48) throw Error('Your friends list is full.');
    this.put({ peer, state: 'requested' });
    this.announce(peer);
    this.dial();
  }
  accept(peer: string) {
    const p = this.contact(peer);
    if (p?.state !== 'incoming') return;
    this.put({ ...p, state: 'friend' });
    this.announce(peer);
    this.dial();
  }
  remove(peer: string) {
    this.put(
      { peer, state: 'removed' },
      this.directory.projects.filter((p) => p.peer !== peer),
    );
    this.announce(peer);
    this.refresh();
  }
  updateProfile(profile: Profile) {
    this.profile = profile;
    for (const peer of this.online.keys()) this.announce(peer);
  }
  invite(peer: string, title: string, binding: Binding, projectId: string) {
    if (this.contact(peer)?.state !== 'friend') throw Error('Choose an accepted friend.');
    if (this.projects.some((p) => p.path === binding.path))
      throw Error('This canvas is already shared.');
    if (this.directory.projects.filter((p) => p.peer === peer).length >= 128)
      throw Error('Project limit reached.');
    const p = project.parse({
      peer,
      id: projectId,
      owner: true,
      title: title.trim().slice(0, 200) || 'Shared canvas',
      ...binding,
    });
    this.commit(this.directory.people, [...this.directory.projects, p]);
    this.announce(peer);
  }
  join(projectId: string, binding: Binding) {
    const p = this.projects.find((x) => x.id === projectId && !x.path);
    if (!p || this.contact(p.peer)?.state !== 'friend')
      throw Error('This invite is no longer available.');
    this.commit(
      this.directory.people,
      this.directory.projects.map((x) => (x.id === projectId ? { ...x, ...binding } : x)),
    );
    this.announce(p.peer);
  }
  leave(projectId: string) {
    const p = this.projects.find((x) => x.id === projectId);
    if (!p) return;
    this.commit(
      this.directory.people,
      this.directory.projects.map((x) =>
        x.id === projectId
          ? { id: x.id, peer: x.peer, title: x.title, owner: x.owner, removed: true }
          : x,
      ),
    );
    this.announce(p.peer);
    this.refresh();
  }
  // Paths are local data. Only explicit in-app moves may rebind a project.
  relocate(from: string, to: string | null) {
    const prefix = from.replaceAll('\\', '/') + '/';
    const matches = (path?: string) =>
      path === from || path?.replaceAll('\\', '/').startsWith(prefix);
    if (!to) {
      for (const p of this.projects) if (matches(p.path)) this.leave(p.id);
    } else if (this.projects.some((p) => matches(p.path))) {
      this.commit(
        this.directory.people,
        this.directory.projects.map((p) =>
          p.path && matches(p.path) ? { ...p, path: to + p.path.slice(from.length) } : p,
        ),
      );
    }
  }
  private send(peer: string, msg: Packet) {
    const online = this.online.get(peer);
    if (!online) return Promise.resolve();
    online.queue = online.queue
      .then(async () => {
        if (this.online.get(peer) === online) {
          if (msg.kind !== 'removed' && this.contact(peer)?.state === 'removed') return;
          if (
            msg.kind === 'sync' &&
            (this.active?.token !== msg.from || this.active.remote !== msg.to)
          )
            return;
          await this.transport.send(peer, online.link, JSON.stringify(msg));
        }
      })
      .catch(() => this.drop(peer, online.link));
    return online.queue;
  }
  private announce(peer: string) {
    const person = this.contact(peer);
    if (!person || person.state === 'incoming') return;
    if (person.state === 'removed') {
      const online = this.online.get(peer);
      // Let the peer close after reading the removal. An immediate QUIC close
      // can discard a final queued frame before it arrives.
      if (online)
        void this.send(peer, { kind: 'removed' }).then(() => {
          window.setTimeout(() => {
            if (this.contact(peer)?.state === 'removed') this.drop(peer, online.link);
          }, 3000);
        });
    } else if (person.state === 'requested')
      void this.send(peer, { kind: 'request', profile: this.profile });
    else
      void this.send(peer, {
        kind: 'friends',
        profile: this.profile,
        projects: this.directory.projects
          .filter((p) => p.peer === peer && (p.owner || p.path || p.removed))
          .map((p) => ({
            id: p.id,
            title: p.title,
            owner: p.owner,
            removed: !!p.removed,
            open: this.active?.project.id === p.id ? this.active.token : undefined,
          })),
      });
  }
  private drop(peer: string, link: string) {
    if (this.online.get(peer)?.link !== link) return;
    this.online.get(peer)?.resume?.();
    this.online.delete(peer);
    if (this.active?.project.peer === peer && this.contact(peer)?.state === 'friend') {
      window.clearTimeout(this.retry);
      this.retry = window.setTimeout(() => {
        if (this.active?.project.peer === peer) this.dial(peer);
      }, 800);
    }
    this.refresh();
    this.notify();
    void this.transport.disconnect(peer, link).catch(() => {});
  }
  private receive(e: FriendEvent) {
    const { peer, link } = e;
    if (!peerId.safeParse(peer).success || peer === this.self) return;
    if (e.kind === 'up') {
      this.online.get(peer)?.resume?.();
      this.online.set(peer, { link, queue: Promise.resolve() });
      this.refresh();
      this.announce(peer);
      return;
    }
    const connection = this.online.get(peer);
    if (connection?.link !== link) return;
    if (e.kind === 'down') {
      this.drop(peer, link);
      return;
    }
    try {
      const msg = packet.parse(JSON.parse(e.data));
      const person = this.contact(peer);
      if (msg.kind === 'removed') {
        if (person && person.state !== 'removed') {
          this.commit(
            this.directory.people.filter((p) => p.peer !== peer),
            this.directory.projects.filter((p) => p.peer !== peer),
          );
          this.inform('A friend disconnected. Your local canvases are still available.');
        }
        this.drop(peer, link);
        return;
      }
      if (person?.state === 'removed') {
        this.announce(peer);
        return;
      }
      if (msg.kind === 'request') {
        if (person?.state === 'friend') {
          this.announce(peer);
          return;
        }
        if (!person && this.people.length >= 48) {
          this.drop(peer, link);
          return;
        }
        const state = person?.state === 'requested' ? 'friend' : 'incoming';
        this.put({ peer, profile: msg.profile, state });
        if (!person) this.inform(msg.profile.name + ' sent you a friend request.');
        if (state === 'friend') this.announce(peer);
        return;
      }
      if (msg.kind === 'pull') {
        const local = this.projects.find((p) => p.peer === peer && p.id === msg.id && p.path);
        if (
          person?.state === 'friend' &&
          local &&
          this.remote(local)?.open === msg.from &&
          this.active?.project.id !== local.id &&
          this.remote(local)?.owner !== local.owner
        ) {
          void this.serve(connection, local, msg);
        }
        return;
      }
      if (msg.kind === 'next') {
        if (person?.state === 'friend' && connection.serving?.request === msg.request)
          connection.resume?.();
        return;
      }
      if (msg.kind === 'snapshot') {
        const a = this.active;
        if (
          person?.state !== 'friend' ||
          !a ||
          a.project.peer !== peer ||
          a.project.id !== msg.id ||
          a.remote ||
          a.token !== msg.to ||
          a.pull?.link !== link ||
          a.pull.request !== msg.request ||
          !a.pull.incoming ||
          !this.projects.some((p) => p.id === a.project.id)
        )
          return;
        const bytes = a.pull.incoming.append(msg.part, msg.last);
        if (!bytes && msg.paced) void this.send(peer, { kind: 'next', request: msg.request });
        if (bytes) {
          a.pull.incoming = undefined;
          try {
            a.board.receive(bytes);
          } catch {
            a.notice({
              kind: 'error',
              data: 'Could not verify the saved project. Close and reopen this file.',
            });
          }
        }
        return;
      }
      if (msg.kind === 'sync') {
        const active = this.active;
        if (
          person?.state === 'friend' &&
          active?.project.peer === peer &&
          active.project.id === msg.id &&
          active.token === msg.to &&
          active.remote === msg.from
        )
          active.notice({ kind: 'message', data: msg.data });
        return;
      }
      if (person?.state !== 'friend' && person?.state !== 'requested') {
        this.drop(peer, link);
        return;
      }
      const first = person.state === 'requested';
      let projects = this.directory.projects.slice();
      for (const remote of msg.projects) {
        const found = projects.find((p) => p.id === remote.id);
        if (found && found.peer !== peer) continue;
        if (remote.removed) {
          if (found && !found.removed) {
            projects = projects.map((p) =>
              p.id === remote.id ? { ...p, removed: true, path: undefined, docId: undefined } : p,
            );
            this.inform(msg.profile.name + ' ended sharing for ' + found.title + '.');
          }
        } else if (!found && remote.owner && projects.filter((p) => p.peer === peer).length < 128) {
          projects.push({ id: remote.id, peer, title: remote.title, owner: false });
          this.inform(msg.profile.name + ' invited you to ' + remote.title + '.');
        }
      }
      connection.projects = msg.projects;
      const serving = connection.serving;
      if (
        serving &&
        !msg.projects.some((p) => p.id === serving.project && p.open === serving.token)
      )
        connection.resume?.();
      this.put({ peer, state: 'friend', profile: msg.profile }, projects);
      if (first) {
        this.inform(msg.profile.name + ' accepted your friend request.');
        this.announce(peer);
      }
      this.refresh();
    } catch {
      this.drop(peer, link);
    }
  }
  // If only one editor has the project open, let them fetch saved changes.
  // Never open, overwrite or even read a workspace path on a peer's request.
  private async serve(connection: Online, p: Project, msg: Extract<Packet, { kind: 'pull' }>) {
    connection.resume?.();
    const serving = { request: msg.request, project: p.id, token: msg.from };
    connection.serving = serving;
    const board = new SharedBoard();
    try {
      const bytes = await this.load(p.id);
      board.receive(bytes);
      const update = board.diff(decode(msg.vector));
      if (update.byteLength > MAX_SYNC) throw Error();
      for (let i = 0; i < update.length; i += CHUNK) {
        if (
          this.disposed ||
          this.paused ||
          this.online.get(p.peer) !== connection ||
          connection.serving !== serving ||
          this.remote(p)?.open !== msg.from ||
          this.active?.project.id === p.id ||
          !this.projects.some((x) => x.id === p.id && x.peer === p.peer)
        )
          return;
        // Stop a background snapshot from filling the native send buffer
        // just as the other editor opens this project for a live session.
        const last = i + CHUNK >= update.length;
        const more =
          msg.paced && !last
            ? new Promise<boolean>((resolve) => {
                const finish = (ok: boolean) => {
                  window.clearTimeout(timer);
                  connection.resume = undefined;
                  resolve(ok);
                };
                const timer = window.setTimeout(() => finish(false), 45000);
                connection.resume = () => finish(true);
              })
            : undefined;
        await this.send(p.peer, {
          kind: 'snapshot',
          paced: more ? true : undefined,
          id: p.id,
          to: msg.from,
          request: msg.request,
          part: encode(update.subarray(i, i + CHUNK)),
          last,
        });
        if (more && !(await more)) return;
      }
    } catch {
      this.inform('Could not share saved changes for ' + p.title + '. Open it together to retry.');
    } finally {
      if (connection.serving === serving) {
        connection.resume?.();
        connection.serving = undefined;
      }
      board.destroy();
    }
  }
  private refresh() {
    const a = this.active;
    if (!a) return;
    const remote = this.remote(a.project);
    const connection = this.online.get(a.project.peer);
    const accepted =
      connection &&
      remote &&
      remote.owner !== a.project.owner &&
      this.projects.some((p) => p.id === a.project.id);
    const next = accepted ? remote?.open : undefined;
    if (!accepted || next) a.pull = undefined;
    else if (connection && a.pull?.link !== connection.link) {
      const request = crypto.randomUUID();
      a.pull = { link: connection.link, request, incoming: new Transfer() };
      void this.send(a.project.peer, {
        kind: 'pull',
        id: a.project.id,
        from: a.token,
        request,
        vector: encode(a.board.vector()),
        paced: true,
      });
    }
    if (a.remote === next) return;
    if (a.remote) a.notice({ kind: 'disconnected', data: '' });
    a.remote = next;
    if (next) a.notice({ kind: 'connected', data: next });
  }
  wire(p: Project, board: SharedBoard): Wire {
    const token = crypto.randomUUID();
    return {
      start: async (notice) => {
        this.active = { project: p, token, notice, board };
        notice({ kind: 'invite', data: '' });
        const connection = this.online.get(p.peer);
        if (connection?.serving?.project === p.id) connection.resume?.();
        this.announce(p.peer);
        this.dial(p.peer);
        this.refresh();
      },
      send: async (remote, data) => {
        if (this.active?.token !== token || this.active.remote !== remote) return;
        await this.send(p.peer, { kind: 'sync', id: p.id, from: token, to: remote, data });
      },
      stop: () => {
        if (this.active?.token !== token) return;
        this.active = undefined;
        this.announce(p.peer);
      },
    };
  }
}
