import Swal from 'sweetalert2';
import { getFileUrl } from './url';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

/**
 * Approve prompt shared by the Quotation and Purchase Order approval screens.
 * Shows who is approving (people from Admin Master) with a preview of their authorized signature, a checkbox to
 * choose whether the signature is printed on the PDF, plus optional remarks.
 *
 * @param {Function} authFetch  the screen's own fetch helper (path -> parsed JSON)
 * @param {{title: string, html?: string, confirmButtonText?: string}} options
 * @returns {Promise<{adminId: number|null, remarks: string|null, printSignature: boolean}|null>} null when cancelled
 */
export const promptApprovalWithAdmin = async (authFetch, { title, html = '', confirmButtonText = 'Approve' }) => {
  let approvers = [];
  try {
    const list = await authFetch('/admin-master/approvers');
    approvers = Array.isArray(list) ? list : [];
  } catch (e) {
    approvers = [];
  }

  const options = approvers.map(a =>
    `<option value="${a.id}">${esc(a.admin_name)}${a.designation ? ` — ${esc(a.designation)}` : ''}</option>`
  ).join('');

  const adminBlock = approvers.length
    ? `<div style="text-align:left;margin-top:10px">
         <label for="swal-admin" style="font-size:12px;font-weight:600;color:#334155">Approved by (Admin) *</label>
         <select id="swal-admin" class="swal2-select" style="width:100%;margin:4px 0 0;padding:6px 8px;font-size:13px;min-width:0">
           <option value="">Select admin…</option>${options}
         </select>
         <div id="swal-sig" style="margin-top:8px"></div>
         <label id="swal-print-wrap" style="display:flex;align-items:center;gap:8px;margin-top:8px;font-size:12.5px;color:#334155;cursor:pointer">
           <input type="checkbox" id="swal-print" style="width:16px;height:16px;accent-color:#059669;margin:0" />
           <span>Print signature on the PDF (optional)</span>
         </label>
       </div>`
    : '';

  const res = await Swal.fire({
    title,
    html: `<div style="font-size:12.5px;line-height:1.45">${html}</div>${adminBlock}<textarea id="swal-remarks" class="swal2-textarea" placeholder="Approval remarks (optional)" style="width:100%;height:56px;margin:10px 0 0;font-size:13px;padding:8px"></textarea>`,
    showCancelButton: true,
    confirmButtonText,
    confirmButtonColor: '#059669',
    focusConfirm: false,
    width: '27rem',
    padding: '1rem',
    didOpen: () => {
      // compact popup
      const t = Swal.getTitle();
      if (t) { t.style.fontSize = '17px'; t.style.padding = '0 0 4px'; t.style.margin = '0'; }
      const act = Swal.getActions();
      if (act) act.style.marginTop = '12px';

      const sel = document.getElementById('swal-admin');
      const box = document.getElementById('swal-sig');
      const chk = document.getElementById('swal-print');
      const wrap = document.getElementById('swal-print-wrap');

      const render = () => {
        if (!sel || !box || !chk) return;
        const a = approvers.find(x => String(x.id) === sel.value);
        const hasSig = !!(a && a.has_signature);
        chk.disabled = !hasSig;
        if (wrap) { wrap.style.opacity = hasSig ? '1' : '0.5'; wrap.style.cursor = hasSig ? 'pointer' : 'not-allowed'; }
        if (!a) { box.innerHTML = ''; return; }
        if (!hasSig) {
          chk.checked = false;
          box.innerHTML = `<div style="display:flex;align-items:center;gap:8px;border:1px solid #fde68a;background:#fffbeb;border-radius:8px;padding:6px 10px;font-size:11.5px;color:#b45309">
               <span style="font-weight:700">!</span> No signature uploaded for this admin — the PDF will print without one.
             </div>`;
          return;
        }
        const on = chk.checked;
        box.innerHTML = `<div style="display:flex;align-items:center;gap:10px;border:1px solid ${on ? '#a7f3d0' : '#e2e8f0'};background:${on ? '#ecfdf5' : '#f8fafc'};border-radius:8px;padding:6px 10px">
               <span style="display:flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:${on ? '#059669' : '#94a3b8'};color:#fff;font-size:12px;font-weight:700;flex-shrink:0">${on ? '✓' : '✕'}</span>
               <div style="flex:1;min-width:0;font-size:11.5px;color:${on ? '#047857' : '#64748b'};font-weight:600">${on ? 'Signature will be printed on the PDF' : 'Signature will not be printed (name only)'}</div>
               <div style="background:#fff;border:1px solid #e2e8f0;border-radius:6px;padding:2px 6px;height:38px;display:flex;align-items:center;opacity:${on ? '1' : '0.4'}">
                 <img src="${esc(getFileUrl(a.authorized_signature))}" alt="Signature" style="max-height:32px;max-width:90px;object-fit:contain" onerror="this.replaceWith(document.createTextNode('—'))" />
               </div>
             </div>`;
      };
      if (sel) {
        sel.addEventListener('change', () => { if (chk) chk.checked = false; render(); }); // a newly picked admin: the approver ticks it if the signature should print
        if (chk) chk.addEventListener('change', render);
        render();
      }
    },
    preConfirm: () => {
      const adminId = document.getElementById('swal-admin')?.value || '';
      if (approvers.length && !adminId) {
        Swal.showValidationMessage('Select the Admin who is approving');
        return false;
      }
      const chk = document.getElementById('swal-print');
      const remarks = (document.getElementById('swal-remarks')?.value || '').trim();
      return { adminId: adminId ? Number(adminId) : null, remarks: remarks || null, printSignature: chk ? (chk.checked && !chk.disabled) : true };
    }
  });

  return res.isConfirmed ? res.value : null;
};
