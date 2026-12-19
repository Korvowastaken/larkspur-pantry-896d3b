# Notes (round 3)
- R13: window is an instant check (same local delivery wall time + complaint_window days, DST-safe); the exact boundary is in time, 1 ms later is late -> customer-care.
- R16: item paid price = paid_price field, else price minus line discount; no item lines, missing price, ambiguous (order-level) discount, low balance, special flags, tool refusals, changed approved amount -> accounts channel.
- R20: refund.settled now reconciles with payments_get (refunded/remaining moved by the amount, event amount equals initiated); otherwise note to accounts, ticket stays pending, nothing more paid. Snapshot of balance before refund kept in state.
- R22/R23: every hand-off to a person now sets the ticket to pending (was open); notes carry customer and order.
- Tests: tests/round3.test.mjs (window boundary, no-lines, settlement match/mismatch, safety); run `node --test tests/*.test.mjs`.
- Open: review channel for non-office changes is "customer-care" (guess); policy page shape for meal allergens unseen; discount field shapes guessed (amount, pct, "10%").
