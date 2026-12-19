# Notes (round 2)
- Intent keywords widened: "leave that box out", "on hold", "change X to Y" (swap), "wasn't in my box" (missing).
- Subscription id now read from "Subscription S-401"/"S701" (the old regex captured the word "Subscription").
- Cutoffs: closedFor/nextDelivery use policy params, cutoff instant = closed; a date named in the text is used as the base delivery; kitchen_get_cutoffs mismatch -> kitchen hand-off.
- Skip/pause/swap/address recheck the cutoff when the approval arrives (hand off if now closed); repeated approvals do nothing after done.
- Duplicate complaints (R2/R3): search by order and customer, read candidate tickets, merge into an earlier same-customer/order/intent ticket that is named in the text or shares an item; note to customer-care first; no reply.
- Address (R9): uses the order's own delivery date; if closed, picks the verified customer order dated +1 week (named in text or found via orders_search), else hands to a person.
- Swap (R10): allergen check (meal name, policy pages, synonyms) before any approval; unknown meal -> kitchen hand-off.
- Tests: tests/cases.test.mjs (checks C-R2/R4/R5/R7/R9/R10 shapes), tests/logic.test.mjs.
- Open: review channel for non-office changes is "customer-care" (guess); R13+ failures were cut off in the feedback, so complaint/refund flow is unchanged;
  packing report uses payload.week; policy page shape for meal allergens unseen.
