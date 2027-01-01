//! Where versions of modules without ready-made Linux downloads from their maker come from, and how
//! they are put together.
//!
//! * Python: ready-made builds from python-build-standalone (the ones `uv` uses);
//! * MariaDB: the packages of MariaDB's own archive, unpacked into the version's folder;
//! * Git, PHP, Ruby, Redis and UnRAR: the official source, compiled on this server.
//!
//! Compiling needs a compiler and development packages. They are installed with apt-get and stay
//! afterwards, so these modules are offered on Debian and Ubuntu only.

use super::module_releases::{compare, fetch_text, fetch_text_up_to};
use super::module_versions::{checksum_of, Download, ExtraFile};

/// How a module is compiled.
pub(super) struct Recipe {
    /// Packages needed to compile it.
    pub packages: &'static [&'static str],
    /// Shell script. `$1` source, `$2` folder to fill, `$3` final folder, `$4` parallel jobs,
    /// `$5` a folder for temporary files that also holds the extra downloads.
    pub script: &'static str,
}

// C23 is the default of new compilers and breaks older sources.
const COMPILER: &str = "gcc -std=gnu17";

pub(super) fn recipe(id: &str) -> Option<Recipe> {
    const TOOLS: [&str; 5] = ["gcc", "g++", "make", "libc6-dev", "pkg-config"];
    Some(match id {
        "git" => Recipe {
            packages: &["gcc", "make", "libc6-dev", "libcurl4-openssl-dev", "libssl-dev", "zlib1g-dev", "libexpat1-dev"],
            // The server's /etc/gitconfig keeps working.
            script: r#"
                cd "$1"
                set -- "$1" "$2" "$3" "$4" "$5" prefix="$3" NO_GETTEXT=1 NO_TCLTK=1 NO_PERL=1 NO_PYTHON=1 NO_RUST=1 \
                    INSTALL_SYMLINKS=1 ETC_GITCONFIG=/etc/gitconfig ETC_GITATTRIBUTES=/etc/gitattributes CC="$CC"
                out="$2" target="$3" jobs="$4" tmp="$5"
                shift 5
                make -j"$jobs" "$@" all
                make "$@" DESTDIR="$tmp/root" install
                mv "$tmp/root$target" "$out"
            "#,
        },
        "ruby" => Recipe {
            packages: &["gcc", "g++", "make", "libc6-dev", "pkg-config", "libssl-dev", "libyaml-dev", "zlib1g-dev", "libffi-dev", "libgmp-dev", "libreadline-dev"],
            script: r#"
                cd "$1"
                ./configure --prefix="$3" --disable-install-doc CC="$CC"
                make -j"$4"
                make install DESTDIR="$5/root"
                mv "$5/root$3" "$2"
            "#,
        },
        "php" => Recipe {
            packages: &[
                "gcc", "g++", "make", "libc6-dev", "pkg-config", "libxml2-dev", "libsqlite3-dev", "libssl-dev", "libcurl4-openssl-dev", "zlib1g-dev",
                "libonig-dev", "libzip-dev", "libpng-dev", "libjpeg-dev", "libwebp-dev", "libfreetype-dev", "libicu-dev", "libpq-dev", "libsodium-dev",
                "libreadline-dev", "libbz2-dev",
            ],
            script: r#"
                cd "$1"
                ./configure --prefix="$3" --with-config-file-path="$3/etc" --with-config-file-scan-dir="$3/etc/conf.d" \
                    --enable-fpm --enable-mbstring --enable-intl --enable-bcmath --enable-pcntl --enable-sockets --enable-exif \
                    --enable-soap --enable-gd --with-jpeg --with-webp --with-freetype --with-openssl --with-curl --with-zlib \
                    --with-zip --with-bz2 --with-readline --with-sodium --with-mysqli=mysqlnd --with-pdo-mysql=mysqlnd \
                    --with-pgsql --with-pdo-pgsql CC="$CC"
                make -j"$4"
                make install INSTALL_ROOT="$5/root"
                mkdir -p "$5/root$3/etc/conf.d"
                cp php.ini-production "$5/root$3/etc/php.ini"
                mv "$5/root$3/sbin/php-fpm" "$5/root$3/bin/php-fpm"
                cp "$5/composer" "$5/root$3/bin/composer"
                chmod 755 "$5/root$3/bin/composer"
                mv "$5/root$3" "$2"
            "#,
        },
        "redis" => Recipe {
            packages: &TOOLS,
            // `src` leaves out the separate search and JSON modules, which need far more to compile.
            script: r#"
                cd "$1/src"
                make -j"$4" BUILD_TLS=no USE_SYSTEMD=no CC="$CC" redis-server redis-cli
                mkdir -p "$2/bin"
                cp redis-server redis-cli "$2/bin/"
            "#,
        },
        "unrar" => Recipe {
            packages: &["g++", "make", "libc6-dev"],
            script: r#"
                cd "$1"
                make -j"$4" unrar
                mkdir -p "$2"
                cp unrar license.txt "$2/"
            "#,
        },
        _ => return None,
    })
}

/// The command line that runs a recipe: gently, so running apps keep their processor time.
pub(super) fn recipe_command(script: &str) -> String {
    // The compiler's output goes to a file. After a failure only the lines that say why are shown.
    format!(
        r#"set -e
umask 022
export LC_ALL=C CC='{COMPILER}'
log="$5/build.log"
exec 3>&1 >"$log" 2>&1
trap 'code=$?; [ "$code" = 0 ] || {{ grep -iE "error[: ]" "$log" | head -n 8 >&3; echo ... >&3; tail -n 6 "$log" >&3; }}; exit $code' EXIT
{script}"#
    )
}

/// How many files to compile at once: one per processor, but each can need 700 MB of memory.
pub(super) fn jobs() -> usize {
    let cpus = std::thread::available_parallelism().map_or(1, |n| n.get());
    let free_kb = std::fs::read_to_string("/proc/meminfo")
        .ok()
        .and_then(|t| t.lines().find_map(|l| l.strip_prefix("MemAvailable:")?.split_whitespace().next()?.parse::<usize>().ok()));
    free_kb.map_or(cpus, |kb| cpus.min(kb / 700_000)).max(1)
}

/// Older versions don't compile against the libraries of current systems, or lack what WebDep needs.
pub(super) fn oldest(id: &str) -> Option<&'static str> {
    Some(match id {
        "git" => "2.30",
        "python" => "3.8",
        "php" => "8.1",
        "ruby" => "3.1",
        "mariadb" => "10.6",
        "redis" => "6.2",
        "unrar" => "6.0",
        "postgres" => "14",
        _ => return None,
    })
}

/// Finds the official files of `version`. `Ok(None)` when it doesn't exist.
pub(super) fn find(id: &str, version: &str, arch: &str) -> Result<Option<Download>, String> {
    let text = |url: &str| match fetch_text(url) {
        Ok(t) => Ok(Some(t)),
        Err(e) if e.contains("error: 404") => Ok(None),
        Err(e) => Err(e),
    };
    let single = |url: String, checksum: String| Download { version: version.into(), url, checksum, ..Default::default() };
    Ok(match id {
        "python" => {
            // One line per release with every file in it, about 25 MB.
            let list = fetch_text_up_to("https://raw.githubusercontent.com/astral-sh/versions/main/v1/python-build-standalone.ndjson", 80_000_000)?;
            python_download(&list, version, arch)
        }
        "git" => {
            let file = format!("git-{version}.tar.gz");
            let base = "https://www.kernel.org/pub/software/scm/git";
            let sums = text(&format!("{base}/sha256sums.asc"))?.unwrap_or_default();
            checksum_of(&sums, &file).map(|sum| single(format!("{base}/{file}"), sum))
        }
        "ruby" => {
            let index = text("https://cache.ruby-lang.org/pub/ruby/index.txt")?.unwrap_or_default();
            ruby_download(&index, version).map(|(url, sum)| single(url, sum))
        }
        "redis" => {
            let list = text("https://raw.githubusercontent.com/redis/redis-hashes/master/README")?.unwrap_or_default();
            redis_checksum(&list, version).map(|sum| single(format!("https://download.redis.io/releases/redis-{version}.tar.gz"), sum))
        }
        "php" => {
            let release = text(&format!("https://www.php.net/releases/index.php?json&version={version}"))?.unwrap_or_default();
            match php_download(&release, version) {
                None => None,
                Some((url, checksum)) => {
                    let base = "https://getcomposer.org/download/latest-stable/composer.phar";
                    let sums = text(&format!("{base}.sha256sum"))?.unwrap_or_default();
                    let sum = checksum_of(&sums, "composer.phar").ok_or("Composer's checksum could not be read")?;
                    let composer = ExtraFile { name: "composer".into(), url: base.into(), checksum: sum };
                    Some(Download { extra: vec![composer], ..single(url, checksum) })
                }
            }
        }
        // RARLAB publishes no checksums. The file comes straight from its site over HTTPS.
        "unrar" => {
            let url = format!("https://www.rarlab.com/rar/unrarsrc-{version}.tar.gz");
            super::module_releases::url_exists(&url)?.then(|| single(url, String::new()))
        }
        "mariadb" => {
            let os = std::fs::read_to_string("/etc/os-release").unwrap_or_default();
            let arch = if arch == "aarch64" { "arm64" } else { "amd64" };
            let base = format!("https://archive.mariadb.org/mariadb-{version}/repo");
            let mut found = None;
            for (system, codename) in mariadb_repositories(&os) {
                let repo = format!("{base}/{system}");
                let Some(packages) = text(&format!("{repo}/dists/{codename}/main/binary-{arch}/Packages"))? else { continue };
                found = mariadb_download(&packages, version, &repo);
                if found.is_some() {
                    break;
                }
            }
            found
        }
        _ => None,
    })
}

fn python_download(list: &str, version: &str, arch: &str) -> Option<Download> {
    let start = format!("{version}+");
    let platform = format!("{arch}-unknown-linux-gnu");
    // Newest build of this version first; the cheap text check saves reading every line.
    list.lines().filter(|l| l.contains(&start)).find_map(|line| {
        let release: serde_json::Value = serde_json::from_str(line).ok()?;
        if !release["version"].as_str()?.starts_with(&start) {
            return None;
        }
        let file = release["artifacts"].as_array()?.iter().find(|a| {
            a["platform"] == platform.as_str() && a["variant"] == "install_only" && a["archive_format"] == "tar.gz"
        })?;
        Some(Download { version: version.into(), url: file["url"].as_str()?.into(), checksum: file["sha256"].as_str()?.into(), ..Default::default() })
    })
}

/// Lines: name, address, SHA-1, SHA-256, SHA-512.
fn ruby_download(index: &str, version: &str) -> Option<(String, String)> {
    let name = format!("ruby-{version}");
    index.lines().find_map(|l| {
        let mut parts = l.split_whitespace();
        let (n, url) = (parts.next()?, parts.next()?);
        (n == name && url.ends_with(".tar.gz")).then(|| Some((url.to_string(), parts.nth(1)?.to_string())))?
    })
}

/// Lines: `hash redis-7.2.4.tar.gz sha256 <hash> <address>`.
fn redis_checksum(list: &str, version: &str) -> Option<String> {
    let file = format!("redis-{version}.tar.gz");
    list.lines().find_map(|l| {
        let p: Vec<&str> = l.split_whitespace().collect();
        (p.len() >= 4 && p[1] == file && p[2] == "sha256").then(|| p[3].to_string())
    })
}

fn php_download(release: &str, version: &str) -> Option<(String, String)> {
    let v: serde_json::Value = serde_json::from_str(release).ok()?;
    let file = format!("php-{version}.tar.gz");
    let sum = v["source"].as_array()?.iter().find(|s| s["filename"] == file.as_str())?["sha256"].as_str()?;
    let url = if v["museum"] == true {
        format!("https://museum.php.net/php{}/{file}", version.split('.').next()?)
    } else {
        format!("https://www.php.net/distributions/{file}")
    };
    Some((url, sum.to_string()))
}

/// Repositories whose packages can run here, best first: this system's own, then those made for
/// older releases of it.
fn mariadb_repositories(os_release: &str) -> Vec<(&'static str, String)> {
    let field = |name: &str| {
        os_release.lines().find_map(|l| l.strip_prefix(name)?.strip_prefix('=')).map(|v| v.trim_matches('"').to_string()).unwrap_or_default()
    };
    let ubuntu_name = field("UBUNTU_CODENAME");
    let (system, known, own): (_, &[&str], _) = if field("ID") == "ubuntu" || !ubuntu_name.is_empty() {
        ("ubuntu", &["resolute", "noble", "jammy", "focal"], if ubuntu_name.is_empty() { field("VERSION_CODENAME") } else { ubuntu_name })
    } else {
        ("debian", &["trixie", "bookworm", "bullseye"], field("VERSION_CODENAME"))
    };
    let older = known.iter().position(|k| *k == own).map_or(0, |i| i + 1);
    let mut names = vec![own];
    names.extend(known[older..].iter().map(|k| k.to_string()));
    names.into_iter().filter(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_lowercase())).map(|n| (system, n)).collect()
}

/// The packages that hold the server and its tools, and the libraries those need.
fn mariadb_download(packages: &str, version: &str, repo: &str) -> Option<Download> {
    let line: String = version.split('.').take(2).collect::<Vec<_>>().join(".");
    let mut files = Vec::new();
    let mut libraries = Vec::new();
    for entry in packages.split("\n\n") {
        let field = |name: &str| entry.lines().find_map(|l| l.strip_prefix(name)?.strip_prefix(": ")).unwrap_or("").trim();
        // Up to 10.x the name ends in the release line, and a package without it is empty.
        let name = field("Package");
        let plain = name.strip_suffix(&format!("-{line}")).unwrap_or(name);
        let wanted = ["mariadb-server", "mariadb-server-core", "mariadb-client", "mariadb-client-core"].contains(&plain);
        if !wanted || !field("Version").trim_start_matches("1:").starts_with(&format!("{version}+")) || files.iter().any(|f: &ExtraFile| f.name == name) {
            continue;
        }
        files.push(ExtraFile { name: name.into(), url: format!("{repo}/{}", field("Filename")), checksum: field("SHA256").into() });
        for need in field("Depends").split(',') {
            let need = need.split('|').next().unwrap_or("").split_whitespace().next().unwrap_or("").split(':').next().unwrap_or("");
            if need.starts_with("lib") && !need.starts_with("libmariadb") && !need.ends_with("-perl") && !libraries.iter().any(|l| l == need) {
                libraries.push(need.to_string());
            }
        }
    }
    let has = |part: &str| files.iter().any(|f| f.name.starts_with(part));
    (has("mariadb-server-core") && has("mariadb-client-core")).then(|| Download { version: version.into(), extra: files, libraries, ..Default::default() })
}

/// The newest UnRAR source on RARLAB's download page.
pub(super) fn newest_unrar(page: &str) -> Option<String> {
    page.match_indices("unrarsrc-")
        .filter_map(|(i, m)| page[i + m.len()..].split(".tar").next())
        .filter(|v| super::module_releases::is_plain_version(v))
        .max_by(|a, b| compare(a, b))
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn python_builds_are_found_by_exact_version() {
        let file = |variant: &str, sum: &str| format!(r#"{{"platform":"aarch64-unknown-linux-gnu","variant":"{variant}","url":"https://x/{sum}","archive_format":"tar.gz","sha256":"{sum}"}}"#);
        let list = [
            format!(r#"{{"version":"3.12.40+2","artifacts":[{}]}}"#, file("install_only", "wrong")),
            format!(r#"{{"version":"3.12.4+2","artifacts":[{},{}]}}"#, file("install_only_stripped", "no"), file("install_only", "new")),
            format!(r#"{{"version":"3.12.4+1","artifacts":[{}]}}"#, file("install_only", "old")),
        ]
        .join("\n");
        assert_eq!(python_download(&list, "3.12.4", "aarch64").unwrap().checksum, "new");
        assert!(python_download(&list, "3.12.4", "x86_64").is_none());
        assert!(python_download(&list, "3.12", "aarch64").is_none());
    }

    #[test]
    fn a_failed_build_says_why() {
        let dir = std::env::temp_dir().join(format!("webdep-recipe-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let run = |script: &str| {
            let d = dir.to_string_lossy();
            std::process::Command::new("sh").args(["-c", &recipe_command(script), "sh", &d, &d, &d, "1", &d]).output().unwrap()
        };
        let failed = run("echo 'a.c:1: error: no such type'; seq 1 100; false; echo never");
        let text = String::from_utf8_lossy(&failed.stdout).into_owned();
        assert!(!failed.status.success());
        assert!(text.contains("no such type") && text.contains("100") && !text.contains("\n50\n") && !text.contains("never"), "{text}");
        assert!(run("set -- x; echo fine").status.success());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn source_lists_are_read() {
        let ruby = "ruby-3.3.1\thttps://r/ruby-3.3.1.tar.gz\ts1\ts256\ts512\nruby-3.3.1\thttps://r/ruby-3.3.1.zip\ta\tb\tc\nruby-3.3.10\thttps://r/ruby-3.3.10.tar.gz\tx\ty\tz\n";
        assert_eq!(ruby_download(ruby, "3.3.1"), Some(("https://r/ruby-3.3.1.tar.gz".into(), "s256".into())));
        assert_eq!(redis_checksum("hash redis-7.2.4.tar.gz sha256 aa http://x\n", "7.2.4").as_deref(), Some("aa"));
        assert!(redis_checksum("hash redis-7.2.4.tar.gz sha256 aa http://x\n", "7.2").is_none());
        let php = |museum: bool| format!(r#"{{"source":[{{"filename":"php-8.1.2.tar.gz","sha256":"bb"}}],"museum":{museum}}}"#);
        assert_eq!(php_download(&php(false), "8.1.2").unwrap().0, "https://www.php.net/distributions/php-8.1.2.tar.gz");
        assert_eq!(php_download(&php(true), "8.1.2").unwrap().0, "https://museum.php.net/php8/php-8.1.2.tar.gz");
        assert!(php_download(r#"{"error":"Unknown version"}"#, "8.1.99").is_none());
        assert_eq!(newest_unrar("unrarsrc-7.2.9.tar.gz unrarsrc-7.2.10.tar.gz").as_deref(), Some("7.2.10"));
    }

    #[test]
    fn mariadb_packages_of_this_or_an_older_system_are_used() {
        let names = |os: &str| mariadb_repositories(os).into_iter().map(|(s, c)| format!("{s}/{c}")).collect::<Vec<_>>();
        assert_eq!(names("ID=ubuntu\nVERSION_CODENAME=noble\nUBUNTU_CODENAME=noble\n"), ["ubuntu/noble", "ubuntu/jammy", "ubuntu/focal"]);
        assert_eq!(names("ID=debian\nVERSION_CODENAME=bookworm\n"), ["debian/bookworm", "debian/bullseye"]);
        // A release newer than this list.
        assert_eq!(names("ID=ubuntu\nVERSION_CODENAME=zesty\n")[..2], ["ubuntu/zesty", "ubuntu/resolute"]);
        assert_eq!(names("ID=linuxmint\nVERSION_CODENAME=\"zena\"\nUBUNTU_CODENAME=noble\n")[0], "ubuntu/noble");

        let list = "Package: mariadb-server-core\nVersion: 1:11.4.4+maria~ubu2404\nDepends: mariadb-common (>= 1:11.4.4), libc6 (>= 2.38), libpcre2-8-0 (>= 10.22)\nFilename: pool/core.deb\nSHA256: aa\n\n\
            Package: mariadb-server-core\nVersion: 1:11.4.3+maria~ubu2404\nFilename: pool/old.deb\nSHA256: bb\n\n\
            Package: mariadb-client-core\nVersion: 1:11.4.4+maria~ubu2404\nDepends: libmariadb3 (>= 10.5.4), libncurses6 (>= 6), libc6\nFilename: pool/client.deb\nSHA256: cc\n";
        let d = mariadb_download(list, "11.4.4", "https://m/repo").unwrap();
        assert_eq!(d.extra.iter().map(|f| f.url.as_str()).collect::<Vec<_>>(), ["https://m/repo/pool/core.deb", "https://m/repo/pool/client.deb"]);
        assert_eq!(d.libraries, ["libc6", "libpcre2-8-0", "libncurses6"]);
        assert!(mariadb_download(list, "11.4", "https://m/repo").is_none());
        let old = "Package: mariadb-server-core-10.6\nVersion: 1:10.6.20+maria~ubu2204\nFilename: a\nSHA256: aa\n\nPackage: mariadb-client-core-10.6\nVersion: 1:10.6.20+maria~ubu2204\nFilename: b\nSHA256: bb\n";
        assert_eq!(mariadb_download(old, "10.6.20", "https://m").unwrap().extra.len(), 2);
    }
}
