use std::{
    fs::{read_dir, remove_file, symlink_metadata},
    io::ErrorKind,
};

use anyhow::Result;
use common_utils::{TEMPORARY_UPLOAD_MAX_AGE, get_temporary_uploads_directory, ryot_log};
use traits::TraceOk;

pub fn remove_stale_temporary_uploads() -> Result<()> {
    let uploads_directory = get_temporary_uploads_directory();
    let directory_metadata = match symlink_metadata(&uploads_directory) {
        Ok(metadata) => metadata,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    if !directory_metadata.is_dir() {
        ryot_log!(
            warn,
            "Skipping upload cleanup, {uploads_directory:?} is not a directory"
        );
        return Ok(());
    }
    for entry in read_dir(&uploads_directory)?.flatten() {
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let is_stale = metadata
            .modified()
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age > TEMPORARY_UPLOAD_MAX_AGE);
        if metadata.is_file() && is_stale {
            ryot_log!(debug, "Removing stale upload {:?}", entry.path());
            remove_file(entry.path()).trace_ok();
        }
    }
    Ok(())
}
