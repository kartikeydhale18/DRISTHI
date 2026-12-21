import { Router } from 'express';
import { pool } from '../../db/pool.js';
import {
  anonymizeIpSubnet,
  createClaimNonce,
  createClaimReceipt,
  hashDeviceFingerprint,
  verifyClaimNonce,
  verifyClaimReceipt,
  verifyUnitToken,
} from '../crypto/ed25519.js';
import { enqueueScanLog } from '../services/logBuffer.js';

const router = Router();

const BOT_UA_REGEX =
  /bot|crawler|spider|whatsapp|telegram|facebookexternalhit|slackbot|discordbot|preview|curl|wget|python-requests/i;

const MODE2_CLONE_THRESHOLD = Number(process.env.MODE2_CLONE_THRESHOLD || 10);

async function getBatchLicenses(manufacturerId) {
  const { rows } = await pool.query(
    `SELECT license_type, license_number FROM manufacturer_licenses WHERE manufacturer_id = $1 ORDER BY license_type ASC`,
    [manufacturerId]
  );
  const map = { list: rows };
  for (const r of rows) {
    map[r.license_type.toLowerCase()] = r.license_number;
  }
  return map;
}

/**
 * GET /api/verify/:token
 * Strictly READ-ONLY preview. Validates Ed25519 signature from in-memory keyCache,
 * returns safe product metadata + short-lived (30s) HMAC-signed claim_nonce.
 * NEVER mutates state (protects Mode 1 from link-preview crawlers & prefetchers).
 */
router.get('/verify/:token', async (req, res) => {
  const { token } = req.params;
  const sigResult = verifyUnitToken(token);

  if (!sigResult.valid) {
    return res.status(400).json({
      verdict: 'INVALID_SIGNATURE',
      badge: 'RED',
      message: 'Cryptographic signature verification failed. This QR code may be forged or revoked.',
      reason: sigResult.reason,
    });
  }

  const { uid } = sigResult.payload;

  try {
    const { rows } = await pool.query(
      `SELECT q.unit_id, q.status, q.kid, q.unit_mode, q.unit_label,
              b.id AS batch_id, b.manufacturer_id, b.product_name, b.locked_mrp,
              b.mfg_date, b.expiry_date,
              COALESCE(NULLIF(q.unit_mode, ''), b.verification_mode) AS verification_mode,
              b.reference_image_url,
              b.coa_status, b.coa_url, b.last_lab_test_date, b.last_lab_test_scope,
              b.dispatched_at, b.is_recalled, b.recall_reason,
              m.name AS manufacturer_name
       FROM qr_units q
       JOIN batches b ON b.id = q.batch_id
       JOIN manufacturers m ON m.id = b.manufacturer_id
       WHERE q.unit_id = $1`,
      [uid]
    );

    if (rows.length === 0) {
      return res.status(404).json({
        verdict: 'UNKNOWN_UNIT',
        badge: 'RED',
        message: 'Unit identifier not found in registry.',
      });
    }

    const row = rows[0];
    const licenses = await getBatchLicenses(row.manufacturer_id);
    const claimNonce = createClaimNonce(row.unit_id, 30);

    res.json({
      unit_id: row.unit_id,
      batch_id: row.batch_id,
      verification_mode: row.verification_mode,
      product_name: row.product_name,
      manufacturer_name: row.manufacturer_name,
      locked_mrp: Number(row.locked_mrp),
      mfg_date: row.mfg_date,
      expiry_date: row.expiry_date,
      reference_image_url: row.reference_image_url,
      fssai_license: licenses.fssai || null,
      bis_license: licenses.bis || null,
      cdsco_license: licenses.cdsco || null,
      agmark_license: licenses.agmark || null,
      licenses: licenses.list,
      last_lab_test: row.last_lab_test_date
        ? `${new Date(row.last_lab_test_date).toISOString().slice(0, 10)} (${row.last_lab_test_scope || 'Facility Assay Pass'})`
        : 'Pending Facility Assay',
      coa_status: row.coa_status,
      coa_url: row.coa_url,
      claim_nonce: claimNonce,
    });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/**
 * POST /api/verify/claim
 * Executed by client JS post-render (or benchmark harness).
 * Rejects bot User-Agents, validates Ed25519 signature + 30s claim_nonce,
 * and runs atomic MVCC row-lock state transition.
 */
router.post('/verify/claim', async (req, res) => {
  const ua = req.headers['user-agent'] || '';
  if (BOT_UA_REGEX.test(ua) && !req.headers['x-benchmark-client']) {
    return res.status(403).json({
      status: 'error',
      code: 'BOT_PREFETCH_BLOCKED',
      message: 'Automated preview/bot User-Agents cannot claim units.',
    });
  }

  const { token, claim_nonce, receipt_token } = req.body || {};
  const sigResult = verifyUnitToken(token);
  if (!sigResult.valid) {
    return res.status(400).json({
      verdict: 'INVALID_SIGNATURE',
      badge: 'RED',
      message: 'Cryptographic signature verification failed. This QR code may be forged.',
      reason: sigResult.reason,
    });
  }

  const unitId = sigResult.payload.uid;
  if (!verifyClaimNonce(claim_nonce, unitId)) {
    return res.status(400).json({
      status: 'error',
      code: 'INVALID_OR_EXPIRED_NONCE',
      message: 'Claim nonce is invalid or expired. Please refresh and try again.',
    });
  }

  const rawFingerprint =
    req.headers['x-device-fingerprint'] ||
    req.body?.device_fingerprint ||
    `${ua}|${req.ip}`;
  const deviceHash = hashDeviceFingerprint(String(rawFingerprint));
  const ipSubnet = anonymizeIpSubnet(req.ip);

  try {
    // Check verification_mode & batch metadata quickly
    const { rows: metaRows } = await pool.query(
      `SELECT q.unit_id, q.status, q.first_device_hash, q.first_claimed_at, q.distinct_device_count,
              b.id AS batch_id, b.manufacturer_id, b.product_name, b.locked_mrp, b.mfg_date, b.expiry_date,
              COALESCE(NULLIF(q.unit_mode, ''), b.verification_mode) AS verification_mode,
              b.reference_image_url, b.coa_status, b.coa_url,
              b.last_lab_test_date, b.last_lab_test_scope, b.dispatched_at, b.is_recalled, b.recall_reason,
              m.name AS manufacturer_name, m.audit_status, m.nabl_status
       FROM qr_units q
       JOIN batches b ON b.id = q.batch_id
       JOIN manufacturers m ON m.id = b.manufacturer_id
       WHERE q.unit_id = $1`,
      [unitId]
    );

    if (metaRows.length === 0) {
      return res.status(404).json({
        verdict: 'UNKNOWN_UNIT',
        badge: 'RED',
        message: 'Unit identifier not found.',
      });
    }

    const meta = metaRows[0];
    const licenses = await getBatchLicenses(meta.manufacturer_id);
    const baseProduct = {
      unit_id: meta.unit_id,
      batch_id: meta.batch_id,
      verification_mode: meta.verification_mode,
      product_name: meta.product_name,
      manufacturer_name: meta.manufacturer_name,
      manufacturer_audit_status: meta.audit_status,
      locked_mrp: Number(meta.locked_mrp),
      mfg_date: meta.mfg_date,
      expiry_date: meta.expiry_date,
      reference_image_url: meta.reference_image_url,
      fssai_license: licenses.fssai || null,
      bis_license: licenses.bis || null,
      cdsco_license: licenses.cdsco || null,
      agmark_license: licenses.agmark || null,
      licenses: licenses.list,
      last_lab_test: meta.last_lab_test_date
        ? `${new Date(meta.last_lab_test_date).toISOString().slice(0, 10)} (${meta.last_lab_test_scope || 'Facility Assay Pass'})`
        : 'Pending Facility Assay',
      coa_status: meta.coa_status,
      coa_url: meta.coa_url,
    };

    // --- MODE 1: Burn-on-Buy Atomic Claim ---
    if (meta.verification_mode === 'MODE_1') {
      const { rows: claimedRows } = await pool.query(
        `UPDATE qr_units u
         SET status = 'CLAIMED',
             first_device_hash = $1,
             first_claimed_at = NOW(),
             distinct_device_count = 1
         FROM batches b
         WHERE u.unit_id = $2
           AND u.status = 'ACTIVE'
           AND b.id = u.batch_id
           AND b.is_recalled = false
           AND b.expiry_date >= CURRENT_DATE
         RETURNING u.unit_id, u.first_claimed_at`,
        [deviceHash, unitId]
      );

      if (claimedRows.length === 1) {
        // First genuine claim!
        const receipt = createClaimReceipt(unitId, deviceHash);
        res.cookie(`claim_receipt_${unitId}`, receipt, {
          httpOnly: true,
          sameSite: 'lax',
          secure: process.env.NODE_ENV === 'production',
          maxAge: 365 * 24 * 60 * 60 * 1000,
        });

        enqueueScanLog({
          unitId,
          deviceHash,
          ipSubnet,
          verdict: 'GENUINE_FIRST_SCAN',
        });

        const isSuspended = meta.audit_status === 'SUSPENDED';
        return res.status(200).json({
          verdict: isSuspended ? 'MANUFACTURER_SUSPENDED_CAUTION' : 'GENUINE_FIRST_SCAN',
          badge: isSuspended ? 'AMBER' : 'GREEN',
          message: isSuspended
            ? 'Code Verified, but Manufacturer License is Currently Suspended — Inspect packaging & seal carefully.'
            : 'Code Verified — Confirm packaging matches photo.',
          first_claimed_at: claimedRows[0].first_claimed_at,
          claim_receipt_token: receipt,
          ...baseProduct,
        });
      }

      // 0 rows updated — determine exact root cause
      if (meta.is_recalled || meta.status === 'RECALLED') {
        enqueueScanLog({ unitId, deviceHash, ipSubnet, verdict: 'RECALLED' });
        return res.status(200).json({
          verdict: 'RECALLED',
          badge: 'RED',
          message: `BATCH RECALLED: ${meta.recall_reason || 'Do not consume. Return to point of purchase.'}`,
          ...baseProduct,
        });
      }

      if (new Date(meta.expiry_date).setHours(23, 59, 59, 999) < Date.now() || meta.status === 'EXPIRED') {
        enqueueScanLog({ unitId, deviceHash, ipSubnet, verdict: 'EXPIRED' });
        return res.status(200).json({
          verdict: 'EXPIRED',
          badge: 'RED',
          message: 'Warning: This product batch has passed its factory-locked expiry date.',
          ...baseProduct,
        });
      }

      if (meta.status === 'GENERATED') {
        enqueueScanLog({ unitId, deviceHash, ipSubnet, verdict: 'PRE_DISPATCH_ANOMALY' });
        return res.status(200).json({
          verdict: 'PRE_DISPATCH_ANOMALY',
          badge: 'AMBER',
          message: 'Elevated Scan Activity — Unit not yet marked dispatched from factory. Inspect Packaging Carefully.',
          ...baseProduct,
        });
      }

      // Check signed Claim Receipt cookie / fallback token OR exact same device hash
      const cookieReceipt = req.cookies?.[`claim_receipt_${unitId}`] || receipt_token;
      const verifiedReceipt = verifyClaimReceipt(cookieReceipt, unitId);
      if (verifiedReceipt || meta.first_device_hash === deviceHash) {
        enqueueScanLog({ unitId, deviceHash, ipSubnet, verdict: 'ALREADY_VERIFIED_SAME_DEVICE' });
        return res.status(200).json({
          verdict: 'ALREADY_VERIFIED_SAME_DEVICE',
          badge: 'NEUTRAL',
          message: 'Already Verified on This Device.',
          first_claimed_at: meta.first_claimed_at,
          ...baseProduct,
        });
      }

      // Otherwise: Clone intercepted! Mark FLAGGED_CLONE if still CLAIMED
      await pool.query(
        `UPDATE qr_units SET status = 'FLAGGED_CLONE', distinct_device_count = distinct_device_count + 1
         WHERE unit_id = $1 AND status IN ('CLAIMED', 'FLAGGED_CLONE')`,
        [unitId]
      );

      enqueueScanLog({ unitId, deviceHash, ipSubnet, verdict: 'FLAGGED_CLONE' });
      return res.status(409).json({
        verdict: 'FLAGGED_CLONE',
        badge: 'RED',
        message: 'Warning: This high-security code was previously claimed by another device.',
        first_claimed_at: meta.first_claimed_at,
        ...baseProduct,
      });
    }

    // --- MODE 2: Open QR (Multi-Tiered Verdict Bands + Short-Circuiting CTE) ---
    if (meta.is_recalled || meta.status === 'RECALLED') {
      enqueueScanLog({ unitId, deviceHash, ipSubnet, verdict: 'RECALLED' });
      return res.status(200).json({
        verdict: 'RECALLED',
        badge: 'RED',
        message: `BATCH RECALLED: ${meta.recall_reason || 'Do not consume.'}`,
        ...baseProduct,
      });
    }

    if (new Date(meta.expiry_date).setHours(23, 59, 59, 999) < Date.now()) {
      enqueueScanLog({ unitId, deviceHash, ipSubnet, verdict: 'EXPIRED' });
      return res.status(200).json({
        verdict: 'EXPIRED',
        badge: 'RED',
        message: 'Warning: This product batch has passed its factory-locked expiry date.',
        ...baseProduct,
      });
    }

    // Short-circuit if already FLAGGED_CLONE
    if (meta.status === 'FLAGGED_CLONE') {
      enqueueScanLog({ unitId, deviceHash, ipSubnet, verdict: 'FLAGGED_CLONE' });
      return res.status(409).json({
        verdict: 'FLAGGED_CLONE',
        badge: 'RED',
        message: 'Warning: High Scan Velocity / Suspected Mass-Cloned Code.',
        distinct_device_count: meta.distinct_device_count,
        ...baseProduct,
      });
    }

    // Single atomic CTE: insert distinct device ON CONFLICT DO NOTHING, then conditionally update qr_units
    const { rows: cteRows } = await pool.query(
      `WITH ins AS (
         INSERT INTO unit_devices (unit_id, device_hash)
         SELECT $1::uuid, $2::char(64)
         WHERE EXISTS (
           SELECT 1 FROM qr_units WHERE unit_id = $1::uuid AND status != 'FLAGGED_CLONE'
         )
         ON CONFLICT (unit_id, device_hash) DO NOTHING
         RETURNING unit_id
       ),
       upd AS (
         UPDATE qr_units
         SET distinct_device_count = distinct_device_count + (SELECT COUNT(*) FROM ins),
             status = CASE
               WHEN distinct_device_count + (SELECT COUNT(*) FROM ins) >= $3 THEN 'FLAGGED_CLONE'
               ELSE status
             END
         WHERE unit_id = $1::uuid AND status != 'FLAGGED_CLONE'
         RETURNING status, distinct_device_count
       )
       SELECT
         COALESCE((SELECT status FROM upd), (SELECT status FROM qr_units WHERE unit_id = $1::uuid)) AS status,
         COALESCE((SELECT distinct_device_count FROM upd), (SELECT distinct_device_count FROM qr_units WHERE unit_id = $1::uuid)) AS distinct_device_count`,
      [unitId, deviceHash, MODE2_CLONE_THRESHOLD]
    );

    const { status: newStatus, distinct_device_count: count } = cteRows[0];

    if (newStatus === 'FLAGGED_CLONE' || count >= MODE2_CLONE_THRESHOLD) {
      enqueueScanLog({ unitId, deviceHash, ipSubnet, verdict: 'FLAGGED_CLONE' });
      return res.status(409).json({
        verdict: 'FLAGGED_CLONE',
        badge: 'RED',
        message: `Warning: High Scan Velocity / Suspected Mass-Cloned Code (${count} distinct devices).`,
        distinct_device_count: count,
        ...baseProduct,
      });
    }

    if (count >= 4) {
      enqueueScanLog({ unitId, deviceHash, ipSubnet, verdict: 'ELEVATED_SCAN_ACTIVITY' });
      return res.status(200).json({
        verdict: 'ELEVATED_SCAN_ACTIVITY',
        badge: 'AMBER',
        message: `Elevated Scan Activity (${count} distinct devices) — Inspect Packaging Carefully.`,
        distinct_device_count: count,
        ...baseProduct,
      });
    }

    const isSuspended = meta.audit_status === 'SUSPENDED';
    enqueueScanLog({
      unitId,
      deviceHash,
      ipSubnet,
      verdict: isSuspended ? 'MANUFACTURER_SUSPENDED_CAUTION' : 'GENUINE_OPEN_PACK',
    });
    return res.status(200).json({
      verdict: isSuspended ? 'MANUFACTURER_SUSPENDED_CAUTION' : 'GENUINE_OPEN_PACK',
      badge: isSuspended ? 'AMBER' : 'GREEN',
      message: isSuspended
        ? `Open-pack QR (${count} device${count === 1 ? '' : 's'}), but Manufacturer License is Currently Suspended — Inspect packaging carefully.`
        : `Genuine — Open-pack QR, scanned by ${count} device${count === 1 ? '' : 's'}.`,
      distinct_device_count: count,
      ...baseProduct,
    });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

export default router;
