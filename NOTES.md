# Notes (round 4)
- Fix: illness report on a damaged meal ("I've been throwing up since") was refunded. SAFETY regex (app/logic.mjs) now covers throwing up, nausea, unwell, tummy, poisoning, cramps, doctor, choking etc. (R22 -> hand-off before any money).
- Added a ctx.read fallback {health_problem: boolean} for complaint texts (spoiled/damaged/missing/ate) when keywords miss an illness or injury.
- Hand-off = note to kitchen/care, reply, ticket pending (R22, R23). Bare "allergic" is NOT a safety word (swap requests with declared allergens go through R10).
- Test added in tests/round3.test.mjs (T6 case). Run: node --test tests/*.test.mjs (the directory form fails here).
- R13: instant check on delivery wall time + complaint_window days, DST-safe. R16/R20 as in round 3 (accounts channel on discrepancies).
- Open: review channel for non-office changes is "customer-care" (guess); policy page shape for meal allergens unseen; discount field shapes guessed.
