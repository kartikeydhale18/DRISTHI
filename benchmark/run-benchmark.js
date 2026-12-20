/**
 * DRISTHI Phase 3 Concurrency Benchmark Harness
 * Fires 500 concurrent requests with 500 distinct device fingerprints
 * against a single Mode 1 unit to verify:
 *   - 1 GENUINE_FIRST_SCAN (200 OK)
 *   - 499 FLAGGED_CLONE (409 Conflict)
 *   - 0 double-claims
 *   - p50, p95, p99 latency distributions
 */
import crypto from 'node:crypto';

const BASE_URL = process.env.DRISTHI_URL || 'http://localhost:3000';
const CONCURRENCY = Number(process.env.BENCH_CONCURRENCY || 500);

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

async function run() {
  console.log(`[Benchmark] Target: ${BASE_URL} | Concurrency: ${CONCURRENCY}`);

  // 1. Fetch a Mode 1 demo unit
  const unitsRes = await fetch(`${BASE_URL}/api/demo/units`);
  if (!unitsRes.ok) {
    throw new Error(`Failed to fetch demo units: ${unitsRes.status}`);
  }
  const { units } = await unitsRes.json();
  const mode1Unit = units.find((u) => u.verification_mode === 'MODE_1');
  if (!mode1Unit) {
    throw new Error('No MODE_1 unit found in /api/demo/units');
  }

  // 2. Reset unit to ACTIVE so benchmark starts clean
  await fetch(`${BASE_URL}/api/demo/reset-unit/${mode1Unit.unit_id}`, { method: 'POST' });

  // 3. Get 500 preview nonces (or 1 preview per request to simulate real flow)
  const previewRes = await fetch(`${BASE_URL}/api/verify/${encodeURIComponent(mode1Unit.token)}`);
  if (!previewRes.ok) {
    throw new Error(`Preview failed: ${previewRes.status}`);
  }
  const { claim_nonce } = await previewRes.json();

  console.log(`[Benchmark] Firing ${CONCURRENCY} concurrent claims against unit ${mode1Unit.unit_id}...`);
  const latencies = [];
  let genuineCount = 0;
  let cloneCount = 0;
  let otherCount = 0;

  const t0 = performance.now();

  const tasks = Array.from({ length: CONCURRENCY }, async (_, i) => {
    const fp = `bench-device-${i}-${crypto.randomUUID()}`;
    const reqStart = performance.now();
    try {
      const res = await fetch(`${BASE_URL}/api/verify/claim`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-device-fingerprint': fp,
          'x-benchmark-client': 'true',
        },
        body: JSON.stringify({
          token: mode1Unit.token,
          claim_nonce,
        }),
      });
      const data = await res.json();
      const elapsed = performance.now() - reqStart;
      latencies.push(elapsed);

      if (res.status === 200 && data.verdict === 'GENUINE_FIRST_SCAN') {
        genuineCount++;
      } else if (res.status === 409 && data.verdict === 'FLAGGED_CLONE') {
        cloneCount++;
      } else {
        otherCount++;
      }
    } catch {
      otherCount++;
    }
  });

  await Promise.all(tasks);
  const totalMs = performance.now() - t0;

  latencies.sort((a, b) => a - b);
  const summary = {
    concurrency: CONCURRENCY,
    total_wall_time_ms: Number(totalMs.toFixed(2)),
    genuine_first_scan: genuineCount,
    flagged_clone: cloneCount,
    other_responses: otherCount,
    double_claims: Math.max(0, genuineCount - 1),
    p50_ms: Number(percentile(latencies, 50).toFixed(2)),
    p95_ms: Number(percentile(latencies, 95).toFixed(2)),
    p99_ms: Number(percentile(latencies, 99).toFixed(2)),
    max_ms: Number((latencies[latencies.length - 1] || 0).toFixed(2)),
  };

  console.log('\n=== DRISTHI 500-Scan Concurrency Benchmark Results ===');
  console.table(summary);

  if (summary.genuine_first_scan === 1 && summary.flagged_clone === CONCURRENCY - 1 && summary.double_claims === 0) {
    console.log('PASS: Exactly 1 CLAIMED, 499 FLAGGED_CLONE, 0 double-claims.');
  } else {
    console.error('FAIL: Unexpected claim distribution!');
    process.exitCode = 1;
  }
}

run().catch((err) => {
  console.error('[Benchmark Error]', err);
  process.exit(1);
});
