use crate::nodal_format::{
    encode_bytes_as_data_url, write_nodal_file_atomic, CanvasTemplateId, ChecklistItem,
    ChecklistNodeData, CodeLanguage, CodeNodeData, CreatorNodeData, CreatorPostSummary, EdgeStyle,
    GridSettings, GroupNodeData, ImageFit, ImageNodeData, LinkNodeData, NodalAssetEntry,
    NodalAssetMap, NodalDocument, NodalEdge, NodalNode, NodalNodePayload, NodeAccent,
    PaletteNodeData, PaletteSwatch, PortSide, PostNodeData, SocialAttachment, SocialAttachmentKind,
    SocialPlatform, TextNodeData, ViewportState,
};
use time::{macros::format_description, OffsetDateTime};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use uuid::Uuid;

const STARTER_UI_SHEET_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400" fill="none">
  <rect width="640" height="400" rx="16" fill="#131314"/>
  <rect x="20" y="20" width="600" height="360" rx="12" fill="#1E1F20" stroke="#333537" stroke-width="1.5"/>
  <text x="44" y="56" fill="#E8EAED" font-family="Inter, system-ui, sans-serif" font-size="16" font-weight="600">Roblox HUD &amp; Shop Icon Exploration — v2</text>
  <text x="44" y="76" fill="#9AA0A6" font-family="Inter, system-ui, sans-serif" font-size="12">Clean 2px outline • Soft bevel shading • High readability at 48x48</text>
  <g transform="translate(44, 102)">
    <rect width="124" height="124" rx="18" fill="#25272A" stroke="#3C4043"/>
    <circle cx="62" cy="54" r="28" fill="#8AB4F8" fill-opacity="0.18" stroke="#8AB4F8" stroke-width="2.5"/>
    <path d="M62 34L68 48L83 50L72 60L75 75L62 67L49 75L52 60L41 50L56 48L62 34Z" fill="#8AB4F8"/>
    <text x="62" y="106" text-anchor="middle" fill="#BDC1C6" font-family="Inter, sans-serif" font-size="11">VIP PASS</text>
  </g>
  <g transform="translate(186, 102)">
    <rect width="124" height="124" rx="18" fill="#25272A" stroke="#3C4043"/>
    <rect x="34" y="34" width="56" height="42" rx="10" fill="#81C995" fill-opacity="0.18" stroke="#81C995" stroke-width="2.5"/>
    <path d="M46 55H78M62 43V67" stroke="#81C995" stroke-width="3" stroke-linecap="round"/>
    <text x="62" y="106" text-anchor="middle" fill="#BDC1C6" font-family="Inter, sans-serif" font-size="11">INVENTORY</text>
  </g>
  <g transform="translate(328, 102)">
    <rect width="124" height="124" rx="18" fill="#25272A" stroke="#3C4043"/>
    <polygon points="62,28 88,74 36,74" fill="#FDD663" fill-opacity="0.18" stroke="#FDD663" stroke-width="2.5" stroke-linejoin="round"/>
    <circle cx="62" cy="58" r="6" fill="#FDD663"/>
    <text x="62" y="106" text-anchor="middle" fill="#BDC1C6" font-family="Inter, sans-serif" font-size="11">2X BOOST</text>
  </g>
  <g transform="translate(470, 102)">
    <rect width="124" height="124" rx="18" fill="#25272A" stroke="#3C4043"/>
    <rect x="36" y="32" width="52" height="52" rx="14" fill="#F28B82" fill-opacity="0.18" stroke="#F28B82" stroke-width="2.5"/>
    <path d="M51 58L59 66L75 49" stroke="#F28B82" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="62" y="106" text-anchor="middle" fill="#BDC1C6" font-family="Inter, sans-serif" font-size="11">DAILY QUEST</text>
  </g>
  <rect x="44" y="250" width="550" height="104" rx="12" fill="#17181A" stroke="#2D2F31"/>
  <rect x="64" y="272" width="160" height="14" rx="7" fill="#8AB4F8" fill-opacity="0.85"/>
  <rect x="64" y="298" width="320" height="10" rx="5" fill="#3C4043"/>
  <rect x="64" y="318" width="240" height="10" rx="5" fill="#2D2F31"/>
  <rect x="458" y="278" width="114" height="44" rx="22" fill="#8AB4F8"/>
  <text x="515" y="305" text-anchor="middle" fill="#131314" font-family="Inter, sans-serif" font-size="13" font-weight="600">EQUIP</text>
</svg>"##;

const STARTER_ICON_GRID_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 360" fill="none">
  <rect width="600" height="360" rx="14" fill="#131314"/>
  <g stroke="#28292A" stroke-width="1">
    <path d="M0 60H600M0 120H600M0 180H600M0 240H600M0 300H600"/>
    <path d="M100 0V360M200 0V360M300 0V360M400 0V360M500 0V360"/>
  </g>
  <rect x="42" y="42" width="516" height="276" rx="14" fill="#1E1F20" fill-opacity="0.92" stroke="#3C4043"/>
  <text x="72" y="84" fill="#E8EAED" font-family="Inter, sans-serif" font-size="15" font-weight="600">Vector Icon Silhouette Grid — 24px Keylines</text>
  <circle cx="150" cy="194" r="54" stroke="#8AB4F8" stroke-width="2" stroke-dasharray="4 4"/>
  <rect x="112" y="156" width="76" height="76" rx="16" stroke="#9AA0A6" stroke-width="1.5"/>
  <path d="M150 170L168 186V214H132V186L150 170Z" fill="#8AB4F8" fill-opacity="0.24" stroke="#8AB4F8" stroke-width="2.5"/>
  <circle cx="300" cy="194" r="54" stroke="#81C995" stroke-width="2" stroke-dasharray="4 4"/>
  <rect x="262" y="156" width="76" height="76" rx="16" stroke="#9AA0A6" stroke-width="1.5"/>
  <circle cx="300" cy="194" r="22" fill="#81C995" fill-opacity="0.24" stroke="#81C995" stroke-width="2.5"/>
  <circle cx="450" cy="194" r="54" stroke="#C58AF9" stroke-width="2" stroke-dasharray="4 4"/>
  <rect x="412" y="156" width="76" height="76" rx="16" stroke="#9AA0A6" stroke-width="1.5"/>
  <path d="M430 210L450 174L470 210H430Z" fill="#C58AF9" fill-opacity="0.24" stroke="#C58AF9" stroke-width="2.5" stroke-linejoin="round"/>
</svg>"##;

const STARTER_CREATOR_ART_1_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" fill="none">
  <rect width="320" height="200" rx="12" fill="#18191B"/>
  <rect x="18" y="18" width="284" height="164" rx="10" fill="#212327" stroke="#35373A"/>
  <circle cx="96" cy="100" r="38" fill="#8AB4F8" fill-opacity="0.18" stroke="#8AB4F8" stroke-width="3"/>
  <path d="M96 74L104 92L124 94L109 107L113 126L96 116L79 126L83 107L68 94L88 92L96 74Z" fill="#8AB4F8"/>
  <rect x="156" y="72" width="118" height="14" rx="7" fill="#E8EAED"/>
  <rect x="156" y="96" width="92" height="10" rx="5" fill="#5F6368"/>
  <rect x="156" y="116" width="76" height="24" rx="12" fill="#8AB4F8"/>
</svg>"##;

const STARTER_CREATOR_ART_2_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" fill="none">
  <rect width="320" height="200" rx="12" fill="#18191B"/>
  <rect x="24" y="24" width="124" height="152" rx="12" fill="#212327" stroke="#35373A"/>
  <rect x="172" y="24" width="124" height="152" rx="12" fill="#212327" stroke="#35373A"/>
  <rect x="52" y="54" width="68" height="68" rx="16" fill="#81C995" fill-opacity="0.2" stroke="#81C995" stroke-width="3"/>
  <path d="M70 88H102M86 72V104" stroke="#81C995" stroke-width="4" stroke-linecap="round"/>
  <polygon points="234,54 268,118 200,118" fill="#FDD663" fill-opacity="0.2" stroke="#FDD663" stroke-width="3" stroke-linejoin="round"/>
</svg>"##;

const STARTER_CREATOR_ART_3_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" fill="none">
  <rect width="320" height="200" rx="12" fill="#18191B"/>
  <g stroke="#2B2D31" stroke-width="1">
    <path d="M0 50H320M0 100H320M0 150H320M80 0V200M160 0V200M240 0V200"/>
  </g>
  <rect x="64" y="44" width="192" height="112" rx="14" fill="#1E1F20" stroke="#C58AF9" stroke-width="2"/>
  <circle cx="122" cy="100" r="24" fill="#C58AF9" fill-opacity="0.25" stroke="#C58AF9" stroke-width="2.5"/>
  <rect x="166" y="78" width="66" height="44" rx="10" fill="#8AB4F8" fill-opacity="0.25" stroke="#8AB4F8" stroke-width="2.5"/>
</svg>"##;

const STARTER_CREATOR_ART_4_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" fill="none">
  <rect width="320" height="200" rx="12" fill="#18191B"/>
  <rect x="28" y="34" width="264" height="132" rx="14" fill="#212327" stroke="#35373A"/>
  <rect x="48" y="58" width="44" height="84" rx="8" fill="#8AB4F8"/>
  <rect x="104" y="58" width="44" height="84" rx="8" fill="#81C995"/>
  <rect x="160" y="58" width="44" height="84" rx="8" fill="#FDD663"/>
  <rect x="216" y="58" width="56" height="84" rx="8" fill="#F28B82"/>
</svg>"##;

const STARTER_ARTSTATION_HERO_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" fill="none">
  <rect width="640" height="360" rx="14" fill="#13161C"/>
  <rect x="20" y="20" width="600" height="320" rx="12" fill="#1B1F27" stroke="#2F3542"/>
  <circle cx="520" cy="88" r="46" fill="#8AB4F8" fill-opacity="0.16"/>
  <path d="M20 250L160 176L292 232L432 148L620 244V340H20V250Z" fill="#242B37"/>
  <path d="M20 284L210 218L364 268L518 198L620 256V340H20V284Z" fill="#151922"/>
  <rect x="128" y="182" width="64" height="64" rx="8" fill="#8AB4F8" fill-opacity="0.22" stroke="#8AB4F8" stroke-width="2"/>
  <rect x="216" y="158" width="84" height="88" rx="10" fill="#81C995" fill-opacity="0.18" stroke="#81C995" stroke-width="2"/>
  <text x="44" y="56" fill="#E8EAED" font-family="Inter, sans-serif" font-size="15" font-weight="600">Stylized Voxel Environment Trim Sheet — Daylight Study</text>
  <text x="44" y="76" fill="#9AA0A6" font-family="Inter, sans-serif" font-size="12">ArtStation Reference • Clean bevel shading &amp; 3-band cliff palette</text>
</svg>"##;

pub(crate) fn timestamp_iso(stamp: std::time::SystemTime) -> String {
    let value: OffsetDateTime = stamp.into();
    value.format(format_description!(
        "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z"
    )).expect("UTC timestamp contains all requested fields")
}

pub fn now_iso() -> String {
    timestamp_iso(std::time::SystemTime::now())
}

fn gen_id(prefix: &str) -> String {
    let raw = Uuid::new_v4().simple().to_string();
    format!("{prefix}-{}", &raw[..8])
}

fn svg_asset(svg: &str) -> NodalAssetEntry {
    NodalAssetEntry {
        mime_type: "image/svg+xml".to_string(),
        data_url: encode_bytes_as_data_url("image/svg+xml", svg.as_bytes()),
    }
}

pub fn create_template_document(
    title: &str,
    template: CanvasTemplateId,
) -> (NodalDocument, NodalAssetMap) {
    let ts = now_iso();
    let clean_title = title.trim();
    let clean_title = if clean_title.is_empty() {
        "Untitled Canvas"
    } else {
        clean_title
    };

    match template {
        CanvasTemplateId::Blank => (
            NodalDocument {
                version: 1,
                id: gen_id("doc"),
                title: clean_title.to_string(),
                created_at: ts.clone(),
                updated_at: ts,
                viewport: ViewportState {
                    x: 0.0,
                    y: 0.0,
                    zoom: 1.0,
                },
                grid: GridSettings {
                    visible: true,
                    snap: true,
                    size: 24.0,
                },
                nodes: Vec::new(),
                edges: Vec::new(),
                tags: Vec::new(),
            },
            BTreeMap::new(),
        ),
        CanvasTemplateId::RobloxResearch => {
            let group_id = gen_id("grp");
            let note_id = gen_id("txt");
            let link_id = gen_id("lnk");
            let check_id = gen_id("chk");
            let code_id = gen_id("cod");

            let doc = NodalDocument {
                version: 1,
                id: gen_id("doc"),
                title: clean_title.to_string(),
                created_at: ts.clone(),
                updated_at: ts.clone(),
                viewport: ViewportState {
                    x: 80.0,
                    y: 60.0,
                    zoom: 1.0,
                },
                grid: GridSettings {
                    visible: true,
                    snap: true,
                    size: 24.0,
                },
                tags: vec!["roblox".into(), "research".into()],
                nodes: vec![
                    NodalNode {
                        id: group_id,
                        x: 40.0,
                        y: 40.0,
                        width: 760.0,
                        height: 550.0,
                        z_index: 0,
                        accent: Some(NodeAccent::Blue),
                        locked: None,
                        created_at: ts.clone(),
                        updated_at: ts.clone(),
                        payload: NodalNodePayload::Group(GroupNodeData {
                            title: "Core Loop & Research".into(),
                            subtitle: Some(
                                "Drop screenshots, X/Twitter clips, and gameplay specs here".into(),
                            ),
                        }),
                    },
                    NodalNode {
                        id: note_id.clone(),
                        x: 72.0,
                        y: 112.0,
                        width: 310.0,
                        height: 220.0,
                        z_index: 1,
                        accent: Some(NodeAccent::Default),
                        locked: None,
                        created_at: ts.clone(),
                        updated_at: ts.clone(),
                        payload: NodalNodePayload::Text(TextNodeData {
                            title: "Game Pillar Notes".into(),
                            body: "# 30-Second Loop\n\n- **Action**: Instant tactile feedback within 3 seconds of spawn\n- **Reward**: Clear progression milestone every 2 minutes\n- **Social**: Visible upgrades in the shared lobby\n\nUse `Shift+A` or right-click to add nodes.".into(),
                            tags: vec!["design".into(), "core-loop".into()],
                        }),
                    },
                    NodalNode {
                        id: link_id.clone(),
                        x: 420.0,
                        y: 112.0,
                        width: 340.0,
                        height: 210.0,
                        z_index: 2,
                        accent: Some(NodeAccent::Blue),
                        locked: None,
                        created_at: ts.clone(),
                        updated_at: ts.clone(),
                        payload: NodalNodePayload::Link(LinkNodeData {
                            url: "https://create.roblox.com/docs/ui".into(),
                            title: "Roblox Creator Docs — UI & Layout".into(),
                            description: "Official layout constraints, TweenService motion, and cross-device input scaling reference.".into(),
                            author: None,
                            handle: None,
                            site_name: Some("Roblox Creator Hub".into()),
                            favicon_url: Some("https://create.roblox.com/favicon.ico".into()),
                            preview_image: None,
                            preview_asset_id: None,
                            is_twitter: false,
                            note: "Reference for console + mobile thumb-zone spacing.".into(),
                            tags: vec!["docs".into(), "ui".into()],
                        }),
                    },
                    NodalNode {
                        id: check_id.clone(),
                        x: 72.0,
                        y: 356.0,
                        width: 310.0,
                        height: 210.0,
                        z_index: 3,
                        accent: Some(NodeAccent::Teal),
                        locked: None,
                        created_at: ts.clone(),
                        updated_at: ts.clone(),
                        payload: NodalNodePayload::Checklist(ChecklistNodeData {
                            title: "Prototype Milestones".into(),
                            items: vec![
                                ChecklistItem {
                                    id: gen_id("item"),
                                    text: "Gather 5 HUD & icon references".into(),
                                    done: true,
                                },
                                ChecklistItem {
                                    id: gen_id("item"),
                                    text: "Prototype core interaction in Studio".into(),
                                    done: false,
                                },
                                ChecklistItem {
                                    id: gen_id("item"),
                                    text: "Validate mobile touch controls".into(),
                                    done: false,
                                },
                            ],
                        }),
                    },
                    NodalNode {
                        id: code_id,
                        x: 420.0,
                        y: 356.0,
                        width: 348.0,
                        height: 210.0,
                        z_index: 4,
                        accent: Some(NodeAccent::Violet),
                        locked: None,
                        created_at: ts.clone(),
                        updated_at: ts,
                        payload: NodalNodePayload::Code(CodeNodeData {
                            title: "Reward Hook (Luau)".into(),
                            language: CodeLanguage::Luau,
                            code: "local function awardCurrency(player: Player, amount: number)\n\tlocal profile = Profiles[player]\n\tif not profile then return end\n\tprofile.Data.Coins += amount\nend".into(),
                        }),
                    },
                ],
                edges: vec![
                    NodalEdge {
                        id: gen_id("edge"),
                        from_node_id: note_id.clone(),
                        from_side: PortSide::Right,
                        to_node_id: link_id,
                        to_side: PortSide::Left,
                        label: None,
                        style: Some(EdgeStyle::Solid),
                    },
                    NodalEdge {
                        id: gen_id("edge"),
                        from_node_id: note_id,
                        from_side: PortSide::Bottom,
                        to_node_id: check_id,
                        to_side: PortSide::Top,
                        label: None,
                        style: Some(EdgeStyle::Dashed),
                    },
                ],
            };
            (doc, BTreeMap::new())
        }
        CanvasTemplateId::UiInspiration => {
            let img_id = gen_id("img");
            let pal_id = gen_id("pal");
            let link_id = gen_id("lnk");
            let asset_id = gen_id("asset");

            let mut assets = BTreeMap::new();
            assets.insert(asset_id.clone(), svg_asset(STARTER_ICON_GRID_SVG));

            let doc = NodalDocument {
                version: 1,
                id: gen_id("doc"),
                title: clean_title.to_string(),
                created_at: ts.clone(),
                updated_at: ts.clone(),
                viewport: ViewportState {
                    x: 80.0,
                    y: 60.0,
                    zoom: 1.0,
                },
                grid: GridSettings {
                    visible: true,
                    snap: true,
                    size: 24.0,
                },
                tags: vec!["ui".into(), "icons".into(), "inspiration".into()],
                nodes: vec![
                    NodalNode {
                        id: img_id.clone(),
                        x: 80.0,
                        y: 80.0,
                        width: 420.0,
                        height: 300.0,
                        z_index: 1,
                        accent: Some(NodeAccent::Blue),
                        locked: None,
                        created_at: ts.clone(),
                        updated_at: ts.clone(),
                        payload: NodalNodePayload::Image(ImageNodeData {
                            title: "Icon Keyline & Silhouette Sheet".into(),
                            caption: "Click image to inspect in Lightbox • Drop PNG/SVG onto canvas to add more".into(),
                            asset_id: Some(asset_id),
                            natural_width: Some(600),
                            natural_height: Some(360),
                            fit: Some(ImageFit::Contain),
                            tags: vec!["icons".into(), "keylines".into()],
                        }),
                    },
                    NodalNode {
                        id: pal_id.clone(),
                        x: 540.0,
                        y: 80.0,
                        width: 320.0,
                        height: 210.0,
                        z_index: 2,
                        accent: Some(NodeAccent::Default),
                        locked: None,
                        created_at: ts.clone(),
                        updated_at: ts.clone(),
                        payload: NodalNodePayload::Palette(PaletteNodeData {
                            title: "Surface & Accent Palette".into(),
                            swatches: vec![
                                PaletteSwatch {
                                    id: gen_id("sw"),
                                    hex: "#131314".into(),
                                    label: "Canvas Base".into(),
                                },
                                PaletteSwatch {
                                    id: gen_id("sw"),
                                    hex: "#1E1F20".into(),
                                    label: "Card Surface".into(),
                                },
                                PaletteSwatch {
                                    id: gen_id("sw"),
                                    hex: "#8AB4F8".into(),
                                    label: "Primary Blue".into(),
                                },
                                PaletteSwatch {
                                    id: gen_id("sw"),
                                    hex: "#81C995".into(),
                                    label: "Success Mint".into(),
                                },
                            ],
                        }),
                    },
                    NodalNode {
                        id: link_id,
                        x: 540.0,
                        y: 320.0,
                        width: 340.0,
                        height: 210.0,
                        z_index: 3,
                        accent: Some(NodeAccent::Blue),
                        locked: None,
                        created_at: ts.clone(),
                        updated_at: ts,
                        payload: NodalNodePayload::Link(LinkNodeData {
                            url: "https://x.com/471bit".into(),
                            title: "471bit (@471bit) on X".into(),
                            description: "Clean voxel & vector UI icon proportions, chunky silhouettes, and high-contrast trim sheets.".into(),
                            author: Some("471bit".into()),
                            handle: Some("@471bit".into()),
                            site_name: Some("X (Twitter)".into()),
                            favicon_url: Some("https://abs.twimg.com/favicons/twitter.3.ico".into()),
                            preview_image: None,
                            preview_asset_id: None,
                            is_twitter: true,
                            note: "Great reference for crisp readability at small HUD sizes.".into(),
                            tags: vec!["twitter".into(), "icons".into(), "vectors".into()],
                        }),
                    },
                ],
                edges: vec![NodalEdge {
                    id: gen_id("edge"),
                    from_node_id: img_id,
                    from_side: PortSide::Right,
                    to_node_id: pal_id,
                    to_side: PortSide::Left,
                    label: Some("colors".into()),
                    style: Some(EdgeStyle::Solid),
                }],
            };

            (doc, assets)
        }
    }
}

/// Seeds the default starter folder hierarchy with three realistic `.nodal` binary
/// canvases on first launch when the workspace folder is empty.
pub fn seed_starter_workspace(root: &Path) -> Result<Vec<PathBuf>, String> {
    let now = now_iso();
    let mut created_paths = Vec::new();

    // 1. Roblox Development/UI & Icon References.nodal
    let ui_ref_path = root
        .join("Roblox Development")
        .join("UI & Icon References.nodal");
    let ui_ref_doc = NodalDocument {
        version: 1,
        id: "doc-roblox-ui-refs".into(),
        title: "UI & Icon References".into(),
        created_at: now.clone(),
        updated_at: now.clone(),
        viewport: ViewportState {
            x: 40.0,
            y: 36.0,
            zoom: 0.92,
        },
        grid: GridSettings {
            visible: true,
            snap: true,
            size: 24.0,
        },
        tags: vec!["roblox".into(), "ui".into(), "icons".into(), "twitter".into()],
        nodes: vec![
            NodalNode {
                id: "grp-visual-refs".into(),
                x: 48.0,
                y: 48.0,
                width: 828.0,
                height: 564.0,
                z_index: 0,
                accent: Some(NodeAccent::Blue),
                locked: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                payload: NodalNodePayload::Group(GroupNodeData {
                    title: "UI & Vector Icon Reference Wall".into(),
                    subtitle: Some(
                        "Collected Twitter/X creators, icon keylines, and HUD proportions".into(),
                    ),
                }),
            },
            NodalNode {
                id: "img-hud-sheet".into(),
                x: 72.0,
                y: 120.0,
                width: 408.0,
                height: 312.0,
                z_index: 1,
                accent: Some(NodeAccent::Blue),
                locked: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                payload: NodalNodePayload::Image(ImageNodeData {
                    title: "HUD & Shop Icon Exploration v2".into(),
                    caption: "2px outline weight with high-contrast badge silhouettes for 48x48 buttons".into(),
                    asset_id: Some("asset-ui-ref-sheet".into()),
                    natural_width: Some(640),
                    natural_height: Some(400),
                    fit: Some(ImageFit::Contain),
                    tags: vec!["hud".into(), "icons".into(), "sheet".into()],
                }),
            },
            NodalNode {
                id: "lnk-twitter-471bit".into(),
                x: 504.0,
                y: 120.0,
                width: 348.0,
                height: 264.0,
                z_index: 2,
                accent: Some(NodeAccent::Blue),
                locked: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                payload: NodalNodePayload::Link(LinkNodeData {
                    url: "https://x.com/471bit/status/184210948271001".into(),
                    title: "471bit (@471bit) on X".into(),
                    description: "Sharing a breakdown of crisp vector silhouettes, 2-tone bevel borders, and clean studs texture rhythm for Roblox UI badges.".into(),
                    author: Some("471bit".into()),
                    handle: Some("@471bit".into()),
                    site_name: Some("X (Twitter)".into()),
                    favicon_url: Some("https://abs.twimg.com/favicons/twitter.3.ico".into()),
                    preview_image: None,
                    preview_asset_id: None,
                    is_twitter: true,
                    note: "Study the stroke-to-corner-radius ratio for our Shop & Pass cards.".into(),
                    tags: vec!["twitter".into(), "vectors".into(), "icons".into()],
                }),
            },
            NodalNode {
                id: "pal-hud-tokens".into(),
                x: 504.0,
                y: 408.0,
                width: 348.0,
                height: 168.0,
                z_index: 3,
                accent: Some(NodeAccent::Default),
                locked: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                payload: NodalNodePayload::Palette(PaletteNodeData {
                    title: "Studio & HUD Surface Palette".into(),
                    swatches: vec![
                        PaletteSwatch {
                            id: "sw-1".into(),
                            hex: "#131314".into(),
                            label: "Base Surface".into(),
                        },
                        PaletteSwatch {
                            id: "sw-2".into(),
                            hex: "#1E1F20".into(),
                            label: "Card Panel".into(),
                        },
                        PaletteSwatch {
                            id: "sw-3".into(),
                            hex: "#8AB4F8".into(),
                            label: "Focus Blue".into(),
                        },
                        PaletteSwatch {
                            id: "sw-4".into(),
                            hex: "#81C995".into(),
                            label: "Reward Mint".into(),
                        },
                        PaletteSwatch {
                            id: "sw-5".into(),
                            hex: "#FDD663".into(),
                            label: "Boost Gold".into(),
                        },
                    ],
                }),
            },
            NodalNode {
                id: "txt-direction".into(),
                x: 924.0,
                y: 72.0,
                width: 348.0,
                height: 288.0,
                z_index: 4,
                accent: Some(NodeAccent::Default),
                locked: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                payload: NodalNodePayload::Text(TextNodeData {
                    title: "Art Direction Notes".into(),
                    body: "# Visual Hierarchy Rules\n\n- Keep surfaces **calm monochrome** so icons pop\n- Use `UIScale` spring tweens (`0.96 -> 1.0`) on hover\n- Avoid rainbow gradients; reserve accent color for primary CTA\n- Test readability at *720p mobile viewport*".into(),
                    tags: vec!["direction".into(), "polish".into()],
                }),
            },
            NodalNode {
                id: "chk-ui-polish".into(),
                x: 924.0,
                y: 384.0,
                width: 348.0,
                height: 288.0,
                z_index: 5,
                accent: Some(NodeAccent::Teal),
                locked: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                payload: NodalNodePayload::Checklist(ChecklistNodeData {
                    title: "UI Implementation Checklist".into(),
                    items: vec![
                        ChecklistItem {
                            id: "chk-1".into(),
                            text: "Collect vector icon references from X".into(),
                            done: true,
                        },
                        ChecklistItem {
                            id: "chk-2".into(),
                            text: "Lock 1px hairline border & corner tokens".into(),
                            done: true,
                        },
                        ChecklistItem {
                            id: "chk-3".into(),
                            text: "Build responsive HUD UIScale layout in Studio".into(),
                            done: false,
                        },
                        ChecklistItem {
                            id: "chk-4".into(),
                            text: "Verify gamepad D-pad selection navigation".into(),
                            done: false,
                        },
                    ],
                }),
            },
            NodalNode {
                id: "cod-luau-tween".into(),
                x: 72.0,
                y: 636.0,
                width: 528.0,
                height: 276.0,
                z_index: 6,
                accent: Some(NodeAccent::Violet),
                locked: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                payload: NodalNodePayload::Code(CodeNodeData {
                    title: "HUD Spring Hover Helper (Luau)".into(),
                    language: CodeLanguage::Luau,
                    code: "local TweenService = game:GetService(\"TweenService\")\n\nlocal HOVER_INFO = TweenInfo.new(0.18, Enum.EasingStyle.Quart, Enum.EasingDirection.Out)\n\nlocal function bindHoverScale(button: GuiButton, scaleObj: UIScale)\n\tbutton.MouseEnter:Connect(function()\n\t\tTweenService:Create(scaleObj, HOVER_INFO, { Scale = 1.04 }):Play()\n\tend)\n\tbutton.MouseLeave:Connect(function()\n\t\tTweenService:Create(scaleObj, HOVER_INFO, { Scale = 1.0 }):Play()\n\tend)\nend".into(),
                }),
            },
        ],
        edges: vec![
            NodalEdge {
                id: "edge-ui-1".into(),
                from_node_id: "img-hud-sheet".into(),
                from_side: PortSide::Right,
                to_node_id: "lnk-twitter-471bit".into(),
                to_side: PortSide::Left,
                label: Some("style ref".into()),
                style: Some(EdgeStyle::Solid),
            },
            NodalEdge {
                id: "edge-ui-2".into(),
                from_node_id: "lnk-twitter-471bit".into(),
                from_side: PortSide::Right,
                to_node_id: "txt-direction".into(),
                to_side: PortSide::Left,
                label: None,
                style: Some(EdgeStyle::Dashed),
            },
            NodalEdge {
                id: "edge-ui-3".into(),
                from_node_id: "txt-direction".into(),
                from_side: PortSide::Bottom,
                to_node_id: "chk-ui-polish".into(),
                to_side: PortSide::Top,
                label: None,
                style: Some(EdgeStyle::Solid),
            },
        ],
    };
    let mut ui_ref_assets = BTreeMap::new();
    ui_ref_assets.insert(
        "asset-ui-ref-sheet".into(),
        svg_asset(STARTER_UI_SHEET_SVG),
    );
    write_nodal_file_atomic(&ui_ref_path, &ui_ref_doc, &ui_ref_assets)?;
    created_paths.push(ui_ref_path);

    // 2. Roblox Development/Game Loop & Mechanics.nodal
    let game_loop_path = root
        .join("Roblox Development")
        .join("Game Loop & Mechanics.nodal");
    let game_loop_doc = NodalDocument {
        version: 1,
        id: "doc-roblox-game-loop".into(),
        title: "Game Loop & Mechanics".into(),
        created_at: now.clone(),
        updated_at: now.clone(),
        viewport: ViewportState {
            x: 64.0,
            y: 48.0,
            zoom: 0.96,
        },
        grid: GridSettings {
            visible: true,
            snap: true,
            size: 24.0,
        },
        tags: vec!["roblox".into(), "mechanics".into(), "economy".into()],
        nodes: vec![
            NodalNode {
                id: "grp-loop".into(),
                x: 48.0,
                y: 48.0,
                width: 888.0,
                height: 624.0,
                z_index: 0,
                accent: Some(NodeAccent::Teal),
                locked: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                payload: NodalNodePayload::Group(GroupNodeData {
                    title: "Core Session Loop & Retention".into(),
                    subtitle: Some("Minute-to-minute feel, reward pacing, and server authority".into()),
                }),
            },
            NodalNode {
                id: "txt-loop-pillar".into(),
                x: 72.0,
                y: 120.0,
                width: 348.0,
                height: 252.0,
                z_index: 1,
                accent: Some(NodeAccent::Default),
                locked: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                payload: NodalNodePayload::Text(TextNodeData {
                    title: "First 60 Seconds Flow".into(),
                    body: "1. Spawn facing primary interactive machine\n2. Single-tap action gives immediate VFX + sound hit\n3. First upgrade unlocks under **45 seconds**\n4. Show next biome gate clearly on the horizon".into(),
                    tags: vec!["onboarding".into(), "loop".into()],
                }),
            },
            NodalNode {
                id: "cod-profile-save".into(),
                x: 444.0,
                y: 120.0,
                width: 468.0,
                height: 252.0,
                z_index: 2,
                accent: Some(NodeAccent::Violet),
                locked: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                payload: NodalNodePayload::Code(CodeNodeData {
                    title: "Server-Authoritative Grant (Luau)".into(),
                    language: CodeLanguage::Luau,
                    code: "local function grantReward(player: Player, rewardId: string)\n\tlocal cfg = RewardsConfig[rewardId]\n\tif not cfg then return false end\n\tlocal profile = ProfileService.Get(player)\n\tif not profile then return false end\n\tprofile.Data.Coins += cfg.Coins\n\treturn true\nend".into(),
                }),
            },
            NodalNode {
                id: "chk-playtest".into(),
                x: 72.0,
                y: 396.0,
                width: 348.0,
                height: 240.0,
                z_index: 3,
                accent: Some(NodeAccent::Amber),
                locked: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                payload: NodalNodePayload::Checklist(ChecklistNodeData {
                    title: "Playtest Verification".into(),
                    items: vec![
                        ChecklistItem {
                            id: "pt-1".into(),
                            text: "Verify 10-minute progression curve in Studio".into(),
                            done: true,
                        },
                        ChecklistItem {
                            id: "pt-2".into(),
                            text: "Test ProfileStore session lock on rejoin".into(),
                            done: false,
                        },
                        ChecklistItem {
                            id: "pt-3".into(),
                            text: "Audit RemoteEvent rate limiting".into(),
                            done: false,
                        },
                    ],
                }),
            },
            NodalNode {
                id: "lnk-devforum-profile".into(),
                x: 444.0,
                y: 396.0,
                width: 468.0,
                height: 240.0,
                z_index: 4,
                accent: Some(NodeAccent::Blue),
                locked: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                payload: NodalNodePayload::Link(LinkNodeData {
                    url: "https://create.roblox.com/docs/cloud-services/data-stores".into(),
                    title: "Roblox Data Stores Best Practices".into(),
                    description: "Session locking, retry budgets, and schema migration strategies for live Roblox games.".into(),
                    author: None,
                    handle: None,
                    site_name: Some("Roblox Creator Hub".into()),
                    favicon_url: Some("https://create.roblox.com/favicon.ico".into()),
                    preview_image: None,
                    preview_asset_id: None,
                    is_twitter: false,
                    note: "Keep save payloads compact and strictly versioned.".into(),
                    tags: vec!["datastore".into(), "backend".into()],
                }),
            },
        ],
        edges: vec![
            NodalEdge {
                id: "edge-loop-1".into(),
                from_node_id: "txt-loop-pillar".into(),
                from_side: PortSide::Right,
                to_node_id: "cod-profile-save".into(),
                to_side: PortSide::Left,
                label: Some("server hook".into()),
                style: Some(EdgeStyle::Solid),
            },
            NodalEdge {
                id: "edge-loop-2".into(),
                from_node_id: "cod-profile-save".into(),
                from_side: PortSide::Bottom,
                to_node_id: "lnk-devforum-profile".into(),
                to_side: PortSide::Top,
                label: None,
                style: Some(EdgeStyle::Dashed),
            },
        ],
    };
    write_nodal_file_atomic(&game_loop_path, &game_loop_doc, &BTreeMap::new())?;
    created_paths.push(game_loop_path);

    // 3. Creator Bookmarks/Twitter Vector Artists.nodal
    let twitter_path = root
        .join("Creator Bookmarks")
        .join("Twitter Vector Artists.nodal");
    let kuro_att_1 = SocialAttachment {
        id: "kuro-att-1".into(),
        kind: SocialAttachmentKind::Image,
        url: "https://x.com/kurovectors/status/1891001".into(),
        thumbnail_url: None,
        asset_id: Some("asset-kuro-1".into()),
        alt: Some("VIP Pass & Star Badge Vector".into()),
        width: Some(320),
        height: Some(200),
        duration_sec: None,
    };
    let kuro_att_2 = SocialAttachment {
        id: "kuro-att-2".into(),
        kind: SocialAttachmentKind::Image,
        url: "https://x.com/kurovectors/status/1891002".into(),
        thumbnail_url: None,
        asset_id: Some("asset-kuro-2".into()),
        alt: Some("Inventory & Boost Badges".into()),
        width: Some(320),
        height: Some(200),
        duration_sec: None,
    };
    let kuro_att_3 = SocialAttachment {
        id: "kuro-att-3".into(),
        kind: SocialAttachmentKind::Image,
        url: "https://x.com/kurovectors/status/1891003".into(),
        thumbnail_url: None,
        asset_id: Some("asset-kuro-3".into()),
        alt: Some("Keyline Silhouette Grid".into()),
        width: Some(320),
        height: Some(200),
        duration_sec: None,
    };
    let kuro_att_4 = SocialAttachment {
        id: "kuro-att-4".into(),
        kind: SocialAttachmentKind::Image,
        url: "https://x.com/kurovectors/status/1891004".into(),
        thumbnail_url: None,
        asset_id: Some("asset-kuro-4".into()),
        alt: Some("HUD Color Token Swatches".into()),
        width: Some(320),
        height: Some(200),
        duration_sec: None,
    };

    let twitter_doc = NodalDocument {
        version: 1,
        id: "doc-twitter-vectors".into(),
        title: "Twitter Vector Artists".into(),
        created_at: now.clone(),
        updated_at: now.clone(),
        viewport: ViewportState {
            x: 48.0,
            y: 36.0,
            zoom: 0.92,
        },
        grid: GridSettings {
            visible: true,
            snap: true,
            size: 24.0,
        },
        tags: vec![
            "twitter".into(),
            "artstation".into(),
            "vectors".into(),
            "creators".into(),
        ],
        nodes: vec![
            NodalNode {
                id: "crt-kurovectors".into(),
                x: 48.0,
                y: 48.0,
                width: 360.0,
                height: 320.0,
                z_index: 1,
                accent: Some(NodeAccent::Blue),
                locked: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                payload: NodalNodePayload::Creator(CreatorNodeData {
                    platform: SocialPlatform::Twitter,
                    url: "https://x.com/kurovectors".into(),
                    name: "Kuro Vectors".into(),
                    handle: "@kurovectors".into(),
                    avatar_url: None,
                    banner_url: None,
                    bio: "Roblox UI & vector icon designer sharing 2px keyline silhouettes, bevel badges, and clean HUD systems.".into(),
                    summary: "Crisp 2px outline vector HUD icons, chunky silhouettes, and disciplined color tokens built for 48px mobile readability.".into(),
                    ai_notes: "Reference for icon stroke weight (2px), pill corner radii, and clean monochrome container contrast.".into(),
                    posts: vec![
                        CreatorPostSummary {
                            id: "kp-1".into(),
                            url: "https://x.com/kurovectors/status/1891001".into(),
                            title: Some("VIP & Shop Badge Breakdown".into()),
                            text: "Keeping outer strokes consistent at 2px with soft 18% tint fills keeps icons crisp at 48x48 on mobile.".into(),
                            published_at: Some(now.clone()),
                            attachments: vec![kuro_att_1.clone(), kuro_att_2.clone()],
                        },
                        CreatorPostSummary {
                            id: "kp-2".into(),
                            url: "https://x.com/kurovectors/status/1891003".into(),
                            title: Some("Optical Keyline Rhythm".into()),
                            text: "All circular, square, and triangular HUD badges share one 24px optical keyline grid.".into(),
                            published_at: Some(now.clone()),
                            attachments: vec![kuro_att_3.clone(), kuro_att_4.clone()],
                        },
                    ],
                    attachments: vec![kuro_att_1, kuro_att_2, kuro_att_3, kuro_att_4],
                    tags: vec!["twitter".into(), "vectors".into(), "hud-icons".into()],
                    expanded: Some(false),
                    stats_label: Some("24.8K followers · 312 posts".into()),
                    fetched_at: Some(now.clone()),
                }),
            },
            NodalNode {
                id: "pst-artstation-voxel".into(),
                x: 444.0,
                y: 48.0,
                width: 384.0,
                height: 360.0,
                z_index: 2,
                accent: Some(NodeAccent::Teal),
                locked: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                payload: NodalNodePayload::Post(PostNodeData {
                    platform: SocialPlatform::Artstation,
                    url: "https://www.artstation.com/artwork/nodal-voxel-study".into(),
                    author_name: "Mina Studio".into(),
                    author_handle: "@minastudio".into(),
                    author_avatar: None,
                    title: Some("Stylized Voxel Environment Trim Sheet".into()),
                    text: "Modular daylight environment trim sheet focusing on crisp bevel highlights, 3-band cliff strata, and readable silhouette spacing.".into(),
                    published_at: Some(now.clone()),
                    attachments: vec![SocialAttachment {
                        id: "as-att-1".into(),
                        kind: SocialAttachmentKind::Image,
                        url: "https://www.artstation.com/artwork/nodal-voxel-study".into(),
                        thumbnail_url: None,
                        asset_id: Some("asset-artstation-hero".into()),
                        alt: Some("Daylight Voxel Trim Sheet Study".into()),
                        width: Some(640),
                        height: Some(360),
                        duration_sec: None,
                    }],
                    note: "Great lighting and silhouette proportion study for lobby props.".into(),
                    tags: vec!["artstation".into(), "voxel".into(), "lighting".into()],
                    fetched_at: Some(now.clone()),
                }),
            },
            NodalNode {
                id: "pst-x-lucide".into(),
                x: 864.0,
                y: 48.0,
                width: 348.0,
                height: 312.0,
                z_index: 3,
                accent: Some(NodeAccent::Blue),
                locked: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                payload: NodalNodePayload::Post(PostNodeData {
                    platform: SocialPlatform::Twitter,
                    url: "https://x.com/lucide_icons/status/184210948271009".into(),
                    author_name: "Lucide Icons".into(),
                    author_handle: "@lucide_icons".into(),
                    author_avatar: None,
                    title: None,
                    text: "Consistent 24x24 optical bounds and rounded 1.75px–2px stroke terminals make UI icons stay legible across 1x and HiDPI screens.".into(),
                    published_at: Some(now.clone()),
                    attachments: vec![SocialAttachment {
                        id: "x-att-keyline".into(),
                        kind: SocialAttachmentKind::Image,
                        url: "https://x.com/lucide_icons/status/184210948271009".into(),
                        thumbnail_url: None,
                        asset_id: Some("asset-icon-keyline".into()),
                        alt: Some("24px Optical Keyline Grid".into()),
                        width: Some(600),
                        height: Some(360),
                        duration_sec: None,
                    }],
                    note: "Baseline optical stroke rules for our entire icon pack.".into(),
                    tags: vec!["twitter".into(), "keylines".into()],
                    fetched_at: Some(now.clone()),
                }),
            },
            NodalNode {
                id: "txt-bookmark-tips".into(),
                x: 48.0,
                y: 408.0,
                width: 360.0,
                height: 240.0,
                z_index: 4,
                accent: Some(NodeAccent::Default),
                locked: None,
                created_at: now.clone(),
                updated_at: now,
                payload: NodalNodePayload::Text(TextNodeData {
                    title: "Smart Paste & AI MCP Workflow".into(),
                    body: "Press `Ctrl+V` anywhere on the canvas with an **X account**, **X post**, or **ArtStation** link to auto-create a structured Creator or Post card.\n\nConnect your AI in **Settings → MCP Servers** to share the canvas outline first and let it request individual cards as needed.".into(),
                    tags: vec!["workflow".into(), "mcp".into()],
                }),
            },
        ],
        edges: vec![
            NodalEdge {
                id: "edge-tw-1".into(),
                from_node_id: "crt-kurovectors".into(),
                from_side: PortSide::Right,
                to_node_id: "pst-artstation-voxel".into(),
                to_side: PortSide::Left,
                label: Some("silhouette ref".into()),
                style: Some(EdgeStyle::Solid),
            },
            NodalEdge {
                id: "edge-tw-2".into(),
                from_node_id: "pst-artstation-voxel".into(),
                from_side: PortSide::Right,
                to_node_id: "pst-x-lucide".into(),
                to_side: PortSide::Left,
                label: Some("stroke spec".into()),
                style: Some(EdgeStyle::Dashed),
            },
        ],
    };
    let mut twitter_assets = BTreeMap::new();
    twitter_assets.insert(
        "asset-icon-keyline".into(),
        svg_asset(STARTER_ICON_GRID_SVG),
    );
    twitter_assets.insert(
        "asset-kuro-1".into(),
        svg_asset(STARTER_CREATOR_ART_1_SVG),
    );
    twitter_assets.insert(
        "asset-kuro-2".into(),
        svg_asset(STARTER_CREATOR_ART_2_SVG),
    );
    twitter_assets.insert(
        "asset-kuro-3".into(),
        svg_asset(STARTER_CREATOR_ART_3_SVG),
    );
    twitter_assets.insert(
        "asset-kuro-4".into(),
        svg_asset(STARTER_CREATOR_ART_4_SVG),
    );
    twitter_assets.insert(
        "asset-artstation-hero".into(),
        svg_asset(STARTER_ARTSTATION_HERO_SVG),
    );
    write_nodal_file_atomic(&twitter_path, &twitter_doc, &twitter_assets)?;
    created_paths.push(twitter_path);

    Ok(created_paths)
}
