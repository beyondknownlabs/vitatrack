# Data reconciliation

Apple records use a source-scoped sync identifier or UUID when present. Otherwise the stable identity is derived from type, source/device and timestamps. The version fingerprint also includes normalized values. Repeated archives skip identical records. Changed or competing records remain available with provenance. A newer explicit sync version takes precedence over older explicit versions. A missing record in a later export never deletes an earlier import.

Cumulative values are split into non-overlapping segments, using the preferred source first. Remaining ties are deterministic, and overlap counts and proration are visible. Same-source overlaps are flagged through reconciled segments. Sleep stages are reconciled across sources and assigned to the recorded wake-up date. Apple daily Activity Summary values take precedence for their available metrics. Workout values stay in the workout library and do not increase daily active energy. Total energy uses active and resting contributions from the same reporting day and supplies coverage.

Instant observations preserve independent timestamps. Same-time samples from competing sources use the preferred source when durations match. Daily weight and height use the latest observation. Heart-rate charts require source and interval matching for workout context. Zone estimates hold a sample until the next observed sample for intervals of up to one minute.

Compare displayed results with Apple Health or Fitness in Fitness. Exact totals can differ because the raw export does not expose all Apple aggregation rules.

## Dashboard energy and data quality

Total energy burned is derived only when active and resting energy are both available. Workout energy and workout duration are kept separate from daily energy and exercise totals. The current day is partial. A past day is marked complete only when the underlying active and resting intervals cover the day and the active total is derived from those intervals. Other historical values may be correct for the records available, but coverage is unverified.

When a metric has more than one Apple Activity Summary for the same Apple calendar date, VitaTrack uses the preferred source and latest available import. Individual measurements can fill metrics the summary omits. A summary provides a value, while epoch coverage comes from the available interval records. It does not establish that a day's data is complete.

Among recognized devices without an explicit priority, Apple Watch takes precedence in overlaps. Explicit per-metric and default source priorities take precedence. Resting heart rate is the mean of distinct resting observations whose start falls on the selected day. Competing readings with the same start timestamp are resolved before averaging.

Open Apple Health Data Quality from Today or Import Centre. The selected day shows source-level stored counts, missing values, and overlap segments. The separate import-history total counts exact skips across confirmed imports. A repeat across multiple imports can contribute multiple times. Use the optional comparison inputs to check figures from your Apple Health app without saving those reference values.
