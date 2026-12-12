//! One ephemeral, authenticated QUIC connection per shared board. Only the webview
//! knows the board contents. The network layer has no workspace or MCP access.
pub mod friends;
use iroh::{
    defaults::prod::default_relay_map,
    endpoint::{presets, Connection, RecvStream, SendStream},
    Endpoint, EndpointAddr, EndpointId, RelayMode,
};
use serde::Serialize;
use std::{sync::Mutex, time::Duration};
use tauri::{ipc::Channel, State};
use tokio::{
    sync::{mpsc, oneshot},
    time::timeout,
};
use uuid::Uuid;

const ALPN: &[u8] = b"nodal/canvas/1";
const PREFIX: &str = "nodal://join/v1/";
const BAD_LINK: &str = "This invite is invalid. Ask for a new Nodal link.";
const TIMEOUT: &str =
    "Could not reach this canvas. Check the link and make sure the host is sharing.";
const MAX_FRAME: usize = 160 * 1024;
type Result<T> = std::result::Result<T, &'static str>;
type Wire = (Connection, SendStream, RecvStream);

struct Ticket {
    addr: EndpointAddr,
    token: Uuid,
}
impl Ticket {
    fn parse(link: &str) -> Result<Self> {
        if link.len() > 240 {
            return Err(BAD_LINK);
        }
        let link = link.strip_prefix(PREFIX).ok_or(BAD_LINK)?;
        let (host, token) = link.split_once('#').ok_or(BAD_LINK)?;
        let (id, relay) = host.split_once('/').ok_or(BAD_LINK)?;
        let id: EndpointId = id.parse().map_err(|_| BAD_LINK)?;
        let url = default_relay_map()
            .urls::<Vec<_>>()
            .into_iter()
            .find(|url| {
                url.host_str()
                    .is_some_and(|name| name.trim_end_matches('.') == relay)
            })
            .ok_or(BAD_LINK)?;
        let token = Uuid::parse_str(token).map_err(|_| BAD_LINK)?;
        if token.get_version_num() != 4 {
            return Err(BAD_LINK);
        }
        Ok(Self {
            addr: EndpointAddr::new(id).with_relay_url(url),
            token,
        })
    }
    fn link(&self) -> Result<String> {
        let relay = self
            .addr
            .relay_urls()
            .next()
            .and_then(|r| r.host_str())
            .ok_or("Could not connect to an internet relay. Please try again.")?
            .trim_end_matches('.');
        Ok(format!(
            "{PREFIX}{}/{relay}#{}",
            self.addr.id,
            self.token.simple()
        ))
    }
}

async fn endpoint() -> Result<Endpoint> {
    // Explicit relays with no public DNS endpoint publishing or persistent device key.
    Endpoint::builder(presets::Minimal)
        .relay_mode(RelayMode::Default)
        .alpns(vec![ALPN.to_vec()])
        .bind()
        .await
        .map_err(|_| "Could not start the collaboration connection.")
}

async fn join(ep: &Endpoint, ticket: Ticket) -> Result<Wire> {
    let conn = ep.connect(ticket.addr, ALPN).await.map_err(|_| TIMEOUT)?;
    let (mut tx, mut rx) = conn.open_bi().await.map_err(|_| TIMEOUT)?;
    tx.write_all(ticket.token.as_bytes())
        .await
        .map_err(|_| TIMEOUT)?;
    let mut reply = [0u8; 1];
    rx.read_exact(&mut reply).await.map_err(|_| TIMEOUT)?;
    if reply != [1] {
        return Err("This invite is expired or already in use.");
    }
    Ok((conn, tx, rx))
}

async fn authorize(conn: Connection, token: Uuid) -> Result<Wire> {
    let (mut tx, mut rx) = conn.accept_bi().await.map_err(|_| TIMEOUT)?;
    let mut buf = [0u8; 16];
    rx.read_exact(&mut buf).await.map_err(|_| TIMEOUT)?;
    if buf != *token.as_bytes() {
        conn.close(1u32.into(), b"Invite expired");
        return Err(BAD_LINK);
    }
    tx.write_all(&[1]).await.map_err(|_| TIMEOUT)?;
    Ok((conn, tx, rx))
}

async fn receive(rx: &mut RecvStream) -> Result<String> {
    let mut header = [0u8; 4];
    rx.read_exact(&mut header).await.map_err(|_| TIMEOUT)?;
    let len = u32::from_be_bytes(header) as usize;
    if !(1..=MAX_FRAME).contains(&len) {
        return Err("Bad packet size.");
    }
    let mut data = vec![0; len];
    rx.read_exact(&mut data).await.map_err(|_| TIMEOUT)?;
    String::from_utf8(data).map_err(|_| "Invalid data.")
}

async fn send(tx: &mut SendStream, msg: &str) -> Result<()> {
    if !(1..=MAX_FRAME).contains(&msg.len()) {
        return Err("Bad packet size.");
    }
    tx.write_all(&(msg.len() as u32).to_be_bytes())
        .await
        .map_err(|_| TIMEOUT)?;
    tx.write_all(msg.as_bytes()).await.map_err(|_| TIMEOUT)
}

#[derive(Serialize, Clone)]
pub struct Notice {
    kind: &'static str,
    data: String,
}
type Outbound = (String, String);
struct Room {
    id: String,
    tx: mpsc::Sender<Outbound>,
    cancel: oneshot::Sender<()>,
    finished: oneshot::Receiver<()>,
}
#[derive(Default)]
pub struct Live(Mutex<Option<Room>>);

struct Session {
    events: Channel<Notice>,
    out: mpsc::Receiver<Outbound>,
}
impl Session {
    fn emit(&self, kind: &'static str, data: String) -> Result<()> {
        self.events
            .send(Notice { kind, data })
            .map_err(|_| "Canvas closed.")
    }
    async fn exchange(&mut self, (conn, mut tx, mut rx): Wire) {
        // Never replay queued frames for a previous peer on a new connection.
        let peer = Uuid::new_v4().to_string();
        if self.emit("connected", peer.clone()).is_err() {
            return;
        }
        let reader = async {
            // Keep a crashed or sleeping client from holding the single editor slot.
            while let Ok(Ok(data)) = timeout(Duration::from_secs(14), receive(&mut rx)).await {
                if data == "." {
                    continue;
                }
                if self
                    .events
                    .send(Notice {
                        kind: "message",
                        data,
                    })
                    .is_err()
                {
                    break;
                }
            }
        };
        let writer = async {
            loop {
                match timeout(Duration::from_secs(4), self.out.recv()).await {
                    Ok(None) => break,
                    Ok(Some((dest, data))) if dest == peer => {
                        if send(&mut tx, &data).await.is_err() {
                            break;
                        }
                    }
                    Ok(Some(_)) => continue,
                    Err(_) => {
                        if send(&mut tx, ".").await.is_err() {
                            break;
                        }
                    }
                }
            }
        };
        tokio::select! { _ = reader => {}, _ = writer => {}, _ = conn.closed() => {} }
        conn.close(0u32.into(), b"Session ended");
    }
    async fn run(&mut self, ep: &Endpoint, invite: Option<Ticket>) -> Result<()> {
        if let Some(ticket) = invite {
            let wire = timeout(Duration::from_secs(18), join(ep, ticket))
                .await
                .map_err(|_| TIMEOUT)??;
            self.exchange(wire).await;
            self.emit("disconnected", String::new())?;
            return Ok(());
        }
        timeout(Duration::from_secs(18), ep.online())
            .await
            .map_err(|_| "Internet relay unavailable. Check your connection and retry.")?;
        let ticket = Ticket {
            addr: ep.addr(),
            token: Uuid::new_v4(),
        };
        self.emit("invite", ticket.link()?)?;
        loop {
            let incoming = ep.accept().await.ok_or(TIMEOUT)?;
            let auth = async {
                let conn = incoming.await.map_err(|_| TIMEOUT)?;
                authorize(conn, ticket.token).await
            };
            let Ok(Ok(wire)) = timeout(Duration::from_secs(6), auth).await else {
                continue;
            };
            self.exchange(wire).await;
            self.emit("disconnected", String::new())?;
        }
    }
}

#[tauri::command]
pub fn live_start(
    state: State<'_, Live>,
    id: String,
    invite: Option<String>,
    events: Channel<Notice>,
) -> Result<()> {
    let ticket = invite.as_deref().map(Ticket::parse).transpose()?;
    let (tx, out) = mpsc::channel(16);
    let (cancel, stop) = oneshot::channel();
    let (done, finished) = oneshot::channel();
    *state.0.lock().map_err(|_| TIMEOUT)? = Some(Room {
        id,
        tx,
        cancel,
        finished,
    });
    tauri::async_runtime::spawn(async move {
        let mut session = Session { events, out };
        let Ok(ep) = endpoint().await else {
            let _ = session.emit(
                "error",
                "Could not start the collaboration connection.".into(),
            );
            return;
        };
        tokio::select! {
            _ = stop => {},
            result = session.run(&ep,ticket) => {
                if let Err(message) = result { let _=session.emit("error",message.into()); }
            }
        }
        ep.close().await;
        let _ = done.send(());
    });
    Ok(())
}

#[tauri::command]
pub async fn live_send(
    state: State<'_, Live>,
    id: String,
    peer: String,
    data: String,
) -> Result<()> {
    if data.len() > MAX_FRAME {
        return Err("Message is too large.");
    }
    let tx = state
        .0
        .lock()
        .map_err(|_| TIMEOUT)?
        .as_ref()
        .filter(|r| r.id == id)
        .map(|r| r.tx.clone())
        .ok_or(TIMEOUT)?;
    tx.send((peer, data)).await.map_err(|_| TIMEOUT)
}

#[tauri::command]
pub async fn live_stop(state: State<'_, Live>, id: String) -> Result<()> {
    let current = state.0.lock().ok().and_then(|mut slot| {
        if slot.as_ref().is_some_and(|r| r.id == id) {
            slot.take()
        } else {
            None
        }
    });
    if let Some(room) = current {
        let _ = room.cancel.send(());
        // Give the transport time to send its close frame before the OS exits.
        let _ = timeout(Duration::from_millis(850), room.finished).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    async fn roundtrip(relay: bool, wrong_key: bool) {
        let local = || {
            Endpoint::builder(presets::Minimal)
                .alpns(vec![ALPN.to_vec()])
                .bind()
        };
        let (host, guest) = if relay {
            (endpoint().await.unwrap(), endpoint().await.unwrap())
        } else {
            (local().await.unwrap(), local().await.unwrap())
        };
        let token = Uuid::new_v4();
        let ticket = if relay {
            host.online().await;
            let link = Ticket {
                addr: host.addr(),
                token,
            }
            .link()
            .unwrap();
            Ticket::parse(&link).unwrap()
        } else {
            Ticket {
                addr: host.addr(),
                token: if wrong_key { Uuid::new_v4() } else { token },
            }
        };
        let listen = async {
            let conn = host.accept().await.unwrap().await.unwrap();
            authorize(conn, token).await
        };
        let (server, client) = tokio::join!(listen, join(&guest, ticket));
        if wrong_key {
            assert!(server.is_err() && client.is_err());
            return;
        }
        let (_s, mut sw, mut sr) = server.unwrap();
        let (_c, mut cw, mut cr) = client.unwrap();
        let data = "a".repeat(112 * 1024);
        let (a, b) = tokio::join!(send(&mut sw, &data), receive(&mut cr));
        a.unwrap();
        assert_eq!(b.unwrap(), data);
        send(&mut cw, "hello שלום").await.unwrap();
        assert_eq!(receive(&mut sr).await.unwrap(), "hello שלום");
        assert!(send(&mut cw, &"x".repeat(MAX_FRAME + 1)).await.is_err());
    }
    #[tokio::test]
    async fn encrypted_two_way_transfer() {
        timeout(Duration::from_secs(20), roundtrip(false, false))
            .await
            .unwrap();
    }
    #[tokio::test]
    async fn rejects_wrong_invite() {
        timeout(Duration::from_secs(20), roundtrip(false, true))
            .await
            .unwrap();
    }
    #[tokio::test]
    #[ignore = "Requires access to the public relay network"]
    async fn internet_transfer() {
        timeout(Duration::from_secs(45), roundtrip(true, false))
            .await
            .unwrap();
    }
    #[test]
    fn rejects_malformed_links() {
        for s in [
            "",
            "https://example.org",
            "nodal://join/v1/bad/localhost#bad",
        ] {
            assert!(Ticket::parse(s).is_err());
        }
    }
}

#[cfg(test)]
mod platform_test;
