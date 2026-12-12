//! Three actual runners exchange public keys only. Each hosts one connection and
//! joins another. This fixture has no file, profile, app channel or workspace.
use super::*;
use iroh::{defaults::prod::default_na_east_relay, SecretKey};
use std::{env, fs, path::PathBuf};

fn dir() -> PathBuf {
    PathBuf::from(
        env::var_os("NODAL_TEST_DIR").expect("Set NODAL_TEST_DIR for the three-peer test"),
    )
}

#[test]
#[ignore = "Prepares a throwaway identity for the cross-platform CI test"]
fn prepare_peer() {
    let key = SecretKey::generate();
    fs::create_dir_all(dir()).unwrap();
    fs::write(dir().join("identity"), key.to_bytes()).unwrap();
    fs::write(dir().join("public.txt"), key.public().to_string()).unwrap();
}

fn peer(platform: &str) -> EndpointId {
    fs::read_to_string(dir().join(platform).join("public.txt"))
        .unwrap()
        .parse()
        .unwrap()
}

#[tokio::test]
#[ignore = "Requires two other runners and access to the relay"]
async fn three_platforms() {
    let (previous, next) = match env::var("RUNNER_OS").unwrap().as_str() {
        "Windows" => ("macOS", "Linux"),
        "Linux" => ("Windows", "macOS"),
        "macOS" => ("Linux", "Windows"),
        _ => panic!("unknown platform"),
    };
    let path = dir().join("identity");
    let key = SecretKey::from_bytes(&fs::read(&path).unwrap().try_into().unwrap());
    fs::remove_file(path).unwrap();
    // All three choose the same relay to bootstrap from public keys alone.
    let relay = default_na_east_relay().url;
    let ep = Endpoint::builder(presets::Minimal)
        .secret_key(key)
        .relay_mode(RelayMode::custom([relay.clone()]))
        .alpns(vec![ALPN.to_vec()])
        .bind()
        .await
        .unwrap();
    timeout(Duration::from_secs(30), ep.online()).await.unwrap();
    let expected = peer(previous);
    // Public protocol fixture. The authenticated public key above restricts access.
    let token = Uuid::from_u128(0x00000000_0000_4000_8000_000000000001);
    let link = Ticket {
        addr: EndpointAddr::new(peer(next)).with_relay_url(relay),
        token,
    }
    .link()
    .unwrap();
    let listen = async {
        loop {
            let Ok(conn) = ep.accept().await.unwrap().await else {
                continue;
            };
            if conn.remote_id() != expected {
                continue;
            }
            let Ok(Ok(wire)) = timeout(Duration::from_secs(10), authorize(conn, token)).await
            else {
                continue;
            };
            break wire;
        }
    };
    let connect = async {
        loop {
            if let Ok(Ok(wire)) = timeout(
                Duration::from_secs(12),
                join(&ep, Ticket::parse(&link).unwrap()),
            )
            .await
            {
                break wire;
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    };
    let exchange = async {
        let ((host, mut tx, mut rx), (client, mut out, mut input)) = tokio::join!(listen, connect);
        let sample = "🌍 שיתוף ".repeat(7000);
        send(&mut tx, &sample).await.unwrap();
        assert!(receive(&mut input).await.unwrap() == sample);
        send(&mut out, "cursor(25,-14)").await.unwrap();
        assert_eq!(receive(&mut rx).await.unwrap(), "cursor(25,-14)");
        send(&mut tx, "received").await.unwrap();
        assert_eq!(receive(&mut input).await.unwrap(), "received");
        tx.finish().unwrap();
        out.finish().unwrap();
        let _ = tokio::join!(rx.read_to_end(1), input.read_to_end(1));
        drop((host, client));
    };
    timeout(Duration::from_secs(100), exchange).await.unwrap();
    ep.close().await;
    println!("Passed authenticated exchange with {previous} and {next}");
}
