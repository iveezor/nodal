//! Opt-in contact transport. The endpoint key belongs to this installation.
//! Remote identity always comes from QUIC. No protocol message can set it.
use super::{receive, send, Result, Wire, MAX_FRAME};
use iroh::{
    defaults::prod::default_relay_map, endpoint::presets, Endpoint, EndpointAddr, EndpointId,
    RelayMode, SecretKey,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tokio::{
    sync::{mpsc, Semaphore},
    time::timeout,
};
use uuid::Uuid;

pub(super) const ALPN: &[u8] = b"nodal/friends/1";
const UNAVAILABLE: &str = "Friends is offline.";
const KEY_ERROR: &str = "Could not read or save your local friend identity.";
const LIMIT: usize = 64;

fn key_at(dir: &Path) -> Result<SecretKey> {
    fs::create_dir_all(dir).map_err(|_| KEY_ERROR)?;
    let path = dir.join("friend-identity-v1");
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    match options.open(&path) {
        Ok(mut file) => {
            let key = SecretKey::generate();
            file.write_all(&key.to_bytes())
                .and_then(|_| file.sync_all())
                .map_err(|_| KEY_ERROR)?;
            Ok(key)
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            let bytes = fs::read(path).map_err(|_| KEY_ERROR)?;
            Ok(SecretKey::from_bytes(
                &bytes.try_into().map_err(|_| KEY_ERROR)?,
            ))
        }
        Err(_) => Err(KEY_ERROR),
    }
}
fn key(app: &AppHandle) -> Result<SecretKey> {
    key_at(&app.path().app_local_data_dir().map_err(|_| KEY_ERROR)?)
}

#[derive(Clone, Serialize)]
pub struct Event {
    kind: &'static str,
    peer: String,
    link: String,
    data: String,
}
struct Link {
    id: String,
    tx: mpsc::Sender<String>,
    outbound: bool,
}
struct Network {
    ep: Endpoint,
    events: Channel<Event>,
    links: Mutex<HashMap<EndpointId, Link>>,
    slots: Arc<Semaphore>,
}
#[derive(Default)]
pub struct Friends(Mutex<Option<Arc<Network>>>);

pub(super) async fn connect(ep: &Endpoint, peer: EndpointId) -> Result<Wire> {
    // A friend code holds a key, not a location. Probe the production relays
    // at bootstrap (including the old fixed relay), then let iroh select the
    // working path and upgrade to a direct connection when available.
    let addr = default_relay_map()
        .urls::<Vec<_>>()
        .into_iter()
        .fold(EndpointAddr::new(peer), EndpointAddr::with_relay_url);
    let conn = ep.connect(addr, ALPN).await.map_err(|_| UNAVAILABLE)?;
    let (mut tx, mut rx) = conn.open_bi().await.map_err(|_| UNAVAILABLE)?;
    send(&mut tx, "ready").await?;
    if receive(&mut rx).await? != "ready" {
        return Err(UNAVAILABLE);
    }
    Ok((conn, tx, rx))
}
pub(super) async fn incoming(conn: iroh::endpoint::Connection) -> Result<Wire> {
    let (mut tx, mut rx) = conn.accept_bi().await.map_err(|_| UNAVAILABLE)?;
    if receive(&mut rx).await? != "ready" {
        return Err(UNAVAILABLE);
    }
    send(&mut tx, "ready").await?;
    Ok((conn, tx, rx))
}

impl Network {
    fn listen(self: Arc<Self>) {
        tauri::async_runtime::spawn(async move {
            while let Some(incoming_conn) = self.ep.accept().await {
                let Ok(slot) = self.slots.clone().try_acquire_owned() else {
                    continue;
                };
                let network = self.clone();
                tauri::async_runtime::spawn(async move {
                    let _slot = slot;
                    let wait = async {
                        let conn = incoming_conn.await.map_err(|_| UNAVAILABLE)?;
                        incoming(conn).await
                    };
                    if let Ok(Ok(wire)) = timeout(Duration::from_secs(8), wait).await {
                        network.exchange(wire, false).await;
                    }
                });
            }
        });
    }
    async fn exchange(&self, (conn, mut tx, mut rx): Wire, outbound: bool) {
        let peer = conn.remote_id();
        let link = Uuid::new_v4().to_string();
        let (sender, mut queue) = mpsc::channel::<String>(24);
        {
            let Ok(mut links) = self.links.lock() else {
                return;
            };
            // If both sides dial, agree on the stream initiated by the smaller ID.
            if let Some(existing) = links.get(&peer) {
                if existing.outbound == outbound || outbound != (self.ep.id() < peer) {
                    return;
                }
            }
            links.insert(
                peer,
                Link {
                    id: link.clone(),
                    tx: sender,
                    outbound,
                },
            );
        }
        let emit = |kind, data| {
            self.events.send(Event {
                kind,
                peer: peer.to_string(),
                link: link.clone(),
                data,
            })
        };
        if emit("up", String::new()).is_ok() {
            let reader = async {
                while let Ok(Ok(data)) = timeout(Duration::from_secs(18), receive(&mut rx)).await {
                    if data != "." && emit("message", data).is_err() {
                        break;
                    }
                }
            };
            let writer = async {
                loop {
                    let data = match timeout(Duration::from_secs(5), queue.recv()).await {
                        Ok(Some(data)) => data,
                        Ok(None) => break,
                        Err(_) => ".".to_owned(),
                    };
                    if send(&mut tx, &data).await.is_err() {
                        break;
                    }
                }
            };
            tokio::select! { _=reader=>{}, _=writer=>{}, _=conn.closed()=>{} }
        }
        conn.close(0u32.into(), b"closed");
        self.forget(peer, &link);
        let _ = emit("down", String::new());
    }
    fn forget(&self, peer: EndpointId, id: &str) {
        if let Ok(mut links) = self.links.lock() {
            if links.get(&peer).is_some_and(|x| x.id == id) {
                links.remove(&peer);
            }
        }
    }
}
impl Friends {
    fn get(&self) -> Result<Arc<Network>> {
        self.0
            .lock()
            .map_err(|_| UNAVAILABLE)?
            .clone()
            .ok_or(UNAVAILABLE)
    }
}

#[tauri::command]
pub fn friend_identity(app: AppHandle) -> Result<String> {
    Ok(key(&app)?.public().to_string())
}

#[tauri::command]
pub async fn friends_start(
    app: AppHandle,
    state: State<'_, Friends>,
    events: Channel<Event>,
) -> Result<()> {
    let identity = key(&app)?;
    let prev = state.0.lock().map_err(|_| UNAVAILABLE)?.take();
    if let Some(prev) = prev {
        prev.ep.close().await;
    }
    // Both installations can find each other after a restart without a public
    // directory, DNS announcements, an account, or a long-lived host process.
    let ep = Endpoint::builder(presets::Minimal)
        .secret_key(identity)
        .relay_mode(RelayMode::Default)
        .alpns(vec![ALPN.to_vec()])
        .bind()
        .await
        .map_err(|_| UNAVAILABLE)?;
    let network = Arc::new(Network {
        ep,
        events,
        links: Mutex::default(),
        slots: Arc::new(Semaphore::new(LIMIT)),
    });
    *state.0.lock().map_err(|_| UNAVAILABLE)? = Some(network.clone());
    network.listen();
    Ok(())
}
#[tauri::command]
pub async fn friends_stop(state: State<'_, Friends>) -> Result<()> {
    let net = state.0.lock().map_err(|_| UNAVAILABLE)?.take();
    if let Some(net) = net {
        net.ep.close().await;
    }
    Ok(())
}
#[tauri::command]
pub async fn friend_connect(peer: String, state: State<'_, Friends>) -> Result<()> {
    let net = state.get()?;
    let id = peer
        .parse::<EndpointId>()
        .map_err(|_| "Invalid friend code.")?;
    if id == net.ep.id() {
        return Err("This is your own friend code.");
    }
    if net.links.lock().map_err(|_| UNAVAILABLE)?.contains_key(&id) {
        return Ok(());
    }
    let slot = net
        .slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| UNAVAILABLE)?;
    let wire = timeout(Duration::from_secs(12), connect(&net.ep, id))
        .await
        .map_err(|_| UNAVAILABLE)??;
    tauri::async_runtime::spawn(async move {
        let _slot = slot;
        net.exchange(wire, true).await;
    });
    Ok(())
}
#[tauri::command]
pub async fn friend_send(
    peer: String,
    link: String,
    data: String,
    state: State<'_, Friends>,
) -> Result<()> {
    if data.is_empty() || data.len() > MAX_FRAME {
        return Err("Message is too large.");
    }
    let net = state.get()?;
    let id = peer.parse::<EndpointId>().map_err(|_| UNAVAILABLE)?;
    let sender = net
        .links
        .lock()
        .map_err(|_| UNAVAILABLE)?
        .get(&id)
        .filter(|s| s.id == link)
        .map(|s| s.tx.clone())
        .ok_or(UNAVAILABLE)?;
    sender.send(data).await.map_err(|_| UNAVAILABLE)
}
#[tauri::command]
pub fn friend_disconnect(peer: String, link: String, state: State<'_, Friends>) -> Result<()> {
    state
        .get()?
        .forget(peer.parse::<EndpointId>().map_err(|_| UNAVAILABLE)?, &link);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_identity_is_stable_and_never_replaces_damaged_data() {
        let dir = tempfile::tempdir().unwrap();
        let first = key_at(dir.path()).unwrap().public();
        assert_eq!(key_at(dir.path()).unwrap().public(), first);
        let other = tempfile::tempdir().unwrap();
        assert_ne!(key_at(other.path()).unwrap().public(), first);
        fs::write(dir.path().join("friend-identity-v1"), b"bad").unwrap();
        assert!(key_at(dir.path()).is_err());
    }
    #[tokio::test]
    #[ignore = "Requires public relay access"]
    async fn persistent_identity_roundtrip() {
        let key = SecretKey::generate();
        let builder = || {
            Endpoint::builder(presets::Minimal)
                .relay_mode(RelayMode::Default)
                .alpns(vec![ALPN.to_vec()])
        };
        let a = builder().bind().await.unwrap();
        for relay in [
            iroh::defaults::prod::default_na_east_relay(),
            iroh::defaults::prod::default_eu_relay(),
        ] {
            let b = builder()
                .relay_mode(RelayMode::custom([relay.url]))
                .secret_key(key.clone())
                .bind()
                .await
                .unwrap();
            timeout(Duration::from_secs(30), async {
                b.online().await;
                let (x, y) = tokio::join!(connect(&a, key.public()), async {
                    incoming(b.accept().await.unwrap().await.unwrap()).await
                });
                let (out, mut tx, mut rx) = x.unwrap();
                let (inc, mut reply, mut input) = y.unwrap();
                assert_eq!(inc.remote_id(), a.id());
                assert_eq!(out.remote_id(), key.public());
                send(&mut tx, "invite").await.unwrap();
                assert_eq!(receive(&mut input).await.unwrap(), "invite");
                send(&mut reply, "accepted").await.unwrap();
                assert_eq!(receive(&mut rx).await.unwrap(), "accepted");
            })
            .await
            .unwrap();
            b.close().await;
        }
    }
}
