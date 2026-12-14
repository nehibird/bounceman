// Recurring money that leaves the account on a schedule: storage rent, the loan
// repayment to Reagan, personal rent. Every one of them reduces what is safe to
// spend, but they are NOT all expenses:
//
//   expense    real business cost, books to the expenses table   (storage)
//   liability  repays a debt whose asset was already expensed    (Reagan's $200)
//   draw       owner's personal money leaving the business       (rent)
//
// Booking a liability repayment as an expense would expense the same $3,500 of
// inflatables twice over 18 months. Booking a draw as an expense would deduct a
// personal cost on a business return. Both are wrong, and both would still be
// wrong if they made safe-to-spend look better.
'use strict';

const crypto = require('crypto');

const KINDS = ['expense', 'liability', 'draw'];

// How far from the due day a bank debit may sit and still be this month's payment.
// Measured against the real history: storage is due on the 10th and has arrived on the
// 1st, the 3rd and the 11th; the loan repayments are due on the 1st and have landed on
// the 4th and the 7th. Twelve covers all of them and still cannot reach a neighbouring
// month -- due dates are 28+ days apart, so two 12-day windows never overlap and a
// transaction can belong to at most one period.
const MATCH_WINDOW_DAYS = 12;
// Half a cent. Amounts are stored as REAL, so == is not safe.
const CENT = 0.005;

function monthOf(date) {
  return String(date).slice(0, 7);
}

function addMonths(period, n) {
  const [y, m] = period.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

// The calendar day this obligation falls due in `period`.
function dueDate(o, period) {
  return period + '-' + String(o.day_of_month).padStart(2, '0');
}

function listActive(db) {
  return db.prepare('SELECT * FROM recurring_obligations WHERE active = 1 ORDER BY day_of_month, name').all();
}

function isPaid(db, obligationId, period) {
  return !!db.prepare('SELECT 1 FROM recurring_payments WHERE obligation_id = ? AND period = ?')
    .get(obligationId, period);
}

function inWindow(o, period) {
  if (o.start_month && period < o.start_month) return false;
  if (o.end_month && period > o.end_month) return false;
  return true;
}

// The earliest period this obligation still owes. Looks back two months so a
// genuinely missed payment keeps being reserved instead of silently vanishing,
// and forward one so paying this month's storage does not make safe-to-spend
// jump up right before next month's is due.
function nextUnpaidPeriod(db, o, today) {
  const cur = monthOf(today);
  for (let i = -2; i <= 1; i++) {
    const p = addMonths(cur, i);
    if (!inWindow(o, p)) continue;
    if (!isPaid(db, o.id, p)) return p;
  }
  return null;
}

// Bank debits that look like this obligation's payment for `period`.
//
// Added 2026-12-14 (R42). Until then nothing in the app compared these two tables, so
// three December obligations showed as overdue and held $776.67 back from Safe to Spend
// while every one of the payments was already sitting in bank_transactions:
// `FNBOK/P2P Regan Reese` -$200.00, `FNBOK/P2P Max and Kim Ree` -$416.67 and
// `CASH APP*AMBER HOWARD` -$160.00. The data to answer "has this been paid" arrived every
// morning at 06:30 and was never consulted.
//
// Matched on amount and date only. The PAYEE IS DELIBERATELY NOT MATCHED: the obligations
// table has nowhere to record one, and a $160 debit to Amber Howard is the storage rent
// only because the payee says so. The description comes back with the match so a human
// recognises it, and confirming stays a click -- this must never auto-mark.
function bankMatches(db, o, period) {
  if (!period) return [];
  const due = dueDate(o, period);
  const amount = Math.round((parseFloat(o.amount) || 0) * 100) / 100;
  if (amount <= 0) return [];
  return db.prepare(`
    SELECT t.id, t.posted_date, t.description, t.amount, a.name AS account
    FROM bank_transactions t
    LEFT JOIN bank_accounts a ON a.id = t.account_id
    WHERE t.amount < 0
      AND t.pending = 0
      AND ABS(ABS(t.amount) - ?) < ?
      AND ABS(julianday(t.posted_date) - julianday(?)) <= ?
    ORDER BY ABS(julianday(t.posted_date) - julianday(?))
  `).all(amount, CENT, due, MATCH_WINDOW_DAYS, due);
}

// What every active obligation still owes, with enough detail for the dashboard
// to explain the number instead of just showing a smaller one.
function reserved(db, today) {
  const now = today || new Date().toISOString().slice(0, 10);
  const cur = monthOf(now);
  const day = Number(String(now).slice(8, 10));
  const items = [];
  let total = 0;

  for (const o of listActive(db)) {
    const period = nextUnpaidPeriod(db, o, now);
    if (!period) continue;
    const amount = Math.round((parseFloat(o.amount) || 0) * 100) / 100;
    const overdue = period < cur || (period === cur && day > o.day_of_month);
    items.push({
      id: o.id, name: o.name, kind: o.kind, amount, period,
      day_of_month: o.day_of_month, overdue,
      payment_method: o.payment_method || null
    });
    total += amount;
  }
  return { total: Math.round(total * 100) / 100, items };
}

// An expense row the bank importer already created for this same payment, which markPaid
// should adopt rather than write a second one beside.
//
// R42: storage is paid by Cash App, and cron-bank-sync's catFor() maps every CASH APP
// description to 'labor' as crew wages -- so the rent imports as a labor expense and
// markPaid then inserted another $160 as storage. November 2026 is in exactly that state:
// expense 6f46e160 (markPaid) beside ccimport-plaid-negdQD..., which carries the
// importer's own "REVIEW: possible duplicate" note raised on 2026-11-10 and never
// resolved. Only auto-imported rows are adoptable: a hand-entered expense may legitimately
// be a different purchase of the same size, and one already claimed by another period is
// not available.
function adoptableExpense(db, amount, paidDate) {
  return db.prepare(`
    SELECT e.id, e.category, e.vendor, e.description, e.notes
    FROM expenses e
    WHERE e.id LIKE 'ccimport-%'
      AND ABS(e.amount - ?) < ?
      AND ABS(julianday(e.date) - julianday(?)) <= ?
      AND NOT EXISTS (SELECT 1 FROM recurring_payments rp WHERE rp.expense_id = e.id)
    ORDER BY ABS(julianday(e.date) - julianday(?))
    LIMIT 1
  `).get(amount, CENT, paidDate, MATCH_WINDOW_DAYS, paidDate);
}

// Record a payment. Only kind='expense' touches the expenses table — see the
// note at the top of this file for why the other two must not.
function markPaid(db, obligationId, period, opts) {
  const o = db.prepare('SELECT * FROM recurring_obligations WHERE id = ?').get(obligationId);
  if (!o) throw new Error('No such obligation: ' + obligationId);
  if (isPaid(db, obligationId, period)) throw new Error(o.name + ' is already marked paid for ' + period);

  const options = opts || {};
  const paidDate = options.paid_date || new Date().toISOString().slice(0, 10);
  const amount = options.amount != null ? parseFloat(options.amount) : parseFloat(o.amount);
  let expenseId = null;
  let adopted = false;

  const run = db.transaction(() => {
    if (o.kind === 'expense') {
      const existing = adoptableExpense(db, amount, paidDate);
      if (existing) {
        // Adopt it: the bank's own description is the better provenance, so that is kept
        // and only the category and vendor are corrected to the obligation's.
        adopted = true;
        expenseId = existing.id;
        const keep = existing.notes ? existing.notes + ' | ' : '';
        db.prepare('UPDATE expenses SET category = ?, vendor = ?, notes = ? WHERE id = ?')
          .run(o.category || 'other', o.name,
            keep + 'Adopted by recurring obligation ' + o.id + ' for ' + period
              + ' (imported as ' + (existing.category || 'uncategorised')
              + ' from "' + (existing.vendor || 'unknown') + '")',
            existing.id);
      } else {
        expenseId = crypto.randomUUID();
        db.prepare(`INSERT INTO expenses (id, date, category, vendor, description, amount, payment_method, notes)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(expenseId, paidDate, o.category || 'other', o.name,
            o.name + ' — ' + period, amount, options.payment_method || o.payment_method || null,
            'Recurring obligation ' + o.id + ' for ' + period);
      }
    }
    db.prepare(`INSERT INTO recurring_payments (id, obligation_id, period, amount, paid_date, expense_id)
                VALUES (?, ?, ?, ?, ?, ?)`)
      .run(crypto.randomUUID(), obligationId, period, amount, paidDate, expenseId);
  });
  run();
  return { expenseId, amount, period, adopted };
}

// Remaining balance on a liability-kind obligation (the loan from Reagan).
function liabilityBalance(db, obligationId) {
  const o = db.prepare('SELECT * FROM recurring_obligations WHERE id = ?').get(obligationId);
  if (!o || o.kind !== 'liability') return null;
  const principal = parseFloat(o.principal) || 0;
  const paid = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM recurring_payments WHERE obligation_id = ?')
    .get(obligationId).s;
  return Math.round((principal - paid) * 100) / 100;
}

module.exports = {
  KINDS, MATCH_WINDOW_DAYS, reserved, markPaid, listActive, isPaid, nextUnpaidPeriod,
  liabilityBalance, addMonths, monthOf, dueDate, bankMatches, adoptableExpense
};
