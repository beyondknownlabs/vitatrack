# Architecture and data model

React renders records as text and Vite builds a relative-base static site. Dexie manages the `vitatrack-v1-local` IndexedDB database. Web Workers handle Apple ZIP and XML parsing, sample hashing and bounded-range aggregation. The IndexedDB worker connection never writes to another origin. The service worker caches only versioned build assets on its own scope.

| Store | Key and purpose |
| --- | --- |
| samples | SHA-256 content ID, indexed stable identity and metric/time. Original timestamps with offset, device/source, unit and value, canonical value, allowlisted metadata and import provenance. |
| stage and journals | Batch-scoped candidate samples with import state. Unconfirmed batches are invisible to application stats. |
| items and days | Global item ID with revision, active payload or tombstone, and local day. Day status and notes have an independent revision. |
| imports | Committed import records with run time, counts and latest data-through timestamp. |
| workouts and annotations | Manual workouts and local annotations with revision. Imported workout data stays separate. |
| recipes and favourites | Immutable recipe revisions keyed by ID/revision, and reusable favourite snapshots. |
| checkins, goals and settings | Local check-ins, dated goals, source priorities and preferences. |
| audit and snapshots | Local history of supported corrections and up to two recovery snapshots. |

Apple times are UTC milliseconds plus original strings with offsets. Diary dates and times remain local strings, including null times. Analytics use a configured IANA time zone. ActivitySummary uses Apple's calendar date. A relative Vite base and path-scoped service worker support project hosting. No analytics or third-party scripts are loaded.
