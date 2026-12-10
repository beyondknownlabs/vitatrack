# Data reconciliation

Apple records use a source-scoped sync identifier or UUID when present. Otherwise the stable identity is derived from type, source/device and timestamps. The version fingerprint also includes normalized values. Repeated archives skip identical records. Changed or competing records remain available with provenance. A newer explicit sync version takes precedence over older explicit versions. A missing record in a later export never deletes an earlier import.

Cumulative values are split into non-overlapping segments, using the preferred source first. Remaining ties are deterministic, and overlap counts and proration are visible. Same-source overlaps are flagged through reconciled segments. Sleep stages are reconciled across sources and assigned to the recorded wake-up date. Apple daily Activity Summary values take precedence for their available metrics. Workout values stay in the workout library and do not increase daily active energy. Total energy uses active and resting contributions from the same reporting day and supplies coverage.

Instant observations preserve independent timestamps. Same-time samples from competing sources use the preferred source when durations match. Daily weight and height use the latest observation. Heart-rate charts require source and interval matching for workout context. Zone estimates hold a sample until the next observed sample for intervals of up to one minute.

Compare displayed results with Apple Health or Fitness in Fitness. Exact totals can differ because the raw export does not expose all Apple aggregation rules.
