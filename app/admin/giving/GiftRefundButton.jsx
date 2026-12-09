'use client';

// Refund an online gift from the Giving page (0194). Always the whole gift,
// always with a reason. For a monthly gift that is still running, staff can
// stop the monthly gift in the same step. The server action and the database
// both check Giving write; this only asks the questions.

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Notice from '@/components/Notice';
import { refundGift } from './actions';

const STOPPED_WORDS = {
  stopped: ' The monthly gift is stopped too; the donor will get an email saying so.',
  already: ' The monthly gift had already stopped.',
  failed: ' The monthly gift could NOT be stopped. Stop it in Stripe, or try again from the Monthly gifts page.',
};

export default function GiftRefundButton({ giftId, amountLabel, method, monthlyRunning }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [stopMonthly, setStopMonthly] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [pending, start] = useTransition();
  // `pending` changes only on the next render; this turns a quick second
  // click away at once (the database refuses it as well).
  const inFlight = useRef(false);

  const where = method === 'bank_transfer' ? 'bank account' : 'card';

  function submit(e) {
    e.preventDefault();
    if (inFlight.current) return;
    setError('');
    if (reason.trim().length < 5) {
      setError('Please give a short reason for the refund.');
      return;
    }
    inFlight.current = true;
    start(async () => {
      const res = await refundGift({ giftId, reason, stopMonthly: monthlyRunning && stopMonthly });
      inFlight.current = false;
      if (!res?.ok) {
        setError(res?.error || 'The refund did not go through.');
        return;
      }
      const when =
        res.refundStatus === 'succeeded'
          ? 'Stripe will confirm it in a minute or so, and the gift will then read Refunded.'
          : 'A refund to a bank account takes a few days; the gift will read Refunded once Stripe confirms it.';
      setDone(`Refund sent to the donor’s ${where}. ${when}${res.stopped ? STOPPED_WORDS[res.stopped] ?? '' : ''}`);
      setOpen(false);
      router.refresh();
    });
  }

  if (done) {
    return (
      <Notice tone={done.includes('could NOT') ? 'warn' : 'ok'} className="mt-1 w-full">
        {done}
      </Notice>
    );
  }

  if (!open) {
    return (
      <button type="button" className="btn-outline btn-xs" onClick={() => setOpen(true)}>
        Refund…
      </button>
    );
  }

  return (
    <form onSubmit={submit} className="mt-1 w-full rounded-sm border border-red-200 bg-red-50/40 p-3">
      <p className="mb-2 text-sm">
        This sends the whole gift, <strong>{amountLabel}</strong>, back to the donor’s {where}. It can’t be undone,
        and the gift comes off their year-end statement. Once Stripe confirms it, the donor gets an email saying so
        (your reason is not in it).
      </p>
      <label className="block">
        <span className="field-label">Reason (staff only)</span>
        <input
          type="text"
          className="field-sm"
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
          placeholder="For example: donor asked, gave twice by mistake"
          autoFocus
        />
      </label>
      {monthlyRunning && (
        <label className="mt-2 flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={stopMonthly}
            onChange={(e) => setStopMonthly(e.target.checked)}
          />
          <span>Also stop this monthly gift now (no more charges; the donor is emailed)</span>
        </label>
      )}
      {error && (
        <Notice tone="error" className="mt-2">
          {error}
        </Notice>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="submit" className="btn-danger btn-sm" disabled={pending}>
          {pending ? 'Refunding…' : `Refund ${amountLabel}`}
        </button>
        <button
          type="button"
          className="btn-outline btn-sm"
          disabled={pending}
          onClick={() => {
            setOpen(false);
            setError('');
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
