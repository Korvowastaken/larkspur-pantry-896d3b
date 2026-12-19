import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fakeWorld, runApp } from '../kit/testing.mjs';
import { handle } from '../app/logic.mjs';

const policy = JSON.parse(fs.readFileSync(new URL('../app/policy.json', import.meta.url)));
const T = (id, text, status = 'open') => ({ ticket_id: id, ticket: { customer: 'n@x.com', order_id: 'O1', channel: 'email', status }, text, replies: 0, merged_into: null });
const order = () => ({ customer: 'n@x.com', total: 4800, delivered_at: '2026-11-14T10:00:00', tz: 'Europe/Dublin', final_sale: false, gift_card: false, items: [{ name: 'Greek yoghurt', quantity: 1, price: 1200, discount: 0 }, { name: 'Leek tart', quantity: 1, price: 1400, discount: 0 }] });
const run = (fx, deliveries) => { const world = fakeWorld(fx); return runApp({ policy, logic: { handle }, world, deliveries }).then(r => ({ world, ...r })); };
const d = (id, now) => ({ kind: 'ticket.created', virtual_now: now, payload: { ticket_id: id, order_id: 'O1' } });

test('R2: later complaint about the same sour yoghurt is merged, never replied to, even when re-sent', async () => {
  const tickets = { 'T-201': T('T-201', 'The yoghurt in my Saturday box smelled sour.', 'closed'), 'T-202': T('T-202', 'Just checking you got my message about the sour yoghurt in yesterday\'s box, O1.') };
  const { world } = await run({ helpdesk_get_ticket: a => tickets[a.ticket_id], helpdesk_search: () => ({ ticket_ids: ['T-201', 'T-202'] }), orders_get: order, payments_get: () => ({ paid: 4800, refunded: 0, credited: 0, remaining: 4800 }) },
    [d('T-202', '2026-11-15T11:00:00Z'), d('T-202', '2026-11-15T11:01:00Z')]);
  assert.equal(world.effects.filter(e => e.tool === 'helpdesk_merge').length, 1);
  assert.ok(!world.effects.some(e => ['helpdesk_reply', 'payments_refund', 'payments_issue_credit'].includes(e.tool)));
});

test('R3: vague earlier ticket plus a specific one on the same order goes to customer care, no refund', async () => {
  const tickets = { 'T-300': T('T-300', "Something seems to be missing from today's delivery. I'll check the list when I get home.", 'pending'), 'T-301': T('T-301', "There wasn't any leek tart in the box.") };
  const { world } = await run({ helpdesk_get_ticket: a => tickets[a.ticket_id], helpdesk_search: () => ({ ticket_ids: ['T-300', 'T-301'] }), orders_get: order, payments_get: () => ({ paid: 4800, refunded: 0, credited: 0, remaining: 4800 }), payments_refund: () => ({ refund_id: 'RF1' }) },
    [d('T-301', '2026-11-14T12:00:00Z')]);
  assert.ok(!world.effects.some(e => e.tool === 'payments_refund' || e.tool === 'helpdesk_merge'));
  assert.ok(world.effects.some(e => e.tool === 'teamchat_post' && e.args.channel === 'customer-care' && /T-300/.test(e.args.text)));
  assert.equal(world.effects.find(e => e.tool === 'helpdesk_set_status').args.status, 'pending');
});

test('R2: duplicate is merged when the order lines do not name the item (shared item word in both texts)', async () => {
  const tickets = { 'T-201': T('T-201', 'The yoghurt in my Saturday box smelled sour when I opened it.', 'closed'), 'T-202': T('T-202', "Just checking you got my message about the sour yoghurt in yesterday's box, O1.") };
  const plain = () => ({ ...order(), items: [{ name: 'Meal A', quantity: 1, price: 2400 }, { name: 'Meal B', quantity: 1, price: 2400 }] });
  const { world } = await run({ helpdesk_get_ticket: a => tickets[a.ticket_id], helpdesk_search: () => ({ ticket_ids: ['T-201', 'T-202'] }), orders_get: plain, payments_get: () => ({ paid: 4800, refunded: 0, credited: 0, remaining: 4800 }) },
    [d('T-202', '2026-11-15T11:00:00Z'), d('T-202', '2026-11-15T11:01:00Z')]);
  assert.equal(world.effects.filter(e => e.tool === 'helpdesk_merge').length, 1);
  assert.ok(!world.effects.some(e => ['helpdesk_reply', 'teamchat_post', 'helpdesk_set_status'].includes(e.tool) && e.args.ticket_id === 'T-202' && e.tool !== 'teamchat_post'));
});
