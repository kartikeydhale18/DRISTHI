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

// --- Password Hashing (scrypt + timingSafeEqual) ---
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!password || !storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  return keyBuf.length === derivedBuf.length && crypto.timingSafeEqual(keyBuf, derivedBuf);
}

// --- AES-256-GCM Private Key Encryption at Rest ---
function getKeyEncryptionKey() {
  const raw =
    process.env.KEY_ENCRYPTION_SECRET || 'dristhi_dev_kms_key_encryption_secret_32b';
  return crypto.createHash('sha256').update(raw).digest();
}

export function encryptPrivateKey(pem) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKeyEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(pem, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptPrivateKey(stored) {
  if (!stored) return null;
  if (!stored.startsWith('enc:v1:')) {
    // Legacy plaintext PEM fallback
    return stored;
  }
  const [, , ivHex, tagHex, dataHex] = stored.split(':');
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    getKeyEncryptionKey(),
    Buffer.from(ivHex, 'hex')
  );
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

// --- Session Token (HMAC-SHA256) ---
const SESSION_SECRET =
  process.env.CLAIM_RECEIPT_SECRET || 'dristhi_dev_receipt_secret_change_me_32bytes';

export function createSessionToken(user, ttlSeconds = 86400) {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payloadB64 = base64UrlEncode(
    JSON.stringify({
      id: user.id,
      username: user.username,
      role: user.role,
      manufacturer_id: user.manufacturer_id || null,
      exp,
    })
  );
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
    if (!parsed.exp || Math.floor(Date.now() / 1000) > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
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

export function hashDeviceFingerprint(rawFingerprint) {
  const val = rawFingerprint || 'anonymous-client';
  return crypto
    .createHash('sha256')
    .update(`${DEVICE_SALT}:${val}`)
    .digest('hex');
}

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
