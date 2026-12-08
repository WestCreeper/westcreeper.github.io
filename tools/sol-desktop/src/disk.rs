use crate::sol::{self, Sol, MAX_BYTES};
use std::collections::HashSet;
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

pub struct Scan {
    pub files: Vec<PathBuf>,
    pub skipped: usize,
    pub truncated: bool,
}

pub fn default_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(base) = std::env::var_os("APPDATA").map(PathBuf::from) {
        roots.push(base.join("Macromedia/Flash Player/#SharedObjects"));
        roots.push(base.join("Adobe/Flash Player/#SharedObjects"));
    }
    if let Some(base) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        roots.push(base.join("ruffle/SharedObjects"));
        for browser in [
            "Google/Chrome/User Data",
            "Chromium/User Data",
            "Microsoft/Edge/User Data",
        ] {
            if let Ok(profiles) = fs::read_dir(base.join(browser)) {
                for profile in profiles.flatten() {
                    let pepper = profile
                        .path()
                        .join("Pepper Data/Shockwave Flash/WritableRoot");
                    roots.push(pepper.join("#SharedObjects"));
                    roots.push(pepper.join("Macromedia/Flash Player/#SharedObjects"));
                }
            }
        }
    }
    roots
}

fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    metadata.is_symlink()
}

pub fn scan(roots: Vec<PathBuf>) -> Scan {
    let mut found = Scan {
        files: vec![],
        skipped: 0,
        truncated: false,
    };
    let mut dirs = roots;
    let mut visited = HashSet::new();
    while let Some(dir) = dirs.pop() {
        if !visited.insert(dir.clone()) {
            continue;
        }
        if visited.len() > 25_000 {
            found.truncated = true;
            break;
        }
        match fs::symlink_metadata(&dir) {
            Ok(meta) if meta.is_dir() && !is_link(&meta) => {}
            Ok(_) => continue,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(_) => {
                found.skipped += 1;
                continue;
            }
        }
        let Ok(entries) = fs::read_dir(dir) else {
            found.skipped += 1;
            continue;
        };
        for item in entries {
            let Ok(item) = item else {
                found.skipped += 1;
                continue;
            };
            let path = item.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                found.skipped += 1;
                continue;
            };
            if is_link(&meta) {
                continue;
            }
            if meta.is_dir() {
                if dirs.len() >= 25_000 {
                    found.truncated = true;
                } else {
                    dirs.push(path);
                }
            } else if meta.is_file()
                && path
                    .extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case("sol"))
            {
                if found.files.len() == 5000 {
                    found.truncated = true;
                    return found;
                }
                found.files.push(path);
            }
        }
    }
    found
}

pub fn open(path: &Path) -> Result<Sol, String> {
    let file = File::open(path).map_err(|e| format!("无法读取存档：{e}"))?;
    if file
        .metadata()
        .ok()
        .is_some_and(|meta| meta.len() > MAX_BYTES as u64)
    {
        return Err("存档超过 32 MB 上限".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("无法读取存档：{e}"))?;
    sol::Sol::parse(bytes)
}

pub fn export(path: &Path, bytes: &[u8]) -> io::Result<()> {
    static NEXT_TEMP: AtomicUsize = AtomicUsize::new(0);
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut temp;
    let mut file = loop {
        let nonce = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
        temp = parent.join(format!(
            ".westcreeper-sol-{}-{nonce}.tmp",
            std::process::id()
        ));
        match OpenOptions::new().write(true).create_new(true).open(&temp) {
            Ok(file) => break file,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    };
    let write = file.write_all(bytes).and_then(|_| file.sync_all());
    drop(file);
    let result = write.and_then(|_| fs::rename(&temp, path));
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}
