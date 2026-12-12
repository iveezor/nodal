use crate::link_preview::{
    extract_oembed_tweet_text, fetch_link_metadata, normalize_http_url, LinkMetadata,
};
use crate::nodal_format::{
    CreatorNodeData, CreatorPostSummary, PostNodeData, SocialAttachment, SocialAttachmentKind,
    SocialPlatform,
};
use crate::starter_data::now_iso;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::OnceLock;
use std::time::Duration;
use url::Url;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const USER_AGENT: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Nodal/0.2";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SocialKind {
    Creator,
    Post,
    Link,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SocialImportSource {
    Live,
    Fallback,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClassifiedSocialUrl {
    pub kind: SocialKind,
    pub platform: SocialPlatform,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub handle: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub post_id: Option<String>,
    pub normalized_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocialImportResult {
    pub kind: SocialKind,
    pub platform: SocialPlatform,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub creator: Option<CreatorNodeData>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub post: Option<PostNodeData>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<LinkMetadata>,
    pub source: SocialImportSource,
}

const TWITTER_RESERVED: &[&str] = &[
    "home",
    "explore",
    "search",
    "notifications",
    "messages",
    "settings",
    "i",
    "intent",
    "share",
    "hashtag",
    "compose",
    "login",
    "signup",
    "tos",
    "privacy",
];

const ARTSTATION_RESERVED: &[&str] = &[
    "artwork",
    "projects",
    "marketplace",
    "jobs",
    "learning",
    "blogs",
    "challenges",
    "search",
    "channels",
    "community",
    "prints",
    "users",
    "studios",
    "about",
    "contact",
    "privacy",
    "tos",
];

const ARTSTATION_RESERVED_SUBDOMAINS: &[&str] = &[
    "www",
    "cdn",
    "cdna",
    "cdnb",
    "help",
    "magazine",
    "prints",
    "jobs",
    "learning",
    "marketplace",
];

const DRIBBBLE_RESERVED: &[&str] = &[
    "shots",
    "following",
    "jobs",
    "hiring",
    "designers",
    "pro",
    "search",
    "tags",
    "signup",
    "session",
    "about",
    "stories",
];

const BEHANCE_RESERVED: &[&str] = &[
    "gallery",
    "search",
    "for_you",
    "following",
    "assets",
    "joblist",
    "hire",
    "pro",
    "galleries",
    "live",
    "about",
];

const GITHUB_RESERVED: &[&str] = &[
    "features",
    "enterprise",
    "pricing",
    "explore",
    "topics",
    "trending",
    "collections",
    "events",
    "sponsors",
    "marketplace",
    "settings",
    "notifications",
    "issues",
    "pulls",
    "login",
    "join",
    "search",
    "orgs",
    "about",
    "security",
    "solutions",
    "resources",
    "new",
];

pub fn classify_social_url(raw_url: &str) -> Result<ClassifiedSocialUrl, String> {
    let parsed = normalize_http_url(raw_url)?;
    let normalized_url = parsed.as_str().to_string();
    let raw_host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let host = raw_host
        .strip_prefix("www.")
        .or_else(|| raw_host.strip_prefix("mobile."))
        .or_else(|| raw_host.strip_prefix("m."))
        .unwrap_or(&raw_host);

    let segs: Vec<&str> = parsed
        .path_segments()
        .map(|s| s.filter(|p| !p.is_empty()).collect())
        .unwrap_or_default();

    // 1. Twitter / X
    if matches!(
        host,
        "x.com" | "twitter.com" | "fxtwitter.com" | "vxtwitter.com" | "fixupx.com"
    ) {
        // /<user>/status/<id> or /i/web/status/<id>
        if segs.len() >= 3 && (segs[1].eq_ignore_ascii_case("status") || segs[1].eq_ignore_ascii_case("statuses")) {
            let user = segs[0].trim_start_matches('@');
            let post_id = segs[2].to_string();
            let handle = if user.eq_ignore_ascii_case("i") || user.is_empty() {
                None
            } else {
                Some(format!("@{user}"))
            };
            return Ok(ClassifiedSocialUrl {
                kind: SocialKind::Post,
                platform: SocialPlatform::Twitter,
                handle,
                post_id: Some(post_id),
                normalized_url,
            });
        }
        if segs.len() >= 4
            && segs[0].eq_ignore_ascii_case("i")
            && segs[2].eq_ignore_ascii_case("status")
        {
            return Ok(ClassifiedSocialUrl {
                kind: SocialKind::Post,
                platform: SocialPlatform::Twitter,
                handle: None,
                post_id: Some(segs[3].to_string()),
                normalized_url,
            });
        }
        if let Some(first) = segs.first() {
            let clean = first.trim_start_matches('@');
            let lower = clean.to_ascii_lowercase();
            if !clean.is_empty() && !TWITTER_RESERVED.contains(&lower.as_str()) {
                return Ok(ClassifiedSocialUrl {
                    kind: SocialKind::Creator,
                    platform: SocialPlatform::Twitter,
                    handle: Some(format!("@{clean}")),
                    post_id: None,
                    normalized_url,
                });
            }
        }
        return Ok(ClassifiedSocialUrl {
            kind: SocialKind::Link,
            platform: SocialPlatform::Twitter,
            handle: None,
            post_id: None,
            normalized_url,
        });
    }

    // 2. ArtStation (main domain + <user>.artstation.com subdomains)
    if host == "artstation.com" {
        if segs.len() >= 2
            && (segs[0].eq_ignore_ascii_case("artwork")
                || segs[0].eq_ignore_ascii_case("projects"))
        {
            return Ok(ClassifiedSocialUrl {
                kind: SocialKind::Post,
                platform: SocialPlatform::Artstation,
                handle: None,
                post_id: Some(segs[1].to_string()),
                normalized_url,
            });
        }
        if let Some(first) = segs.first() {
            let lower = first.to_ascii_lowercase();
            if !ARTSTATION_RESERVED.contains(&lower.as_str()) {
                return Ok(ClassifiedSocialUrl {
                    kind: SocialKind::Creator,
                    platform: SocialPlatform::Artstation,
                    handle: Some(format!("@{first}")),
                    post_id: None,
                    normalized_url,
                });
            }
        }
        return Ok(ClassifiedSocialUrl {
            kind: SocialKind::Link,
            platform: SocialPlatform::Artstation,
            handle: None,
            post_id: None,
            normalized_url,
        });
    }
    if let Some(sub) = raw_host.strip_suffix(".artstation.com") {
        let sub_lower = sub.to_ascii_lowercase();
        if !sub.is_empty()
            && !sub.contains('.')
            && !ARTSTATION_RESERVED_SUBDOMAINS.contains(&sub_lower.as_str())
        {
            if segs.len() >= 2
                && (segs[0].eq_ignore_ascii_case("projects")
                    || segs[0].eq_ignore_ascii_case("artwork"))
            {
                return Ok(ClassifiedSocialUrl {
                    kind: SocialKind::Post,
                    platform: SocialPlatform::Artstation,
                    handle: Some(format!("@{sub}")),
                    post_id: Some(segs[1].to_string()),
                    normalized_url,
                });
            }
            return Ok(ClassifiedSocialUrl {
                kind: SocialKind::Creator,
                platform: SocialPlatform::Artstation,
                handle: Some(format!("@{sub}")),
                post_id: None,
                normalized_url,
            });
        }
    }

    // 3. Dribbble
    if host == "dribbble.com" {
        if segs.len() >= 2 && segs[0].eq_ignore_ascii_case("shots") {
            return Ok(ClassifiedSocialUrl {
                kind: SocialKind::Post,
                platform: SocialPlatform::Dribbble,
                handle: None,
                post_id: Some(segs[1].to_string()),
                normalized_url,
            });
        }
        if let Some(first) = segs.first() {
            let lower = first.to_ascii_lowercase();
            if !DRIBBBLE_RESERVED.contains(&lower.as_str()) {
                return Ok(ClassifiedSocialUrl {
                    kind: SocialKind::Creator,
                    platform: SocialPlatform::Dribbble,
                    handle: Some(format!("@{first}")),
                    post_id: None,
                    normalized_url,
                });
            }
        }
    }

    // 4. Behance
    if host == "behance.net" {
        if segs.len() >= 2 && segs[0].eq_ignore_ascii_case("gallery") {
            return Ok(ClassifiedSocialUrl {
                kind: SocialKind::Post,
                platform: SocialPlatform::Behance,
                handle: None,
                post_id: Some(segs[1].to_string()),
                normalized_url,
            });
        }
        if let Some(first) = segs.first() {
            let lower = first.to_ascii_lowercase();
            if !BEHANCE_RESERVED.contains(&lower.as_str()) {
                return Ok(ClassifiedSocialUrl {
                    kind: SocialKind::Creator,
                    platform: SocialPlatform::Behance,
                    handle: Some(format!("@{first}")),
                    post_id: None,
                    normalized_url,
                });
            }
        }
    }

    // 5. YouTube
    if host == "youtu.be" {
        if let Some(video_id) = segs.first() {
            return Ok(ClassifiedSocialUrl {
                kind: SocialKind::Post,
                platform: SocialPlatform::Youtube,
                handle: None,
                post_id: Some((*video_id).to_string()),
                normalized_url,
            });
        }
    }
    if host == "youtube.com" {
        if segs.first().is_some_and(|s| s.eq_ignore_ascii_case("watch")) {
            let v = parsed
                .query_pairs()
                .find(|(k, _)| k == "v")
                .map(|(_, val)| val.into_owned());
            if let Some(post_id) = v.filter(|s| !s.is_empty()) {
                return Ok(ClassifiedSocialUrl {
                    kind: SocialKind::Post,
                    platform: SocialPlatform::Youtube,
                    handle: None,
                    post_id: Some(post_id),
                    normalized_url,
                });
            }
        }
        if segs.len() >= 2 && segs[0].eq_ignore_ascii_case("shorts") {
            return Ok(ClassifiedSocialUrl {
                kind: SocialKind::Post,
                platform: SocialPlatform::Youtube,
                handle: None,
                post_id: Some(segs[1].to_string()),
                normalized_url,
            });
        }
        if let Some(first) = segs.first() {
            if let Some(stripped) = first.strip_prefix('@') {
                if !stripped.is_empty() {
                    return Ok(ClassifiedSocialUrl {
                        kind: SocialKind::Creator,
                        platform: SocialPlatform::Youtube,
                        handle: Some(format!("@{stripped}")),
                        post_id: None,
                        normalized_url,
                    });
                }
            }
        }
    }

    // 6. GitHub single-segment profile
    if host == "github.com" && segs.len() == 1 {
        let lower = segs[0].to_ascii_lowercase();
        if !GITHUB_RESERVED.contains(&lower.as_str()) {
            return Ok(ClassifiedSocialUrl {
                kind: SocialKind::Creator,
                platform: SocialPlatform::Github,
                handle: Some(format!("@{}", segs[0])),
                post_id: None,
                normalized_url,
            });
        }
    }

    Ok(ClassifiedSocialUrl {
        kind: SocialKind::Link,
        platform: SocialPlatform::Web,
        handle: None,
        post_id: None,
        normalized_url,
    })
}

fn build_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .connect_timeout(Duration::from_secs(3))
        .redirect(reqwest::redirect::Policy::limited(5))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))
}

pub async fn import_social_url(raw_url: String) -> Result<SocialImportResult, String> {
    let classified = classify_social_url(&raw_url)?;
    let client = build_http_client().ok();

    match (classified.platform, classified.kind) {
        (SocialPlatform::Twitter, SocialKind::Post) => {
            if let Some(c) = &client {
                if let Some(post) = fetch_twitter_post(c, &classified).await {
                    return Ok(SocialImportResult {
                        kind: SocialKind::Post,
                        platform: SocialPlatform::Twitter,
                        creator: None,
                        post: Some(post),
                        link: None,
                        source: SocialImportSource::Live,
                    });
                }
            }
            Ok(fallback_post_result(&classified))
        }
        (SocialPlatform::Twitter, SocialKind::Creator) => {
            if let Some(c) = &client {
                if let Some(creator) = fetch_twitter_creator(c, &classified).await {
                    return Ok(SocialImportResult {
                        kind: SocialKind::Creator,
                        platform: SocialPlatform::Twitter,
                        creator: Some(creator),
                        post: None,
                        link: None,
                        source: SocialImportSource::Live,
                    });
                }
            }
            Ok(fallback_creator_result(&classified))
        }
        (SocialPlatform::Artstation, SocialKind::Post) => {
            if let Some(c) = &client {
                if let Some(post) = fetch_artstation_post(c, &classified).await {
                    return Ok(SocialImportResult {
                        kind: SocialKind::Post,
                        platform: SocialPlatform::Artstation,
                        creator: None,
                        post: Some(post),
                        link: None,
                        source: SocialImportSource::Live,
                    });
                }
            }
            if let Some(post) = post_from_og_fallback(&classified).await {
                return Ok(SocialImportResult {
                    kind: SocialKind::Post,
                    platform: SocialPlatform::Artstation,
                    creator: None,
                    post: Some(post),
                    link: None,
                    source: SocialImportSource::Live,
                });
            }
            Ok(fallback_post_result(&classified))
        }
        (SocialPlatform::Artstation, SocialKind::Creator) => {
            if let Some(c) = &client {
                if let Some(creator) = fetch_artstation_creator(c, &classified).await {
                    return Ok(SocialImportResult {
                        kind: SocialKind::Creator,
                        platform: SocialPlatform::Artstation,
                        creator: Some(creator),
                        post: None,
                        link: None,
                        source: SocialImportSource::Live,
                    });
                }
            }
            if let Some(creator) = creator_from_og_fallback(&classified).await {
                return Ok(SocialImportResult {
                    kind: SocialKind::Creator,
                    platform: SocialPlatform::Artstation,
                    creator: Some(creator),
                    post: None,
                    link: None,
                    source: SocialImportSource::Live,
                });
            }
            Ok(fallback_creator_result(&classified))
        }
        (SocialPlatform::Github, SocialKind::Creator) => {
            if let Some(c) = &client {
                if let Some(creator) = fetch_github_creator(c, &classified).await {
                    return Ok(SocialImportResult {
                        kind: SocialKind::Creator,
                        platform: SocialPlatform::Github,
                        creator: Some(creator),
                        post: None,
                        link: None,
                        source: SocialImportSource::Live,
                    });
                }
            }
            if let Some(creator) = creator_from_og_fallback(&classified).await {
                return Ok(SocialImportResult {
                    kind: SocialKind::Creator,
                    platform: SocialPlatform::Github,
                    creator: Some(creator),
                    post: None,
                    link: None,
                    source: SocialImportSource::Live,
                });
            }
            Ok(fallback_creator_result(&classified))
        }
        (SocialPlatform::Youtube, SocialKind::Post) => {
            if let Some(c) = &client {
                if let Some(post) = fetch_youtube_oembed_post(c, &classified).await {
                    return Ok(SocialImportResult {
                        kind: SocialKind::Post,
                        platform: SocialPlatform::Youtube,
                        creator: None,
                        post: Some(post),
                        link: None,
                        source: SocialImportSource::Live,
                    });
                }
            }
            if let Some(post) = post_from_og_fallback(&classified).await {
                return Ok(SocialImportResult {
                    kind: SocialKind::Post,
                    platform: SocialPlatform::Youtube,
                    creator: None,
                    post: Some(post),
                    link: None,
                    source: SocialImportSource::Live,
                });
            }
            Ok(fallback_post_result(&classified))
        }
        (_, SocialKind::Creator) => {
            if let Some(creator) = creator_from_og_fallback(&classified).await {
                return Ok(SocialImportResult {
                    kind: SocialKind::Creator,
                    platform: classified.platform,
                    creator: Some(creator),
                    post: None,
                    link: None,
                    source: SocialImportSource::Live,
                });
            }
            Ok(fallback_creator_result(&classified))
        }
        (_, SocialKind::Post) => {
            if let Some(post) = post_from_og_fallback(&classified).await {
                return Ok(SocialImportResult {
                    kind: SocialKind::Post,
                    platform: classified.platform,
                    creator: None,
                    post: Some(post),
                    link: None,
                    source: SocialImportSource::Live,
                });
            }
            Ok(fallback_post_result(&classified))
        }
        (_, SocialKind::Link) => {
            let meta = fetch_link_metadata(classified.normalized_url.clone()).await?;
            Ok(SocialImportResult {
                kind: SocialKind::Link,
                platform: classified.platform,
                creator: None,
                post: None,
                link: Some(meta),
                source: SocialImportSource::Live,
            })
        }
    }
}

// ============================================================================
// Twitter / X Post Importer (FxTwitter -> VxTwitter -> oEmbed)
// ============================================================================

async fn fetch_twitter_post(
    client: &reqwest::Client,
    classified: &ClassifiedSocialUrl,
) -> Option<PostNodeData> {
    let post_id = classified.post_id.as_deref()?;
    let user_seg = classified
        .handle
        .as_deref()
        .map(|h| h.trim_start_matches('@'))
        .filter(|s| !s.is_empty())
        .unwrap_or("i");

    // 1. Primary: FxTwitter JSON API
    let fx_url = format!("https://api.fxtwitter.com/{user_seg}/status/{post_id}");
    if let Ok(resp) = client
        .get(&fx_url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(val) = resp.json::<Value>().await {
                if let Some(post) = parse_fxtwitter_post(&val, &classified.normalized_url) {
                    return Some(post);
                }
            }
        }
    }

    // 2. Fallback: VxTwitter JSON API
    let vx_url = format!("https://api.vxtwitter.com/{user_seg}/status/{post_id}");
    if let Ok(resp) = client
        .get(&vx_url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(val) = resp.json::<Value>().await {
                if let Some(post) = parse_vxtwitter_post(&val, &classified.normalized_url) {
                    return Some(post);
                }
            }
        }
    }

    // 3. Fallback: Twitter oEmbed
    let mut oembed_target = Url::parse(&classified.normalized_url).ok()?;
    let _ = oembed_target.set_host(Some("twitter.com"));
    let mut endpoint = Url::parse("https://publish.twitter.com/oembed").ok()?;
    endpoint
        .query_pairs_mut()
        .append_pair("url", oembed_target.as_str())
        .append_pair("omit_script", "true");

    let resp = client.get(endpoint).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let val: Value = resp.json().await.ok()?;
    let author_name = str_field(&val, "author_name").unwrap_or_else(|| {
        classified
            .handle
            .as_deref()
            .unwrap_or("X Creator")
            .trim_start_matches('@')
            .to_string()
    });
    let author_handle = classified.handle.clone().unwrap_or_else(|| {
        str_field(&val, "author_url")
            .and_then(|u| Url::parse(&u).ok())
            .and_then(|u| u.path_segments()?.next().map(|s| format!("@{s}")))
            .unwrap_or_else(|| "@x".to_string())
    });
    let text = str_field(&val, "html")
        .as_deref()
        .and_then(extract_oembed_tweet_text)
        .unwrap_or_default();
    if text.is_empty() {
        return None;
    }

    Some(PostNodeData {
        platform: SocialPlatform::Twitter,
        url: classified.normalized_url.clone(),
        author_name,
        author_handle,
        author_avatar: None,
        title: None,
        text,
        published_at: None,
        attachments: Vec::new(),
        note: String::new(),
        tags: vec!["twitter".into(), "post".into()],
        fetched_at: Some(now_iso()),
    })
}

pub fn parse_fxtwitter_post(json: &Value, original_url: &str) -> Option<PostNodeData> {
    let tweet = json.get("tweet").unwrap_or(json);
    let author = tweet.get("author");
    let screen_name = author
        .and_then(|a| str_field(a, "screen_name"))
        .unwrap_or_else(|| "unknown".to_string());
    let author_name = author
        .and_then(|a| str_field(a, "name"))
        .unwrap_or_else(|| screen_name.clone());
    let author_avatar = author.and_then(|a| str_field(a, "avatar_url"));
    let text = str_field(tweet, "text").unwrap_or_default();
    let published_at = str_field(tweet, "created_at");
    let canonical_url = str_field(tweet, "url").unwrap_or_else(|| original_url.to_string());

    let mut attachments: Vec<SocialAttachment> = Vec::new();
    let mut seen_urls: HashSet<String> = HashSet::new();

    if let Some(media) = tweet.get("media") {
        // Handle unified `all` array first, then fall back to separate `photos`/`videos` arrays
        if let Some(all) = media.get("all").and_then(Value::as_array) {
            for (idx, item) in all.iter().enumerate() {
                if let Some(att) = parse_fxtwitter_media_item(item, idx) {
                    if seen_urls.insert(att.url.clone()) {
                        attachments.push(att);
                    }
                }
            }
        }
        if let Some(photos) = media.get("photos").and_then(Value::as_array) {
            for (idx, item) in photos.iter().enumerate() {
                if let Some(url) = str_field(item, "url") {
                    if seen_urls.insert(url.clone()) {
                        attachments.push(SocialAttachment {
                            id: format!("fx-photo-{}", idx + 1),
                            kind: SocialAttachmentKind::Image,
                            url,
                            thumbnail_url: None,
                            asset_id: None,
                            alt: str_field(item, "altText"),
                            width: u32_field(item, "width"),
                            height: u32_field(item, "height"),
                            duration_sec: None,
                        });
                    }
                }
            }
        }
        if let Some(videos) = media.get("videos").and_then(Value::as_array) {
            for (idx, item) in videos.iter().enumerate() {
                if let Some(url) = str_field(item, "url") {
                    if seen_urls.insert(url.clone()) {
                        attachments.push(SocialAttachment {
                            id: format!("fx-video-{}", idx + 1),
                            kind: SocialAttachmentKind::Video,
                            url,
                            thumbnail_url: str_field(item, "thumbnail_url"),
                            asset_id: None,
                            alt: None,
                            width: u32_field(item, "width"),
                            height: u32_field(item, "height"),
                            duration_sec: f64_field(item, "duration"),
                        });
                    }
                }
            }
        }
    }

    if text.is_empty() && attachments.is_empty() {
        return None;
    }

    let mut tags = vec!["twitter".to_string()];
    if attachments
        .iter()
        .any(|a| a.kind == SocialAttachmentKind::Video)
    {
        tags.push("video".to_string());
    }
    if attachments
        .iter()
        .any(|a| a.kind == SocialAttachmentKind::Image)
    {
        tags.push("images".to_string());
    }

    Some(PostNodeData {
        platform: SocialPlatform::Twitter,
        url: canonical_url,
        author_name,
        author_handle: format!("@{}", screen_name.trim_start_matches('@')),
        author_avatar,
        title: None,
        text,
        published_at,
        attachments,
        note: String::new(),
        tags,
        fetched_at: Some(now_iso()),
    })
}

fn parse_fxtwitter_media_item(item: &Value, idx: usize) -> Option<SocialAttachment> {
    let url = str_field(item, "url")?;
    let media_type = str_field(item, "type").unwrap_or_default().to_ascii_lowercase();
    let kind = if media_type == "video" || media_type == "gif" {
        SocialAttachmentKind::Video
    } else {
        SocialAttachmentKind::Image
    };
    Some(SocialAttachment {
        id: format!("fx-media-{}", idx + 1),
        kind,
        url,
        thumbnail_url: str_field(item, "thumbnail_url"),
        asset_id: None,
        alt: str_field(item, "altText"),
        width: u32_field(item, "width"),
        height: u32_field(item, "height"),
        duration_sec: f64_field(item, "duration"),
    })
}

pub fn parse_vxtwitter_post(json: &Value, original_url: &str) -> Option<PostNodeData> {
    let screen_name = str_field(json, "user_screen_name")?;
    let author_name = str_field(json, "user_name").unwrap_or_else(|| screen_name.clone());
    let author_avatar = str_field(json, "user_profile_image_url");
    let text = str_field(json, "text").unwrap_or_default();
    let published_at = str_field(json, "date");
    let canonical_url = str_field(json, "tweetURL").unwrap_or_else(|| original_url.to_string());

    let mut attachments = Vec::new();
    if let Some(arr) = json.get("media_extended").and_then(Value::as_array) {
        for (idx, item) in arr.iter().enumerate() {
            let Some(url) = str_field(item, "url") else {
                continue;
            };
            let kind = match str_field(item, "type").as_deref() {
                Some("video") | Some("gif") => SocialAttachmentKind::Video,
                _ => SocialAttachmentKind::Image,
            };
            let size = item.get("size");
            let duration_sec = f64_field(item, "duration_millis").map(|ms| ms / 1000.0);
            attachments.push(SocialAttachment {
                id: format!("vx-media-{}", idx + 1),
                kind,
                url,
                thumbnail_url: str_field(item, "thumbnail_url"),
                asset_id: None,
                alt: str_field(item, "altText"),
                width: size.and_then(|s| u32_field(s, "width")),
                height: size.and_then(|s| u32_field(s, "height")),
                duration_sec,
            });
        }
    }

    if text.is_empty() && attachments.is_empty() {
        return None;
    }

    Some(PostNodeData {
        platform: SocialPlatform::Twitter,
        url: canonical_url,
        author_name,
        author_handle: format!("@{}", screen_name.trim_start_matches('@')),
        author_avatar,
        title: None,
        text,
        published_at,
        attachments,
        note: String::new(),
        tags: vec!["twitter".into(), "post".into()],
        fetched_at: Some(now_iso()),
    })
}

// ============================================================================
// Twitter / X Account Importer (FxTwitter Profile + Syndication Timeline)
// ============================================================================

async fn fetch_twitter_creator(
    client: &reqwest::Client,
    classified: &ClassifiedSocialUrl,
) -> Option<CreatorNodeData> {
    let handle_raw = classified.handle.as_deref()?.trim_start_matches('@');
    let profile_url = format!("https://api.fxtwitter.com/{handle_raw}");

    let profile_json = match client
        .get(&profile_url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => resp.json::<Value>().await.ok(),
        _ => None,
    };

    // Best-effort public timeline fetch for recent posts & media attachments
    let syndication_url =
        format!("https://syndication.twitter.com/srv/timeline-profile/screen-name/{handle_raw}");
    let syndication_html = match client
        .get(&syndication_url)
        .header(reqwest::header::ACCEPT, "text/html")
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => resp.text().await.ok(),
        _ => None,
    };

    let (posts, attachments) = syndication_html
        .as_deref()
        .map(|html| parse_twitter_syndication_timeline(html, handle_raw))
        .unwrap_or_default();

    let Some(pjson) = profile_json else {
        if posts.is_empty() {
            return None;
        }
        return Some(CreatorNodeData {
            platform: SocialPlatform::Twitter,
            url: classified.normalized_url.clone(),
            name: handle_raw.to_string(),
            handle: format!("@{handle_raw}"),
            avatar_url: None,
            banner_url: None,
            bio: String::new(),
            summary: synthesize_creator_summary("", &posts, None),
            ai_notes: String::new(),
            posts,
            attachments,
            tags: vec!["twitter".into(), "creator".into()],
            expanded: Some(false),
            stats_label: None,
            fetched_at: Some(now_iso()),
        });
    };

    parse_fxtwitter_creator(&pjson, &classified.normalized_url, posts, attachments)
}

pub fn parse_fxtwitter_creator(
    json: &Value,
    original_url: &str,
    posts: Vec<CreatorPostSummary>,
    attachments: Vec<SocialAttachment>,
) -> Option<CreatorNodeData> {
    let user = json.get("user").unwrap_or(json);
    let screen_name = str_field(user, "screen_name")?;
    let name = str_field(user, "name").unwrap_or_else(|| screen_name.clone());
    let bio = str_field(user, "description").unwrap_or_default();
    let avatar_url = str_field(user, "avatar_url");
    let banner_url = str_field(user, "banner_url");
    let followers = u64_field(user, "followers");
    let tweets = u64_field(user, "tweets");

    let stats_label = match (followers, tweets) {
        (Some(f), Some(t)) => Some(format!(
            "{} followers · {} posts",
            format_compact_count(f),
            format_compact_count(t)
        )),
        (Some(f), None) => Some(format!("{} followers", format_compact_count(f))),
        (None, Some(t)) => Some(format!("{} posts", format_compact_count(t))),
        (None, None) => None,
    };

    let summary = synthesize_creator_summary(&bio, &posts, Some(&name));
    let mut tags = vec!["twitter".to_string(), "creator".to_string()];
    if !attachments.is_empty() {
        tags.push("media".to_string());
    }

    Some(CreatorNodeData {
        platform: SocialPlatform::Twitter,
        url: str_field(user, "url").unwrap_or_else(|| original_url.to_string()),
        name,
        handle: format!("@{}", screen_name.trim_start_matches('@')),
        avatar_url,
        banner_url,
        bio,
        summary,
        ai_notes: String::new(),
        posts,
        attachments,
        tags,
        expanded: Some(false),
        stats_label,
        fetched_at: Some(now_iso()),
    })
}

pub fn parse_twitter_syndication_timeline(
    html: &str,
    handle_no_at: &str,
) -> (Vec<CreatorPostSummary>, Vec<SocialAttachment>) {
    static NEXT_DATA_RE: OnceLock<Regex> = OnceLock::new();
    let re = NEXT_DATA_RE.get_or_init(|| {
        Regex::new(r#"(?is)<script[^>]+id=["']__NEXT_DATA__["'][^>]*>(.*?)</script>"#).unwrap()
    });
    let Some(raw_json) = re
        .captures(html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str())
    else {
        return (Vec::new(), Vec::new());
    };

    let Ok(val) = serde_json::from_str::<Value>(raw_json) else {
        return (Vec::new(), Vec::new());
    };

    let entries = val
        .pointer("/props/pageProps/timeline/entries")
        .and_then(Value::as_array);
    let Some(entries) = entries else {
        return (Vec::new(), Vec::new());
    };

    let mut posts = Vec::new();
    let mut all_attachments = Vec::new();
    let mut seen_urls = HashSet::new();

    for entry in entries.iter().take(12) {
        let Some(tweet) = entry.pointer("/content/tweet") else {
            continue;
        };
        let id_str = str_field(tweet, "id_str").unwrap_or_else(|| format!("tw-{}", posts.len() + 1));
        let text = str_field(tweet, "full_text")
            .or_else(|| str_field(tweet, "text"))
            .unwrap_or_default();
        let published_at = str_field(tweet, "created_at");
        let tweet_user = tweet
            .pointer("/user/screen_name")
            .and_then(Value::as_str)
            .unwrap_or(handle_no_at);
        let url = format!("https://x.com/{tweet_user}/status/{id_str}");

        let mut post_atts = Vec::new();
        if let Some(media) = tweet
            .pointer("/extended_entities/media")
            .or_else(|| tweet.pointer("/entities/media"))
            .and_then(Value::as_array)
        {
            for (idx, m) in media.iter().enumerate() {
                let mtype = str_field(m, "type").unwrap_or_default();
                let thumb = str_field(m, "media_url_https");
                let (kind, media_url, duration_sec) = if mtype == "video" || mtype == "animated_gif" {
                    let best_mp4 = m
                        .pointer("/video_info/variants")
                        .and_then(Value::as_array)
                        .and_then(|vars| {
                            vars.iter()
                                .filter(|v| {
                                    str_field(v, "content_type").as_deref() == Some("video/mp4")
                                })
                                .max_by_key(|v| u64_field(v, "bitrate").unwrap_or(0))
                                .and_then(|v| str_field(v, "url"))
                        })
                        .or_else(|| thumb.clone());
                    let dur = m
                        .pointer("/video_info/duration_millis")
                        .and_then(Value::as_f64)
                        .map(|ms| ms / 1000.0);
                    (SocialAttachmentKind::Video, best_mp4, dur)
                } else {
                    (SocialAttachmentKind::Image, thumb.clone(), None)
                };

                if let Some(u) = media_url {
                    let att = SocialAttachment {
                        id: format!("syn-{id_str}-{}", idx + 1),
                        kind,
                        url: u.clone(),
                        thumbnail_url: if kind == SocialAttachmentKind::Video {
                            thumb
                        } else {
                            None
                        },
                        asset_id: None,
                        alt: str_field(m, "ext_alt_text"),
                        width: m
                            .pointer("/original_info/width")
                            .and_then(Value::as_u64)
                            .and_then(|v| u32::try_from(v).ok()),
                        height: m
                            .pointer("/original_info/height")
                            .and_then(Value::as_u64)
                            .and_then(|v| u32::try_from(v).ok()),
                        duration_sec,
                    };
                    if all_attachments.len() < 8 && seen_urls.insert(u) {
                        all_attachments.push(att.clone());
                    }
                    post_atts.push(att);
                }
            }
        }

        if !text.is_empty() || !post_atts.is_empty() {
            posts.push(CreatorPostSummary {
                id: id_str,
                url,
                title: None,
                text: truncate_clean(&text, 240),
                published_at,
                attachments: post_atts,
            });
        }
        if posts.len() >= 6 {
            break;
        }
    }

    (posts, all_attachments)
}

// ============================================================================
// ArtStation Artist & Artwork Post Importers
// ============================================================================

async fn fetch_artstation_creator(
    client: &reqwest::Client,
    classified: &ClassifiedSocialUrl,
) -> Option<CreatorNodeData> {
    let username = classified.handle.as_deref()?.trim_start_matches('@');
    let user_url = format!("https://www.artstation.com/users/{username}.json");
    let projects_url = format!("https://www.artstation.com/users/{username}/projects.json?page=1");

    let user_resp = client
        .get(&user_url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .ok()?;
    if !user_resp.status().is_success() {
        return None;
    }
    let user_json: Value = user_resp.json().await.ok()?;

    let projects_json = match client
        .get(&projects_url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => resp.json::<Value>().await.ok(),
        _ => None,
    };

    parse_artstation_creator(&user_json, projects_json.as_ref(), &classified.normalized_url)
}

pub fn parse_artstation_creator(
    user_json: &Value,
    projects_json: Option<&Value>,
    original_url: &str,
) -> Option<CreatorNodeData> {
    let username = str_field(user_json, "username")?;
    let name = str_field(user_json, "full_name").unwrap_or_else(|| username.clone());
    let headline = str_field(user_json, "headline").unwrap_or_default();
    let summary_raw = str_field(user_json, "summary").unwrap_or_default();
    let bio = if !summary_raw.is_empty() {
        strip_html_clean(&summary_raw)
    } else {
        headline.clone()
    };

    let avatar_url = str_field(user_json, "large_avatar_url")
        .or_else(|| str_field(user_json, "medium_avatar_url"))
        .or_else(|| str_field(user_json, "small_avatar_url"));
    let banner_url = str_field(user_json, "default_cover_url");

    let followers = u64_field(user_json, "followers_count");
    let projects_count = u64_field(user_json, "projects_count");
    let stats_label = match (followers, projects_count) {
        (Some(f), Some(p)) => Some(format!(
            "{} followers · {} artworks",
            format_compact_count(f),
            format_compact_count(p)
        )),
        (Some(f), None) => Some(format!("{} followers", format_compact_count(f))),
        (None, Some(p)) => Some(format!("{} artworks", format_compact_count(p))),
        (None, None) => None,
    };

    let mut tags: Vec<String> = vec!["artstation".to_string()];
    let mut seen_tags: HashSet<String> = HashSet::from(["artstation".to_string()]);
    for list_key in ["software_items", "skills"] {
        if let Some(items) = user_json.get(list_key).and_then(Value::as_array) {
            for item in items.iter().take(4) {
                if let Some(label) = str_field(item, "name") {
                    let slug = label.to_ascii_lowercase();
                    if seen_tags.insert(slug.clone()) && tags.len() < 6 {
                        tags.push(slug);
                    }
                }
            }
        }
    }

    let mut posts = Vec::new();
    let mut attachments = Vec::new();
    if let Some(proj_arr) = projects_json
        .and_then(|v| v.get("data"))
        .and_then(Value::as_array)
    {
        for proj in proj_arr.iter().take(8) {
            if proj.get("hide_as_adult").and_then(Value::as_bool) == Some(true) {
                continue;
            }
            let pid = str_field(proj, "hash_id")
                .or_else(|| u64_field(proj, "id").map(|n| n.to_string()))
                .unwrap_or_else(|| format!("as-proj-{}", posts.len() + 1));
            let title = str_field(proj, "title").unwrap_or_else(|| "Untitled Artwork".to_string());
            let permalink = str_field(proj, "permalink")
                .unwrap_or_else(|| format!("https://www.artstation.com/artwork/{pid}"));
            let published_at = str_field(proj, "published_at");
            let cover = proj.get("cover");
            let thumb = cover.and_then(|c| {
                str_field(c, "medium_image_url")
                    .or_else(|| str_field(c, "thumb_url"))
                    .or_else(|| str_field(c, "small_square_url"))
            });

            let mut post_atts = Vec::new();
            if let Some(img_url) = thumb {
                let att = SocialAttachment {
                    id: format!("as-cover-{pid}"),
                    kind: SocialAttachmentKind::Image,
                    url: img_url,
                    thumbnail_url: None,
                    asset_id: None,
                    alt: Some(title.clone()),
                    width: None,
                    height: None,
                    duration_sec: None,
                };
                if attachments.len() < 8 {
                    attachments.push(att.clone());
                }
                post_atts.push(att);
            }

            if posts.len() < 6 {
                posts.push(CreatorPostSummary {
                    id: pid,
                    url: permalink,
                    title: Some(title.clone()),
                    text: title,
                    published_at,
                    attachments: post_atts,
                });
            }
        }
    }

    let summary_base = if !headline.is_empty() { &headline } else { &bio };
    let summary = synthesize_creator_summary(summary_base, &posts, Some(&name));

    Some(CreatorNodeData {
        platform: SocialPlatform::Artstation,
        url: str_field(user_json, "permalink").unwrap_or_else(|| original_url.to_string()),
        name,
        handle: format!("@{}", username.trim_start_matches('@')),
        avatar_url,
        banner_url,
        bio,
        summary,
        ai_notes: String::new(),
        posts,
        attachments,
        tags,
        expanded: Some(false),
        stats_label,
        fetched_at: Some(now_iso()),
    })
}

async fn fetch_artstation_post(
    client: &reqwest::Client,
    classified: &ClassifiedSocialUrl,
) -> Option<PostNodeData> {
    let hash = classified.post_id.as_deref()?;
    let url = format!("https://www.artstation.com/projects/{hash}.json");
    let resp = client
        .get(&url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: Value = resp.json().await.ok()?;
    parse_artstation_post(&json, &classified.normalized_url)
}

pub fn parse_artstation_post(json: &Value, original_url: &str) -> Option<PostNodeData> {
    let title = str_field(json, "title")?;
    let raw_desc = str_field(json, "description").unwrap_or_default();
    let text = strip_html_clean(&raw_desc);
    let permalink = str_field(json, "permalink").unwrap_or_else(|| original_url.to_string());
    let published_at = str_field(json, "published_at");

    let user = json.get("user");
    let username = user
        .and_then(|u| str_field(u, "username"))
        .unwrap_or_else(|| "artist".to_string());
    let author_name = user
        .and_then(|u| str_field(u, "full_name"))
        .unwrap_or_else(|| username.clone());
    let author_avatar = user.and_then(|u| {
        str_field(u, "medium_avatar_url").or_else(|| str_field(u, "small_avatar_url"))
    });

    let mut attachments = Vec::new();
    let mut seen = HashSet::new();
    if let Some(assets) = json.get("assets").and_then(Value::as_array) {
        for (idx, asset) in assets.iter().enumerate() {
            let asset_type = str_field(asset, "asset_type")
                .unwrap_or_default()
                .to_ascii_lowercase();
            let img_url = str_field(asset, "image_url");
            let alt = str_field(asset, "title_formatted")
                .or_else(|| str_field(asset, "title"))
                .map(|s| strip_html_clean(&s))
                .filter(|s| !s.is_empty());
            let width = u32_field(asset, "width");
            let height = u32_field(asset, "height");

            if asset_type == "video_clip" || asset_type == "video" {
                let embed_src = str_field(asset, "player_embedded")
                    .as_deref()
                    .and_then(extract_first_url_src);
                let video_url = embed_src.or_else(|| img_url.clone());
                if let Some(u) = video_url {
                    if seen.insert(u.clone()) {
                        attachments.push(SocialAttachment {
                            id: format!("as-asset-{}", idx + 1),
                            kind: SocialAttachmentKind::Video,
                            url: u,
                            thumbnail_url: img_url,
                            asset_id: None,
                            alt,
                            width,
                            height,
                            duration_sec: None,
                        });
                    }
                }
            } else if let Some(u) = img_url {
                if seen.insert(u.clone()) {
                    attachments.push(SocialAttachment {
                        id: format!("as-asset-{}", idx + 1),
                        kind: SocialAttachmentKind::Image,
                        url: u,
                        thumbnail_url: None,
                        asset_id: None,
                        alt,
                        width,
                        height,
                        duration_sec: None,
                    });
                }
            }
        }
    }

    let mut tags = vec!["artstation".to_string()];
    let mut seen_tags: HashSet<String> = HashSet::from(["artstation".to_string()]);
    if let Some(raw_tags) = json.get("tags").and_then(Value::as_array) {
        for t in raw_tags.iter().take(4) {
            if let Some(s) = t.as_str() {
                let low = s.trim().to_ascii_lowercase();
                if !low.is_empty() && seen_tags.insert(low.clone()) {
                    tags.push(low);
                }
            }
        }
    }
    if let Some(sw) = json.get("software_items").and_then(Value::as_array) {
        for s in sw.iter().take(3) {
            if let Some(name) = str_field(s, "name") {
                let low = name.to_ascii_lowercase();
                if seen_tags.insert(low.clone()) && tags.len() < 7 {
                    tags.push(low);
                }
            }
        }
    }

    Some(PostNodeData {
        platform: SocialPlatform::Artstation,
        url: permalink,
        author_name,
        author_handle: format!("@{}", username.trim_start_matches('@')),
        author_avatar,
        title: Some(title),
        text,
        published_at,
        attachments,
        note: String::new(),
        tags,
        fetched_at: Some(now_iso()),
    })
}

// ============================================================================
// GitHub / YouTube / General OG Helpers & Fallbacks
// ============================================================================

async fn fetch_github_creator(
    client: &reqwest::Client,
    classified: &ClassifiedSocialUrl,
) -> Option<CreatorNodeData> {
    let user = classified.handle.as_deref()?.trim_start_matches('@');
    let api_url = format!("https://api.github.com/users/{user}");
    let resp = client
        .get(&api_url)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let val: Value = resp.json().await.ok()?;
    let login = str_field(&val, "login")?;
    let name = str_field(&val, "name").unwrap_or_else(|| login.clone());
    let bio = str_field(&val, "bio").unwrap_or_default();
    let avatar_url = str_field(&val, "avatar_url");
    let followers = u64_field(&val, "followers");
    let repos = u64_field(&val, "public_repos");
    let stats_label = match (followers, repos) {
        (Some(f), Some(r)) => Some(format!(
            "{} followers · {} repos",
            format_compact_count(f),
            format_compact_count(r)
        )),
        (Some(f), None) => Some(format!("{} followers", format_compact_count(f))),
        (None, Some(r)) => Some(format!("{} repos", format_compact_count(r))),
        (None, None) => None,
    };

    Some(CreatorNodeData {
        platform: SocialPlatform::Github,
        url: str_field(&val, "html_url").unwrap_or_else(|| classified.normalized_url.clone()),
        name: name.clone(),
        handle: format!("@{login}"),
        avatar_url,
        banner_url: None,
        summary: synthesize_creator_summary(&bio, &[], Some(&name)),
        bio,
        ai_notes: String::new(),
        posts: Vec::new(),
        attachments: Vec::new(),
        tags: vec!["github".into(), "creator".into()],
        expanded: Some(false),
        stats_label,
        fetched_at: Some(now_iso()),
    })
}

async fn fetch_youtube_oembed_post(
    client: &reqwest::Client,
    classified: &ClassifiedSocialUrl,
) -> Option<PostNodeData> {
    let mut endpoint = Url::parse("https://www.youtube.com/oembed").ok()?;
    endpoint
        .query_pairs_mut()
        .append_pair("url", &classified.normalized_url)
        .append_pair("format", "json");
    let resp = client.get(endpoint).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let val: Value = resp.json().await.ok()?;
    let title = str_field(&val, "title")?;
    let author_name = str_field(&val, "author_name").unwrap_or_else(|| "YouTube".to_string());
    let author_handle = str_field(&val, "author_url")
        .and_then(|u| Url::parse(&u).ok())
        .and_then(|u| u.path_segments()?.next_back().map(ToString::to_string))
        .map(|seg| {
            if seg.starts_with('@') {
                seg
            } else {
                format!("@{seg}")
            }
        })
        .unwrap_or_else(|| format!("@{}", author_name.replace(' ', "")));

    let mut attachments = Vec::new();
    if let Some(thumb) = str_field(&val, "thumbnail_url") {
        attachments.push(SocialAttachment {
            id: "yt-video-1".into(),
            kind: SocialAttachmentKind::Video,
            url: classified.normalized_url.clone(),
            thumbnail_url: Some(thumb),
            asset_id: None,
            alt: Some(title.clone()),
            width: u32_field(&val, "thumbnail_width"),
            height: u32_field(&val, "thumbnail_height"),
            duration_sec: None,
        });
    }

    Some(PostNodeData {
        platform: SocialPlatform::Youtube,
        url: classified.normalized_url.clone(),
        author_name,
        author_handle,
        author_avatar: None,
        title: Some(title.clone()),
        text: title,
        published_at: None,
        attachments,
        note: String::new(),
        tags: vec!["youtube".into(), "video".into()],
        fetched_at: Some(now_iso()),
    })
}

async fn creator_from_og_fallback(classified: &ClassifiedSocialUrl) -> Option<CreatorNodeData> {
    let meta = fetch_link_metadata(classified.normalized_url.clone())
        .await
        .ok()?;
    // Only treat as live if we actually extracted a meaningful description or preview image
    if meta.description == classified.normalized_url && meta.preview_image.is_none() {
        return None;
    }
    let handle = classified
        .handle
        .clone()
        .unwrap_or_else(|| "@creator".to_string());
    let name = meta
        .author
        .clone()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            meta.title
                .split(['|', '—', '–', '·'])
                .next()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| handle.trim_start_matches('@'))
                .to_string()
        });
    let mut attachments = Vec::new();
    if let Some(img) = meta.preview_image {
        attachments.push(SocialAttachment {
            id: "og-thumb-1".into(),
            kind: SocialAttachmentKind::Image,
            url: img,
            thumbnail_url: None,
            asset_id: None,
            alt: Some(name.clone()),
            width: None,
            height: None,
            duration_sec: None,
        });
    }
    Some(CreatorNodeData {
        platform: classified.platform,
        url: classified.normalized_url.clone(),
        name: name.clone(),
        handle,
        avatar_url: None,
        banner_url: None,
        summary: synthesize_creator_summary(&meta.description, &[], Some(&name)),
        bio: meta.description,
        ai_notes: String::new(),
        posts: Vec::new(),
        attachments,
        tags: vec![classified.platform.short_code().to_string(), "creator".into()],
        expanded: Some(false),
        stats_label: meta.site_name,
        fetched_at: Some(now_iso()),
    })
}

async fn post_from_og_fallback(classified: &ClassifiedSocialUrl) -> Option<PostNodeData> {
    let meta = fetch_link_metadata(classified.normalized_url.clone())
        .await
        .ok()?;
    if meta.description == classified.normalized_url && meta.preview_image.is_none() {
        return None;
    }
    let mut attachments = Vec::new();
    if let Some(img) = meta.preview_image {
        attachments.push(SocialAttachment {
            id: "og-media-1".into(),
            kind: if classified.platform == SocialPlatform::Youtube {
                SocialAttachmentKind::Video
            } else {
                SocialAttachmentKind::Image
            },
            url: if classified.platform == SocialPlatform::Youtube {
                classified.normalized_url.clone()
            } else {
                img.clone()
            },
            thumbnail_url: if classified.platform == SocialPlatform::Youtube {
                Some(img)
            } else {
                None
            },
            asset_id: None,
            alt: Some(meta.title.clone()),
            width: None,
            height: None,
            duration_sec: None,
        });
    }
    let author_name = meta
        .author
        .or_else(|| meta.site_name.clone())
        .unwrap_or_else(|| classified.platform.short_code().to_string());
    let author_handle = classified
        .handle
        .clone()
        .unwrap_or_else(|| format!("@{}", author_name.to_ascii_lowercase().replace(' ', "")));

    Some(PostNodeData {
        platform: classified.platform,
        url: classified.normalized_url.clone(),
        author_name,
        author_handle,
        author_avatar: None,
        title: Some(meta.title),
        text: meta.description,
        published_at: None,
        attachments,
        note: String::new(),
        tags: vec![classified.platform.short_code().to_string(), "post".into()],
        fetched_at: Some(now_iso()),
    })
}

pub fn fallback_creator_result(classified: &ClassifiedSocialUrl) -> SocialImportResult {
    let handle = classified
        .handle
        .clone()
        .unwrap_or_else(|| "@creator".to_string());
    let clean_name = handle.trim_start_matches('@').to_string();
    let platform_label = platform_display_name(classified.platform);

    SocialImportResult {
        kind: SocialKind::Creator,
        platform: classified.platform,
        creator: Some(CreatorNodeData {
            platform: classified.platform,
            url: classified.normalized_url.clone(),
            name: clean_name,
            handle: handle.clone(),
            avatar_url: None,
            banner_url: None,
            bio: format!("{platform_label} creator profile ({handle})."),
            summary: format!(
                "{platform_label} creator {handle} — add style notes or drop reference posts below."
            ),
            ai_notes: String::new(),
            posts: Vec::new(),
            attachments: Vec::new(),
            tags: vec![classified.platform.short_code().to_string(), "creator".into()],
            expanded: Some(false),
            stats_label: Some(platform_label.to_string()),
            fetched_at: Some(now_iso()),
        }),
        post: None,
        link: None,
        source: SocialImportSource::Fallback,
    }
}

pub fn fallback_post_result(classified: &ClassifiedSocialUrl) -> SocialImportResult {
    let platform_label = platform_display_name(classified.platform);
    let handle = classified
        .handle
        .clone()
        .unwrap_or_else(|| format!("@{}", classified.platform.short_code()));
    let author_name = handle.trim_start_matches('@').to_string();
    let title = classified
        .post_id
        .as_deref()
        .map(|id| format!("{platform_label} Reference ({id})"));

    SocialImportResult {
        kind: SocialKind::Post,
        platform: classified.platform,
        creator: None,
        post: Some(PostNodeData {
            platform: classified.platform,
            url: classified.normalized_url.clone(),
            author_name,
            author_handle: handle,
            author_avatar: None,
            title,
            text: format!("Saved {platform_label} post reference ({}).", classified.normalized_url),
            published_at: None,
            attachments: Vec::new(),
            note: String::new(),
            tags: vec![classified.platform.short_code().to_string(), "post".into()],
            fetched_at: Some(now_iso()),
        }),
        link: None,
        source: SocialImportSource::Fallback,
    }
}

// ============================================================================
// Formatting & Parsing Utilities
// ============================================================================

fn platform_display_name(p: SocialPlatform) -> &'static str {
    match p {
        SocialPlatform::Twitter => "X (Twitter)",
        SocialPlatform::Artstation => "ArtStation",
        SocialPlatform::Dribbble => "Dribbble",
        SocialPlatform::Behance => "Behance",
        SocialPlatform::Github => "GitHub",
        SocialPlatform::Youtube => "YouTube",
        SocialPlatform::Web => "Web",
    }
}

fn synthesize_creator_summary(
    bio: &str,
    posts: &[CreatorPostSummary],
    fallback_name: Option<&str>,
) -> String {
    let clean_bio = collapse_ws(bio);
    if !clean_bio.is_empty() {
        return truncate_clean(&clean_bio, 160);
    }
    if let Some(first) = posts.first() {
        let piece = first
            .title
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&first.text);
        let clean = collapse_ws(piece);
        if !clean.is_empty() {
            return truncate_clean(&format!("Recent work: {clean}"), 160);
        }
    }
    match fallback_name {
        Some(name) if !name.is_empty() => format!("Creator reference profile for {name}."),
        _ => "Saved creator profile reference.".to_string(),
    }
}

fn format_compact_count(n: u64) -> String {
    if n >= 1_000_000 {
        format!("{:.1}M", n as f64 / 1_000_000.0)
    } else if n >= 1_000 {
        format!("{:.1}K", n as f64 / 1_000.0)
    } else {
        n.to_string()
    }
}

fn str_field(obj: &Value, key: &str) -> Option<String> {
    obj.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn u32_field(obj: &Value, key: &str) -> Option<u32> {
    obj.get(key)
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok())
}

fn u64_field(obj: &Value, key: &str) -> Option<u64> {
    obj.get(key).and_then(Value::as_u64)
}

fn f64_field(obj: &Value, key: &str) -> Option<f64> {
    obj.get(key).and_then(Value::as_f64)
}

fn strip_html_clean(html: &str) -> String {
    static BR_RE: OnceLock<Regex> = OnceLock::new();
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    let br_re = BR_RE.get_or_init(|| Regex::new(r"(?i)<(?:br\s*/?|/p)>").unwrap());
    let tag_re = TAG_RE.get_or_init(|| Regex::new(r"(?s)<[^>]*>").unwrap());
    let spaced = br_re.replace_all(html, " ");
    let stripped = tag_re.replace_all(&spaced, "");
    let decoded = stripped
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ");
    collapse_ws(&decoded)
}

fn extract_first_url_src(html: &str) -> Option<String> {
    static SRC_RE: OnceLock<Regex> = OnceLock::new();
    let re = SRC_RE.get_or_init(|| Regex::new(r#"(?i)\bsrc=["'](https?://[^"']+)["']"#).unwrap());
    re.captures(html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

fn collapse_ws(input: &str) -> String {
    input.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate_clean(input: &str, max_chars: usize) -> String {
    let trimmed = input.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn classifies_all_supported_platforms_and_reserved_routes() {
        let x_post = classify_social_url("https://x.com/kurovectors/status/184210948271001").unwrap();
        assert_eq!(x_post.kind, SocialKind::Post);
        assert_eq!(x_post.platform, SocialPlatform::Twitter);
        assert_eq!(x_post.handle.as_deref(), Some("@kurovectors"));
        assert_eq!(x_post.post_id.as_deref(), Some("184210948271001"));

        let x_acc = classify_social_url("https://twitter.com/471bit").unwrap();
        assert_eq!(x_acc.kind, SocialKind::Creator);
        assert_eq!(x_acc.platform, SocialPlatform::Twitter);
        assert_eq!(x_acc.handle.as_deref(), Some("@471bit"));

        let x_reserved = classify_social_url("https://x.com/explore").unwrap();
        assert_eq!(x_reserved.kind, SocialKind::Link);

        let as_art = classify_social_url("https://www.artstation.com/artwork/xYz99A").unwrap();
        assert_eq!(as_art.kind, SocialKind::Post);
        assert_eq!(as_art.platform, SocialPlatform::Artstation);
        assert_eq!(as_art.post_id.as_deref(), Some("xYz99A"));

        let as_user_path = classify_social_url("https://www.artstation.com/minastudio").unwrap();
        assert_eq!(as_user_path.kind, SocialKind::Creator);
        assert_eq!(as_user_path.platform, SocialPlatform::Artstation);
        assert_eq!(as_user_path.handle.as_deref(), Some("@minastudio"));

        let as_user_sub = classify_social_url("https://minastudio.artstation.com/").unwrap();
        assert_eq!(as_user_sub.kind, SocialKind::Creator);
        assert_eq!(as_user_sub.platform, SocialPlatform::Artstation);
        assert_eq!(as_user_sub.handle.as_deref(), Some("@minastudio"));

        let as_sub_proj =
            classify_social_url("https://minastudio.artstation.com/projects/99AbC").unwrap();
        assert_eq!(as_sub_proj.kind, SocialKind::Post);
        assert_eq!(as_sub_proj.platform, SocialPlatform::Artstation);
        assert_eq!(as_sub_proj.handle.as_deref(), Some("@minastudio"));
        assert_eq!(as_sub_proj.post_id.as_deref(), Some("99AbC"));

        let dr_shot = classify_social_url("https://dribbble.com/shots/24123456-HUD").unwrap();
        assert_eq!(dr_shot.kind, SocialKind::Post);
        assert_eq!(dr_shot.platform, SocialPlatform::Dribbble);

        let bh_gal = classify_social_url("https://www.behance.net/gallery/12345/Icon-Kit").unwrap();
        assert_eq!(bh_gal.kind, SocialKind::Post);
        assert_eq!(bh_gal.platform, SocialPlatform::Behance);

        let yt_vid = classify_social_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ").unwrap();
        assert_eq!(yt_vid.kind, SocialKind::Post);
        assert_eq!(yt_vid.platform, SocialPlatform::Youtube);
        assert_eq!(yt_vid.post_id.as_deref(), Some("dQw4w9WgXcQ"));

        let yt_chan = classify_social_url("https://www.youtube.com/@RobloxDev").unwrap();
        assert_eq!(yt_chan.kind, SocialKind::Creator);
        assert_eq!(yt_chan.platform, SocialPlatform::Youtube);

        let gh_user = classify_social_url("https://github.com/tauri-apps").unwrap();
        assert_eq!(gh_user.kind, SocialKind::Creator);
        assert_eq!(gh_user.platform, SocialPlatform::Github);

        let gh_repo = classify_social_url("https://github.com/tauri-apps/tauri").unwrap();
        assert_eq!(gh_repo.kind, SocialKind::Link);
        assert_eq!(gh_repo.platform, SocialPlatform::Web);
    }

    #[test]
    fn parses_fxtwitter_post_with_images_and_video() {
        let payload = json!({
            "code": 200,
            "tweet": {
                "url": "https://x.com/kurovectors/status/12345",
                "text": "Fresh Roblox shop icon pack breakdown with turntable clip!",
                "created_at": "Fri Dec 12 10:00:00 +0000 2026",
                "author": {
                    "name": "Kuro Vectors",
                    "screen_name": "kurovectors",
                    "avatar_url": "https://pbs.twimg.com/avatar.jpg"
                },
                "media": {
                    "photos": [
                        {
                            "url": "https://pbs.twimg.com/media/sheet1.png",
                            "width": 1200,
                            "height": 800,
                            "altText": "HUD Icon Sheet"
                        }
                    ],
                    "videos": [
                        {
                            "url": "https://video.twimg.com/clip.mp4",
                            "thumbnail_url": "https://pbs.twimg.com/thumb.jpg",
                            "width": 1280,
                            "height": 720,
                            "duration": 14.5
                        }
                    ]
                }
            }
        });

        let post = parse_fxtwitter_post(&payload, "https://x.com/kurovectors/status/12345")
            .expect("should parse fxtwitter payload");
        assert_eq!(post.author_name, "Kuro Vectors");
        assert_eq!(post.author_handle, "@kurovectors");
        assert_eq!(post.attachments.len(), 2);
        assert_eq!(post.attachments[0].kind, SocialAttachmentKind::Image);
        assert_eq!(post.attachments[0].alt.as_deref(), Some("HUD Icon Sheet"));
        assert_eq!(post.attachments[1].kind, SocialAttachmentKind::Video);
        assert_eq!(post.attachments[1].duration_sec, Some(14.5));
        assert_eq!(
            post.attachments[1].thumbnail_url.as_deref(),
            Some("https://pbs.twimg.com/thumb.jpg")
        );
    }

    #[test]
    fn parses_artstation_creator_and_projects_json() {
        let user_json = json!({
            "username": "minastudio",
            "full_name": "Mina Studio",
            "headline": "Stylized 3D & Voxel Environment Artist",
            "summary": "<p>Building crisp <strong>hand-painted</strong> &amp; voxel game props.</p>",
            "large_avatar_url": "https://cdna.artstation.com/avatar.jpg",
            "followers_count": 12400,
            "projects_count": 38,
            "software_items": [{ "name": "Blender" }, { "name": "Substance Painter" }],
            "skills": [{ "name": "Voxel Art" }]
        });
        let projects_json = json!({
            "data": [
                {
                    "hash_id": "abc111",
                    "title": "Lobby Prop Pack",
                    "permalink": "https://www.artstation.com/artwork/abc111",
                    "published_at": "2026-12-01T10:00:00Z",
                    "hide_as_adult": false,
                    "cover": { "medium_image_url": "https://cdna.artstation.com/cover1.jpg" }
                },
                {
                    "hash_id": "def222",
                    "title": "HUD Badge Set",
                    "permalink": "https://www.artstation.com/artwork/def222",
                    "published_at": "2026-11-20T10:00:00Z",
                    "hide_as_adult": false,
                    "cover": { "thumb_url": "https://cdna.artstation.com/cover2.jpg" }
                }
            ]
        });

        let creator = parse_artstation_creator(
            &user_json,
            Some(&projects_json),
            "https://www.artstation.com/minastudio",
        )
        .expect("should parse ArtStation artist");
        assert_eq!(creator.name, "Mina Studio");
        assert_eq!(creator.handle, "@minastudio");
        assert_eq!(creator.stats_label.as_deref(), Some("12.4K followers · 38 artworks"));
        assert_eq!(creator.posts.len(), 2);
        assert_eq!(creator.attachments.len(), 2);
        assert!(creator.tags.contains(&"blender".to_string()));
        assert!(creator.bio.contains("hand-painted & voxel game props."));
    }

    #[test]
    fn parses_artstation_artwork_post_with_images_and_video() {
        let project_json = json!({
            "title": "Voxel Island Diorama",
            "description": "<p>Clean daylight lighting study &amp; trim sheet breakdown.</p>",
            "permalink": "https://www.artstation.com/artwork/abc111",
            "published_at": "2026-12-01T10:00:00Z",
            "user": {
                "username": "minastudio",
                "full_name": "Mina Studio",
                "medium_avatar_url": "https://cdna.artstation.com/avatar.jpg"
            },
            "tags": ["Voxel", "Stylized"],
            "software_items": [{ "name": "Blender" }],
            "assets": [
                {
                    "asset_type": "image",
                    "image_url": "https://cdna.artstation.com/hero.jpg",
                    "width": 1920,
                    "height": 1080,
                    "title_formatted": "<p>Hero Beauty Render</p>"
                },
                {
                    "asset_type": "video_clip",
                    "image_url": "https://cdna.artstation.com/vid-thumb.jpg",
                    "player_embedded": "<iframe src=\"https://www.artstation.com/embed/12345\"></iframe>",
                    "width": 1280,
                    "height": 720
                }
            ]
        });

        let post = parse_artstation_post(&project_json, "https://www.artstation.com/artwork/abc111")
            .expect("should parse ArtStation artwork");
        assert_eq!(post.title.as_deref(), Some("Voxel Island Diorama"));
        assert_eq!(
            post.text,
            "Clean daylight lighting study & trim sheet breakdown."
        );
        assert_eq!(post.attachments.len(), 2);
        assert_eq!(post.attachments[0].kind, SocialAttachmentKind::Image);
        assert_eq!(post.attachments[0].alt.as_deref(), Some("Hero Beauty Render"));
        assert_eq!(post.attachments[1].kind, SocialAttachmentKind::Video);
        assert_eq!(post.attachments[1].url, "https://www.artstation.com/embed/12345");
        assert_eq!(
            post.attachments[1].thumbnail_url.as_deref(),
            Some("https://cdna.artstation.com/vid-thumb.jpg")
        );
    }

    #[test]
    fn constructs_clean_offline_fallbacks() {
        let c_creator = classify_social_url("https://x.com/kurovectors").unwrap();
        let res_creator = fallback_creator_result(&c_creator);
        assert_eq!(res_creator.source, SocialImportSource::Fallback);
        assert_eq!(res_creator.creator.as_ref().unwrap().handle, "@kurovectors");

        let c_post = classify_social_url("https://www.artstation.com/artwork/xyz99").unwrap();
        let res_post = fallback_post_result(&c_post);
        assert_eq!(res_post.source, SocialImportSource::Fallback);
        assert_eq!(res_post.post.as_ref().unwrap().platform, SocialPlatform::Artstation);
    }
}
