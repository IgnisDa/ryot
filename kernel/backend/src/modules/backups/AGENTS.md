# Backups

- Archive schema or rewrite changes require fixtures and round-trip coverage. Derive embedded ID rewrites from property schema metadata.
- Keep streamed-section memory independent of record count through dependency discovery, validation, rewriting, and persistence. Disk spooling alone is not sufficient.
- Use exact kernel-purity allowlist entries for bootstrap vocabulary exceptions.
- Restore writes through the owning repositories' `insertMany` and methods, under the restore transaction; backups owns no table writes beyond its staging and runs.
