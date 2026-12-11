//! Discovery only reads the filesystem. Executables are launched only by a user
//! action and never taken from notebook metadata, PATH or a kernelspec.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    io::{BufRead, BufReader, Read},
    os::unix::{fs::PermissionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Deserialize, Serialize, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Kind {
    Venv,
    Conda,
}

#[derive(Serialize, Debug)]
pub(super) struct Environment {
    pub prefix: PathBuf,
    pub python: PathBuf,
    pub kind: Kind,
}

fn executable(p: &Path) -> bool {
    p.metadata()
        .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

pub(super) fn system() -> Option<PathBuf> {
    [
        "/usr/local/bin/python3",
        "/opt/homebrew/bin/python3",
        "/Library/Frameworks/Python.framework/Versions/Current/bin/python3",
        "/usr/bin/python3",
    ]
    .into_iter()
    .map(PathBuf::from)
    .find(|p| executable(p))
}

fn conda_roots() -> Vec<PathBuf> {
    let mut roots: Vec<_> = [
        "/opt/miniconda3",
        "/opt/anaconda3",
        "/opt/miniforge3",
        "/opt/homebrew/Caskroom/miniforge/base",
        "/usr/local/Caskroom/miniforge/base",
    ]
    .into_iter()
    .map(PathBuf::from)
    .collect();
    if let Some(home) = env::home_dir() {
        for name in [
            ".local/share/mpac/miniforge3",
            "miniforge3",
            "miniconda3",
            "anaconda3",
            "mambaforge",
            ".conda",
            "opt/anaconda3",
            "opt/miniconda3",
        ] {
            roots.push(home.join(name));
        }
    }
    roots
}

pub(super) fn conda() -> Option<PathBuf> {
    let candidates = env::var_os("CONDA_EXE")
        .map(PathBuf::from)
        .into_iter()
        .chain(
            ["/opt/homebrew/bin/conda", "/usr/local/bin/conda"]
                .into_iter()
                .map(PathBuf::from),
        )
        .chain(conda_roots().into_iter().map(|p| p.join("bin/conda")));
    candidates
        .into_iter()
        .find(|p| p.is_absolute() && p.ends_with("conda") && executable(p))
}

fn python_name(p: &Path) -> bool {
    p.file_name()
        .and_then(|s| s.to_str())
        .and_then(|s| s.strip_prefix("python"))
        .is_some_and(|s| {
            s.is_empty()
                || s == "3"
                || s.strip_prefix("3.").is_some_and(|minor| {
                    !minor.is_empty() && minor.bytes().all(|b| b.is_ascii_digit())
                })
        })
}

pub(super) fn resolve(path: &Path) -> Result<Environment> {
    let path = if let Ok(rel) = path.strip_prefix("~") {
        env::home_dir().context("HOME")?.join(rel)
    } else {
        path.to_owned()
    };
    ensure!(path.is_absolute(), "Укажите полный путь к окружению");
    // Resolve the prefix, not bin/python. Following the interpreter symlink
    // when launching Python would silently escape a standard venv.
    let prefix = if python_name(&path) && path.parent().is_some_and(|p| p.ends_with("bin")) {
        path.parent().unwrap().parent().unwrap()
    } else {
        &path
    };
    let prefix = prefix.canonicalize().context("Окружение не найдено")?;
    let kind = if prefix.join("pyvenv.cfg").is_file() {
        Kind::Venv
    } else if prefix.join("conda-meta").is_dir() {
        Kind::Conda
    } else {
        anyhow::bail!("Выберите папку Python venv или Conda")
    };
    let python = ["bin/python", "bin/python3"]
        .into_iter()
        .map(|s| prefix.join(s))
        .find(|p| executable(p) && p.canonicalize().is_ok_and(|real| python_name(&real)))
        .context("В окружении не найден Python 3")?;
    Ok(Environment {
        prefix,
        python,
        kind,
    })
}

pub(super) fn discover(root: &Path, saved: Vec<PathBuf>) -> Vec<Environment> {
    let mut found = Vec::<Environment>::new();
    let mut add = |path: PathBuf| {
        if found.len() < 128
            && let Ok(item) = resolve(&path)
            && !found.iter().any(|e| e.prefix == item.prefix)
        {
            found.push(item);
        }
    };
    for name in [".venv", "venv", ".conda"] {
        add(root.join(name));
    }
    for path in saved.into_iter().take(64) {
        add(path);
    }
    for entry in fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .take(2048)
    {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with(".venv-") || name.starts_with(".conda-") {
            add(entry.path());
        }
    }
    if let Some(home) = env::home_dir()
        && let Ok(file) = fs::File::open(home.join(".conda/environments.txt"))
        && file.metadata().is_ok_and(|m| m.is_file())
    {
        for line in BufReader::new(file.take(65536))
            .lines()
            .map_while(Result::ok)
            .take(128)
        {
            add(PathBuf::from(line.trim()));
        }
    }
    for base in conda_roots() {
        add(base.clone());
        for entry in fs::read_dir(base.join("envs"))
            .into_iter()
            .flatten()
            .flatten()
            .take(128)
        {
            add(entry.path());
        }
    }
    found
}

fn run(command: &mut Command, failure: &'static str) -> Result<()> {
    // Keep the project off the package manager's import path. Do not copy
    // package manager logs (potentially containing registry tokens) into UI.
    let mut child = command
        .current_dir("/")
        .env_remove("PYTHONPATH")
        .env_remove("PYTHONHOME")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .context(failure)?;
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            ensure!(status.success(), failure);
            return Ok(());
        }
        if start.elapsed() > Duration::from_secs(600) {
            unsafe {
                libc::killpg(child.id() as i32, libc::SIGKILL);
            }
            let _ = child.wait();
            anyhow::bail!("Время установки истекло");
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

pub(super) fn install(item: &Environment) -> Result<()> {
    let failure =
        "Не удалось установить ipykernel и jupyter_client. Проверьте сеть и права на окружение.";
    if item.kind == Kind::Conda
        && let Some(bin) = conda()
    {
        return run(
            Command::new(bin)
                .args(["install", "--yes", "--prefix"])
                .arg(&item.prefix)
                .args(["ipykernel", "jupyter_client"]),
            failure,
        );
    }
    run(
        Command::new(&item.python).args([
            "-I",
            "-m",
            "pip",
            "install",
            "--disable-pip-version-check",
            "--no-input",
            "ipykernel",
            "jupyter_client",
        ]),
        failure,
    )
}

pub(super) fn create(root: &Path, kind: Kind, name: &str) -> Result<Environment> {
    ensure!(
        name.len() <= 48
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')),
        "Недопустимое имя окружения"
    );
    let base = match kind {
        Kind::Venv => ".venv",
        Kind::Conda => ".conda",
    };
    let path = root.join(if name.is_empty() {
        base.to_owned()
    } else {
        format!("{base}-{name}")
    });
    let bin = match kind {
        Kind::Venv => system().context("Не удалось запустить Python 3")?,
        Kind::Conda => conda().context("Conda не найдена")?,
    };
    // Atomically reserve a new directory. Never reuse, clear or overwrite an
    // existing project folder, including a symlink.
    fs::create_dir(&path).context("Не удалось создать папку. Проверьте имя и права доступа.")?;
    let result = match kind {
        Kind::Venv => run(
            Command::new(bin).args(["-I", "-m", "venv"]).arg(&path),
            "Не удалось создать Python venv",
        ),
        Kind::Conda => run(
            Command::new(bin)
                .args(["create", "--yes", "--prefix"])
                .arg(&path)
                .args(["python=3.12", "ipykernel", "jupyter_client"]),
            "Не удалось создать окружение Conda. Проверьте сеть и каналы Conda.",
        ),
    };
    if result.is_err() {
        let _ = fs::remove_dir(&path);
    }
    result?;
    let item = resolve(&path)?;
    if kind == Kind::Venv {
        install(&item)?;
    }
    Ok(item)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_valid_environments_and_fresh_project_directories() {
        let root = env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(root.join(".venv/bin")).unwrap();
        let bin = root.join(".venv/bin/python");
        std::os::unix::fs::symlink("/bin/sh", &bin).unwrap();
        assert!(resolve(&bin).is_err());
        fs::write(root.join(".venv/pyvenv.cfg"), "").unwrap();
        assert!(resolve(&bin).is_err());
        assert!(create(&root, Kind::Venv, "").is_err());
        assert!(create(&root, Kind::Venv, "../other").is_err());
        assert!(create(&root, Kind::Conda, "bad;name").is_err());
        assert!(bin.is_symlink());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    #[ignore = "creates an isolated environment with kernel packages"]
    fn real_environment() {
        let root = env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let kind = if env::var_os("MPAC_TEST_CONDA").is_some() {
            Kind::Conda
        } else {
            Kind::Venv
        };
        let item = create(&root, kind, "qa").unwrap();
        assert_eq!(resolve(&item.python).unwrap().prefix, item.prefix);
        assert!(
            discover(&root, vec![])
                .iter()
                .any(|e| e.prefix == item.prefix)
        );
        {
            let kernel = super::super::Kernel::start(&item.python, &root).unwrap();
            let out = kernel.execute(
                "import os, sys, shutil\nassert os.path.dirname(shutil.which('python')) == os.path.join(sys.prefix, 'bin')\nassert sys.prefix in (os.getenv('VIRTUAL_ENV'), os.getenv('CONDA_PREFIX'))\nprint(sys.prefix)"
            ).unwrap();
            assert_eq!(
                out["outputs"][0]["text"].as_str().unwrap().trim(),
                item.prefix.to_str().unwrap()
            );
        }
        fs::remove_dir_all(root).unwrap();
    }
}
