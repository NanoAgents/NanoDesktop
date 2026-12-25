//! One JSON file per chat and per project: coordination state only, never a history.

use crate::board::store::workspace_directory_name;
use serde::{Serialize, de::DeserializeOwned};
use std::fs;
use std::io::{self, Write as _};
use std::marker::PhantomData;
use std::path::{Path, PathBuf};

const VERSION: u8 = 1;

#[derive(Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope<T> {
    version: u8,
    document: T,
}

pub(super) struct Folder<T> {
    root: PathBuf,
    kind: PhantomData<fn() -> T>,
}

impl<T: Serialize + DeserializeOwned> Folder<T> {
    pub(super) fn open(root: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(&root)?;
        Ok(Self {
            root,
            kind: PhantomData,
        })
    }

    fn path(&self, id: &str) -> io::Result<PathBuf> {
        let name = workspace_directory_name(id)
            .map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
        Ok(self.root.join(format!("{name}.json")))
    }

    fn read(path: &Path) -> io::Result<T> {
        let envelope: Envelope<T> = serde_json::from_slice(&fs::read(path)?)?;
        if envelope.version == VERSION {
            Ok(envelope.document)
        } else {
            Err(io::ErrorKind::InvalidData.into())
        }
    }

    pub(super) fn load(&self, id: &str) -> Option<T> {
        Self::read(&self.path(id).ok()?).ok()
    }

    /// Unreadable files stay where they are and are skipped.
    pub(super) fn load_all(&self) -> Vec<T> {
        fs::read_dir(&self.root)
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.extension().is_some_and(|kind| kind == "json"))
            .filter_map(|path| Self::read(&path).ok())
            .collect()
    }

    pub(super) fn save(&self, id: &str, document: &T) -> io::Result<()> {
        let path = self.path(id)?;
        if path.exists() && Self::read(&path).is_err() {
            // A damaged or newer file is kept, not overwritten.
            let kept = format!("json.bad-{}", chrono::Utc::now().timestamp_millis());
            fs::rename(&path, path.with_extension(kept))?;
        }
        let draft = path.with_extension("tmp");
        let mut file = fs::File::create(&draft)?;
        file.write_all(&serde_json::to_vec(&Envelope {
            version: VERSION,
            document,
        })?)?;
        file.sync_all()?;
        drop(file);
        fs::rename(draft, path)
    }

    pub(super) fn forget(&self, id: &str) -> io::Result<()> {
        match fs::remove_file(self.path(id)?) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }
}
