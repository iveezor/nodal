//! Stable, signed desktop updates. The webview may ask for a check, download,
//! or restart. It cannot supply a URL, filesystem path, public key or installer.
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{redirect::Policy, Client};
use semver::Version;
use serde::Serialize;
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{
    ipc::Channel,
    utils::{config::BundleType, platform::bundle_type},
    AppHandle, Manager, State,
};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;
use url::Url;

const RELEASES: &str = "https://github.com/iveezor/nodal/releases";
const MAX_PACKAGE: usize = 192 * 1024 * 1024;
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Default)]
pub struct Updates(Mutex<Option<Update>>);

#[derive(Serialize)]
pub struct Offer {
    version: String,
    ready: bool,
}

fn package_name(bundle: BundleType, arch: &str, v: &str) -> Result<String> {
    Ok(match (bundle, arch) {
        (BundleType::Deb, "x86_64") => format!("Nodal_{v}_amd64.deb"),
        (BundleType::Rpm, "x86_64") => format!("Nodal-{v}-1.x86_64.rpm"),
        (BundleType::AppImage, "x86_64") => format!("Nodal_{v}_amd64.AppImage"),
        (BundleType::Msi, "x86_64") => format!("Nodal_{v}_x64_en-US.msi"),
        (BundleType::Nsis, "x86_64") => format!("Nodal_{v}_x64-setup.exe"),
        (BundleType::App, "x86_64") => "Nodal_x64.app.tar.gz".into(),
        (BundleType::App, "aarch64") => "Nodal_aarch64.app.tar.gz".into(),
        _ => return Err("unsupported"),
    })
}

fn stable(v: &str) -> Result<Version> {
    Version::parse(v)
        .ok()
        .filter(|v| v.pre.is_empty() && v.build.is_empty())
        .ok_or("invalid")
}

fn trusted_host(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some(
                "github.com"
                    | "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
            )
        )
}

// Bound redirects, memory and network time even before a signature can be checked.
async fn fetch(url: Url, limit: usize, progress: Option<&Channel<u8>>) -> Result<Vec<u8>> {
    if !trusted_host(&url) {
        return Err("invalid");
    }
    let client = Client::builder()
        .user_agent("Nodal-Desktop-Updates")
        .redirect(Policy::custom(|attempt| {
            if attempt.previous().len() <= 6 && trusted_host(attempt.url()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .connect_timeout(Duration::from_secs(12))
        .read_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(if progress.is_some() {
            600
        } else {
            20
        }))
        .build()
        .map_err(|_| "offline")?;
    let mut response = client.get(url).send().await.map_err(|_| "offline")?;
    if !response.status().is_success() {
        return Err("offline");
    }
    let len = response.content_length().unwrap_or_default();
    if len > limit as u64 {
        return Err("invalid");
    }
    let mut bytes = Vec::new();
    let mut previous = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| "offline")? {
        if bytes.len() + chunk.len() > limit {
            return Err("invalid");
        }
        bytes.extend_from_slice(&chunk);
        if let Some(channel) = progress.filter(|_| len > 0) {
            let pct = (bytes.len() as u64 * 100 / len).min(99) as u8;
            if pct > previous {
                let _ = channel.send(pct);
                previous = pct;
            }
        }
    }
    if bytes.is_empty() || (len > 0 && len != bytes.len() as u64) {
        return Err("offline");
    }
    Ok(bytes)
}

fn package_path(app: &AppHandle) -> Result<PathBuf> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|_| "storage")?
        .join("updates")
        .join("pending.bin"))
}

fn cached(path: &Path, update: &Update) -> Result<Vec<u8>> {
    let file = fs::File::open(path).map_err(|_| "missing")?;
    if !file
        .metadata()
        .is_ok_and(|m| m.is_file() && m.len() <= MAX_PACKAGE as u64)
    {
        return Err("invalid");
    }
    let mut bytes = Vec::new();
    file.take(MAX_PACKAGE as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "storage")?;
    if bytes.len() > MAX_PACKAGE {
        return Err("invalid");
    }
    update.verify(&bytes).map_err(|_| "invalid")?;
    Ok(bytes)
}

fn cache(path: &Path, bytes: &[u8]) -> Result<()> {
    let dir = path.parent().ok_or("storage")?;
    fs::create_dir_all(dir).map_err(|_| "storage")?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|_| "storage")?;
    temp.write_all(bytes)
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|_| "storage")?;
    temp.persist(path).map_err(|_| "storage")?;
    Ok(())
}

// The updater verifies the complete trusted comment (including filename)
// and version against the package bytes during download and again at install.
fn matches_package(version: &str, name: &str, url: &str, signature: &str) -> bool {
    if url != format!("{RELEASES}/download/v{version}/{name}") {
        return false;
    }
    let Ok(decoded) = STANDARD.decode(signature) else {
        return false;
    };
    let Ok(text) = std::str::from_utf8(&decoded) else {
        return false;
    };
    text.lines().nth(2).is_some_and(|line| {
        line.starts_with("trusted comment: timestamp:")
            && line.ends_with(&format!("\tfile:{name}\tversion:{version}"))
    })
}

#[tauri::command]
pub async fn check_for_updates(app: AppHandle, state: State<'_, Updates>) -> Result<Option<Offer>> {
    let mut slot = state.0.try_lock().map_err(|_| "busy")?;
    let bundle = bundle_type().ok_or("unsupported")?;
    // Never treat a loose development executable as a macOS application
    // directory, or an extracted Linux app directory as an AppImage.
    #[cfg(target_os = "macos")]
    if !tauri::utils::platform::current_exe().is_ok_and(|p| {
        p.parent()
            .is_some_and(|dir| dir.ends_with("Contents/MacOS"))
            && p.ancestors()
                .nth(3)
                .and_then(Path::extension)
                .is_some_and(|ext| ext == "app")
    }) {
        return Err("unsupported");
    }
    #[cfg(target_os = "linux")]
    if bundle == BundleType::AppImage && app.env().appimage.is_none() {
        return Err("unsupported");
    }
    let path = package_path(&app)?;
    let url = format!("{RELEASES}/latest/download/latest.json")
        .parse()
        .map_err(|_| "invalid")?;
    let data = fetch(url, 64 * 1024, None).await?;
    let manifest: serde_json::Value = serde_json::from_slice(&data).map_err(|_| "invalid")?;
    let version = manifest["version"].as_str().ok_or("invalid")?;
    if stable(version)? <= app.package_info().version {
        *slot = None;
        let _ = fs::remove_file(&path);
        return Ok(None);
    }
    let name = package_name(bundle, std::env::consts::ARCH, version)?;
    let update = app
        .updater()
        .map_err(|_| "unsupported")?
        .restore_update(manifest)
        .map_err(|_| "invalid")?
        .ok_or("invalid")?;
    if !matches_package(
        &update.version,
        &name,
        update.download_url.as_str(),
        &update.signature,
    ) {
        return Err("invalid");
    }
    let offer = Offer {
        version: update.version.clone(),
        ready: cached(&path, &update).is_ok(),
    };
    *slot = Some(update);
    Ok(Some(offer))
}

#[tauri::command]
pub async fn download_update(
    app: AppHandle,
    state: State<'_, Updates>,
    version: String,
    progress: Channel<u8>,
) -> Result<()> {
    let slot = state.0.try_lock().map_err(|_| "busy")?;
    let update = slot
        .as_ref()
        .filter(|u| u.version == version)
        .ok_or("missing")?;
    let path = package_path(&app)?;
    if cached(&path, update).is_ok() {
        return Ok(());
    }
    let bytes = fetch(update.download_url.clone(), MAX_PACKAGE, Some(&progress)).await?;
    let _ = progress.send(100);
    update.verify(&bytes).map_err(|_| "invalid")?;
    cache(&path, &bytes)
}

fn install(update: Update, path: &Path) -> Result<()> {
    let bytes = cached(path, &update)?;
    #[cfg(target_os = "linux")]
    if let Some(bundle @ (BundleType::Deb | BundleType::Rpm)) = bundle_type() {
        // Use only the OS authentication agent. A cancellation ends the
        // attempt, with no password prompt or password handling inside Nodal.
        let (command, option, filename) = if bundle == BundleType::Deb {
            ("/usr/bin/dpkg", "--install", "nodal.deb")
        } else {
            ("/usr/bin/rpm", "-U", "nodal.rpm")
        };
        let tmp = tempfile::Builder::new()
            .prefix("nodal-update-")
            .tempdir()
            .map_err(|_| "storage")?;
        let file = tmp.path().join(filename);
        fs::write(&file, &bytes).map_err(|_| "storage")?;
        let status = std::process::Command::new("/usr/bin/pkexec")
            .args([command, option])
            .arg(file)
            .status()
            .map_err(|_| "permission")?;
        return match status.code() {
            Some(0) => Ok(()),
            Some(126 | 127) => Err("permission"),
            _ => Err("install"),
        };
    }
    update.install(&bytes).map_err(|_| "install")
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    state: State<'_, Updates>,
    version: String,
    restart: bool,
) -> Result<()> {
    let slot = state.0.try_lock().map_err(|_| "busy")?;
    let update = slot
        .as_ref()
        .filter(|u| u.version == version)
        .ok_or("missing")?
        .clone()
        .restart_after_install(restart);
    let path = package_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || install(update, &path))
        .await
        .map_err(|_| "install")??;
    // Windows exits into its installer. Other platforms relaunch on success.
    if restart {
        app.request_restart();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_numeric_stable_versions() {
        assert!(stable("0.3.12").unwrap() > stable("0.3.9").unwrap());
        for value in ["v0.3.11", "1.0.1-dev", "1.0.1+local", "../../x"] {
            assert!(stable(value).is_err());
        }
    }
    #[test]
    fn distinct_package_for_every_install_type() {
        use BundleType::*;
        let mut unique = std::collections::HashSet::new();
        for bundle in [Deb, Rpm, AppImage, Msi, Nsis, App] {
            assert!(unique.insert(package_name(bundle, "x86_64", "0.3.12").unwrap()));
        }
        assert!(unique.insert(package_name(App, "aarch64", "0.3.12").unwrap()));
        assert!(package_name(Deb, "aarch64", "0.3.12").is_err());
    }
    #[test]
    fn only_https_release_hosts() {
        for url in [
            "http://github.com",
            "https://github.com.example.org",
            "https://github.com@foo.test",
            "https://127.0.0.1",
            "https://github.com:444/",
        ] {
            assert!(!trusted_host(&url.parse().unwrap()));
        }
        assert!(trusted_host(
            &"https://release-assets.githubusercontent.com/x"
                .parse()
                .unwrap()
        ));
    }
    #[test]
    fn check_repository_format_and_signed_filename() {
        let url = format!("{RELEASES}/download/v1.0.0/nodal.deb");
        let sig = STANDARD.encode(
            "header\nsig\ntrusted comment: timestamp:0\tfile:nodal.deb\tversion:1.0.0\nsignature",
        );
        assert!(matches_package("1.0.0", "nodal.deb", &url, &sig));
        assert!(!matches_package(
            "1.0.0",
            "nodal.deb",
            &url.replace("iveezor", "other"),
            &sig
        ));
        assert!(!matches_package(
            "1.0.0",
            "nodal.rpm",
            &url.replace("deb", "rpm"),
            &sig
        ));
        assert!(!matches_package("1.0.0", "nodal.deb", &url, "broken"));
    }

    #[test]
    fn package_and_version_must_still_verify_after_caching() {
        use tauri::test::{mock_builder, mock_context, noop_assets};

        // Disposable fixture key, independent of the Nodal release key.
        let mut context = mock_context(noop_assets());
        let mut config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        config["plugins"]["updater"]["pubkey"] = serde_json::json!("dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDUwQTg2RTZBQkVFNjEzMDMKUldRREUrYSthbTZvVUI5T0g0S0ZYWlZPc1hyNkRNRmdieU4wd2hCVExCdDlCNWdYaWNEK3ZvT1oK");
        context
            .config_mut()
            .plugins
            .0
            .insert("updater".into(), config["plugins"]["updater"].clone());
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        let updater = app
            .updater_builder()
            .target("linux-x86_64-deb")
            .build()
            .unwrap();
        let mut manifest = serde_json::json!({
           "version":"1.2.3",
           "platforms":{"linux-x86_64-deb":{
             "url":"https://github.com/iveezor/nodal/releases/download/v1.2.3/Nodal_1.2.3_amd64.deb",
             "signature":"dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRREUrYSthbTZvVUt2aS90V0MvMVRLbWJhdXhuTUJTNjhKNTIrWkRzQkJWZFZoUnp6RDBHSFhTNVNxMUY3RkdTRUM4U0NpdXRSdm9iUGJGTFMzcVo5aXJYUjZBOXhCcGdRPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3MTE2NjI2CWZpbGU6Tm9kYWxfMS4yLjNfYW1kNjQuZGViCXZlcnNpb246MS4yLjMKdHo4UDE4eGQ3U2EwZWk4cFJJRHZ1M1lQd3YwK215NXZEcUJiNm9ha1d6THBFQ0FUT1B0WW1wVTVBdlJ1S2d2bEZlUm5lUnRLd0Q1Znh0MTd5ajUxREE9PQo="
           }}
        });
        let update = updater.restore_update(manifest.clone()).unwrap().unwrap();
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("updates/pending.bin");
        cache(&path, b"test package").unwrap();
        assert_eq!(cached(&path, &update).unwrap(), b"test package");
        fs::write(&path, b"changed").unwrap();
        assert_eq!(cached(&path, &update).unwrap_err(), "invalid");
        manifest["version"] = serde_json::json!("1.2.4");
        let forged = updater.restore_update(manifest).unwrap().unwrap();
        assert!(forged.verify(b"test package").is_err());
    }
}
