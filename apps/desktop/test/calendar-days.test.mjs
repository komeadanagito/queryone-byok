//! Verifies the dashboard calendar independently of the active chart.
import assert from 'node:assert/strict';
import test from 'node:test';
const bucket = (over = {}) => ({
  bucket_start_ms: 0,
  input_tokens: 0,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  output_tokens: 0,
  calls: 0,
  failed_calls: 0,
  avg_ttft_ms: null,
  output_tokens_per_second: null,
  costs: [],
  ...over,
});


test('the annual heatmap keeps past activity when the selected chart covers only the last hour', async () => {
  const { calendarDays } = await import('../src/features/home/charts/calendarDays.ts');
  const end = Date.UTC(2026,11,26);
  const days = calendarDays([bucket({bucket_start_ms: Date.UTC(2026,1,1),cache_read_tokens:123})],end);
  assert.equal(days.length,365);
  assert.equal(days.at(-1).date,'2026-12-25');
  assert.equal(days.find(day=>day.date==='2026-02-01').tokens,123);
});

test('resizing the year grid never starts hundreds of colour tweens and reduced motion snaps immediately', async () => {
  const { cellPaint } = await import('../src/features/home/charts/calendarDays.ts');
  assert.equal(cellPaint(2,2,false),'keep');
  assert.equal(cellPaint(1,2,true),'snap');
  assert.equal(cellPaint(1,2,false),'animate');
});

test('a refresh keeps the current gauge instead of replaying it from zero and respects reduced motion', async () => {
  const { readFileSync } = await import('node:fs');
  const home = (file) => readFileSync(new URL('../src/features/home/'+file,import.meta.url),'utf8');
  assert.doesNotMatch(home('metrics/CacheHitRateChart.tsx'), /setDisplayedPercentage\(0\)/);
  assert.doesNotMatch(home('charts/EChart.tsx'), /notMerge: true/);
  assert.match(home('charts/EChart.tsx'), /prefers-reduced-motion/);
  assert.match(home('overview/OverviewTimeRangeFilter.module.scss'),/linear\(0,/);
});

test('one month never rolls into the current month when the prior month is shorter', async () => {
  const { presetRange } = await import('../src/features/home/overview/presetRange.ts');
  for (const [year, month, day, expected] of [
    [2026, 3, 31, 28], [2024, 3, 30, 29], [2026, 5, 31, 30], [2026, 1, 31, 31], [2026, 12, 15, 15],
  ]) {
    const now = new Date(year, month - 1, day, 15, 42);
    const range = presetRange('month', now);
    assert.equal(range.startMs, new Date(year, month - 2, expected, 15, 42).getTime());
    assert.equal(range.endMs, new Date(year, month - 1, day, 15, 42).getTime());
  }
});
