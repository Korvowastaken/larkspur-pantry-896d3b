# Notes (round 7)
- Live fix: ticket retrieval (helpdesk_get_ticket) now retries up to 6 times on unavailable/timeout/MCP errors via getTicket(); unknown-ticket errors are not retried.
- Earlier: R2 merge by shared item word, chase matching, R3 hand-off, R22 safety, R13 DST window, R16/R20 accounts channel.
- Tests: node --test tests/*.test.mjs. No new test added this round.
- Open: review channel for non-office changes is "customer-care" (guess); allergen policy page shape unseen; discount shapes guessed.
- Open: other reads still rely on kit retry only.
