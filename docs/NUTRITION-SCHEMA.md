# Nutrition interchange

The [Draft 2020-12 schema](nutrition-schema-v1.json) is mandatory. The [synthetic fixture](nutrition-example-v1.json) exercises the model and is used in automated tests. One-day and multi-day interchange use the same `vitatrack.nutrition` envelope. A single surrounding JSON Markdown fence is supported.

The app compiles an offline ESM validator with strict schema and format checks. Runtime checks include valid IANA zones, unique days and IDs, and valid nutrient source indexes. Shape-invalid food rows can be excluded only after explicit review. Day and envelope integrity errors stop the import. Values are consumed-portion amounts in the canonical unit encoded in each of the 42 keys. Zero is known. Null and absent mean unknown.

Use Edit on a diary entry to correct it. Keep the item ID and advance its revision. Higher revisions preview as updates, lower revisions are stale, and equal revisions with changed content require resolution. A date move uses the same ID with a higher revision. Deletion creates a tombstone and undo requires a later revision. A complete day reopens if changed unless the user confirms completion. Repeated meals with distinct IDs remain independent. App totals use items and display known subtotal and entry-count coverage. Reported totals are retained and differences flagged in preview.
