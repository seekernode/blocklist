//! JSON files in the app data dir, written atomically (temp file + rename).

use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

use serde::Serialize;

#[derive(Clone)]
pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&dir);
        Self { dir }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn path(&self, name: &str) -> PathBuf {
        self.dir.join(name)
    }

    pub fn read_raw(&self, name: &str) -> Option<serde_json::Value> {
        let text = fs::read_to_string(self.path(name)).ok()?;
        match serde_json::from_str(&text) {
            Ok(value) => Some(value),
            Err(error) => {
                tracing::warn!(file = name, %error, "unreadable data file; keeping a copy and starting fresh");
                let _ = fs::copy(self.path(name), self.path(&format!("{name}.corrupt")));
                None
            }
        }
    }

    pub fn write<T: Serialize>(&self, name: &str, value: &T) -> std::io::Result<()> {
        let body = serde_json::to_vec_pretty(value).map_err(std::io::Error::other)?;
        let target = self.path(name);
        let temp = self.path(&format!(".{name}.tmp"));
        let mut file = fs::File::create(&temp)?;
        file.write_all(&body)?;
        file.sync_all()?;
        fs::rename(&temp, &target)?;
        Ok(())
    }

}
