# Testing

Run `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` and `npm run test:browser`. The automated data is synthetic.

Core tests exercise ZIP/XML parsing, invalid units and archives, old and new workout formats, normalized energy, duplicate reimports, source overlap, sleep by wake date, DST, diary revisions and deletion, servings, reports, backup authentication and merge or replacement. The streaming fixture has 12,000 records and measured 2,160,113 bytes of UTF-8 XML (70,875 bytes compressed as ZIP in this run). The browser used a 341-byte synthetic ZIP and the 2,313-byte nutrition fixture. The suite uses fake IndexedDB for deterministic transaction checks. Browser checks use production Chromium at the GitHub Pages-style subpath, iPhone 14 emulation, actual browser IndexedDB and offline mode.

No physical iPhone or Apple Fitness parity testing has been performed. The 256 MiB file, 512 MiB inflated XML and 32 MiB backup ceilings are guardrails. They are not device capacity claims.

The browser test exercises theme switching and enlarged text with a horizontal-overflow assertion. It also verifies AES-GCM wrong-password handling, repeated merge, replacement and snapshot visibility, plus a service-worker update with the offline diary preserved.
