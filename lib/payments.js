// Money helpers. Everything is in integer cents end to end -- floats and money
// do not mix. Safe to import from both server and client code (no secrets here).

// Stripe card: 2.2% + 30c, the nonprofit rate granted 18 Aug 2026 (DECISIONS).
// Until 8 Dec 2026 this said 2.9%, Stripe's standard rate, so "cover the fee"
// asked families and donors for about 0.7% more than the fee (Lawrence: set it
// to the actual). American Express (3.5%) and cards from outside the US (3.2%)
// cost more and can't be known before Checkout, so those few fall a little short.
export const CARD_PCT = 0.022;
export const CARD_FLAT = 30;
export const ACH_PCT = 0.008; // Stripe ACH bank transfer: 0.8%, capped at $5
export const ACH_CAP = 500;

// Money still clearing the bank is in progress, not something anyone has to
// do, so it is never amber (amber means "needs something"; Lawrence,
// 29 Oct 2026). One colour for it on every page, family and staff.
export const CLEARING_PILL = 'bg-sky-100 text-sky-800';

// A payment's status as a pill, { text, cls } (23 Nov 2026, review): the
// registration page printed the raw word ("succeeded", "processing") in a
// colour map of its own. One map here, so a payment reads the same wherever
// staff meet it. Stored values: pending, processing, succeeded, failed,
// refunded (0001/0008).
// 23 Nov 2026: Paid / Clearing, the words Event Payments and Giving use too.
const PAYMENT_STATUS = {
  succeeded: ['Paid', 'bg-green-100 text-green-800'],
  processing: ['Clearing', CLEARING_PILL],
  pending: ['Pending', 'bg-amber-100 text-amber-800'],
  failed: ['Failed', 'bg-red-100 text-red-800'],
  refunded: ['Refunded', 'bg-neutral-200 text-neutral-600'],
};
export function paymentStatusPill(status) {
  const [text, cls] = PAYMENT_STATUS[status] ?? [status ?? 'Unknown', 'bg-amber-100 text-amber-800'];
  return { text, cls };
}

// Under every "Bank account" choice a family sees (Lawrence, 11 Nov 2026): an
// alpha-tester family gave up on the bank when Stripe asked for their online
// banking login, not knowing Stripe also takes the numbers typed in. Typed-in
// numbers are confirmed by Stripe's small test deposits; nothing on our side
// may set verification_method 'instant', which would hide that choice.
export const BANK_SIGN_IN_NOTE =
  "You'll sign in to your bank, or you can type in your routing and account numbers instead (the same numbers printed on a check).";

// The fee to ADD on top of `net` so that, after Stripe takes its cut, the
// ministry is left with `net` cents. This is what "cover the fee" charges.
// Card is grossed up (fee is charged on the fee too); bank is grossed up but
// never exceeds the $5 cap.
export function coverFeeCents(net, method) {
  if (net <= 0) return 0;
  if (method === 'bank') {
    const gross = Math.ceil(net / (1 - ACH_PCT));
    return Math.min(gross - net, ACH_CAP);
  }
  const gross = Math.ceil((net + CARD_FLAT) / (1 - CARD_PCT));
  return gross - net;
}

export function dollars(cents) {
  return `$${((cents ?? 0) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

// A participant's money (fee, scholarship, the discount columns) lives on its
// own table, participant_money, since migration 0114 -- so that what a person
// owes is readable only by their own family and by staff with Payments read,
// enforced in the database. Pages read it through a PostgREST embed:
//
//   registration_participants ( id, ..., participant_money ( fee_cents, ... ) )
//
// The relationship is one-to-one, so the embed is an OBJECT, not a list -- or
// null when the caller may not see it (a staff member without Payments read)
// or when no row exists, which should never happen for a saved participant.
//
// On a FAMILY page the family's own rows are always visible, so a null there
// is a fault worth reporting, never a free place. This returns the object or
// null and logs the null: callers show "—" for a missing object rather than
// a $0 that looks like a real number (CLAUDE.md: never turn a bad read into
// a quiet zero). Staff pages have their own rule -- a null means "not yours to
// see" and shows "—" without a log.
export function participantMoney(participant, where) {
  const m = participant?.participant_money ?? null;
  if (!m) {
    console.error(
      `${where}: participant ${participant?.id ?? '?'} has no participant_money row (not visible to this caller, or missing)`
    );
  }
  return m;
}

// What deposit a registration owes: PER PERSON, not per registration.
//
// Corrected 31 August 2026. Every caller used to read events.deposit_cents
// straight through, which made a $50-per-head deposit read as $50 however many
// people were on the registration -- and this was not only a display fault.
// The pay panel (Ways to pay since 27 Oct 2026) offers the deposit as the
// amount to CHARGE when nothing has been paid, so a family of two was being offered a button that took $50 when
// the ministry was owed $100.
//
// Capped at the balance, which is what stops a deposit exceeding a registration
// already reduced by a scholarship or a discount.
//
// Cancelled participants do not count: somebody withdrawn before any money
// moved is not a place being held.
//
// KNOWN LIMIT, deliberate. This applies the EVENT's per-person figure to
// everyone. event_options carries its own nullable deposit_cents, so a future
// event could ask a different deposit of volunteers than of campers, and this
// would not notice. Today no option overrides it to anything other than the
// event's own figure, so the two agree; the day one does, this function is
// where the participant's option has to be read.
//
// PEOPLE, NOT ROWS (29 Sep 2026, Testing Script 3 §14.3). A parent who is also
// volunteering holds TWO participant rows -- parent/guardian with the fee, and
// volunteer at $0 (migration 0069) -- but is one person holding one place. The
// row count made a family of two owe a $150 deposit "for each of the 3 people",
// which is the §21.2 "deposit that does not match" fault in a new coat. Heads
// are therefore counted by person, and any row shape callers pass is accepted:
// person_id (a bare select), people.id (a nested select), or, failing both, the
// participant's own id, which degrades to the old row count rather than to zero.
export function registrationHeads(participants) {
  const seen = new Set();
  for (const p of participants ?? []) {
    if (!p || p.status === 'cancelled') continue;
    seen.add(p.person_id ?? p.people?.id ?? p.person?.id ?? p.id ?? seen.size);
  }
  return seen.size;
}

export function registrationDepositCents({ perPersonCents, participants, balanceCents }) {
  const heads = registrationHeads(participants);
  const asked = Math.max(0, perPersonCents ?? 0) * heads;
  return Math.min(asked, Math.max(0, balanceCents ?? 0));
}

// The deposit still OWED: a granted scholarship pays toward it first
// (Lawrence, 14 Nov 2026; 0168 does the same in registration_review and
// registration_deposit_in). `scholarshipCents` is the balances row's
// scholarship_cents (granted only); never more than the balance. This is the
// figure for "is a deposit due", the banner and the confirm check.
export function depositOwedCents({ perPersonCents, participants, balanceCents, scholarshipCents = 0 }) {
  const asked = Math.max(0, perPersonCents ?? 0) * registrationHeads(participants);
  return Math.min(Math.max(0, asked - Math.max(0, scholarshipCents ?? 0)), Math.max(0, balanceCents ?? 0));
}

// A payment plan's first payment (or "Pay the deposit"): the deposit still
// owed, or, when a scholarship has covered it, the usual per-person deposit
// as the plan's opening payment, so a plan can still start.
export function firstPaymentCents(args) {
  const owed = depositOwedCents(args);
  return owed > 0 ? owed : registrationDepositCents(args);
}

// Has the family asked for a FULL scholarship on this registration? Then the
// deposit is not asked of them ("Requesting a full scholarship instead? ... no
// deposit needed", on the dashboard's own deposit banner).
//
// Staff read the answer from registration_review.review_class =
// 'full_scholarship' (0112, restated in 0114), but that view is Payments read
// only and a family sees no rows from it. So this is the same arithmetic as
// its `sch` step, over the same facts, which the family may read: for each
// fee-bearing person not cancelled, what they owe is the fee less the three
// discounts (never below 0); a REQUESTED scholarship counts what was asked
// (null = everything owed), a GRANTED one what was granted, each capped at
// what the person owes; anything else counts nothing. Full means the total
// counted covers the total owed. **If that view's CASE changes, change this
// with it** (26 Oct 2026).
//
// `participants` carry participant_money ( fee_cents, discount_cents,
// early_discount_cents, family_discount_cents ); `scholarships` are rows of
// ( registration_participant_id, requested_cents, granted_cents, status ). A
// person whose money row is missing makes the answer false -- the deposit is
// still asked, which is the safe way round.
export function fullScholarshipRequested(participants, scholarships) {
  let owes = 0;
  let counted = 0;
  for (const p of participants ?? []) {
    if (!p || p.status === 'cancelled') continue;
    const m = p.participant_money;
    if (!m) return false;
    if ((m.fee_cents ?? 0) <= 0) continue;
    const personOwes = Math.max(
      0,
      (m.fee_cents ?? 0) -
        (m.discount_cents ?? 0) -
        (m.early_discount_cents ?? 0) -
        (m.family_discount_cents ?? 0)
    );
    owes += personOwes;
    for (const s of scholarships ?? []) {
      if (s.registration_participant_id !== p.id) continue;
      if (s.status === 'requested') counted += Math.min(personOwes, s.requested_cents ?? personOwes);
      else if (s.status === 'granted') counted += Math.min(personOwes, s.granted_cents ?? 0);
    }
  }
  return owes > 0 && counted >= owes;
}

// THE FAMILY DISCOUNT, as the registration form's running total shows it
// (28 Dec 2026: a family said they learned of it only after paying, because
// the form's total was the full price times the number of people). The rule is
// recalc_family_discount() (0081, restated in 0114): each fee-paying person
// from the event's family_discount_from_person-th on a registration gets
// family_discount_cents off, never more than they owe. In the form nobody has a
// scholarship or another discount yet and everyone is on the one paid option,
// so it is one share of min(amount, fee) per person from that place on. The
// database works out the figure that is charged when the form is submitted;
// this only has to agree with it. **If that function's rule changes, change
// this with it.**
export function familyDiscountCents({ feeCents = 0, people = 0, fromPerson = null, amountCents = 0 } = {}) {
  const fee = Number(feeCents) || 0;
  const amount = Number(amountCents) || 0;
  const from = Number(fromPerson);
  // A null setting means no discount, as in the database; 0096 refuses < 2.
  if (fromPerson == null || !Number.isInteger(from) || from < 1) return 0;
  if (fee <= 0 || amount <= 0) return 0;
  const shares = Math.max(0, (Number(people) || 0) - from + 1);
  return shares * Math.min(amount, fee);
}

// THE REFUND RULE (Larry, call of 16 Oct 2026, 3:36 pm; build plan item 6):
// the per-person deposit is not refunded; the rest comes back in full until
// 30 days before the event starts, and half after that. A SUGGESTION the
// registrar can override on the form, never a lock -- the refund form has
// always been free text with a reason, and stays so.
//
// Worked per payment, which is all the form knows: `keep` is the deposit for
// the fee-paying people on the registration, capped at what this payment can
// still refund. If an earlier refund already kept the deposit, the registrar
// adjusts -- the arithmetic is shown so that is a glance, not a guess.
export const REFUND_FULL_UNTIL_DAYS = 30;
export function refundSuggestion({
  startsOn,
  depositCents = 0,
  feePeople = 0,
  refundableCents = 0,
  today = new Date().toISOString().slice(0, 10),
}) {
  if (!startsOn) return null;
  const start = Date.parse(`${startsOn}T00:00:00Z`);
  const now = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(now)) return null;
  const daysBefore = Math.round((start - now) / 86400000);
  const keep = Math.max(0, Math.min(refundableCents, (depositCents ?? 0) * (feePeople ?? 0)));
  const rest = Math.max(0, refundableCents - keep);
  const half = daysBefore < REFUND_FULL_UNTIL_DAYS;
  const suggested = half ? Math.round(rest / 2) : rest;
  return { daysBefore, keep, rest, half, suggested };
}

// A refund still pending after this many days has probably gone wrong -- a
// missed webhook, or a refund Stripe never finished (Lawrence, 26 Oct 2026:
// two bank refunds had sat "pending" since 26 Aug, quietly changing what the
// balance note said the family would owe). A bank refund settles in a few
// business days, so ten calendar days is generous. A flag, never a change to
// the money: the row stays pending until Stripe says otherwise.
export const STALE_REFUND_DAYS = 10;
export function isStaleRefund(refund, now = new Date()) {
  if (!refund || refund.status !== 'pending' || !refund.created_at) return false;
  const age = now.getTime() - new Date(refund.created_at).getTime();
  return age > STALE_REFUND_DAYS * 24 * 60 * 60 * 1000;
}
