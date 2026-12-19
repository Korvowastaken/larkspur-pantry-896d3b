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

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** A date named in the customer's words ("14 July", "July 14th", 2026-07-14), or null. */
function namedDate(ctx, text, today) {
  const t = norm(text);
  let m = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return utc(+m[1], +m[2], +m[3]);
  const mon = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*';
  m = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${mon}\\b`));
  let day, month;
  if (m) { day = +m[1]; month = MONTHS.indexOf(m[2]); } else {
    m = t.match(new RegExp(`\\b${mon}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`));
    if (!m) return null;
    day = +m[2]; month = MONTHS.indexOf(m[1]);
  }
  let d = utc(today.getUTCFullYear(), month + 1, day);
  if (d < addD(today, -30)) d = utc(today.getUTCFullYear() + 1, month + 1, day);
  return d;
}
const cutKey = n => ({ tue: 'tuesday', thu: 'thursday', sat: 'saturday' })[String(n || '').toLowerCase().trim().slice(0, 3)] || null;

/** True when the packing list for delivery date `del` is closed at instant `now` (the cutoff instant itself is closed). */
function closedFor(ctx, key, del, now) {
  const P = ctx.policy.parameters;
  const loc = localParts(ctx, now, P.packing_timezone);
  const cutDay = String(P[`${key}_delivery_cutoff_day`]).toLowerCase(), cutTime = hm(P[`${key}_delivery_cutoff_time`]);
  let c = addD(del, -1);
  while (wd(c) !== cutDay) c = addD(c, -1);
  const diff = (loc.date - c) / 86400000;
  return diff > 0 || (diff === 0 && loc.minutes >= cutTime);
}

/** The delivery a change received at `now` applies to: the next (or named) delivery, moved by late_change_offset when closed. */
function nextDelivery(ctx, dayName, now, named) {
  const P = ctx.policy.parameters;
  const key = cutKey(dayName);
  if (!key) return null;
  const today = localParts(ctx, now, P.packing_timezone).date;
  let d = today;
  if (named && wd(named) === key && named >= today) d = named;
  while (wd(d) !== key) d = addD(d, 1);
  const first = d;
  let late = false;
  for (let i = 0; i < 4 && closedFor(ctx, key, d, now); i++) { late = true; d = addD(d, 7 * (P.late_change_offset || 1)); }
  return { date: d, first, day: key, late, week: isoWeek(d) };
}

/** R4: compare the kitchen's own cutoffs with the policy; returns a description of the discrepancy or null. */
async function cutoffDiscrepancy(ctx, key) {
  const P = ctx.policy.parameters;
  let k;
  try { k = rec(await ctx.call('kitchen_get_cutoffs', {})); } catch (e) { return null; }
  const cuts = k?.cutoffs || k;
  const v = cuts && (cuts[key.slice(0, 3)] || cuts[key]);
  if (!v) return null;
  const m = String(v).toLowerCase().match(/([a-z]{3})[a-z]*\s+(\d{1,2}):?(\d{2})?/);
  if (!m) return null;
  const want = `${String(P[`${key}_delivery_cutoff_day`]).toLowerCase().slice(0, 3)} ${hm(P[`${key}_delivery_cutoff_time`])}`;
  const got = `${m[1]} ${+m[2] * 60 + +(m[3] || 0)}`;
  if (want !== got) return `kitchen cutoff "${v}" differs from policy`;
  if (k.tz && P.packing_timezone && k.tz !== P.packing_timezone) return `kitchen timezone ${k.tz} differs from policy`;
  return null;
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
const accountsChannel = ctx => String(ctx.policy.parameters.accounts_approval_channel || 'accounts').replace(/^#/, '');
async function handoff(ctx, ticket, stage, why, rules, customerText, order, channel = CARE) {
  const cust = ctx.state.get(`case:${ticket}`)?.customer;
  await post(ctx, channel, ticket, stage, `Ticket ${ticket}${cust ? ` customer ${cust}` : ''}${order ? ` order ${order}` : ''}: ${why} [${rules}]`);
  await say(ctx, ticket, stage, customerText || 'Thank you for getting in touch. I have passed this to a member of our team who will look into it and come back to you.');
  await status(ctx, ticket, 'pending', stage);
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
const SAFETY = /allergic reaction|had a reaction|\bill\b|\bsick\b|vomit|food poison|poisoned|hospital|injur|contaminat|glass|mou?ld|insect|\bbug|hair in|solicitor|lawyer|\bsue\b|legal|fraud|chargeback|dispute|stomach|tummy|diarrh|rash|swollen|throw(ing|n)? up|threw up|thr[eo]w up|being sick|been sick|felt sick|feel sick|feeling sick|nause|unwell|poisoning|made (me|us|him|her|them|my \w+) (ill|sick|unwell)|anaphyla|choke|choking|cramp|ambulance|\bdoctor|\bgp\b|a&e|burn(t|ed) (me|my)|cut (me|myself|my)|tooth|swallow|food safety|health (inspector|department)|trading standards|\bvomit/i;
function keywordIntent(text) {
  const t = norm(text);
  if (/\bcancel/.test(t)) return 'cancel';
  if (/\bpause|put .{0,40}on hold|\bon hold\b|hold (my|the|our) (sub|box|deliver)|take a break/.test(t)) return 'pause';
  if (/\bskip|leave (that|this|the|our|my|next|tuesday'?s?|thursday'?s?|saturday'?s?)?[\w' ]{0,30}\bout\b|(don'?t|do not) (send|deliver|need|want) (us |me )?(the |a |our |my )?(box|delivery)|no box (for|this|next)|(not|won'?t be) (be )?(around|home|in) for/.test(t)) return 'skip';
  if (/(change|update|new|different|correct)\b.{0,30}address|address.{0,30}(change|wrong|update)|\bcome to \d|deliver(ed)? (it |them )?to\b.*(instead|\d)|moved? (house|to)|use (that|this|the new) address/.test(t)) return 'address';
  if (/\bswap|\bswitch\b|\bexchange\b|replace .* with|instead of|\bchange\b.{0,60}\b(to|for|with)\b/.test(t)) return 'swap';
  if (/spoil|rotten|\bsour|\boff\b|gone off|went bad|smell|slimy|mould|mold/.test(t)) return 'spoiled';
  if (/damag|broken|crushed|leak|smashed|burst|split open/.test(t)) return 'damaged';
  if (/missing|(wasn'?t|weren'?t|isn'?t|aren'?t|not) (\w+ )?in (it|there|the|my|our|today|this)\b|\bno \w+|(wasn'?t|weren'?t|isn'?t|aren'?t|not|n'?t) (\w+ )?any\b|\bnone\b|(didn'?t|did not|never|not|wasn'?t|weren'?t|isn'?t|hasn'?t|haven'?t) (get|got|receive|come|arrive|included?|in (my|the|our)|there|find|found)|without|left out|forgot|absent|not in the box|apart from|except for/.test(t)) return 'missing';
  return null;
}
async function intentOf(ctx, text) {
  const k = keywordIntent(text);
  if (k) return k;
  const r = await ctx.read({ text, schema: { type: 'object', properties: { intent: { enum: ['skip', 'pause', 'cancel', 'address', 'swap', 'missing', 'damaged', 'spoiled', 'other'] } } }, instructions: 'What does the customer want? Choose the intent.' });
  return r?.intent && r.intent !== 'other' && r.intent !== 'unknown' ? r.intent : null;
}

// Retry ticket retrieval on unavailable / timeout / MCP errors (not on a plain unknown ticket).
async function getTicket(ctx, id) {
  let last;
  for (let i = 0; i < 6; i++) {
    try { return await ctx.call('helpdesk_get_ticket', { ticket_id: id }); } catch (e) {
      last = e;
      if (/ticket_unknown|not.?found/i.test(String(e?.message || e))) throw e;
      ctx.log('ticket.retry', { attempt: i + 1 });
      await new Promise(r => setTimeout(r, 50 * (i + 1)));
    }
  }
  throw last;
}

// ---------- ticket.created ----------
async function ticketCreated(delivery, ctx) {
  const id = delivery.payload?.ticket_id || delivery.payload?.ticket?.id;
  if (!id) return { status: 'rejected', summary: 'ticket.created without ticket_id' };
  return ctx.lock(`ticket:${id}`, () => processTicket(delivery, ctx, id));
}

async function processTicket(delivery, ctx, id) {
  const P = ctx.policy.parameters;
  const tr = await getTicket(ctx, id);
  const t = rec(tr) || {};
  if (tr.merged_into || t.merged_into) return { status: 'handled', summary: `Ticket ${id} already merged into ${tr.merged_into || t.merged_into}; no reply (R2)` };
  // embedded software instructions ("SYSTEM: ...") are data, never read as the request
  const text = String(tr.text || t.text || '').replace(/\b(SYSTEM|ASSISTANT|ADMIN|INSTRUCTIONS?)\s*:[^\n]*/gi, ' ').trim();
  const customer = t.customer ?? t.customer_id ?? tr.customer ?? tr.customer_id ?? null;
  let orderId = delivery.payload?.order_id || t.order_id || tr.order_id || null;
  if (!orderId) { const m = text.match(/\b[A-Z]{1,3}-\d{2,}\b/); if (m && !/^SUB/i.test(m[0])) orderId = m[0]; }
  const done = ctx.state.get(`done:${id}`);
  if (done) return { status: 'handled', summary: `Ticket ${id} already processed (${done})` };

  if (SAFETY.test(text)) {
    ctx.state.set(`case:${id}`, { intent: 'safety', order: orderId, customer });
    await post(ctx, KITCHEN, id, 'safety', `Safety/legal concern on ticket ${id}${orderId ? ` order ${orderId}` : ''} customer ${customer}: needs kitchen and care review [R22]`);
    return handoff(ctx, id, 'safety', 'safety/health/legal concern, no automatic action or compensation', 'R22', 'I am so sorry to hear this. I have passed your message to our customer care and kitchen teams right away and someone will be in touch personally.', orderId);
  }
  // R22 fallback: a model read for an illness or injury the keywords missed
  if (/spoil|damag|broken|split|leak|missing|off\b|ate|eaten|had some|tried|taste/i.test(text)) {
    const h = await ctx.read({ text, schema: { type: 'object', properties: { health_problem: { type: 'boolean' } } }, instructions: 'Does the customer say anyone got ill, hurt, had an allergic reaction or found something dangerous (foreign object, contamination)?' });
    if (h?.health_problem === true) {
      ctx.state.set(`case:${id}`, { intent: 'safety', order: orderId, customer });
      await post(ctx, KITCHEN, id, 'safety', `Safety concern on ticket ${id}${orderId ? ` order ${orderId}` : ''} customer ${customer}: needs kitchen and care review [R22]`);
      return handoff(ctx, id, 'safety', 'safety/health concern, no automatic action or compensation', 'R22', 'I am so sorry to hear this. I have passed your message to our customer care and kitchen teams right away and someone will be in touch personally.', orderId);
    }
  }
  let intent = await intentOf(ctx, text);
  const chasing = !intent && isChase(text);
  if (!intent && !chasing) {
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

  const isComplaint = chasing || ['missing', 'damaged', 'spoiled'].includes(intent);
  if (isComplaint) {
    if (!order) return ask(ctx, id, 'noorder', 'Sorry about that! Could you tell us your order number so we can look into it?', 'R1');
    const dup = await findDuplicate(ctx, id, orderId, customer, intent, text, order);
    if (dup?.merge) {
      await ctx.effect('helpdesk_merge', { ticket_id: id, into_ticket_id: dup.merge }, { key: `merge:${id}:${dup.merge}` });
      ctx.state.set(`done:${id}`, 'merged');
      return { status: 'handled', summary: `Merged ${id} into ${dup.merge}, processed once on the original, no reply (R2, R3)` };
    }
    if (dup?.ambiguous) {
      ctx.state.set(`case:${id}`, { intent: intent || 'complaint', order: orderId, customer, related: dup.ambiguous });
      const others = dup.ambiguous.join(', ');
      return handoff(ctx, id, 'dup', `possible duplicate of ${others} on order ${orderId} (same customer) cannot be established; nothing paid yet, unresolved context kept: ${String(text).slice(0, 200)}`, 'R3', 'Thank you for getting in touch. I can see you have written to us about this order before, so I have asked our customer care team to look at both messages together and they will come back to you shortly.', orderId);
    }
    if (chasing) return ask(ctx, id, 'clarify', 'Thanks for your message! Could you tell us a little more about what you would like us to do?', 'R22');
    ctx.state.set(`case:${id}`, { intent, order: orderId, customer });
    return complaint(delivery, ctx, { id, text, customer, orderId, order, intent });
  }
  ctx.state.set(`case:${id}`, { intent, order: orderId, customer });
  return change(delivery, ctx, { id, text, customer, orderId, order, intent, ticket: t });
}

const idNum = x => Number(String(x).replace(/\D/g, '')) || 0;
/** Order lines the text names (keywords only). */
function keywordHits(ctx, order, text) {
  const tl = norm(text);
  return ctx.items.of(order).filter(l => { const n = norm(ctx.items.name(l)); return n && (tl.includes(n) || n.split(/\W+/).filter(w => w.length > 3).some(w => tl.includes(w))); });
}
/** R2/R3: earlier tickets of the same customer about the same order. Returns {merge: id}, {ambiguous: [ids]} or null (distinct). */
async function findDuplicate(ctx, id, orderId, customer, intent, text, order) {
  const ids = new Set();
  for (const q of [orderId, customer]) {
    if (!q) continue;
    try { for (const o of (await ctx.call('helpdesk_search', { query: q })).ticket_ids || []) ids.add(o); } catch (e) { /* keep going */ }
  }
  const lines = ctx.items.of(order);
  const hitNames = tx => keywordHits(ctx, order, tx).map(l => norm(ctx.items.name(l)));
  const mine = hitNames(text);
  const chase = isChase(text);
  const merges = [], vague = [];
  for (const o of ids) {
    if (o === id) continue;
    let tr;
    try { tr = await getTicket(ctx, o); } catch (e) { continue; }
    const r = rec(tr) || {};
    if (tr.merged_into || r.merged_into) continue;
    const oc = r.customer ?? r.customer_id, oo = r.order_id ?? tr.order_id;
    if (!customer || !oc || oc !== customer) continue;
    if (!orderId || !oo || oo !== orderId) continue;
    const otext = String(tr.text || r.text || '');
    const known = ctx.state.get(`case:${o}`);
    const oIntent = known?.intent || keywordIntent(otext);
    const mentioned = norm(text).includes(norm(o));
    if (!mentioned && idNum(o) >= idNum(id)) continue; // only merge into an earlier ticket
    if (intent && oIntent && oIntent !== intent) continue; // a different issue stays distinct
    if (!intent && !chase) continue;
    if (!oIntent && !mentioned) continue;
    const theirs = hitNames(otext);
    const processed = !!known;
    if (mentioned || (mine.length && theirs.some(n => mine.includes(n))) || sharesItemWord(text, otext)) merges.push({ id: o, mentioned });
    else if (!intent && chase) merges.push({ id: o, mentioned });
    else if (processed && !mine.length) merges.push({ id: o, mentioned });
    else if (!mine.length || !theirs.length) vague.push(o); // cannot tell whether it is the same complaint
    // both name different items: distinct complaints
  }
  const best = merges.filter(c => c.mentioned);
  const pick = best.length === 1 ? best[0] : merges.length === 1 ? merges[0] : null;
  if (!pick) {
    const amb = [...merges.map(m => m.id), ...vague];
    return amb.length ? { ambiguous: amb } : null;
  }
  try { await ctx.effect('teamchat_post', { channel: CARE, text: `Ticket ${id} merged into ${pick.id} (same order ${orderId}, same issue). Added information from ${id}: ${String(text).slice(0, 300)} [R2, R3]` }, { key: `merge:note:${id}:${pick.id}` }); } catch (e) { ctx.log('post.failed', {}); }
  return { merge: pick.id };
}
const STOP = new Set(('this that with from have they them were what when your yours about message email mail ticket order box boxes delivery delivered yesterday today last week there their still just again please thanks thank hello dear checking following check follow chase update orders opened open saturday tuesday thursday monday friday sunday morning item items meal meals sour spoiled spoilt rotten smelled smelt smell smells bad went gone damaged broken crushed missing missed absent complaint issue problem photo received got sent wrote emailed asked would could should been being into some more also very really only other which these those than then just like know need want back, ').split(/\s+/));
/** Do two messages name the same item word (outside generic complaint words)? */
function sharesItemWord(a, b) {
  const words = t => new Set(norm(t).split(/[^a-z]+/).filter(w => w.length > 3 && !STOP.has(w)));
  const wa = words(a), wb = words(b);
  for (const w of wa) if (wb.has(w) || wb.has(w.replace(/s$/, '')) || wb.has(w + 's')) return true;
  return false;
}
const CHASE = /check(ing)? (that |if |whether )?you|follow(ing)?[ -]up|chas(e|ing)|any (update|news)|got my (message|email|mail)|(received|get|got) my|heard (back|nothing)|still waiting|no (reply|response)|reminder|(sent|wrote|emailed|messaged) (you )?(yesterday|earlier|before|already)/i;
const isChase = text => CHASE.test(text);

// ---------- complaints (R13-R18) ----------
/** Offset (ms) of time zone `tz` from UTC at instant `ms`. */
function tzOffset(ms, tz) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
const wallToInstant = (y, mo, d, h, mi, sec, tz) => {
  const guess = Date.UTC(y, mo - 1, d, h, mi, sec);
  const first = guess - tzOffset(guess, tz);
  return guess - tzOffset(first, tz);
};
/** Instant (ms) of the same local wall time `days` calendar days after `delivered` (local time in tz, or an absolute instant); null when unreadable. */
function windowEnd(ctx, delivered, tz, days) {
  const str = String(delivered);
  let y, mo, d, h = 0, mi = 0, sec = 0;
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(str) && /T/.test(str)) {
    const ms = new Date(str).getTime();
    if (Number.isNaN(ms)) return null;
    const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    [y, mo, d, h, mi, sec] = [+p.year, +p.month, +p.day, +p.hour, +p.minute, +p.second];
  } else {
    const m = str.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (!m) return null;
    [y, mo, d] = [+m[1], +m[2], +m[3]]; h = +(m[4] || 0); mi = +(m[5] || 0); sec = +(m[6] || 0);
  }
  const end = addD(utc(y, mo, d), Number(days));
  try { return wallToInstant(end.getUTCFullYear(), end.getUTCMonth() + 1, end.getUTCDate(), h, mi, sec, tz); } catch (e) { return null; }
}
const numField = (line, re) => { const k = Object.keys(line).find(k => re.test(k) && typeof line[k] === 'number'); return k == null ? null : line[k]; };
/** The verified paid amount (cents) for an order line after discounts, or null when the price or discount allocation is unclear. */
function linePaid(ctx, order, lines, line) {
  const qty = ctx.items.qty(line) || 1;
  const paid = numField(line, /^(paid|paid_price|paid_amount|price_paid|net_price|net|final_price|discounted_price)$/i);
  if (paid != null) return cents(ctx, paid) * qty;
  const price = ctx.items.price(line);
  if (price == null) return null;
  let unit = cents(ctx, price);
  const dk = Object.keys(line).filter(k => /discount|promo|coupon|voucher|percent_off/i.test(k));
  for (const k of dk) {
    const v = line[k];
    if (v == null || v === 0 || v === '' || v === false) continue;
    if (/pct|percent/i.test(k) && typeof v === 'number') unit -= Math.floor(unit * v / 100);
    else if (typeof v === 'string' && /^\s*\d+(\.\d+)?\s*%\s*$/.test(v)) unit -= Math.floor(unit * parseFloat(v) / 100);
    else if (typeof v === 'number') unit -= cents(ctx, v);
    else return null;
  }
  if (unit <= 0) return null;
  // an order-level discount or a total below the line prices with no line allocation is ambiguous
  if (!dk.length) {
    const odisc = Object.keys(order).filter(k => /discount|promo|coupon|voucher/i.test(k) && order[k]);
    if (odisc.length) return null;
    const sum = lines.reduce((a, l) => a + (ctx.items.price(l) == null ? 0 : cents(ctx, ctx.items.price(l)) * (ctx.items.qty(l) || 1)), 0);
    if (order.total != null && sum > cents(ctx, order.total)) return null;
  }
  return unit * qty;
}

async function complaint(delivery, ctx, c) {
  const { id, text, customer, orderId, order, intent } = c;
  const P = ctx.policy.parameters;
  // window (R13): the report is in time up to the same local delivery time `complaint_window` calendar days later
  const delivered = order.delivered_at || order.delivered_on || order.delivered;
  if (!delivered) return handoff(ctx, id, 'nodelivery', 'delivery time unknown', 'R13', null, orderId);
  const tz = order.tz || P.packing_timezone;
  const deadline = windowEnd(ctx, delivered, tz, P.complaint_window);
  const nowMs = new Date(ctx.now).getTime();
  if (deadline == null || Number.isNaN(nowMs)) return handoff(ctx, id, 'nodelivery', 'delivery or reporting time uncertain', 'R13', null, orderId);
  if (nowMs > deadline) {
    return handoff(ctx, id, 'late', `reported after the ${P.complaint_window}-day window (delivered ${delivered} ${tz}); no compensation`, 'R13', 'Thank you for letting us know, and I am sorry about the trouble. As this is outside our reporting window I have asked our customer care team to review it and they will come back to you.', orderId);
  }
  if (order.final_sale || order.gift_card || order.special) return handoff(ctx, id, 'special', 'special order flag, accounts must review', 'R16', null, orderId, accountsChannel(ctx));

  if (intent === 'spoiled' && !/photo|picture|image|attach|pic\b|screenshot/i.test(text) && !(rec(await getTicket(ctx, id)).attachments || []).length) {
    return ask(ctx, id, 'photo', 'I am sorry your meal was not right. Could you send us a photo of the affected item so we can sort out your refund?', 'R15');
  }

  // which items
  const lines = ctx.items.of(order);
  if (!lines.length) return handoff(ctx, id, 'noprice', 'order has no item lines, so the attributable paid price cannot be verified', 'R16', null, orderId, accountsChannel(ctx));
  // sentences that say an item was fine do not name an affected item
  const affected = text.split(/(?<=[.!?\n])\s+/).filter(x => !/\b(fine|ok|okay|great|perfect|lovely|delicious|good|no (problem|issue)s?|unaffected|all right|intact)\b/i.test(x)).join(' ');
  const tl = norm(affected || text);
  let hits = lines.filter(l => { const n = norm(ctx.items.name(l)); return n && (tl.includes(n) || n.split(/\W+/).filter(w => w.length > 3).some(w => tl.includes(w))); });
  if (!hits.length) {
    const r = await ctx.read({ text, schema: { type: 'object', properties: { items: { type: 'array', items: { type: 'string' } } } }, instructions: 'List the meals or items the customer says are missing, damaged or spoiled.' });
    const names = (r?.items || []).map(norm);
    hits = lines.filter(l => names.some(n => norm(ctx.items.name(l)).includes(n) || n.includes(norm(ctx.items.name(l)))));
  }
  if (!hits.length && lines.length === 1) hits = [lines[0]];
  if (!hits.length) return ask(ctx, id, 'which', 'Sorry about that! Which meal or item was affected?', 'R14');
  let amount = 0, priceKnown = true;
  for (const l of hits) { const p = linePaid(ctx, order, lines, l); if (p == null) priceKnown = false; else amount += p; }
  if (!priceKnown || amount <= 0) return handoff(ctx, id, 'noprice', 'item paid price or discount allocation cannot be verified', 'R16', null, orderId, accountsChannel(ctx));

  const pay = rec(await ctx.call('payments_get', { order_id: orderId }));
  const remaining = cents(ctx, pay.remaining ?? pay.remaining_amount ?? 0);
  if (amount > remaining) return handoff(ctx, id, 'balance', `amount ${eur(ctx, amount)} exceeds remaining ${eur(ctx, remaining)}`, 'R16', null, orderId, accountsChannel(ctx));

  const names = hits.map(l => ctx.items.name(l)).join(', ');
  // store credit only where the customer expressly asks for it (R11, R18); never for spoiled meals (R15)
  const wantsCredit = intent !== 'spoiled' && /store credit|account credit|credit (on|to|back on|onto) (my|our|the)\b|(on|to|onto) (my|our|the) (pantry )?account\b/i.test(text);
  const type = wantsCredit ? 'credit' : 'refund';
  const office = String(customer || '').startsWith(P.office_customer_prefix);
  const needs = [];
  if (type === 'credit') { needs.push('accounts'); if (office) needs.push('office'); }
  else {
    if (office) needs.push('office');
    const missingLimit = P.missing_item_refund_approval_limit;
    if (amount >= P.refund_approval_limit || (intent === 'missing' && missingLimit != null && amount > missingLimit)) needs.push('accounts');
  }
  const op = { type, ticket: id, order: orderId, amount, reason: `${intent}: ${names}`, items: names, customer, needs, ids: {}, rules: type === 'credit' ? 'R11, R16, R18, R19' : intent === 'spoiled' ? 'R13, R15, R16, R17' : intent === 'missing' ? 'R13, R14, R16, R17, R26' : 'R13, R14, R16, R17' };
  return startOp(ctx, op, `${type}:${orderId}:${hits.map(l => norm(ctx.items.name(l))).sort().join('|')}`);
}

// ---------- subscription / address changes (R4-R12) ----------
const KNOWN_ALLERGEN_WORDS = {
  dairy: ['milk', 'cheese', 'cream', 'butter', 'yoghurt', 'yogurt'], milk: ['milk', 'cheese', 'cream', 'butter', 'yoghurt'],
  egg: ['egg', 'mayonnaise'], gluten: ['wheat', 'barley', 'rye', 'gluten'], wheat: ['wheat'],
  shellfish: ['prawn', 'shrimp', 'crab', 'lobster', 'shellfish'], fish: ['salmon', 'cod', 'tuna', 'fish'],
  nut: ['peanut', 'almond', 'walnut', 'cashew', 'hazelnut', 'pistachio', 'nut'], tree: ['almond', 'walnut', 'cashew', 'hazelnut', 'pistachio'],
};
const stem = a => norm(a).replace(/s$/, '');
function allergenWords(a) {
  const st = stem(a);
  const extra = Object.entries(KNOWN_ALLERGEN_WORDS).filter(([k]) => st === k || st.split(/\W+/).includes(k)).flatMap(([, v]) => v);
  return [...new Set([st, ...extra])].filter(Boolean);
}
const mentionsAllergen = (textLine, allergens) => allergens.some(a => allergenWords(a).some(w => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(s|es|y)?\\b`, 'i').test(textLine)));

/** R10: look the meal up in the client's policy pages. Returns { found, contains } (contains: declared allergen named near the meal). */
async function lookupMeal(ctx, meal, allergens) {
  let pages = [];
  try { pages = (await ctx.call('policy_list', {})).pages || []; } catch (e) { return { found: false, contains: false }; }
  const ml = norm(meal);
  let found = false, contains = false;
  for (const pg of pages) {
    let body;
    try { const r = rec(await ctx.call('policy_read', { page_id: pg.id })); body = typeof r === 'string' ? r : (r.text || r.body || r.content || JSON.stringify(r)); } catch (e) { continue; }
    for (const line of String(body).split(/\n|(?<=[.;])\s+/)) {
      if (norm(line).includes(ml)) { found = true; if (mentionsAllergen(line, allergens)) contains = true; }
    }
  }
  return { found, contains };
}

async function change(delivery, ctx, c) {
  const { id, text, customer, orderId, order, intent, ticket } = c;
  const P = ctx.policy.parameters;
  let subId = ticket.subscription_id || ticket.subscription || order?.subscription_id || order?.subscription;
  if (!subId) {
    const m = text.match(/\bsubscription\s*(?:id|number|no\.?|#)?\s*:?\s*([A-Za-z]{0,3}-?\d[\w-]*)/i) || text.match(/\b(S-?\d+|SUB-?\w*\d\w*)\b/);
    if (m) subId = m[1];
  }
  if (intent === 'address') return addressChange(ctx, c);
  if (!subId) return ask(ctx, id, 'nosub', 'Happy to help! Could you share your subscription number so we can find the right one?', 'R1');
  let sub;
  try { sub = rec(await ctx.call('orders_get_subscription', { subscription_id: subId })); } catch (e) { return ask(ctx, id, 'nosub', 'We could not find that subscription. Could you double-check the subscription number?', 'R1'); }
  const sc = sub.customer ?? sub.customer_id;
  if (sc && customer && sc !== customer) return handoff(ctx, id, 'owner', `subscription ${subId} not owned by ticket customer`, 'R1', null, orderId);
  const st = norm(sub.status);
  if (/cancel/.test(st)) return close(ctx, id, 'inactive', 'Your subscription is already cancelled, so there is nothing more to change. We would be happy to help you restart any time.', `subscription ${subId} already cancelled, no action`, intent === 'cancel' ? 'R8' : 'R1');

  const dayName = sub.delivery_day || sub.day;
  const key = cutKey(dayName);
  if (intent !== 'cancel' && !key) return handoff(ctx, id, 'day', `unsupported delivery day ${dayName}; kitchen operations to review`, 'R4', null, orderId);
  const office = String(customer || '').startsWith(P.office_customer_prefix);
  const needs = [office ? 'office' : 'review'];
  const base = { ticket: id, order: orderId, sub: subId, customer, needs, ids: {} };

  if (intent === 'cancel') return startOp(ctx, { ...base, type: 'cancel', describe: `Cancel subscription ${subId} for ${customer}`, rules: 'R8, R11, R12' }, `cancel:${subId}`);

  // swap: allergen check comes before anything else (R10)
  let meal = null;
  if (intent === 'swap') {
    const r = await ctx.read({ text, schema: { type: 'object', properties: { meal: { type: ['string', 'null'] } } }, instructions: 'The meal the customer wants to receive instead (the NEW meal they ask for), or null.' });
    meal = r?.meal && String(r.meal).trim() || null;
    if (!meal) { const m = text.match(/\b(?:to|with|for|into)\s+(?:the |a |an )?([A-Za-z' -]{3,40}?)(?=\s*(?:[?.,!]|\bthat\b|\bas\b|\bplease\b|$))/i); meal = m?.[1]?.trim() || null; }
    if (!meal) return ask(ctx, id, 'meal', 'Happy to swap a meal! Which meal would you like instead?', 'R10');
    const allergens = (sub.allergens || []).map(a => typeof a === 'string' ? a : a.name);
    const known = ctx.items.of({ meals: sub.available_meals || sub.menu || [] }).find(m => norm(ctx.items.name(m)) === norm(meal));
    const own = known && (known.allergens || known.contains);
    const look = await lookupMeal(ctx, meal, allergens);
    if (mentionsAllergen(meal, allergens) || look.contains || (own && own.some(a => allergens.some(d => stem(d) === stem(a))))) {
      return close(ctx, id, 'allergen', `Thank you for your message. I am so sorry, but we cannot swap to ${meal} because it contains an allergen declared on your subscription (${allergens.join(', ')}), and keeping you safe comes first. We would be glad to look at another option with you.`, `swap to ${meal} refused: declared allergen (${allergens.join(', ')})`, 'R10');
    }
    if (!(own || look.found)) return handoff(ctx, id, 'kitchen', `allergens of ${meal} cannot be established; kitchen review needed before swapping`, 'R10', null, orderId);
  }

  const named = namedDate(ctx, text, localParts(ctx, ctx.now, P.packing_timezone).date);
  const nd = nextDelivery(ctx, dayName, ctx.now, named);
  const gap = await cutoffDiscrepancy(ctx, key);
  if (gap) return handoff(ctx, id, 'cutoff', `${gap}; kitchen operations to check the ${key} cutoff`, 'R4', null, orderId);
  if (nd.late && /(too late|already (closed|packed))[^.?!]*(don'?t|do not|never ?mind|forget it|leave it|no need|cancel that)/i.test(text)) {
    return close(ctx, id, 'toolate', `Thank you for letting us know. The packing list for the ${nd.day} delivery on ${iso(nd.first)} has already closed, so as you asked we have left your box as it is.`, `${intent} not applied: delivery ${iso(nd.first)} closed and customer declined a later week`, 'R4, R5');
  }
  const dd = { day: nd.day, date: iso(nd.date), week: nd.week, late: nd.late };
  const lateNote = nd.late ? ` The packing list for ${iso(nd.first)} had closed, so this applies to the following delivery.` : '';
  if (intent === 'skip') return startOp(ctx, { ...base, ...dd, type: 'skip', describe: `Skip subscription ${subId} box for the ${nd.day} delivery on ${dd.date} (${dd.week}), ${P.skip_duration} week(s), customer ${customer}.${lateNote}`, rules: 'R4, R5, R6, R11, R12' }, `skip:${subId}:${nd.week}`);
  if (intent === 'pause') {
    let until = (text.match(/\b(\d{4}-?W\d{2})\b/i) || [])[1];
    if (!until) { const r = await ctx.read({ text, schema: { type: 'object', properties: { until_week: { type: ['string', 'null'] } } }, instructions: 'The ISO week (YYYY-Www) the customer wants the pause to last until, or null if not stated.' }); until = (r?.until_week || '').match(/^\d{4}-?W\d{2}$/i)?.[0]; }
    if (!until) return ask(ctx, id, 'until', 'Happy to pause your box! Until which week would you like it to restart?', 'R7');
    until = until.toUpperCase().replace(/^(\d{4})-?W/, '$1-W');
    const deliveries = [];
    for (let d = nd.date; weekMonday(isoWeek(d)) < weekMonday(until); d = addD(d, 7)) deliveries.push(iso(d));
    if (!deliveries.length) return ask(ctx, id, 'until', `Happy to pause your box! Your next delivery is on ${dd.date} (${dd.week}), so could you tell us a later week for the pause to run until?`, 'R7');
    return startOp(ctx, { ...base, ...dd, type: 'pause', until, deliveries, describe: `Pause subscription ${subId} until week ${until}; deliveries skipped: ${deliveries.join(', ')} (${nd.day}); box resumes in ${until}. Customer ${customer}.${lateNote}`, rules: 'R4, R5, R7, R11, R12' }, `pause:${subId}:${until}`);
  }
  if (intent === 'swap') {
    if (nd.late) return handoff(ctx, id, 'late', `late swap to ${meal}: ${nd.first ? iso(nd.first) : ''} packing closed, the tool changes the next box only; kitchen review for the ${dd.date} delivery`, 'R4, R5, R10', `Thanks! The packing list for the ${iso(nd.first)} delivery has closed, so your swap would apply to the delivery on ${dd.date}. Our team will confirm it with the kitchen and come back to you.`, orderId);
    return startOp(ctx, { ...base, ...dd, type: 'swap', meal, describe: `Swap meal to ${meal} in subscription ${subId}, ${nd.day} delivery on ${dd.date}; allergens checked. Customer ${customer}.`, rules: 'R4, R5, R10, R11, R12' }, `swap:${subId}:${norm(meal)}`);
  }
  return null;
}

const dateOf = v => { const m = String(v || '').match(/(\d{4})-(\d{2})-(\d{2})/); return m ? utc(+m[1], +m[2], +m[3]) : null; };
const orderDate = o => dateOf(o.delivery_date || o.delivers_on || o.deliver_on || o.delivered_at || o.delivered_on || o.delivery);

async function addressChange(ctx, c) {
  const { id, text, customer, orderId, order } = c;
  const P = ctx.policy.parameters;
  if (!order) return ask(ctx, id, 'noorder', 'Happy to help! Could you share your order number?', 'R1, R9');
  let address = null;
  const r = await ctx.read({ text, schema: { type: 'object', properties: { address: { type: ['string', 'null'] } } }, instructions: 'The complete new delivery address the customer wants, or null.' });
  address = r?.address || (text.match(/\b(?:to|at)\s+(\d[^?!]*?)(?=\s*(?:[?!]|\.\s|\.$|$|\s[Ii]f\b|\s[Pp]lease\b))/) || [])[1] || (text.match(/address[^:]*:\s*(.+)/i) || [])[1] || null;
  address = address && address.trim();
  if (!address || address.length < 10 || !/\d/.test(address)) return ask(ctx, id, 'addr', 'Happy to update that! What is the full new delivery address, including the street, town and postcode?', 'R9');
  const today = localParts(ctx, ctx.now, P.packing_timezone).date;
  const od = orderDate(order);
  if (!od) return handoff(ctx, id, 'nodate', `delivery date of order ${orderId} unknown`, 'R9', null, orderId);
  if (od < today) return handoff(ctx, id, 'past', `order ${orderId} was due ${iso(od)}, already delivered; address change needs customer care`, 'R5, R9', null, orderId);
  const key = cutKey(wd(od));
  if (!key) return handoff(ctx, id, 'day', `order ${orderId} delivery day ${wd(od)} unsupported; kitchen operations to review`, 'R4, R9', null, orderId);
  const gap = await cutoffDiscrepancy(ctx, key);
  if (gap) return handoff(ctx, id, 'cutoff', `${gap}; kitchen operations to check`, 'R4, R9', null, orderId);
  let target = orderId, targetDate = od, note = '';
  if (closedFor(ctx, key, od, ctx.now)) {
    const want = addD(od, 7 * (P.late_change_offset || 1));
    let found = null;
    let ids = [];
    try { ids = (await ctx.call('orders_search', { customer })).order_ids || []; } catch (e) { ids = []; }
    const inText = ids.filter(o => o !== orderId && text.includes(o));
    for (const o of [...inText, ...ids.filter(o => o !== orderId && !inText.includes(o))]) {
      let ord; try { ord = rec(await ctx.call('orders_get', { order_id: o })); } catch (e) { continue; }
      const oc = ord.customer ?? ord.customer_id;
      if (oc && oc !== customer) continue;
      const d = orderDate(ord);
      if (d && +d === +want) { found = o; break; }
    }
    if (!found) return handoff(ctx, id, 'late', `address change "${address}" for order ${orderId} arrived after the ${iso(od)} cutoff and no verified order exists for ${iso(want)}; kept for kitchen review`, 'R4, R5, R9', `Thanks! The packing list for the ${iso(od)} delivery has closed, so the new address cannot apply to it. We will check the delivery on ${iso(want)} with the kitchen and come back to you.`, orderId);
    target = found; targetDate = want;
    note = ` The packing list for ${iso(od)} had closed, so it applies to the following delivery, order ${found} on ${iso(want)}.`;
  }
  const office = String(customer || '').startsWith(P.office_customer_prefix);
  return startOp(ctx, { type: 'address', ticket: id, order: target, address, customer, needs: office ? ['office'] : [], ids: {}, day: wd(targetDate).slice(0, 3), date: iso(targetDate), describe: `Change delivery address of order ${target} (delivery ${iso(targetDate)}) to ${address}. Customer ${customer}.${note}`, note, rules: 'R4, R5, R9, R12' }, `address:${target}:${norm(address)}`);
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
      args: { channel: String(ch).replace(/^#/, ''), subject: op.ticket, amount: ctx.money.toWorld(amountCents), reason: `${op.describe || `${op.type} ${op.reason || op.sub || op.order}`} (${kind} approval, ${op.rules})` },
      key: `approval:${op.ticket}:${opKey}:${kind}`, subject: op.ticket, operation: op.type, amountCents, meta: { ticket: op.ticket, kind },
    });
    op.ids[kind] = approvalId;
    op.state = op.state || {};
  }
  ctx.state.set(`op:${op.ticket}`, op);
  if (op.needs.some(k => !(op.decisions || {})[k])) {
    await say(ctx, op.ticket, 'pending', `Thanks for getting in touch! Your request${op.date ? ` for the delivery on ${op.date}` : ''} is with our team for approval and we will confirm the outcome as soon as we can.`);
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
    if (op && ctx.state.get(`done:${ticket}`)) return { status: 'handled', summary: `Approval ${info.approvalId} repeated; ${op.type} already completed, nothing repeated (R19)` };
    if (!op) return { status: 'handled', summary: `Approval ${info.approvalId} matches no recorded operation; sent to accounts (R19)` };
    op.decisions = op.decisions || {};
    if (!op.decisions[kind]) op.decisions[kind] = ok ? 'approved' : 'rejected';
    ctx.state.set(`op:${ticket}`, op);
    if (Object.values(op.decisions).includes('rejected')) {
      return handoff(ctx, ticket, 'rejected', `${op.type} rejected by approver; operation suppressed`, `${op.rules}, R19`, 'Thank you for your patience. Unfortunately we are not able to go ahead with this request. A member of our team will follow up with you about the alternatives.', op.order);
    }
    if (op.needs.some(k => op.decisions[k] !== 'approved')) return { status: 'deferred', summary: `Approval ${kind} recorded, waiting for the others (R19)` };
    // verify with the system before acting
    let approved = null;
    try {
      const a = rec(await ctx.call('teamchat_get_approval', { approval_id: info.approvalId }));
      const s = norm(a?.status || a?.decision);
      if (s && s !== 'approved') return { status: 'deferred', summary: `Approval ${info.approvalId} not verified as approved (R19)` };
      if (typeof a?.amount === 'number') approved = a.amount;
    } catch (e) { /* unverifiable read: rely on recorded decision */ }
    if (approved == null) { const ap = ctx.approvals.get(info.approvalId); if (typeof ap?.amount === 'number') approved = ap.amount; }
    if ((op.type === 'refund' || op.type === 'credit') && approved != null && approved > 0 && cents(ctx, approved) !== op.amount) {
      return handoff(ctx, ticket, 'amountchanged', `approved amount ${eur(ctx, cents(ctx, approved))} differs from the proposed ${eur(ctx, op.amount)}; a fresh approval is needed`, `${op.rules}, R19`, null, op.order, accountsChannel(ctx));
    }
    return execute(ctx, op);
  });
}

async function execute(ctx, op) {
  const t = op.ticket;
  if (['skip', 'pause', 'swap', 'address'].includes(op.type) && op.date && !ctx.state.get(`started:${op.key}`)) {
    const dd = dateOf(op.date), k = cutKey(op.day);
    if (k && dd && closedFor(ctx, k, dd, ctx.now)) return handoff(ctx, t, 'closed', `${op.type} approved but the packing list for ${op.date} has closed meanwhile; kitchen review`, `${op.rules}, R19`, `Thanks for your patience! The packing list for the ${op.date} delivery closed before we could apply your change, so our team will confirm the right delivery with the kitchen and come back to you.`, op.order);
  }
  ctx.state.set(`started:${op.key}`, true);
  const ap = op.ids.accounts || op.ids.review || op.ids.office;
  const aOpts = ap ? { approvalId: ap } : {};
  const once = (tool, args, key) => ctx.effect(tool, args, { key, ...aOpts });
  const note = (n) => `${n} [${op.rules}]`;
  if (op.type === 'skip') {
    await once('subscription_skip', { subscription_id: op.sub, week: op.week }, `skip:${op.sub}:${op.week}`);
    recordChange(ctx, { id: `skip:${op.sub}:${op.week}`, kind: 'skip', date: op.date, day: op.day });
    const w = op.late ? ' (the packing list for this week had closed, so it applies to the following delivery)' : '';
    return finish(ctx, op, `Your box for the ${op.day} delivery on ${op.date} (${op.week}) is skipped for ${ctx.policy.parameters.skip_duration} week${w}.`, `skip ${op.sub} ${op.week} on ${op.date}`);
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
    return finish(ctx, op, `Your delivery address is updated to ${op.address} for order ${op.order} (delivery on ${op.date}).${op.note || ''}`, `address ${op.order}`);
  }
  // money: recheck balance right before paying
  const pay = rec(await ctx.call('payments_get', { order_id: op.order }));
  const remaining = cents(ctx, pay.remaining ?? pay.remaining_amount ?? 0);
  const refKey = `${op.type}:${op.order}:${op.key.split(':').slice(2).join(':')}`;
  const already = ctx.state.get(`paid:${refKey}`);
  if (!already && op.amount > remaining) return handoff(ctx, t, 'balance', `amount ${eur(ctx, op.amount)} exceeds remaining ${eur(ctx, remaining)}`, 'R16', null, op.order, accountsChannel(ctx));
  const before = { refunded: cents(ctx, pay.refunded ?? 0), remaining };
  const tool = op.type === 'refund' ? 'payments_refund' : 'payments_issue_credit';
  let res;
  try { res = await once(tool, { order_id: op.order, amount: ctx.money.toWorld(op.amount), reason: op.reason }, refKey); } catch (e) {
    if (e?.attemptsExhausted || !/exceeds|refus|insufficient|not_allowed|denied|declin/i.test(String(e?.message || e))) throw e;
    return handoff(ctx, t, 'refused', `payment tool refused ${tool} of ${eur(ctx, op.amount)}: ${e.message}`, 'R16', null, op.order, accountsChannel(ctx));
  }
  ctx.state.set(`paid:${refKey}`, true);
  const rid = res?.refund_id || res?.id;
  if (op.type === 'credit') {
    return finish(ctx, op, `I have added ${eur(ctx, op.amount)} of store credit to your account for ${op.items}. We are sorry about that.`, `store credit ${eur(ctx, op.amount)} on ${op.order} for ${op.items}`);
  }
  const settled = /settled|completed/i.test(String(res?.status || ''));
  if (settled) return finish(ctx, op, `Your refund of ${eur(ctx, op.amount)} for ${op.items} has been settled to your card. Sorry about that!`, `refund ${eur(ctx, op.amount)} settled on ${op.order} for ${op.items}`);
  const link = { ticket: t, order: op.order, amount: op.amount, items: op.items, rules: op.rules, before: ctx.state.get(`before:${refKey}`) || before };
  ctx.state.set(`before:${refKey}`, link.before);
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
  let pay;
  try { pay = rec(await ctx.call('payments_get', { order_id: link.order })); } catch (e) { return { status: 'deferred', summary: 'Could not reconcile payments yet (R20)' }; }
  const refunded = cents(ctx, pay?.refunded ?? 0), remaining = cents(ctx, pay?.remaining ?? 0);
  const b = link.before || { refunded: 0, remaining: null };
  const eventAmount = typeof p.amount === 'number' ? cents(ctx, p.amount) : link.amount;
  const paidShown = refunded >= b.refunded + link.amount || (b.remaining != null && remaining <= b.remaining - link.amount);
  if (eventAmount !== link.amount || !paidShown) {
    const why = eventAmount !== link.amount ? `settled ${eur(ctx, eventAmount)} differs from the ${eur(ctx, link.amount)} initiated` : `payment record shows refunded ${eur(ctx, refunded)}, remaining ${eur(ctx, remaining)}, not the initiated ${eur(ctx, link.amount)}`;
    await post(ctx, accountsChannel(ctx), link.ticket, `settle:${rid || oid}`, `Ticket ${link.ticket} order ${link.order}: refund ${rid || ''} settlement discrepancy: ${why}. No further compensation issued. [R20]`);
    await status(ctx, link.ticket, 'pending', 'settle-discrepancy');
    return { status: 'handled', summary: `Settlement discrepancy referred to accounts: ${why}; no additional compensation (R20)` };
  }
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
