import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import PortalNav from '../components/PortalNav.jsx';
import {
  Factory,
  PlusCircle,
  QrCode,
  Send,
  Download,
  Lock,
  CheckCircle2,
  AlertTriangle,
  KeyRound,
  Printer,
  Building2,
} from 'lucide-react';

export default function ManufacturerPage() {
  const [user, setUser] = useState(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [authTab, setAuthTab] = useState('login'); // 'login' | 'register'
  const [username, setUsername] = useState('sahyadri');
  const [password, setPassword] = useState('');
  const [authFeedback, setAuthFeedback] = useState(null);

  const [regForm, setRegForm] = useState({
    company_name: '',
    fssai: '',
    bis: '',
    cdsco: '',
    agmark: '',
    requested_cap: '50000',
    contact_email: '',
  });

  const [manufacturers, setManufacturers] = useState([]);
  const [batches, setBatches] = useState([]);
  const [feedback, setFeedback] = useState(null);
  const [exportedBatch, setExportedBatch] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const [form, setForm] = useState({
    product_name: '',
    locked_mrp: '',
    mfg_date: new Date().toISOString().slice(0, 10),
    expiry_date: '2027-06-20',
    verification_mode: 'MODE_1',
    unit_quantity: '20',
    reference_image_url: '',
    auto_activate: true,
  });

  function handleImageUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 480;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        setForm((f) => ({ ...f, reference_image_url: dataUrl }));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  }

  async function checkSession() {
    setCheckingAuth(true);
    try {
      const res = await fetch('/api/auth/me', { credentials: 'include' });
      const data = await res.json();
      if (data.user?.role === 'manufacturer') {
        setUser(data.user);
      } else {
        setUser(null);
      }
    } finally {
      setCheckingAuth(false);
    }
  }

  useEffect(() => {
    checkSession();
  }, []);

  async function loadData() {
    const [mfgRes, batchRes] = await Promise.all([
      fetch('/api/manufacturers', { credentials: 'include' }),
      fetch('/api/batches', { credentials: 'include' }),
    ]);
    if (mfgRes.ok) setManufacturers((await mfgRes.json()).manufacturers || []);
    if (batchRes.ok) setBatches((await batchRes.json()).batches || []);
  }

  useEffect(() => {
    if (user) loadData();
  }, [user]);

  async function handleLogin(e) {
    e.preventDefault();
    setAuthFeedback(null);
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      setAuthFeedback({ type: 'error', text: data.message || 'Login failed' });
      return;
    }
    if (data.user.role !== 'manufacturer') {
      setAuthFeedback({
        type: 'error',
        text: 'Please sign in with a Manufacturer account.',
      });
      return;
    }
    setUser(data.user);
    setPassword('');
  }

  async function handleRegisterFactory(e) {
    e.preventDefault();
    setAuthFeedback(null);

    const licenses = [
      { license_type: 'FSSAI', license_number: regForm.fssai.trim() },
      { license_type: 'BIS', license_number: regForm.bis.trim() },
      { license_type: 'CDSCO', license_number: regForm.cdsco.trim() },
      { license_type: 'AGMARK', license_number: regForm.agmark.trim() },
    ].filter((l) => l.license_number);

    if (licenses.length === 0) {
      setAuthFeedback({
        type: 'error',
        text: 'Please enter at least one statutory authority license number (FSSAI, BIS, CDSCO, or AGMARK).',
      });
      return;
    }

    const res = await fetch('/api/manufacturer-applications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        company_name: regForm.company_name,
        licenses,
        requested_cap: Number(regForm.requested_cap),
        contact_email: regForm.contact_email,
      }),
    });
    const data = await res.json();
    if (res.ok) {
      setAuthFeedback({
        type: 'success',
        text: `Application submitted for "${data.application.company_name}" with ${licenses.length} authority license(s)! Once Admin approves it, your Manufacturer ID, Password, and encrypted Ed25519 signing key will be provisioned.`,
      });
      setRegForm({
        company_name: '',
        fssai: '',
        bis: '',
        cdsco: '',
        agmark: '',
        requested_cap: '50000',
        contact_email: '',
      });
    } else {
      setAuthFeedback({ type: 'error', text: data.message });
    }
  }

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    setUser(null);
    setExportedBatch(null);
  }

  const activeMfg = manufacturers[0];
  const isCompliant =
    activeMfg &&
    activeMfg.audit_status === 'COMPLIANT' &&
    activeMfg.nabl_status === 'APPROVED' &&
    new Date(activeMfg.audit_expiry_date).getTime() > Date.now();

  async function handleCreateBatch(e) {
    e.preventDefault();
    if (!activeMfg) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/batches', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        credentials: 'include',
        body: JSON.stringify({
          ...form,
          manufacturer_id: activeMfg.id,
          locked_mrp: Number(form.locked_mrp),
          unit_quantity: Number(form.unit_quantity),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({
          type: 'error',
          text: data.reasons ? `${data.message} (${data.reasons.join('; ')})` : data.message,
        });
      } else {
        setFeedback({
          type: 'success',
          text: `Issued ${data.generated_units} signed units for "${form.product_name}" (${data.initial_unit_status}).`,
        });
        setForm((f) => ({ ...f, product_name: '', locked_mrp: '', reference_image_url: '' }));
        loadData();
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDispatch(batchId) {
    const res = await fetch(`/api/batches/${batchId}/dispatch`, {
      method: 'POST',
      credentials: 'include',
    });
    const data = await res.json();
    if (res.ok) {
      setFeedback({
        type: 'success',
        text: `Batch dispatched! ${data.activated_units} unit(s) transitioned from GENERATED → ACTIVE.`,
      });
      loadData();
    } else {
      setFeedback({ type: 'error', text: data.message });
    }
  }

  async function handleExport(batchId) {
    const res = await fetch(`/api/batches/${batchId}/export?limit=200&qr=true`, {
      credentials: 'include',
    });
    const data = await res.json();
    if (res.ok) {
      setExportedBatch(data);
    } else {
      setFeedback({ type: 'error', text: data.message });
    }
  }

  function downloadCsv(batch) {
    const rows = [
      ['unit_id', 'unit_label', 'unit_mode', 'status', 'kid', 'verify_url', 'jws_token'],
      ...batch.units.map((u) => [
        u.unit_id,
        u.unit_label || '',
        u.unit_mode || '',
        u.status,
        u.kid,
        u.verify_url,
        u.token,
      ]),
    ];
    const csv = rows
      .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dristhi-batch-${batch.batch_id.slice(0, 8)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-slate-100">
        <PortalNav />
        <div className="p-12 text-center text-sm text-slate-500">Checking session...</div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-slate-100">
        <PortalNav />
        <main className="max-w-md mx-auto px-4 py-10 space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-2 grid grid-cols-2 gap-1 shadow-sm">
            <button
              onClick={() => {
                setAuthTab('login');
                setAuthFeedback(null);
              }}
              className={`py-2 rounded-xl text-xs font-bold transition ${
                authTab === 'login' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              Manufacturer Sign In
            </button>
            <button
              onClick={() => {
                setAuthTab('register');
                setAuthFeedback(null);
              }}
              className={`py-2 rounded-xl text-xs font-bold transition ${
                authTab === 'register'
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              Register New Factory
            </button>
          </div>

          {authFeedback && (
            <div
              className={`rounded-xl px-4 py-3 text-xs font-medium border ${
                authFeedback.type === 'error'
                  ? 'bg-rose-50 border-rose-300 text-rose-900'
                  : 'bg-emerald-50 border-emerald-300 text-emerald-900'
              }`}
            >
              {authFeedback.text}
            </div>
          )}

          {authTab === 'login' ? (
            <form
              onSubmit={handleLogin}
              className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4"
            >
              <div className="flex items-center gap-2 text-emerald-700 font-bold">
                <KeyRound className="w-5 h-5" />
                <h1>Manufacturer Sign In</h1>
              </div>
              <p className="text-xs text-slate-500">
                Sign in with the Manufacturer ID &amp; Password issued by Admin. Signing keys remain encrypted on the server.
              </p>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600">Manufacturer ID</label>
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600">Password</label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <button
                type="submit"
                className="w-full bg-slate-900 hover:bg-slate-800 text-white py-2.5 rounded-xl text-sm font-semibold"
              >
                Sign In
              </button>
            </form>
          ) : (
            <form
              onSubmit={handleRegisterFactory}
              className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-3"
            >
              <div className="flex items-center gap-2 text-emerald-700 font-bold">
                <Building2 className="w-5 h-5" />
                <h1>Apply for Factory Onboarding</h1>
              </div>
              <p className="text-xs text-slate-500">
                Submit your facility &amp; statutory license details. Admin will verify, approve, and generate your login credentials.
              </p>
              <input
                type="text"
                required
                value={regForm.company_name}
                onChange={(e) => setRegForm({ ...regForm, company_name: e.target.value })}
                placeholder="Company Legal Name"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
              <div className="space-y-2 pt-1">
                <div className="text-xs font-semibold text-slate-700">
                  Statutory Authority Licenses (enter all applicable, at least 1):
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={regForm.fssai}
                    onChange={(e) => setRegForm({ ...regForm, fssai: e.target.value })}
                    placeholder="FSSAI License No."
                    className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  />
                  <input
                    type="text"
                    value={regForm.bis}
                    onChange={(e) => setRegForm({ ...regForm, bis: e.target.value })}
                    placeholder="BIS (CM/L) License No."
                    className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  />
                  <input
                    type="text"
                    value={regForm.cdsco}
                    onChange={(e) => setRegForm({ ...regForm, cdsco: e.target.value })}
                    placeholder="CDSCO License No."
                    className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  />
                  <input
                    type="text"
                    value={regForm.agmark}
                    onChange={(e) => setRegForm({ ...regForm, agmark: e.target.value })}
                    placeholder="AGMARK Reg. No."
                    className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
              </div>
              <input
                type="number"
                min="1000"
                required
                value={regForm.requested_cap}
                onChange={(e) => setRegForm({ ...regForm, requested_cap: e.target.value })}
                placeholder="Requested Monthly Unit Cap"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                type="email"
                required
                value={regForm.contact_email}
                onChange={(e) => setRegForm({ ...regForm, contact_email: e.target.value })}
                placeholder="Official QA / Compliance Email"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
              <button
                type="submit"
                className="w-full bg-emerald-600 hover:bg-emerald-700 text-white py-2.5 rounded-xl text-sm font-semibold"
              >
                Submit Factory Application
              </button>
            </form>
          )}
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900">
      <PortalNav user={user} onLogout={handleLogout} />

      <main className="max-w-6xl mx-auto p-6 space-y-6">
        {feedback && (
          <div
            className={`rounded-xl px-4 py-3 text-sm font-medium border ${
              feedback.type === 'error'
                ? 'bg-rose-50 border-rose-300 text-rose-900'
                : 'bg-emerald-50 border-emerald-300 text-emerald-900'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {/* Facility Compliance Card */}
        {activeMfg && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase text-slate-500">
                <Factory className="w-4 h-4 text-slate-700" />
                Verified Manufacturing Facility
              </div>
              <h1 className="text-lg font-bold">{activeMfg.name}</h1>
              <div className="flex flex-wrap gap-3 text-xs text-slate-600">
                <span>
                  Monthly Cap: <strong>{activeMfg.monthly_unit_cap.toLocaleString()}</strong> units
                </span>
                <span>•</span>
                <span>
                  Cryptographic Signing: <strong className="text-emerald-700">Active (Server-Managed)</strong>
                </span>
                {activeMfg.licenses?.map((l, idx) => (
                  <span key={idx}>
                    • {l.license_type}: <strong>{l.license_number}</strong>
                  </span>
                ))}
              </div>
            </div>

            <div
              className={`px-4 py-2.5 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
                isCompliant
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                  : 'bg-rose-50 border-rose-300 text-rose-900'
              }`}
            >
              {isCompliant ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  COMPLIANT • NABL {activeMfg.nabl_status} • Issuance Enabled
                </>
              ) : (
                <>
                  <Lock className="w-4 h-4 text-rose-600" />
                  {activeMfg.audit_status} • NABL {activeMfg.nabl_status} • Issuance Blocked
                </>
              )}
            </div>
          </section>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Issue Production Batch */}
          <form
            onSubmit={handleCreateBatch}
            className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4"
          >
            <h2 className="font-bold text-base flex items-center gap-2">
              <PlusCircle className="w-4 h-4 text-emerald-600" />
              Issue Production Batch
            </h2>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-600">Product Name &amp; Pack Size</label>
              <input
                type="text"
                required
                value={form.product_name}
                onChange={(e) => setForm({ ...form, product_name: e.target.value })}
                placeholder="e.g., Cold-Pressed Groundnut Oil 1L"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600">Locked MRP (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={form.locked_mrp}
                  onChange={(e) => setForm({ ...form, locked_mrp: e.target.value })}
                  placeholder="350.00"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600">Batch Units</label>
                <input
                  type="number"
                  min="1"
                  required
                  value={form.unit_quantity}
                  onChange={(e) => setForm({ ...form, unit_quantity: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600">Mfg Date</label>
                <input
                  type="date"
                  required
                  value={form.mfg_date}
                  onChange={(e) => setForm({ ...form, mfg_date: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600">Expiry Date</label>
                <input
                  type="date"
                  required
                  value={form.expiry_date}
                  onChange={(e) => setForm({ ...form, expiry_date: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-600">
                Reference Packaging Photo (Shown to Consumer)
              </label>
              <div className="flex items-center gap-3">
                {form.reference_image_url && (
                  <img
                    src={form.reference_image_url}
                    alt="Preview"
                    className="w-14 h-14 object-cover rounded-xl border border-slate-300 shrink-0"
                  />
                )}
                <div className="flex-1 space-y-1.5">
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleImageUpload}
                    className="block w-full text-xs text-slate-600 file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-slate-900 file:text-white hover:file:bg-slate-800 cursor-pointer"
                  />
                  <input
                    type="url"
                    value={form.reference_image_url.startsWith('data:') ? '' : form.reference_image_url}
                    onChange={(e) => setForm({ ...form, reference_image_url: e.target.value })}
                    placeholder="Or paste image URL (https://...)"
                    className="w-full rounded-xl border border-slate-300 px-3 py-1.5 text-xs"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-600">QR Packaging Mode</label>
              <div className="grid grid-cols-1 gap-2">
                <label
                  className={`border rounded-xl p-3 cursor-pointer text-xs transition ${
                    form.verification_mode === 'MODE_1'
                      ? 'border-emerald-600 bg-emerald-50'
                      : 'border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="radio"
                    name="mode"
                    value="MODE_1"
                    checked={form.verification_mode === 'MODE_1'}
                    onChange={(e) => setForm({ ...form, verification_mode: e.target.value })}
                    className="mr-2"
                  />
                  <strong>Mode 1: Concealed Single-Claim QR</strong>
                  <p className="text-slate-600 mt-0.5 ml-5">
                    Inside cap/flap. Burns on 1st buyer scan; flags clones from other devices.
                  </p>
                </label>
                <label
                  className={`border rounded-xl p-3 cursor-pointer text-xs transition ${
                    form.verification_mode === 'MODE_2'
                      ? 'border-emerald-600 bg-emerald-50'
                      : 'border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="radio"
                    name="mode"
                    value="MODE_2"
                    checked={form.verification_mode === 'MODE_2'}
                    onChange={(e) => setForm({ ...form, verification_mode: e.target.value })}
                    className="mr-2"
                  />
                  <strong>Mode 2: Open-Pack Multi-Scan QR</strong>
                  <p className="text-slate-600 mt-0.5 ml-5">
                    Outer pouch/sachet. Allows multiple legitimate scans (flags at 10+ devices).
                  </p>
                </label>
                <label
                  className={`border rounded-xl p-3 cursor-pointer text-xs transition ${
                    form.verification_mode === 'DUAL_QR'
                      ? 'border-emerald-600 bg-emerald-50'
                      : 'border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="radio"
                    name="mode"
                    value="DUAL_QR"
                    checked={form.verification_mode === 'DUAL_QR'}
                    onChange={(e) => setForm({ ...form, verification_mode: e.target.value })}
                    className="mr-2"
                  />
                  <strong>Both QRs: Inner Concealed (Mode 1) + Outer Open (Mode 2)</strong>
                  <p className="text-slate-600 mt-0.5 ml-5">
                    Mints 2 QRs per unit: 1 openly scannable on outer box + 1 hidden burn-on-buy inside.
                  </p>
                </label>
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={form.auto_activate}
                onChange={(e) => setForm({ ...form, auto_activate: e.target.checked })}
              />
              Mark dispatched immediately (ACTIVE); uncheck to hold in warehouse
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="w-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white py-2.5 rounded-xl text-sm font-semibold"
            >
              {submitting ? 'Minting Signed Units...' : 'Mint Ed25519 Signed Batch'}
            </button>
          </form>

          {/* Batch Registry */}
          <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
            <h2 className="font-bold text-base">Your Production Batches</h2>
            <div className="space-y-3">
              {batches.length === 0 ? (
                <p className="text-sm text-slate-500 py-8 text-center">
                  No batches issued yet.
                </p>
              ) : (
                batches.map((b) => (
                  <div
                    key={b.id}
                    className="border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <div className="font-bold text-sm flex items-center gap-2">
                        {b.product_name}
                        <span className="text-[10px] font-mono bg-slate-100 px-2 py-0.5 rounded">
                          {b.verification_mode === 'MODE_1'
                            ? 'Mode 1 (Concealed)'
                            : b.verification_mode === 'MODE_2'
                            ? 'Mode 2 (Open)'
                            : 'Dual QR (Inner + Outer)'}
                        </span>
                        {b.is_recalled && (
                          <span className="bg-rose-600 text-white text-[10px] px-2 py-0.5 rounded-full flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3" /> RECALLED
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-600">
                        MRP ₹{Number(b.locked_mrp).toFixed(2)} • Expiry:{' '}
                        {new Date(b.expiry_date).toISOString().slice(0, 10)} • CoA:{' '}
                        <strong>{b.coa_status}</strong>
                      </div>
                      <div className="flex flex-wrap gap-2 text-[11px] pt-1">
                        <span className="bg-slate-100 px-2 py-0.5 rounded">
                          Total: <strong>{b.total_units}</strong>
                        </span>
                        {b.generated_units > 0 && (
                          <span className="bg-amber-100 text-amber-900 px-2 py-0.5 rounded">
                            In Warehouse: <strong>{b.generated_units}</strong>
                          </span>
                        )}
                        <span className="bg-emerald-100 text-emerald-900 px-2 py-0.5 rounded">
                          Active: <strong>{b.active_units}</strong>
                        </span>
                        <span className="bg-sky-100 text-sky-900 px-2 py-0.5 rounded">
                          Claimed: <strong>{b.claimed_units}</strong>
                        </span>
                        {b.flagged_units > 0 && (
                          <span className="bg-rose-100 text-rose-900 px-2 py-0.5 rounded">
                            Flagged Clones: <strong>{b.flagged_units}</strong>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {b.generated_units > 0 && (
                        <button
                          onClick={() => handleDispatch(b.id)}
                          className="text-xs font-semibold px-3 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-white flex items-center gap-1.5"
                        >
                          <Send className="w-3.5 h-3.5" /> Dispatch
                        </button>
                      )}
                      <button
                        onClick={() => handleExport(b.id)}
                        className="text-xs font-semibold px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white flex items-center gap-1.5"
                      >
                        <QrCode className="w-3.5 h-3.5" /> Print / Export QR
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Printable QR Label Export */}
        {exportedBatch && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-bold text-base">
                  Packaging QR Labels — {exportedBatch.product_name}
                </h2>
                <p className="text-xs text-slate-500">
                  {exportedBatch.verification_mode === 'MODE_1'
                    ? 'Print inside concealed carton flap / induction foil.'
                    : exportedBatch.verification_mode === 'MODE_2'
                    ? 'Print on outer sachet / retail pouch.'
                    : 'Dual-QR Batch: Print OUTER_OPEN on box exterior & INNER_CONCEALED inside flap/cap.'}{' '}
                  Showing {exportedBatch.count} QR code(s).
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => downloadCsv(exportedBatch)}
                  className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" /> Export CSV (TIJ/CIJ)
                </button>
                <button
                  onClick={() => window.print()}
                  className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 flex items-center gap-1.5"
                >
                  <Printer className="w-3.5 h-3.5" /> Print Labels
                </button>
                <button
                  onClick={() => setExportedBatch(null)}
                  className="text-xs text-slate-500 hover:text-slate-900 px-2"
                >
                  Close
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-3">
              {exportedBatch.units.map((u) => (
                <div
                  key={u.unit_id}
                  className="border border-slate-200 rounded-xl p-2.5 text-center space-y-1.5"
                >
                  <div
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full inline-block ${
                      u.unit_mode === 'MODE_1'
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-sky-100 text-sky-800'
                    }`}
                  >
                    {u.unit_mode === 'MODE_1' ? 'INNER • Burn-on-Buy' : 'OUTER • Multi-Scan'}
                  </div>
                  {u.qr_data_url && (
                    <img src={u.qr_data_url} alt={u.unit_id} className="w-full rounded" />
                  )}
                  <div className="text-[10px] font-mono text-slate-500">
                    {u.unit_label || 'UNIT'} • {u.unit_id.slice(0, 8)} • {u.status}
                  </div>
                  <div className="flex justify-center gap-2 text-[11px]">
                    <a
                      href={u.qr_data_url}
                      download={`dristhi-qr-${u.unit_id.slice(0, 8)}.png`}
                      className="text-emerald-700 font-semibold hover:underline"
                    >
                      Save PNG
                    </a>
                    <span className="text-slate-300">|</span>
                    <Link
                      to={`/v/${encodeURIComponent(u.token)}`}
                      className="text-slate-700 font-semibold hover:underline"
                    >
                      Open
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
