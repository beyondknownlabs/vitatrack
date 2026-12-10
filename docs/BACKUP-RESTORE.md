# Backup and restore

Enter a unique passphrase of at least 12 characters and generate a `.vtbak` file. Find the download in Files or Downloads, then mark it saved. Use **Verify and preview backup** to authenticate it and review counts. Verification alone makes no data changes. The app cannot recover a lost passphrase.

Version 1 uses AES-256-GCM with a fresh 96-bit nonce and PBKDF2-HMAC-SHA-256 at 600,000 iterations with a fresh 128-bit salt. The exact UTF-8 header is authenticated as AAD. One authenticated ciphertext contains the versioned private dataset and record counts. File length, KDF work factor and decrypted structure are bounded. Keys and passphrases stay in session memory.

The 32 MiB serialized dataset limit bounds peak work on browser devices. Backups include canonical records, imports, revisions, tombstones, settings and audit history. They exclude original archives, scratch staging and local recovery snapshots. Use smaller imported date ranges when transfer by full backup would exceed the limit. Plain JSON/CSV reports can be used for selected analytical slices and do not substitute for a restorable full backup.

Merge uses record IDs and revisions and previews conflicts. Replace requires typing REPLACE. The application saves a snapshot in the same transaction unless the user confirms a separately verified current external backup. If writing the snapshot fails, the restore fails atomically. Up to two snapshots share browser storage. Move devices by verifying and restoring the externally saved backup in the new browser or PWA context.
