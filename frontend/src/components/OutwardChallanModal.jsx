import React, { useEffect, useMemo, useState } from 'react';
import { Package, User, ClipboardList, Plus, Trash2, CheckCircle } from 'lucide-react';
import { Modal, FormControl, SearchableSelect } from './ui.jsx';
import { successToast, errorToast } from '../utils/toast';

const API_BASE = import.meta.env.VITE_API_BASE_URL || (import.meta.env.PROD ? '/api' : 'http://localhost:5000');

// Outward Challan for a subcontracted job card, opened inside Production Plan › Configure Work Order.
// Same fields, same rules and the same API (/outward-challans) as Job Card › truck icon — Job Card page is not used.
// jobCard: { id, job_card_no, work_order_id, item_code, operation_name, planned_qty, produced_qty, dispatch_qty, vendor_id, outward_challan_id }
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const OutwardChallanModal = ({ jobCard, onClose, onSaved }) => {
  const [form, setForm] = useState(null);
  const [items, setItems] = useState([]);
  // Subcontractor: chosen from Production › Subcontractor Master only (the plan's subcontractor is filled in)
  const [subs, setSubs] = useState([]);
  const [subId, setSubId] = useState('');
  const [saving, setSaving] = useState(false);
  const token = () => localStorage.getItem('authToken');

  // items (as in the Job Card challan) and the subcontractors
  useEffect(() => {
    if (!jobCard) return;
    const h = { headers: { 'Authorization': `Bearer ${token()}` } };
    fetch(`${API_BASE}/items?includeAll=true`, h).then(r => (r.ok ? r.json() : [])).then(d => setItems(Array.isArray(d) ? d : [])).catch(() => {});
    setSubId(jobCard.subcontractor_id ? String(jobCard.subcontractor_id) : '');
    fetch(`${API_BASE}/subcontractors`, h).then(r => (r.ok ? r.json() : [])).then(d => setSubs(Array.isArray(d) ? d : [])).catch(() => {});
  }, [jobCard]);
  // editing a saved challan: show the subcontractor of its vendor
  useEffect(() => {
    if (!form?.id || !form.vendorId || !subs.length) return;
    const s = subs.find(x => String(x.challan_vendor_id) === String(form.vendorId));
    if (s) setSubId(String(s.id));
  }, [form?.id, form?.vendorId, subs]); // eslint-disable-line react-hooks/exhaustive-deps

  // the form: a new challan for the qty still with us, or the last DISPATCHED challan to edit (same as Job Card)
  useEffect(() => {
    if (!jobCard) { setForm(null); return; }
    let cancelled = false;
    (async () => {
      let allChallans = [];
      let latest = null;
      if (jobCard.outward_challan_id) {
        try {
          const r = await fetch(`${API_BASE}/outward-challans/job-card/${jobCard.id}`, { headers: { 'Authorization': `Bearer ${token()}` } });
          if (r.ok) { latest = await r.json(); allChallans = latest.allChallans || []; }
        } catch { /* treated as no challan */ }
      }
      if (cancelled) return;
      const planned = parseFloat(jobCard.planned_qty || 0);
      const received = parseFloat(jobCard.produced_qty || 0);
      const openDispatch = allChallans
        .filter(ch => ch.status === 'DISPATCHED')
        .reduce((t, ch) => t + Math.max(0, parseFloat(ch.dispatch_qty || 0) - parseFloat(ch.received_qty || 0)), 0);
      // challan_qty: given by Configure Work Order (qty still to send for this operation / plan)
      const remaining = parseFloat(jobCard.challan_qty) > 0 ? parseFloat(jobCard.challan_qty) : planned - received - openDispatch;
      if (remaining > 0) {
        setForm({
          vendorId: jobCard.vendor_id || '',
          operationName: jobCard.operation_name || '',
          plannedQty: planned,
          expectedReturnDate: '',
          dispatchDate: today(),
          dispatchQty: remaining,
          dispatchNotes: '',
          materialItems: [{ itemCode: jobCard.item_code || '', requiredQty: remaining, releaseQty: remaining }]
        });
        return;
      }
      if (latest && latest.status === 'DISPATCHED') {
        setForm({
          id: latest.id,
          vendorId: latest.vendor_id || '',
          operationName: latest.operation_name || jobCard.operation_name || '',
          plannedQty: latest.planned_qty || jobCard.planned_qty || 0,
          expectedReturnDate: latest.expected_return_date ? latest.expected_return_date.split('T')[0] : '',
          dispatchDate: latest.dispatch_date ? latest.dispatch_date.split('T')[0] : today(),
          dispatchQty: latest.dispatch_qty || jobCard.planned_qty || 0,
          dispatchNotes: latest.notes || '',
          materialItems: (latest.items || []).map(i => ({ itemCode: i.item_code, requiredQty: i.required_qty, releaseQty: i.release_qty }))
        });
        return;
      }
      errorToast('All quantities have been fully dispatched and received.');
      onClose();
    })();
    return () => { cancelled = true; };
  }, [jobCard]); // eslint-disable-line react-hooks/exhaustive-deps

  const itemOptions = useMemo(() => items.map(i => ({
    value: i.item_code,
    label: `${i.item_code} | ${i.material_name || i.item_description || ''}`,
    itemName: ''
  })), [items]);

  const setItem = (idx, patch) => setForm(prev => ({ ...prev, materialItems: prev.materialItems.map((it, i) => (i === idx ? { ...it, ...patch } : it)) }));

  const save = async () => {
    if (!form) return;
    if (!subId) { errorToast('Select the subcontractor'); return; }
    try {
      setSaving(true);
      const isEdit = !!form.id;
      // the challan is saved to the subcontractor's vendor record (made once and linked when missing)
      const vr = await fetch(`${API_BASE}/subcontractors/${subId}/challan-vendor`, {
        method: 'POST', headers: { 'Authorization': `Bearer ${token()}` }
      });
      const vb = await vr.json().catch(() => ({}));
      if (!vr.ok || !vb.vendorId) { errorToast(vb.message || 'Could not link the subcontractor for the challan'); return; }
      const r = await fetch(isEdit ? `${API_BASE}/outward-challans/${form.id}` : `${API_BASE}/outward-challans`, {
        method: isEdit ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token()}` },
        body: JSON.stringify({ ...form, vendorId: vb.vendorId, jobCardId: jobCard.id, workOrderId: jobCard.work_order_id })
      });
      if (r.ok) {
        successToast(isEdit ? 'Outward Challan updated successfully' : 'Outward Challan created successfully');
        onSaved && onSaved();
        onClose();
      } else {
        const b = await r.json().catch(() => ({}));
        errorToast(b.message || b.error || (isEdit ? 'Failed to update outward challan' : 'Failed to create outward challan'));
      }
    } catch {
      errorToast('Error saving outward challan');
    } finally {
      setSaving(false);
    }
  };

  const planned = parseFloat(jobCard?.planned_qty || 0);
  const received = parseFloat(jobCard?.produced_qty || 0);

  return (
    <Modal isOpen={!!jobCard && !!form} onClose={onClose} title="Outward Challan" size="2xl" overlayClassName="z-[60]">
      {/* both needed: on close jobCard is cleared one render before the form */}
      {jobCard && form && (
        <div className="p-1 space-y-2">
          <div className="flex items-center gap-2 p-2 bg-slate-50 rounded border border-slate-100">
            <div className="p-2 bg-indigo-100 text-indigo-600 rounded"><Package className="w-5 h-5" /></div>
            <div>
              <h3 className="text-sm text-slate-900">Dispatch Job Card {jobCard.job_card_no} to Vendor</h3>
              <p className="text-xs text-slate-500">Create an outward challan for subcontracted operations{jobCard.wo_number ? ` · ${jobCard.wo_number}` : ''}</p>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-2 bg-indigo-50/50 p-2.5 rounded border border-indigo-100/30 text-center">
            <div><p className="text-[10px] text-slate-500 font-medium uppercase">Planned Qty</p><p className="text-sm font-bold text-slate-800">{planned.toFixed(2)}</p></div>
            <div><p className="text-[10px] text-slate-500 font-medium uppercase">Dispatched Qty</p><p className="text-sm font-bold text-indigo-600">{parseFloat(jobCard.dispatch_qty || 0).toFixed(2)}</p></div>
            <div><p className="text-[10px] text-slate-500 font-medium uppercase">Received Qty</p><p className="text-sm font-bold text-emerald-600">{received.toFixed(2)}</p></div>
            <div><p className="text-[10px] text-slate-500 font-medium uppercase">Pending Vendor</p><p className="text-sm font-bold text-amber-600">{Math.max(0, planned - received).toFixed(2)}</p></div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            <FormControl label="Operation"><div className="p-2 bg-slate-50 border border-slate-200 rounded text-xs text-slate-700">{form.operationName}</div></FormControl>
            <FormControl label="Quantity"><div className="p-2 bg-slate-50 border border-slate-200 rounded text-xs text-slate-700">{form.plannedQty} units</div></FormControl>
          </div>

          {/* Subcontractor: from Production › Subcontractor Master only; the plan's subcontractor is filled in */}
          <div className="bg-amber-50/50 border border-amber-100 rounded p-2 space-y-2">
            <div className="flex items-center gap-2 text-amber-800">
              <User className="w-4 h-4" /><span className="text-xs">Subcontractor</span>
              {jobCard.subcontractor_id && String(jobCard.subcontractor_id) === String(subId) && (
                <span className="ml-auto text-[10px] text-amber-700">from Configure Work Order</span>
              )}
            </div>
            <SearchableSelect
              options={subs
                .filter(s => s.status === 'ACTIVE' || String(s.id) === String(subId))
                .map(s => ({ value: String(s.id), label: s.subcontractor_name, code: s.subcontractor_code || '' }))}
              value={subId}
              onChange={(e) => setSubId(String(e.target.value || ''))}
              placeholder={subs.length ? 'Search and select subcontractor...' : 'No subcontractors — add in Subcontractor Master'}
              subLabelField="code"
              allowCustom={false}
            />
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-slate-700"><ClipboardList className="w-4 h-4" /><span className="text-xs">Required Material Release</span></div>
              <button type="button" onClick={() => setForm(prev => ({ ...prev, materialItems: [...prev.materialItems, { itemCode: '', requiredQty: 0, releaseQty: 0 }] }))}
                className="flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-700 px-2 py-1 bg-indigo-50 rounded">
                <Plus className="w-3 h-3" /> Add Item
              </button>
            </div>
            <div className="border border-slate-100 rounded">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-100">
                  <tr>
                    <th className="p-2 text-slate-500">Item Code</th>
                    <th className="p-2 text-slate-500 text-center">Required Qty</th>
                    <th className="p-2 text-slate-500 text-center">Release Qty</th>
                    <th className="p-2 text-slate-500 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {form.materialItems.length === 0 ? (
                    <tr><td colSpan="4" className="px-3 py-4 text-center text-slate-400 italic">No materials added</td></tr>
                  ) : form.materialItems.map((item, idx) => (
                    <tr key={idx}>
                      <td className="px-2 py-1.5 min-w-[200px]">
                        <SearchableSelect options={itemOptions} value={item.itemCode} onChange={(e) => setItem(idx, { itemCode: e.target.value })}
                          placeholder="Select Item..." subLabelField="itemName" allowCustom={false} openUpwards={idx >= 1} />
                      </td>
                      <td className="px-2 py-1.5 text-center">
                        <input type="number" value={item.requiredQty} onChange={(e) => setItem(idx, { requiredQty: e.target.value })}
                          className="w-20 px-2 py-1 border border-slate-200 rounded text-center outline-none focus:border-indigo-500" />
                      </td>
                      <td className="px-2 py-1.5 text-center">
                        <input type="number" value={item.releaseQty} onChange={(e) => setItem(idx, { releaseQty: e.target.value })}
                          className="w-20 px-2 py-1 bg-indigo-50 border border-indigo-100 rounded text-center text-indigo-600 outline-none" />
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <button type="button" onClick={() => setForm(prev => ({ ...prev, materialItems: prev.materialItems.filter((_, i) => i !== idx) }))}
                          className="p-1 text-slate-400 hover:text-rose-600"><Trash2 className="w-3.5 h-3.5" /></button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <FormControl label="Dispatch Date">
              <input type="date" value={form.dispatchDate} onChange={(e) => setForm(prev => ({ ...prev, dispatchDate: e.target.value }))}
                className="w-full p-2 border border-slate-200 rounded text-xs outline-none focus:border-indigo-500" />
            </FormControl>
            <FormControl label="Expected Return Date">
              <input type="date" value={form.expectedReturnDate} onChange={(e) => setForm(prev => ({ ...prev, expectedReturnDate: e.target.value }))}
                className="w-full p-2 border border-slate-200 rounded text-xs outline-none focus:border-indigo-500" />
            </FormControl>
            <FormControl label="Dispatch Quantity">
              <div className="relative">
                <input type="number" value={form.dispatchQty} onChange={(e) => setForm(prev => ({ ...prev, dispatchQty: e.target.value }))}
                  className="w-full p-2 bg-slate-50 border border-slate-200 rounded text-xs outline-none focus:border-indigo-500" />
                <span className="absolute right-3 top-2 text-xs text-slate-400">Units</span>
              </div>
            </FormControl>
          </div>

          <FormControl label="Dispatch Notes">
            <textarea rows="2" placeholder="Any specific instructions for the vendor..." value={form.dispatchNotes}
              onChange={(e) => setForm(prev => ({ ...prev, dispatchNotes: e.target.value }))}
              className="w-full p-2 border border-slate-200 rounded text-xs outline-none focus:border-indigo-500 resize-none" />
          </FormControl>

          <div className="flex justify-end items-center gap-2 pt-4 border-t border-slate-100">
            <button type="button" onClick={onClose} className="p-2 text-xs text-slate-500 hover:text-slate-700">Cancel</button>
            <button type="button" onClick={save} disabled={saving}
              className="flex items-center gap-2 px-6 py-2 bg-indigo-600 text-white rounded hover:bg-indigo-700 transition-all text-xs shadow-lg shadow-indigo-100 disabled:opacity-60">
              <CheckCircle className="w-4 h-4" />
              {saving ? 'Saving…' : form.id ? 'Update Outward Challan' : 'Create Outward Challan'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
};

export default OutwardChallanModal;
