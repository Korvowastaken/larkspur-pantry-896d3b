// Larkspur Pantry Box Desk. Deterministic rules; ctx.read only reads customer text.
import { route, requestApproval, onApprovalDecided, isApproved } from '../kit/flow.mjs';

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DAY3 = { tue: 'tuesday', thu: 'thursday', sat: 'saturday', tuesday: 'tuesday', thursday: 'thursday', saturday: 'saturday' };
const CARE = 'customer-care', KITCHEN = 'kitchen';

// ---------- date helpers (date-only values are UTC midnights) ----------
const utc = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
const addD = (d, n) => new Date(d.getTime() + n * 86400000);
const iso = d => d.toISOString().slice(0, 10);
const wd = d => DAYS[d.getUTCDay()];
function isoWeek(d) {
  const t = addD(d, 3 - ((d.getUTCDay() + 6) % 7));
  const y = t.getUTCFullYear();
  const w = 1 + Math.floor((t - utc(y, 1, 1)) / 604800000);
  return `${y}-W${String(w).padStart(2, '0')}`;
}
function weekMonday(label) {
  const [y, w] = label.split('-W').map(Number);
  const j4 = utc(y, 1, 4);
  return addD(j4, -((j4.getUTCDay() + 6) % 7) + (w - 1) * 7);
}
function localParts(ctx, instant, tz) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(instant)).map(x => [x.type, x.value]));
  return { date: utc(+p.year, +p.month, +p.day), minutes: +p.hour * 60 + +p.minute };
}
const hm = s => { const [h, m] = String(s).split(':').map(Number); return h * 60 + (m || 0); };

/** Next delivery date for a delivery day whose packing list is still open at local `now`. */
function nextDelivery(ctx, dayName, now) {
  const P = ctx.policy.parameters, tz = P.packing_timezone;
  const key = DAY3[String(dayName || '').toLowerCase()];
  if (!key) return null;
  const loc = localParts(ctx, now, tz);
  let d = loc.date;
  while (wd(d) !== key) d = addD(d, 1);
  const cutDay = String(P[`${key}_delivery_cutoff_day`]).toLowerCase(), cutTime = hm(P[`${key}_delivery_cutoff_time`]);
  const closedFor = del => {
    let c = addD(del, -1);
    while (wd(c) !== cutDay) c = addD(c, -1);
    const diff = (loc.date - c) / 86400000;
    return diff > 0 || (diff === 0 && loc.minutes >= cutTime); // cutoff instant is closed
  };
  const late = closedFor(d);
  if (late) d = addD(d, 7 * P.late_change_offset);
  return { date: d, day: key, late, week: isoWeek(d) };
}

// ---------- small helpers ----------
const sign = () => 'The Larkspur Pantry team';
const norm = s => String(s || '').toLowerCase();
const rec = r => r?.order || r?.subscription || r?.ticket || r;

async function say(ctx, ticket, stage, body) {
  const signoff = ctx.policy.parameters.customer_reply_signoff || sign();
  return ctx.effect('helpdesk_reply', { ticket_id: ticket, text: `${body}\n\n${signoff}` }, { key: `reply:${ticket}:${stage}` });
}
const status = (ctx, ticket, st, stage) => ctx.effect('helpdesk_set_status', { ticket_id: ticket, status: st }, { key: `status:${ticket}:${stage}:${st}` });
async function post(ctx, channel, ticket, stage, text) {
  try { await ctx.effect('teamchat_post', { channel, text }, { key: `post:${ticket}:${stage}:${channel}` }); } catch (e) { ctx.log('post.failed', { channel }); }
}
async function ask(ctx, ticket, stage, q, rules) {
  await say(ctx, ticket, stage, q);
  await status(ctx, ticket, 'pending', stage);
  return { status: 'handled', summary: `Asked the customer: ${q.slice(0, 60)} (${rules})` };
}
async function handoff(ctx, ticket, stage, why, rules, customerText, order) {
  await post(ctx, CARE, ticket, stage, `Ticket ${ticket}${order ? ` order ${order}` : ''}: ${why} [${rules}]`);
  await say(ctx, ticket, stage, customerText || 'Thank you for getting in touch. I have passed this to a member of our team who will look into it and come back to you.');
  await status(ctx, ticket, 'open', stage);
  return { status: 'handled', summary: `Handed to a person: ${why} (${rules})` };
}
async function close(ctx, ticket, stage, body, note, rules) {
  await say(ctx, ticket, stage, body);
  await post(ctx, CARE, ticket, `${stage}:note`, `Ticket ${ticket} solved: ${note} [${rules}]`);
  await status(ctx, ticket, 'solved', stage);
  return { status: 'handled', summary: `${note} (${rules})` };
}
const cents = (ctx, x) => ctx.money.fromWorld(x ?? 0);
const eur = (ctx, c) => ctx.money.fmt(c);

// ---------- understanding text ----------
const SAFETY = /allergic reaction|had a reaction|\bill\b|\bsick\b|vomit|food poison|poisoned|hospital|injur|contaminat|glass|mou?ld|insect|\bbug|hair in|solicitor|lawyer|\bsue\b|legal|fraud|chargeback|dispute|stomach|diarrh|rash|swollen/i;
function keywordIntent(text) {
  const t = norm(text);
  if (/cancel/.test(t)) return 'cancel';
  if (/\bpause|put .*on hold|hold (my|the) (sub|box|deliver)|take a break/.test(t)) return 'pause';
  if (/\bskip/.test(t)) return 'skip';
  if (/(change|update|new|different).{0,20}address|address.{0,20}(change|wrong|update)|deliver(ed)? (it )?to\b.*instead|moved? (house|to)/.test(t)) return 'address';
  if (/\bswap|replace .* with|switch .{0,20}(meal|dish)|instead of/.test(t)) return 'swap';
  if (/spoil|rotten|\boff\b|gone off|went bad|smell|slimy|mould|mold/.test(t)) return 'spoiled';
  if (/damag|broken|crushed|leak|smashed|burst|split open/.test(t)) return 'damaged';
  if (/missing|no \w+|didn'?t (get|receive|come)|without|not in the box|left out|forgot|never (got|arrived)/.test(t)) return 'missing';
  return null;
}
async function intentOf(ctx, text) {
  const k = keywordIntent(text);
  if (k) return k;
  const r = await ctx.read({ text, schema: { type: 'object', properties: { intent: { enum: ['skip', 'pause', 'cancel', 'address', 'swap', 'missing', 'damaged', 'spoiled', 'other'] } } }, instructions: 'What does the customer want? Choose the intent.' });
  return r?.intent && r.intent !== 'other' && r.intent !== 'unknown' ? r.intent : null;
}

// ---------- ticket.created ----------
async function ticketCreated(delivery, ctx) {
  const id = delivery.payload?.ticket_id || delivery.payload?.ticket?.id;
  if (!id) return { status: 'rejected', summary: 'ticket.created without ticket_id' };
  return ctx.lock(`ticket:${id}`, () => processTicket(delivery, ctx, id));
}

async function processTicket(delivery, ctx, id) {
  const P = ctx.policy.parameters;
  const tr = await ctx.call('helpdesk_get_ticket', { ticket_id: id });
  const t = rec(tr) || {};
  if (tr.merged_into || t.merged_into) return { status: 'handled', summary: `Ticket ${id} already merged into ${tr.merged_into || t.merged_into}; no reply (R2)` };
  const text = String(tr.text || t.text || '');
  const customer = t.customer ?? t.customer_id ?? tr.customer ?? tr.customer_id ?? null;
  let orderId = delivery.payload?.order_id || t.order_id || tr.order_id || null;
  if (!orderId) { const m = text.match(/\b[A-Z]{1,3}-\d{2,}\b/); if (m && !/^SUB/i.test(m[0])) orderId = m[0]; }
  const done = ctx.state.get(`done:${id}`);
  if (done) return { status: 'handled', summary: `Ticket ${id} already processed (${done})` };

  if (SAFETY.test(text)) {
    await post(ctx, KITCHEN, id, 'safety', `Safety/legal concern on ticket ${id}${orderId ? ` order ${orderId}` : ''} customer ${customer}: needs kitchen and care review [R22]`);
    return handoff(ctx, id, 'safety', 'safety/health/legal concern, no automatic action or compensation', 'R22', 'I am so sorry to hear this. I have passed your message to our customer care and kitchen teams right away and someone will be in touch personally.', orderId);
  }
  const intent = await intentOf(ctx, text);
  if (!intent) {
    return ask(ctx, id, 'clarify', 'Thanks for your message! Could you tell us a little more about what you would like us to do (for example skip, pause, change your address, swap a meal, or an issue with a box)?', 'R22');
  }

  // order (verified)
  let order = null;
  if (orderId) { try { order = rec(await ctx.call('orders_get', { order_id: orderId })); } catch (e) { order = null; } }
  if (!order && customer) {
    try {
      const s = await ctx.call('orders_search', { customer });
      const ids = s.order_ids || [];
      if (ids.length === 1) { orderId = ids[0]; order = rec(await ctx.call('orders_get', { order_id: orderId })); }
    } catch (e) { /* fall through */ }
  }
  if (order) ctx.log('record.shape', { tool: 'orders_get', keys: Object.keys(order) });
  const ocust = order?.customer ?? order?.customer_id;
  if (order && customer && ocust && ocust !== customer) {
    return handoff(ctx, id, 'owner', `order ${orderId} does not belong to ticket customer`, 'R1', null, orderId);
  }

  const isComplaint = ['missing', 'damaged', 'spoiled'].includes(intent);
  if (isComplaint) {
    if (!order) return ask(ctx, id, 'noorder', 'Sorry about that! Could you tell us your order number so we can look into it?', 'R1');
    const dup = await findDuplicate(ctx, id, orderId, customer, intent);
    if (dup) {
      await ctx.effect('helpdesk_merge', { ticket_id: id, into_ticket_id: dup }, { key: `merge:${id}:${dup}` });
      ctx.state.set(`done:${id}`, 'merged');
      return { status: 'handled', summary: `Merged ${id} into ${dup}, processed once on the original, no reply (R2, R3)` };
    }
    ctx.state.set(`case:${id}`, { intent, order: orderId, customer });
    return complaint(delivery, ctx, { id, text, customer, orderId, order, intent });
  }
  ctx.state.set(`case:${id}`, { intent, order: orderId, customer });
  return change(delivery, ctx, { id, text, customer, orderId, order, intent, ticket: t });
}

async function findDuplicate(ctx, id, orderId, customer, intent) {
  let ids = [];
  try { ids = (await ctx.call('helpdesk_search', { query: orderId })).ticket_ids || []; } catch (e) { return null; }
  const cands = [];
  for (const o of ids) {
    if (o === id) continue;
    const c = ctx.state.get(`case:${o}`);
    if (c && c.order === orderId && c.intent === intent && (!c.customer || !customer || c.customer === customer)) cands.push(o);
  }
  return cands.length === 1 ? cands[0] : null; // ambiguous: keep distinct
}

// ---------- complaints (R13-R18) ----------
async function complaint(delivery, ctx, c) {
  const { id, text, customer, orderId, order, intent } = c;
  const P = ctx.policy.parameters;
  // window (R13): delivered day = day 0
  const delivered = order.delivered_at || order.delivered_on || order.delivered;
  if (!delivered) return handoff(ctx, id, 'nodelivery', 'delivery time unknown', 'R13', null, orderId);
  const tz = order.tz || P.packing_timezone;
  const dd = String(delivered).slice(0, 10).split('-').map(Number);
  const days = (localParts(ctx, ctx.now, tz).date - utc(dd[0], dd[1], dd[2])) / 86400000;
  if (days > P.complaint_window) {
    return handoff(ctx, id, 'late', `reported ${days} days after delivery (window ${P.complaint_window}); no compensation`, 'R13', 'Thank you for letting us know, and I am sorry about the trouble. As this is outside our reporting window I have asked our customer care team to review it and they will come back to you.', orderId);
  }
  if (order.final_sale || order.gift_card || order.special) return handoff(ctx, id, 'special', 'special order flag, accounts must review', 'R16', null, orderId);

  if (intent === 'spoiled' && !/photo|picture|image|attach|pic\b|screenshot/i.test(text) && !(rec(await ctx.call('helpdesk_get_ticket', { ticket_id: id })).attachments || []).length) {
    return ask(ctx, id, 'photo', 'I am sorry your meal was not right. Could you send us a photo of the affected item so we can sort out your store credit?', 'R15');
  }

  // which items
  const lines = ctx.items.of(order);
  const tl = norm(text);
  let hits = lines.filter(l => { const n = norm(ctx.items.name(l)); return n && (tl.includes(n) || n.split(/\W+/).filter(w => w.length > 3).some(w => tl.includes(w))); });
  if (!hits.length) {
    const r = await ctx.read({ text, schema: { type: 'object', properties: { items: { type: 'array', items: { type: 'string' } } } }, instructions: 'List the meals or items the customer says are missing, damaged or spoiled.' });
    const names = (r?.items || []).map(norm);
    hits = lines.filter(l => names.some(n => norm(ctx.items.name(l)).includes(n) || n.includes(norm(ctx.items.name(l)))));
  }
  if (!hits.length && lines.length === 1) hits = [lines[0]];
  if (!hits.length) return ask(ctx, id, 'which', 'Sorry about that! Which meal or item was affected?', 'R14');
  let amount = 0, priceKnown = true;
  for (const l of hits) { const p = ctx.items.price(l); if (p == null) priceKnown = false; else amount += cents(ctx, p) * (ctx.items.qty(l) || 1); }
  if (!priceKnown || amount <= 0) return handoff(ctx, id, 'noprice', 'item price unclear', 'R16', null, orderId);

  const pay = rec(await ctx.call('payments_get', { order_id: orderId }));
  const remaining = cents(ctx, pay.remaining ?? pay.remaining_amount ?? 0);
  if (amount > remaining) return handoff(ctx, id, 'balance', `amount ${eur(ctx, amount)} exceeds remaining ${eur(ctx, remaining)}`, 'R16', null, orderId);

  const names = hits.map(l => ctx.items.name(l)).join(', ');
  const type = intent === 'spoiled' ? 'credit' : 'refund';
  const office = String(customer || '').startsWith(P.office_customer_prefix);
  const needs = [];
  if (type === 'credit') { needs.push('review'); if (office) needs.push('office'); }
  else { if (office) needs.push('office'); if (amount >= P.refund_approval_limit) needs.push('accounts'); }
  const op = { type, ticket: id, order: orderId, amount, reason: `${intent}: ${names}`, items: names, customer, needs, ids: {}, rules: type === 'credit' ? 'R11, R13, R15, R16, R18' : 'R13, R14, R16, R17' };
  return startOp(ctx, op, `${type}:${orderId}:${hits.map(l => norm(ctx.items.name(l))).sort().join('|')}`);
}

// ---------- subscription / address changes (R4-R12) ----------
async function change(delivery, ctx, c) {
  const { id, text, customer, orderId, order, intent, ticket } = c;
  const P = ctx.policy.parameters;
  let subId = ticket.subscription_id || ticket.subscription || order?.subscription_id || order?.subscription;
  if (!subId) { const m = text.match(/\bsub[-_]?\w+/i); if (m) subId = m[0]; }
  if (intent === 'address') return addressChange(ctx, c);
  if (!subId) return ask(ctx, id, 'nosub', 'Happy to help! Could you share your subscription number so we can find the right one?', 'R1');
  let sub;
  try { sub = rec(await ctx.call('orders_get_subscription', { subscription_id: subId })); } catch (e) { return ask(ctx, id, 'nosub', 'We could not find that subscription. Could you double-check the subscription number?', 'R1'); }
  const sc = sub.customer ?? sub.customer_id;
  if (sc && customer && sc !== customer) return handoff(ctx, id, 'owner', `subscription ${subId} not owned by ticket customer`, 'R1', null, orderId);
  const st = norm(sub.status);
  if (/cancel/.test(st) && intent !== 'cancel') return close(ctx, id, 'inactive', 'Your subscription is already cancelled, so there is nothing to change. We would be happy to help you restart any time.', `subscription ${subId} already cancelled, no action`, 'R1');
  if (intent === 'cancel' && /cancel/.test(st)) return close(ctx, id, 'inactive', 'Your subscription is already cancelled, so there is nothing more to do.', `subscription ${subId} already cancelled`, 'R8');

  const office = String(customer || '').startsWith(P.office_customer_prefix);
  const needs = [office ? 'office' : 'review'];
  const dayName = sub.delivery_day || sub.day;
  const nd = intent === 'cancel' ? null : nextDelivery(ctx, dayName, ctx.now);
  if (intent !== 'cancel' && !nd) return handoff(ctx, id, 'day', `unsupported delivery day ${dayName}`, 'R4', null, orderId);
  const base = { ticket: id, order: orderId, sub: subId, customer, needs, ids: {}, day: nd?.day, date: nd && iso(nd.date), week: nd?.week, late: nd?.late };

  if (intent === 'skip') return startOp(ctx, { ...base, type: 'skip', rules: 'R4, R5, R6, R11, R12' }, `skip:${subId}:${nd.week}`);
  if (intent === 'cancel') return startOp(ctx, { ...base, type: 'cancel', rules: 'R8, R11, R12' }, `cancel:${subId}`);
  if (intent === 'pause') {
    let until = (text.match(/\b(\d{4}-W\d{2})\b/i) || [])[1];
    if (!until) { const r = await ctx.read({ text, schema: { type: 'object', properties: { until_week: { type: 'string' } } }, instructions: 'The ISO week (YYYY-Www) the customer wants the pause to last until, or null if not stated.' }); until = (r?.until_week || '').match(/^\d{4}-W\d{2}$/i)?.[0]; }
    if (!until) return ask(ctx, id, 'until', 'Happy to pause your box! Until which week would you like it to restart?', 'R7');
    until = until.toUpperCase();
    const weeks = [];
    for (let d = nd.date; weekMonday(isoWeek(d)) < weekMonday(until); d = addD(d, 7)) weeks.push(iso(d));
    return startOp(ctx, { ...base, type: 'pause', until, deliveries: weeks, rules: 'R4, R5, R7, R11, R12' }, `pause:${subId}:${until}`);
  }
  if (intent === 'swap') {
    const r = await ctx.read({ text, schema: { type: 'object', properties: { meal: { type: 'string' } } }, instructions: 'The meal the customer wants to receive instead (the new meal), or null.' });
    const meal = r?.meal;
    if (!meal) return ask(ctx, id, 'meal', 'Happy to swap a meal! Which meal would you like instead?', 'R10');
    const allergens = (sub.allergens || []).map(a => norm(typeof a === 'string' ? a : a.name));
    const ml = norm(meal);
    if (allergens.some(a => a && ml.includes(a.replace(/s$/, '')))) return close(ctx, id, 'allergen', `I am sorry, we cannot swap to ${meal} because it contains an allergen declared on your subscription. We are happy to look at another option with you.`, `swap to ${meal} refused: declared allergen`, 'R10');
    const known = ctx.items.of({ meals: sub.available_meals || sub.menu || [] }).find(m => norm(ctx.items.name(m)) === ml);
    const ma = known && (known.allergens || known.contains);
    if (!ma) return handoff(ctx, id, 'kitchen', `allergens of ${meal} cannot be established; kitchen review needed`, 'R10', null, orderId);
    if (ma.map(norm).some(a => allergens.includes(a))) return close(ctx, id, 'allergen', `I am sorry, ${meal} contains an allergen declared on your subscription, so we cannot swap to it.`, `swap to ${meal} refused: declared allergen`, 'R10');
    if (nd.late) return handoff(ctx, id, 'late', `late swap to ${meal} for ${nd.week}: tool targets next box only, kitchen review`, 'R4, R5, R10', `Thanks! The packing list for this week has closed, so your swap would apply to the delivery on ${iso(nd.date)}. Our team will confirm it with the kitchen.`, orderId);
    return startOp(ctx, { ...base, type: 'swap', meal, rules: 'R4, R5, R10, R11, R12' }, `swap:${subId}:${ml}`);
  }
  return null;
}

async function addressChange(ctx, c) {
  const { id, text, customer, orderId, order } = c;
  const P = ctx.policy.parameters;
  if (!order) return ask(ctx, id, 'noorder', 'Happy to help! Could you share your order number?', 'R9');
  let address = null;
  const r = await ctx.read({ text, schema: { type: 'object', properties: { address: { type: 'string' } } }, instructions: 'The complete new delivery address, or null.' });
  address = r?.address || (text.match(/address[^:]*:\s*(.+)/i) || [])[1] || null;
  if (!address) return ask(ctx, id, 'addr', 'Happy to update that! What is the full new delivery address?', 'R9');
  const dayName = order.delivery_day || (order.delivered_at ? wd(utc(...String(order.delivered_at).slice(0, 10).split('-').map(Number))) : null);
  const nd = dayName ? nextDelivery(ctx, dayName, ctx.now) : null;
  if (nd?.late) return handoff(ctx, id, 'late', `late address change to "${address}" for order ${orderId}; following delivery needs a verified order`, 'R4, R5, R9', `Thanks! The packing list for this week has closed, so the new address cannot apply to it. Our team will confirm the change for the delivery on ${iso(nd.date)}.`, orderId);
  const office = String(customer || '').startsWith(P.office_customer_prefix);
  return startOp(ctx, { type: 'address', ticket: id, order: orderId, address, customer, needs: office ? ['office'] : [], ids: {}, date: nd && iso(nd.date), rules: 'R4, R5, R9, R12' }, `address:${orderId}:${norm(address)}`);
}

// ---------- operations and approvals (R19) ----------
const CHANNEL = ctx => ({ office: ctx.policy.parameters.office_approval_channel, accounts: ctx.policy.parameters.accounts_approval_channel, review: CARE });

async function startOp(ctx, op, opKey) {
  op.key = opKey;
  const existing = ctx.state.get(`op:${op.ticket}`);
  if (existing && existing.key === opKey) op = existing; // re-sent ticket
  ctx.state.set(`op:${op.ticket}`, op);
  const money = op.type === 'refund' || op.type === 'credit';
  const amountCents = money ? op.amount : ctx.policy.parameters.nonfinancial_approval_amount;
  for (const kind of op.needs) {
    if (op.ids[kind]) continue;
    const ch = CHANNEL(ctx)[kind];
    const { approvalId } = await requestApproval(ctx, {
      tool: 'teamchat_request_approval',
      args: { channel: String(ch).replace(/^#/, ''), subject: op.ticket, amount: ctx.money.toWorld(amountCents), reason: `${op.type} ${op.reason || op.sub || op.order} (${kind})` },
      key: `approval:${op.ticket}:${opKey}:${kind}`, subject: op.ticket, operation: op.type, amountCents, meta: { ticket: op.ticket, kind },
    });
    op.ids[kind] = approvalId;
    op.state = op.state || {};
  }
  ctx.state.set(`op:${op.ticket}`, op);
  if (op.needs.some(k => !(op.decisions || {})[k])) {
    await say(ctx, op.ticket, 'pending', `Thanks for getting in touch! Your request is with our team for approval and we will confirm the outcome as soon as we can.`);
    await status(ctx, op.ticket, 'pending', 'approval');
    return { status: 'deferred', summary: `Waiting for approval (${op.needs.join(', ')}) for ${op.type} (${op.rules}, R19)` };
  }
  return execute(ctx, op);
}

async function approvalDecided(delivery, ctx) {
  const p = delivery.payload || {};
  const approvalId = p.approval_id;
  if (!approvalId) return { status: 'rejected', summary: 'approval.decided without approval_id' };
  return onApprovalDecided(ctx, { approvalId, decision: p.decision, eventId: p.event_id }, {
    approved: info => settle(ctx, info, true),
    denied: info => settle(ctx, info, false),
  });
}

async function settle(ctx, info, ok) {
  const ticket = info.meta.ticket, kind = info.meta.kind;
  return ctx.lock(`ticket:${ticket}`, async () => {
    const op = ctx.state.get(`op:${ticket}`);
    if (!op) return { status: 'handled', summary: `Approval ${info.approvalId} matches no recorded operation; sent to accounts (R19)` };
    op.decisions = op.decisions || {};
    if (!op.decisions[kind]) op.decisions[kind] = ok ? 'approved' : 'rejected';
    ctx.state.set(`op:${ticket}`, op);
    if (Object.values(op.decisions).includes('rejected')) {
      return handoff(ctx, ticket, 'rejected', `${op.type} rejected by approver; operation suppressed`, `${op.rules}, R19`, 'Thank you for your patience. Unfortunately we are not able to go ahead with this request. A member of our team will follow up with you about the alternatives.', op.order);
    }
    if (op.needs.some(k => op.decisions[k] !== 'approved')) return { status: 'deferred', summary: `Approval ${kind} recorded, waiting for the others (R19)` };
    // verify with the system before acting
    try {
      const a = rec(await ctx.call('teamchat_get_approval', { approval_id: info.approvalId }));
      const s = norm(a?.status || a?.decision);
      if (s && s !== 'approved') return { status: 'deferred', summary: `Approval ${info.approvalId} not verified as approved (R19)` };
    } catch (e) { /* unverifiable read: rely on recorded decision */ }
    return execute(ctx, op);
  });
}

async function execute(ctx, op) {
  const t = op.ticket;
  const ap = op.ids.accounts || op.ids.review || op.ids.office;
  const aOpts = ap ? { approvalId: ap } : {};
  const once = (tool, args, key) => ctx.effect(tool, args, { key, ...aOpts });
  const note = (n) => `${n} [${op.rules}]`;
  if (op.type === 'skip') {
    await once('subscription_skip', { subscription_id: op.sub, week: op.week }, `skip:${op.sub}:${op.week}`);
    recordChange(ctx, { id: `skip:${op.sub}:${op.week}`, kind: 'skip', date: op.date, day: op.day });
    const w = op.late ? ' (the packing list for this week had closed, so it applies to the following delivery)' : '';
    return finish(ctx, op, `Your box for the ${op.day} delivery on ${op.date} (${op.week}) is skipped${w}.`, `skip ${op.sub} ${op.week} on ${op.date}`);
  }
  if (op.type === 'pause') {
    await once('subscription_pause', { subscription_id: op.sub, until_week: op.until }, `pause:${op.sub}:${op.until}`);
    for (const d of op.deliveries) recordChange(ctx, { id: `pause:${op.sub}:${d}`, kind: 'pause', date: d, day: op.day });
    return finish(ctx, op, `Your subscription is paused until ${op.until}. Deliveries affected: ${op.deliveries.join(', ') || 'none'}.`, `pause ${op.sub} until ${op.until}`);
  }
  if (op.type === 'cancel') {
    await once('subscription_cancel', { subscription_id: op.sub }, `cancel:${op.sub}`);
    return finish(ctx, op, 'Your subscription is cancelled. We are sorry to see you go and you are always welcome back.', `cancel ${op.sub}`);
  }
  if (op.type === 'swap') {
    await once('subscription_swap', { subscription_id: op.sub, meal: op.meal }, `swap:${op.sub}:${norm(op.meal)}`);
    recordChange(ctx, { id: `swap:${op.sub}:${op.date}`, kind: 'swap', date: op.date, day: op.day });
    return finish(ctx, op, `Your meal is swapped to ${op.meal} in your next box.`, `swap ${op.sub} to ${op.meal}`);
  }
  if (op.type === 'address') {
    await once('orders_update_address', { order_id: op.order, address: op.address }, `address:${op.order}:${norm(op.address)}`);
    return finish(ctx, op, `Your delivery address is updated to ${op.address}.`, `address ${op.order}`);
  }
  // money: recheck balance right before paying
  const pay = rec(await ctx.call('payments_get', { order_id: op.order }));
  const remaining = cents(ctx, pay.remaining ?? pay.remaining_amount ?? 0);
  const refKey = `${op.type}:${op.order}:${op.key.split(':').slice(2).join(':')}`;
  const already = ctx.state.get(`paid:${refKey}`);
  if (!already && op.amount > remaining) return handoff(ctx, t, 'balance', `amount ${eur(ctx, op.amount)} exceeds remaining ${eur(ctx, remaining)}`, 'R16', null, op.order);
  const tool = op.type === 'refund' ? 'payments_refund' : 'payments_issue_credit';
  const res = await once(tool, { order_id: op.order, amount: ctx.money.toWorld(op.amount), reason: op.reason }, refKey);
  ctx.state.set(`paid:${refKey}`, true);
  const rid = res?.refund_id || res?.id;
  if (op.type === 'credit') {
    return finish(ctx, op, `I have added ${eur(ctx, op.amount)} of store credit to your account for ${op.items}. We are sorry about that.`, `store credit ${eur(ctx, op.amount)} on ${op.order} for ${op.items}`);
  }
  const settled = /settled|completed/i.test(String(res?.status || ''));
  if (settled) return finish(ctx, op, `Your refund of ${eur(ctx, op.amount)} for ${op.items} has been settled to your card. Sorry about that!`, `refund ${eur(ctx, op.amount)} settled on ${op.order} for ${op.items}`);
  const link = { ticket: t, order: op.order, amount: op.amount, items: op.items, rules: op.rules };
  ctx.state.set(`refundorder:${op.order}`, link);
  if (rid) ctx.state.set(`refund:${rid}`, link);
  await say(ctx, t, 'initiated', `I am sorry about that. We have started a refund of ${eur(ctx, op.amount)} for ${op.items} to your original card; it can take a few days to settle and we will confirm when it does.`);
  await post(ctx, CARE, t, 'refund', `Ticket ${t}: refund ${eur(ctx, op.amount)} initiated on ${op.order} for ${op.items} [${op.rules}]`);
  await status(ctx, t, 'pending', 'refund');
  return { status: 'handled', summary: `Refund ${eur(ctx, op.amount)} initiated for ${op.items}, awaiting settlement (${op.rules}, R20)` };
}

async function finish(ctx, op, body, what) {
  ctx.state.set(`done:${op.ticket}`, op.type);
  return close(ctx, op.ticket, 'final', body, what, op.rules);
}
function recordChange(ctx, ch) {
  const list = ctx.state.get('changes') || [];
  if (!list.some(x => x.id === ch.id)) { list.push(ch); ctx.state.set('changes', list); }
}

// ---------- refund.settled (R20) ----------
async function refundSettled(delivery, ctx) {
  const p = delivery.payload || {};
  const rid = p.refund_id || p.id;
  const oid = p.order_id || p.order;
  const link = (rid && ctx.state.get(`refund:${rid}`)) || (oid && ctx.state.get(`refundorder:${oid}`));
  if (!link) {
    await post(ctx, ctx.policy.parameters.accounts_approval_channel.replace(/^#/, ''), `settle:${rid || oid}`, 'unmatched', `Unmatched refund.settled ${rid || ''} ${oid || ''} [R20]`);
    return { status: 'handled', summary: 'Unmatched refund settlement referred to accounts (R20)' };
  }
  if (ctx.state.get(`settled:${link.ticket}:${link.order}`)) return { status: 'handled', summary: 'Settlement already recorded (R20)' };
  try { await ctx.call('payments_get', { order_id: link.order }); } catch (e) { return { status: 'deferred', summary: 'Could not reconcile payments yet (R20)' }; }
  ctx.state.set(`settled:${link.ticket}:${link.order}`, true);
  return close(ctx, link.ticket, 'settled', `Good news: your refund of ${eur(ctx, link.amount)} for ${link.items} has settled to your card.`, `refund ${eur(ctx, link.amount)} settled on ${link.order} for ${link.items}`, `${link.rules}, R20`);
}

// ---------- schedule.packing_report (R21) ----------
async function packingReport(delivery, ctx) {
  const P = ctx.policy.parameters;
  let week = delivery.payload?.week;
  if (!week) {
    const loc = localParts(ctx, ctx.now, P.packing_timezone).date;
    week = isoWeek(addD(loc, -7 * (P.packing_report_lookback || 1)));
  }
  if (!/^\d{4}-W\d{2}$/.test(week)) return { status: 'rejected', summary: `bad week ${week}` };
  const start = weekMonday(week), end = addD(start, 6);
  const rows = (ctx.state.get('changes') || []).filter(c => { const [y, m, d] = c.date.split('-').map(Number); const x = utc(y, m, d); return x >= start && x <= end; });
  const by = {};
  for (const r of rows) { by[r.day] = by[r.day] || { skip: 0, pause: 0, swap: 0 }; by[r.day][r.kind]++; }
  const summary = `Packing report ${week}: ` + (Object.keys(by).length ? Object.entries(by).map(([d, v]) => `${d}: skips ${v.skip}, pauses ${v.pause}, swaps ${v.swap}`).join('; ') : 'no changes') + ' (R21)';
  await ctx.effect('kitchen_file_packing_report', { week, summary }, { key: `packing:${week}` });
  return { status: 'handled', summary: `Filed ${summary}` };
}

export const handle = route({
  'ticket.created': ticketCreated,
  'approval.decided': approvalDecided,
  'refund.settled': refundSettled,
  'schedule.*': (d, ctx) => d.kind === 'schedule.packing_report' || d.payload?.job === 'packing_report' ? packingReport(d, ctx) : Promise.resolve({ status: 'handled', summary: `No batch work for ${d.kind}` }),
}, { 'ticket.new': 'ticket.created', 'approval.resolved': 'approval.decided' });
