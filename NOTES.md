# Notes (round 8, change 1.2)
- R26: missing-item refund > missing_item_refund_approval_limit (2000, exclusive) needs Aoife approval in #accounts; R17 (>=30000) still applies to every card refund.
- R15: spoiled items with photo now refunded to card (payments_refund), no store credit; photo ask text updated.
- Thursday cutoff 12:00 comes from policy params (no code change).
- Tests: node --test tests/*.test.mjs (18 pass). No new test for R26/R15 this round.
- Open: review channel for non-office changes "customer-care" (guess); allergen policy page shape unseen.
