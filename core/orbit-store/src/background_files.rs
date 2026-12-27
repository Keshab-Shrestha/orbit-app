//! Background pictures (ADR-169): plain files in `<data dir>/backgrounds/`. No table.
//! A read lists and serves files. An add writes one new file (atomic, 0600). A remove deletes one listed regular file.
use std::{
    fs,
    io::{Read, Write},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

/// The folder name inside the data folder.
pub const BACKGROUNDS_DIR: &str = "backgrounds";
/// The largest picture, in bytes (12 MB).
pub const BACKGROUND_MAX_BYTES: u64 = 12 * 1024 * 1024;
/// The most pictures in a list.
pub const BACKGROUNDS_MAX: usize = 50;
const NAME_MAX: usize = 80;

/// One listed picture.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackgroundFile {
    pub name: String,
    pub size: u64,
    /// Modified time in ms since the epoch.
    pub modified_ms: u64,
    /// Modified time in ns since the epoch (for the ETag).
    pub modified_ns: u128,
}

/// A picture with its bytes.
#[derive(Debug)]
pub struct BackgroundData {
    pub file: BackgroundFile,
    pub content_type: &'static str,
    pub bytes: Vec<u8>,
}

/// The content type of a name by its extension. `None` when the extension is not allowed.
pub fn background_content_type(name: &str) -> Option<&'static str> {
    let ext = name.rsplit_once('.')?.1.to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

/// `^[A-Za-z0-9][A-Za-z0-9._ -]{0,79}$` and an allowed extension. Checks the decoded name.
pub fn valid_background_name(name: &str) -> bool {
    name.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && name.len() <= NAME_MAX
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ' ' | '-'))
        && background_content_type(name).is_some()
}

fn describe(name: &str, meta: &fs::Metadata) -> Option<BackgroundFile> {
    if !meta.is_file() || meta.len() == 0 || meta.len() > BACKGROUND_MAX_BYTES {
        return None;
    }
    let ns = meta.modified().ok()?.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    Some(BackgroundFile { name: name.to_owned(), size: meta.len(), modified_ms: (ns / 1_000_000) as u64, modified_ns: ns })
}

/// List the pictures of `<data_dir>/backgrounds`, sorted by name, at most 50. A missing folder gives an empty list.
/// A link, a folder, a bad name, a bad extension and a file of 0 bytes or more than 12 MB are skipped.
pub fn list_backgrounds(data_dir: &Path) -> Vec<BackgroundFile> {
    let Ok(entries) = fs::read_dir(data_dir.join(BACKGROUNDS_DIR)) else { return Vec::new() };
    let mut files: Vec<BackgroundFile> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            if !valid_background_name(&name) {
                return None;
            }
            describe(&name, &fs::symlink_metadata(e.path()).ok()?)
        })
        .collect();
    files.sort_by(|a, b| a.name.cmp(&b.name));
    files.truncate(BACKGROUNDS_MAX);
    files
}

/// Read one picture. `None` for any name that the list would not show.
/// The name is checked here, and no path is built before that. Only names in the first 50 of the list are served.
pub fn read_background(data_dir: &Path, name: &str) -> Option<BackgroundData> {
    if !valid_background_name(name) {
        return None;
    }
    let content_type = background_content_type(name)?;
    if !list_backgrounds(data_dir).iter().any(|f| f.name == name) {
        return None;
    }
    let path = data_dir.join(BACKGROUNDS_DIR).join(name);
    let before = fs::symlink_metadata(&path).ok()?;
    let file = describe(name, &before)?;
    let handle = fs::File::open(&path).ok()?;
    let after = handle.metadata().ok()?;
    // A link swapped in after the check would open another file: the opened file must be the checked one.
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if before.dev() != after.dev() || before.ino() != after.ino() {
            return None;
        }
    }
    if !after.is_file() {
        return None;
    }
    let mut bytes = Vec::with_capacity(file.size as usize);
    handle.take(BACKGROUND_MAX_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.is_empty() || bytes.len() as u64 > BACKGROUND_MAX_BYTES {
        return None;
    }
    Some(BackgroundData { file, content_type, bytes })
}

/// Why an add failed.
#[derive(Debug)]
pub enum AddError {
    /// The bytes are not a JPEG, PNG or WebP picture (an empty body too).
    Unsupported,
    /// The picture is more than 12 MB.
    TooLarge,
    /// The folder already holds 50 pictures.
    TooMany,
    /// A file system error.
    Io(std::io::Error),
}

impl From<std::io::Error> for AddError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}

/// The extension that the magic bytes show: `jpg`, `png` or `webp`. `None` for any other bytes.
pub fn detect_background_format(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpg")
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("png")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("webp")
    } else {
        None
    }
}

const STEM_MAX: usize = 60;
const FALLBACK_STEM: &str = "picture";

/// The safe stem of a suggested name (no extension). Keeps the base name, maps every character outside
/// `[A-Za-z0-9._ -]` to `-`, trims leading dots, spaces and dashes, and cuts to 60 characters.
pub fn sanitize_background_stem(suggested: &str) -> String {
    let base = suggested.rsplit(['/', '\\']).next().unwrap_or("");
    let base: String = base.chars().filter(|c| !c.is_control()).collect();
    // A last dot part of 1 to 5 letters or digits is an extension: the detected format replaces it.
    let stem = match base.rsplit_once('.') {
        Some((head, ext)) if !head.is_empty() && (1..=5).contains(&ext.len()) && ext.chars().all(|c| c.is_ascii_alphanumeric()) => head,
        _ => base.as_str(),
    };
    let mapped: String = stem.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ' ' | '-') { c } else { '-' }).collect();
    let trimmed = mapped.trim_start_matches(['.', ' ', '-']);
    let cut: String = trimmed.chars().take(STEM_MAX).collect();
    let cut = cut.trim_end_matches([' ', '.']);
    if cut.is_empty() { FALLBACK_STEM.to_owned() } else { cut.to_owned() }
}

/// Add a picture. Checks size and magic bytes, picks a free name (`name.ext`, `name-2.ext`, ...), and writes it
/// atomically: a temp file in the same folder (0600, synced), then a hard link to the final name (never replaces a file or a link),
/// then the temp file goes. The folder is created with mode 0700 when missing.
pub fn add_background(data_dir: &Path, suggested: &str, bytes: &[u8]) -> Result<BackgroundFile, AddError> {
    if bytes.len() as u64 > BACKGROUND_MAX_BYTES {
        return Err(AddError::TooLarge);
    }
    let ext = detect_background_format(bytes).ok_or(AddError::Unsupported)?;
    let folder = data_dir.join(BACKGROUNDS_DIR);
    ensure_folder(&folder)?;
    if list_backgrounds(data_dir).len() >= BACKGROUNDS_MAX {
        return Err(AddError::TooMany);
    }
    let stem = sanitize_background_stem(suggested);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let temp = folder.join(format!(".upload-{}-{nanos}.tmp", std::process::id()));
    let result = write_temp(&temp, bytes).and_then(|()| link_free_name(&folder, &temp, &stem, ext));
    let _ = fs::remove_file(&temp);
    let name = result?;
    let _ = fs::File::open(&folder).and_then(|d| d.sync_all());
    let meta = fs::symlink_metadata(folder.join(&name))?;
    describe(&name, &meta).ok_or_else(|| std::io::Error::other("the new file is not listable").into())
}

fn ensure_folder(folder: &Path) -> std::io::Result<()> {
    match fs::symlink_metadata(folder) {
        Ok(m) if m.is_dir() => Ok(()),
        Ok(_) => Err(std::io::Error::other("the backgrounds folder is a link or not a folder")),
        Err(_) => crate::private_fs::directory().create(folder),
    }
}

fn write_temp(temp: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = crate::private_fs::file().write(true).create_new(true).open(temp)?;
    file.write_all(bytes)?;
    file.sync_all()
}

fn link_free_name(folder: &Path, temp: &Path, stem: &str, ext: &str) -> std::io::Result<String> {
    for n in 1..=1000 {
        let name = if n == 1 { format!("{stem}.{ext}") } else { format!("{stem}-{n}.{ext}") };
        debug_assert!(valid_background_name(&name));
        match fs::hard_link(temp, folder.join(&name)) {
            Ok(()) => return Ok(name),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::other("no free name"))
}

/// Remove one picture. `false` when the list would not show the name. Only a regular file is removed, never a link.
pub fn remove_background(data_dir: &Path, name: &str) -> std::io::Result<bool> {
    if !valid_background_name(name) || !list_backgrounds(data_dir).iter().any(|f| f.name == name) {
        return Ok(false);
    }
    let path = data_dir.join(BACKGROUNDS_DIR).join(name);
    if !fs::symlink_metadata(&path)?.is_file() {
        return Ok(false);
    }
    fs::remove_file(path)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(dir: &Path, name: &str, len: usize) {
        let folder = dir.join(BACKGROUNDS_DIR);
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join(name), vec![7u8; len]).unwrap();
    }

    #[test]
    fn names_follow_the_rule() {
        for ok in ["a.jpg", "Pano rama-1_x.JPEG", "0.png", "x.WebP"] {
            assert!(valid_background_name(ok), "{ok}");
        }
        let long = format!("{}.png", "a".repeat(76));
        let too_long = format!("{}.png", "a".repeat(77));
        assert!(valid_background_name(&long) && !valid_background_name(&too_long));
        for bad in ["", ".hidden.png", "a/b.png", "a\\b.png", "..", "a.gif", "a", "a.png\0", "a\n.png", "é.png", "%2e.png", " a.png", "-a.png", "a.png.txt"] {
            assert!(!valid_background_name(bad), "{bad:?}");
        }
    }

    #[test]
    fn the_list_skips_what_it_must() {
        let dir = tempfile::tempdir().unwrap();
        assert!(list_backgrounds(dir.path()).is_empty());
        assert!(!dir.path().join(BACKGROUNDS_DIR).exists(), "a read never creates the folder");
        put(dir.path(), "b.png", 5);
        put(dir.path(), "a.jpg", 1);
        put(dir.path(), "empty.png", 0);
        put(dir.path(), "big.png", BACKGROUND_MAX_BYTES as usize + 1);
        put(dir.path(), "edge.webp", BACKGROUND_MAX_BYTES as usize);
        put(dir.path(), "note.txt", 5);
        put(dir.path(), ".hidden.png", 5);
        put(dir.path(), "bad$name.png", 5);
        let folder = dir.path().join(BACKGROUNDS_DIR);
        fs::create_dir(folder.join("dir.png")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(folder.join("a.jpg"), folder.join("link.jpg")).unwrap();
        let names: Vec<_> = list_backgrounds(dir.path()).into_iter().map(|f| f.name).collect();
        assert_eq!(names, ["a.jpg", "b.png", "edge.webp"]);
    }

    #[test]
    fn the_list_has_at_most_50() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..60 {
            put(dir.path(), &format!("p{i:02}.png"), 1);
        }
        let list = list_backgrounds(dir.path());
        assert_eq!((list.len(), list[0].name.as_str(), list[49].name.as_str()), (50, "p00.png", "p49.png"));
        assert!(read_background(dir.path(), "p59.png").is_none());
    }

    #[test]
    fn a_read_gives_bytes_and_refuses_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        assert!(read_background(dir.path(), "a.jpg").is_none());
        put(dir.path(), "a.jpg", 9);
        let got = read_background(dir.path(), "a.jpg").unwrap();
        assert_eq!((got.bytes.len(), got.content_type, got.file.size), (9, "image/jpeg", 9));
        for bad in ["../a.jpg", "..%2Fa.jpg", "%2e%2e", "a/b.png", ".hidden.png", "a.jpg\0"] {
            assert!(read_background(dir.path(), bad).is_none(), "{bad}");
        }
        #[cfg(unix)]
        {
            let other = dir.path().join("secret.png");
            fs::write(&other, b"x").unwrap();
            std::os::unix::fs::symlink(&other, dir.path().join(BACKGROUNDS_DIR).join("l.png")).unwrap();
            assert!(read_background(dir.path(), "l.png").is_none());
        }
    }

    const JPEG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 1, 2];
    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1];
    const WEBP: &[u8] = b"RIFF\x01\0\0\0WEBPVP8 ";

    fn names(dir: &Path) -> Vec<String> {
        list_backgrounds(dir).into_iter().map(|f| f.name).collect()
    }

    #[test]
    fn the_format_comes_from_the_magic_bytes() {
        assert_eq!((detect_background_format(JPEG), detect_background_format(PNG), detect_background_format(WEBP)), (Some("jpg"), Some("png"), Some("webp")));
        for bad in [&b""[..], b"hello world, text", b"GIF89a......", b"RIFF\x01\0\0\0WAVEfmt ", &[0xFF, 0xD8], &PNG[..7]] {
            assert!(detect_background_format(bad).is_none(), "{bad:?}");
        }
    }

    #[test]
    fn names_are_made_safe() {
        for (raw, stem) in [
            ("", "picture"),
            ("holiday.png", "holiday"),
            ("../x.png", "x"),
            ("..\\..\\x", "x"),
            ("a/b/c.webp", "c"),
            ("my photo (1).JPG", "my photo -1-"),
            ("é.png", "picture"),
            ("caf\u{e9} au lait.png", "caf- au lait"),
            ("..hidden", "hidden"),
            (".png", "png"),
            ("---.png", "picture"),
            ("a\0b\nc.png", "abc"),
            ("x.tar.gz", "x.tar"),
            ("name.with.dots", "name.with"),
            ("/", "picture"),
        ] {
            assert_eq!(sanitize_background_stem(raw), stem, "{raw:?}");
        }
        assert_eq!(sanitize_background_stem(&"a".repeat(200)).len(), 60);
        let dir = tempfile::tempdir().unwrap();
        let got = add_background(dir.path(), &format!("{}.png", "b".repeat(200)), WEBP).unwrap();
        assert!(valid_background_name(&got.name) && got.name.ends_with(".webp"), "{}", got.name);
    }

    #[test]
    fn an_add_stores_by_the_real_format() {
        let dir = tempfile::tempdir().unwrap();
        let spoof = add_background(dir.path(), "spoof.png", JPEG).unwrap();
        assert_eq!((spoof.name.as_str(), spoof.size), ("spoof.jpg", JPEG.len() as u64));
        assert_eq!(add_background(dir.path(), "", PNG).unwrap().name, "picture.png");
        assert_eq!(add_background(dir.path(), "noext", WEBP).unwrap().name, "noext.webp");
        assert!(matches!(add_background(dir.path(), "x.jpg", b"just text"), Err(AddError::Unsupported)));
        assert!(matches!(add_background(dir.path(), "x.jpg", b""), Err(AddError::Unsupported)));
        assert_eq!(names(dir.path()), ["noext.webp", "picture.png", "spoof.jpg"]);
        assert_eq!(fs::read(dir.path().join(BACKGROUNDS_DIR).join("spoof.jpg")).unwrap(), JPEG);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&dir.path().join(BACKGROUNDS_DIR)), 0o700);
            assert_eq!(mode(&dir.path().join(BACKGROUNDS_DIR).join("spoof.jpg")), 0o600);
        }
    }

    #[test]
    fn a_clash_gets_a_suffix_and_never_overwrites() {
        let dir = tempfile::tempdir().unwrap();
        for _ in 0..3 {
            add_background(dir.path(), "a.png", PNG).unwrap();
        }
        let mut jpeg = JPEG.to_vec();
        jpeg.push(9);
        add_background(dir.path(), "a.jpg", &jpeg).unwrap();
        assert_eq!(names(dir.path()), ["a-2.png", "a-3.png", "a.jpg", "a.png"]);
        assert_eq!(fs::read(dir.path().join(BACKGROUNDS_DIR).join("a.png")).unwrap(), PNG);
    }

    #[test]
    fn the_limits_hold() {
        let dir = tempfile::tempdir().unwrap();
        let mut edge = PNG.to_vec();
        edge.resize(BACKGROUND_MAX_BYTES as usize, 0);
        assert_eq!(add_background(dir.path(), "edge", &edge).unwrap().size, BACKGROUND_MAX_BYTES);
        edge.push(0);
        assert!(matches!(add_background(dir.path(), "over", &edge), Err(AddError::TooLarge)));
        fs::remove_file(dir.path().join(BACKGROUNDS_DIR).join("edge.png")).unwrap();
        for i in 0..BACKGROUNDS_MAX {
            add_background(dir.path(), &format!("p{i}"), PNG).unwrap();
        }
        assert!(matches!(add_background(dir.path(), "one-more", PNG), Err(AddError::TooMany)));
        assert_eq!(names(dir.path()).len(), BACKGROUNDS_MAX);
    }

    #[test]
    #[cfg(unix)]
    fn a_failed_add_leaves_no_temp_file_and_a_link_is_never_followed() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join(BACKGROUNDS_DIR);
        let outside = dir.path().join("outside.png");
        fs::write(&outside, b"keep").unwrap();
        fs::create_dir(&folder).unwrap();
        std::os::unix::fs::symlink(&outside, folder.join("t.png")).unwrap();
        std::os::unix::fs::symlink(dir.path().join("nowhere"), folder.join("d.png")).unwrap();
        assert_eq!(add_background(dir.path(), "t.png", PNG).unwrap().name, "t-2.png");
        assert_eq!(add_background(dir.path(), "d.png", PNG).unwrap().name, "d-2.png");
        assert_eq!(fs::read(&outside).unwrap(), b"keep");
        // A temp name that is taken makes the write fail; no extra file stays.
        let before = fs::read_dir(&folder).unwrap().count();
        let dir_as_file = tempfile::tempdir().unwrap();
        fs::write(dir_as_file.path().join(BACKGROUNDS_DIR), b"x").unwrap();
        assert!(matches!(add_background(dir_as_file.path(), "a", PNG), Err(AddError::Io(_))));
        assert_eq!(fs::read_dir(&folder).unwrap().count(), before);
        assert_eq!(fs::read_dir(dir_as_file.path()).unwrap().count(), 1);
        let leftovers = fs::read_dir(&folder).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).count();
        assert_eq!(leftovers, 0);
    }

    #[test]
    #[cfg(unix)]
    fn a_link_to_a_folder_is_refused_as_the_backgrounds_folder() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real");
        fs::create_dir(&real).unwrap();
        std::os::unix::fs::symlink(&real, dir.path().join(BACKGROUNDS_DIR)).unwrap();
        assert!(matches!(add_background(dir.path(), "a", PNG), Err(AddError::Io(_))));
        assert_eq!(fs::read_dir(&real).unwrap().count(), 0);
    }

    #[test]
    fn a_remove_deletes_only_a_listed_regular_file() {
        let dir = tempfile::tempdir().unwrap();
        put(dir.path(), "a.png", 3);
        put(dir.path(), "note.txt", 3);
        put(dir.path(), "empty.png", 0);
        let folder = dir.path().join(BACKGROUNDS_DIR);
        #[cfg(unix)]
        std::os::unix::fs::symlink(folder.join("a.png"), folder.join("l.png")).unwrap();
        for no in ["l.png", "note.txt", "empty.png", "../a.png", "missing.png", ".x.png"] {
            assert!(!remove_background(dir.path(), no).unwrap(), "{no}");
        }
        assert!(folder.join("note.txt").exists() && folder.join("empty.png").exists());
        assert!(remove_background(dir.path(), "a.png").unwrap());
        assert!(!folder.join("a.png").exists());
    }
}
