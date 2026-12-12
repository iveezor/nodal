//! Release metadata only. Installation stays in the user's browser/OS installer.
use semver::Version;
use serde::Deserialize;
use std::time::Duration;

const API: &str = "https://api.github.com/repos/iveezor/nodal/releases?per_page=30";
const TIMEOUT: Duration = Duration::from_secs(12);

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
}

fn matches_platform(name: &str, os: &str, arch: &str) -> bool {
    let file = name.to_ascii_lowercase();
    match (os, arch) {
        ("linux", "x86_64") => file.ends_with(".appimage") || file.ends_with(".deb"),
        ("windows", "x86_64") => file.ends_with(".msi") || file.ends_with("-setup.exe"),
        ("macos", arch) => {
            file.ends_with(".dmg")
                && (file.contains("universal")
                    || (arch == "aarch64" && (file.contains("aarch64") || file.contains("arm64")))
                    || (arch == "x86_64" && (file.contains("x64") || file.contains("x86_64"))))
        }
        _ => false,
    }
}

fn newest(releases: Vec<Release>, current: &Version, os: &str, arch: &str) -> Option<String> {
    releases
        .into_iter()
        .filter(|r| !r.draft && !r.prerelease)
        .filter(|r| r.assets.iter().any(|a| matches_platform(&a.name, os, arch)))
        .filter_map(|r| Version::parse(r.tag_name.strip_prefix('v')?).ok())
        .filter(|v| v.pre.is_empty() && v.build.is_empty() && v > current)
        .max()
        .map(|v| v.to_string())
}

#[tauri::command]
pub async fn check_for_updates(app: tauri::AppHandle) -> Result<Option<String>, &'static str> {
    let response = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .user_agent("Nodal-Desktop-Updates")
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "offline")?
        .get(API)
        .send()
        .await
        .map_err(|_| "offline")?;

    let releases = match response.status() {
        reqwest::StatusCode::NOT_FOUND => return Err("access"),
        reqwest::StatusCode::OK => response
            .json::<Vec<Release>>()
            .await
            .map_err(|_| "offline")?,
        _ => return Err("offline"),
    };

    Ok(newest(
        releases,
        &app.package_info().version,
        std::env::consts::OS,
        std::env::consts::ARCH,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str, name: &str) -> Release {
        Release {
            tag_name: tag.into(),
            draft: false,
            prerelease: false,
            assets: vec![Asset { name: name.into() }],
        }
    }

    #[test]
    fn stable_installer_required_and_versions_are_numeric() {
        let mut draft = release("v0.4.0", "nodal.deb");
        draft.draft = true;
        let mut beta = release("v0.5.0", "nodal.deb");
        beta.prerelease = true;
        let data = vec![
            draft,
            beta,
            release("v0.3.10", "Nodal.AppImage"),
            release("v0.3.9", "nodal.deb"),
            release("v0.9.0-beta.1", "nodal.deb"),
            release("v4.0.0", "Nodal.msi"),
            release("other", "nodal.deb"),
        ];
        assert_eq!(
            newest(data, &Version::new(0, 3, 8), "linux", "x86_64").as_deref(),
            Some("0.3.10")
        );
    }

    #[test]
    fn no_downgrade_or_reinstall() {
        let data = vec![
            release("v0.3.5", "Nodal.msi"),
            release("v0.3.4", "Nodal-setup.exe"),
        ];
        assert_eq!(
            newest(data, &Version::new(0, 3, 5), "windows", "x86_64"),
            None
        );
    }

    #[test]
    fn matches_each_release_target() {
        assert!(matches_platform(
            "Nodal_0.3.5_aarch64.dmg",
            "macos",
            "aarch64"
        ));
        assert!(matches_platform("Nodal_0.3.5_x64.dmg", "macos", "x86_64"));
        assert!(!matches_platform(
            "Nodal_0.3.5_aarch64.dmg",
            "macos",
            "x86_64"
        ));
        assert!(matches_platform(
            "Nodal_0.3.5_x64-setup.exe",
            "windows",
            "x86_64"
        ));
        assert!(!matches_platform("source.tar.gz", "linux", "x86_64"));
    }
}
