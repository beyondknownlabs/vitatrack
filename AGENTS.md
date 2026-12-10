# VitaTrack contributor instructions

Read the master specification and the three nutrition contract files in `docs/` before changing data formats. Keep the official v1 schema, ChatGPT diary prompt and fixture compatible. Version migrations explicitly. Keep development and testing local and use only synthetic fixtures in source control. Never commit exports, backups, real samples, keys or personal logs.

Preserve import staging and atomic commit semantics. Keep source values, normalized quantities, derived aggregates, item revisions and explicit tombstones distinct. Never fill missing health or nutrition measurements with zeros. Use CSP-safe assets and bundle everything required offline. Run lint, type checking, tests and the production build before release. Run the Chromium browser checks for changes to imports, storage, accessibility, offline behavior or deployment.
