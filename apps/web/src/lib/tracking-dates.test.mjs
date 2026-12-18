import { test } from 'node:test';
import assert from 'node:assert/strict';
import { colombiaDate, historyDateBounds, historyDateOptions } from '../components/tracking/tracking-dates.ts';

test('shows today first and lists the previous 30 Colombian calendar dates', () => {
  const today = colombiaDate(Date.parse('2026-01-01T04:59:59.000Z'));
  assert.equal(today, '2025-12-31');
  assert.equal(colombiaDate(Date.parse('2026-01-01T05:00:00.000Z')), '2026-01-01');
  const options = historyDateOptions(today);
  assert.deepEqual(options[0], { value: '2025-12-31', label: 'Hoy' });
  assert.equal(options[1].value, '2025-12-30');
  assert.equal(options.at(-1).value, '2025-12-01');
  assert.equal(options.length, 31);
});

test('queries from Colombian midnight to the current time or the end of the selected date', () => {
  const now = Date.parse('2026-12-19T01:20:00.000Z');
  const today = historyDateBounds('2026-12-18', now);
  assert.equal(new Date(today.start).toISOString(), '2026-12-18T05:00:00.000Z');
  assert.equal(today.end, now);
  const previous = historyDateBounds('2026-12-17', now);
  assert.equal(new Date(previous.start).toISOString(), '2026-12-17T05:00:00.000Z');
  assert.equal(new Date(previous.end).toISOString(), '2026-12-18T04:59:59.999Z');
});
