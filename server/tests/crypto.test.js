import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  anonymizeIpSubnet,
  createClaimNonce,
  createClaimReceipt,
  generateEd25519KeyPair,
  hashDeviceFingerprint,
  keyCache,
  signUnitToken,
  verifyClaimNonce,
  verifyClaimReceipt,
  verifyUnitToken,
} from '../src/crypto/ed25519.js';

test('Ed25519 JWS sign & verify via in-memory keyCache', () => {
  const { kid, publicKeyPem, privateKeyPem } = generateEd25519KeyPair();
  keyCache.set(kid, {
    kid,
    manufacturer_id: 'mfg-1',
    publicKey: crypto.createPublicKey(publicKeyPem),
    status: 'ACTIVE',
    valid_to: new Date(Date.now() + 60_000).toISOString(),
  });

  const uid = crypto.randomUUID();
  const bid = crypto.randomUUID();
  const token = signUnitToken({ uid, bid, mode: 'MODE_1' }, kid, privateKeyPem);

  const res = verifyUnitToken(token);
  assert.equal(res.valid, true);
  assert.equal(res.header.alg, 'EdDSA');
  assert.equal(res.header.kid, kid);
  assert.equal(res.payload.uid, uid);

  // Tampered token must fail
  const tampered = token.slice(0, -4) + 'AAAA';
  assert.equal(verifyUnitToken(tampered).valid, false);
});

test('Claim Nonce & Claim Receipt HMAC verification', () => {
  const uid = crypto.randomUUID();
  const nonce = createClaimNonce(uid, 30);
  assert.equal(verifyClaimNonce(nonce, uid), true);
  assert.equal(verifyClaimNonce(nonce, 'other-uid'), false);

  const dh = hashDeviceFingerprint('browser-fp-1');
  assert.equal(dh.length, 64);

  const receipt = createClaimReceipt(uid, dh);
  const parsed = verifyClaimReceipt(receipt, uid);
  assert.ok(parsed);
  assert.equal(parsed.dh, dh);
  assert.equal(verifyClaimReceipt(receipt, 'other-uid'), null);
});

test('IP subnet anonymization', () => {
  assert.equal(anonymizeIpSubnet('::ffff:49.36.128.77'), '49.36.128.0/24');
  assert.equal(anonymizeIpSubnet('127.0.0.1'), '127.0.0.0/24');
});
