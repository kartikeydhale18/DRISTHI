import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ShieldCheck,
  AlertOctagon,
  RefreshCw,
  PlusCircle,
  QrCode,
  Activity,
  ExternalLink,
  RotateCcw,
} from 'lucide-react';

const ROLE_KEYS = {
  admin: 'dristhi_admin_key_2026',
  manufacturer: 'dristhi_mfg_key_2026',
  lab: 'dristhi_lab_key_2026',
};

export default function AdminPage() {
  const [role, setRole] = useState('admin');
  const [manufacturers, setManufacturers] = useState([]);
  const [batches, setBatches] = useState([]);
  const [demoUnits, setDemoUnits] = useState([]);
  const [logs, setLogs] = useState([]);
  const [statusMsg, setStatusMsg] = useState(null);
  const [exportedBatch, setExportedBatch] = useState(null);

  const [newBatch, setNewBatch] = useState({
    manufacturer_id: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
    product_name: 'Organic Cold-Pressed Mustard Oil 1L',
    locked_mrp: '320',
    mfg_date: new Date().toISOString().slice(0, 10),
    expiry_date: '2027-06-20',
    verification_mode: 'MODE_1',
    unit_quantity: '25',
  });

  const headers = {
    'Content-Type': 'application/json',
    'X-API-Key': ROLE_KEYS[role],
  };

  async function loadAll() {
    try {
      const [mfgRes, batchRes, unitRes] = await Promise.all([
        fetch('/api/manufacturers', { headers }),
        fetch('/api/batches', { headers }),
        fetch('/api/demo/units'),
      ]);
      if (mfgRes.ok) setManufacturers((await mfgRes.json()).manufacturers || []);
      if (batchRes.ok) setBatches((await batchRes.json()).batches || []);
      if (unitRes.ok) setDemoUnits((await unitRes.json()).units || []);

      if (role === 'admin') {
        const logRes = await fetch('/api/logs?limit=30', { headers });
        if (logRes.ok) setLogs((await logRes.json()).logs || []);
      }
    } catch (err) {
      setStatusMsg({ type: 'error', text: err.message });
    }
  }

  useEffect(() => {
    loadAll();
  }, [role]);

  async function toggleCompliance(mfg) {
    const nextAudit = mfg.audit_status === 'COMPLIANT' ? 'SUSPENDED' : 'COMPLIANT';
    const nextNabl = nextAudit === 'COMPLIANT' ? 'APPROVED' : 'REJECTED';
    const res = await fetch(`/api/manufacturers/${mfg.id}/compliance`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ audit_status: nextAudit, nabl_status: nextNabl }),
    });
    const data = await res.json();
    if (!res.ok) {
      setStatusMsg({ type: 'error', text: data.message || 'Action requires admin or lab role.' });
    } else {
      setStatusMsg({
        type: 'success',
        text: `${mfg.name} → ${data.data.audit_status} / NABL: ${data.data.nabl_status}`,
      });
      loadAll();
    }
  }

  async function handleCreateBatch(e) {
    e.preventDefault();
    const res = await fetch('/api/batches', {
      method: 'POST',
      headers: {
        ...headers,
        'Idempotency-Key': crypto.randomUUID(),
      },
      body: JSON.stringify({
        ...newBatch,
        locked_mrp: Number(newBatch.locked_mrp),
        unit_quantity: Number(newBatch.unit_quantity),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setStatusMsg({
        type: 'error',
        text: `${data.code || res.status}: ${data.reasons ? data.reasons.join('; ') : data.message}`,
      });
    } else {
      setStatusMsg({
        type: 'success',
        text: `Batch ${data.batch_id.slice(0, 8)}... created (${data.generated_units} units, kid: ${data.key_id}).`,
      });
      loadAll();
    }
  }

  async function toggleRecall(batch) {
    const res = await fetch(`/api/batches/${batch.id}/recall`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        is_recalled: !batch.is_recalled,
        recall_reason: 'NABL Lab Assay Failure: Synthetic adulterant detected in shelf sample lot.',
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setStatusMsg({ type: 'error', text: data.message });
    } else {
      setStatusMsg({
        type: 'success',
        text: `Batch ${batch.id.slice(0, 8)}... is_recalled=${data.is_recalled} (${data.invalidated_units} units updated).`,
      });
      loadAll();
    }
  }

  async function exportBatchQr(batchId) {
    const res = await fetch(`/api/batches/${batchId}/export?limit=6&qr=true`, { headers });
    const data = await res.json();
    if (res.ok) setExportedBatch(data);
  }

  async function simulateClone(unitId) {
    const res = await fetch(`/api/demo/simulate-clone/${unitId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ simulated_device_count: 10 }),
    });
    const data = await res.json();
    setStatusMsg({
      type: res.ok ? 'success' : 'error',
      text: res.ok
        ? `Unit ${unitId.slice(0, 8)}... → ${data.new_status} (${data.distinct_devices_logged} devices)`
        : data.message,
    });
    loadAll();
  }

  async function resetUnit(unitId) {
    await fetch(`/api/demo/reset-unit/${unitId}`, { method: 'POST' });
    setStatusMsg({ type: 'success', text: `Unit ${unitId.slice(0, 8)}... reset to ACTIVE.` });
    loadAll();
  }

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900">
      <header className="bg-slate-900 text-white px-6 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link to="/" className="flex items-center gap-2 font-bold text-lg">
            <ShieldCheck className="w-6 h-6 text-emerald-400" />
            DRISTHI Control Panel
          </Link>
          <span className="text-xs bg-slate-800 text-slate-300 px-2.5 py-0.5 rounded-full">
            RBAC + Compliance Gate
          </span>
        </div>
        <div className="flex items-center gap-3">
          <label className="text-xs text-slate-300">Active Role:</label>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value)}
            className="bg-slate-800 text-white text-xs rounded-lg px-2.5 py-1.5 border border-slate-700"
          >
            <option value="admin">admin (Full Control + Logs)</option>
            <option value="manufacturer">manufacturer (Issue Batches)</option>
            <option value="lab">lab (Compliance & Recall)</option>
          </select>
          <button
            onClick={loadAll}
            className="bg-slate-800 hover:bg-slate-700 p-1.5 rounded-lg border border-slate-700"
            title="Refresh"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </header>

      <main className="max-w-6xl mx-auto p-6 space-y-6">
        {statusMsg && (
          <div
            className={`rounded-xl px-4 py-3 text-sm font-medium border ${
              statusMsg.type === 'error'
                ? 'bg-rose-50 border-rose-300 text-rose-900'
                : 'bg-emerald-50 border-emerald-300 text-emerald-900'
            }`}
          >
            {statusMsg.text}
          </div>
        )}

        {/* 1. Manufacturer Compliance Kill-Switch */}
        <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
          <h2 className="font-bold text-base">1. Compliance-Gated Manufacturers</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="text-xs uppercase text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-2">Manufacturer</th>
                  <th className="py-2">Audit Status</th>
                  <th className="py-2">NABL Status</th>
                  <th className="py-2">Monthly Cap</th>
                  <th className="py-2">Key ID</th>
                  <th className="py-2 text-right">Kill Switch</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {manufacturers.map((m) => (
                  <tr key={m.id}>
                    <td className="py-2.5 font-medium">
                      {m.name}
                      <div className="text-[11px] font-mono text-slate-400">{m.id}</div>
                    </td>
                    <td className="py-2.5">
                      <span
                        className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                          m.audit_status === 'COMPLIANT'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-rose-100 text-rose-800'
                        }`}
                      >
                        {m.audit_status}
                      </span>
                    </td>
                    <td className="py-2.5 text-xs font-semibold">{m.nabl_status}</td>
                    <td className="py-2.5 font-mono text-xs">{m.monthly_unit_cap.toLocaleString()}</td>
                    <td className="py-2.5 font-mono text-xs">{m.active_kid || '—'}</td>
                    <td className="py-2.5 text-right">
                      <button
                        onClick={() => toggleCompliance(m)}
                        className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-700 text-white"
                      >
                        Toggle {m.audit_status === 'COMPLIANT' ? 'SUSPEND' : 'APPROVE'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* 2. Batch Issuance + Batch Registry */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleCreateBatch}
            className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3"
          >
            <h2 className="font-bold text-base flex items-center gap-2">
              <PlusCircle className="w-4 h-4 text-emerald-600" />
              2. Issue Signed Batch
            </h2>
            <select
              value={newBatch.manufacturer_id}
              onChange={(e) => setNewBatch({ ...newBatch, manufacturer_id: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            >
              {manufacturers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.audit_status})
                </option>
              ))}
            </select>
            <input
              type="text"
              value={newBatch.product_name}
              onChange={(e) => setNewBatch({ ...newBatch, product_name: e.target.value })}
              placeholder="Product Name"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              required
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                value={newBatch.locked_mrp}
                onChange={(e) => setNewBatch({ ...newBatch, locked_mrp: e.target.value })}
                placeholder="MRP (INR)"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                required
              />
              <input
                type="number"
                value={newBatch.unit_quantity}
                onChange={(e) => setNewBatch({ ...newBatch, unit_quantity: e.target.value })}
                placeholder="Quantity"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                required
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={newBatch.verification_mode}
                onChange={(e) => setNewBatch({ ...newBatch, verification_mode: e.target.value })}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
              >
                <option value="MODE_1">MODE_1 (Concealed)</option>
                <option value="MODE_2">MODE_2 (Open Pack)</option>
              </select>
              <input
                type="date"
                value={newBatch.expiry_date}
                onChange={(e) => setNewBatch({ ...newBatch, expiry_date: e.target.value })}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                required
              />
            </div>
            <button
              type="submit"
              className="w-full bg-emerald-600 hover:bg-emerald-700 text-white py-2 rounded-lg text-xs font-semibold"
            >
              Mint Ed25519 Signed Units
            </button>
          </form>

          <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
            <h2 className="font-bold text-base">3. Batches & Emergency Recall</h2>
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {batches.map((b) => (
                <div
                  key={b.id}
                  className="border border-slate-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <div className="font-semibold text-sm flex items-center gap-2">
                      {b.product_name}
                      {b.is_recalled && (
                        <span className="bg-rose-600 text-white text-[10px] px-2 py-0.5 rounded-full">
                          RECALLED
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500">
                      {b.verification_mode} • ₹{b.locked_mrp} • Units: {b.total_units} (Claimed:{' '}
                      {b.claimed_units}, Flagged: {b.flagged_units})
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => exportBatchQr(b.id)}
                      className="text-xs px-2.5 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 flex items-center gap-1"
                    >
                      <QrCode className="w-3.5 h-3.5" /> Export QR
                    </button>
                    <button
                      onClick={() => toggleRecall(b)}
                      className={`text-xs px-2.5 py-1.5 rounded-lg font-semibold flex items-center gap-1 ${
                        b.is_recalled
                          ? 'bg-slate-200 text-slate-800'
                          : 'bg-rose-600 hover:bg-rose-700 text-white'
                      }`}
                    >
                      <AlertOctagon className="w-3.5 h-3.5" />
                      {b.is_recalled ? 'Restore' : 'Recall Batch'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Exported QR Preview */}
        {exportedBatch && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-bold text-sm">
                Exported Pre-Signed QR Units: {exportedBatch.product_name}
              </h2>
              <button
                onClick={() => setExportedBatch(null)}
                className="text-xs text-slate-500 hover:text-slate-900"
              >
                Close
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3">
              {exportedBatch.units.map((u) => (
                <Link
                  key={u.unit_id}
                  to={`/v/${encodeURIComponent(u.token)}`}
                  className="border border-slate-200 rounded-xl p-2 text-center hover:border-emerald-500 transition"
                >
                  {u.qr_data_url && (
                    <img src={u.qr_data_url} alt={u.unit_id} className="w-full rounded" />
                  )}
                  <div className="text-[10px] font-mono text-slate-500 mt-1">
                    {u.unit_id.slice(0, 8)}... ({u.status})
                  </div>
                </Link>
              ))}
            </div>
          </section>
        )}

        {/* 4. Demo Units & Clone Simulator */}
        <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
          <h2 className="font-bold text-base">4. Non-Prod Demo Units & Mode 2 Clone Simulator</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="uppercase text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-2">Unit ID</th>
                  <th className="py-2">Product</th>
                  <th className="py-2">Mode</th>
                  <th className="py-2">Status</th>
                  <th className="py-2">Devices</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {demoUnits.slice(0, 8).map((u) => (
                  <tr key={u.unit_id}>
                    <td className="py-2 font-mono">{u.unit_id.slice(0, 12)}...</td>
                    <td className="py-2 font-medium">{u.product_name}</td>
                    <td className="py-2 font-mono">{u.verification_mode}</td>
                    <td className="py-2 font-semibold">{u.status}</td>
                    <td className="py-2">{u.distinct_device_count}</td>
                    <td className="py-2 text-right space-x-2">
                      <Link
                        to={`/v/${encodeURIComponent(u.token)}`}
                        className="inline-flex items-center gap-1 text-emerald-700 font-semibold hover:underline"
                      >
                        Scan <ExternalLink className="w-3 h-3" />
                      </Link>
                      <button
                        onClick={() => simulateClone(u.unit_id)}
                        className="px-2 py-1 rounded bg-amber-100 hover:bg-amber-200 text-amber-900 font-semibold"
                      >
                        Simulate 10x Clone
                      </button>
                      <button
                        onClick={() => resetUnit(u.unit_id)}
                        className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" /> Reset
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* 5. Chronological Audit Log Feed */}
        {role === 'admin' && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
            <h2 className="font-bold text-base flex items-center gap-2">
              <Activity className="w-4 h-4 text-slate-600" />
              5. Live Chronological Audit Log Feed
            </h2>
            <div className="max-h-64 overflow-y-auto text-xs font-mono divide-y divide-slate-100">
              {logs.length === 0 ? (
                <p className="text-slate-400 py-4">No scan logs recorded yet.</p>
              ) : (
                logs.map((l) => (
                  <div key={l.log_id} className="py-2 flex flex-wrap justify-between gap-2">
                    <span>
                      #{l.log_id} • {l.verdict} • unit:{l.unit_id.slice(0, 8)}... • ip:{l.ip_subnet}
                    </span>
                    <span className="text-slate-400">
                      {new Date(l.scanned_at).toLocaleString()}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
