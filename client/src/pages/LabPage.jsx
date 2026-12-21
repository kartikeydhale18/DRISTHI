import React, { useEffect, useState } from 'react';
import PortalNav from '../components/PortalNav.jsx';
import { FlaskConical, KeyRound, UploadCloud, RefreshCw } from 'lucide-react';

export default function LabPage() {
  const [user, setUser] = useState(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [username, setUsername] = useState('lab');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState(null);

  const [manufacturers, setManufacturers] = useState([]);
  const [batches, setBatches] = useState([]);
  const [reports, setReports] = useState([]);
  const [feedback, setFeedback] = useState(null);

  const [form, setForm] = useState({
    manufacturer_id: '',
    batch_id: '',
    result: 'PASS',
    test_date: new Date().toISOString().slice(0, 10),
    test_scope: '',
    notes: '',
    coa_url: '',
  });

  async function checkSession() {
    setCheckingAuth(true);
    try {
      const res = await fetch('/api/auth/me', { credentials: 'include' });
      const data = await res.json();
      if (data.user && (data.user.role === 'lab' || data.user.role === 'admin')) {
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

  async function loadAll() {
    const [fbRes, repRes] = await Promise.all([
      fetch('/api/lab/facilities-batches', { credentials: 'include' }),
      fetch('/api/lab/reports', { credentials: 'include' }),
    ]);

    if (fbRes.ok) {
      const fbData = await fbRes.json();
      const mfgs = fbData.manufacturers || [];
      setManufacturers(mfgs);
      setBatches(fbData.batches || []);
      if (!form.manufacturer_id && mfgs.length > 0) {
        setForm((f) => ({ ...f, manufacturer_id: mfgs[0].id }));
      }
    }
    if (repRes.ok) {
      setReports((await repRes.json()).reports || []);
    }
  }

  useEffect(() => {
    if (user) loadAll();
  }, [user]);

  async function handleLogin(e) {
    e.preventDefault();
    setLoginError(null);
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      setLoginError(data.message || 'Login failed');
      return;
    }
    if (data.user.role !== 'lab' && data.user.role !== 'admin') {
      setLoginError('Only NABL Lab or Admin accounts can access the Lab Portal.');
      return;
    }
    setUser(data.user);
    setPassword('');
  }

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    setUser(null);
  }

  async function handleSubmitReport(e) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch('/api/lab/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        ...form,
        batch_id: form.batch_id || null,
      }),
    });
    const data = await res.json();
    if (res.ok) {
      setFeedback({
        type: 'success',
        text: `Lab report (${data.report.result}) uploaded. Admin can now review it for compliance or recall action.`,
      });
      setForm((f) => ({ ...f, test_scope: '', notes: '', coa_url: '' }));
      loadAll();
    } else {
      setFeedback({ type: 'error', text: data.message });
    }
  }

  const mfgBatches = batches.filter((b) => b.manufacturer_id === form.manufacturer_id);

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
        <main className="max-w-md mx-auto px-4 py-12">
          <form
            onSubmit={handleLogin}
            className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4"
          >
            <div className="flex items-center gap-2 text-sky-700 font-bold">
              <KeyRound className="w-5 h-5" />
              <h1>NABL Lab Portal Sign In</h1>
            </div>
            <p className="text-xs text-slate-500">
              Accredited labs upload chemical assay &amp; CoA test reports here. Regulatory actions (suspension/recalls) are reviewed by Admin.
            </p>
            {loginError && (
              <div className="bg-rose-50 border border-rose-300 text-rose-900 text-xs rounded-xl p-3">
                {loginError}
              </div>
            )}
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-600">Lab / Admin ID</label>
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
              className="w-full bg-sky-600 hover:bg-sky-700 text-white py-2.5 rounded-xl text-sm font-semibold"
            >
              Sign In to NABL Lab
            </button>
          </form>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900">
      <PortalNav
        user={user}
        onLogout={handleLogout}
        rightSlot={
          <button
            onClick={loadAll}
            className="bg-slate-800 hover:bg-slate-700 p-1.5 rounded-lg border border-slate-700 text-slate-300"
            title="Refresh"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        }
      />

      <main className="max-w-5xl mx-auto p-6 space-y-6">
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

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Upload Test Report Form */}
          <form
            onSubmit={handleSubmitReport}
            className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4"
          >
            <h2 className="font-bold text-base flex items-center gap-2">
              <UploadCloud className="w-4 h-4 text-sky-600" />
              Upload NABL Test Report
            </h2>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-600">Manufacturer</label>
              <select
                value={form.manufacturer_id}
                onChange={(e) =>
                  setForm({ ...form, manufacturer_id: e.target.value, batch_id: '' })
                }
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              >
                {manufacturers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-600">
                Batch (Optional — leave blank for facility-level audit)
              </label>
              <select
                value={form.batch_id}
                onChange={(e) => setForm({ ...form, batch_id: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              >
                <option value="">Facility-Wide Chemical Assay</option>
                {mfgBatches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.product_name} ({b.coa_status})
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600">Assay Result</label>
                <select
                  value={form.result}
                  onChange={(e) => setForm({ ...form, result: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold"
                >
                  <option value="PASS">PASS</option>
                  <option value="FAIL">FAIL (Adulterant / Non-Compliant)</option>
                  <option value="PENDING">PENDING</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600">Test Date</label>
                <input
                  type="date"
                  required
                  value={form.test_date}
                  onChange={(e) => setForm({ ...form, test_date: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-600">Assay Test Scope</label>
              <input
                type="text"
                required
                value={form.test_scope}
                onChange={(e) => setForm({ ...form, test_scope: e.target.value })}
                placeholder="e.g., Mineral Oil & Sudan Dye Screen"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-600">Lab Notes</label>
              <textarea
                rows={2}
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                placeholder="Summary of findings for Admin review..."
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>

            <button
              type="submit"
              className="w-full bg-sky-600 hover:bg-sky-700 text-white py-2.5 rounded-xl text-sm font-semibold"
            >
              Submit Lab Report
            </button>
          </form>

          {/* Submitted Reports History */}
          <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
            <h2 className="font-bold text-base flex items-center gap-2">
              <FlaskConical className="w-4 h-4 text-sky-600" />
              Submitted NABL Test Reports
            </h2>
            {reports.length === 0 ? (
              <p className="text-sm text-slate-500 py-8 text-center">
                No test reports uploaded yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {reports.map((r) => (
                  <div key={r.id} className="py-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`font-bold px-2 py-0.5 rounded-full text-[10px] ${
                            r.result === 'PASS'
                              ? 'bg-emerald-100 text-emerald-800'
                              : r.result === 'FAIL'
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {r.result}
                        </span>
                        <strong className="text-sm">{r.manufacturer_name}</strong>
                        {r.product_name && (
                          <span className="text-slate-500">• {r.product_name}</span>
                        )}
                      </div>
                      <div className="text-slate-600">
                        Scope: <strong>{r.test_scope}</strong>
                        {r.notes ? ` — ${r.notes}` : ''}
                      </div>
                    </div>
                    <div className="text-slate-400 text-right">
                      <div>{new Date(r.test_date).toISOString().slice(0, 10)}</div>
                      <div>by {r.submitted_by}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
