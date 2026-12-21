import React, { useEffect, useState } from 'react';
import PortalNav from '../components/PortalNav.jsx';
import {
  ShieldAlert,
  CheckCircle2,
  XCircle,
  AlertOctagon,
  Activity,
  FlaskConical,
  Building2,
  KeyRound,
  RefreshCw,
} from 'lucide-react';

export default function AdminPage() {
  const [user, setUser] = useState(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState(null);

  const [applications, setApplications] = useState([]);
  const [reports, setReports] = useState([]);
  const [manufacturers, setManufacturers] = useState([]);
  const [batches, setBatches] = useState([]);
  const [logs, setLogs] = useState([]);
  const [feedback, setFeedback] = useState(null);
  const [issuedCreds, setIssuedCreds] = useState(null);
  const [recallReasons, setRecallReasons] = useState({});

  async function checkSession() {
    setCheckingAuth(true);
    try {
      const res = await fetch('/api/auth/me', { credentials: 'include' });
      const data = await res.json();
      if (data.user?.role === 'admin') {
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
    const [appRes, repRes, mfgRes, batchRes, logRes] = await Promise.all([
      fetch('/api/admin/applications', { credentials: 'include' }),
      fetch('/api/lab/reports', { credentials: 'include' }),
      fetch('/api/manufacturers', { credentials: 'include' }),
      fetch('/api/batches', { credentials: 'include' }),
      fetch('/api/logs?limit=50', { credentials: 'include' }),
    ]);

    if (appRes.ok) setApplications((await appRes.json()).applications || []);
    if (repRes.ok) setReports((await repRes.json()).reports || []);
    if (mfgRes.ok) setManufacturers((await mfgRes.json()).manufacturers || []);
    if (batchRes.ok) setBatches((await batchRes.json()).batches || []);
    if (logRes.ok) setLogs((await logRes.json()).logs || []);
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
    if (data.user.role !== 'admin') {
      setLoginError('This account does not have Admin privileges.');
      return;
    }
    setUser(data.user);
    setPassword('');
  }

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    setUser(null);
    setIssuedCreds(null);
  }

  async function approveApplication(id) {
    setIssuedCreds(null);
    const res = await fetch(`/api/admin/applications/${id}/approve`, {
      method: 'POST',
      credentials: 'include',
    });
    const data = await res.json();
    if (res.ok) {
      setIssuedCreds(data.credentials);
      setFeedback({
        type: 'success',
        text: `Approved "${data.credentials.company_name}". Auto-generated encrypted Ed25519 key (${data.credentials.key_id}) and manufacturer login credentials.`,
      });
      loadAll();
    } else {
      setFeedback({ type: 'error', text: data.message });
    }
  }

  async function rejectApplication(id) {
    const res = await fetch(`/api/admin/applications/${id}/reject`, {
      method: 'POST',
      credentials: 'include',
    });
    if (res.ok) {
      setFeedback({ type: 'success', text: 'Factory application rejected.' });
      loadAll();
    }
  }

  async function toggleCompliance(mfg) {
    const nextAudit = mfg.audit_status === 'COMPLIANT' ? 'SUSPENDED' : 'COMPLIANT';
    const nextNabl = nextAudit === 'COMPLIANT' ? 'APPROVED' : 'REJECTED';
    const res = await fetch(`/api/manufacturers/${mfg.id}/compliance`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ audit_status: nextAudit, nabl_status: nextNabl }),
    });
    const data = await res.json();
    if (res.ok) {
      setFeedback({
        type: 'success',
        text: `${mfg.name} → ${data.data.audit_status} (NABL: ${data.data.nabl_status})`,
      });
      loadAll();
    } else {
      setFeedback({ type: 'error', text: data.message });
    }
  }

  async function toggleRecall(batch) {
    const reason =
      recallReasons[batch.id] ||
      'Regulatory Recall: Lab assay failure or adulteration detected.';
    const res = await fetch(`/api/batches/${batch.id}/recall`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ is_recalled: !batch.is_recalled, recall_reason: reason }),
    });
    const data = await res.json();
    if (res.ok) {
      setFeedback({
        type: 'success',
        text: `Batch "${batch.product_name}" recall=${data.is_recalled} (${data.invalidated_units} units updated).`,
      });
      loadAll();
    }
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
        <main className="max-w-md mx-auto px-4 py-12">
          <form
            onSubmit={handleLogin}
            className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4"
          >
            <div className="flex items-center gap-2 text-indigo-700 font-bold">
              <KeyRound className="w-5 h-5" />
              <h1>Regulatory Admin Sign In</h1>
            </div>
            <p className="text-xs text-slate-500">
              Review factory registrations, inspect NABL lab reports, approve/suspend manufacturers, and issue batch recalls.
            </p>
            {loginError && (
              <div className="bg-rose-50 border border-rose-300 text-rose-900 text-xs rounded-xl p-3">
                {loginError}
              </div>
            )}
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-600">Admin ID</label>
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
              className="w-full bg-indigo-600 hover:bg-indigo-700 text-white py-2.5 rounded-xl text-sm font-semibold"
            >
              Sign In as Admin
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

        {/* Newly Generated Manufacturer Credentials Banner */}
        {issuedCreds && (
          <div className="bg-indigo-50 border-2 border-indigo-400 rounded-2xl p-5 space-y-2 shadow-sm">
            <div className="font-bold text-indigo-950 text-sm">
              New Manufacturer Credentials Generated (Copy Now — Shown Once)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs bg-white rounded-xl p-3 border border-indigo-200">
              <div>
                <span className="text-slate-500 block">Company</span>
                <strong>{issuedCreds.company_name}</strong>
              </div>
              <div>
                <span className="text-slate-500 block">Login ID</span>
                <code className="font-bold text-indigo-700">{issuedCreds.username}</code>
              </div>
              <div>
                <span className="text-slate-500 block">Password</span>
                <code className="font-bold text-indigo-700">{issuedCreds.password}</code>
              </div>
              <div>
                <span className="text-slate-500 block">Encrypted Key ID</span>
                <code className="font-mono">{issuedCreds.key_id} (AES-256-GCM)</code>
              </div>
            </div>
          </div>
        )}

        {/* 1. New Factory Registration Applications */}
        <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
          <h2 className="font-bold text-base flex items-center gap-2">
            <Building2 className="w-4 h-4 text-indigo-600" />
            1. New Factory Registration Applications
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="uppercase text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-2">Company</th>
                  <th className="py-2">License</th>
                  <th className="py-2">Requested Cap</th>
                  <th className="py-2">Contact</th>
                  <th className="py-2">Status</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {applications.map((a) => (
                  <tr key={a.id}>
                    <td className="py-2.5 font-semibold">{a.company_name}</td>
                    <td className="py-2.5 font-mono space-y-0.5">
                      {Array.isArray(a.licenses) && a.licenses.length > 0 ? (
                        a.licenses.map((l, idx) => (
                          <div key={idx}>
                            {l.license_type}: {l.license_number}
                          </div>
                        ))
                      ) : (
                        <div>
                          {a.license_type}: {a.license_number}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5">{a.requested_cap.toLocaleString()}</td>
                    <td className="py-2.5 text-slate-600">{a.contact_email}</td>
                    <td className="py-2.5">
                      <span
                        className={`px-2 py-0.5 rounded-full font-semibold ${
                          a.status === 'PENDING'
                            ? 'bg-amber-100 text-amber-800'
                            : a.status === 'APPROVED'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-rose-100 text-rose-800'
                        }`}
                      >
                        {a.status}
                      </span>
                    </td>
                    <td className="py-2.5 text-right space-x-2">
                      {a.status === 'PENDING' && (
                        <>
                          <button
                            onClick={() => approveApplication(a.id)}
                            className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-3 py-1 rounded-lg"
                          >
                            Approve &amp; Generate ID/Pass
                          </button>
                          <button
                            onClick={() => rejectApplication(a.id)}
                            className="bg-rose-100 hover:bg-rose-200 text-rose-800 font-semibold px-2.5 py-1 rounded-lg"
                          >
                            Reject
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* 2. NABL Lab Reports Submitted for Admin Action */}
        <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
          <h2 className="font-bold text-base flex items-center gap-2">
            <FlaskConical className="w-4 h-4 text-sky-600" />
            2. NABL Lab Test Reports (Review &amp; Enforce Below)
          </h2>
          {reports.length === 0 ? (
            <p className="text-xs text-slate-500 py-3">
              No lab reports uploaded yet. Reports submitted on the NABL Lab portal appear here.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {reports.map((r) => (
                <div key={r.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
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
                      <strong>{r.manufacturer_name}</strong>
                      {r.product_name && (
                        <span className="text-slate-500">• Batch: {r.product_name}</span>
                      )}
                    </div>
                    <div className="text-slate-600">
                      Scope: {r.test_scope} {r.notes ? `— ${r.notes}` : ''}
                    </div>
                  </div>
                  <div className="text-slate-400">
                    {new Date(r.test_date).toISOString().slice(0, 10)} • by {r.submitted_by}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 3. Manufacturer Compliance Enforcement & Batch Recalls */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
            <h2 className="font-bold text-base flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-rose-600" />
              3. Manufacturer Compliance Control
            </h2>
            <div className="divide-y divide-slate-100 text-xs">
              {manufacturers.map((m) => (
                <div key={m.id} className="py-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-sm">{m.name}</div>
                    <div className="text-slate-500">
                      Audit:{' '}
                      <strong
                        className={
                          m.audit_status === 'COMPLIANT' ? 'text-emerald-700' : 'text-rose-700'
                        }
                      >
                        {m.audit_status}
                      </strong>{' '}
                      • NABL: <strong>{m.nabl_status}</strong> • Key:{' '}
                      <code>{m.active_kid || 'None'}</code>
                    </div>
                  </div>
                  <button
                    onClick={() => toggleCompliance(m)}
                    className={`px-3 py-1.5 rounded-lg font-semibold text-white flex items-center gap-1 ${
                      m.audit_status === 'COMPLIANT'
                        ? 'bg-rose-600 hover:bg-rose-700'
                        : 'bg-emerald-600 hover:bg-emerald-700'
                    }`}
                  >
                    {m.audit_status === 'COMPLIANT' ? (
                      <>
                        <XCircle className="w-3.5 h-3.5" /> Suspend
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                      </>
                    )}
                  </button>
                </div>
              ))}
            </div>
          </section>

          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
            <h2 className="font-bold text-base flex items-center gap-2">
              <AlertOctagon className="w-4 h-4 text-rose-600" />
              4. Emergency Batch Recall
            </h2>
            <div className="space-y-2.5 max-h-80 overflow-y-auto text-xs">
              {batches.map((b) => (
                <div key={b.id} className="border border-slate-200 rounded-xl p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="font-bold">{b.product_name}</div>
                      <div className="text-slate-500">
                        {b.manufacturer_name} • CoA: {b.coa_status} • Units: {b.total_units}
                      </div>
                    </div>
                    <button
                      onClick={() => toggleRecall(b)}
                      className={`px-3 py-1.5 rounded-lg font-semibold ${
                        b.is_recalled
                          ? 'bg-slate-200 text-slate-800'
                          : 'bg-rose-600 hover:bg-rose-700 text-white'
                      }`}
                    >
                      {b.is_recalled ? 'Lift Recall' : 'Recall Batch'}
                    </button>
                  </div>
                  <input
                    type="text"
                    placeholder="Recall reason..."
                    value={recallReasons[b.id] ?? b.recall_reason ?? ''}
                    onChange={(e) =>
                      setRecallReasons({ ...recallReasons, [b.id]: e.target.value })
                    }
                    className="w-full border border-slate-300 rounded-lg px-2.5 py-1 text-xs"
                  />
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* 5. Live Scan & Clone Interception Feed */}
        <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
          <h2 className="font-bold text-base flex items-center gap-2">
            <Activity className="w-4 h-4 text-slate-700" />
            5. Live Scan &amp; Clone Interception Audit Feed
          </h2>
          <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 text-xs">
            {logs.length === 0 ? (
              <p className="text-slate-400 py-4">No scan events recorded yet.</p>
            ) : (
              logs.map((l) => (
                <div key={l.log_id} className="py-2 flex flex-wrap justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`font-bold px-2 py-0.5 rounded-full text-[10px] ${
                        l.verdict === 'FLAGGED_CLONE' || l.verdict === 'RECALLED'
                          ? 'bg-rose-100 text-rose-800'
                          : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {l.verdict}
                    </span>
                    <span className="font-medium">{l.product_name}</span>
                    <span className="font-mono text-slate-500">({l.verification_mode})</span>
                    <span className="font-mono text-slate-400">IP: {l.ip_subnet}</span>
                  </div>
                  <span className="text-slate-400">
                    {new Date(l.scanned_at).toLocaleString()}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
