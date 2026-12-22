import React, { useState, useEffect } from 'react';
import { Building2, Phone, MapPin, Mail, Pencil, Power, Trash2, RefreshCw, Plus, Users, CheckCircle2, PauseCircle, Handshake } from 'lucide-react';
import { Modal, DataTable } from '../components/ui.jsx';
import Swal from 'sweetalert2';
import { successToast, errorToast } from '../utils/toast';

const API_BASE = import.meta.env.VITE_API_BASE_URL || (import.meta.env.PROD ? '/api' : 'http://localhost:5000');

// Production › Subcontractor Master: job-work subcontractors used by Sub-Contract operations in
// Production Plan › Configure Work Order. Kept apart from purchase suppliers (vendors).
const EMPTY = {
  subcontractor_code: '', subcontractor_name: '', contact_person: '', phone: '', email: '', gstin: '',
  address: '', services: '', default_rate: '', lead_time_days: '', vendor_id: '', status: 'ACTIVE', remarks: ''
};

const inputCls = 'w-full h-9 px-2.5 bg-white border border-slate-200 rounded-md text-xs text-slate-800 placeholder:text-slate-400 focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 outline-none transition-all';

// one labelled input; span = columns it takes in its section (of 3)
const Field = ({ label, children, span = 1, hint }) => (
  <div className={`space-y-1 ${span === 3 ? 'md:col-span-3' : span === 2 ? 'md:col-span-2' : ''}`}>
    <label className="block text-[11px] font-medium text-slate-600">{label}</label>
    {children}
    {hint && <p className="text-[10px] text-slate-400">{hint}</p>}
  </div>
);

// a titled group of fields in the form
const Section = ({ icon: Icon, title, children }) => (
  <div className="rounded-lg border border-slate-200 bg-white">
    <div className="flex items-center gap-2 px-3 py-2 border-b border-slate-100 bg-slate-50/70 rounded-t-lg">
      <Icon className="w-3.5 h-3.5 text-indigo-600" />
      <span className="text-xs font-semibold text-slate-700">{title}</span>
    </div>
    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-3">{children}</div>
  </div>
);

const SubcontractorMaster = () => {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [formData, setFormData] = useState(EMPTY);
  const [statusFilter, setStatusFilter] = useState('ALL');

  const authHeaders = (json) => ({
    'Authorization': `Bearer ${localStorage.getItem('authToken')}`,
    ...(json ? { 'Content-Type': 'application/json' } : {})
  });

  const fetchRows = async () => {
    try {
      setLoading(true);
      const r = await fetch(`${API_BASE}/subcontractors`, { headers: authHeaders() });
      if (!r.ok) throw new Error('Failed to load subcontractors');
      const d = await r.json();
      setRows(Array.isArray(d) ? d : []);
    } catch (e) {
      errorToast(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchRows();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const openAdd = async () => {
    setEditingId(null);
    setFormData(EMPTY);
    setShowForm(true);
    try {
      const r = await fetch(`${API_BASE}/subcontractors/next-code`, { headers: authHeaders() });
      if (r.ok) {
        const d = await r.json();
        setFormData((prev) => (prev.subcontractor_code ? prev : { ...prev, subcontractor_code: d.nextCode || '' }));
      }
    } catch { /* code is made on save when empty */ }
  };

  const openEdit = (row) => {
    setEditingId(row.id);
    setFormData(Object.fromEntries(Object.keys(EMPTY).map((k) => [k, row[k] === null || row[k] === undefined ? '' : String(row[k])])));
    setShowForm(true);
  };

  const closeForm = () => { setShowForm(false); setEditingId(null); setFormData(EMPTY); };

  const set = (k) => (e) => { const v = e.target.value; setFormData((prev) => ({ ...prev, [k]: v })); };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!formData.subcontractor_name.trim()) { errorToast('Enter the subcontractor name'); return; }
    try {
      setSaving(true);
      const r = await fetch(editingId ? `${API_BASE}/subcontractors/${editingId}` : `${API_BASE}/subcontractors`, {
        method: editingId ? 'PUT' : 'POST',
        headers: authHeaders(true),
        body: JSON.stringify(formData)
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(b.message || 'Failed to save subcontractor');
      successToast(editingId ? 'Subcontractor updated' : 'Subcontractor added');
      closeForm();
      fetchRows();
    } catch (err) {
      errorToast(err.message);
    } finally {
      setSaving(false);
    }
  };

  const toggleStatus = async (row) => {
    const next = row.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
    try {
      const r = await fetch(`${API_BASE}/subcontractors/${row.id}`, {
        method: 'PUT', headers: authHeaders(true), body: JSON.stringify({ ...row, status: next })
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(b.message || 'Failed to update status');
      successToast(`${row.subcontractor_name} is now ${next === 'ACTIVE' ? 'active' : 'inactive'}`);
      fetchRows();
    } catch (err) {
      errorToast(err.message);
    }
  };

  const handleDelete = async (row) => {
    const res = await Swal.fire({
      title: 'Delete subcontractor?',
      text: `${row.subcontractor_name} — if it is already used on a production plan it is set Inactive instead.`,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#d33',
      confirmButtonText: 'Yes, delete'
    });
    if (!res.isConfirmed) return;
    try {
      const r = await fetch(`${API_BASE}/subcontractors/${row.id}`, { method: 'DELETE', headers: authHeaders() });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(b.message || 'Failed to delete');
      successToast(b.deactivated ? 'Used on a production plan — set Inactive' : 'Subcontractor deleted');
      fetchRows();
    } catch (err) {
      errorToast(err.message);
    }
  };

  const active = rows.filter((r) => r.status === 'ACTIVE').length;
  const shown = statusFilter === 'ALL' ? rows : rows.filter((r) => (statusFilter === 'ACTIVE' ? r.status === 'ACTIVE' : r.status !== 'ACTIVE'));
  const AVATAR = ['bg-indigo-100 text-indigo-700', 'bg-emerald-100 text-emerald-700', 'bg-amber-100 text-amber-700', 'bg-sky-100 text-sky-700', 'bg-rose-100 text-rose-700', 'bg-violet-100 text-violet-700'];
  const avatarCls = (name) => AVATAR[String(name || '').split('').reduce((s, c) => s + c.charCodeAt(0), 0) % AVATAR.length];

  const columns = [
    {
      label: 'Subcontractor', key: 'subcontractor_name', sortable: true,
      render: (v, row) => (
        <div className="flex items-center gap-3 min-w-[220px]">
          <div className={`w-9 h-9 shrink-0 rounded-full flex items-center justify-center text-sm font-semibold ${avatarCls(v)}`}>{(String(v || 'S').trim()[0] || 'S').toUpperCase()}</div>
          <div className="min-w-0">
            <div className="text-sm font-medium text-slate-900 truncate capitalize">{v}</div>
            <span className="inline-block mt-0.5 rounded bg-indigo-50 text-indigo-700 px-1.5 py-px text-[10px] font-mono font-medium">{row.subcontractor_code || '—'}</span>
          </div>
        </div>
      )
    },
    {
      label: 'Contact', key: 'contact_person',
      render: (v, row) => (
        <div className="space-y-0.5 min-w-[200px]">
          <div className="text-sm text-slate-800 capitalize">{v || <span className="text-slate-400">—</span>}</div>
          {row.phone && <a href={`tel:${row.phone}`} className="flex items-center gap-1.5 text-xs text-slate-500 hover:text-indigo-600"><Phone className="w-3 h-3" />{row.phone}</a>}
          {row.email && <a href={`mailto:${row.email}`} className="flex items-center gap-1.5 text-xs text-slate-500 hover:text-indigo-600"><Mail className="w-3 h-3" />{row.email}</a>}
        </div>
      )
    },
    { label: 'GSTIN', key: 'gstin', render: (v) => (v ? <span className="font-mono text-xs text-slate-700 tracking-wide">{v}</span> : <span className="text-slate-400">—</span>) },
    {
      label: 'Location', key: 'address',
      render: (v) => (v ? <span className="flex items-start gap-1.5 text-xs text-slate-600 max-w-[220px]"><MapPin className="w-3 h-3 mt-0.5 shrink-0 text-slate-400" /><span className="line-clamp-2">{v}</span></span> : <span className="text-slate-400">—</span>)
    },
    {
      label: 'Status', key: 'status',
      render: (v) => (
        <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${v === 'ACTIVE' ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' : 'bg-slate-100 text-slate-600 ring-1 ring-slate-200'}`}>
          <span className={`w-1.5 h-1.5 rounded-full ${v === 'ACTIVE' ? 'bg-emerald-500' : 'bg-slate-400'}`} />{v === 'ACTIVE' ? 'Active' : 'Inactive'}
        </span>
      )
    },
    {
      label: 'Actions', key: 'actions', className: 'text-right',
      render: (_, row) => (
        <div className="flex justify-end gap-1">
          <button onClick={() => openEdit(row)} className="inline-flex items-center gap-1 h-7 px-2 rounded-md text-xs text-indigo-700 hover:bg-indigo-50 transition-colors" title="Edit">
            <Pencil className="w-3.5 h-3.5" />Edit
          </button>
          <button onClick={() => toggleStatus(row)} className={`inline-flex items-center gap-1 h-7 px-2 rounded-md text-xs transition-colors ${row.status === 'ACTIVE' ? 'text-amber-700 hover:bg-amber-50' : 'text-emerald-700 hover:bg-emerald-50'}`} title={row.status === 'ACTIVE' ? 'Set Inactive' : 'Set Active'}>
            <Power className="w-3.5 h-3.5" />{row.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
          </button>
          <button onClick={() => handleDelete(row)} className="inline-flex items-center justify-center w-7 h-7 rounded-md text-rose-600 hover:bg-rose-50 transition-colors" title="Delete">
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      )
    }
  ];

  const cards = [
    { key: 'ALL', label: 'Total Subcontractors', value: rows.length, icon: Users, tone: 'text-indigo-600 bg-indigo-50', ring: 'ring-indigo-500' },
    { key: 'ACTIVE', label: 'Active', value: active, icon: CheckCircle2, tone: 'text-emerald-600 bg-emerald-50', ring: 'ring-emerald-500' },
    { key: 'INACTIVE', label: 'Inactive', value: rows.length - active, icon: PauseCircle, tone: 'text-slate-600 bg-slate-100', ring: 'ring-slate-400' },
  ];

  return (
    <div>
      <div className="flex flex-wrap justify-between items-start gap-3 mb-5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-indigo-600 text-white flex items-center justify-center shadow-sm"><Handshake className="w-5 h-5" /></div>
          <div>
            <h1 className="text-xl font-semibold text-slate-900">Subcontractor Master</h1>
            <p className="text-xs text-slate-500">Job-work partners for Sub-Contract operations in the Production Plan</p>
          </div>
        </div>
        <div className="flex gap-2">
          <button onClick={fetchRows} className="inline-flex items-center gap-1.5 h-9 px-3 bg-white border border-slate-200 text-slate-600 rounded-md text-xs hover:bg-slate-50 transition-all" title="Refresh">
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />Refresh
          </button>
          <button onClick={openAdd} className="inline-flex items-center gap-1.5 h-9 px-4 bg-indigo-600 text-white rounded-md text-xs font-medium hover:bg-indigo-700 shadow-sm transition-all active:scale-95">
            <Plus className="w-4 h-4" />Add Subcontractor
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
        {cards.map((c) => (
          <button key={c.key} type="button" onClick={() => setStatusFilter(c.key)}
            className={`flex items-center gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-left transition-all hover:shadow-sm ${statusFilter === c.key ? `ring-2 ${c.ring} border-transparent` : ''}`}>
            <div className={`w-10 h-10 rounded-lg flex items-center justify-center ${c.tone}`}><c.icon className="w-5 h-5" /></div>
            <div>
              <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">{c.label}</div>
              <div className="text-2xl font-semibold text-slate-900 leading-tight">{c.value}</div>
            </div>
          </button>
        ))}
      </div>

      <div className="rounded-lg border border-slate-200 bg-white px-4 pb-2 shadow-sm">
        <DataTable
          columns={columns} data={shown} loading={loading}
          searchPlaceholder="Search code, name, contact, GSTIN..."
          emptyMessage={rows.length ? 'No subcontractor matches this filter.' : 'No subcontractor yet. Click "Add Subcontractor" to add the first one.'}
          filterComponent={
            <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5">
              {[['ALL', 'All'], ['ACTIVE', 'Active'], ['INACTIVE', 'Inactive']].map(([k, l]) => (
                <button key={k} type="button" onClick={() => setStatusFilter(k)}
                  className={`h-7 px-3 rounded text-xs transition-colors ${statusFilter === k ? 'bg-white text-indigo-700 font-medium shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>{l}</button>
              ))}
            </div>
          }
        />
      </div>

      <Modal isOpen={showForm} onClose={closeForm} title={editingId ? 'Edit Subcontractor' : 'Add Subcontractor'} size="4xl">
        <form onSubmit={handleSubmit} className="space-y-3">
          {/* header strip: code, name and status at a glance */}
          <div className="flex flex-wrap items-center gap-3 rounded-lg bg-gradient-to-r from-indigo-50 to-white border border-indigo-100 px-3 py-2.5">
            <div className="w-10 h-10 shrink-0 rounded-lg bg-indigo-600 text-white flex items-center justify-center text-sm font-bold">
              {(formData.subcontractor_name.trim()[0] || 'S').toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-slate-800 truncate">{formData.subcontractor_name.trim() || 'New subcontractor'}</div>
              <div className="text-[11px] text-slate-500">{formData.subcontractor_code || 'Code is made on save'} · job-work partner for Sub-Contract operations</div>
            </div>
            {/* status as a switch */}
            <button type="button" onClick={() => setFormData((prev) => ({ ...prev, status: prev.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' }))}
              className="flex items-center gap-2 text-xs" title="Only active subcontractors show in Configure Work Order">
              <span className={`relative inline-block w-9 h-5 rounded-full transition-colors ${formData.status === 'ACTIVE' ? 'bg-emerald-500' : 'bg-slate-300'}`}>
                <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all ${formData.status === 'ACTIVE' ? 'left-[18px]' : 'left-0.5'}`} />
              </span>
              <span className={formData.status === 'ACTIVE' ? 'text-emerald-700 font-medium' : 'text-slate-500'}>{formData.status === 'ACTIVE' ? 'Active' : 'Inactive'}</span>
            </button>
          </div>

          <Section icon={Building2} title="Basic details">
            <Field label="Subcontractor Code" hint="Leave as is for the next number">
              <input type="text" className={`${inputCls} font-mono`} placeholder="SUB-0001" value={formData.subcontractor_code} onChange={set('subcontractor_code')} />
            </Field>
            <Field label={<>Subcontractor Name <span className="text-rose-500">*</span></>} span={2}>
              <input type="text" className={inputCls} placeholder="e.g., Shree Plating Works" value={formData.subcontractor_name} onChange={set('subcontractor_name')} required autoFocus />
            </Field>
          </Section>

          <Section icon={Phone} title="Contact">
            <Field label="Contact Person">
              <input type="text" className={inputCls} placeholder="Full name" value={formData.contact_person} onChange={set('contact_person')} />
            </Field>
            <Field label="Phone">
              <input type="tel" className={inputCls} placeholder="+91" value={formData.phone} onChange={set('phone')} />
            </Field>
            <Field label="Email">
              <input type="email" className={inputCls} placeholder="name@company.com" value={formData.email} onChange={set('email')} />
            </Field>
            <Field label="GSTIN">
              <input type="text" className={`${inputCls} font-mono uppercase`} maxLength={20} placeholder="27ABCDE1234F1Z5" value={formData.gstin} onChange={(e) => { const v = e.target.value.toUpperCase(); setFormData((prev) => ({ ...prev, gstin: v })); }} />
            </Field>
          </Section>

          <Section icon={MapPin} title="Address & remarks">
            <Field label="Address" span={2}>
              <textarea rows={2} className={`${inputCls} h-auto py-2 resize-none`} placeholder="Street, area, city, PIN" value={formData.address} onChange={set('address')} />
            </Field>
            <Field label="Remarks">
              <textarea rows={2} className={`${inputCls} h-auto py-2 resize-none`} placeholder="Notes for the team" value={formData.remarks} onChange={set('remarks')} />
            </Field>
          </Section>

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-slate-400"><span className="text-rose-500">*</span> required</span>
            <div className="flex gap-2">
              <button type="button" onClick={closeForm} className="px-4 h-9 text-xs text-slate-600 bg-white border border-slate-200 rounded-md hover:bg-slate-50">Cancel</button>
              <button type="submit" disabled={saving} className="px-5 h-9 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 disabled:opacity-60">
                {saving ? 'Saving…' : editingId ? 'Update Subcontractor' : 'Save Subcontractor'}
              </button>
            </div>
          </div>
        </form>
      </Modal>
    </div>
  );
};

export default SubcontractorMaster;
