# Notes (round 5)
- R2 fix: "sour" now counts as spoiled; a chase message ("checking you got my message") with no intent is matched to an earlier ticket on the same order and merged. Re-sent merged ticket stays silent (done:<id> state).
- R3 fix: findDuplicate returns {merge}, {ambiguous} or null. A same-customer, same-order, earlier ticket of the same issue where either side names no item is ambiguous -> hand-off to customer-care (note lists the related ticket ids, ticket pending, no money, R3).
- Different issue type, or different named items on the same order, stay distinct complaints and go on to R13-R18.
- Added "wasn't any X", "none" to the missing keywords.
- Earlier rounds: safety hand-off R22 (broad regex + ctx.read health fallback), R13 instant check DST-safe, R16/R20 accounts channel on discrepancies.
- Tests: node --test tests/*.test.mjs (directory form fails here). New: tests/round5.test.mjs.
- Open: review channel for non-office changes is "customer-care" (guess); policy page shape for meal allergens unseen; discount field shapes guessed.
- Open: ambiguity only looks at EARLIER tickets (lower id number); a vague later ticket is not compared.
