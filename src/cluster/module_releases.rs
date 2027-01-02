//! Which versions of each VPS module exist: the release lines their makers still support.
//!
//! Web-Core reads public release lists once a day (see `api/module_watch.rs`), keeps the result
//! in the settings table and compares it with what each server has installed. Nothing is ever
//! installed by the check itself.

use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

/// One supported release line, such as Node.js 26 with its newest version 26.15.1.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleRelease {
    pub line: String,
    pub version: String,
    /// Long-term support: the maker's own recommendation for servers.
    #[serde(default)]
    pub lts: bool,
    /// Release day, `2026-12-17`.
    #[serde(default)]
    pub released: String,
}

/// Supported lines per module id, newest first.
pub type ReleaseMap = BTreeMap<String, Vec<ModuleRelease>>;

const DOTNET_INDEX: &str = "https://builds.dotnet.microsoft.com/dotnet/release-metadata/releases-index.json";

/// Lines kept per module, so the list of choices stays readable.
const MAX_LINES: usize = 6;

/// (key in the release map, product on endoflife.date). `valkey` is not a module of its own: it
/// is what the Redis module runs on many distributions.
const PRODUCTS: &[(&str, &str)] = &[
    ("git", "git"),
    ("node", "nodejs"),
    ("python", "python"),
    ("java", "eclipse-temurin"),
    ("go", "go"),
    ("rust", "rust"),
    ("php", "php"),
    ("ruby", "ruby"),
    ("postgres", "postgresql"),
    ("mariadb", "mariadb"),
    ("redis", "redis"),
    ("valkey", "valkey"),
];

/// The version number inside a tool's banner: `git version 2.54.0 (Apple Git-157)` -> `2.54.0`,
/// `openjdk version "25" 2025-09-16` -> `25`. A dotted number wins over a plain one.
pub fn version_number(text: &str) -> Option<String> {
    let mut plain = None;
    for run in text.split(|c: char| !c.is_ascii_digit() && c != '.') {
        let run = run.trim_matches('.');
        if run.is_empty() {
            continue;
        }
        if run.contains('.') {
            return Some(run.to_string());
        }
        plain.get_or_insert_with(|| run.to_string());
    }
    plain
}

/// Compares dotted versions number by number; missing parts count as 0.
pub fn compare(a: &str, b: &str) -> Ordering {
    let parts = |v: &str| -> Vec<u64> { v.split('.').map(|p| p.parse().unwrap_or(0)).collect() };
    let (a, b) = (parts(a), parts(b));
    (0..a.len().max(b.len()))
        .map(|i| a.get(i).unwrap_or(&0).cmp(b.get(i).unwrap_or(&0)))
        .find(|o| o.is_ne())
        .unwrap_or(Ordering::Equal)
}

/// `2026-12-31` for a time in milliseconds since 1970 (UTC).
pub fn iso_day(ms: i64) -> String {
    // Civil date from a day count (Howard Hinnant's algorithm).
    let z = ms.div_euclid(86_400_000) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}")
}

/// Newest first, without repeats, cut to `MAX_LINES`.
fn tidy(mut releases: Vec<ModuleRelease>) -> Vec<ModuleRelease> {
    releases.sort_by(|a, b| compare(&b.version, &a.version));
    releases.dedup_by(|a, b| a.version == b.version);
    releases.truncate(MAX_LINES);
    releases
}

/// Reads an endoflife.date product list, leaving out lines that ended or are not released yet.
fn parse_endoflife(body: &str, today: &str) -> Option<Vec<ModuleRelease>> {
    // A field is `true`, `false` or the day it becomes true.
    let reached = |v: &serde_json::Value| match v {
        serde_json::Value::Bool(b) => *b,
        serde_json::Value::String(day) => day.as_str() <= today,
        _ => false,
    };
    let list: Vec<serde_json::Value> = serde_json::from_str(body).ok()?;
    let releases = list
        .iter()
        .filter(|c| !reached(&c["eol"]))
        .filter(|c| c["releaseDate"].as_str().is_none_or(|d| d <= today))
        .filter_map(|c| {
            // Java builds carry a build number: `25.0.5.1+2`.
            let version = c["latest"].as_str()?.split('+').next()?.to_string();
            is_plain_version(&version).then(|| ModuleRelease {
                line: c["cycle"].as_str().unwrap_or(&version).to_string(),
                lts: reached(&c["lts"]),
                released: c["latestReleaseDate"].as_str().unwrap_or("").to_string(),
                version,
            })
        })
        .collect::<Vec<_>>();
    (!releases.is_empty()).then(|| tidy(releases))
}

/// Reads Microsoft's .NET release index. Versions are SDK versions, as `dotnet --version` prints.
fn parse_dotnet_index(body: &str) -> Option<Vec<ModuleRelease>> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    let releases = v["releases-index"]
        .as_array()?
        .iter()
        .filter(|c| matches!(c["support-phase"].as_str(), Some("active" | "maintenance")))
        .filter_map(|c| {
            let version = c["latest-sdk"].as_str()?.to_string();
            is_plain_version(&version).then(|| ModuleRelease {
                line: c["channel-version"].as_str().unwrap_or(&version).to_string(),
                lts: c["release-type"].as_str() == Some("lts"),
                released: c["latest-release-date"].as_str().unwrap_or("").to_string(),
                version,
            })
        })
        .collect::<Vec<_>>();
    (!releases.is_empty()).then(|| tidy(releases))
}

/// Digits and single dots only. Versions become folder names and parts of download addresses.
pub fn is_plain_version(v: &str) -> bool {
    v.len() <= 24 && v.split('.').all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
}

/// The version suggested to servers: the newest long-term support line, or the newest line for
/// tools that have none.
pub fn recommended(releases: &[ModuleRelease]) -> Option<&ModuleRelease> {
    releases.iter().find(|r| r.lts).or_else(|| releases.first())
}

/// The version `installed` should be updated to, or `None` when it is up to date. A server that is
/// ahead of the suggested line (Java 27 while 25 is the LTS) only hears about its own line.
pub fn newer_release<'a>(installed: &str, releases: &'a [ModuleRelease]) -> Option<&'a ModuleRelease> {
    let installed = version_number(installed)?;
    let newer = |r: &&ModuleRelease| compare(&r.version, &installed).is_gt();
    let own_line = |r: &&ModuleRelease| {
        let depth = r.line.split('.').count();
        installed.split('.').take(depth).eq(r.line.split('.'))
    };
    recommended(releases).filter(newer).or_else(|| releases.iter().filter(own_line).find(newer))
}

/// The version in a module's banner, made comparable with its releases. UnRAR prints `7.11` for
/// 7.1.6: the last digit counts something else, so only its line is known.
pub fn installed_version(module_id: &str, banner: &str) -> String {
    if module_id == "unrar" {
        if let Some((major, rest)) = version_number(banner).as_deref().and_then(|v| v.split_once('.')) {
            if rest.len() == 2 && !rest.contains('.') {
                return format!("{major}.{}.99", &rest[..1]);
            }
        }
    }
    banner.to_string()
}

/// The releases that apply to a module. The Redis module can be Valkey, which has its own numbers.
pub fn releases_for<'a>(map: &'a ReleaseMap, module_id: &str, banner: &str) -> &'a [ModuleRelease] {
    let key = if module_id == "redis" && banner.to_ascii_lowercase().contains("valkey") { "valkey" } else { module_id };
    map.get(key).map(Vec::as_slice).unwrap_or(&[])
}

/// Downloads a small text file over HTTPS. Blocking.
pub fn fetch_text(url: &str) -> Result<String, String> {
    fetch_text_up_to(url, 20_000_000)
}

/// Whether there is something at `url`. Blocking.
pub fn url_exists(url: &str) -> Result<bool, String> {
    let out = Command::new("curl")
        .args(["-sIL", "--proto", "=https", "--proto-redir", "=https", "--max-time", "30", "-o", "/dev/null", "-w", "%{http_code}", "-H", "User-Agent: WebDep", url])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("curl is not available: {e}"))?;
    match String::from_utf8_lossy(&out.stdout).trim() {
        "200" => Ok(true),
        "404" => Ok(false),
        code => Err(format!("Could not read {url} (answer {code})")),
    }
}

pub fn fetch_text_up_to(url: &str, bytes: u32) -> Result<String, String> {
    let (seconds, bytes) = ((30 + bytes / 500_000).to_string(), bytes.to_string());
    let out = Command::new("curl")
        .args(["-fsSL", "--proto", "=https", "--proto-redir", "=https", "--max-time", &seconds, "--max-filesize", &bytes, "-H", "User-Agent: WebDep", url])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("curl is not available: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() { format!("Could not read {url}") } else { err })
    }
}

/// Reads every release list into `known`. A list that can't be read keeps its earlier entries.
/// `Err` when none could be read. Blocking.
pub fn fetch_all(known: &mut ReleaseMap, now_ms: i64) -> Result<(), String> {
    let today = iso_day(now_ms);
    let mut read = 0;
    let mut last_error = String::new();
    let mut take = |key: &str, result: Result<Option<Vec<ModuleRelease>>, String>| match result {
        Ok(Some(list)) => {
            read += 1;
            known.insert(key.to_string(), list);
        }
        Ok(None) => last_error = format!("the release list for {key} was not understood"),
        Err(e) => last_error = e,
    };
    for (key, product) in PRODUCTS {
        let url = format!("https://endoflife.date/api/{product}.json");
        take(key, fetch_text(&url).map(|b| parse_endoflife(&b, &today)));
    }
    take("unrar", fetch_text("https://www.rarlab.com/rar_add.htm").map(|page| {
        let version = super::module_sources::newest_unrar(&page)?;
        let line = version.split('.').take(2).collect::<Vec<_>>().join(".");
        Some(vec![ModuleRelease { line, version, lts: false, released: String::new() }])
    }));
    take("dotnet", fetch_text(DOTNET_INDEX).map(|b| parse_dotnet_index(&b)));
    if read == 0 { Err(last_error) } else { Ok(()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rel(line: &str, version: &str, lts: bool) -> ModuleRelease {
        ModuleRelease { line: line.into(), version: version.into(), lts, released: String::new() }
    }

    #[test]
    fn reads_versions_from_tool_banners() {
        for (banner, version) in [
            ("git version 2.54.0 (Apple Git-157)", "2.54.0"),
            ("v22.23.4", "22.23.4"),
            ("go version go1.26.0 linux/arm64", "1.26.0"),
            ("openjdk version \"25\" 2025-09-16", "25"),
            ("Redis server v=8.2.1 sha=00000000:0", "8.2.1"),
            ("ruby 4.0.1 (2026-01-13 revision 1)", "4.0.1"),
        ] {
            assert_eq!(version_number(banner).as_deref(), Some(version), "{banner}");
        }
        assert_eq!(version_number("unrar ready"), None);
    }

    #[test]
    fn compares_numbers_not_text() {
        assert!(compare("1.100.1", "1.99.1").is_gt());
        assert!(compare("25", "25.0.0").is_eq());
        assert!(compare("25.0.5.1", "25.0.5").is_gt());
    }

    #[test]
    fn days_are_formatted() {
        assert_eq!(iso_day(0), "1970-01-01");
        assert_eq!(iso_day(951_782_400_000), "2000-02-29");
        assert_eq!(iso_day(1_798_675_200_000), "2026-12-31");
    }

    #[test]
    fn ended_and_future_lines_are_left_out() {
        let body = r#"[
            {"cycle":"27","releaseDate":"2027-04-01","eol":false,"latest":"27.0.0","lts":false},
            {"cycle":"26","releaseDate":"2026-05-05","lts":"2026-10-28","eol":"2029-04-30","latest":"26.15.1","latestReleaseDate":"2026-12-17"},
            {"cycle":"25","releaseDate":"2025-10-15","eol":"2026-06-01","latest":"25.9.0","lts":false},
            {"cycle":"8","eol":"2032-12-31","latest":"8u514-b01","lts":true}
        ]"#;
        let got = parse_endoflife(body, "2026-12-31").unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].version.as_str(), got[0].lts), ("26.15.1", true));
        // Before its LTS day the same line is not marked as LTS.
        assert!(!parse_endoflife(body, "2026-08-01").unwrap()[0].lts);
        assert!(parse_endoflife("<html>", "2026-12-31").is_none());
    }

    #[test]
    fn dotnet_index_uses_sdk_versions() {
        let body = r#"{"releases-index":[
            {"channel-version":"12.0","support-phase":"preview","latest-sdk":"12.0.100","release-type":"lts"},
            {"channel-version":"11.0","support-phase":"active","latest-sdk":"11.0.101","release-type":"sts"},
            {"channel-version":"10.0","support-phase":"active","latest-sdk":"10.0.405","release-type":"lts"},
            {"channel-version":"9.0","support-phase":"eol","latest-sdk":"9.0.321","release-type":"sts"}]}"#;
        let got = parse_dotnet_index(body).unwrap();
        assert_eq!(got.iter().map(|r| r.version.as_str()).collect::<Vec<_>>(), ["11.0.101", "10.0.405"]);
        assert_eq!(recommended(&got).unwrap().version, "10.0.405");
    }

    #[test]
    fn suggests_lts_and_never_a_downgrade() {
        let java = [rel("27", "27.0.1.1", false), rel("25", "25.0.5.1", true), rel("21", "21.0.13.1", true)];
        let newer = |v: &str| newer_release(v, &java).map(|r| r.version.as_str());
        assert_eq!(newer("openjdk version \"21.0.5\""), Some("25.0.5.1"));
        assert_eq!(newer("openjdk version \"25.0.5.1\""), None);
        assert_eq!(newer("openjdk version \"27\""), Some("27.0.1.1"));
        assert_eq!(newer("27.0.1.1"), None);
        assert_eq!(newer("unknown"), None);
        // `1.2` must not be taken for the `1.27` line.
        assert_eq!(newer_release("1.2.9", &[rel("1.27", "1.27.5", false)]).unwrap().version, "1.27.5");
    }

    #[test]
    fn valkey_is_not_compared_with_redis() {
        let map = ReleaseMap::from([("redis".to_string(), vec![rel("8.12", "8.12.2", false)]), ("valkey".to_string(), vec![rel("9.2", "9.2.2", false)])]);
        assert_eq!(releases_for(&map, "redis", "Valkey server v=9.1.0")[0].version, "9.2.2");
        assert_eq!(releases_for(&map, "redis", "Redis server v=8.2.1")[0].version, "8.12.2");
        assert!(releases_for(&map, "unrar", "").is_empty());
    }

    #[test]
    fn unrar_banners_are_compared_by_line() {
        let list = [rel("7.3", "7.3.3", false)];
        let newer = |banner: &str| newer_release(&installed_version("unrar", banner), &list).map(|r| r.version.as_str());
        assert_eq!(newer("UNRAR 7.20 freeware Copyright (c) 1993-2025"), Some("7.3.3"));
        assert_eq!(newer("UNRAR 7.33 freeware"), None, "the same line");
        assert_eq!(newer("7.3.1"), Some("7.3.3"), "installed by the panel, so known exactly");
    }

    #[test]
    fn versions_are_safe_as_folder_names() {
        for good in ["26.15.1", "25", "25.0.5.1"] {
            assert!(is_plain_version(good));
        }
        for bad in ["", "..", "1..2", "../1", "1/2", "1.2 ", "8u514-b01", "1.2.3;id"] {
            assert!(!is_plain_version(bad), "{bad}");
        }
    }
}
