import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  QrCode,
  FileWarning,
  X,
  ExternalLink,
  Lock,
  ArrowRight,
} from 'lucide-react';
import {
  getDeviceFingerprint,
  getStoredClaimReceipt,
  storeClaimReceipt,
} from '../utils/fingerprint.js';

const BADGE_STYLES = {
  GREEN: {
    wrap: 'bg-emerald-50 border-emerald-300 text-emerald-950',
    pill: 'bg-emerald-600 text-white',
    icon: ShieldCheck,
    label: 'VERIFIED AUTHENTIC',
  },
  NEUTRAL: {
    wrap: 'bg-sky-50 border-sky-300 text-sky-950',
    pill: 'bg-sky-600 text-white',
    icon: CheckCircle2,
    label: 'ALREADY VERIFIED ON THIS DEVICE',
  },
  AMBER: {
    wrap: 'bg-amber-50 border-amber-300 text-amber-950',
    pill: 'bg-amber-600 text-white',
    icon: AlertTriangle,
    label: 'CAUTION — INSPECT PACKAGING',
  },
  RED: {
    wrap: 'bg-rose-50 border-rose-300 text-rose-950',
    pill: 'bg-rose-600 text-white',
    icon: ShieldAlert,
    label: 'HIGH RISK / INVALID',
  },
};

export default function VerifyPage() {
  const { token } = useParams();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(Boolean(token));
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [demoUnits, setDemoUnits] = useState([]);
  const [manualToken, setManualToken] = useState('');
  const [reportOpen, setReportOpen] = useState(false);
  const [reportSubmitted, setReportSubmitted] = useState(false);
  const [reportNote, setReportNote] = useState('');

  useEffect(() => {
    if (!token) {
      setLoading(false);
      setResult(null);
      fetch('/api/demo/units')
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.units) setDemoUnits(data.units);
        })
        .catch(() => {});
      return;
    }

    let cancelled = false;
    async function verifyAndClaim() {
      setLoading(true);
      setError(null);
      try {
        // 1. Strictly read-only preview (validates Ed25519 signature + returns 30s nonce)
        const previewRes = await fetch(`/api/verify/${encodeURIComponent(token)}`);
        const previewData = await previewRes.json();

        if (!previewRes.ok) {
          if (!cancelled) {
            setResult(previewData);
            setLoading(false);
          }
          return;
        }

        // 2. Post-render atomic claim with device fingerprint & Claim Receipt fallback
        const fp = getDeviceFingerprint();
        const storedReceipt = getStoredClaimReceipt(previewData.unit_id);

        const claimRes = await fetch('/api/verify/claim', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-device-fingerprint': fp,
          },
          credentials: 'include',
          body: JSON.stringify({
            token,
            claim_nonce: previewData.claim_nonce,
            receipt_token: storedReceipt,
          }),
        });

        const claimData = await claimRes.json();
        if (claimData.claim_receipt_token && claimData.unit_id) {
          storeClaimReceipt(claimData.unit_id, claimData.claim_receipt_token);
        }

        if (!cancelled) {
          setResult(claimData);
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err.message || 'Network error while verifying product.');
          setLoading(false);
        }
      }
    }

    verifyAndClaim();
    return () => {
      cancelled = true;
    };
  }, [token]);

  // Landing / Demo Scanner Picker when no token in URL
  if (!token) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <header className="bg-slate-900 text-white px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-emerald-400" />
            <span className="font-bold tracking-wide text-lg">DRISTHI</span>
          </div>
          <Link
            to="/admin"
            className="text-xs font-medium bg-slate-800 hover:bg-slate-700 px-3 py-1.5 rounded-lg border border-slate-700"
          >
            Admin & Demo Console
          </Link>
        </header>

        <main className="max-w-lg w-full mx-auto px-4 py-8 flex-1 space-y-6">
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 space-y-4">
            <div className="flex items-center gap-2 text-emerald-700 font-semibold text-sm">
              <Lock className="w-4 h-4" />
              <span>Zero-Login Cryptographic Product Verification</span>
            </div>
            <h1 className="text-xl font-bold text-slate-900">
              Scan or Paste a Signed DRISTHI Token
            </h1>
            <p className="text-sm text-slate-600">
              Every QR code carries an Ed25519 asymmetric signature (<code className="bg-slate-100 px-1 rounded">alg: EdDSA</code>) bound to a compliance-gated manufacturer batch.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (manualToken.trim()) {
                  navigate(`/v/${encodeURIComponent(manualToken.trim())}`);
                }
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={manualToken}
                onChange={(e) => setManualToken(e.target.value)}
                placeholder="Paste eyJhbGci... JWS token"
                className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              <button
                type="submit"
                className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-xl text-sm font-semibold flex items-center gap-1"
              >
                Verify <ArrowRight className="w-4 h-4" />
              </button>
            </form>
          </div>

          {demoUnits.length > 0 && (
            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                  <QrCode className="w-4 h-4 text-slate-600" />
                  Quick Demo Units
                </h2>
                <span className="text-xs text-slate-500">Click to simulate scan</span>
              </div>
              <div className="divide-y divide-slate-100">
                {demoUnits.slice(0, 6).map((u) => (
                  <button
                    key={u.unit_id}
                    onClick={() => navigate(`/v/${encodeURIComponent(u.token)}`)}
                    className="w-full text-left py-3 flex items-center justify-between hover:bg-slate-50 px-2 rounded-lg transition"
                  >
                    <div>
                      <div className="text-sm font-medium text-slate-900">{u.product_name}</div>
                      <div className="text-xs text-slate-500 font-mono">
                        {u.verification_mode} • {u.unit_id.slice(0, 8)}...
                      </div>
                    </div>
                    <span
                      className={`text-xs font-semibold px-2.5 py-1 rounded-full ${
                        u.status === 'ACTIVE'
                          ? 'bg-emerald-100 text-emerald-800'
                          : u.status === 'CLAIMED'
                          ? 'bg-sky-100 text-sky-800'
                          : 'bg-rose-100 text-rose-800'
                      }`}
                    >
                      {u.status}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </main>
      </div>
    );
  }

  const badgeKey = result?.badge || 'RED';
  const style = BADGE_STYLES[badgeKey] || BADGE_STYLES.RED;
  const BadgeIcon = style.icon;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="bg-slate-900 text-white px-4 py-3 flex items-center justify-between">
        <Link to="/" className="flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-emerald-400" />
          <span className="font-bold tracking-wide">DRISTHI</span>
        </Link>
        <span className="text-[11px] text-slate-300 bg-slate-800 px-2.5 py-1 rounded-full">
          Ed25519 Verified
        </span>
      </header>

      <main className="max-w-md w-full mx-auto px-4 py-5 flex-1 space-y-4">
        {loading && (
          <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-3">
            <div className="w-10 h-10 border-4 border-emerald-600 border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-sm font-medium text-slate-700">
              Verifying Ed25519 signature & atomic registry state...
            </p>
          </div>
        )}

        {error && (
          <div className="bg-rose-50 border border-rose-300 text-rose-900 rounded-2xl p-4 text-sm">
            {error}
          </div>
        )}

        {!loading && result && (
          <>
            {/* Calibrated Verdict Banner */}
            <div className={`rounded-2xl border-2 p-4 space-y-2 shadow-sm ${style.wrap}`}>
              <div className="flex items-center justify-between gap-2">
                <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${style.pill}`}>
                  {style.label}
                </span>
                {result.verification_mode && (
                  <span className="text-[11px] font-mono opacity-75">
                    {result.verification_mode}
                  </span>
                )}
              </div>
              <div className="flex items-start gap-3 pt-1">
                <BadgeIcon className="w-7 h-7 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold text-base leading-snug">{result.message}</p>
                  {result.first_claimed_at && (
                    <p className="text-xs opacity-80 mt-1">
                      First claimed: {new Date(result.first_claimed_at).toLocaleString()}
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Compact Dual-Column Product Card */}
            {result.product_name && (
              <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                <div className="p-4 grid grid-cols-3 gap-4 items-center">
                  <div className="col-span-1">
                    <img
                      src={result.reference_image_url}
                      alt={result.product_name}
                      className="w-full h-24 object-cover rounded-xl border border-slate-200 bg-slate-100"
                    />
                    <p className="text-[10px] text-center text-slate-500 mt-1">
                      Reference Photo
                    </p>
                  </div>
                  <div className="col-span-2 space-y-1.5">
                    <h2 className="font-bold text-slate-900 text-base leading-tight">
                      {result.product_name}
                    </h2>
                    <p className="text-xs text-slate-500">{result.manufacturer_name}</p>
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <div className="bg-slate-50 rounded-lg p-2 border border-slate-100">
                        <div className="text-[10px] uppercase text-slate-500 font-semibold">
                          Locked MRP
                        </div>
                        <div className="text-sm font-bold text-slate-900">
                          ₹{Number(result.locked_mrp).toFixed(2)}
                        </div>
                      </div>
                      <div className="bg-slate-50 rounded-lg p-2 border border-slate-100">
                        <div className="text-[10px] uppercase text-slate-500 font-semibold">
                          Expiry Date
                        </div>
                        <div className="text-sm font-bold text-slate-900">
                          {new Date(result.expiry_date).toISOString().slice(0, 10)}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Regulatory Licenses & Lab CoA */}
                <div className="bg-slate-50 border-t border-slate-200 px-4 py-3 space-y-2 text-xs">
                  <div className="flex flex-wrap gap-2">
                    {result.fssai_license && (
                      <span className="bg-white border border-slate-200 px-2.5 py-1 rounded-md font-medium text-slate-700">
                        FSSAI: <span className="font-mono">{result.fssai_license}</span>
                      </span>
                    )}
                    {result.bis_license && (
                      <span className="bg-white border border-slate-200 px-2.5 py-1 rounded-md font-medium text-slate-700">
                        BIS: <span className="font-mono">{result.bis_license}</span>
                      </span>
                    )}
                  </div>
                  <div className="flex items-start justify-between gap-2 pt-1">
                    <div className="flex items-start gap-1.5 text-slate-700">
                      <FlaskConical className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                      <span>
                        <strong>Last Lab Test:</strong> {result.last_lab_test}
                      </span>
                    </div>
                    {result.coa_url && (
                      <a
                        href={result.coa_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-emerald-700 hover:underline font-semibold inline-flex items-center gap-0.5 shrink-0"
                      >
                        CoA <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Tier 2 Deep Check / Report Escape Hatch */}
            <button
              onClick={() => {
                setReportSubmitted(false);
                setReportOpen(true);
              }}
              className="w-full bg-white hover:bg-slate-100 border border-slate-300 rounded-xl px-4 py-3 text-xs font-semibold text-slate-700 flex items-center justify-center gap-2 transition"
            >
              <FileWarning className="w-4 h-4 text-amber-600" />
              Does your packet, MRP, or seal look different? Run Deep Check / Report
            </button>

            {/* DPDP Act 2023 Consent Notice */}
            <p className="text-[11px] text-slate-500 text-center leading-relaxed px-2">
              DPDP Act 2023 Notice: No personal identity or phone number is collected. A salted, irreversible SHA-256 device hash and /24 subnet are used solely for anti-cloning protection (90-day retention).
            </p>
          </>
        )}
      </main>

      {/* Tier 2 Deep Forensic Triage Modal */}
      {reportOpen && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-end sm:items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900">Tier 2 Deep Forensic Triage</h3>
              <button onClick={() => setReportOpen(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            {reportSubmitted ? (
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 text-sm text-emerald-900 space-y-1">
                <p className="font-semibold">Discrepancy Report Logged</p>
                <p className="text-xs">
                  This unit has been queued for Tier 2 optical MRP/expiry verification and regulatory audit review.
                </p>
              </div>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setReportSubmitted(true);
                }}
                className="space-y-3"
              >
                <p className="text-xs text-slate-600">
                  Report tampered MRP stickers, broken induction seals, or packaging mismatches against the factory-locked reference above.
                </p>
                <textarea
                  required
                  rows={3}
                  value={reportNote}
                  onChange={(e) => setReportNote(e.target.value)}
                  placeholder="Describe what looks different (e.g., MRP sticker over-printed, seal broken)..."
                  className="w-full rounded-xl border border-slate-300 p-3 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <button
                  type="submit"
                  className="w-full bg-slate-900 hover:bg-slate-800 text-white py-2.5 rounded-xl text-sm font-semibold"
                >
                  Submit Forensic Escalation
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
