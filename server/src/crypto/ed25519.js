import crypto from 'node:crypto';

/**
 * In-memory Ed25519 key registry: kid -> { kid, manufacturer_id, publicKey, public_key_pem, status, valid_from, valid_to }
 * Enables < 0.2 ms signature verification without hitting PostgreSQL.
 */
export const keyCache = new Map();

export function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return buf.toString('base64url');
}

export function base64UrlDecode(str) {
  return Buffer.from(str, 'base64url');
}

/**
 * Generate an Ed25519 keypair and a 4-byte hex kid (8 hex chars).
 */
export function generateEd25519KeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const kid = crypto.randomBytes(4).toString('hex');
  return { kid, publicKeyPem: publicKey, privateKeyPem: privateKey };
}

/**
 * Load all non-revoked signing keys from PostgreSQL into the in-memory Map.
 */
export async function loadKeyCache(pool) {
  const { rows } = await pool.query(
    `SELECT kid, manufacturer_id, public_key_pem, status, valid_from, valid_to
     FROM signing_keys
     WHERE status IN ('ACTIVE', 'ROTATED')`
  );
  keyCache.clear();
  for (const row of rows) {
    keyCache.set(row.kid, {
      ...row,
      publicKey: crypto.createPublicKey(row.public_key_pem),
    });
  }
  return keyCache.size;
}

/**
 * Sign a unit payload into a compact JWS string: header.payload.signature
 * Header: {"alg":"EdDSA","kid":"<4-byte-hex>"}
 */
export function signUnitToken(payload, kid, privateKeyPem) {
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'EdDSA', kid }));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = crypto.sign(null, Buffer.from(signingInput), privateKeyPem);
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

/**
 * Verify a compact JWS token purely in memory (< 0.2 ms).
 * Returns { valid: true, header, payload } or { valid: false, reason }.
 */
export function verifyUnitToken(token) {
  if (!token || typeof token !== 'string') {
    return { valid: false, reason: 'MISSING_TOKEN' };
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    return { valid: false, reason: 'MALFORMED_JWS' };
  }
  const [headerB64, payloadB64, sigB64] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(base64UrlDecode(headerB64).toString('utf8'));
    payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
  } catch {
    return { valid: false, reason: 'INVALID_JWS_JSON' };
  }

  if (header.alg !== 'EdDSA' || !header.kid) {
    return { valid: false, reason: 'UNSUPPORTED_ALG_OR_KID' };
  }

  const keyEntry = keyCache.get(header.kid);
  if (!keyEntry || keyEntry.status === 'REVOKED') {
    return { valid: false, reason: 'UNKNOWN_OR_REVOKED_KID' };
  }

  const now = Date.now();
  if (now > new Date(keyEntry.valid_to).getTime()) {
    return { valid: false, reason: 'EXPIRED_SIGNING_KEY' };
  }

  try {
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`);
    const sigBuf = base64UrlDecode(sigB64);
    const ok = crypto.verify(null, signingInput, keyEntry.publicKey, sigBuf);
    if (!ok) {
      return { valid: false, reason: 'INVALID_SIGNATURE' };
    }
  } catch {
    return { valid: false, reason: 'SIGNATURE_VERIFY_ERROR' };
  }

  if (!payload.uid || !payload.bid) {
    return { valid: false, reason: 'MISSING_UNIT_CLAIMS' };
  }

  return { valid: true, header, payload };
}

const NONCE_SECRET =
  process.env.CLAIM_NONCE_SECRET || 'dristhi_dev_nonce_secret_change_me_32bytes';
const RECEIPT_SECRET =
  process.env.CLAIM_RECEIPT_SECRET || 'dristhi_dev_receipt_secret_change_me_32bytes';
const DEVICE_SALT =
  process.env.DEVICE_HASH_SALT || 'dristhi_dpdp_device_salt_2026';

/**
 * Create a short-lived (30s) HMAC-SHA256 claim nonce bound to unit_id.
 */
export function createClaimNonce(unitId, ttlSeconds = 30) {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const data = `${unitId}.${exp}`;
  const sig = crypto
    .createHmac('sha256', NONCE_SECRET)
    .update(data)
    .digest('base64url');
  return `${data}.${sig}`;
}

export function verifyClaimNonce(nonce, expectedUnitId) {
  if (!nonce || typeof nonce !== 'string') return false;
  const parts = nonce.split('.');
  if (parts.length !== 3) return false;
  const [unitId, expStr, sig] = parts;
  if (unitId !== expectedUnitId) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || Math.floor(Date.now() / 1000) > exp) {
    return false;
  }
  const expectedSig = crypto
    .createHmac('sha256', NONCE_SECRET)
    .update(`${unitId}.${expStr}`)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Create a signed first-party Claim Receipt for a unit + device_hash.
 */
export function createClaimReceipt(unitId, deviceHash) {
  const payloadB64 = base64UrlEncode(
    JSON.stringify({ uid: unitId, dh: deviceHash, iat: Date.now() })
  );
  const sig = crypto
    .createHmac('sha256', RECEIPT_SECRET)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifyClaimReceipt(receipt, expectedUnitId) {
  if (!receipt || typeof receipt !== 'string') return null;
  const parts = receipt.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', RECEIPT_SECRET)
    .update(payloadB64)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
    if (parsed.uid !== expectedUnitId) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * DPDP Act 2023 compliant salted SHA-256 device fingerprint hash (64 hex chars).
 */
export function hashDeviceFingerprint(rawFingerprint) {
  const val = rawFingerprint || 'anonymous-client';
  return crypto
    .createHash('sha256')
    .update(`${DEVICE_SALT}:${val}`)
    .digest('hex');
}

/**
 * Anonymize IP to /24 subnet for IPv4 or /48 for IPv6.
 */
export function anonymizeIpSubnet(ip) {
  if (!ip) return '0.0.0.0/24';
  const clean = ip.replace(/^::ffff:/, '');
  if (clean === '::1' || clean === '127.0.0.1') return '127.0.0.0/24';
  if (clean.includes('.')) {
    const octets = clean.split('.');
    if (octets.length === 4) {
      return `${octets[0]}.${octets[1]}.${octets[2]}.0/24`;
    }
  }
  if (clean.includes(':')) {
    const groups = clean.split(':').slice(0, 3);
    return `${groups.join(':')}::/48`;
  }
  return '0.0.0.0/24';
}
