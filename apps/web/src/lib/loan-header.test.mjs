import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../app/employees/[employeeId]/loans/loans.module.css', import.meta.url), 'utf8');
const summaryCss = readFileSync(new URL('../app/employees/loans/loans.module.css', import.meta.url), 'utf8');

test('summary loan sticky header and cells override translucent glass table styles', () => {
  assert.match(summaryCss, /\.summaryCard \.summaryTable thead,\s*\.summaryCard \.summaryTable thead th\s*\{\s*background:\s*var\(--mantine-color-body\);/);
});

test('embedded loan sticky header and cells have an opaque background above scrolling rows', () => {
  assert.match(css, /\.embeddedLedger \.movementsTable thead,\s*\.embeddedLedger \.movementsTable thead th\s*\{\s*background:\s*var\(--mantine-color-body\);/);
  assert.match(css, /\.embeddedLedger \.movementsTable thead th\s*\{\s*color:\s*var\(--mantine-color-text\);/);
});

test('standalone loan table uses the theme surface', () => {
  assert.match(css, /\.movementsTable thead th\s*\{\s*background:\s*var\(--mantine-color-body\);/);
});

test('embedded loan ledger clips the sticky header to rounded upper corners only', () => {
  assert.match(css, /\.ledgerBody\s*\{[^}]*overflow:\s*hidden;/);
  assert.match(css, /\.embeddedLedger\s*\{[^}]*border-radius:\s*var\(--mantine-radius-md\) var\(--mantine-radius-md\) 0 0;/);
});
