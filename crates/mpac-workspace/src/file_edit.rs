use std::{
    ffi::{OsStr, OsString},
    fs::{File, Metadata, Permissions},
    io::{Read, Write},
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::{Component, Path},
    sync::atomic::{AtomicU64, Ordering},
};

use anyhow::{Context, Result, bail, ensure};
use cap_std::fs::{Dir, OpenOptions, OpenOptionsExt};
use serde::Serialize;
use sha2::{Digest, Sha256};

use super::{MAX_FILE_BYTES, open_root, relative_path};

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

#[derive(Debug)]
pub struct FileEditConflict;

impl std::fmt::Display for FileEditConflict {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Файл изменился на диске. Черновик сохранён.")
    }
}

impl std::error::Error for FileEditConflict {}

#[derive(Serialize)]
pub struct EditableFile {
    pub content: String,
    pub revision: String,
}

fn git_metadata(name: &OsStr) -> bool {
    name.to_str()
        .is_some_and(|name| name.eq_ignore_ascii_case(".git"))
}

fn target(root: &Path, relative: &str) -> Result<(Dir, OsString)> {
    let path = relative_path(relative)?;
    let mut parts = path.components();
    let Some(Component::Normal(name)) = parts.next_back() else {
        bail!("Выберите существующий текстовый файл");
    };
    ensure!(
        !git_metadata(name) && !root.components().any(|part| git_metadata(part.as_os_str())),
        "Служебные файлы Git недоступны для редактирования"
    );
    let mut directory = open_root(root)?;
    let mut options = OpenOptions::new();
    options
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY);
    for part in parts {
        let Component::Normal(name) = part else {
            bail!("Путь файла должен быть относительно папки проекта");
        };
        ensure!(
            !git_metadata(name),
            "Служебные файлы Git недоступны для редактирования"
        );
        ensure!(
            directory.symlink_metadata(name)?.is_dir(),
            "Папка файла является ссылкой"
        );
        directory = Dir::from_std_file(
            directory
                .open_with(name, &options)
                .context("Папка файла недоступна")?
                .into_std(),
        );
    }
    Ok((directory, name.to_owned()))
}

fn target_file(directory: &Dir, name: &OsStr) -> Result<File> {
    let metadata = directory
        .symlink_metadata(name)
        .context("Файл удалён или недоступен")?;
    ensure!(
        metadata.is_file(),
        "Редактор поддерживает обычные текстовые файлы"
    );
    let mut options = OpenOptions::new();
    options
        .read(true)
        .write(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    Ok(directory
        .open_with(name, &options)
        .context("Файл удалён, доступен только для чтения или является ссылкой")?
        .into_std())
}

fn stamp(metadata: &Metadata) -> [u64; 7] {
    [
        metadata.dev(),
        metadata.ino(),
        metadata.len(),
        metadata.mtime() as u64,
        metadata.mtime_nsec() as u64,
        metadata.ctime() as u64,
        metadata.ctime_nsec() as u64,
    ]
}

fn revision(metadata: &Metadata, content: &str) -> String {
    let mut hash = Sha256::new();
    for value in stamp(metadata) {
        hash.update(value.to_le_bytes());
    }
    hash.update(content.as_bytes());
    format!("{:x}", hash.finalize())
}

fn snapshot(directory: &Dir, name: &OsStr, limit: usize) -> Result<(EditableFile, Metadata)> {
    let mut file = target_file(directory, name)?;
    let metadata = file.metadata()?;
    ensure!(
        metadata.is_file()
            && metadata.nlink() == 1
            && metadata.uid() == unsafe { libc::geteuid() }
            && metadata.mode() & 0o7000 == 0,
        "Редактор поддерживает обычные файлы текущего пользователя без дополнительных жёстких ссылок"
    );
    ensure!(
        metadata.len() <= limit as u64,
        "Файл превышает {} МиБ",
        limit / (1024 * 1024)
    );
    let mut bytes = Vec::new();
    (&mut file).take(limit as u64 + 1).read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() <= limit,
        "Файл превышает {} МиБ",
        limit / (1024 * 1024)
    );
    if stamp(&metadata) != stamp(&file.metadata()?) {
        return Err(FileEditConflict.into());
    }
    ensure!(!bytes.contains(&0), "Редактор поддерживает текст UTF-8");
    let content = String::from_utf8(bytes).context("Редактор поддерживает текст UTF-8")?;
    let revision = revision(&metadata, &content);
    Ok((EditableFile { content, revision }, metadata))
}

pub fn open_for_edit(root: &Path, relative: &str) -> Result<EditableFile> {
    let (directory, name) = target(root, relative)?;
    Ok(snapshot(&directory, &name, MAX_FILE_BYTES)?.0)
}

pub fn save_edit(root: &Path, relative: &str, expected: &str, content: &str) -> Result<String> {
    save_with_limit(root, relative, expected, content, MAX_FILE_BYTES)
}

// Notebook files may include embedded figures. Keep the text editor's limit unchanged.
const NOTEBOOK_BYTES: usize = 16 * 1024 * 1024;

fn check_notebook(relative: &str) -> Result<()> {
    ensure!(
        relative.to_ascii_lowercase().ends_with(".ipynb"),
        "Expected an .ipynb file"
    );
    Ok(())
}

pub fn open_notebook(root: &Path, relative: &str) -> Result<EditableFile> {
    check_notebook(relative)?;
    let (directory, name) = target(root, relative)?;
    Ok(snapshot(&directory, &name, NOTEBOOK_BYTES)?.0)
}

pub fn save_notebook(root: &Path, relative: &str, expected: &str, content: &str) -> Result<String> {
    check_notebook(relative)?;
    save_with_limit(root, relative, expected, content, NOTEBOOK_BYTES)
}

fn save_with_limit(
    root: &Path,
    relative: &str,
    expected: &str,
    content: &str,
    limit: usize,
) -> Result<String> {
    ensure!(
        content.len() <= limit,
        "Файл превышает {} МиБ",
        limit / (1024 * 1024)
    );
    ensure!(
        !content.as_bytes().contains(&0),
        "Редактор поддерживает текст UTF-8"
    );
    let (directory, name) = target(root, relative)?;
    let (current, metadata) = snapshot(&directory, &name, limit)?;
    if current.revision != expected {
        return Err(FileEditConflict.into());
    }
    if current.content == content {
        return Ok(current.revision);
    }

    let temp = format!(
        ".mpac-edit-{}-{}",
        std::process::id(),
        NEXT_TEMP.fetch_add(1, Ordering::Relaxed)
    );
    let mut options = OpenOptions::new();
    options.write(true).create_new(true).mode(0o600);
    let mut file = directory.open_with(&temp, &options)?.into_std();
    let result = (|| -> Result<String> {
        file.write_all(content.as_bytes())?;
        file.set_permissions(Permissions::from_mode(metadata.mode() & 0o777))?;
        file.sync_all()?;
        // Resolve from the workspace again after preparing the replacement.
        // This catches moves and replacements of the file or its directory.
        let (destination, name) = target(root, relative).map_err(|_| FileEditConflict)?;
        let latest = target_file(&destination, &name)
            .map_err(|_| FileEditConflict)?
            .metadata()?;
        if stamp(&latest) != stamp(&metadata) {
            return Err(FileEditConflict.into());
        }
        directory.rename(&temp, &destination, &name)?;
        Ok(revision(&file.metadata()?, content))
    })();
    if result.is_err() {
        let _ = directory.remove_file(&temp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn notebooks_allow_embedded_figures_and_reject_conflicts_and_links() {
        let root = std::env::temp_dir().join(format!("mpac-notebook-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let file = root.join("large.ipynb");
        let original = " ".repeat(MAX_FILE_BYTES + 1);
        fs::write(&file, &original).unwrap();
        assert!(open_for_edit(&root, "large.ipynb").is_err());
        let old = open_notebook(&root, "large.ipynb").unwrap();
        let revision = save_notebook(&root, "large.ipynb", &old.revision, "{}").unwrap();
        assert_eq!(
            open_notebook(&root, "large.ipynb").unwrap().revision,
            revision
        );
        fs::write(&file, "external").unwrap();
        assert!(
            save_notebook(&root, "large.ipynb", &revision, "draft")
                .unwrap_err()
                .is::<FileEditConflict>()
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), "external");
        symlink("large.ipynb", root.join("link.ipynb")).unwrap();
        assert!(open_notebook(&root, "link.ipynb").is_err());
        assert!(open_notebook(&root, "../large.ipynb").is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_stale_drafts_and_preserves_the_mode_when_replacing_text() {
        let root = std::env::temp_dir().join(format!(
            "mpac-file-editor-{}-{}",
            std::process::id(),
            NEXT_TEMP.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let file = root.join("script.sh");
        fs::write(&file, "old\r\n").unwrap();
        fs::set_permissions(&file, Permissions::from_mode(0o750)).unwrap();
        let old = open_for_edit(&root, "script.sh").unwrap();
        fs::write(&file, "new\r\n").unwrap();
        assert!(
            save_edit(&root, "script.sh", &old.revision, "draft\r\n")
                .unwrap_err()
                .is::<FileEditConflict>()
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), "new\r\n");

        let latest = open_for_edit(&root, "script.sh").unwrap();
        let saved = save_edit(&root, "script.sh", &latest.revision, "merged\r\n").unwrap();
        assert_eq!(open_for_edit(&root, "script.sh").unwrap().revision, saved);
        assert_eq!(fs::read_to_string(&file).unwrap(), "merged\r\n");
        assert_eq!(fs::metadata(&file).unwrap().mode() & 0o777, 0o750);

        symlink("script.sh", root.join("link.sh")).unwrap();
        symlink(".", root.join("nested")).unwrap();
        for path in ["../script.sh", "link.sh", "nested/script.sh", ".git/config"] {
            assert!(open_for_edit(&root, path).is_err(), "{path}");
        }
        fs::hard_link(&file, root.join("hard.sh")).unwrap();
        assert!(open_for_edit(&root, "script.sh").is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
