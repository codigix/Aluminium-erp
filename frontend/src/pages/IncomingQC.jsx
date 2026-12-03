import { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams, useNavigate, useLocation } from 'react-router-dom';
import { Card, DataTable, Modal, FormControl, Tabs, Button } from '../components/ui.jsx';
import { Beaker, Clock, Inbox, Search, CheckCircle2, Eye, Edit, Trash2, ListTodo, AlertTriangle, RefreshCw, X, CheckCircle, XCircle, ShieldCheck, Mail, Paperclip, Send, Database, ShoppingCart, Truck, FileText, Plus } from 'lucide-react';
import Swal from 'sweetalert2';
import { successToast, errorToast } from '../utils/toast';
import { formatDimensions } from '../utils/formatters';
import LineDimensionEditor, { PREFIX_TO_CALC_SHAPE } from '../components/LineDimensionEditor.jsx';
import { calculateWeight } from '../utils/formatters';

// Receiving Size recorded on the GRN (record only) — text only when it differs from the ordered size
const receivedSizeText = (item) => {
  if (!item) return '';
  const keys = ['length', 'width', 'thickness', 'diameter', 'outer_diameter'];
  if (!keys.some(k => item[`received_${k}`] !== null && item[`received_${k}`] !== undefined)) return '';
  const rcv = { ...item };
  keys.forEach(k => { rcv[k] = item[`received_${k}`]; });
  const text = formatDimensions(rcv);
  return text && text !== formatDimensions(item) ? text : '';
};
import CompanySourceLock from '../components/CompanySourceLock.jsx';
import { useCompanyFilter, CompanyFilterSelect } from '../components/CompanyFilter.jsx';

const API_BASE = import.meta.env.VITE_API_BASE_URL || (import.meta.env.PROD ? '/api' : 'http://localhost:5000');

const qcStatusColors = {
  PENDING: { badge: 'bg-amber-100 text-amber-700 border-amber-200', label: 'Pending' },
  IN_PROGRESS: { badge: 'bg-blue-100 text-blue-700 border-blue-200', label: 'Partially' },
  PASSED: { badge: 'bg-emerald-100 text-emerald-700 border-emerald-200', label: 'Passed' },
  FAILED: { badge: 'bg-red-100 text-red-700 border-red-200', label: 'Failed' },
  SHORTAGE: { badge: 'bg-red-100 text-red-700 border-red-200', label: 'Shortage' },
  OVERAGE: { badge: 'bg-orange-100 text-orange-700 border-orange-200', label: 'Overage' },
  ACCEPTED: { badge: 'bg-emerald-100 text-emerald-700 border-emerald-200', label: 'Accepted' }
};

const IncomingQC = ({ initialTab = 'incoming' }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const getDeptPrefix = () => {
    const segments = location.pathname.split('/').filter(Boolean);
    const prefixes = ['sales', 'design', 'production', 'procurement', 'inventory', 'quality', 'shipment', 'accounts', 'hr', 'admin'];
    return prefixes.includes(segments[0]) ? `/${segments[0]}` : '';
  };
  const deptPrefix = getDeptPrefix();

  const [activeTab, setActiveTab] = useState(initialTab);
  const [qcInspections, setQcInspections] = useState([]);
  const [loading, setLoading] = useState(false);
  const [stats, setStats] = useState(null);
  const [selectedQC, setSelectedQC] = useState(null);
  // Sales Order company behind this GRN (GRN → PO → Material Request → Sales Order) + Company Master list for change requests
  const [qcCompanySource, setQcCompanySource] = useState(null);
  // List Company filter (Company Master), shared by all QC tabs
  const qcListCompanyFilter = useCompanyFilter();
  const qcCompanyOf = (q) => qcListCompanyFilter.companyOf({ grn: q.grn_id, fallback: q.host_company_id, fallbackName: q.host_company_name });
  const [qcHostCompanies, setQcHostCompanies] = useState([]);
  useEffect(() => {
    setQcCompanySource(null);
    if (!selectedQC?.grn_id || qcHostCompanies.length) return;
    const token = localStorage.getItem('authToken');
    fetch(`${API_BASE}/admin-company-master`, { headers: { 'Authorization': `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : []))
      .then(d => setQcHostCompanies(Array.isArray(d) ? d : []))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedQC?.grn_id]);
  const [showViewModal, setShowViewModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showEmailModal, setShowEmailModal] = useState(false);
  const [emailData, setEmailData] = useState({
    to: '',
    subject: '',
    message: '',
    attachPDF: true
  });
  const [uploadingQcId, setUploadingQcId] = useState(null);
  const invoiceInputRef = useRef(null);
  const attachmentsInputRef = useRef(null);
  const [attachments, setAttachments] = useState([]);
  const [isAttachmentsUploading, setIsAttachmentsUploading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  // Global allowed weight tolerance % for "Accept with Tolerance"
  const [qcTolerancePct, setQcTolerancePct] = useState(5);
  useEffect(() => {
    const token = localStorage.getItem('authToken');
    fetch(`${API_BASE}/qc-inspections/settings/tolerance`, { headers: { 'Authorization': `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d && Number.isFinite(parseFloat(d.tolerance_pct))) setQcTolerancePct(parseFloat(d.tolerance_pct)); })
      .catch(() => {});
  }, []);
  const editQcTolerance = async () => {
    const result = await Swal.fire({
      title: 'Allowed Tolerance (%)',
      text: 'Maximum weight variation (actual vs received) that QC may accept with "Accept with Tolerance".',
      input: 'number',
      inputValue: qcTolerancePct,
      inputAttributes: { min: 0, max: 100, step: '0.1' },
      showCancelButton: true,
      confirmButtonText: 'Save',
      inputValidator: (v) => (v === '' || !(parseFloat(v) >= 0 && parseFloat(v) <= 100) ? 'Enter a value between 0 and 100' : undefined)
    });
    if (!result.isConfirmed) return;
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${API_BASE}/qc-inspections/settings/tolerance`, {
        method: 'PUT',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tolerance_pct: parseFloat(result.value) })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || 'Failed to update tolerance');
      setQcTolerancePct(parseFloat(data.tolerance_pct));
      successToast(`Allowed tolerance set to ±${data.tolerance_pct}%`);
    } catch (err) {
      errorToast(err.message);
    }
  };
  const [editFormData, setEditFormData] = useState({
    status: '',
    remarks: '',
    defects: '',
    passQuantity: '',
    failQuantity: '',
    items: []
  });

  // URL Synchronization
  useEffect(() => {
    const path = location.pathname;
    const segments = path.split('/').filter(Boolean);
    const id = searchParams.get('id');

    // Tab Sync
    const isPrefixed = segments[0] !== 'incoming-qc';
    const tabSegment = isPrefixed ? segments[2] : segments[1];

    if (tabSegment === 'in-process') setActiveTab('in-process');
    else if (tabSegment === 'final') setActiveTab('final');
    else setActiveTab('incoming');

    // Modal Sync
    if (id) {
      if (segments.includes('view')) {
        const qc = qcInspections.find(q => q.id === parseInt(id));
        if (qc) {
          setSelectedQC(qc);
          setShowViewModal(true);
        }
      } else if (segments.includes('edit')) {
        handleEditQC(id);
      } else if (segments.includes('email')) {
        const qc = qcInspections.find(q => q.id === parseInt(id));
        if (qc) {
          setSelectedQC(qc);
          openEmailModal(qc);
        }
      }
    } else {
      setShowViewModal(false);
      setShowEditModal(false);
      setShowEmailModal(false);
    }
  }, [location.pathname, searchParams, qcInspections]);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const fetchQCInspections = useCallback(async () => {
    try {
      setLoading(true);
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/qc-inspections`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (response.status === 404) {
        setQcInspections([]);
        return;
      }

      if (!response.ok) throw new Error('Failed to fetch QC Inspections');
      const data = await response.json();
      setQcInspections(Array.isArray(data) ? data : []);
    } catch (error) {
      console.error('Error fetching QC Inspections:', error);
      setQcInspections([]);
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchStats = useCallback(async () => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/qc-inspections/stats`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (response.ok) {
        const data = await response.json();
        setStats({
          totalInspections: data.totalQc || 0,
          passed: (data.passedQc || 0) + (data.acceptedQc || 0),
          failed: data.failedQc || 0,
          pending: data.pendingQc || 0
        });
      }
    } catch (error) {
      console.error('Error fetching stats:', error);
    }
  }, []);

  useEffect(() => {
    fetchQCInspections();
    fetchStats();
  }, [fetchQCInspections, fetchStats]);

  const handleViewQC = (qc) => {
    const tabPath = activeTab === 'incoming' ? `${deptPrefix}/incoming-qc` : `${deptPrefix}/incoming-qc/${activeTab}`;
    navigate(`${tabPath}/view?id=${qc.id}`);
    fetchAttachments(qc.id);
  };

  const handleEditQC = async (qcOrId) => {
    const qcId = typeof qcOrId === 'object' ? qcOrId.id : parseInt(qcOrId);
    const tabPath = activeTab === 'incoming' ? `${deptPrefix}/incoming-qc` : `${deptPrefix}/incoming-qc/${activeTab}`;
    if (!location.pathname.includes('/edit')) {
      navigate(`${tabPath}/edit?id=${qcId}`);
    }

    let qc = typeof qcOrId === 'object' ? qcOrId : qcInspections.find(q => q.id === qcId);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${API_BASE}/qc-inspections/${qcId}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.ok) {
        const fullQc = await res.json();
        if (fullQc) qc = fullQc;
      }
    } catch (e) {
      console.error('Error fetching QC details:', e);
    }

    if (!qc) return;

    setSelectedQC(qc);
    fetchAttachments(qc.id);
    const items = (qc.items_detail || []).map(item => {
      const recQty = parseFloat(item.received_qty) || 0;
      const recWt = parseFloat(item.received_weight) || 0;

      const inspQty = (item.qc_inspection_qty !== undefined && item.qc_inspection_qty !== null && parseFloat(item.qc_inspection_qty) > 0)
        ? parseFloat(item.qc_inspection_qty)
        : recQty;
      const inspWt = (item.qc_inspection_weight !== undefined && item.qc_inspection_weight !== null && parseFloat(item.qc_inspection_weight) > 0)
        ? parseFloat(item.qc_inspection_weight)
        : recWt;

      const accQty = (item.accepted_qty !== undefined && item.accepted_qty !== null)
        ? parseFloat(item.accepted_qty)
        : inspQty;

      const rejQty = (item.rejected_qty !== undefined && item.rejected_qty !== null)
        ? parseFloat(item.rejected_qty)
        : Math.max(0, recQty - accQty);

      const accWt = (item.accepted_weight !== undefined && item.accepted_weight !== null)
        ? parseFloat(item.accepted_weight)
        : (recQty > 0 ? parseFloat(((accQty / recQty) * recWt).toFixed(3)) : inspWt);

      const rejWt = (item.rejected_weight !== undefined && item.rejected_weight !== null)
        ? parseFloat(item.rejected_weight)
        : Math.max(0, parseFloat((recWt - accWt).toFixed(3)));

      return {
        ...item,
        received_qty: recQty,
        received_weight: recWt,
        qc_inspection_qty: inspQty,
        qc_inspection_weight: inspWt,
        accepted_qty: accQty,
        rejected_qty: rejQty,
        accepted_weight: accWt,
        rejected_weight: rejWt,
        remarks: item.remarks || ''
      };
    });

    let overallStatus = qc.status;
    overallStatus = deriveQCStatus(items);

    setEditFormData({
      status: overallStatus,
      remarks: qc.remarks || '',
      defects: qc.defects || '',
      passQuantity: items.reduce((sum, item) => sum + (parseFloat(item.accepted_qty) || 0), 0),
      failQuantity: items.reduce((sum, item) => sum + (parseFloat(item.rejected_qty) || 0), 0),
      items: items
    });
    setShowEditModal(true);
  };

  const fetchAttachments = async (qcId) => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/qc-inspections/${qcId}/attachments`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();
        setAttachments(data);
      }
    } catch (error) {
      console.error('Error fetching attachments:', error);
    }
  };

  const handleAttachmentsUpload = async (e) => {
    const files = Array.from(e.target.files);
    if (!files.length || !selectedQC) return;

    const formData = new FormData();
    files.forEach(file => formData.append('attachments', file));

    try {
      setIsAttachmentsUploading(true);
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/qc-inspections/${selectedQC.id}/attachments`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` },
        body: formData
      });

      if (response.ok) {
        successToast('Attachments uploaded successfully');
        fetchAttachments(selectedQC.id);
      } else {
        const errorData = await response.json();
        errorToast(errorData.message || 'Failed to upload attachments');
      }
    } catch (error) {
      console.error('Error uploading attachments:', error);
      errorToast('Error uploading attachments');
    } finally {
      setIsAttachmentsUploading(false);
      e.target.value = '';
    }
  };

  const handleDeleteAttachment = async (attachmentId) => {
    const result = await Swal.fire({
      title: 'Delete Attachment?',
      text: 'This action cannot be undone',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Delete',
      confirmButtonColor: '#dc2626'
    });

    if (!result.isConfirmed) return;

    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/qc-inspections/attachments/${attachmentId}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      });

      if (response.ok) {
        successToast('Attachment deleted');
        fetchAttachments(selectedQC.id);
      }
    } catch {
      errorToast('Failed to delete attachment');
    }
  };

  const handleItemQtyChange = (idx, value) => {
    const newItems = [...editFormData.items];
    const qty = parseFloat(value) || 0;
    newItems[idx].accepted_qty = value;

    // Auto-calculate rejected quantity (Discrepancy with Invoice)
    const received = parseFloat(newItems[idx].received_qty) || 0;
    const poQty = parseFloat(newItems[idx].ordered_qty || 0);
    newItems[idx].rejected_qty = Math.max(0, received - qty);

    // Update item status based on qty
    if (qty < poQty - 0.001) {
      newItems[idx].status = 'SHORTAGE';
    } else if (qty > poQty + 0.001) {
      newItems[idx].status = 'OVERAGE';
    } else {
      newItems[idx].status = 'AVAILABLE';
    }

    // Calculate Overall Status based on Items - ONLY if we want to auto-flip
    // If it's already IN_PROGRESS or PASSED, we might want to keep auto-calculation
    // but the user complained about it resetting to PASSED when they want it IN_PROGRESS

    let hasShortageOverage = false;

    newItems.forEach(item => {
      const ordQty = parseFloat(item.ordered_qty || 0);
      const accQty = parseFloat(item.accepted_qty || 0);

      const discrepancy = Math.abs(ordQty - accQty);

      if (discrepancy > 0.001) {
        hasShortageOverage = true;
      }
    });

    // Auto-calculate status only if currently in a non-final state
    let overallStatus = editFormData.status;
    if (['PENDING', 'IN_PROGRESS', 'SHORTAGE', 'OVERAGE'].includes(editFormData.status)) {
      overallStatus = hasShortageOverage ? 'IN_PROGRESS' : 'PASSED';
    }

    const totalAccepted = newItems.reduce((sum, item) => sum + (parseFloat(item.accepted_qty) || 0), 0);
    const totalRejected = newItems.reduce((sum, item) => sum + (parseFloat(item.rejected_qty) || 0), 0);

    setEditFormData({
      ...editFormData,
      items: newItems,
      status: overallStatus,
      passQuantity: totalAccepted,
      failQuantity: totalRejected
    });
  };

  const handleItemRemarksChange = (idx, value) => {
    const newItems = [...editFormData.items];
    newItems[idx].remarks = value;
    setEditFormData({ ...editFormData, items: newItems });
  };

  // ── QC Decision per line: ACCEPT / TOLERANCE (Accept with Tolerance) / REJECT ──
  const isBoughtOutLine = (it) => (it.material_type || it.item_type || '').toUpperCase().trim().includes('BOUGHT') || (it.item_code && String(it.item_code).toUpperCase().startsWith('BO-'));
  // Actual (QC) vs received — by weight, or by quantity for lines without weight (bought-out)
  const lineVariation = (it) => {
    const recQty = parseFloat(it.received_qty || 0);
    const recWt = parseFloat(it.received_weight || 0);
    const byWeight = !isBoughtOutLine(it) && recWt > 0;
    const received = byWeight ? recWt : recQty;
    const rawActual = byWeight ? it.qc_inspection_weight : it.qc_inspection_qty;
    const actual = rawActual === undefined || rawActual === null || rawActual === '' ? received : (parseFloat(rawActual) || 0);
    const diff = Math.round((actual - received) * 1000) / 1000;
    const pct = received > 0 ? Math.round((Math.abs(diff) / received) * 100000) / 1000 : (Math.abs(diff) > 0.0005 ? 100 : 0);
    return { byWeight, received, actual, diff, pct, varies: Math.abs(diff) > 0.0005, unit: byWeight ? 'KG' : 'NOS' };
  };
  const lineHasRejection = (it) => (parseFloat(it.rejected_qty) || 0) > 0 || (parseFloat(it.rejected_weight) || 0) > 0.0005;
  // Decision used for the line: a rejection always means REJECT; otherwise the chosen one, else a suggestion
  const effectiveDecision = (it) => {
    if (lineHasRejection(it)) return 'REJECT';
    const chosen = String(it.qc_decision || '').toUpperCase();
    if (chosen === 'ACCEPT' || chosen === 'TOLERANCE') return chosen;
    return lineVariation(it).varies ? 'TOLERANCE' : 'ACCEPT';
  };
  // The allowed % is a guide only (a larger variation can be accepted manually); the reason is mandatory
  const toleranceOk = (it) => String(it.tolerance_reason || '').trim() !== '';

  // Shared helper: derive overall QC status from all items comparing inspection values vs GRN received values
  const deriveQCStatus = (itemList) => {
    let allPassed = true;
    let allRejected = true;

    itemList.forEach(item => {
      // "Accept with Tolerance" (within the allowed %, reason given): the variation is accepted
      if (!lineHasRejection(item) && effectiveDecision(item) === 'TOLERANCE' && toleranceOk(item)) {
        allRejected = false;
        return;
      }
      const recWt = parseFloat(item.received_weight !== undefined && item.received_weight !== null ? item.received_weight : (item.received_qty || 0));
      const inspWt = parseFloat(item.qc_inspection_weight !== undefined && item.qc_inspection_weight !== null ? item.qc_inspection_weight : recWt);
      const rejWt = parseFloat(item.rejected_weight || 0);

      const recQty = parseFloat(item.received_qty || 0);
      const inspQty = parseFloat(item.qc_inspection_qty !== undefined && item.qc_inspection_qty !== null ? item.qc_inspection_qty : recQty);
      const rejQty = parseFloat(item.rejected_qty || 0);

      const wtShortage = Math.max(0, recWt - inspWt);
      const wtOverage = Math.max(0, inspWt - recWt);
      const qtyShortage = Math.max(0, recQty - inspQty);
      const qtyOverage = Math.max(0, inspQty - recQty);

      if (wtShortage > 0.0005 || wtOverage > 0.0005 || qtyShortage > 0.0005 || qtyOverage > 0.0005 || rejWt > 0.0005 || rejQty > 0.0005) {
        allPassed = false;
      }
      if (inspWt > 0.0005 || inspQty > 0.0005) allRejected = false;
    });

    if (itemList.length === 0) return 'PENDING';
    if (allRejected) return 'FAILED';
    if (allPassed) return 'PASSED';
    return 'IN_PROGRESS';
  };

  const handleQcQtyChange = (idx, value) => {
    const newItems = [...editFormData.items];
    const valNum = value === '' ? '' : (parseFloat(value) || 0);
    newItems[idx].qc_inspection_qty = valNum;
    const inspQty = typeof valNum === 'number' ? Math.max(0, valNum) : 0;
    const recQty = parseFloat(newItems[idx].received_qty || 0);
    const recWt = parseFloat(newItems[idx].received_weight !== undefined && newItems[idx].received_weight !== null ? newItems[idx].received_weight : recQty);

    let inspWt = recWt;
    if (recQty > 0) {
      inspWt = parseFloat(((recWt / recQty) * inspQty).toFixed(3));
    }
    newItems[idx].qc_inspection_weight = inspWt;

    const accQty = newItems[idx].accepted_qty !== undefined && newItems[idx].accepted_qty !== null ? parseFloat(newItems[idx].accepted_qty) : inspQty;
    const rejQty = Math.max(0, recQty - accQty);

    newItems[idx].accepted_qty = accQty;
    newItems[idx].rejected_qty = rejQty;

    const ratio = recQty > 0 ? (accQty / recQty) : 1;
    const accWt = parseFloat((recWt * ratio).toFixed(3));
    const rejWt = Math.max(0, parseFloat((recWt - accWt).toFixed(3)));

    newItems[idx].accepted_weight = Math.max(0, accWt);
    newItems[idx].rejected_weight = Math.max(0, rejWt);

    const newStatus = deriveQCStatus(newItems);
    const totalAccepted = newItems.reduce((sum, item) => sum + (parseFloat(item.accepted_qty) || 0), 0);
    const totalRejected = newItems.reduce((sum, item) => sum + (parseFloat(item.rejected_qty) || 0), 0);
    setEditFormData({ ...editFormData, items: newItems, status: newStatus, passQuantity: totalAccepted, failQuantity: totalRejected });
  };

  const handleAcceptedQtyChange = (idx, value) => {
    const newItems = [...editFormData.items];
    const valNum = value === '' ? '' : (parseFloat(value) || 0);
    const recQty = parseFloat(newItems[idx].received_qty || 0);
    const recWt = parseFloat(newItems[idx].received_weight !== undefined && newItems[idx].received_weight !== null ? newItems[idx].received_weight : recQty);

    let accQty = typeof valNum === 'number' ? Math.max(0, Math.min(recQty, valNum)) : 0;
    let rejQty = Math.max(0, recQty - accQty);

    newItems[idx].accepted_qty = value === '' ? '' : accQty;
    newItems[idx].rejected_qty = rejQty;

    const ratio = recQty > 0 ? (accQty / recQty) : 1;
    const accWt = parseFloat((recWt * ratio).toFixed(3));
    const rejWt = parseFloat((recWt - accWt).toFixed(3));

    newItems[idx].accepted_weight = Math.max(0, accWt);
    newItems[idx].rejected_weight = Math.max(0, rejWt);

    const newStatus = deriveQCStatus(newItems);
    const totalAccepted = newItems.reduce((sum, item) => sum + (parseFloat(item.accepted_qty) || 0), 0);
    const totalRejected = newItems.reduce((sum, item) => sum + (parseFloat(item.rejected_qty) || 0), 0);
    setEditFormData({ ...editFormData, items: newItems, status: newStatus, passQuantity: totalAccepted, failQuantity: totalRejected });
  };

  const handleRejectedQtyChange = (idx, value) => {
    const newItems = [...editFormData.items];
    const valNum = value === '' ? '' : (parseFloat(value) || 0);
    const recQty = parseFloat(newItems[idx].received_qty || 0);
    const recWt = parseFloat(newItems[idx].received_weight !== undefined && newItems[idx].received_weight !== null ? newItems[idx].received_weight : recQty);

    let rejQty = typeof valNum === 'number' ? Math.max(0, Math.min(recQty, valNum)) : 0;
    let accQty = Math.max(0, recQty - rejQty);

    newItems[idx].rejected_qty = value === '' ? '' : rejQty;
    newItems[idx].accepted_qty = accQty;

    const ratio = recQty > 0 ? (rejQty / recQty) : 0;
    const rejWt = parseFloat((recWt * ratio).toFixed(3));
    const accWt = parseFloat((recWt - rejWt).toFixed(3));

    newItems[idx].accepted_weight = Math.max(0, accWt);
    newItems[idx].rejected_weight = Math.max(0, rejWt);

    const newStatus = deriveQCStatus(newItems);
    const totalAccepted = newItems.reduce((sum, item) => sum + (parseFloat(item.accepted_qty) || 0), 0);
    const totalRejected = newItems.reduce((sum, item) => sum + (parseFloat(item.rejected_qty) || 0), 0);
    setEditFormData({ ...editFormData, items: newItems, status: newStatus, passQuantity: totalAccepted, failQuantity: totalRejected });
  };

  // ── QC Inspection Dimension (record only): qc_* on the QC line; starts from the received size (else ordered) ──
  const DIM_KEYS = ['length', 'width', 'thickness', 'diameter', 'outer_diameter'];
  const hasDims = (item, prefix) => DIM_KEYS.some(k => item[`${prefix}${k}`] !== null && item[`${prefix}${k}`] !== undefined && item[`${prefix}${k}`] !== '');
  const receivedSizeItem = (item) => {
    const out = { ...item };
    if (hasDims(item, 'received_')) DIM_KEYS.forEach(k => { out[k] = item[`received_${k}`]; });
    return out;
  };
  const qcSizeItem = (item) => {
    const out = receivedSizeItem(item);
    if (item.qc_size_edited !== false && hasDims(item, 'qc_')) DIM_KEYS.forEach(k => { out[k] = item[`qc_${k}`]; });
    return out;
  };
  const updateQcItem = (idx, fn, recalcStatus = false) => setEditFormData(prev => {
    const items = [...(prev.items || [])];
    if (!items[idx]) return prev;
    items[idx] = fn({ ...items[idx] });
    return recalcStatus ? { ...prev, items, status: deriveQCStatus(items) } : { ...prev, items };
  });

  // QC Inspection Weight from the QC size: received weight per piece × (weight of QC size ÷ weight of received size)
  // × QC inspection qty (shared Item Master formula; density cancels out). Accepted / rejected weight are split exactly
  // like handleQcWeightChange does.
  const applyQcSizeWeight = (it) => {
    const isBoughtOut = (it.material_type || it.item_type || '').toUpperCase().trim().includes('BOUGHT') || (it.item_code && String(it.item_code).toUpperCase().startsWith('BO-'));
    if (isBoughtOut) return it;
    const recQty = parseFloat(it.received_qty) || 0;
    const recWt = parseFloat(it.received_weight) || 0;
    if (!(recQty > 0 && recWt > 0)) return it;
    const prefix = String(formatDimensions(it) || '').split(' ')[0];
    const shape = PREFIX_TO_CALC_SHAPE[prefix];
    let ratio = 1;
    if (shape) {
      const calc = (d) => calculateWeight({
        shape, density: 1000, length: d.length, width: d.width, thickness: d.thickness, diameter: d.diameter,
        outer_diameter: d.outer_diameter, threadPitch: prefix === 'TR' ? d.thickness : 0
      });
      const wRcv = calc(receivedSizeItem(it));
      const wQc = calc(qcSizeItem(it));
      if (wRcv > 0 && wQc > 0) ratio = wQc / wRcv;
    }
    const inspQty = parseFloat(it.qc_inspection_qty !== undefined && it.qc_inspection_qty !== '' ? it.qc_inspection_qty : recQty) || 0;
    const inspWt = parseFloat(((recWt / recQty) * ratio * inspQty).toFixed(3));
    it.qc_inspection_weight = inspWt;
    const rejQty = parseFloat(it.rejected_qty || 0);
    const accQty = parseFloat(it.accepted_qty !== undefined ? it.accepted_qty : (inspQty - rejQty));
    const split = inspQty > 0 ? (accQty / inspQty) : 1;
    const accWt = parseFloat((inspWt * split).toFixed(3));
    it.accepted_weight = Math.max(0, accWt);
    it.rejected_weight = Math.max(0, parseFloat((inspWt - accWt).toFixed(3)));
    return it;
  };

  const patchQcSize = (idx, field, value) => updateQcItem(idx, it => {
    if (!(it.qc_size_edited !== false && hasDims(it, 'qc_'))) {
      const start = receivedSizeItem(it);
      DIM_KEYS.forEach(k => { it[`qc_${k}`] = start[k]; });
    }
    it[`qc_${field}`] = value;
    it.qc_size_edited = true;
    return applyQcSizeWeight(it); // QC Inspection / Accepted / Rejected Weight follow the measured size
  }, true);
  const resetQcSize = (idx) => updateQcItem(idx, it => {
    DIM_KEYS.forEach(k => { it[`qc_${k}`] = null; });
    return applyQcSizeWeight({ ...it, qc_size_edited: false, qc_size_open: false });
  }, true);

  const handleQcWeightChange = (idx, value) => {
    const newItems = [...editFormData.items];
    const valNum = value === '' ? '' : (parseFloat(value) || 0);
    newItems[idx].qc_inspection_weight = valNum;
    const inspWt = typeof valNum === 'number' ? Math.max(0, valNum) : 0;
    const inspQty = parseFloat(newItems[idx].qc_inspection_qty !== undefined ? newItems[idx].qc_inspection_qty : (newItems[idx].received_qty || 0));

    let rejQty = parseFloat(newItems[idx].rejected_qty || 0);
    let accQty = parseFloat(newItems[idx].accepted_qty !== undefined ? newItems[idx].accepted_qty : (inspQty - rejQty));

    const ratio = inspQty > 0 ? (accQty / inspQty) : 1;
    const accWt = parseFloat((inspWt * ratio).toFixed(3));
    const rejWt = parseFloat((inspWt - accWt).toFixed(3));

    newItems[idx].accepted_weight = Math.max(0, accWt);
    newItems[idx].rejected_weight = Math.max(0, rejWt);

    const newStatus = deriveQCStatus(newItems);
    setEditFormData({ ...editFormData, items: newItems, status: newStatus });
  };

  const handleAcceptedWeightChange = (idx, value) => {
    const newItems = [...editFormData.items];
    const valNum = value === '' ? '' : (parseFloat(value) || 0);
    const recWt = parseFloat(newItems[idx].received_weight !== undefined && newItems[idx].received_weight !== null ? newItems[idx].received_weight : (newItems[idx].received_qty || 0));
    const inspWt = parseFloat(newItems[idx].qc_inspection_weight !== undefined ? newItems[idx].qc_inspection_weight : recWt);

    let accWt = typeof valNum === 'number' ? Math.max(0, Math.min(inspWt, valNum)) : 0;
    let rejWt = Math.max(0, parseFloat((inspWt - accWt).toFixed(3)));

    newItems[idx].accepted_weight = value === '' ? '' : accWt;
    newItems[idx].rejected_weight = rejWt;

    const newStatus = deriveQCStatus(newItems);
    setEditFormData({ ...editFormData, items: newItems, status: newStatus });
  };

  const handleRejectedWeightChange = (idx, value) => {
    const newItems = [...editFormData.items];
    const valNum = value === '' ? '' : (parseFloat(value) || 0);
    const recWt = parseFloat(newItems[idx].received_weight !== undefined && newItems[idx].received_weight !== null ? newItems[idx].received_weight : (newItems[idx].received_qty || 0));
    const inspWt = parseFloat(newItems[idx].qc_inspection_weight !== undefined ? newItems[idx].qc_inspection_weight : recWt);

    let rejWt = typeof valNum === 'number' ? Math.max(0, Math.min(inspWt, valNum)) : 0;
    let accWt = Math.max(0, parseFloat((inspWt - rejWt).toFixed(3)));

    newItems[idx].rejected_weight = value === '' ? '' : rejWt;
    newItems[idx].accepted_weight = accWt;

    const newStatus = deriveQCStatus(newItems);
    setEditFormData({ ...editFormData, items: newItems, status: newStatus });
  };

  // Select a QC decision for a line: Accept / Accept with Tolerance → nothing rejected; Reject → whole inspected qty/weight
  // rejected (the Rejected Qty can then be lowered for a partial rejection — the accepted part still goes to stock)
  const handleDecisionChange = (idx, decision) => {
    setEditFormData(prev => {
      const items = [...(prev.items || [])];
      const it = { ...items[idx] };
      const recQty = parseFloat(it.received_qty || 0);
      const inspQty = parseFloat(it.qc_inspection_qty !== undefined && it.qc_inspection_qty !== '' ? it.qc_inspection_qty : recQty) || 0;
      const recWt = parseFloat(it.received_weight || 0);
      const inspWt = parseFloat(it.qc_inspection_weight !== undefined && it.qc_inspection_weight !== '' ? it.qc_inspection_weight : recWt) || 0;
      // The reason belongs to one decision (tolerance or reject): clear it when the decision changes
      if (effectiveDecision(items[idx]) !== decision) it.tolerance_reason = '';
      it.qc_decision = decision;
      if (decision === 'REJECT') {
        it.accepted_qty = 0;
        it.rejected_qty = inspQty;
        it.accepted_weight = 0;
        it.rejected_weight = inspWt;
      } else {
        it.accepted_qty = inspQty;
        it.rejected_qty = 0;
        it.accepted_weight = inspWt;
        it.rejected_weight = 0;
      }
      items[idx] = it;
      return {
        ...prev,
        items,
        status: deriveQCStatus(items),
        passQuantity: items.reduce((s, x) => s + (parseFloat(x.accepted_qty) || 0), 0),
        failQuantity: items.reduce((s, x) => s + (parseFloat(x.rejected_qty) || 0), 0)
      };
    });
  };
  const handleToleranceReasonChange = (idx, value) => setEditFormData(prev => {
    const items = [...(prev.items || [])];
    items[idx] = { ...items[idx], tolerance_reason: value };
    return { ...prev, items, status: deriveQCStatus(items) };
  });

  const handleUpdateQC = async (e) => {
    e.preventDefault();
    // QC Decision check per line (same rules as the server)
    const lineLabel = (it, i) => it.item_code || it.material_name || `Line ${i + 1}`;
    const problems = [];
    const itemsToSave = (editFormData.items || []).map((it, i) => {
      const decision = effectiveDecision(it);
      const v = lineVariation(it);
      if (decision === 'ACCEPT' && v.varies) {
        problems.push(`${lineLabel(it, i)}: actual differs from received by ${Math.abs(v.diff)} ${v.unit} (${v.pct}%) — choose "Accept with Tolerance" or "Reject".`);
      }
      if (decision === 'TOLERANCE' && !String(it.tolerance_reason || '').trim()) {
        problems.push(`${lineLabel(it, i)}: enter the reason for "Accept with Tolerance"${v.pct > qcTolerancePct + 0.0005 ? ` (variation ${v.pct}% is above the standard ±${qcTolerancePct}% — manual approval)` : ''}.`);
      }
      if (decision === 'REJECT' && !String(it.tolerance_reason || '').trim()) {
        problems.push(`${lineLabel(it, i)}: enter the reason for "Reject".`);
      }
      return { ...it, qc_decision: decision, tolerance_reason: (decision === 'TOLERANCE' || decision === 'REJECT') ? String(it.tolerance_reason || '').trim() : '' };
    });
    if (problems.length) {
      Swal.fire({ icon: 'warning', title: 'Check QC Decision', html: problems.map(p => `<div style="text-align:left;margin:4px 0">• ${p}</div>`).join('') });
      return;
    }
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/qc-inspections/${selectedQC.id}`, {
        method: 'PATCH',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ ...editFormData, items: itemsToSave })
      });

      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.message || 'Failed to update inspection');
      }

      successToast('Inspection updated successfully');
      setShowEditModal(false);
      fetchQCInspections();
      fetchStats();
      const tabPath = activeTab === 'incoming' ? `${deptPrefix}/incoming-qc` : `${deptPrefix}/incoming-qc/${activeTab}`;
      navigate(tabPath);
    } catch (error) {
      errorToast(error.message);
    }
  };

  const handleFileChange = async (e) => {
    const file = e.target.files[0];
    if (!file || !uploadingQcId) return;

    const formData = new FormData();
    formData.append('invoice', file);

    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/qc-inspections/${uploadingQcId}/invoice`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`
        },
        body: formData
      });

      if (response.ok) {
        successToast('Invoice uploaded successfully');
        fetchQCInspections();
      } else {
        const errorData = await response.json();
        errorToast(errorData.message || 'Failed to upload invoice');
      }
    } catch (error) {
      console.error('Error uploading invoice:', error);
      errorToast('Error uploading invoice');
    } finally {
      setUploadingQcId(null);
      e.target.value = '';
    }
  };

  const openEmailModal = async (qc) => {
    const tabPath = activeTab === 'incoming' ? `${deptPrefix}/incoming-qc` : `${deptPrefix}/incoming-qc/${activeTab}`;
    if (!location.pathname.includes('/email')) {
      navigate(`${tabPath}/email?id=${qc.id}`);
      return;
    }

    try {
      setSelectedQC(qc);
      const shortageItems = (qc.items_detail || []).filter(item => (parseFloat(item.received_qty) || 0) > (parseFloat(item.accepted_qty) || 0));
      const overageItems = (qc.items_detail || []).filter(item => (parseFloat(item.accepted_qty) || 0) > (parseFloat(item.received_qty) || 0));

      let message = `Dear ${qc.vendor_name || 'Vendor'},\n\nThis is a notification regarding the Quality Control Inspection for GRN-${String(qc.grn_id).padStart(4, '0')} (PO: ${qc.po_number || 'N/A'}).\n\n`;

      if (shortageItems.length > 0) {
        message += `Shortage detected in the following items:\n`;
        shortageItems.forEach(item => {
          const diff = (parseFloat(item.received_qty) || 0) - (parseFloat(item.accepted_qty) || 0);
          message += `- ${item.material_name || item.item_code}: Shortage of ${diff.toFixed(3)} ${item.uom || 'Nos'}\n`;
        });
        message += `\n`;
      }

      if (overageItems.length > 0) {
        message += `Overage detected in the following items:\n`;
        overageItems.forEach(item => {
          const diff = (parseFloat(item.accepted_qty) || 0) - (parseFloat(item.received_qty) || 0);
          message += `- ${item.material_name || item.item_code}: Overage of ${diff.toFixed(3)} ${item.uom || 'Nos'}\n`;
        });
        message += `\n`;
      }

      message += `Regards,\nSPTECHPIONEER Quality Team`;

      setEmailData({
        to: qc.vendor_email || '',
        subject: `QC Inspection Alert: GRN-${String(qc.grn_id).padStart(4, '0')}`,
        message: message,
        attachPDF: true
      });
      setShowEmailModal(true);
    } catch (error) {
      console.error('Error:', error);
      errorToast('Failed to load vendor details');
    }
  };

  const handleSendEmail = async (e) => {
    e.preventDefault();
    if (!emailData.to) return errorToast('Recipient email is required');

    try {
      setLoading(true);
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/qc-inspections/${selectedQC.id}/send-email`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(emailData)
      });

      if (response.ok) {
        successToast('Notification sent to vendor');
        setShowEmailModal(false);
        fetchQCInspections();
        const tabPath = activeTab === 'incoming' ? `${deptPrefix}/incoming-qc` : `${deptPrefix}/incoming-qc/${activeTab}`;
        navigate(tabPath);
      } else {
        const error = await response.json();
        errorToast(error.message || 'Failed to send email');
      }
    } catch (error) {
      console.error('Error:', error);
      errorToast('Network error');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteQC = async (qcId) => {
    const result = await Swal.fire({
      title: 'Delete Inspection?',
      text: 'This action cannot be undone.',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Delete',
      cancelButtonText: 'Cancel',
      confirmButtonColor: '#dc2626'
    });

    if (!result.isConfirmed) return;

    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/qc-inspections/${qcId}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (!response.ok) throw new Error('Failed to delete QC Inspection');

      successToast('QC Inspection has been removed');
      fetchQCInspections();
      fetchStats();
    } catch (error) {
      errorToast(error.message);
    }
  };

  const handleCreateStockEntry = async (qcId) => {
    try {
      setLoading(true);
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/qc-inspections/${qcId}/stock-entry`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'Failed to create stock entry');
      }

      const result = await response.json();
      if (result.success === false) {
        errorToast(result.message);
      } else {
        successToast('Stock entry created successfully');
        fetchQCInspections();
      }
    } catch (error) {
      errorToast(error.message);
    } finally {
      setLoading(false);
    }
  };

  const handleCreatePO = async (qc) => {
    try {
      setLoading(true);
      const token = localStorage.getItem('authToken');

      // Fetch the latest full details for this QC to ensure we have all item details
      const detailsRes = await fetch(`${API_BASE}/qc-inspections/${qc.id}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });

      if (!detailsRes.ok) throw new Error('Failed to fetch inspection details');
      const fullQC = await detailsRes.json();
      const items = fullQC.items_detail || fullQC.items || [];

      const rejectedItems = items.filter(item =>
        parseFloat(item.rejected_qty || 0) > 0 || parseFloat(item.shortage || 0) > 0
      );

      if (rejectedItems.length === 0) {
        errorToast('No rejected items or shortages found to create a new PO.');
        return;
      }

      const result = await Swal.fire({
        title: 'Create Purchase Order?',
        text: `This will create a new PO for ${rejectedItems.length} items with shortages or rejections.`,
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: 'Create PO',
        cancelButtonText: 'Cancel',
        confirmButtonColor: '#3b82f6'
      });

      if (!result.isConfirmed) return;

      const response = await fetch(`${API_BASE}/purchase-orders`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          vendorId: fullQC.vendor_id,
          notes: `Auto-generated from QC Inspection (GRN-${String(fullQC.grn_id).padStart(4, '0')}) - Replacement/Shortage Fulfillment`,
          items: rejectedItems.map(item => {
            const reorderQty = parseFloat(item.rejected_qty || 0) > 0
              ? parseFloat(item.rejected_qty)
              : parseFloat(item.shortage);

            return {
              item_code: item.item_code,
              description: item.description || item.material_name,
              quantity: reorderQty,
              unit: item.unit || 'NOS',
              rate: item.rate || 0,
              amount: reorderQty * (parseFloat(item.rate) || 0)
            };
          })
        })
      });

      if (response.ok) {
        successToast('Purchase Order created successfully');
      } else {
        const error = await response.json();
        errorToast(error.message || 'Failed to create PO');
      }
    } catch (error) {
      console.error('Error:', error);
      errorToast(error.message || 'Error creating Purchase Order');
    } finally {
      setLoading(false);
    }
  };

  const handleDownloadPdf = async (qc) => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/qc-inspections/${qc.id}/pdf`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });

      if (!response.ok) throw new Error('Failed to generate PDF');

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `QC_Report_${qc.id}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    } catch (error) {
      console.error('Error downloading PDF:', error);
      errorToast('Failed to download QC Report');
    }
  };

  const handleBulkDownload = async (inspections) => {
    if (!inspections.length) return;

    const result = await Swal.fire({
      title: 'Generate Bulk Reports?',
      text: `This will download ${inspections.length} QC reports.`,
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Generate All',
      confirmButtonColor: '#f97316'
    });

    if (result.isConfirmed) {
      successToast(`Starting bulk download of ${inspections.length} reports...`);
      // Loop through and download each
      for (const qc of inspections) {
        await handleDownloadPdf(qc);
        // Small delay to prevent browser blocking multiple downloads
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
  };

  const columns = [
    {
      label: 'GRN No',
      key: 'grn_id',
      sortable: true,
      width: '8%',
      render: (val) => (
        <span className="text-indigo-600 font-medium">
          {val ? `GRN-${String(val).padStart(4, '0')}` : '—'}
        </span>
      )
    },
    {
      label: 'Drawing',
      key: 'drawing_no',
      sortable: true,
      width: '18%',
      render: (val, row) => {
        const drawings = row.drawing_no ? String(row.drawing_no).split(',').map(d => d.trim()).filter(Boolean) : [];
        return (
          <div className="flex flex-col max-w-[220px]">
            <div className="flex flex-wrap gap-1">
              {drawings.slice(0, 3).map((dwg, idx) => (
                <span key={idx} className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 text-[10px] font-medium border border-slate-200 whitespace-nowrap">
                  {dwg}
                </span>
              ))}
              {drawings.length > 3 && (
                <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-100 text-[10px] font-bold" title={drawings.slice(3).join(', ')}>
                  +{drawings.length - 3} more
                </span>
              )}
              {drawings.length === 0 && <span className="text-slate-300 text-xs">—</span>}
            </div>
            {row.finished_good && (
              <span className="text-[10px] text-[#6B7280] leading-[14px] mt-1 font-medium truncate max-w-[200px]">
                {row.finished_good}
              </span>
            )}
          </div>
        );
      }
    },
    {
      label: 'PO No',
      key: 'po_number',
      sortable: true,
      width: '12%',
      render: (val, row) => (
        <div className="flex flex-col">
          <div className="text-slate-900 font-medium text-[11px]">{val || '—'}</div>
          <div className="text-[10px] text-slate-500 truncate max-w-[120px]" title={row.vendor_name}>{row.vendor_name || '—'}</div>
        </div>
      )
    },
    {
      label: 'Project / Customer',
      key: 'project_name',
      sortable: true,
      width: '22%',
      className: 'whitespace-normal',
      render: (val, row) => (
        <div className="flex flex-col py-1">
          <span className="text-xs font-semibold text-slate-800 leading-[16px]">
            {val || '—'}
          </span>
          {row.company_name && (
            <span className="text-[10px] text-slate-500 font-medium leading-[14px] mt-0.5">
              {row.company_name}
            </span>
          )}
        </div>
      )
    },
    {
      label: 'Pass/Fail',
      key: 'pass_quantity',
      width: '10%',
      className: 'text-center align-middle',
      render: (val, row) => (
        <div className="flex flex-col items-center justify-center">
          <span className={` text-[11px] leading-tight ${row.status === 'PENDING' ? 'text-amber-600' : 'text-emerald-600'}`}>
            {row.status === 'PENDING' ? 'Pending' : parseFloat(val || row.accepted_quantity || 0).toFixed(3)}
          </span>
          <span className="text-rose-500 text-[9px]  leading-tight">Fail: {parseFloat(row.fail_quantity || 0).toFixed(3)}</span>
        </div>
      )
    },
    {
      label: 'Status',
      key: 'status',
      sortable: true,
      width: '10%',
      className: 'text-center align-middle',
      render: (val, row) => (
        <div className="flex flex-col items-center justify-center gap-1">
          <span className={`inline-flex items-center px-2 py-0.5 rounded text-[9px]  border uppercase er ${qcStatusColors[val]?.badge}`}>
            {qcStatusColors[val]?.label || val}
          </span>
          {row.stock_entry_no && (
            <span
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 bg-emerald-50 text-emerald-700 text-[8px] border border-emerald-100 rounded"
              title={`Stock Entry No: ${row.stock_entry_no}`}
            >
              <Database className="w-2 h-2" /> SE Created
            </span>
          )}
        </div>
      )
    },
    {
      label: 'Actions',
      key: 'id',
      width: '35%',
      className: 'text-right align-middle',
      render: (val, row) => (
        <div className="flex justify-end items-center gap-1 flex-nowrap h-full">
          <button onClick={(e) => { e.stopPropagation(); handleViewQC(row); }} className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded  transition-colors bg-white border border-slate-100" title="View Details">
            <Eye className="w-3.5 h-3.5" />
          </button>
          <button onClick={(e) => { e.stopPropagation(); handleEditQC(row); }} className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded  transition-colors bg-white border border-slate-100" title="Edit Inspection">
            <Edit className="w-3.5 h-3.5" />
          </button>
          {activeTab === 'in-process' && (
            <>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  if (row.invoice_url) {
                    window.open(`${API_BASE}/${row.invoice_url}`, '_blank');
                  } else {
                    setUploadingQcId(row.id);
                    invoiceInputRef.current?.click();
                  }
                }}
                className={`p-1.5 rounded  transition-colors bg-white border border-slate-100 ${row.invoice_url ? 'text-emerald-500 hover:text-emerald-600 hover:bg-emerald-50' : 'text-slate-400 hover:text-slate-600 hover:bg-slate-50'}`}
                title={row.invoice_url ? "View Invoice" : "Upload Invoice"}
              >
                <Paperclip className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); openEmailModal(row); }}
                className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded  transition-colors bg-white border border-slate-100"
                title="Send Notification"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); handleCreatePO(row); }}
                className="p-1.5 text-blue-500 hover:text-blue-600 hover:bg-blue-50 rounded  transition-colors bg-white border border-slate-100"
                title="Create PO"
              >
                <ShoppingCart className="w-3.5 h-3.5" />
              </button>
              {!row.stock_entry_no && (
                <button
                  onClick={(e) => { e.stopPropagation(); handleCreateStockEntry(row.id); }}
                  className="p-1.5 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded transition-colors bg-white border border-slate-100"
                  title="Create Stock Entry"
                >
                  <Database className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                onClick={(e) => { e.stopPropagation(); handleDownloadPdf(row); }}
                className="px-2 py-1 text-[10px] text-orange-600 bg-orange-50 border border-orange-100 rounded hover:bg-orange-100 transition-all active:scale-95"
              >
                QC Report
              </button>
            </>
          )}
          {['PASSED', 'ACCEPTED', 'SHORTAGE', 'OVERAGE'].includes(row.status) && activeTab !== 'in-process' && !row.stock_entry_no && (
            <button
              onClick={(e) => { e.stopPropagation(); handleCreateStockEntry(row.id); }}
              className="p-1.5 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded transition-colors bg-white border border-slate-100"
              title="Create Stock Entry"
            >
              <Database className="w-3.5 h-3.5" />
            </button>
          )}
          {['PASSED', 'FAILED', 'ACCEPTED', 'SHORTAGE', 'OVERAGE'].includes(row.status) && activeTab === 'final' && (
            <button
              onClick={(e) => { e.stopPropagation(); handleDownloadPdf(row); }}
              className="px-2 py-1 text-[10px]  text-orange-600 bg-orange-50 border border-orange-100 rounded hover:bg-orange-100 transition-all active:scale-95"
            >
              QC Report
            </button>
          )}
          <button onClick={(e) => { e.stopPropagation(); handleDeleteQC(row.id); }} className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded  transition-colors bg-white border border-slate-100" title="Delete">
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      )
    }
  ];

  const inspectionViewColumns = [
    {
      label: 'Item Details',
      key: 'material_name',
      render: (val, item) => (
        <div className="flex flex-col gap-0.5">
          <div className=" text-slate-900 text-xs ">{val || 'Unnamed Item'}</div>
          <div className="inline-flex items-center p-1 rounded-md bg-slate-100 text-slate-600 text-xs  w-fit  border border-slate-200">
            {item.item_code}
          </div>
          {formatDimensions(item) && (
            <div className="mt-1">
              <span className="text-[9px] text-slate-500 bg-slate-50 px-1 border border-slate-100 rounded">
                {formatDimensions(item)}
              </span>
            </div>
          )}
          {receivedSizeText(item) && (
            <div className="mt-0.5 text-[9px] font-semibold text-amber-700" title="Receiving Size recorded on the GRN">
              Received: {receivedSizeText(item)}
            </div>
          )}
          {Number(item.deviation_override) === 1 && (
            <div className="mt-0.5 text-[9px] font-semibold text-amber-700" title="Tolerance Override (Deviation) on the GRN">
              Deviation accepted{item.deviation_reason ? `: ${item.deviation_reason}` : ''}
            </div>
          )}
          {item.description && item.description !== val && (
            <div className="text-[8px] text-slate-400 truncate max-w-[180px] italic mt-0.5">
              {item.description}
            </div>
          )}
        </div>
      )
    },
    {
      label: 'Drawing No',
      key: 'drawing_no',
      render: (val) => {
        const drawings = val ? String(val).split(',').map(d => d.trim()).filter(Boolean) : [];
        return drawings.length > 0 ? (
          <div className="flex flex-wrap gap-1 max-w-[220px]">
            {drawings.slice(0, 3).map((dwg, idx) => (
              <span key={idx} className="inline-flex items-center px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-100 text-xs font-medium whitespace-nowrap">
                {dwg}
              </span>
            ))}
            {drawings.length > 3 && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 border border-indigo-200 text-xs font-bold" title={drawings.slice(3).join(', ')}>
                +{drawings.length - 3} more
              </span>
            )}
          </div>
        ) : (
          <span className="text-slate-300 text-xs">—</span>
        );
      }
    },
    {
      label: 'Warehouse',
      key: 'warehouse_name',
      render: (val) => (
        <span className="text-xs text-slate-500 bg-slate-100 px-2 py-1 rounded border border-slate-200">
          {val || '—'}
        </span>
      )
    },
    {
      label: 'Design Qty (NOS)',
      key: 'design_qty',
      className: 'text-center',
      render: (val, item) => (
        <span className="text-xs text-slate-500 font-medium">
          {parseFloat(item.planned_qty || val || 0).toFixed(0)} <span className="text-[9px] text-slate-400">NOS</span>
        </span>
      )
    },
    {
      label: 'Required Weight (KG)',
      key: 'ordered_qty',
      className: 'text-center',
      render: (val, item) => (
        <span className="text-xs text-slate-600 font-medium">
          {parseFloat(item.required_weight || val || 0).toFixed(3)} <span className="text-[9px] text-slate-400">KG</span>
        </span>
      )
    },
    {
      label: 'Received Qty (NOS)',
      key: 'received_qty',
      className: 'text-center',
      render: (val, item) => {
        const recQty = parseFloat(item.received_qty !== undefined ? item.received_qty : (item.quantity || 0));
        return (
          <span className="text-xs text-blue-600 font-bold">
            {recQty.toFixed(0)} <span className="text-[9px] text-slate-400">NOS</span>
          </span>
        );
      }
    },
    {
      label: 'Received Weight (KG)',
      key: 'received_weight',
      className: 'text-center',
      render: (_, item) => {
        const recWt = parseFloat(item.received_weight !== undefined && item.received_weight !== null ? item.received_weight : (item.received_qty || 0));
        return (
          <span className="text-xs text-indigo-600 font-bold">
            {recWt.toFixed(3)} <span className="text-[9px] text-slate-400">KG</span>
          </span>
        );
      }
    },
    {
      label: 'Accepted Qty (NOS)',
      key: 'accepted_qty',
      className: 'text-center',
      render: (val, item) => {
        if (selectedQC?.status === 'PENDING') return <span className="text-xs text-slate-400">Pending</span>;
        const accQty = (val !== undefined && val !== null)
          ? parseFloat(val)
          : ((item.accepted_qty !== undefined && item.accepted_qty !== null)
            ? parseFloat(item.accepted_qty)
            : Math.max(0, parseFloat(item.qc_inspection_qty || item.received_qty || 0) - parseFloat(item.rejected_qty || 0)));
        return (
          <span className="text-xs text-emerald-600 font-bold">
            {accQty.toFixed(0)} <span className="text-[9px] text-emerald-400">NOS</span>
          </span>
        );
      }
    },
    {
      label: 'Accepted Weight (KG)',
      key: 'accepted_weight',
      className: 'text-center',
      render: (val, item) => {
        if (selectedQC?.status === 'PENDING') return <span className="text-xs text-slate-400">Pending</span>;
        const recWt = parseFloat(item.received_weight !== undefined && item.received_weight !== null ? item.received_weight : (item.received_qty || 0));
        const inspWt = parseFloat(item.qc_inspection_weight !== undefined ? item.qc_inspection_weight : recWt);
        const accWt = (val !== undefined && val !== null)
          ? parseFloat(val)
          : ((item.accepted_weight !== undefined && item.accepted_weight !== null)
            ? parseFloat(item.accepted_weight)
            : Math.max(0, inspWt - parseFloat(item.rejected_weight || 0)));
        return (
          <span className="text-xs text-emerald-600 font-bold">
            {accWt.toFixed(3)} <span className="text-[9px] text-emerald-400">KG</span>
          </span>
        );
      }
    }
  ];

  const inspectionEditColumns = [
    {
      label: 'Item Details',
      key: 'material_name',
      render: (val, item) => (
        <div className="flex flex-col gap-0.5 min-w-[140px]">
          <div className="text-slate-900 text-xs font-semibold">{val || item.item_code || 'Unnamed Item'}</div>
          <div className="inline-flex items-center p-1 rounded-md bg-slate-100 text-slate-600 text-xs w-fit border border-slate-200">
            {item.item_code}
          </div>
          {formatDimensions(item) && (
            <div className="mt-1">
              <span className="text-[9px] text-slate-500 bg-slate-50 px-1 border border-slate-100 rounded">
                {formatDimensions(item)}
              </span>
            </div>
          )}
          {receivedSizeText(item) && (
            <div className="mt-0.5 text-[9px] font-semibold text-amber-700" title="Receiving Size recorded on the GRN">
              Received: {receivedSizeText(item)}
            </div>
          )}
          {Number(item.deviation_override) === 1 && (
            <div className="mt-0.5 text-[9px] font-semibold text-amber-700" title="Tolerance Override (Deviation) on the GRN">
              Deviation accepted{item.deviation_reason ? `: ${item.deviation_reason}` : ''}
            </div>
          )}
          {item.description && item.description !== val && (
            <div className="text-[8px] text-slate-400 truncate max-w-[180px] italic mt-0.5">
              {item.description}
            </div>
          )}
        </div>
      )
    },
    {
      label: 'Drawing No',
      key: 'drawing_no',
      render: (val) => {
        const drawings = val ? String(val).split(',').map(d => d.trim()).filter(Boolean) : [];
        return drawings.length > 0 ? (
          <div className="flex flex-wrap gap-1 max-w-[220px]">
            {drawings.slice(0, 3).map((dwg, idx) => (
              <span key={idx} className="inline-flex items-center px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-100 text-xs font-medium whitespace-nowrap">
                {dwg}
              </span>
            ))}
            {drawings.length > 3 && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 border border-indigo-200 text-xs font-bold" title={drawings.slice(3).join(', ')}>
                +{drawings.length - 3} more
              </span>
            )}
          </div>
        ) : (
          <span className="text-slate-300 text-xs">—</span>
        );
      }
    },
    {
      label: 'Design Qty (NOS)',
      key: 'design_qty',
      className: 'text-center',
      render: (val, item) => {
        const isBoughtOut = (item.material_type || item.item_type || '').toUpperCase().trim().includes('BOUGHT') || (item.item_code && String(item.item_code).toUpperCase().startsWith('BO-'));
        const dQty = parseFloat(item.planned_qty || val || (isBoughtOut ? (item.quantity || item.received_qty) : 0) || 0);
        return (
          <span className="text-xs font-medium text-slate-500">
            {dQty.toFixed(0)} <span className="text-[10px] text-slate-400">NOS</span>
          </span>
        );
      }
    },
    {
      label: 'Required Weight (KG)',
      key: 'ordered_qty',
      className: 'text-center',
      render: (val, item) => {
        const isBoughtOut = (item.material_type || item.item_type || '').toUpperCase().trim().includes('BOUGHT') || (item.item_code && String(item.item_code).toUpperCase().startsWith('BO-'));
        if (isBoughtOut) return <span className="text-slate-400 font-medium">—</span>;
        return (
          <span className="text-xs font-medium text-slate-600">
            {parseFloat(item.required_weight || val || 0).toFixed(3)} <span className="text-[10px] text-slate-400">KG</span>
          </span>
        );
      }
    },
    {
      label: 'Invoice Weight (KG)',
      key: 'invoice_weight',
      className: 'text-center',
      render: (_, item) => {
        const isBoughtOut = (item.material_type || item.item_type || '').toUpperCase().trim().includes('BOUGHT') || (item.item_code && String(item.item_code).toUpperCase().startsWith('BO-'));
        if (isBoughtOut) return <span className="text-slate-400 font-medium">—</span>;
        const invWt = parseFloat(item.invoice_weight || item.received_weight || 0);
        return (
          <span className="text-xs font-medium text-slate-700">
            {invWt.toFixed(3)} <span className="text-[10px] text-slate-400">KG</span>
          </span>
        );
      }
    },
    {
      label: 'Received Qty (NOS)',
      key: 'received_qty',
      className: 'text-center',
      render: (val, item) => {
        const recQty = parseFloat(item.received_qty || 0);
        return (
          <div className="flex flex-col items-center">
            <span className="text-xs font-bold text-blue-600">
              {recQty.toFixed(0)}
            </span>
            <span className="text-[9px] text-slate-400 uppercase">NOS</span>
          </div>
        );
      }
    },
    {
      label: 'Received Weight (KG)',
      key: 'received_weight',
      className: 'text-center',
      render: (_, item) => {
        const isBoughtOut = (item.material_type || item.item_type || '').toUpperCase().trim().includes('BOUGHT') || (item.item_code && String(item.item_code).toUpperCase().startsWith('BO-'));
        if (isBoughtOut) return <span className="text-slate-400 font-medium">—</span>;
        const recWt = parseFloat(item.received_weight || 0);
        return (
          <div className="flex flex-col items-center">
            <span className="text-xs font-bold text-indigo-600">
              {recWt.toFixed(3)}
            </span>
            <span className="text-[9px] text-slate-400 uppercase">KG</span>
          </div>
        );
      }
    },
    {
      label: 'Received Dimension',
      key: 'received_length',
      className: 'text-center',
      render: (_, item) => {
        const ordered = formatDimensions(item);
        if (!ordered) return <span className="text-slate-300">—</span>;
        const rcv = formatDimensions(receivedSizeItem(item));
        const changed = rcv && rcv !== ordered;
        return (
          <div className="flex flex-col items-center min-w-[130px]" title={changed ? `Ordered: ${ordered}` : 'Same as ordered'}>
            <span className={`font-mono text-[11px] font-semibold ${changed ? 'text-amber-700' : 'text-slate-600'}`}>{rcv || ordered}</span>
            <span className="text-[9px] text-slate-400">{changed ? `Ordered: ${ordered}` : 'As ordered (GRN)'}</span>
          </div>
        );
      }
    },
    {
      label: 'QC Inspection Qty (NOS)',
      key: 'qc_inspection_qty',
      className: 'text-center',
      render: (val, item, idx) => {
        const currentVal = val !== undefined && val !== null ? val : (item.received_qty || 0);
        return (
          <div className="flex flex-col items-center gap-1">
            <input
              type="number"
              step="1"
              min="0"
              value={currentVal}
              onChange={(e) => handleQcQtyChange(idx, e.target.value)}
              className="w-20 p-2 bg-white border border-blue-300 rounded text-center text-xs text-blue-700 font-bold focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 outline-none transition-all"
            />
            <span className="text-[10px] text-slate-400 uppercase">NOS</span>
          </div>
        );
      }
    },
    {
      label: 'QC Inspection Weight (KG)',
      key: 'qc_inspection_weight',
      className: 'text-center',
      render: (val, item, idx) => {
        const isBoughtOut = (item.material_type || item.item_type || '').toUpperCase().trim().includes('BOUGHT') || (item.item_code && String(item.item_code).toUpperCase().startsWith('BO-'));
        if (isBoughtOut) {
          return (
            <div className="flex flex-col items-center gap-1">
              <input
                type="text"
                value=""
                placeholder="—"
                disabled={true}
                readOnly={true}
                className="w-24 p-2 bg-slate-50 border border-slate-200 rounded text-center text-xs text-slate-400 outline-none cursor-not-allowed"
              />
            </div>
          );
        }
        const recWt = parseFloat(item.received_weight || 0);
        const currentVal = val !== undefined && val !== null ? val : recWt;
        return (
          <div className="flex flex-col items-center gap-1">
            <input
              type="number"
              step="0.001"
              min="0"
              value={currentVal}
              onChange={(e) => handleQcWeightChange(idx, e.target.value)}
              className="w-24 p-2 bg-white border border-violet-300 rounded text-center text-xs text-violet-700 font-bold focus:ring-4 focus:ring-violet-500/10 focus:border-violet-500 outline-none transition-all"
            />
            <span className="text-[10px] text-slate-400 uppercase">KG</span>
          </div>
        );
      }
    },
    {
      label: 'QC Inspection Dimension',
      key: 'qc_length',
      className: 'text-center',
      render: (_, item, idx) => {
        const ordered = formatDimensions(item);
        if (!ordered) return <span className="text-slate-300">—</span>;
        const qcText = formatDimensions(qcSizeItem(item));
        const rcvText = formatDimensions(receivedSizeItem(item));
        const entered = item.qc_size_edited !== false && hasDims(item, 'qc_');
        const differs = entered && qcText !== rcvText;
        return (
          <div className="flex flex-col gap-1 min-w-[200px] text-left">
            <div className="flex items-center justify-between gap-1">
              <span className={`font-mono text-[11px] font-semibold ${differs ? 'text-rose-700' : entered ? 'text-emerald-700' : 'text-slate-400'}`}
                title={entered ? 'Measured by QC' : 'Not entered yet — starts from the received size'}>
                {qcText}
              </span>
              <div className="flex items-center gap-0.5 shrink-0">
                {entered && (
                  <button type="button" onClick={() => resetQcSize(idx)} className="px-1 text-[10px] text-slate-400 hover:text-slate-700" title="Clear QC size">↺</button>
                )}
                <button
                  type="button"
                  onClick={() => updateQcItem(idx, it => ({ ...it, qc_size_open: !it.qc_size_open }))}
                  className={`p-1 rounded text-xs ${item.qc_size_open ? 'text-emerald-600 hover:bg-emerald-50' : 'text-blue-600 hover:bg-blue-50'}`}
                  title={item.qc_size_open ? 'Done' : 'Enter the size measured by QC'}
                >
                  {item.qc_size_open ? '✓' : '✎'}
                </button>
              </div>
            </div>
            <span className="text-[9px] text-slate-400">
              {!entered ? 'Same as received — ✎ to enter measured size' : differs ? `Differs from received (${rcvText})` : 'Matches received size'}
            </span>
            {item.qc_size_open && (
              <LineDimensionEditor
                prefix={String(ordered).split(' ')[0]}
                item={qcSizeItem(item)}
                onPatch={(field, value) => patchQcSize(idx, field, value)}
              />
            )}
          </div>
        );
      }
    },
    {
      label: 'Accepted Qty (NOS)',
      key: 'accepted_qty',
      className: 'text-center',
      render: (val, item, idx) => {
        const inspQty = parseFloat(item.qc_inspection_qty !== undefined ? item.qc_inspection_qty : (item.received_qty || 0));
        const rejQty = parseFloat(item.rejected_qty || 0);
        const accQty = val !== undefined && val !== null ? val : Math.max(0, inspQty - rejQty);
        return (
          <div className="flex flex-col items-center gap-1">
            <input
              type="number"
              step="1"
              min="0"
              max={inspQty}
              value={accQty}
              onChange={(e) => handleAcceptedQtyChange(idx, e.target.value)}
              className="w-16 p-1.5 bg-white border border-emerald-300 rounded text-center text-xs text-emerald-600 font-bold focus:ring-2 focus:ring-emerald-500/20 outline-none"
            />
            <span className="text-[9px] text-emerald-500 uppercase font-semibold">NOS</span>
          </div>
        );
      }
    },
    {
      label: 'Rejected Qty (NOS)',
      key: 'rejected_qty',
      className: 'text-center',
      render: (val, item, idx) => {
        const inspQty = parseFloat(item.qc_inspection_qty !== undefined ? item.qc_inspection_qty : (item.received_qty || 0));
        const rejQty = val !== undefined && val !== null ? val : (item.rejected_qty || 0);
        return (
          <div className="flex flex-col items-center gap-1">
            <input
              type="number"
              step="1"
              min="0"
              max={inspQty}
              value={rejQty}
              onChange={(e) => handleRejectedQtyChange(idx, e.target.value)}
              className="w-16 p-1.5 bg-white border border-rose-200 rounded text-center text-xs text-rose-600 font-semibold focus:ring-2 focus:ring-rose-500/20 outline-none"
            />
            <span className="text-[9px] text-rose-400 uppercase font-semibold">NOS</span>
          </div>
        );
      }
    },
    {
      label: 'Accepted Weight (KG)',
      key: 'accepted_weight',
      className: 'text-center',
      render: (val, item, idx) => {
        const isBoughtOut = (item.material_type || item.item_type || '').toUpperCase().trim().includes('BOUGHT') || (item.item_code && String(item.item_code).toUpperCase().startsWith('BO-'));
        if (isBoughtOut) return <span className="text-slate-400 font-medium">—</span>;
        const recWt = parseFloat(item.received_weight || 0);
        const inspWt = parseFloat(item.qc_inspection_weight !== undefined ? item.qc_inspection_weight : recWt);
        const rejWt = parseFloat(item.rejected_weight || 0);
        const accWt = val !== undefined && val !== null ? val : Math.max(0, inspWt - rejWt);
        return (
          <div className="flex flex-col items-center gap-1">
            <input
              type="number"
              step="0.001"
              min="0"
              max={inspWt}
              value={accWt}
              onChange={(e) => handleAcceptedWeightChange(idx, e.target.value)}
              className="w-24 p-1.5 bg-white border border-emerald-300 rounded text-center text-xs text-emerald-600 font-bold focus:ring-2 focus:ring-emerald-500/20 outline-none"
            />
            <span className="text-[9px] text-emerald-500 uppercase font-semibold">KG</span>
          </div>
        );
      }
    },
    {
      label: 'Rejected Weight (KG)',
      key: 'rejected_weight',
      className: 'text-center',
      render: (val, item, idx) => {
        const isBoughtOut = (item.material_type || item.item_type || '').toUpperCase().trim().includes('BOUGHT') || (item.item_code && String(item.item_code).toUpperCase().startsWith('BO-'));
        if (isBoughtOut) return <span className="text-slate-400 font-medium">—</span>;
        const recWt = parseFloat(item.received_weight || 0);
        const inspWt = parseFloat(item.qc_inspection_weight !== undefined ? item.qc_inspection_weight : recWt);
        const rejWt = val !== undefined && val !== null ? val : (item.rejected_weight || 0);
        return (
          <div className="flex flex-col items-center gap-1">
            <input
              type="number"
              step="0.001"
              min="0"
              max={inspWt}
              value={rejWt}
              onChange={(e) => handleRejectedWeightChange(idx, e.target.value)}
              className="w-20 p-1.5 bg-white border border-rose-200 rounded text-center text-xs text-rose-600 font-semibold focus:ring-2 focus:ring-rose-500/20 outline-none"
            />
            <span className="text-[9px] text-rose-400 uppercase font-semibold">KG</span>
          </div>
        );
      }
    },
    {
      label: 'Shortage',
      key: 'shortage',
      className: 'text-center text-rose-500',
      render: (_, item) => {
        const isBoughtOut = (item.material_type || item.item_type || '').toUpperCase().trim().includes('BOUGHT') || (item.item_code && String(item.item_code).toUpperCase().startsWith('BO-'));
        const recQty = parseFloat(item.received_qty || 0);
        const accQty = parseFloat(item.accepted_qty !== undefined ? item.accepted_qty : recQty);
        const rejQty = parseFloat(item.rejected_qty || 0);
        const qtyShortage = Math.max(0, recQty - (accQty + rejQty));

        if (isBoughtOut) {
          return qtyShortage > 0 ? (
            <span className="text-xs font-semibold">
              {qtyShortage.toFixed(0)} <span className="text-[9px] uppercase">NOS</span>
            </span>
          ) : <span className="text-slate-300 text-xs">0 NOS</span>;
        }

        const recWt = parseFloat(item.received_weight || 0);
        const accWt = parseFloat(item.accepted_weight !== undefined ? item.accepted_weight : recWt);
        const rejWt = parseFloat(item.rejected_weight || 0);
        const wtShortage = Math.max(0, parseFloat((recWt - (accWt + rejWt)).toFixed(3)));

        if (qtyShortage > 0 || wtShortage > 0.0005) {
          return (
            <div className="flex flex-col items-center">
              {qtyShortage > 0 && (
                <span className="text-xs font-bold text-rose-600">
                  {qtyShortage.toFixed(0)} <span className="text-[9px] text-rose-400 uppercase">NOS</span>
                </span>
              )}
              {wtShortage > 0.0005 && (
                <span className="text-xs font-semibold text-rose-500">
                  {wtShortage.toFixed(3)} <span className="text-[9px] uppercase">KG</span>
                </span>
              )}
            </div>
          );
        }
        return <span className="text-slate-300 text-xs">0.000</span>;
      }
    },
    {
      label: 'Overage',
      key: 'overage',
      className: 'text-center text-blue-500',
      render: (_, item) => {
        const isBoughtOut = (item.material_type || item.item_type || '').toUpperCase().trim().includes('BOUGHT') || (item.item_code && String(item.item_code).toUpperCase().startsWith('BO-'));
        if (isBoughtOut) return <span className="text-slate-300 text-xs">—</span>;
        const recWt = parseFloat(item.received_weight || 0);
        const inspWt = parseFloat(item.qc_inspection_weight !== undefined ? item.qc_inspection_weight : recWt);
        const overage = Math.max(0, inspWt - recWt);
        return overage > 0.0005 ? (
          <span className="text-xs font-semibold">
            {overage.toFixed(3)} <span className="text-[9px] uppercase">KG</span>
          </span>
        ) : <span className="text-slate-300 text-xs">0.000</span>;
      }
    },
    {
      label: 'Item Status (QC Decision)',
      key: 'status',
      className: 'text-center min-w-[230px]',
      render: (_, item, idx) => {
        const decision = effectiveDecision(item);
        const v = lineVariation(item);
        const style = decision === 'REJECT'
          ? 'border-rose-300 bg-rose-50 text-rose-700'
          : decision === 'TOLERANCE' ? 'border-amber-300 bg-amber-50 text-amber-700' : 'border-emerald-300 bg-emerald-50 text-emerald-700';
        const sign = v.diff > 0 ? '+' : '';
        const outside = v.pct > qcTolerancePct + 0.0005;
        return (
          <div className="flex flex-col items-stretch gap-1 text-left">
            <select
              value={decision}
              onChange={(e) => handleDecisionChange(idx, e.target.value)}
              className={`w-full px-2 py-1.5 border rounded text-xs font-bold outline-none ${style}`}
            >
              <option value="ACCEPT">✔ Accept</option>
              <option value="TOLERANCE">≈ Accept with Tolerance</option>
              <option value="REJECT">✖ Reject</option>
            </select>

            {decision === 'ACCEPT' && (
              v.varies
                ? <span className="text-[10px] text-rose-600 font-semibold">Actual differs by {sign}{v.diff} {v.unit} ({v.pct}%) — use Tolerance or Reject</span>
                : <span className="text-[10px] text-emerald-600">Meets spec · accepted qty/weight posted to stock</span>
            )}

            {decision === 'TOLERANCE' && (
              <>
                <span className={`text-[10px] font-semibold ${outside ? 'text-rose-600' : 'text-amber-700'}`}>
                  Actual {v.actual} vs received {v.received} {v.unit} · diff {sign}{v.diff} ({v.pct}%) · allowed ±{qcTolerancePct}%
                </span>
                {outside && <span className="text-[10px] text-rose-600 font-semibold">Above standard ±{qcTolerancePct}% — manual approval, reason required</span>}
                <input
                  type="text"
                  maxLength={500}
                  value={item.tolerance_reason || ''}
                  onChange={(e) => handleToleranceReasonChange(idx, e.target.value)}
                  placeholder={outside ? 'Manual approval reason *' : 'Tolerance reason *'}
                  className={`w-full px-2 py-1 border rounded text-[11px] outline-none ${String(item.tolerance_reason || '').trim() ? 'border-amber-200' : 'border-rose-300 bg-rose-50/40'}`}
                />
                <span className="text-[10px] text-slate-500">Accepted weight (adjusted) is posted to stock</span>
              </>
            )}

            {decision === 'REJECT' && (
              <>
                <span className="text-[10px] text-rose-600 font-semibold">
                  Rejected {parseFloat(item.rejected_qty || 0)} NOS{!isBoughtOutLine(item) ? ` / ${parseFloat(item.rejected_weight || 0)} KG` : ''} · kept out of stock → Pending Returns
                  {(parseFloat(item.accepted_qty) || 0) > 0 ? ` · accepted ${parseFloat(item.accepted_qty)} NOS to stock` : ''}
                </span>
                <input
                  type="text"
                  maxLength={500}
                  value={item.tolerance_reason || ''}
                  onChange={(e) => handleToleranceReasonChange(idx, e.target.value)}
                  placeholder="Reject reason *"
                  className={`w-full px-2 py-1 border rounded text-[11px] outline-none ${String(item.tolerance_reason || '').trim() ? 'border-rose-200' : 'border-rose-300 bg-rose-50/40'}`}
                />
              </>
            )}
          </div>
        );
      }
    },
    {
      label: 'Item Notes',
      key: 'remarks',
      width: '240px', // the column was collapsing to a sliver; give the notes input a usable width
      render: (val, _, idx) => (
        <input
          type="text"
          value={val || ''}
          onChange={(e) => handleItemRemarksChange(idx, e.target.value)}
          className="w-full p-2.5 bg-slate-50 border border-slate-100 rounded text-xs focus:ring-4 focus:ring-indigo-500/10 focus:border-indigo-500 outline-none transition-all"
          placeholder="Notes..."
        />
      )
    }
  ];

  const tabs = [
    { id: 'incoming', label: 'Inward QC', icon: Inbox, color: 'text-blue-600', bg: 'bg-blue-50' },
    { id: 'in-process', label: 'Partially QC', icon: Search, color: 'text-emerald-600', bg: 'bg-emerald-50' },
    { id: 'final', label: 'Final QC', icon: CheckCircle2, color: 'text-indigo-600', bg: 'bg-indigo-50' },
  ];

  const renderContent = () => {
    // Company filter (all tabs): company of the GRN's Sales Order (Company Master), else the inspection's host company
    const companyScoped = qcInspections.filter(q => qcListCompanyFilter.matches(qcCompanyOf(q)));
    const pendingInspections = companyScoped.filter(q => q.status === 'PENDING');
    const inProgressInspections = companyScoped.filter(q => ['IN_PROGRESS', 'SHORTAGE', 'OVERAGE'].includes(q.status));
    const finalInspections = companyScoped.filter(q => ['PASSED', 'FAILED', 'ACCEPTED'].includes(q.status));
    // Shown beside each table's search box
    const companyFilterEl = (
      <CompanyFilterSelect
        cf={qcListCompanyFilter}
        rows={qcInspections}
        getCompanyId={qcCompanyOf}
        className="py-1.5"
      />
    );

    switch (activeTab) {
      case 'incoming':
        return (
          <div className="space-y-2">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              <div className="bg-white p-2 rounded  border border-slate-200 ">
                <p className="text-xs  text-slate-400   mb-1">Total Inspections</p>
                <p className="text-xl  text-slate-900">{stats?.totalInspections || qcInspections.length}</p>
              </div>
              <div className="bg-white p-2 rounded  border border-slate-200 ">
                <p className="text-xs  text-emerald-500   mb-1">Passed</p>
                <p className="text-xl   text-emerald-600">{stats?.passed || 0}</p>
              </div>
              <div className="bg-white p-2 rounded  border border-slate-200 ">
                <p className="text-xs  text-red-500   mb-1">Failed</p>
                <p className="text-xl   text-red-600">{stats?.failed || 0}</p>
              </div>
              <div className="bg-white p-2 rounded  border border-slate-200 ">
                <p className="text-xs  text-amber-500   mb-1">Pending</p>
                <p className="text-xl   text-amber-600">{stats?.pending || 0}</p>
              </div>
            </div>

            <Card>
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-xs  text-slate-900">Inward Inspection Queue</h3>
                <button
                  onClick={() => { fetchQCInspections(); fetchStats(); }}
                  className="p-2 text-slate-500 hover:text-indigo-600 rounded  hover:bg-slate-50 transition-all"
                >
                  <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                </button>
              </div>

              <DataTable
                columns={columns}
                data={pendingInspections}
                loading={loading}
                searchPlaceholder="Search by Drawing No., Finished Good, GRN No., PO No., Project No., or Supplier..." filterComponent={companyFilterEl}
                customFilter={(row, searchLower) => {
                  const grnCode = `GRN-${String(row.grn_id).padStart(4, '0')}`;
                  const matchesGrn = grnCode.toLowerCase().includes(searchLower) || String(row.grn_id || '').toLowerCase().includes(searchLower);
                  const matchesPo = String(row.po_number || '').toLowerCase().includes(searchLower);
                  const matchesSupplier = String(row.vendor_name || '').toLowerCase().includes(searchLower);
                  const matchesProject = String(row.project_name || '').toLowerCase().includes(searchLower);
                  const matchesDrawing = String(row.drawing_no || '').toLowerCase().includes(searchLower);
                  const matchesFinishedGood = String(row.finished_good || '').toLowerCase().includes(searchLower);
                  return matchesGrn || matchesPo || matchesSupplier || matchesProject || matchesDrawing || matchesFinishedGood;
                }}
              />
            </Card>
          </div>
        );
      case 'in-process':
        return (
          <div className="space-y-2">
            <Card title="Partially Quality Control" subtitle="Real-time production quality monitoring and line inspections">
              <div className="flex justify-end items-center gap-2 mb-4">
                <button
                  onClick={() => handleBulkDownload(inProgressInspections)}
                  className="flex items-center gap-2 px-3 py-1.5 bg-orange-600 text-white rounded text-[10px]  hover:bg-orange-700 transition-all active:scale-95 shadow-lg shadow-orange-100 uppercase tracking-wider"
                >
                  <FileText className="w-3 h-3" />
                  Generate QC Reports
                </button>
                <button
                  onClick={() => { fetchQCInspections(); }}
                  className="p-2 text-slate-500 hover:text-indigo-600 rounded  hover:bg-slate-50 transition-all"
                >
                  <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                </button>
              </div>
              <DataTable
                columns={columns}
                data={inProgressInspections}
                loading={loading}
                searchPlaceholder="Search by Drawing No., Finished Good, GRN No., PO No., Project No., or Supplier..." filterComponent={companyFilterEl}
                customFilter={(row, searchLower) => {
                  const grnCode = `GRN-${String(row.grn_id).padStart(4, '0')}`;
                  const matchesGrn = grnCode.toLowerCase().includes(searchLower) || String(row.grn_id || '').toLowerCase().includes(searchLower);
                  const matchesPo = String(row.po_number || '').toLowerCase().includes(searchLower);
                  const matchesSupplier = String(row.vendor_name || '').toLowerCase().includes(searchLower);
                  const matchesProject = String(row.project_name || '').toLowerCase().includes(searchLower);
                  const matchesDrawing = String(row.drawing_no || '').toLowerCase().includes(searchLower);
                  const matchesFinishedGood = String(row.finished_good || '').toLowerCase().includes(searchLower);
                  return matchesGrn || matchesPo || matchesSupplier || matchesProject || matchesDrawing || matchesFinishedGood;
                }}
              />
            </Card>
          </div>
        );
      case 'final':
        return (
          <div className="space-y-2">
            {finalInspections.length > 0 && (
              <Card
                title="Completed Inward Inspections"
                subtitle="Recent raw material and component inspection results"
              >
                <div className="flex justify-end items-center gap-2 mb-4">
                  <button
                    onClick={() => handleBulkDownload(finalInspections)}
                    className="flex items-center gap-2 px-3 py-1.5 bg-orange-600 text-white rounded text-[10px]  hover:bg-orange-700 transition-all active:scale-95 shadow-lg shadow-orange-100 uppercase tracking-wider"
                  >
                    <FileText className="w-3 h-3" />
                    Generate QC Reports
                  </button>
                  <button
                    onClick={() => { fetchQCInspections(); }}
                    className="p-2 text-slate-500 hover:text-indigo-600 rounded  hover:bg-slate-50 transition-all"
                  >
                    <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                  </button>
                </div>
                <DataTable
                  columns={columns}
                  data={finalInspections}
                  loading={loading}
                  searchPlaceholder="Search by Drawing No., Finished Good, GRN No., PO No., Project No., or Supplier..." filterComponent={companyFilterEl}
                  customFilter={(row, searchLower) => {
                    const grnCode = `GRN-${String(row.grn_id).padStart(4, '0')}`;
                    const matchesGrn = grnCode.toLowerCase().includes(searchLower) || String(row.grn_id || '').toLowerCase().includes(searchLower);
                    const matchesPo = String(row.po_number || '').toLowerCase().includes(searchLower);
                    const matchesSupplier = String(row.vendor_name || '').toLowerCase().includes(searchLower);
                    const matchesProject = String(row.project_name || '').toLowerCase().includes(searchLower);
                    const matchesDrawing = String(row.drawing_no || '').toLowerCase().includes(searchLower);
                    const matchesFinishedGood = String(row.finished_good || '').toLowerCase().includes(searchLower);
                    return matchesGrn || matchesPo || matchesSupplier || matchesProject || matchesDrawing || matchesFinishedGood;
                  }}
                />
              </Card>
            )}
          </div>
        );
      default:
        return null;
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl  text-slate-900">Quality Control</h1>
        <p className="text-sm text-slate-500">Manage raw material, in-process, and final quality inspections.</p>
      </div>

      <Tabs
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={(id) => {
          const tabPath = id === 'incoming' ? `${deptPrefix}/incoming-qc` : `${deptPrefix}/incoming-qc/${id}`;
          navigate(tabPath);
        }}
        className="mb-4 border-none px-0"
      />

      <div className="transition-all duration-300 animate-in fade-in slide-in-from-bottom-2">
        {renderContent()}
      </div>

      <Modal
        isOpen={showViewModal}
        onClose={() => navigate(activeTab === 'incoming' ? `${deptPrefix}/incoming-qc` : `${deptPrefix}/incoming-qc/${activeTab}`)}
        title={`Inspection Details - GRN-${String(selectedQC?.grn_id).padStart(4, '0')}`}
        size="6xl"
      >
        {selectedQC && (
          <div className="space-y-2 p-2">
            <div className="bg-slate-50/50 p-2.5 rounded border border-slate-100 flex items-center justify-between">
              <div className="flex flex-wrap items-center gap-6">
                <div className="flex flex-col">
                  <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">GRN No.</span>
                  <span className="text-xs font-semibold text-indigo-600">GRN-{String(selectedQC?.grn_id).padStart(4, '0')}</span>
                </div>
                <div className="h-8 w-px bg-slate-200"></div>
                <div className="flex flex-col">
                  <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">PO No.</span>
                  <span className="text-xs font-semibold text-slate-700">{selectedQC?.po_number || '—'}</span>
                </div>
                <div className="h-8 w-px bg-slate-200"></div>
                <div className="flex flex-col">
                  <span className="text-[10px] text-slate-500 font-medium">Drawing No.</span>
                  <span className="text-xs font-bold text-slate-900">{selectedQC?.drawing_no || '—'}</span>
                </div>
                <div className="h-8 w-px bg-slate-200"></div>
                <div className="flex flex-col">
                  <span className="text-[10px] text-slate-500 font-medium">Finished Good</span>
                  <span className="text-xs font-medium text-slate-800">{selectedQC?.finished_good || '—'}</span>
                </div>
                {(qcCompanySource?.company_name || selectedQC?.host_company_name) && (
                  <>
                    <div className="h-8 w-px bg-slate-200"></div>
                    <div className="flex flex-col">
                      <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">Host Company</span>
                      <span className="text-xs font-semibold text-slate-800">{qcCompanySource?.company_name || selectedQC.host_company_name}</span>
                    </div>
                  </>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <div className="w-5 h-5 bg-white rounded flex items-center justify-center text-slate-400 border border-slate-100 ">
                  <Clock className="w-5 h-5" />
                </div>
                <div className="text-right">
                  <p className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">Inspection Date</p>
                  <p className="text-xs font-semibold text-slate-950">{new Date(selectedQC?.inspection_date || new Date()).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</p>
                </div>
              </div>
            </div>

            {selectedQC?.grn_id && (
              <CompanySourceLock grnId={selectedQC.grn_id} hostCompanies={qcHostCompanies} onResolved={setQcCompanySource} className="mt-2" />
            )}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 pt-2">
              <div className="p-2 bg-white rounded border border-slate-100">
                <p className="text-xs text-slate-400 mb-1.5">Status</p>
                <span className={`inline-flex items-center px-2.5 py-1 rounded text-xs border ${qcStatusColors[selectedQC.status]?.badge}`}>
                  {qcStatusColors[selectedQC.status]?.label || selectedQC.status}
                </span>
              </div>
              <div className="p-2 bg-white rounded border border-slate-100">
                <p className="text-xs text-slate-400 mb-1.5">Project Name</p>
                <p className="text-xs font-semibold text-slate-800 truncate mt-1">{selectedQC.project_name || '—'}</p>
              </div>
              <div className="p-2 bg-white rounded border border-slate-100">
                <p className="text-xs text-emerald-500 mb-1.5">Pass Quantity</p>
                <p className="text-sm font-semibold text-emerald-600 mt-1">
                  {selectedQC.status === 'PENDING' ? 'Pending' : parseFloat(selectedQC.pass_quantity || selectedQC.accepted_quantity || 0).toFixed(3)}
                </p>
              </div>
              <div className="p-2 bg-white rounded border border-slate-100">
                <p className="text-xs text-rose-500 mb-1.5">Fail Quantity</p>
                <p className="text-sm font-semibold text-rose-600 mt-1">{parseFloat(selectedQC.fail_quantity || 0).toFixed(3)}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
              <div className="lg:col-span-2 space-y-2">
                <div className="flex items-center gap-2">
                  <div className="w-5 h-5 bg-indigo-50 text-indigo-600 rounded  flex items-center justify-center ">
                    <ListTodo className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="text-xs  text-slate-900  ">Items Verification</h4>
                    <p className="text-[8px] text-slate-400  ">Item wise quality check results</p>
                  </div>
                </div>

                <div className="bg-white rounded border border-slate-100 overflow-hidden ">
                  <DataTable
                    columns={inspectionViewColumns}
                    data={selectedQC.items_detail || []}
                    emptyMessage="No items found for this inspection."
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="p-5 bg-amber-50/50 rounded border border-amber-100/50 space-y-3">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 bg-amber-100 text-amber-600 rounded  flex items-center justify-center">
                      <AlertTriangle className="w-4 h-4" />
                    </div>
                    <h4 className="text-xs  text-amber-700  ">Defects</h4>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed  bg-white/50 p-2 rounded  border border-amber-50">
                    {selectedQC.defects || "No specific defects reported."}
                  </p>
                </div>

                <div className="p-5 bg-blue-50/50 rounded border border-blue-100/50 space-y-3">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 bg-blue-100 text-blue-600 rounded  flex items-center justify-center">
                      <Beaker className="w-4 h-4" />
                    </div>
                    <h4 className="text-xs  text-blue-700  ">Remarks</h4>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed italic  bg-white/50 p-2 rounded  border border-blue-50">
                    "{selectedQC.remarks || 'Auto-created inspection record.'}"
                  </p>
                </div>

                {/* View Attachments */}
                <div className="p-5 bg-slate-50/50 rounded border border-slate-100 space-y-3">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 bg-slate-100 text-slate-600 rounded flex items-center justify-center">
                      <Paperclip className="w-4 h-4" />
                    </div>
                    <h4 className="text-xs text-slate-700 font-semibold uppercase">Attachments</h4>
                  </div>
                  <div className="space-y-2">
                    {attachments.length > 0 ? (
                      attachments.map((file) => (
                        <div key={file.id} className="flex items-center gap-2 p-2 bg-white rounded border border-slate-100 hover:border-indigo-200 transition-all">
                          <FileText className="w-3.5 h-3.5 text-slate-400" />
                          <a
                            href={`${API_BASE}/${file.file_url}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[10px] text-slate-600 hover:text-indigo-600 truncate flex-1"
                          >
                            {file.file_name}
                          </a>
                        </div>
                      ))
                    ) : (
                      <p className="text-[10px] text-slate-400 italic text-center py-2">No attachments uploaded.</p>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-4 border-t border-slate-50">
              <button
                onClick={() => navigate(activeTab === 'incoming' ? `${deptPrefix}/incoming-qc` : `${deptPrefix}/incoming-qc/${activeTab}`)}
                className="px-8 py-2.5 bg-slate-900 text-white rounded  text-xs  hover:bg-slate-800 transition-all shadow-lg shadow-slate-200 active:scale-95"
              >
                Close Details
              </button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        isOpen={showEditModal}
        onClose={() => navigate(activeTab === 'incoming' ? `${deptPrefix}/incoming-qc` : `${deptPrefix}/incoming-qc/${activeTab}`)}
        title="QUALITY CONTROL INSPECTION"
        size="6xl"
      >
        <form onSubmit={handleUpdateQC} className="space-y-2 p-2">
          {/* Top Info */}
          <div className="bg-slate-50/50 p-2.5 rounded border border-slate-100 flex items-center justify-between">
            <div className="flex flex-wrap items-center gap-6">
              <div className="flex flex-col">
                <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">GRN No.</span>
                <span className="text-xs font-semibold text-indigo-600">GRN-{String(selectedQC?.grn_id).padStart(4, '0')}</span>
              </div>
              <div className="h-8 w-px bg-slate-200"></div>
              <div className="flex flex-col">
                <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">PO No.</span>
                <span className="text-xs font-semibold text-slate-700">{selectedQC?.po_number || '—'}</span>
              </div>
              <div className="h-8 w-px bg-slate-200"></div>
              <div className="flex flex-col">
                <span className="text-[10px] text-slate-500 font-medium">Drawing No.</span>
                <span className="text-xs font-bold text-slate-900">{selectedQC?.drawing_no || '—'}</span>
              </div>
              <div className="h-8 w-px bg-slate-200"></div>
              <div className="flex flex-col">
                <span className="text-[10px] text-slate-500 font-medium">Finished Good</span>
                <span className="text-xs font-medium text-slate-800">{selectedQC?.finished_good || '—'}</span>
              </div>
              {(qcCompanySource?.company_name || selectedQC?.host_company_name) && (
                <>
                  <div className="h-8 w-px bg-slate-200"></div>
                  <div className="flex flex-col">
                    <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">Host Company</span>
                    <span className="text-xs font-semibold text-slate-800">{qcCompanySource?.company_name || selectedQC.host_company_name}</span>
                  </div>
                </>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <div className="w-5 h-5 bg-white rounded flex items-center justify-center text-slate-400 border border-slate-100 ">
                <Clock className="w-5 h-5" />
              </div>
              <div className="text-right">
                <p className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">Inspection Date</p>
                <p className="text-xs font-semibold text-slate-950">{new Date(selectedQC?.inspection_date || new Date()).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</p>
              </div>
            </div>
          </div>

          {selectedQC?.grn_id && (
            <CompanySourceLock grnId={selectedQC.grn_id} hostCompanies={qcHostCompanies} onResolved={setQcCompanySource} />
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
            <FormControl label="INSPECTION STATUS">
              <select
                className="w-full p-2 .5 bg-white rounded  border border-slate-200 focus:ring-4 focus:ring-indigo-500/10 focus:border-indigo-500 outline-none transition-all  text-xs text-slate-700  "
                value={editFormData.status}
                onChange={(e) => setEditFormData({ ...editFormData, status: e.target.value })}
                required
              >
                <option value="PENDING">Pending</option>
                <option value="IN_PROGRESS">Partially</option>
                <option value="PASSED">Passed</option>
                <option value="FAILED">Failed</option>
                <option value="ACCEPTED">Accepted</option>
                <option value="SHORTAGE">Shortage</option>
                <option value="OVERAGE">Overage</option>
              </select>
            </FormControl>
            <FormControl label="OVERALL REMARKS">
              <textarea
                className="w-full p-2  bg-white rounded  border border-slate-200 focus:ring-4 focus:ring-indigo-500/10 focus:border-indigo-500 outline-none transition-all text-xs "
                value={editFormData.remarks}
                onChange={(e) => setEditFormData({ ...editFormData, remarks: e.target.value })}
                placeholder="General inspection notes..."
                rows="1"
              />
            </FormControl>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 rounded border border-slate-200 bg-slate-50 text-[11px] text-slate-600">
              <span className="font-semibold text-slate-700">QC Decision per item:</span>
              <span><b className="text-emerald-700">✔ Accept</b> — meets spec, posted to stock</span>
              <span><b className="text-amber-700">≈ Accept with Tolerance</b> — variation within allowed %, reason required</span>
              <span><b className="text-rose-700">✖ Reject</b> — kept out of stock, goes to Pending Returns</span>
              <button
                type="button"
                onClick={editQcTolerance}
                className="ml-auto px-2 py-1 rounded border border-amber-200 bg-amber-50 text-amber-700 font-semibold hover:bg-amber-100"
                title="Change the allowed tolerance %"
              >
                Allowed tolerance ±{qcTolerancePct}% ✎
              </button>
            </div>
            <div className="bg-white rounded border border-slate-100 overflow-hidden ">
              <DataTable
                columns={inspectionEditColumns}
                data={editFormData.items || []}
                emptyMessage="No items to inspect."
              />
            </div>
          </div>

          {/* Attachments Section */}
          <div className="mt-4 p-4 bg-slate-50 rounded border border-slate-200">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <Paperclip className="w-4 h-4 text-indigo-600" />
                <h4 className="text-sm font-semibold text-slate-900 uppercase tracking-wider">Inspection Attachments</h4>
              </div>
              <button
                type="button"
                onClick={() => attachmentsInputRef.current?.click()}
                disabled={isAttachmentsUploading}
                className="flex items-center gap-2 px-3 py-1.5 bg-indigo-600 text-white rounded text-xs hover:bg-indigo-700 transition-all active:scale-95 disabled:opacity-50"
              >
                {isAttachmentsUploading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                {isAttachmentsUploading ? 'Uploading...' : 'Add Attachments'}
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {attachments.length > 0 ? (
                attachments.map((file) => (
                  <div key={file.id} className="flex items-center justify-between p-2 bg-white rounded border border-slate-100 group hover:border-indigo-200 transition-all">
                    <div className="flex items-center gap-2 overflow-hidden">
                      <div className="p-1.5 bg-slate-50 text-slate-400 rounded group-hover:bg-indigo-50 group-hover:text-indigo-500">
                        <FileText className="w-4 h-4" />
                      </div>
                      <a
                        href={`${API_BASE}/${file.file_url}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-slate-600 hover:text-indigo-600 truncate max-w-[150px]"
                      >
                        {file.file_name}
                      </a>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteAttachment(file.id)}
                      className="p-1.5 text-slate-300 hover:text-rose-500 hover:bg-rose-50 rounded transition-all"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              ) : (
                <div className="col-span-full py-4 text-center text-slate-400 text-xs italic">
                  No attachments found. Upload related documents or photos here.
                </div>
              )}
            </div>
            <input
              type="file"
              ref={attachmentsInputRef}
              className="hidden"
              multiple
              onChange={handleAttachmentsUpload}
            />
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between pt-6 border-t border-slate-100">
            <div>
              <p className="text-xs  text-slate-400  ">Total Received</p>
              <p className="text-xl  text-blue-600">{parseFloat(editFormData.passQuantity || 0).toFixed(3)} <span className="text-xs  text-slate-400">Units</span></p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => navigate(activeTab === 'incoming' ? `${deptPrefix}/incoming-qc` : `${deptPrefix}/incoming-qc/${activeTab}`)}
                className="px-8 py-2.5 bg-white border border-slate-200 text-slate-600 rounded  text-xs  hover:bg-slate-50 transition-all active:scale-95"
              >
                CANCEL
              </button>
              <button
                type="submit"
                className="flex items-center gap-2  px-8 py-2.5 bg-blue-600 text-white rounded  text-xs  hover:bg-blue-700 transition-all shadow-lg shadow-blue-100 active:scale-95"
              >
                <ShieldCheck className="w-4 h-4" />
                SAVE INSPECTION RESULTS
              </button>
            </div>
          </div>
        </form>
      </Modal>

      {/* Email Modal */}
      {showEmailModal && selectedQC && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-2 overflow-y-auto">
          <div className="bg-white rounded shadow-2xl w-full max-w-2xl my-auto animate-in fade-in zoom-in duration-200 overflow-hidden border border-slate-100">
            <div className="flex justify-between items-center p-2 border-b border-slate-50">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-blue-50 text-blue-600 rounded ">
                  <Mail className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-xl  text-slate-800 ">Send QC Alert to Vendor</h2>
                  <p className="text-xs text-slate-400   ">GRN-{String(selectedQC.grn_id).padStart(4, '0')} • {selectedQC.vendor_name || 'Vendor'}</p>
                </div>
              </div>
              <button
                onClick={() => navigate(activeTab === 'incoming' ? `${deptPrefix}/incoming-qc` : `${deptPrefix}/incoming-qc/${activeTab}`)}
                className="p-2 hover:bg-slate-100 rounded  transition-colors text-slate-400"
              >
                <X className="w-3 h-3" />
              </button>
            </div>

            <form onSubmit={handleSendEmail} className="p-6 ">
              <div className="space-y-2">
                <FormControl label="Recipient Email *">
                  <input
                    type="email"
                    value={emailData.to}
                    onChange={(e) => setEmailData({ ...emailData, to: e.target.value })}
                    placeholder="vendor@example.com"
                    className="w-full p-2 .5 bg-slate-50 border border-slate-200 rounded  text-sm  text-slate-700 focus:ring-2 focus:ring-blue-500/20 outline-none transition-all"
                    required
                  />
                </FormControl>

                <FormControl label="Subject">
                  <input
                    type="text"
                    value={emailData.subject}
                    onChange={(e) => setEmailData({ ...emailData, subject: e.target.value })}
                    className="w-full p-2 .5 bg-slate-50 border border-slate-200 rounded  text-sm  text-slate-700 focus:ring-2 focus:ring-blue-500/20 outline-none transition-all"
                    required
                  />
                </FormControl>

                <FormControl label="Message">
                  <textarea
                    value={emailData.message}
                    onChange={(e) => setEmailData({ ...emailData, message: e.target.value })}
                    rows="8"
                    className="w-full p-2  bg-slate-50 border border-slate-200 rounded  text-sm  text-slate-600 focus:ring-2 focus:ring-blue-500/20 outline-none transition-all resize-none"
                    required
                  />
                </FormControl>

                <div className="flex items-center gap-2 p-2 bg-emerald-50/50 border border-emerald-100 rounded ">
                  <div className="p-2 bg-emerald-500 text-white rounded ">
                    <Paperclip className="w-4 h-4" />
                  </div>
                  <div className="flex-1">
                    <p className="text-xs  text-emerald-700  ">Attachment</p>
                    <p className="text-xs  text-emerald-600">QC_Report_GRN-{String(selectedQC.grn_id).padStart(4, '0')}.pdf</p>
                  </div>
                  <div className="flex items-center gap-2 ">
                    <input
                      type="checkbox"
                      id="attachPDF"
                      checked={emailData.attachPDF}
                      onChange={(e) => setEmailData({ ...emailData, attachPDF: e.target.checked })}
                      className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500 border-slate-300"
                    />
                    <label htmlFor="attachPDF" className="text-xs  text-slate-500  ">Include</label>
                  </div>
                </div>
              </div>

              <div className="flex gap-2 justify-end pt-2">
                <button
                  type="button"
                  onClick={() => navigate(activeTab === 'incoming' ? `${deptPrefix}/incoming-qc` : `${deptPrefix}/incoming-qc/${activeTab}`)}
                  className="p-2 border border-slate-200 text-slate-600 rounded  text-sm  hover:bg-slate-50 transition-all "
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="flex items-center gap-2  px-8 py-2.5 bg-blue-600 text-white rounded  text-sm  hover:bg-blue-700 transition-all shadow-lg shadow-blue-200 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {loading ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <Send className="w-4 h-4" />
                  )}
                  {loading ? 'Sending...' : 'Send Notification'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <input
        type="file"
        ref={invoiceInputRef}
        className="hidden"
        accept="application/pdf,image/*"
        onChange={handleFileChange}
      />
    </div>
  );
};

export default IncomingQC;
