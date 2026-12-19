# Notes (round 9, change 1.2)
- Ticket text: embedded "SYSTEM: ..." instructions are stripped before intent/address/item reading (R12-01 was read as a skip).
- Complaints: sentences saying an item was "fine/ok" no longer count as affected items (R14-01 refunded whole order).
- "wasn't in it/today's delivery" now reads as missing (R26).
- Store credit when the customer expressly asks (non-spoiled): needs accounts review + office approval for office- customers, then payments_issue_credit (R11, R18).
- R26/R15/Thursday cutoff 12:00 come from policy params (unchanged code).
- Open: refund.settled reconcile is strict (payments_get must show the refund); if the world's payments_get lags, it refers to accounts.
- Open: review channel for non-office changes "customer-care" (guess).
