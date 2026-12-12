//! Only DesktopTransport (the authenticated local workspace) owns a kernel.
//! The renderer supplies project IDs, never a working directory or a command.
mod environments;
mod standalone;
use crate::connection::{NativeClient, NativeResponse};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, ErrorKind, Read, Write},
    os::unix::process::CommandExt,
    path::{Component, Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{Arc, Mutex},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    project: String,
    root: String,
    path: String,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    FileStatus {
        paths: Vec<PathBuf>,
    },
    SelectFile {
        path: PathBuf,
    },
    Open {
        file: File,
    },
    Save {
        file: File,
        revision: String,
        content: String,
    },
    Environments {
        file: File,
        saved: Vec<PathBuf>,
    },
    Attach {
        file: File,
        prefix: PathBuf,
    },
    Create {
        file: File,
        kind: environments::Kind,
        name: String,
    },
    Install {
        file: File,
        prefix: PathBuf,
    },
    Start {
        file: File,
        environment: Option<PathBuf>,
        #[serde(default)]
        venv: bool,
    },
    Run {
        id: String,
        source: String,
    },
    Stop {
        id: String,
    },
}

// The local desktop file picker already browses these paths. Return only
// presence for the selected names, without opening files or following links.
fn file_status(path: &Path) -> &'static str {
    if !path.is_absolute()
        || path.file_name().is_none()
        || path.as_os_str().len() > 4096
        || path.components().any(|part| {
            matches!(part, Component::ParentDir) || part.as_os_str().eq_ignore_ascii_case(".git")
        })
    {
        return "unavailable";
    }
    let Some(parent) = path.parent() else {
        return "unavailable";
    };
    match parent.canonicalize() {
        Ok(canonical) if canonical == parent => {}
        Err(error) if error.kind() == ErrorKind::NotFound => return "missing",
        _ => return "unavailable",
    }
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() => "present",
        Err(error) if error.kind() == ErrorKind::NotFound => "missing",
        _ => "unavailable",
    }
}

fn project_root(client: &NativeClient, file: &File) -> Result<PathBuf> {
    let reply = client.request("GET", "/api/state", &[])?;
    ensure!(reply.status == 200, "Workspace unavailable");
    let state: Value = serde_json::from_slice(&reply.body)?;
    let root = state["projects"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|p| p["id"] == file.project)
        .and_then(|p| p["roots"].as_array())
        .and_then(|roots| roots.iter().find(|r| r["id"] == file.root))
        .and_then(|r| r["path"].as_str())
        .context("Папка не принадлежит проекту")?;
    let root = PathBuf::from(root);
    ensure!(
        root.is_absolute() && root.canonicalize()? == root,
        "Папка проекта недоступна"
    );
    Ok(root)
}

struct Kernel {
    id: String,
    child: Child,
    pipes: Mutex<(ChildStdin, BufReader<ChildStdout>)>,
}

impl Kernel {
    fn start(python: &Path, cwd: &Path) -> Result<Self> {
        let mut child = Command::new(python)
            .args(["-u", "-c", include_str!("notebook.py")])
            .current_dir(cwd)
            .env("PYTHONIOENCODING", "utf-8")
            .env_remove("PYTHONPATH")
            .env_remove("PYTHONHOME")
            .env_remove("VIRTUAL_ENV")
            .env_remove("CONDA_PREFIX")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()
            .context("Не удалось запустить Python 3")?;
        let pipes = (
            child.stdin.take().unwrap(),
            BufReader::new(child.stdout.take().unwrap()),
        );
        Ok(Self {
            id: uuid::Uuid::new_v4().to_string(),
            child,
            pipes: Mutex::new(pipes),
        })
    }

    fn execute(&self, source: &str) -> Result<Value> {
        let mut io = self.pipes.try_lock().ok().context("Ядро занято")?;
        serde_json::to_writer(&mut io.0, source)?;
        io.0.write_all(b"\n")?;
        io.0.flush()?;
        let mut line = Vec::new();
        (&mut io.1)
            .take(6 * 1024 * 1024)
            .read_until(b'\n', &mut line)?;
        ensure!(line.last() == Some(&b'\n'), "Ядро Python остановлено");
        Ok(serde_json::from_slice(&line)?)
    }

    fn stop(&self) {
        // The child has not been reaped yet, so its process group ID cannot
        // have been reused. Do not wait on pipes held by a running cell.
        unsafe {
            libc::killpg(self.child.id() as i32, libc::SIGKILL);
        }
    }
}

impl Drop for Kernel {
    fn drop(&mut self) {
        self.stop();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct Notebook {
    kernels: Mutex<HashMap<String, Arc<Kernel>>>,
    standalone: standalone::Selection,
}

impl Notebook {
    fn workspace(&self, client: &NativeClient, file: &File) -> Result<PathBuf> {
        if file.project.is_empty() {
            return self.standalone.root(file);
        }
        project_root(client, file)
    }

    fn register(&self, kernel: Kernel) -> String {
        let id = kernel.id.clone();
        self.kernels
            .lock()
            .unwrap()
            .insert(id.clone(), Arc::new(kernel));
        id
    }

    fn kernel(&self, id: &str) -> Result<Arc<Kernel>> {
        self.kernels
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .context("Ядро Python остановлено")
    }

    fn stop(&self, id: &str) {
        let kernel = self.kernels.lock().unwrap().remove(id);
        if let Some(kernel) = kernel {
            kernel.stop();
        }
    }

    fn handle(
        &self,
        app: &tauri::AppHandle,
        client: &NativeClient,
        request: Request,
    ) -> Result<Value> {
        match request {
            Request::FileStatus { paths } => {
                ensure!(paths.len() <= 64, "Too many files in one status request");
                let states: Vec<_> = paths.iter().map(|path| file_status(path)).collect();
                Ok(json!(states))
            }
            Request::SelectFile { path } => self.standalone.select(app, path),
            Request::Open { file } => {
                let root = self.workspace(client, &file)?;
                if file.project.is_empty() && !file.path.to_ascii_lowercase().ends_with(".ipynb") {
                    return standalone::read(&root, &file.path);
                }
                let item = mpac_workspace::open_notebook(&root, &file.path)?;
                Ok(json!({"content":item.content, "revision":item.revision,
                    "venv":root.join(".venv/bin/python").is_file()}))
            }
            Request::Save {
                file,
                revision,
                content,
            } => {
                let root = self.workspace(client, &file)?;
                let revision = if file.project.is_empty()
                    && !file.path.to_ascii_lowercase().ends_with(".ipynb")
                {
                    mpac_workspace::save_edit(&root, &file.path, &revision, &content)?
                } else {
                    mpac_workspace::save_notebook(&root, &file.path, &revision, &content)?
                };
                Ok(json!({"revision":revision}))
            }
            Request::Environments { file, saved } => {
                let root = self.workspace(client, &file)?;
                Ok(
                    json!({"items":environments::discover(&root, saved), "system":environments::system(), "conda":environments::conda(), "root":root}),
                )
            }
            Request::Attach { file, prefix } => {
                self.workspace(client, &file)?;
                Ok(json!(environments::resolve(&prefix)?))
            }
            Request::Create { file, kind, name } => {
                let root = self.workspace(client, &file)?;
                mpac_workspace::open_notebook(&root, &file.path)?;
                Ok(json!(environments::create(&root, kind, &name)?))
            }
            Request::Install { file, prefix } => {
                let root = self.workspace(client, &file)?;
                mpac_workspace::open_notebook(&root, &file.path)?;
                let item = environments::resolve(&prefix)?;
                environments::install(&item)?;
                Ok(json!(item))
            }
            Request::Start {
                file,
                environment,
                venv,
            } => {
                let root = self.workspace(client, &file)?;
                mpac_workspace::open_notebook(&root, &file.path)?;
                let target = root.join(file.path);
                let cwd = target.parent().context("Папка проекта недоступна")?;
                ensure!(
                    cwd.canonicalize()? == cwd && cwd.starts_with(&root),
                    "Папка проекта недоступна"
                );
                let python = match environment.or_else(|| venv.then(|| root.join(".venv"))) {
                    Some(prefix) => environments::resolve(&prefix)?.python,
                    None => environments::system().context("Не удалось запустить Python 3")?,
                };
                let id = self.register(Kernel::start(&python, cwd)?);
                Ok(json!({"id":id}))
            }
            Request::Run { id, source } => self.kernel(&id)?.execute(&source),
            Request::Stop { id } => {
                self.stop(&id);
                Ok(json!({}))
            }
        }
    }

    pub fn request(
        &self,
        app: &tauri::AppHandle,
        client: &NativeClient,
        body: &[u8],
    ) -> Result<NativeResponse> {
        let result = serde_json::from_slice(body)
            .map_err(anyhow::Error::from)
            .and_then(|request| self.handle(app, client, request));
        let (status, value) = match result {
            Ok(value) => (200, value),
            Err(error) => (
                if error.is::<mpac_workspace::FileEditConflict>() {
                    409
                } else {
                    400
                },
                json!({"error":error.to_string()}),
            ),
        };
        Ok(NativeResponse {
            status,
            content_type: "application/json".into(),
            body: serde_json::to_vec(&value)?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_status_reports_removal_without_following_symlinks() {
        use std::os::unix::fs::symlink;
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let file = root.join("Example.ipynb");
        assert_eq!(file_status(&file), "missing");
        fs::write(&file, "{}").unwrap();
        assert_eq!(file_status(&file), "present");
        assert_eq!(file_status(&root), "unavailable");
        let alias = root.join("Link.ipynb");
        symlink(&file, &alias).unwrap();
        assert_eq!(file_status(&alias), "unavailable");
        assert_eq!(file_status(&root.join(".git/config")), "unavailable");
        assert_eq!(file_status(&root.join("../example")), "unavailable");
        fs::remove_file(&file).unwrap();
        assert_eq!(file_status(&file), "missing");
        fs::remove_dir_all(&root).unwrap();
        assert_eq!(file_status(&file), "missing");
    }

    #[test]
    fn rejects_interpreter_and_directory_injection() {
        for extra in [json!({"python":"/bin/sh"}), json!({"cwd":"/"})] {
            let mut input = json!({"action":"start","file":{"project":"p","root":"r","path":"a.ipynb"},"venv":false});
            input
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            assert!(serde_json::from_value::<Request>(input).is_err());
        }
    }

    #[test]
    #[ignore = "requires Python 3 with jupyter_client and ipykernel"]
    fn jupyter_kernels_survive_other_notebooks_and_stop_independently() {
        let pool = Notebook::default();
        let cwd = std::env::temp_dir().canonicalize().unwrap();
        let first = pool.register(Kernel::start(Path::new("python3"), &cwd).unwrap());
        pool.kernel(&first).unwrap().execute("v = 41").unwrap();
        let second = pool.register(Kernel::start(Path::new("python3"), &cwd).unwrap());
        let job = pool.kernel(&second).unwrap();
        let run = std::thread::spawn(move || job.execute("v = 10; import time; time.sleep(60)"));
        let result = pool.kernel(&first).unwrap().execute("v + 1").unwrap();
        assert_eq!(result["outputs"][0]["data"]["text/plain"], "42");
        pool.stop(&second);
        assert!(run.join().unwrap().is_err());
        assert!(pool.kernel(&second).is_err());
        assert_eq!(
            pool.kernel(&first).unwrap().execute("v").unwrap()["outputs"][0]["data"]["text/plain"],
            "41"
        );
        pool.stop(&first);
    }

    #[test]
    #[ignore = "requires Python 3 with jupyter_client and ipykernel"]
    fn jupyter_preserves_variables_reports_errors_and_can_stop() {
        let cwd = std::env::temp_dir().canonicalize().unwrap();
        let kernel = Arc::new(Kernel::start(Path::new("python3"), &cwd).unwrap());
        let first = kernel.execute("x = 6; print('ready')").unwrap();
        assert_eq!(first["outputs"][0]["text"], "ready\n");
        let second = kernel.execute("x * 7").unwrap();
        assert_eq!(second["outputs"][0]["data"]["text/plain"], "42");
        assert_eq!(second["execution_count"], 2);
        let failure = kernel.execute("1 / 0").unwrap();
        assert_eq!(failure["failed"], true);
        assert_eq!(failure["outputs"][0]["ename"], "ZeroDivisionError");
        let task = kernel.clone();
        let run = std::thread::spawn(move || task.execute("import time; time.sleep(60)"));
        std::thread::sleep(std::time::Duration::from_millis(200));
        kernel.stop();
        assert!(run.join().unwrap().is_err());
    }
}
