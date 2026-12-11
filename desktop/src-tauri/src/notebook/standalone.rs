//! A standalone selection grants access to one file, never its siblings.
//! Only the authenticated local desktop can request the native confirmation.
use super::File;
use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::Mutex,
};

#[derive(Default)]
pub(super) struct Selection(Mutex<HashSet<PathBuf>>);

fn checked(path: &Path) -> Result<()> {
    ensure!(
        path.is_absolute()
            && path.canonicalize()? == path
            && path.is_file()
            && !path
                .components()
                .any(|part| part.as_os_str().eq_ignore_ascii_case(".git"))
            && !path.to_string_lossy().chars().any(char::is_control),
        "Выберите обычный файл без символических ссылок"
    );
    Ok(())
}

impl Selection {
    pub fn select(&self, app: &tauri::AppHandle, path: PathBuf) -> Result<Value> {
        checked(&path)?;
        if !self.0.lock().unwrap().contains(&path) {
            let display = path.display().to_string();
            let (send, receive) = std::sync::mpsc::channel();
            app.run_on_main_thread(move || {
                use objc2::MainThreadMarker;
                use objc2_app_kit::{NSAlert, NSAlertSecondButtonReturn};
                use objc2_foundation::NSString;
                let dialog = NSAlert::new(MainThreadMarker::new().unwrap());
                dialog.setMessageText(&NSString::from_str("Open this file outside your projects?"));
                dialog.setInformativeText(&NSString::from_str(&display));
                dialog.addButtonWithTitle(&NSString::from_str("Cancel"));
                dialog.addButtonWithTitle(&NSString::from_str("Open"));
                let _ = send.send(dialog.runModal() == NSAlertSecondButtonReturn);
            })?;
            if !receive.recv()? {
                return Ok(Value::Null);
            }
            checked(&path)?;
            self.0.lock().unwrap().insert(path.clone());
        }
        Ok(
            json!({"project":"", "root":path.parent(), "path":path.file_name().and_then(|v|v.to_str())}),
        )
    }

    pub fn root(&self, file: &File) -> Result<PathBuf> {
        let root = PathBuf::from(&file.root);
        let path = root.join(&file.path);
        ensure!(
            path.file_name().and_then(|name| name.to_str()) == Some(file.path.as_str())
                && self.0.lock().unwrap().contains(&path),
            "Выберите файл заново"
        );
        checked(&path)?;
        Ok(root)
    }
}

pub(super) fn read(root: &Path, path: &str) -> Result<Value> {
    match mpac_workspace::open_for_edit(root, path) {
        Ok(item) => Ok(json!(item)),
        Err(_) => Ok(json!({"content":mpac_workspace::read_text(root, path)?})),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selection_is_scoped_to_one_regular_file() {
        let folder = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&folder).unwrap();
        let file = folder.join("a.txt");
        std::fs::write(&file, "a").unwrap();
        std::fs::write(folder.join("b.txt"), "b").unwrap();
        let selection = Selection::default();
        let mut item = File {
            project: String::new(),
            root: folder.to_string_lossy().into(),
            path: "a.txt".into(),
        };
        assert!(selection.root(&item).is_err());
        selection.0.lock().unwrap().insert(file.clone());
        assert_eq!(selection.root(&item).unwrap(), folder);
        for name in ["b.txt", "../a.txt", "./a.txt"] {
            item.path = name.into();
            assert!(selection.root(&item).is_err());
        }
        std::fs::remove_file(&file).unwrap();
        std::os::unix::fs::symlink("b.txt", &file).unwrap();
        item.path = "a.txt".into();
        assert!(selection.root(&item).is_err());
        std::fs::remove_dir_all(folder).unwrap();
    }
}
