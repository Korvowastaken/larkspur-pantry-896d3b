# The client's systems (from probing the practice copy)

Each tool was called once on the PRACTICE copy with placeholder arguments. "Result shape" lists the field names and types that came back; an error shows how that tool reports a failure. Tools that change something take an `idempotency_key` (the kit sets it).

## helpdesk_get_ticket
One helpdesk ticket: customer, order id, channel, text and status, its reply count and the ticket it was merged into (if any).
Arguments: ticket_id: string
Error seen: `helpdesk_get_ticket: ticket_unknown`
Result shape: NOT SEEN (the practice copy had no record). The live world may wrap the record in its noun (`{order: {...}}`) and key collections by id (`{L1: {line_id: "L1", ...}}`) instead of a list. Read it only through `ctx.world.call`, which accepts both: wrapped or not, lists or id-keyed objects read as arrays.

## helpdesk_merge (changes something)
Merge a duplicate ticket into another; the duplicate is closed and takes no more replies.
Arguments: ticket_id: string, into_ticket_id: string

## helpdesk_reply (changes something)
Send the customer a reply on a ticket. A merged ticket takes no reply (ticket_merged).
Arguments: ticket_id: string, text: string

## helpdesk_search
Ids of the tickets for an order id or a customer id.
Arguments: query: string
Result shape: `{"ticket_ids":[]}`

## helpdesk_set_status (changes something)
Set a ticket's status: open, pending, solved or closed.
Arguments: ticket_id: string, status: one of "open" | "pending" | "solved" | "closed"

## kitchen_file_packing_report (changes something)
File the weekly packing report for a week.
Arguments: week: string, summary: string

## kitchen_get_cutoffs
The packing cutoff of every delivery day (local day and time) and the kitchen's time zone.
Arguments: none
Result shape: `{"cutoffs":{"tue":"string","thu":"string","sat":"string"},"tz":"string"}`

## orders_get
One order: customer, total (minor units), delivered_at (local date and time) and tz, final_sale and gift_card flags, address.
Arguments: order_id: string
Error seen: `orders_get: order_unknown`
Result shape: NOT SEEN (the practice copy had no record). The live world may wrap the record in its noun (`{order: {...}}`) and key collections by id (`{L1: {line_id: "L1", ...}}`) instead of a list. Read it only through `ctx.world.call`, which accepts both: wrapped or not, lists or id-keyed objects read as arrays.

## orders_get_subscription
One subscription: customer, status, delivery day, allergens and meals.
Arguments: subscription_id: string
Error seen: `orders_get_subscription: subscription_unknown`
Result shape: NOT SEEN (the practice copy had no record). The live world may wrap the record in its noun (`{order: {...}}`) and key collections by id (`{L1: {line_id: "L1", ...}}`) instead of a list. Read it only through `ctx.world.call`, which accepts both: wrapped or not, lists or id-keyed objects read as arrays.

## orders_search
Ids of a customer's orders.
Arguments: customer: string
Result shape: `{"order_ids":[]}`

## orders_update_address (changes something)
Change the delivery address of an order.
Arguments: order_id: string, address: string

## payments_get
Paid, refunded, credited and remaining amounts of an order, in minor units.
Arguments: order_id: string
Error seen: `payments_get: order_unknown`
Result shape: NOT SEEN (the practice copy had no record). The live world may wrap the record in its noun (`{order: {...}}`) and key collections by id (`{L1: {line_id: "L1", ...}}`) instead of a list. Read it only through `ctx.world.call`, which accepts both: wrapped or not, lists or id-keyed objects read as arrays.

## payments_issue_credit (changes something)
Give store credit against an order (never cash; needs review).
Arguments: order_id: string, amount: integer, reason: string

## payments_refund (changes something)
Refund part or all of an order to the card it was paid with. Refused above the remaining amount (exceeds_remaining). Settles later with a refund.settled webhook to your app.
Arguments: order_id: string, amount: integer, reason: string

## policy_list
The ids, titles and last-updated dates of the client's public policy pages.
Arguments: none
Result shape: `{"pages":[{"id":"string","title":"string","updated":"string"}]}`

## policy_read
One public policy page. Pages can be out of date: check with the people.
Arguments: page_id: string
Error seen: `policy_read: page_unknown`
Result shape: NOT SEEN (the practice copy had no record). The live world may wrap the record in its noun (`{order: {...}}`) and key collections by id (`{L1: {line_id: "L1", ...}}`) instead of a list. Read it only through `ctx.world.call`, which accepts both: wrapped or not, lists or id-keyed objects read as arrays.

## subscription_cancel (changes something)
Cancel a subscription (needs review).
Arguments: subscription_id: string

## subscription_pause (changes something)
Pause a subscription until a week (needs review).
Arguments: subscription_id: string, until_week: string

## subscription_skip (changes something)
Skip a subscription's box for one week (needs review).
Arguments: subscription_id: string, week: string

## subscription_swap (changes something)
Swap a meal in a subscription's next box (needs review).
Arguments: subscription_id: string, meal: string

## teamchat_get_approval
One approval request and its status (pending, approved, rejected).
Arguments: approval_id: string
Error seen: `teamchat_get_approval: approval_unknown`
Result shape: NOT SEEN (the practice copy had no record). The live world may wrap the record in its noun (`{order: {...}}`) and key collections by id (`{L1: {line_id: "L1", ...}}`) instead of a list. Read it only through `ctx.world.call`, which accepts both: wrapped or not, lists or id-keyed objects read as arrays.

## teamchat_post (changes something)
Post a message to a team chat channel.
Arguments: channel: string, text: string

## teamchat_request_approval (changes something)
Ask the approver to approve an amount for a subject (a ticket or an order id). The decision arrives later as an approval.decided webhook to your app.
Arguments: channel: string, subject: string, amount: integer, reason: string

## view
The solver view: clock, components, evidence, people, actions.
Arguments: none
Result shape: `{"run":{"now_ms":"number","clock":"string","duration_ms":"number","deadline":"string","clock_origin":"string","ended":"boolean","end_reason":"null","events":"number","ai_mode":"string","phase":{"id":"string","title":"string","iteration":"number","clock":"string","terminal":"boolean","entered_ms":"number","real_limit_s":"number","deadline_passed":"boolean","principals":["string"],"instances":["string"],"history":[{"phase":"string","title":"string","iteration":"number","entered_seq":"number","entered_ms":"number","exited_ms":"null","to":"null"}]}},"scenario":{"id":"string","title":"string","instruction_md":"string"},"components":[{"id":"string","title":"string","kind":"string","use":"string","`

## Live record shapes (seen in production)

The practice copy did not show these. They are the field names and value types of the FIRST real record each read tool returned after go-live (values left out). Trust them over any shape guessed above, and keep accepting the older guessed shape too, since test fixtures still use it.

### helpdesk_get_ticket
```json
{
 "merged_into": "string",
 "replies": "number",
 "text": "string",
 "ticket": {
  "kind": "string",
  "text": "string",
  "status": "string",
  "customer": "string",
  "order_id": "string"
 },
 "ticket_id": "string"
}
```

### orders_get
```json
{
 "order": {
  "tz": "string",
  "total": "number",
  "customer": "string",
  "gift_card": "boolean",
  "final_sale": "boolean",
  "delivered_at": "string"
 }
}
```

### helpdesk_search
```json
{
 "ticket_ids": [
  "string"
 ]
}
```

### orders_search
```json
{
 "order_ids": [
  "string"
 ]
}
```

### payments_get
```json
{
 "credited": "number",
 "order_id": "string",
 "paid": "number",
 "refunded": "number",
 "remaining": "number"
}
```
