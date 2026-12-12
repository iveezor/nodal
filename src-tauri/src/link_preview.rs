use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::Duration;
use url::Url;

const MAX_HTML_BYTES: usize = 512 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(4);
const USER_AGENT: &str = "Mozilla/5.0 (compatible; NodalBot/0.1; +https://github.com/nodal-app/nodal)";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinkMetadata {
    pub url: String,
    pub title: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub handle: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub site_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub favicon_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_image: Option<String>,
    pub is_twitter: bool,
}

#[derive(Debug, Deserialize)]
struct TwitterOEmbedResponse {
    author_name: Option<String>,
    author_url: Option<String>,
    html: Option<String>,
}

pub fn normalize_http_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("URL cannot be empty".to_string());
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let parsed = Url::parse(&with_scheme).map_err(|e| format!("Invalid URL: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed),
        other => Err(format!("Unsupported URL scheme: {other}")),
    }
}

pub fn is_twitter_host(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    h == "x.com"
        || h == "twitter.com"
        || h.ends_with(".x.com")
        || h.ends_with(".twitter.com")
}

pub fn extract_twitter_handle(url: &Url) -> Option<String> {
    let host = url.host_str()?;
    if !is_twitter_host(host) {
        return None;
    }
    let first_seg = url.path_segments()?.next()?.trim();
    if first_seg.is_empty() {
        return None;
    }
    let lower = first_seg.to_ascii_lowercase();
    const RESERVED: &[&str] = &[
        "i",
        "intent",
        "share",
        "search",
        "explore",
        "home",
        "notifications",
        "messages",
        "settings",
        "hashtag",
        "compose",
        "login",
        "signup",
        "tos",
        "privacy",
    ];
    if RESERVED.contains(&lower.as_str()) {
        return None;
    }
    let cleaned = first_seg.trim_start_matches('@');
    if cleaned.is_empty() {
        None
    } else {
        Some(format!("@{cleaned}"))
    }
}

fn build_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .connect_timeout(Duration::from_secs(3))
        .redirect(reqwest::redirect::Policy::limited(5))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("Failed to construct HTTP client: {e}"))
}

fn fallback_metadata(parsed: &Url, is_twitter: bool, handle: Option<String>) -> LinkMetadata {
    let host = parsed
        .host_str()
        .unwrap_or("link")
        .trim_start_matches("www.")
        .to_string();
    let origin_favicon = parsed
        .origin()
        .ascii_serialization()
        .pipe_favicon(is_twitter);

    if is_twitter {
        let title = match &handle {
            Some(h) => format!("{h} on X"),
            None => "Post on X".to_string(),
        };
        let description = if parsed.path().contains("/status/") {
            format!("X / Twitter post reference ({})", parsed.as_str())
        } else if let Some(h) = &handle {
            format!("Creator profile {h} on X (Twitter)")
        } else {
            parsed.as_str().to_string()
        };
        return LinkMetadata {
            url: parsed.as_str().to_string(),
            title,
            description,
            author: handle.as_ref().map(|h| h.trim_start_matches('@').to_string()),
            handle,
            site_name: Some("X (Twitter)".to_string()),
            favicon_url: Some(origin_favicon),
            preview_image: None,
            is_twitter: true,
        };
    }

    let path_hint = parsed
        .path_segments()
        .and_then(|segs| segs.filter(|s| !s.is_empty()).last())
        .map(|seg| seg.replace(['-', '_'], " "));

    let title = match path_hint {
        Some(hint) if !hint.is_empty() => format!("{hint} — {host}"),
        _ => host.clone(),
    };

    LinkMetadata {
        url: parsed.as_str().to_string(),
        title,
        description: parsed.as_str().to_string(),
        author: None,
        handle: None,
        site_name: Some(host),
        favicon_url: Some(origin_favicon),
        preview_image: None,
        is_twitter: false,
    }
}

trait FaviconExt {
    fn pipe_favicon(self, is_twitter: bool) -> String;
}

impl FaviconExt for String {
    fn pipe_favicon(self, is_twitter: bool) -> String {
        if is_twitter {
            "https://abs.twimg.com/favicons/twitter.3.ico".to_string()
        } else if self == "null" || self.is_empty() {
            String::new()
        } else {
            format!("{self}/favicon.ico")
        }
    }
}

pub async fn fetch_link_metadata(raw_url: String) -> Result<LinkMetadata, String> {
    let parsed = normalize_http_url(&raw_url)?;
    let host = parsed.host_str().unwrap_or("");
    let is_twitter = is_twitter_host(host);
    let handle = extract_twitter_handle(&parsed);

    let client = match build_http_client() {
        Ok(c) => c,
        Err(_) => return Ok(fallback_metadata(&parsed, is_twitter, handle)),
    };

    if is_twitter {
        if let Some(meta) = fetch_twitter_oembed(&client, &parsed, handle.clone()).await {
            return Ok(meta);
        }
        return Ok(fallback_metadata(&parsed, true, handle));
    }

    match fetch_html_limited(&client, &parsed).await {
        Ok((final_url, html)) => Ok(parse_html_metadata(&final_url, &html)),
        Err(_) => Ok(fallback_metadata(&parsed, false, None)),
    }
}

async fn fetch_twitter_oembed(
    client: &reqwest::Client,
    parsed: &Url,
    initial_handle: Option<String>,
) -> Option<LinkMetadata> {
    // publish.twitter.com/oembed accepts twitter.com URLs reliably even for x.com links
    let mut oembed_target = parsed.clone();
    if let Some(host) = oembed_target.host_str() {
        if host.eq_ignore_ascii_case("x.com") || host.to_ascii_lowercase().ends_with(".x.com") {
            let _ = oembed_target.set_host(Some("twitter.com"));
        }
    }

    let mut endpoint = Url::parse("https://publish.twitter.com/oembed").ok()?;
    endpoint
        .query_pairs_mut()
        .append_pair("url", oembed_target.as_str())
        .append_pair("omit_script", "true");

    let resp = client.get(endpoint).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }

    let data: TwitterOEmbedResponse = resp.json().await.ok()?;
    let handle = initial_handle.or_else(|| {
        data.author_url
            .as_deref()
            .and_then(|u| Url::parse(u).ok())
            .and_then(|u| extract_twitter_handle(&u))
    });

    let author = data
        .author_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let tweet_text = data
        .html
        .as_deref()
        .and_then(extract_oembed_tweet_text)
        .unwrap_or_else(|| match (&author, &handle) {
            (Some(a), Some(h)) => format!("Post by {a} ({h}) on X"),
            (Some(a), None) => format!("Post by {a} on X"),
            _ => parsed.as_str().to_string(),
        });

    let title = match (&author, &handle) {
        (Some(a), Some(h)) => format!("{a} ({h})"),
        (Some(a), None) => a.clone(),
        (None, Some(h)) => format!("{h} on X"),
        (None, None) => "Post on X".to_string(),
    };

    Some(LinkMetadata {
        url: parsed.as_str().to_string(),
        title,
        description: truncate_clean(&tweet_text, 280),
        author,
        handle,
        site_name: Some("X (Twitter)".to_string()),
        favicon_url: Some("https://abs.twimg.com/favicons/twitter.3.ico".to_string()),
        preview_image: None,
        is_twitter: true,
    })
}

async fn fetch_html_limited(client: &reqwest::Client, url: &Url) -> Result<(Url, String), String> {
    let mut resp = client
        .get(url.as_str())
        .header(
            reqwest::header::ACCEPT,
            "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        )
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }

    let final_url = resp.url().clone();
    let mut buf = Vec::with_capacity(32 * 1024);
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        let remaining = MAX_HTML_BYTES.saturating_sub(buf.len());
        if remaining == 0 {
            break;
        }
        let take = chunk.len().min(remaining);
        buf.extend_from_slice(&chunk[..take]);
        if buf.len() >= MAX_HTML_BYTES {
            break;
        }
    }

    Ok((final_url, String::from_utf8_lossy(&buf).into_owned()))
}

pub fn extract_oembed_tweet_text(html: &str) -> Option<String> {
    static P_TAG_RE: OnceLock<Regex> = OnceLock::new();
    let p_re = P_TAG_RE.get_or_init(|| Regex::new(r"(?is)<p\b[^>]*>(.*?)</p>").unwrap());
    let inner = p_re
        .captures(html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str())
        .unwrap_or(html);
    let stripped = strip_html_tags(inner);
    let decoded = decode_html_entities(&stripped);
    let collapsed = collapse_whitespace(&decoded);
    if collapsed.is_empty() {
        None
    } else {
        Some(collapsed)
    }
}

pub fn parse_html_metadata(base_url: &Url, html: &str) -> LinkMetadata {
    let og_title = extract_meta_content(html, "property", "og:title")
        .or_else(|| extract_meta_content(html, "name", "twitter:title"));
    let doc_title = extract_title_tag(html);
    let title = og_title
        .or(doc_title)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            base_url
                .host_str()
                .unwrap_or(base_url.as_str())
                .trim_start_matches("www.")
                .to_string()
        });

    let description = extract_meta_content(html, "property", "og:description")
        .or_else(|| extract_meta_content(html, "name", "description"))
        .or_else(|| extract_meta_content(html, "name", "twitter:description"))
        .unwrap_or_default();

    let author = extract_meta_content(html, "name", "author")
        .or_else(|| extract_meta_content(html, "property", "article:author"));

    let site_name = extract_meta_content(html, "property", "og:site_name").or_else(|| {
        base_url
            .host_str()
            .map(|h| h.trim_start_matches("www.").to_string())
    });

    let preview_image = extract_meta_content(html, "property", "og:image")
        .or_else(|| extract_meta_content(html, "name", "twitter:image"))
        .and_then(|raw| resolve_url(base_url, &raw));

    let favicon_url = extract_favicon_href(html)
        .and_then(|raw| resolve_url(base_url, &raw))
        .or_else(|| {
            let origin = base_url.origin().ascii_serialization();
            if origin != "null" && !origin.is_empty() {
                Some(format!("{origin}/favicon.ico"))
            } else {
                None
            }
        });

    LinkMetadata {
        url: base_url.as_str().to_string(),
        title: truncate_clean(&title, 180),
        description: truncate_clean(&description, 320),
        author: author.map(|a| truncate_clean(&a, 100)),
        handle: None,
        site_name: site_name.map(|s| truncate_clean(&s, 80)),
        favicon_url,
        preview_image,
        is_twitter: false,
    }
}

fn resolve_url(base: &Url, raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    base.join(trimmed)
        .ok()
        .filter(|u| matches!(u.scheme(), "http" | "https"))
        .map(|u| u.to_string())
}

fn extract_title_tag(html: &str) -> Option<String> {
    static TITLE_RE: OnceLock<Regex> = OnceLock::new();
    let re = TITLE_RE.get_or_init(|| Regex::new(r"(?is)<title\b[^>]*>(.*?)</title>").unwrap());
    let raw = re.captures(html)?.get(1)?.as_str();
    let cleaned = collapse_whitespace(&decode_html_entities(&strip_html_tags(raw)));
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn extract_meta_content(html: &str, key_attr: &str, key_val: &str) -> Option<String> {
    static META_TAG_RE: OnceLock<Regex> = OnceLock::new();
    let re = META_TAG_RE.get_or_init(|| Regex::new(r"(?is)<meta\b[^>]*>").unwrap());
    for m in re.find_iter(html) {
        let tag = m.as_str();
        if let Some(attr) = extract_html_attr(tag, key_attr) {
            if attr.eq_ignore_ascii_case(key_val) {
                if let Some(content) = extract_html_attr(tag, "content") {
                    let cleaned = collapse_whitespace(&decode_html_entities(&content));
                    if !cleaned.is_empty() {
                        return Some(cleaned);
                    }
                }
            }
        }
    }
    None
}

fn extract_favicon_href(html: &str) -> Option<String> {
    static LINK_TAG_RE: OnceLock<Regex> = OnceLock::new();
    let re = LINK_TAG_RE.get_or_init(|| Regex::new(r"(?is)<link\b[^>]*>").unwrap());
    for m in re.find_iter(html) {
        let tag = m.as_str();
        if let Some(rel) = extract_html_attr(tag, "rel") {
            let rel_lower = rel.to_ascii_lowercase();
            if rel_lower.split_whitespace().any(|tok| tok == "icon")
                || rel_lower.contains("shortcut icon")
                || rel_lower.contains("apple-touch-icon")
            {
                if let Some(href) = extract_html_attr(tag, "href") {
                    let trimmed = decode_html_entities(href.trim());
                    if !trimmed.is_empty() {
                        return Some(trimmed);
                    }
                }
            }
        }
    }
    None
}

fn extract_html_attr(tag: &str, attr_name: &str) -> Option<String> {
    // Match double-quoted, single-quoted, or unquoted attribute value
    let pattern = format!(
        r#"(?is)\b{}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))"#,
        regex::escape(attr_name)
    );
    let re = Regex::new(&pattern).ok()?;
    let caps = re.captures(tag)?;
    let val = caps
        .get(1)
        .or_else(|| caps.get(2))
        .or_else(|| caps.get(3))?
        .as_str();
    Some(val.to_string())
}

fn strip_html_tags(input: &str) -> String {
    static BR_RE: OnceLock<Regex> = OnceLock::new();
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    let br_re = BR_RE.get_or_init(|| Regex::new(r"(?i)<br\s*/?>").unwrap());
    let tag_re = TAG_RE.get_or_init(|| Regex::new(r"(?s)<[^>]*>").unwrap());
    let with_spaces = br_re.replace_all(input, " ");
    tag_re.replace_all(&with_spaces, "").into_owned()
}

fn decode_html_entities(input: &str) -> String {
    static NUM_ENTITY_RE: OnceLock<Regex> = OnceLock::new();
    let num_re = NUM_ENTITY_RE
        .get_or_init(|| Regex::new(r"&#(?:x([0-9a-fA-F]+)|([0-9]+));").unwrap());

    let intermediate = num_re.replace_all(input, |caps: &regex::Captures| {
        let code = if let Some(hex) = caps.get(1) {
            u32::from_str_radix(hex.as_str(), 16).ok()
        } else if let Some(dec) = caps.get(2) {
            dec.as_str().parse::<u32>().ok()
        } else {
            None
        };
        code.and_then(char::from_u32)
            .map(|c| c.to_string())
            .unwrap_or_else(|| caps[0].to_string())
    });

    intermediate
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
        .replace("&mdash;", "—")
        .replace("&ndash;", "–")
        .replace("&hellip;", "…")
}

fn collapse_whitespace(input: &str) -> String {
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

    #[test]
    fn parses_twitter_and_x_handles() {
        let u1 = normalize_http_url("https://x.com/vector_artist/status/123456789").unwrap();
        assert!(is_twitter_host(u1.host_str().unwrap()));
        assert_eq!(
            extract_twitter_handle(&u1),
            Some("@vector_artist".to_string())
        );

        let u2 = normalize_http_url("https://twitter.com/RobloxDev").unwrap();
        assert!(is_twitter_host(u2.host_str().unwrap()));
        assert_eq!(extract_twitter_handle(&u2), Some("@RobloxDev".to_string()));

        let u3 = normalize_http_url("https://x.com/explore").unwrap();
        assert_eq!(extract_twitter_handle(&u3), None);
    }

    #[test]
    fn rejects_non_http_schemes() {
        assert!(normalize_http_url("file:///etc/passwd").is_err());
        assert!(normalize_http_url("javascript:alert(1)").is_err());
        assert!(normalize_http_url("   ").is_err());
    }

    #[test]
    fn parses_html_og_metadata_and_relative_assets() {
        let base = Url::parse("https://create.roblox.com/docs/ui").unwrap();
        let html = r#"
            <!doctype html>
            <html>
              <head>
                <title>Fallback Title</title>
                <meta content="UI Design &amp; Layout Guide" property="og:title" />
                <meta property="og:description" content="Build crisp HUDs &amp; icons for Roblox." />
                <meta property="og:site_name" content="Roblox Creator Hub" />
                <meta property="og:image" content="/assets/og-ui.png" />
                <link rel="shortcut icon" href="/static/favicon.svg" />
              </head>
            </html>
        "#;
        let meta = parse_html_metadata(&base, html);
        assert!(!meta.is_twitter);
        assert_eq!(meta.title, "UI Design & Layout Guide");
        assert_eq!(meta.description, "Build crisp HUDs & icons for Roblox.");
        assert_eq!(meta.site_name.as_deref(), Some("Roblox Creator Hub"));
        assert_eq!(
            meta.preview_image.as_deref(),
            Some("https://create.roblox.com/assets/og-ui.png")
        );
        assert_eq!(
            meta.favicon_url.as_deref(),
            Some("https://create.roblox.com/static/favicon.svg")
        );
    }

    #[test]
    fn extracts_oembed_blockquote_text() {
        let html = r#"<blockquote class="twitter-tweet"><p lang="en" dir="ltr">Fresh icon pack dropped &#x27;26!<br>Clean geometric strokes &amp; vector shapes.</p>&mdash; Studio Artist (@artist)</blockquote>"#;
        let text = extract_oembed_tweet_text(html).unwrap();
        assert_eq!(
            text,
            "Fresh icon pack dropped '26! Clean geometric strokes & vector shapes."
        );
    }
}
