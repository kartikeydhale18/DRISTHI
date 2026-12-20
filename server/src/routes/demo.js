import crypto from 'node:crypto';
import { Router } from 'express';
import { pool } from '../../db/pool.js';
import { hashDeviceFingerprint, signUnitToken } from '../crypto/ed25519.js';
import { enqueueScanLog } from '../services/logBuffer.js';

const router = Router();
const MODE2_CLONE_THRESHOLD = Number(process.env.MODE2_CLONE_THRESHOLD || 10);

// Gate all /api/demo/* routes strictly when NODE_ENV === 'production'
router.use((_req, res, next) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(404).json({ status: 'error', message: 'Not found' });
  }
  next();
});

/**
 * GET /api/demo/units
 * Returns signed tokens for seeded/available units so the UI & benchmark can test immediately.
 */
router.get('/units', async (_req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT q.unit_id, q.batch_id, q.kid, q.status, q.distinct_device_count,
             b.product_name, b.verification_mode, b.is_recalled, sk.private_key_pem
      FROM qr_units q
      JOIN batches b ON b.id = q.batch_id
      JOIN signing_keys sk ON sk.kid = q.kid
      ORDER BY b.created_at DESC, q.unit_id ASC
      LIMIT 20
    `);

    const units = rows.map((r) => ({
      unit_id: r.unit_id,
      batch_id: r.batch_id,
      product_name: r.product_name,
      verification_mode: r.verification_mode,
      status: r.status,
      is_recalled: r.is_recalled,
      distinct_device_count: r.distinct_device_count,
      token: signUnitToken(
        { uid: r.unit_id, bid: r.batch_id, mode: r.verification_mode },
        r.kid,
        r.private_key_pem
      ),
    }));

    res.json({ status: 'success', units });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/**
 * POST /api/demo/simulate-clone/:unitId
 * Simulates N distinct devices scanning a unit to trigger FLAGGED_CLONE.
 */
router.post('/simulate-clone/:unitId', async (req, res) => {
  const { unitId } = req.params;
  const count = Math.min(Math.max(Number(req.body?.simulated_device_count) || 10, 1), 100);

  try {
    const { rows } = await pool.query(
      `SELECT q.unit_id, q.status, b.verification_mode FROM qr_units q JOIN batches b ON b.id = q.batch_id WHERE q.unit_id = $1`,
      [unitId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ status: 'error', message: 'Unit not found' });
    }
    const prevStatus = rows[0].status;

    const deviceHashes = Array.from({ length: count }, (_, i) =>
      hashDeviceFingerprint(`sim-clone-${unitId}-${Date.now()}-${i}-${crypto.randomUUID()}`)
    );

    await pool.query(
      `INSERT INTO unit_devices (unit_id, device_hash)
       SELECT $1::uuid, d FROM UNNEST($2::char(64)[]) AS d
       ON CONFLICT (unit_id, device_hash) DO NOTHING`,
      [unitId, deviceHashes]
    );

    const { rows: updated } = await pool.query(
      `UPDATE qr_units
       SET distinct_device_count = (SELECT COUNT(*)::int FROM unit_devices WHERE unit_id = $1),
           status = CASE
             WHEN (SELECT COUNT(*) FROM unit_devices WHERE unit_id = $1) >= $2
               OR status IN ('CLAIMED', 'FLAGGED_CLONE')
             THEN 'FLAGGED_CLONE'
             ELSE status
           END
       WHERE unit_id = $1
       RETURNING status, distinct_device_count`,
      [unitId, MODE2_CLONE_THRESHOLD]
    );

    enqueueScanLog({
      unitId,
      deviceHash: deviceHashes[0],
      ipSubnet: '103.21.44.0/24',
      verdict: updated[0].status,
    });

    res.json({
      unit_id: unitId,
      previous_status: prevStatus,
      new_status: updated[0].status,
      distinct_devices_logged: updated[0].distinct_device_count,
    });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/**
 * POST /api/demo/reset-unit/:unitId
 * Resets a unit back to ACTIVE (useful for repeated live demos & benchmarks).
 */
router.post('/reset-unit/:unitId', async (req, res) => {
  const { unitId } = req.params;
  try {
    await pool.query('DELETE FROM unit_devices WHERE unit_id = $1', [unitId]);
    const { rows } = await pool.query(
      `UPDATE qr_units
       SET status = 'ACTIVE', first_device_hash = NULL, first_claimed_at = NULL, distinct_device_count = 0
       WHERE unit_id = $1
       RETURNING unit_id, status`,
      [unitId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ status: 'error', message: 'Unit not found' });
    }
    res.json({ status: 'success', unit: rows[0] });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

export default router;
