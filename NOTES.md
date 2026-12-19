# Notes (round 6)
- R2 fix: a later complaint was sent to customer care as "ambiguous" (R3) when the order lines did not name the item. findDuplicate now also merges when both ticket texts share an item word (sharesItemWord, generic complaint words ignored), same customer, order and issue type.
- Re-sent merged ticket stays silent (done:<id> state); merge adds a customer-care note with the extra info, no reply on the merged ticket.
- Earlier rounds: chase messages matched to earlier ticket, R3 ambiguity hand-off, safety hand-off R22, R13 DST-safe window, R16/R20 accounts channel.
- Tests: node --test tests/*.test.mjs (directory form fails here). New case in tests/round5.test.mjs.
- Open: review channel for non-office changes is "customer-care" (guess); policy page shape for meal allergens unseen; discount field shapes guessed.
- Open: duplicate check only looks at EARLIER tickets (lower id number); shared-word match is a heuristic stoplist.
