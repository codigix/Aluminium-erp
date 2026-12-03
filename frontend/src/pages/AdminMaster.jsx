import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Card, Modal, FormControl, DataTable, Button } from '../components/ui.jsx';
import {
  ShieldCheck, UserPlus, Mail, Phone, Pencil, Eye, EyeOff, Trash2, Power, KeyRound,
  Upload, RotateCw, Users, UserCheck, UserX, Sparkles, BadgeCheck, PenTool, X, CheckCircle2
} from 'lucide-react';
import Swal from 'sweetalert2';
import { successToast, errorToast } from '../utils/toast';
import { getFileUrl } from '../utils/url';

const API_BASE = import.meta.env.VITE_API_BASE_URL || (import.meta.env.PROD ? '/api' : 'http://localhost:5000/api');

const DEFAULT_DESIGNATION = 'Admin Approver';
const EMPTY_FORM = { adminName: '', email: '', mobile: '', designation: DEFAULT_DESIGNATION };

const initials = (name = '') => name.trim().split(/\s+/).slice(0, 2).map(p => p[0]?.toUpperCase()).join('') || 'A';

const inputClass = 'w-full px-3 py-2.5 bg-white border border-slate-200 rounded-lg text-sm text-slate-800 placeholder:text-slate-400 focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 outline-none transition disabled:bg-slate-50 disabled:text-slate-500';

const Avatar = ({ name, size = 'h-10 w-10 text-sm' }) => (
  <div className={`${size} rounded-full bg-rose-50 border border-rose-100 text-rose-600 font-bold flex items-center justify-center flex-shrink-0`}>
    {initials(name)}
  </div>
);

const StatusPill = ({ status }) => {
  const active = status === 'ACTIVE';
  return (
    <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold border whitespace-nowrap ${active ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-emerald-500' : 'bg-slate-400'}`} />
      {active ? 'Active' : 'Inactive'}
    </span>
  );
};

const IconAction = ({ title, onClick, tone = 'slate', disabled = false, children }) => {
  const tones = {
    slate: 'text-slate-600 bg-slate-50 border-slate-200 hover:bg-slate-100 hover:text-slate-900',
    indigo: 'text-indigo-600 bg-indigo-50 border-indigo-100 hover:bg-indigo-100',
    emerald: 'text-emerald-600 bg-emerald-50 border-emerald-100 hover:bg-emerald-100',
    amber: 'text-amber-600 bg-amber-50 border-amber-100 hover:bg-amber-100',
    violet: 'text-violet-600 bg-violet-50 border-violet-100 hover:bg-violet-100',
    rose: 'text-rose-600 bg-rose-50 border-rose-100 hover:bg-rose-100'
  };
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`h-7 w-7 flex-shrink-0 flex items-center justify-center rounded-md border transition-all active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed ${tones[tone]}`}
    >
      {children}
    </button>
  );
};

const SectionTitle = ({ icon: Icon, children }) => (
  <div className="flex items-center gap-2 pb-2 mb-3 border-b border-slate-100">
    <span className="p-1.5 rounded-md bg-rose-50 text-rose-500"><Icon size={14} /></span>
    <p className="text-[11px] uppercase font-bold tracking-wider text-slate-500">{children}</p>
  </div>
);

const AdminMaster = () => {
  const [admins, setAdmins] = useState([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Add / Edit / View modal
  const [showModal, setShowModal] = useState(false);
  const [mode, setMode] = useState('add'); // add | edit | view
  const [selected, setSelected] = useState(null);
  const [formData, setFormData] = useState(EMPTY_FORM);
  const [signatureFile, setSignatureFile] = useState(null);
  const [signaturePreview, setSignaturePreview] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef(null);

  // Create Login modal
  const [loginAdmin, setLoginAdmin] = useState(null);
  const [loginForm, setLoginForm] = useState({ username: '', password: '', roleId: '' });
  const [loginOptions, setLoginOptions] = useState({ department: null, roles: [] });
  const [showPassword, setShowPassword] = useState(false);
  const [loginSubmitting, setLoginSubmitting] = useState(false);

  const authHeaders = () => ({ 'Authorization': `Bearer ${localStorage.getItem('authToken')}` });

  const fetchAdmins = async () => {
    try {
      setLoading(true);
      const res = await fetch(`${API_BASE}/admin-master`, { headers: { ...authHeaders(), 'Content-Type': 'application/json' } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Failed to load admins');
      setAdmins(Array.isArray(data) ? data : []);
    } catch (e) {
      errorToast(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchAdmins(); }, []);

  const stats = useMemo(() => ({
    total: admins.length,
    active: admins.filter(a => a.status === 'ACTIVE').length,
    inactive: admins.filter(a => a.status !== 'ACTIVE').length,
    logins: admins.filter(a => a.user_id).length
  }), [admins]);

  // ── Add / Edit / View ──
  const resetForm = () => {
    setFormData(EMPTY_FORM);
    setSignatureFile(null);
    setSignaturePreview('');
    setSelected(null);
    setDragOver(false);
  };

  const closeModal = () => { setShowModal(false); resetForm(); };

  const openAdd = () => { resetForm(); setMode('add'); setShowModal(true); };

  const openWith = (admin, nextMode) => {
    setSelected(admin);
    setFormData({
      adminName: admin.admin_name || '',
      email: admin.email || '',
      mobile: admin.mobile || '',
      designation: admin.designation || DEFAULT_DESIGNATION
    });
    setSignatureFile(null);
    setSignaturePreview(admin.authorized_signature ? getFileUrl(admin.authorized_signature) : '');
    setMode(nextMode);
    setShowModal(true);
  };

  const pickSignature = (file) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) { errorToast('Please upload an image file (PNG / JPG)'); return; }
    setSignatureFile(file);
    setSignaturePreview(URL.createObjectURL(file));
  };

  const removeSignature = () => {
    setSignatureFile(null);
    setSignaturePreview('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!formData.adminName.trim()) return errorToast('Admin Name is required');
    if (!formData.email.trim()) return errorToast('Email Address is required');

    setSubmitting(true);
    try {
      const body = new FormData();
      body.append('adminName', formData.adminName.trim());
      body.append('email', formData.email.trim());
      body.append('mobile', formData.mobile.trim());
      body.append('designation', formData.designation.trim() || DEFAULT_DESIGNATION);
      if (signatureFile) body.append('authorizedSignature', signatureFile);
      if (mode === 'edit' && !signaturePreview) body.append('removeSignature', 'true');

      const isEdit = mode === 'edit';
      const res = await fetch(isEdit ? `${API_BASE}/admin-master/${selected.id}` : `${API_BASE}/admin-master`, {
        method: isEdit ? 'PUT' : 'POST',
        headers: authHeaders(),
        body
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Operation failed');

      successToast(isEdit ? 'Admin updated successfully' : 'Admin added successfully');
      closeModal();
      fetchAdmins();
    } catch (err) {
      errorToast(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  // ── Activate / Deactivate ──
  const handleToggleStatus = async (admin) => {
    const next = admin.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
    if (next === 'INACTIVE') {
      const ok = await Swal.fire({
        title: 'Deactivate admin?',
        text: admin.user_id ? `${admin.admin_name} will no longer be able to sign in.` : `${admin.admin_name} will be marked inactive.`,
        icon: 'question', showCancelButton: true, confirmButtonColor: '#f59e0b', confirmButtonText: 'Deactivate'
      });
      if (!ok.isConfirmed) return;
    }
    try {
      const res = await fetch(`${API_BASE}/admin-master/${admin.id}/status`, {
        method: 'PATCH',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: next })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to change status');
      successToast(`${admin.admin_name} is now ${next === 'ACTIVE' ? 'active' : 'inactive'}`);
      fetchAdmins();
    } catch (err) {
      errorToast(err.message);
    }
  };

  // ── Delete ──
  const handleDelete = async (admin) => {
    const ok = await Swal.fire({
      title: 'Delete admin?',
      text: `"${admin.admin_name}" will be removed from the Admin Master.${admin.user_id ? ' Their login will be deactivated.' : ''}`,
      icon: 'warning', showCancelButton: true, confirmButtonColor: '#ef4444', confirmButtonText: 'Delete'
    });
    if (!ok.isConfirmed) return;
    try {
      const res = await fetch(`${API_BASE}/admin-master/${admin.id}`, { method: 'DELETE', headers: authHeaders() });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete admin');
      successToast('Admin deleted');
      fetchAdmins();
    } catch (err) {
      errorToast(err.message);
    }
  };

  // ── Create Login ──
  const generatePassword = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789@#$';
    const pwd = Array.from(crypto.getRandomValues(new Uint32Array(10))).map(n => chars[n % chars.length]).join('');
    setLoginForm(f => ({ ...f, password: pwd }));
    setShowPassword(true);
  };

  const openCreateLogin = async (admin) => {
    setLoginAdmin(admin);
    setLoginForm({ username: admin.email || '', password: '', roleId: '' });
    setShowPassword(false);
    try {
      const res = await fetch(`${API_BASE}/admin-master/login-options`, { headers: authHeaders() });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load roles');
      setLoginOptions(data);
      if (data.roles?.length === 1) setLoginForm(f => ({ ...f, roleId: String(data.roles[0].id) }));
    } catch (err) {
      errorToast(err.message);
    }
  };

  const submitCreateLogin = async (e) => {
    e.preventDefault();
    if (!loginForm.roleId) return errorToast('Select a role');
    if (loginForm.password.length < 6) return errorToast('Password must be at least 6 characters');
    setLoginSubmitting(true);
    try {
      const res = await fetch(`${API_BASE}/admin-master/${loginAdmin.id}/create-login`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: loginForm.username.trim(), password: loginForm.password, roleId: Number(loginForm.roleId) })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create login');
      const created = loginAdmin;
      const pwd = loginForm.password;
      setLoginAdmin(null);
      fetchAdmins();
      Swal.fire({
        icon: 'success',
        title: 'Login created',
        html: `<div style="text-align:left;font-size:13px;line-height:1.7">
          <div><b>${created.admin_name}</b> can now sign in with:</div>
          <div style="margin-top:8px;padding:10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-family:monospace">
            Username: ${loginForm.username.trim() || created.email}<br/>Password: ${pwd}
          </div>
          <div style="margin-top:8px;color:#64748b">Share these credentials securely — the password is not shown again.</div></div>`,
        confirmButtonColor: '#f43f5e'
      });
    } catch (err) {
      errorToast(err.message);
    } finally {
      setLoginSubmitting(false);
    }
  };

  // ── Table ──
  const columns = [
    {
      label: 'Admin Name',
      key: 'admin_name',
      sortable: true,
      render: (val, row) => (
        <div className="flex items-center gap-2.5 min-w-[150px]">
          <Avatar name={val} />
          <div className="flex flex-col">
            <span className="font-semibold text-slate-900 text-sm leading-tight">{val}</span>
            {row.user_id
              ? <span className="inline-flex items-center gap-1 text-[10px] text-violet-600 font-medium mt-0.5"><BadgeCheck size={11} /> Login: {row.login_username}</span>
              : <span className="text-[10px] text-slate-400 mt-0.5">No login yet</span>}
          </div>
        </div>
      )
    },
    {
      label: 'Email',
      key: 'email',
      sortable: true,
      render: (val) => (
        <span className="inline-flex items-center gap-1.5 text-slate-600 text-xs break-all"><Mail size={13} className="text-slate-400 flex-shrink-0" />{val}</span>
      )
    },
    {
      label: 'Mobile',
      key: 'mobile',
      render: (val) => val
        ? <span className="inline-flex items-center gap-1.5 text-slate-600 text-xs font-mono whitespace-nowrap"><Phone size={13} className="text-slate-400 flex-shrink-0" />{val}</span>
        : <span className="text-slate-300">—</span>
    },
    {
      label: 'Designation',
      key: 'designation',
      sortable: true,
      render: (val) => (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-100 text-indigo-700 text-[10px] font-semibold whitespace-nowrap">
          <ShieldCheck size={12} />{val || DEFAULT_DESIGNATION}
        </span>
      )
    },
    {
      label: 'Signature',
      key: 'authorized_signature',
      render: (val) => val ? (
        <div className="h-9 w-20 rounded-md border border-slate-200 bg-white flex items-center justify-center p-1">
          <img
            src={getFileUrl(val)}
            alt="Signature"
            className="max-h-full max-w-full object-contain"
            onError={(e) => { e.target.style.display = 'none'; }}
          />
        </div>
      ) : <span className="inline-flex items-center gap-1 text-[11px] text-slate-400"><PenTool size={12} />Not uploaded</span>
    },
    {
      label: 'Status',
      key: 'status',
      sortable: true,
      render: (val) => <StatusPill status={val} />
    },
    {
      label: 'Actions',
      key: 'id',
      width: '176px',
      className: 'text-right',
      render: (_, row) => (
        <div className="flex items-center justify-end gap-1 whitespace-nowrap">
          <IconAction title="View" tone="slate" onClick={() => openWith(row, 'view')}><Eye size={14} /></IconAction>
          <IconAction title="Edit" tone="indigo" onClick={() => openWith(row, 'edit')}><Pencil size={14} /></IconAction>
          <IconAction
            title={row.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
            tone={row.status === 'ACTIVE' ? 'amber' : 'emerald'}
            onClick={() => handleToggleStatus(row)}
          >
            <Power size={14} />
          </IconAction>
          <IconAction
            title={row.user_id ? `Login exists (${row.login_username})` : (row.status === 'ACTIVE' ? 'Create Login' : 'Activate the admin to create a login')}
            tone="violet"
            disabled={!!row.user_id || row.status !== 'ACTIVE'}
            onClick={() => openCreateLogin(row)}
          >
            <KeyRound size={14} />
          </IconAction>
          <IconAction title="Delete" tone="rose" onClick={() => handleDelete(row)}><Trash2 size={14} /></IconAction>
        </div>
      )
    }
  ];

  const viewOnly = mode === 'view';
  const statCards = [
    { label: 'Total Admins', value: stats.total, icon: Users, soft: 'bg-rose-50 text-rose-500' },
    { label: 'Active', value: stats.active, icon: UserCheck, soft: 'bg-emerald-50 text-emerald-600' },
    { label: 'Inactive', value: stats.inactive, icon: UserX, soft: 'bg-slate-100 text-slate-500' },
    { label: 'Logins Created', value: stats.logins, icon: KeyRound, soft: 'bg-indigo-50 text-indigo-600' }
  ];

  return (
    <div className="p-4 space-y-4">
      {/* Title header card (same style as the other master pages) */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 bg-white p-4 rounded-xl border border-slate-100 shadow-sm">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-rose-500" />
            Admin Master
          </h1>
          <p className="text-slate-500 text-xs mt-1">Manage Admin approvers, their authorized signatures and sign-in access</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            variant="default"
            size="sm"
            onClick={fetchAdmins}
            icon={RotateCw}
            className="text-slate-600 hover:bg-slate-50"
            disabled={loading}
          >
            Refresh
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={openAdd}
            icon={UserPlus}
            className="bg-rose-500 hover:bg-rose-600 text-white border-none shadow-lg shadow-rose-200"
          >
            Add New Admin
          </Button>
        </div>
      </div>
      {/* Stat tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {statCards.map(({ label, value, icon: Icon, soft }) => (
          <Card key={label} className="p-3.5 border border-slate-100 rounded-xl bg-white shadow-sm hover:shadow-md transition-all duration-300">
            <div className="flex items-center gap-3">
              <div className={`p-3 rounded-xl ${soft}`}><Icon size={18} /></div>
              <div>
                <p className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold">{label}</p>
                <p className="text-2xl font-bold text-slate-800 leading-tight">{value}</p>
              </div>
            </div>
          </Card>
        ))}
      </div>

      {/* Table */}
      <Card className="border border-slate-100 rounded-2xl bg-white shadow-sm p-0 overflow-hidden">
        <DataTable
          columns={columns}
          data={admins}
          loading={loading}
          fitContainer
          pageSize={10}
          searchPlaceholder="Search by Admin Name or Email..."
          emptyMessage="No admins found. Click “Add New Admin” to create one."
          customFilter={(row, q) =>
            String(row.admin_name || '').toLowerCase().includes(q) || String(row.email || '').toLowerCase().includes(q)
          }
        />
      </Card>

      {/* Add / Edit / View */}
      <Modal
        isOpen={showModal}
        onClose={closeModal}
        title={mode === 'add' ? 'Add New Admin' : mode === 'edit' ? 'Edit Admin' : 'Admin Details'}
        size="2xl"
      >
        <form onSubmit={handleSubmit} className="space-y-5 p-1">
          {viewOnly && selected && (
            <div className="flex items-center gap-4 p-4 rounded-xl bg-slate-50 border border-slate-100">
              <Avatar name={selected.admin_name} size="h-14 w-14 text-lg" />
              <div className="flex-1 min-w-0">
                <p className="text-base font-bold text-slate-900 truncate">{selected.admin_name}</p>
                <p className="text-xs text-slate-500 truncate">{selected.email}</p>
              </div>
              <StatusPill status={selected.status} />
            </div>
          )}

          <div>
            <SectionTitle icon={Users}>Admin Personal</SectionTitle>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <FormControl label="Admin Name *">
                <input
                  type="text" className={inputClass} placeholder="e.g. Rajesh Kulkarni"
                  value={formData.adminName} disabled={viewOnly} required
                  onChange={(e) => setFormData({ ...formData, adminName: e.target.value })}
                />
              </FormControl>
              <FormControl label="Email Address *">
                <input
                  type="email" className={inputClass} placeholder="name@company.com"
                  value={formData.email} disabled={viewOnly} required
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                />
              </FormControl>
              <FormControl label="Mobile Number">
                <input
                  type="tel" className={inputClass} placeholder="e.g. 98XXXXXXXX"
                  value={formData.mobile} disabled={viewOnly}
                  onChange={(e) => setFormData({ ...formData, mobile: e.target.value })}
                />
              </FormControl>
              <FormControl label="Designation">
                <input
                  type="text" className={inputClass} placeholder={DEFAULT_DESIGNATION}
                  value={formData.designation} disabled={viewOnly}
                  onChange={(e) => setFormData({ ...formData, designation: e.target.value })}
                />
              </FormControl>
            </div>
          </div>

          <div>
            <SectionTitle icon={PenTool}>Authorized Signature</SectionTitle>
            {signaturePreview ? (
              <div className="relative rounded-xl border border-slate-200 bg-white p-4 flex items-center justify-center min-h-[130px]">
                <img src={signaturePreview} alt="Authorized signature" className="max-h-28 max-w-full object-contain" />
                {!viewOnly && (
                  <div className="absolute top-2 right-2 flex gap-1.5">
                    <button type="button" onClick={() => fileInputRef.current?.click()} className="h-7 px-2.5 rounded-lg bg-slate-900/80 text-white text-[11px] font-semibold hover:bg-slate-900 flex items-center gap-1">
                      <Upload size={12} /> Replace
                    </button>
                    <button type="button" onClick={removeSignature} title="Remove" className="h-7 w-7 rounded-lg bg-rose-500 text-white hover:bg-rose-600 flex items-center justify-center">
                      <X size={13} />
                    </button>
                  </div>
                )}
              </div>
            ) : viewOnly ? (
              <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-400">No signature uploaded</div>
            ) : (
              <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => { e.preventDefault(); setDragOver(false); pickSignature(e.dataTransfer.files?.[0]); }}
                className={`cursor-pointer rounded-xl border-2 border-dashed p-6 text-center transition-all ${dragOver ? 'border-rose-400 bg-rose-50' : 'border-slate-200 bg-slate-50/60 hover:border-rose-300 hover:bg-rose-50/40'}`}
              >
                <div className="mx-auto mb-2 h-11 w-11 rounded-full bg-white border border-slate-200 shadow-sm flex items-center justify-center text-rose-500">
                  <Upload size={18} />
                </div>
                <p className="text-sm font-semibold text-slate-700">Click to upload or drag &amp; drop</p>
                <p className="text-[11px] text-slate-400 mt-0.5">PNG or JPG with a transparent or white background works best</p>
              </div>
            )}
            <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={(e) => pickSignature(e.target.files?.[0])} />
          </div>

          {viewOnly && selected && (
            <div className="flex items-center gap-2 p-3 rounded-xl border border-violet-100 bg-violet-50/60 text-xs text-violet-700">
              <KeyRound size={14} />
              {selected.user_id
                ? <span>Login: <b>{selected.login_username}</b> · {selected.login_role_name || 'role not set'} · {selected.login_status === 'ACTIVE' ? 'can sign in' : 'sign-in disabled'}</span>
                : <span>No login has been created for this admin yet.</span>}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <Button variant="default" size="sm" type="button" onClick={closeModal}>{viewOnly ? 'Close' : 'Cancel'}</Button>
            {!viewOnly && (
              <Button variant="primary" size="sm" type="submit" disabled={submitting} className="bg-rose-500 hover:bg-rose-600 text-white border-none shadow-md shadow-rose-200">
                {submitting ? 'Saving...' : mode === 'edit' ? 'Update Admin' : 'Save Admin'}
              </Button>
            )}
          </div>
        </form>
      </Modal>

      {/* Create Login */}
      <Modal isOpen={!!loginAdmin} onClose={() => setLoginAdmin(null)} title="Create Login" size="lg">
        {loginAdmin && (
          <form onSubmit={submitCreateLogin} className="space-y-4 p-1">
            <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-50 border border-slate-100">
              <Avatar name={loginAdmin.admin_name} />
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900 truncate">{loginAdmin.admin_name}</p>
                <p className="text-xs text-slate-500 truncate">{loginAdmin.designation || DEFAULT_DESIGNATION} · {loginAdmin.email}</p>
              </div>
            </div>

            <FormControl label="Username *">
              <input
                type="text" className={inputClass} required
                value={loginForm.username} placeholder={loginAdmin.email}
                onChange={(e) => setLoginForm({ ...loginForm, username: e.target.value })}
              />
            </FormControl>

            <FormControl label={`Role * ${loginOptions.department ? `(${loginOptions.department.name})` : ''}`}>
              <select
                className={inputClass} required value={loginForm.roleId}
                onChange={(e) => setLoginForm({ ...loginForm, roleId: e.target.value })}
              >
                <option value="">Select role</option>
                {loginOptions.roles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </FormControl>

            <FormControl label="Password *">
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <input
                    type={showPassword ? 'text' : 'password'} className={`${inputClass} pr-10`} required minLength={6}
                    value={loginForm.password} placeholder="Minimum 6 characters"
                    onChange={(e) => setLoginForm({ ...loginForm, password: e.target.value })}
                  />
                  <button type="button" onClick={() => setShowPassword(s => !s)} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                <button type="button" onClick={generatePassword} className="px-3 rounded-lg border border-violet-200 bg-violet-50 text-violet-700 text-xs font-semibold hover:bg-violet-100 flex items-center gap-1.5 whitespace-nowrap">
                  <Sparkles size={14} /> Generate
                </button>
              </div>
            </FormControl>

            <div className="flex items-start gap-2 text-[11px] text-slate-500 bg-slate-50 rounded-lg p-2.5">
              <CheckCircle2 size={14} className="text-emerald-500 mt-0.5 flex-shrink-0" />
              <span>The login uses the admin's email and is created in the Admin department. Deactivating the admin later also disables the login.</span>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <Button variant="default" size="sm" type="button" onClick={() => setLoginAdmin(null)}>Cancel</Button>
              <Button variant="primary" size="sm" type="submit" disabled={loginSubmitting} className="bg-violet-600 hover:bg-violet-700 text-white border-none shadow-md shadow-violet-200">
                {loginSubmitting ? 'Creating...' : 'Create Login'}
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
};

export default AdminMaster;
