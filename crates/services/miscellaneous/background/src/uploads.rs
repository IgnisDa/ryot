use std::fs::{read_dir, remove_file};

use anyhow::Result;
use common_utils::{TEMPORARY_UPLOAD_MAX_AGE, get_temporary_uploads_directory, ryot_log};
use traits::TraceOk;

pub fn remove_stale_temporary_uploads() -> Result<()> {
    let Ok(entries) = read_dir(get_temporary_uploads_directory()) else {
        return Ok(());
    };
    for entry in entries.flatten() {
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
