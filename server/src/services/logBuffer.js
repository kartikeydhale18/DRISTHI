/**
 * In-memory scan_logs buffer that flushes in batches every 250 ms
 * so logging never steals DB connections from the atomic claim pool.
 */
const buffer = [];
let flushTimer = null;
let flushing = false;

export function enqueueScanLog({ unitId, deviceHash, ipSubnet, verdict }) {
  buffer.push({
    unitId,
    deviceHash,
    ipSubnet,
    verdict,
    scannedAt: new Date(),
  });
}

export async function flushScanLogs(pool) {
  if (flushing || buffer.length === 0) return;
  flushing = true;
  const batch = buffer.splice(0, 500);
  try {
    const unitIds = batch.map((b) => b.unitId);
    const deviceHashes = batch.map((b) => b.deviceHash);
    const ipSubnets = batch.map((b) => b.ipSubnet);
    const verdicts = batch.map((b) => b.verdict);
    const scannedAts = batch.map((b) => b.scannedAt);

    await pool.query(
      `INSERT INTO scan_logs (unit_id, device_hash, ip_subnet, verdict, scanned_at)
       SELECT * FROM UNNEST($1::uuid[], $2::char(64)[], $3::varchar[], $4::varchar[], $5::timestamptz[])`,
      [unitIds, deviceHashes, ipSubnets, verdicts, scannedAts]
    );
  } catch (err) {
    console.error('[LogBuffer Flush Error]', err.message);
  } finally {
    flushing = false;
  }
}

export function startLogFlusher(pool, intervalMs = 250) {
  if (flushTimer) return;
  flushTimer = setInterval(() => {
    flushScanLogs(pool);
  }, intervalMs);
  flushTimer.unref();
}

export function stopLogFlusher() {
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
}
