//! Writes the published site into `site/out`: the pad's files under the address of their release,
//! the page that names this address, and the service worker that keeps the release for work
//! without a network. Learn and Generate Symbols need the program's server and are not published.
//!
//! `cargo run --release` in `site/`, then `wrangler deploy` there.

use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::{env, fs};

/// What the pad's page loads: files and whole folders of the program.
const PARTS: [&str; 11] = [
    "app.js",
    "styles.css",
    "favicon.svg",
    "modules",
    "web",
    "assets",
    "vendor/pdf.min.js",
    "vendor/pdf.worker.min.js",
    "vendor/pdf-cmaps",
    "vendor/pdf-fonts",
    "vendor/perfect-freehand-package/package/dist/esm/index.mjs",
];

/// Where a text of the site names its release.
const RELEASE: &str = "{{release}}";

struct File {
    /// From the program's folder, with "/" between the names.
    path: String,
    bytes: Vec<u8>,
}

fn main() -> ExitCode {
    let root = env::args_os()
        .nth(1)
        .map_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join(".."), PathBuf::from);
    match publish(&root) {
        Ok(summary) => {
            println!("{summary}");
            ExitCode::SUCCESS
        }
        Err(reason) => {
            eprintln!("site-release: {reason}");
            ExitCode::FAILURE
        }
    }
}

fn publish(root: &Path) -> Result<String, String> {
    let site = root.join("site");
    let page = read_text(&root.join("index.html"))?;
    let head = read_text(&site.join("head.html"))?;
    let worker = read_text(&site.join("sw.js"))?;
    let manifest = read_text(&site.join("manifest.webmanifest"))?;
    let headers = read_text(&site.join("_headers"))?;

    let mut files = Vec::new();
    for part in PARTS {
        read_part(root, part, &mut files)?;
    }
    // The release is named by what is written, so another way of writing the page is another release.
    let page = write_page(&page, &head)?;
    let texts = [&page, &worker, &manifest, &headers].map(|text| text.as_bytes());
    let release = name_release(&texts, &files);

    // `out` is this program's own folder: nothing else is kept in it.
    let out = site.join("out");
    if out.exists() {
        fs::remove_dir_all(&out).map_err(|error| told(&out, &error))?;
    }
    let home = out.join("r").join(&release);
    for file in &files {
        write(&home.join(&file.path), &file.bytes)?;
    }
    write(&out.join("index.html"), name_in("head.html", &page, &release)?.as_bytes())?;
    write(&out.join("sw.js"), write_worker(&worker, &release, &files).as_bytes())?;
    let manifest = name_in("manifest.webmanifest", &manifest, &release)?;
    write(&out.join("manifest.webmanifest"), manifest.as_bytes())?;
    write(&out.join("_headers"), headers.as_bytes())?;

    let bytes: usize = files.iter().map(|file| file.bytes.len()).sum();
    Ok(format!(
        "release {release}: {} files, {bytes} bytes in {}",
        files.len(),
        out.display()
    ))
}

/// A file, or every file of a folder in the order of their names. Names that begin with a dot are
/// not the program's: its own server never answers them either.
fn read_part(root: &Path, part: &str, files: &mut Vec<File>) -> Result<(), String> {
    let at = root.join(part);
    let kind = fs::metadata(&at).map_err(|error| told(&at, &error))?;
    if !kind.is_dir() {
        if !is_plain(part) {
            return Err(format!("{part}: an address cannot hold this name as it is"));
        }
        let bytes = fs::read(&at).map_err(|error| told(&at, &error))?;
        files.push(File { path: part.to_owned(), bytes });
        return Ok(());
    }
    let mut names = Vec::new();
    for entry in fs::read_dir(&at).map_err(|error| told(&at, &error))? {
        let name = entry.map_err(|error| told(&at, &error))?.file_name();
        let name = name.into_string().map_err(|_| format!("{}: a name that is no text", at.display()))?;
        if !name.starts_with('.') {
            names.push(name);
        }
    }
    names.sort();
    for name in names {
        read_part(root, &format!("{part}/{name}"), files)?;
    }
    Ok(())
}

/// The names of the release's files stand in addresses and in the worker's list unchanged.
fn is_plain(path: &str) -> bool {
    !path.is_empty()
        && path.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-' | b'/'))
}

/// A release is named by all it consists of: another byte anywhere gives another name, the same
/// bytes the same one. (FNV-1a over every text and file, each with its length before it.)
fn name_release(texts: &[&[u8]], files: &[File]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut take = |bytes: &[u8]| {
        let length = (bytes.len() as u64).to_le_bytes();
        for &byte in length.iter().chain(bytes) {
            hash = (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3);
        }
    };
    for text in texts {
        take(text);
    }
    for file in files {
        take(file.path.as_bytes());
        take(&file.bytes);
    }
    format!("{hash:016x}")
}

/// The site's page is the program's page with the site's own lines after the line that names its
/// encoding. That line has to stay first, and the address of the release has to stand before
/// everything that is loaded from it.
fn write_page(page: &str, head: &str) -> Result<String, String> {
    const ENCODING: &str = "<meta charset=";
    let mut places = page.match_indices(ENCODING);
    let (Some((at, _)), None) = (places.next(), places.next()) else {
        return Err(format!("index.html: one line with {ENCODING} is expected, and only one"));
    };
    let Some(line_end) = page[at..].find('\n') else {
        return Err("index.html ends with the line that names its encoding".to_owned());
    };
    let (before, after) = page.split_at(at + line_end + 1);
    Ok(format!("{before}{head}{after}"))
}

/// The worker's text with the two names it is written for before it.
fn write_worker(worker: &str, release: &str, files: &[File]) -> String {
    let list: Vec<String> = files.iter().map(|file| format!("\"{}\"", file.path)).collect();
    format!(
        "const RELEASE = \"{release}\";\nconst FILES = [{}];\n{worker}",
        list.join(",")
    )
}

fn name_in(name: &str, text: &str, release: &str) -> Result<String, String> {
    if !text.contains(RELEASE) {
        return Err(format!("site/{name}: {RELEASE} is expected in it"));
    }
    Ok(text.replace(RELEASE, release))
}

fn read_text(at: &Path) -> Result<String, String> {
    fs::read_to_string(at).map_err(|error| told(at, &error))
}

fn write(at: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(folder) = at.parent() {
        fs::create_dir_all(folder).map_err(|error| told(folder, &error))?;
    }
    fs::write(at, bytes).map_err(|error| told(at, &error))
}

fn told(at: &Path, error: &std::io::Error) -> String {
    format!("{}: {error}", at.display())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(path: &str, bytes: &[u8]) -> File {
        File { path: path.to_owned(), bytes: bytes.to_vec() }
    }

    #[test]
    fn the_same_bytes_give_the_same_release_and_any_other_byte_another_one() {
        let name = |texts: &[&[u8]], files: &[File]| name_release(texts, files);
        let usual = name(&[b"page"], &[file("a.js", b"one"), file("b.js", b"two")]);
        assert_eq!(usual.len(), 16);
        assert_eq!(usual, name(&[b"page"], &[file("a.js", b"one"), file("b.js", b"two")]));
        assert_ne!(usual, name(&[b"Page"], &[file("a.js", b"one"), file("b.js", b"two")]));
        assert_ne!(usual, name(&[b"page"], &[file("a.js", b"onE"), file("b.js", b"two")]));
        assert_ne!(usual, name(&[b"page"], &[file("c.js", b"one"), file("b.js", b"two")]));
        assert_ne!(usual, name(&[b"page"], &[file("a.js", b"one")]));
    }

    #[test]
    fn bytes_that_move_to_the_neighbour_give_another_release() {
        let split = name_release(&[], &[file("a", b"12"), file("b", b"3")]);
        assert_ne!(split, name_release(&[], &[file("a", b"1"), file("b", b"23")]));
        assert_ne!(split, name_release(&[], &[file("a1", b"2"), file("b", b"3")]));
        assert_ne!(name_release(&[b"ab", b"c"], &[]), name_release(&[b"a", b"bc"], &[]));
    }

    #[test]
    fn the_sites_lines_follow_the_line_of_the_encoding() {
        let page = "<!doctype html>\n<html>\n  <head>\n    <meta charset=\"UTF-8\" />\n    <link href=\"./a.css\" />\n  </head>\n</html>\n";
        let written = write_page(page, "    <base href=\"/r/x/\" />\n").unwrap();
        assert_eq!(
            written,
            "<!doctype html>\n<html>\n  <head>\n    <meta charset=\"UTF-8\" />\n    <base href=\"/r/x/\" />\n    <link href=\"./a.css\" />\n  </head>\n</html>\n"
        );
    }

    #[test]
    fn a_page_without_its_one_line_of_the_encoding_is_refused() {
        assert!(write_page("<html></html>\n", "x").is_err());
        assert!(write_page("<meta charset=\"UTF-8\" />\n<meta charset=\"UTF-8\" />\n", "x").is_err());
        assert!(write_page("<meta charset=\"UTF-8\" />", "x").is_err());
    }

    #[test]
    fn the_worker_is_told_its_release_and_files() {
        let text = write_worker("self.x = 1;\n", "0123456789abcdef", &[file("app.js", b""), file("modules/a.js", b"")]);
        assert_eq!(
            text,
            "const RELEASE = \"0123456789abcdef\";\nconst FILES = [\"app.js\",\"modules/a.js\"];\nself.x = 1;\n"
        );
    }

    #[test]
    fn only_names_that_an_address_holds_unchanged_are_plain() {
        assert!(is_plain("vendor/pdf-cmaps/78-EUC-H.bcmap"));
        assert!(is_plain("assets/thanos_dust_1-2x.ogg"));
        for name in ["", "a b.js", "a\".js", "a?.js", "a#.js", "a%20.js", "ж.js", "a\\b.js"] {
            assert!(!is_plain(name), "{name}");
        }
    }

    #[test]
    fn a_text_that_does_not_name_the_release_is_refused() {
        assert_eq!(name_in("head.html", "<base href=\"/r/{{release}}/\" />", "abc").unwrap(), "<base href=\"/r/abc/\" />");
        assert!(name_in("head.html", "<base href=\"/r/\" />", "abc").is_err());
    }
}
