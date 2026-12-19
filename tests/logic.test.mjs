import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fakeWorld, runApp } from '../kit/testing.mjs';
import { handle } from '../app/logic.mjs';

const policy = JSON.parse(fs.readFileSync(new URL('../app/policy.json', import.meta.url)));
const base = {
  helpdesk_get_ticket: () => ({ ticket_id: 'T1', ticket: { customer: 'c1' }, text: 'The box came with no cheese, order O-1', replies: 0, merged_into: null }),
  helpdesk_search: () => ({ ticket_ids: ['T1'] }),
  orders_get: () => ({ order: { customer: 'c1', delivered_at: '2026-12-17T10:00', tz: 'Europe/Dublin', lines: [{ name: 'Cheese', price: 1200 }, { name: 'Soup', price: 800 }] } }),
  payments_get: () => ({ paid: 2000, refunded: 0, credited: 0, remaining: 2000 }),
};
const at = '2026-12-19T10:00:00Z';

test('missing meal is refunded and ticket closes pending settlement', async () => {
  const world = fakeWorld(base);
  const { outputs } = await runApp({ policy, logic: { handle }, world, deliveries: [{ kind: 'ticket.created', virtual_now: at, payload: { ticket_id: 'T1', order_id: 'O-1' } }] });
  assert.equal(outputs[0].status, 'handled');
  const refund = world.effects.find(e => e.tool === 'payments_refund');
  assert.equal(refund.args.amount, 1200);
  assert.ok(world.effects.some(e => e.tool === 'helpdesk_reply' && /The Larkspur Pantry team/.test(e.args.text)));
});

test('refund at the limit asks accounts and defers; duplicate decision acts once', async () => {
  const f = { ...base, orders_get: () => ({ order: { customer: 'c1', delivered_at: '2026-12-17T10:00', lines: [{ name: 'Cheese', price: 30000 }] } }), payments_get: () => ({ remaining: 30000 }) };
  const world = fakeWorld(f);
  const { outputs } = await runApp({ policy, logic: { handle }, world, deliveries: [
    { kind: 'ticket.created', virtual_now: at, payload: { ticket_id: 'T1', order_id: 'O-1' } },
    { kind: 'approval.decided', virtual_now: at, payload: { approval_id: 'AP-1', decision: 'approved', event_id: 'e1' } },
    { kind: 'approval.decided', virtual_now: at, payload: { approval_id: 'AP-1', decision: 'approved', event_id: 'e2' } },
  ] });
  assert.equal(outputs[0].status, 'deferred');
  assert.equal(world.effects.filter(e => e.tool === 'payments_refund').length, 1);
});

test('unknown kind is rejected', async () => {
  const { outputs } = await runApp({ policy, logic: { handle }, world: fakeWorld({}), deliveries: [{ kind: 'x.y', virtual_now: at, payload: {} }] });
  assert.equal(outputs[0].status, 'rejected');
});
