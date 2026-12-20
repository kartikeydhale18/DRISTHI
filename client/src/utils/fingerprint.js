/**
 * Generate a stable, privacy-preserving browser fingerprint string
 * (hashed with a server-side salt via SHA-256 on the backend).
 */
export function getDeviceFingerprint() {
  const KEY = 'dristhi_device_fp_v1';
  let existing = localStorage.getItem(KEY);
  if (existing) return existing;

  const parts = [
    navigator.userAgent || '',
    navigator.language || '',
    `${screen.width}x${screen.height}x${screen.colorDepth}`,
    Intl.DateTimeFormat().resolvedOptions().timeZone || '',
    navigator.hardwareConcurrency || 0,
  ];

  // Lightweight canvas fingerprint
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.textBaseline = 'top';
      ctx.font = '14px Arial';
      ctx.fillText('DRISTHI-FP-2026', 2, 2);
      parts.push(canvas.toDataURL().slice(-32));
    }
  } catch {
    // ignore canvas restrictions
  }

  existing = btoa(unescape(encodeURIComponent(parts.join('|')))).slice(0, 64);
  localStorage.setItem(KEY, existing);
  return existing;
}

export function getStoredClaimReceipt(unitId) {
  if (!unitId) return null;
  return localStorage.getItem(`dristhi_receipt_${unitId}`);
}

export function storeClaimReceipt(unitId, token) {
  if (unitId && token) {
    localStorage.setItem(`dristhi_receipt_${unitId}`, token);
  }
}
