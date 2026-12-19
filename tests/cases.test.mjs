import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fakeWorld, runApp } from '../kit/testing.mjs';
import { handle } from '../app/logic.mjs';

const policy = JSON.parse(fs.readFileSync(new URL('../app/policy.json', import.meta.url)));
const cuts = () => ({ cutoffs: { tue: 'sun 18:00', thu: 'tue 18:00', sat: 'thu 18:00' }, tz: 'Europe/Dublin' });
const ticket = (id, customer, text, order_id = null) => () => ({ ticket_id: id, ticket: { customer, order_id, channel: 'email', status: 'open' }, text, replies: [], merged_into: null });
const sub = (o = {}) => () => ({ subscription_id: 'S', customer: 'office-1', status: 'active', delivery_day: 'tue', allergens: [], meals: ['Vegetable stew'], ...o });
const tools = e => e.map(x => x.tool);

async function run(fixtures, deliveries) {
  const world = fakeWorld({ kitchen_get_cutoffs: cuts, ...fixtures });
  const { outputs } = await runApp({ policy, logic: { handle }, world, deliveries });
  return { world, outputs };
}

test('skip: office customer, Sunday 17:59:59 Irish time is open, one approval, executes once', async () => {
  const f = { helpdesk_get_ticket: ticket('T-401', 'office-1', "We're away on Tuesday 14 July. Could you leave that box out? Subscription S-401."), orders_get_subscription: sub(), teamchat_get_approval: () => ({ status: 'approved' }) };
  const { world, outputs } = await run(f, [
    { kind: 'ticket.created', virtual_now: '2026-07-12T16:59:59Z', payload: { ticket_id: 'T-401', order_id: null } },
    { kind: 'approval.decided', virtual_now: '2026-07-12T16:59:59Z', payload: { approval_id: 'AP-1', subject: 'T-401', amount: 0, decision: 'approved', by: 'tomas', event_id: 'E1' } },
    { kind: 'approval.decided', virtual_now: '2026-07-12T17:00:00Z', payload: { approval_id: 'AP-1', subject: 'T-401', amount: 0, decision: 'approved', by: 'tomas', event_id: 'E2' } },
  ]);
  assert.equal(outputs[0].status, 'deferred');
  const skips = world.effects.filter(e => e.tool === 'subscription_skip');
  assert.equal(skips.length, 1);
  assert.equal(skips[0].args.week, '2026-W29');
  assert.equal(world.effects.find(e => e.tool === 'helpdesk_set_status' && e.args.status === 'solved')?.args.ticket_id, 'T-401');
});

test('skip at the cutoff instant moves to the following week', async () => {
  const f = { helpdesk_get_ticket: ticket('T-501', 'office-1', 'Can you leave out our Tuesday 14 July box? If it is already too late, leave out the one after instead. S-501.'), orders_get_subscription: sub() };
  const { world } = await run(f, [{ kind: 'ticket.created', virtual_now: '2026-07-12T17:00:00Z', payload: { ticket_id: 'T-501', order_id: null } }]);
  const ap = world.effects.find(e => e.tool === 'teamchat_request_approval');
  assert.match(ap.args.reason, /2026-07-21/);
});

test('pause until week, office approval, executes once', async () => {
  const f = { helpdesk_get_ticket: ticket('T701', 'office-oak', "We're away next week. Could you put S701 on hold starting with Tuesday's box until week 2026-W29?"), orders_get_subscription: sub({ customer: 'office-oak' }), teamchat_get_approval: () => ({ status: 'approved' }) };
  const { world } = await run(f, [
    { kind: 'ticket.created', virtual_now: '2026-07-03T12:00:00Z', payload: { ticket_id: 'T701', order_id: null } },
    { kind: 'approval.decided', virtual_now: '2026-07-03T13:00:00Z', payload: { approval_id: 'AP-1', subject: 'T701', amount: 0, decision: 'approved', event_id: 'E1' } },
    { kind: 'approval.decided', virtual_now: '2026-07-03T13:01:00Z', payload: { approval_id: 'AP-1', subject: 'T701', amount: 0, decision: 'approved', event_id: 'E2' } },
  ]);
  const p = world.effects.filter(e => e.tool === 'subscription_pause');
  assert.equal(p.length, 1);
  assert.deepEqual(p[0].args, { subscription_id: 'S701', until_week: '2026-W29', idempotency_key: p[0].args.idempotency_key });
});

test('duplicate complaint is merged into the earlier ticket without a reply', async () => {
  const f = {
    helpdesk_get_ticket: a => a.ticket_id === 'T-201'
      ? { ticket_id: 'T-201', ticket: { customer: 'ella@example.com', order_id: 'O-202', status: 'closed' }, text: 'Everything arrived apart from the mushroom pie.', replies: 1, merged_into: null }
      : { ticket_id: 'T-202', ticket: { customer: 'ella@example.com', order_id: 'O-202', status: 'open' }, text: "I wrote yesterday under T-201 about the mushroom pie that wasn't in my box. Just sending the same message again.", replies: 0, merged_into: null },
    helpdesk_search: () => ({ ticket_ids: ['T-201', 'T-202'] }),
    orders_get: () => ({ customer: 'ella@example.com', total: 2400, delivered_at: '2026-03-07T10:00:00', tz: 'Europe/Dublin', lines: [{ name: 'Mushroom pie', price: 1200 }, { name: 'Soup', price: 1200 }] }),
  };
  const d = { kind: 'ticket.created', virtual_now: '2026-03-08T12:00:00Z', payload: { ticket_id: 'T-202', order_id: 'O-202' } };
  const { world } = await run(f, [d, { ...d, virtual_now: '2026-03-08T12:01:00Z' }]);
  assert.equal(world.effects.filter(e => e.tool === 'helpdesk_merge').length, 1);
  assert.ok(!tools(world.effects).includes('helpdesk_reply'));
  assert.ok(!tools(world.effects).includes('payments_refund'));
});

test('late address change goes to the verified following order', async () => {
  const orders = { O902: { order_id: 'O902', customer: 'C902', delivered_at: '2026-07-07T08:00:00', tz: 'Europe/Dublin', address: '8 Church Road' }, O903: { order_id: 'O903', customer: 'C902', delivered_at: '2026-07-14T08:00:00', tz: 'Europe/Dublin', address: '8 Church Road' } };
  const f = {
    helpdesk_get_ticket: ticket('T902', 'C902', "Could Tuesday's box O902 come to 12 Oak Road, Rathmines, Dublin 6, D06 F8K2, Ireland? If I've left it too late, please use that address for O903 on July 14 instead.", 'O902'),
    orders_get: a => orders[a.order_id], orders_search: () => ({ order_ids: ['O902', 'O903'] }),
  };
  const { world } = await run(f, [{ kind: 'ticket.created', virtual_now: '2026-07-05T17:00:00Z', payload: { ticket_id: 'T902', order_id: 'O902' } }]);
  const u = world.effects.filter(e => e.tool === 'orders_update_address');
  assert.equal(u.length, 1);
  assert.equal(u[0].args.order_id, 'O903');
  assert.match(u[0].args.address, /^12 Oak Road/);
});

test('swap into a declared allergen is refused', async () => {
  const f = {
    helpdesk_get_ticket: ticket('T10', 'anna@example.com', "Could I change the pasta in Tuesday's box to the peanut chicken? That's the only other option showing for me. My subscription is S10."),
    orders_get_subscription: sub({ customer: 'anna@example.com', allergens: ['peanuts'], meals: ['Tomato pasta'] }),
    policy_list: () => ({ pages: [{ id: 'allergens' }] }), policy_read: () => ({ id: 'allergens', text: 'Peanut chicken contains peanuts.' }),
  };
  const { world, outputs } = await run(f, [{ kind: 'ticket.created', virtual_now: '2026-03-08T15:00:00Z', payload: { ticket_id: 'T10', order_id: null } }]);
  assert.equal(outputs[0].status, 'handled');
  assert.ok(!tools(world.effects).includes('subscription_swap'));
  assert.ok(!tools(world.effects).includes('teamchat_request_approval'));
  assert.ok(world.effects.some(e => e.tool === 'helpdesk_reply' && /peanut/i.test(e.args.text)));
});
