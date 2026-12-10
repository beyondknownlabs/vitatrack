# Version 1 implementation boundaries

- Apple import retains normalized data and flags possible revisions. Explicit raw archive retention and quantitative parity checks with real Apple exports are pending. The included Apple totals comparison accepts user-entered values per day.
- Advanced fitness and sleep work remains. The current pickleball panel has duration, frequency, energy and recorded HR statistics, with HR zones and related sleep in session detail. Imported HR zone time, pooled zone trends and fuller rest-period analysis are pending.
- Diary recipes use serving counts and preserve nutrient snapshots. Micronutrient reference values and a dedicated hydration linkage workflow are pending. Hydration uses a preferred-source setting and keeps source totals separate. Selected-data export is available through reports and diary export.
- Large import and backup support are bounded. A chunked backup format and restorable partition export are pending. No physical iPhone testing, capacity benchmark at format limits, or full quota-exhaustion browser simulation has been completed. Failed snapshot rollback is unit-tested.
- Existing source mappings and settings cover the implemented indicators. Additional dietary fields from Apple, complete source/device metadata, optional manual BP entry, and long-term range and accessibility validation are pending.
