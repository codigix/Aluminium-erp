import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useSearchParams, useLocation, useNavigate } from 'react-router-dom';
import { Card, Modal, SearchableSelect, MultiSelect, Button, Tabs } from '../components/ui.jsx';
import DataTable from '../components/DataTable.jsx';
import DrawingPreviewModal from '../components/DrawingPreviewModal.jsx';
import MergeRfqModal from '../components/MergeRfqModal.jsx';
import MergeReceivedQuotesModal from '../components/MergeReceivedQuotesModal.jsx';
import { useCompanyFilter, CompanyFilterSelect } from '../components/CompanyFilter.jsx';
import { getFileUrl } from '../utils/url';
import {
  Eye,
  Mail,
  FileText,
  FilePlus,
  Pencil,
  Check,
  Trash2,
  Plus,
  ChevronRight,
  RefreshCw,
  Filter,
  Download,
  Upload,
  Search,
  Loader2,
  Activity,
  Clock,
  CheckCircle2,
  Send,
  History,
  Building2,
  Printer,
  GitMerge,
  Users,
  FileCheck2,
  ShoppingCart
} from 'lucide-react';
import Swal from 'sweetalert2';
import { successToast, errorToast } from '../utils/toast';
import { formatDimensions, calculateWeight, validateShapeDimensions } from '../utils/formatters';
import LineDimensionEditor, { PREFIX_TO_CALC_SHAPE } from '../components/LineDimensionEditor.jsx';
import RFQPrintDetail from './RFQPrintDetail.jsx';

const API_BASE = import.meta.env.VITE_API_BASE_URL || (import.meta.env.PROD ? '/api' : 'http://localhost:5000');

const rfqStatusColors = {
  DRAFT: { bg: 'bg-blue-50', border: 'border-blue-200', text: 'text-blue-600', badge: 'bg-blue-100 text-blue-700', label: 'Draft' },
  MERGED: { bg: 'bg-purple-50', border: 'border-purple-200', text: 'text-purple-600', badge: 'bg-purple-100 text-purple-700', label: 'Merged' },
  RFQ_REQUESTED: { bg: 'bg-orange-50', border: 'border-orange-200', text: 'text-orange-600', badge: 'bg-orange-100 text-orange-700', label: 'RFQ Requested' },
  SENT: { bg: 'bg-indigo-50', border: 'border-indigo-200', text: 'text-indigo-600', badge: 'bg-indigo-100 text-indigo-700', label: 'Sent' },
  EMAIL_RECEIVED: { bg: 'bg-sky-50', border: 'border-sky-200', text: 'text-sky-600', badge: 'bg-sky-100 text-sky-700', label: 'Email Received' },
  RECEIVED: { bg: 'bg-cyan-50', border: 'border-cyan-200', text: 'text-cyan-600', badge: 'bg-cyan-100 text-cyan-700', label: 'Received' },
  REVIEWED: { bg: 'bg-purple-50', border: 'border-purple-200', text: 'text-purple-600', badge: 'bg-purple-100 text-purple-700', label: 'Approved' },
  PENDING_APPROVAL: { bg: 'bg-amber-50', border: 'border-amber-200', text: 'text-amber-600', badge: 'bg-amber-100 text-amber-700 border-amber-200', label: 'Pending Approval' },
  CLOSED: { bg: 'bg-slate-50', border: 'border-slate-200', text: 'text-slate-600', badge: 'bg-slate-100 text-slate-700', label: 'Closed' },
  PENDING: { bg: 'bg-yellow-50', border: 'border-yellow-200', text: 'text-yellow-600', badge: 'bg-yellow-100 text-yellow-700', label: 'Pending' },
  REJECTED: { bg: 'bg-rose-50', border: 'border-rose-200', text: 'text-rose-600', badge: 'bg-rose-100 text-rose-700', label: 'REJECTED' },
  PENDING_ITEMS: { bg: 'bg-yellow-50', border: 'border-yellow-200', text: 'text-yellow-600', badge: 'bg-yellow-100 text-yellow-700', label: 'Partly Assigned' },
};

const formatDate = (date) => {
  if (!date) return '—';
  return new Date(date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

const formatCurrency = (value) => {
  if (!value || isNaN(value)) return '₹0.00';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
};

const getCorrectMaterialType = (itemCode, currentType) => {
  const code = (itemCode || '').toUpperCase().trim();
  if (code.startsWith('RM-') || code.startsWith('RM ') || code.startsWith('RM_')) return 'RAW_MATERIAL';
  if (code.startsWith('PAC-') || code.startsWith('PAC ') || code.startsWith('PAC_')) return 'PACKING_MATERIAL';
  if (code.startsWith('CON-') || code.startsWith('CON ') || code.startsWith('CON_')) return 'CONSUMABLE';
  if (code.startsWith('MRO-') || code.startsWith('MRO ') || code.startsWith('MRO_')) return 'MRO';
  if (code.startsWith('BOU-') || code.startsWith('BO-') || code.startsWith('BO ') || code.startsWith('BO_')) return 'BOUGHT_OUT';
  return currentType || 'RAW_MATERIAL';
};

const daysValid = (validUntil) => {
  if (!validUntil) return null;
  const today = new Date();
  const valid = new Date(validUntil);
  const diff = Math.ceil((valid - today) / (1000 * 60 * 60 * 24));
  return diff;
};

const Quotations = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const getDeptPrefix = () => {
    const segments = location.pathname.split('/').filter(Boolean);
    const prefixes = ['sales', 'design', 'production', 'procurement', 'inventory', 'quality', 'shipment', 'accounts', 'hr', 'admin'];
    return prefixes.includes(segments[0]) ? `/${segments[0]}` : '';
  };
  const deptPrefix = getDeptPrefix();

  const activeTab = useMemo(() => {
    const path = location.pathname;
    if (path.endsWith('/received') || path.endsWith('/record')) return 'received';
    return 'sent';
  }, [location.pathname]);

  const [quotations, setQuotations] = useState([]);
  const [rawRfqs, setRawRfqs] = useState([]);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(false);
  const [vendors, setVendors] = useState([]);
  const [stockItems, setStockItems] = useState([]);
  // Unit Rate required on every line of a received / recorded vendor quotation (red boxes after a failed save)
  const [rateCheckEdit, setRateCheckEdit] = useState(false);
  const [rateCheckRecord, setRateCheckRecord] = useState(false);
  const missingRateLines = (items = []) => (items || [])
    .map((i, n) => (!(parseFloat(i.unit_rate) > 0) ? `${n + 1}. ${i.drawing_no || i.item_code || ''} ${i.material_name || ''}`.trim() : null))
    .filter(Boolean);
  const [salesOrders, setSalesOrders] = useState([]);
  const [materialRequests, setMaterialRequests] = useState([]);
  const [filterStatus, setFilterStatus] = useState('All Quotations');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showEmailModal, setShowEmailModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showMergeRfqModal, setShowMergeRfqModal] = useState(false);
  const [showMergeQuotesModal, setShowMergeQuotesModal] = useState(false);
  const [selectedQuotation, setSelectedQuotation] = useState(null);
  const [hostCompanies, setHostCompanies] = useState([]);
  const [selectedHostId, setSelectedHostId] = useState('');
  const [selectedHostCompany, setSelectedHostCompany] = useState(null);

  const [formData, setFormData] = useState({
    vendorId: '',
    vendorIds: [],
    salesOrderId: '',
    rfq_id: null,
    validUntil: '',
    notes: '',
    hostCompanyId: '',
    gstPercentage: 18,
    items: [{ drawing_no: '', material_name: '', material_type: '', quantity: 0, uom: 'NOS', unit_rate: 0 }]
  });
  const [recordData, setRecordData] = useState({
    projectId: '',
    vendorId: '',
    quotationId: '',
    amount: 0,
    gstPercentage: 18,
    validUntil: '',
    items: [],
    notes: '',
    recordFile: null
  });
  const [emailData, setEmailData] = useState({
    to: '',
    subject: '',
    message: '',
    attachPDF: true
  });
  const [editFormData, setEditFormData] = useState({
    vendorId: '',
    validUntil: '',
    hostCompanyId: '',
    gstPercentage: 18,
    items: []
  });

  const [selectedQuotes, setSelectedQuotes] = useState([]);
  const [selectedMR, setSelectedMR] = useState('');
  const [selectedAwards, setSelectedAwards] = useState({});
  const [showCompareModal, setShowCompareModal] = useState(false);
  const [compareData, setCompareData] = useState([]);
  const [showApprovalModal, setShowApprovalModal] = useState(false);
  const [approvalModalQuote, setApprovalModalQuote] = useState(null);
  const [approvalModalItems, setApprovalModalItems] = useState([]);

  const [showUploadAttachmentsModal, setShowUploadAttachmentsModal] = useState(false);
  const [uploadModalFiles, setUploadModalFiles] = useState([]);
  const [existingAttachments, setExistingAttachments] = useState([]);
  const [uploadingAttachments, setUploadingAttachments] = useState(false);
  const [recordFiles, setRecordFiles] = useState([]);
  const [openDownloadMenuId, setOpenDownloadMenuId] = useState(null);
  const [editAttachments, setEditAttachments] = useState([]);
  const [editUploadFiles, setEditUploadFiles] = useState([]);
  const [itemVendorMap, setItemVendorMap] = useState({});

  useEffect(() => {
    setSelectedQuotes([]);
    setSelectedMR('');
  }, [activeTab, filterStatus]);

  useEffect(() => {
    if (showCompareModal && compareData.length > 0) {
      const initialAwards = {};
      const uniqueItemCodes = Array.from(new Set(compareData.flatMap(q => (q.items || []).map(item => item.item_code || item.drawing_no))));

      uniqueItemCodes.forEach(itemCode => {
        let cheapestQuoteId = null;
        let cheapestRate = Infinity;

        compareData.forEach(q => {
          const item = (q.items || []).find(it => (it.item_code || it.drawing_no) === itemCode);
          if (item && parseFloat(item.unit_rate) < cheapestRate) {
            cheapestRate = parseFloat(item.unit_rate);
            cheapestQuoteId = q.id;
          }
        });

        if (cheapestQuoteId) {
          initialAwards[itemCode] = cheapestQuoteId;
        }
      });
      setSelectedAwards(initialAwards);
    }
  }, [showCompareModal, compareData]);

  // Preview State
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [previewDrawing, setPreviewDrawing] = useState(null);

  const handlePreviewByNo = async (drawingNo) => {
    if (!drawingNo || drawingNo === '—') {
      errorToast('Drawing number not available');
      return;
    }

    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/drawings?search=${encodeURIComponent(drawingNo)}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const drawings = await response.json();
        const dwg = drawings.find(d => d.drawing_no === drawingNo);
        if (dwg) {
          setPreviewDrawing(dwg);
          setShowPreviewModal(true);
          return;
        }
      }
      errorToast('Drawing file not found in system');
    } catch (error) {
      console.error(error);
      errorToast('Failed to fetch drawing info');
    }
  };

  const fetchStockItems = async () => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/items`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();
        setStockItems(data);
      }
    } catch (err) {
      console.error('Error fetching stock items:', err);
    }
  };

  useEffect(() => {
    fetchQuotations();
    fetchRawRfqs();
    fetchStats();
    fetchVendors();
    fetchSalesOrders();
    fetchMaterialRequests();
    fetchHostCompanies();
    fetchStockItems();
  }, []);

  useEffect(() => {
    fetchQuotations();
    fetchRawRfqs();
    fetchStats();
  }, [location.pathname, activeTab]);

  const fetchHostCompanies = async () => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/admin-company-master`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();
        setHostCompanies(data);
        if (!selectedHostId) {
          const active = data.find(c => c.status === 'ACTIVE');
          if (active) {
            setSelectedHostId(String(active.id));
            setSelectedHostCompany(active);
            setFormData(prev => ({ ...prev, hostCompanyId: active.id }));
          } else if (data.length > 0) {
            setSelectedHostId(String(data[0].id));
            setSelectedHostCompany(data[0]);
            setFormData(prev => ({ ...prev, hostCompanyId: data[0].id }));
          }
        }
      }
    } catch (err) {
      console.error('Error fetching host companies:', err);
    }
  };

  useEffect(() => {
    if (selectedHostId && hostCompanies.length > 0) {
      const matched = hostCompanies.find(h => String(h.id) === String(selectedHostId));
      setSelectedHostCompany(matched || null);
      setFormData(prev => ({ ...prev, hostCompanyId: selectedHostId }));
    }
  }, [selectedHostId, hostCompanies]);

  // RFQ for a Material Request: issue it under the company of the MR's Sales Order (Admin-approved company).
  // The company is then locked here; a change goes through "Request Company Change" (Admin approval on the Sales Order).
  const [mrCompanySource, setMrCompanySource] = useState(null); // { orderId, orderNo, companyId, companyName, status }
  const loadMrCompanyStatus = async (orderId, orderSource = 'ORDER') => {
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${API_BASE}/company-change-requests/order/${orderId}?source=${orderSource || 'ORDER'}`, { headers: { 'Authorization': `Bearer ${token}` } });
      if (res.ok) {
        const status = await res.json();
        setMrCompanySource(prev => (prev && String(prev.orderId) === String(orderId) ? { ...prev, status } : prev));
      }
    } catch { /* status is informational only */ }
  };
  const applyMaterialRequestCompany = (mrData) => {
    const companyId = mrData && mrData.issuing_company_id;
    if (!companyId) { setMrCompanySource(null); return; }
    setSelectedHostId(String(companyId));
    setFormData(prev => ({ ...prev, hostCompanyId: String(companyId) }));
    setMrCompanySource({
      orderId: mrData.sales_order_id,
      orderSource: mrData.sales_order_source || 'ORDER',
      orderNo: mrData.sales_order_no,
      companyId: String(companyId),
      companyName: mrData.issuing_company_name,
      mrNumber: mrData.mr_number,
      status: null
    });
    if (mrData.sales_order_id) loadMrCompanyStatus(mrData.sales_order_id, mrData.sales_order_source || 'ORDER');
  };

  // Closing the create form clears the Material Request company lock
  useEffect(() => {
    if (!showCreateModal) setMrCompanySource(null);
  }, [showCreateModal]);

  // Edit Quotation: same lock + request when the quotation's Material Request belongs to a Sales Order
  const [editCompanySource, setEditCompanySource] = useState(null);
  const loadEditCompanyStatus = async (orderId, orderSource = 'ORDER') => {
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${API_BASE}/company-change-requests/order/${orderId}?source=${orderSource || 'ORDER'}`, { headers: { 'Authorization': `Bearer ${token}` } });
      if (res.ok) {
        const status = await res.json();
        setEditCompanySource(prev => (prev && String(prev.orderId) === String(orderId) ? { ...prev, status } : prev));
      }
    } catch { /* informational only */ }
  };
  const loadEditCompanySource = async (quotation) => {
    setEditCompanySource(null);
    if (!quotation || !quotation.mr_id) return;
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${API_BASE}/material-requests/${quotation.mr_id}`, { headers: { 'Authorization': `Bearer ${token}` } });
      if (!res.ok) return;
      const mrData = await res.json();
      if (!mrData.issuing_company_id) return;
      setEditCompanySource({
        orderId: mrData.sales_order_id,
        orderSource: mrData.sales_order_source || 'ORDER',
        orderNo: mrData.sales_order_no,
        companyId: String(mrData.issuing_company_id),
        companyName: mrData.issuing_company_name,
        mrNumber: mrData.mr_number,
        quoteCompanyId: quotation.host_company_id ? String(quotation.host_company_id) : '',
        status: null
      });
      setEditFormData(prev => ({ ...prev, hostCompanyId: String(mrData.issuing_company_id) }));
      if (mrData.sales_order_id) loadEditCompanyStatus(mrData.sales_order_id, mrData.sales_order_source || 'ORDER');
    } catch (err) {
      console.error('Error loading quotation Material Request company:', err);
    }
  };
  useEffect(() => {
    if (!showEditModal) setEditCompanySource(null);
  }, [showEditModal]);

  const handleRfqRequestCompanyChange = () => requestCompanyChangeFor(mrCompanySource, () => loadMrCompanyStatus(mrCompanySource.orderId, mrCompanySource.orderSource));
  const handleEditRequestCompanyChange = () => requestCompanyChangeFor(editCompanySource, () => loadEditCompanyStatus(editCompanySource.orderId, editCompanySource.orderSource));

  const requestCompanyChangeFor = async (source, onSent) => {
    if (!source?.orderId) return;
    const mrCompanySource = source;
    const options = hostCompanies.filter(h => String(h.id) !== String(mrCompanySource.companyId));
    if (options.length === 0) return errorToast('No other company profile available in Company Master');
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const preview = (h) => h ? `GSTIN: <b>${esc(h.gstin || '—')}</b> · PAN: <b>${esc(h.pan || '—')}</b><br/>${esc(h.company_address || '')}<br/>Bank: ${esc(h.bank_name || '—')} ${esc(h.account_number || '')}` : '';
    const res = await Swal.fire({
      title: 'Request Company Change',
      width: 620,
      html: `<div style="text-align:left;font-size:12px">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px 14px;margin-bottom:10px">
          <div><span style="color:#64748b">Sales Order:</span> <b>${esc(mrCompanySource.orderNo || '—')}</b></div>
          <div><span style="color:#64748b">Material Request:</span> <b>${esc(mrCompanySource.mrNumber || '—')}</b></div>
          <div style="grid-column:span 2"><span style="color:#64748b">Current company:</span> <b>${esc(mrCompanySource.companyName || '—')}</b></div>
        </div>
        <label style="display:block;font-weight:600;margin-bottom:4px">Requested company *</label>
        <select id="rfq-cc-company" class="swal2-select" style="width:100%;margin:0 0 6px;font-size:12px">
          ${options.map(h => `<option value="${h.id}">${esc(h.company_name)}${h.status === 'ACTIVE' ? ' (ACTIVE)' : ''}</option>`).join('')}
        </select>
        <div id="rfq-cc-preview" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:6px 8px;color:#475569;margin-bottom:10px">${preview(options[0])}</div>
        <label style="display:block;font-weight:600;margin-bottom:4px">Reason for the change *</label>
        <textarea id="rfq-cc-reason" class="swal2-textarea" style="width:100%;margin:0;font-size:12px" placeholder="Why should this order be issued under another company?"></textarea>
        <div style="margin-top:8px;color:#64748b;font-size:11px">Sent to Admin for approval. On approval the Sales Order company changes; refresh this RFQ to use it.</div>
      </div>`,
      didOpen: () => {
        const sel = document.getElementById('rfq-cc-company');
        sel.addEventListener('change', () => {
          const h = options.find(o => String(o.id) === String(sel.value));
          document.getElementById('rfq-cc-preview').innerHTML = preview(h);
        });
      },
      preConfirm: () => {
        const requestedCompanyId = document.getElementById('rfq-cc-company').value;
        const reason = document.getElementById('rfq-cc-reason').value;
        if (!reason || !reason.trim()) { Swal.showValidationMessage('Please enter the reason'); return false; }
        return { requestedCompanyId, reason: reason.trim() };
      },
      showCancelButton: true,
      confirmButtonText: 'Send for Admin Approval',
      confirmButtonColor: '#4f46e5'
    });
    if (!res.isConfirmed) return;
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/company-change-requests`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: mrCompanySource.orderId, orderSource: mrCompanySource.orderSource || 'ORDER', ...res.value })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || data.error || 'Failed to submit request');
      successToast('Company change request sent for Admin approval');
      if (onSent) onSent();
    } catch (err) {
      errorToast(err.message);
    }
  };
  const loadMaterialRequestCompany = async (mrId) => {
    if (!mrId) return;
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${API_BASE}/material-requests/${mrId}`, { headers: { 'Authorization': `Bearer ${token}` } });
      if (res.ok) applyMaterialRequestCompany(await res.json());
    } catch (err) {
      console.error('Error loading Material Request company:', err);
    }
  };

  const fetchRawRfqs = async () => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/rfqs`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });
      if (response.ok) {
        const data = await response.json();
        setRawRfqs(Array.isArray(data) ? data : []);
      }
    } catch (error) {
      console.error('Error fetching raw RFQs:', error);
    }
  };

  useEffect(() => {
    const path = location.pathname;

    if (path.endsWith('/quotations/request')) {
      if (!showCreateModal) {
        if (!location.state?.fromRFQ) {
          setFormData({
            vendorId: '',
            vendorIds: [],
            salesOrderId: '',
            rfq_id: null,
            validUntil: '',
            notes: '',
            items: [{ drawing_no: '', material_name: '', material_type: '', quantity: 0, uom: 'NOS', unit_rate: 0 }]
          });
        }
        setShowCreateModal(true);
      }
    } else if (path.endsWith('/quotations/record')) {
      if (!showCreateModal) {
        if (!location.state?.fromRFQ) {
          setRecordData({
            projectId: '',
            vendorId: '',
            quotationId: '',
            amount: 0,
            validUntil: '',
            items: [],
            notes: '',
            recordFile: null
          });
        }
        setShowCreateModal(true);
      }
    } else if (path.endsWith('/quotations/received')) {
      if (showCreateModal) {
        setShowCreateModal(false);
      }
      return;
    } else if (path.endsWith('/quotations')) {
      if (showCreateModal) {
        setShowCreateModal(false);
      }
    }
  }, [location.pathname]);

  useEffect(() => {
    const mrId = searchParams.get('mr');
    const rfqId = searchParams.get('rfq');

    if (mrId && materialRequests.length > 0) {
      handleSalesOrderChange({ target: { value: `MR-${mrId}` } });
      setSearchParams({});
      navigate(`${deptPrefix}/quotations/request`, { state: { fromRFQ: true }, replace: true });
    } else if (rfqId && rawRfqs.length > 0) {
      const rfq = rawRfqs.find(r => String(r.id) === String(rfqId));
      if (rfq) {
        openRFQSendModal(rfq);
      }
      setSearchParams({});
    }
  }, [searchParams, materialRequests, rawRfqs]);

  const fetchQuotations = async () => {
    try {
      setLoading(true);
      setQuotations([]); // Clear stale data
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/quotations`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (!response.ok) throw new Error('Failed to fetch quotations');
      const data = await response.json();
      setQuotations(Array.isArray(data) ? data : []);
    } catch (error) {
      console.error('Error fetching quotations:', error);
      setQuotations([]);
    } finally {
      setLoading(false);
    }
  };

  const fetchStats = async () => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/quotations/stats`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (response.ok) {
        const data = await response.json();
        setStats(data);
      }
    } catch (error) {
      console.error('Error fetching stats:', error);
    }
  };

  const fetchVendors = async () => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/vendors`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (response.ok) {
        const data = await response.json();
        setVendors(Array.isArray(data) ? data : []);
      }
    } catch (error) {
      console.error('Error fetching vendors:', error);
    }
  };

  const fetchSalesOrders = async () => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/sales-orders/incoming`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (response.ok) {
        const data = await response.json();
        setSalesOrders(Array.isArray(data) ? data : []);
      }
    } catch (error) {
      console.error('Error fetching sales orders:', error);
    }
  };

  const fetchMaterialRequests = async () => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/material-requests`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (response.ok) {
        const data = await response.json();
        // Filter to show relevant MRs for procurement (e.g., DRAFT, Approved )
        setMaterialRequests(Array.isArray(data) ? data : []);
      }
    } catch (error) {
      console.error('Error fetching material requests:', error);
    }
  };

  const handleAddItem = () => {
    setFormData({
      ...formData,
      items: [...formData.items, { drawing_no: '', description: '', material_name: '', material_type: '', quantity: 0, design_qty: 0, planned_qty: 0, uom: 'NOS', unit_rate: 0 }]
    });
  };

  const handleSalesOrderChange = async (e) => {
    const value = e.target.value;

    // A different MR / project selection starts without the previous MR's company lock
    setMrCompanySource(null);

    // Clear items if nothing selected
    if (!value) {
      setFormData(prev => ({
        ...prev,
        salesOrderId: '',
        items: [{ drawing_no: '', material_name: '', material_type: '', quantity: 0, design_qty: 0, planned_qty: 0, uom: 'NOS', unit_rate: 0 }]
      }));
      return;
    }

    const token = localStorage.getItem('authToken');

    // Case 1: Material Request Selection (Pre-fixed with MR-)
    if (value.startsWith('MR-')) {
      const mrId = value.split('MR-')[1];
      setFormData(prev => ({ ...prev, salesOrderId: value }));

      try {
        const response = await fetch(`${API_BASE}/material-requests/${mrId}`, {
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
          }
        });

        if (response.ok) {
          const mrData = await response.json();
          const mrItems = (mrData.items || [])
            .filter(item => {
              const type = (item.material_type || '').toUpperCase();
              const code = (item.item_code || item.drawing_no || '').toUpperCase().trim();
              return !['FG', 'FINISHED GOOD', 'SUB_ASSEMBLY', 'SUB ASSEMBLY'].includes(type) && !code.startsWith('ASSEMBLY');
            })
            .map(item => {
              const itemOp = String(item.operation || '').trim().toLowerCase();
              const hasLaser = itemOp.includes('laser') || Boolean(item.has_laser_cutting);
              return {
                drawing_no: item.item_code || '—',
                material_name: item.name || item.material_name || '',
                material_type: getCorrectMaterialType(item.item_code || item.drawing_no, item.material_type),
                design_qty: parseFloat(item.quantity) || parseFloat(item.design_qty) || 0, // Prefer requested quantity
                planned_qty: parseFloat(item.design_qty) || 0, // Keep actual design qty as planned_qty
                quantity: parseFloat(item.quantity) || parseFloat(item.design_qty) || 0,
                uom: item.uom || 'NOS',
                unit_rate: item.unit_rate || item.rate || 0,
                operation: item.operation || (hasLaser ? 'Laser Cutting' : ''),
                has_laser_cutting: hasLaser,
                laser_cutting: hasLaser ? 'With Material' : (item.laser_cutting || ''),
                length: item.length || 0,
                width: item.width || 0,
                thickness: item.thickness || 0,
                diameter: item.diameter || 0,
                outer_diameter: item.outer_diameter || 0,
                density: item.density || 0,
                weight_per_unit: item.weight_per_unit || 0,
                shape_type: item.shape_type || item.shape_name || item.shape || '',
                shape_name: item.shape_name || item.shape_type || item.shape || ''
              };
            });

          setFormData(prev => ({
            ...prev,
            items: mrItems.length > 0 ? mrItems : [{ drawing_no: '', description: '', material_name: '', material_type: '', quantity: 0, design_qty: 0, planned_qty: 0, uom: 'NOS', unit_rate: 0 }]
          }));
          applyMaterialRequestCompany(mrData);
        }
      } catch (error) {
        console.error('Error fetching material request details:', error);
      }
      return;
    }

    // Case 2: Project Selection (Existing Logic)
    const soId = value;
    const selectedSO = salesOrders.find(so => String(so.id) === String(soId));

    let targetDate = '';
    if (selectedSO && selectedSO.target_dispatch_date) {
      targetDate = new Date(selectedSO.target_dispatch_date).toISOString().split('T')[0];
    }

    setFormData(prev => ({
      ...prev,
      salesOrderId: soId,
      validUntil: targetDate || prev.validUntil
    }));

    try {
      const response = await fetch(`${API_BASE}/material-requirements/project/${soId}`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (response.ok) {
        const requirements = await response.json();
        const materialItems = requirements
          .filter(req => {
            const type = (req.material_type || '').toUpperCase();
            const code = (req.drawing_no || req.item_code || '').toUpperCase().trim();
            return !['FG', 'FINISHED GOOD', 'SUB_ASSEMBLY', 'SUB ASSEMBLY'].includes(type) && !code.startsWith('ASSEMBLY');
          })
          .map(req => {
            const shortage = parseFloat(req.shortage) || 0;
            const totalRequired = parseFloat(req.total_required) || 0;
            const finalQty = shortage > 0 ? shortage : totalRequired;

            return {
              drawing_no: req.drawing_no || '—',
              material_name: req.material_name || '',
              material_type: getCorrectMaterialType(req.drawing_no || req.item_code, req.material_type),
              design_qty: totalRequired, // Use engineering spec as "Design Qty"
              planned_qty: totalRequired, // Keep total required as reference
              quantity: finalQty,
              uom: req.uom || 'NOS',
              unit_rate: parseFloat(req.rate || req.unit_rate) || 0,
              has_laser_cutting: Boolean(req.has_laser_cutting),
              laser_cutting: req.laser_cutting || 'With Material'
            };
          });

        setFormData(prev => ({
          ...prev,
          items: materialItems.length > 0 ? materialItems : [{ drawing_no: '', description: '', material_name: '', material_type: '', quantity: 0, design_qty: 0, planned_qty: 0, uom: 'NOS', unit_rate: 0 }]
        }));
      }
    } catch (error) {
      console.error('Error fetching material requirements:', error);
    }
  };

  const getAvailableVendors = () => {
    if (formData.vendorIds && formData.vendorIds.length > 0) {
      return vendors.filter(v => formData.vendorIds.map(String).includes(String(v.id)));
    }
    return vendors;
  };

  useEffect(() => {
    const selectedIds = formData.vendorIds || [];
    if (selectedIds.length === 0) return;

    let changed = false;
    const updatedItems = (formData.items || []).map(item => {
      const currentItemVendors = item.vendorIds || [];
      let nextItemVendors = currentItemVendors.filter(vId => selectedIds.map(String).includes(String(vId)));

      if (nextItemVendors.length === 0 && selectedIds.length > 0) {
        nextItemVendors = [...selectedIds];
      } else if (selectedIds.length === 1 && (nextItemVendors.length !== 1 || String(nextItemVendors[0]) !== String(selectedIds[0]))) {
        nextItemVendors = [...selectedIds];
      }

      if (JSON.stringify(currentItemVendors.map(String).sort()) !== JSON.stringify(nextItemVendors.map(String).sort())) {
        changed = true;
        return { ...item, vendorIds: nextItemVendors };
      }
      return item;
    });

    if (changed) {
      setFormData(prev => ({ ...prev, items: updatedItems }));
    }
  }, [formData.vendorIds, formData.items]);

  const handleRemoveItem = (index) => {
    setFormData({
      ...formData,
      items: formData.items.filter((_, i) => i !== index)
    });
  };

  const handleItemChange = (index, field, value) => {
    const newItems = [...formData.items];
    newItems[index][field] = value;

    if (field === 'drawing_no' || field === 'item_code') {
      newItems[index].material_type = getCorrectMaterialType(value, newItems[index].material_type);
    }

    // Always sync quantity with design_qty if it's the one being changed
    if (field === 'design_qty') {
      newItems[index].quantity = value;
    }

    setFormData({ ...formData, items: newItems });
  };

  const handleRecordProjectChange = (projectId) => {
    setRecordData({
      ...recordData,
      projectId,
      vendorId: '',
      quotationId: '',
      items: [],
      amount: 0,
      notes: '',
      recordFile: null
    });
  };

  const handleRecordVendorChange = async (vendorId) => {
    // Find the quotation for this project/MR and vendor
    const quotation = quotations.find(q => {
      const isVendorMatch = String(q.vendor_id) === String(vendorId);
      const isStatusMatch = ['SENT', 'DRAFT'].includes(q.status);

      let isProjectMatch = false;
      if (recordData.projectId.startsWith('MR-')) {
        const mrId = recordData.projectId.split('MR-')[1];
        isProjectMatch = String(q.mr_id) === String(mrId);
      } else {
        isProjectMatch = String(q.sales_order_id) === String(recordData.projectId);
      }

      return isVendorMatch && isStatusMatch && isProjectMatch;
    });

    if (quotation) {
      try {
        const token = localStorage.getItem('authToken');
        const response = await fetch(`${API_BASE}/quotations/${quotation.id}`, {
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
          }
        });

        if (response.ok) {
          const detailedQuotation = await response.json();
          const filteredItems = (detailedQuotation.items || []).filter(item => {
            const type = (item.material_type || '').toUpperCase();
            const code = (item.item_code || item.drawing_no || '').toUpperCase().trim();
            return !['FG', 'FINISHED GOOD', 'SUB_ASSEMBLY', 'SUB ASSEMBLY'].includes(type) && !code.startsWith('ASSEMBLY');
          });

          const loadedGst = detailedQuotation.gst_percentage !== undefined && detailedQuotation.gst_percentage !== null
            ? parseFloat(detailedQuotation.gst_percentage)
            : 18;

          setRecordData({
            ...recordData,
            vendorId,
            quotationId: quotation.id,
            gstPercentage: loadedGst,
            items: filteredItems.map(item => ({
              ...item,
              required_weight: parseFloat(item.required_weight) || parseFloat(item.quantity) || 0,
              quantity: parseFloat(item.quantity) || parseFloat(item.required_weight) || 0,
              unit_rate: 0,
              amount: 0,
              material_type: getCorrectMaterialType(item.item_code || item.drawing_no, item.material_type)
            })),
            amount: 0,
            validUntil: detailedQuotation.valid_until ? new Date(detailedQuotation.valid_until).toISOString().split('T')[0] : '',
            notes: `Response to ${quotation.quote_number}`,
            received_pdf_path: detailedQuotation.received_pdf_path
          });
        }
      } catch (error) {
        console.error('Error fetching quotation details:', error);
      }
    } else {
      setRecordData({
        ...recordData,
        vendorId,
        quotationId: '',
        gstPercentage: 18,
        items: [],
        amount: 0,
        notes: ''
      });
    }
  };

  const handleRecordItemChange = (index, field, value) => {
    const newItems = [...recordData.items];
    newItems[index][field] = value;

    if (field === 'drawing_no' || field === 'item_code') {
      newItems[index].material_type = getCorrectMaterialType(value, newItems[index].material_type);
    }

    const getItemEffectiveQty = (item) => {
      const isLaserCutting = item.laser_cutting === "With Material" || item.laser_cutting === "Without Material" || item.laser_cutting === "WITH_MATERIAL" || item.laser_cutting === "WITHOUT_MATERIAL";
      if (isLaserCutting) {
        if (item.planned_qty !== null && item.planned_qty !== undefined && item.planned_qty !== '') return parseFloat(item.planned_qty) || 0;
        return parseFloat(item.design_qty) || 0;
      }
      if (item.required_weight !== null && item.required_weight !== undefined && item.required_weight !== '') return parseFloat(item.required_weight) || 0;
      if (item.quantity !== null && item.quantity !== undefined && item.quantity !== '') return parseFloat(item.quantity) || 0;
      return 0;
    };

    // Recalculate item amount
    if (field === 'quantity' || field === 'required_weight' || field === 'unit_rate' || field === 'design_qty' || field === 'planned_qty' || field === 'laser_cutting') {
      if (field === 'quantity' || field === 'required_weight') {
        newItems[index].quantity = value;
        newItems[index].required_weight = value;
      }
      const qty = getItemEffectiveQty(newItems[index]);
      const rate = parseFloat(newItems[index].unit_rate) || 0;
      newItems[index].amount = qty * rate;
    }

    // Recalculate total amount (subtotal)
    const totalAmount = newItems.reduce((sum, item) => {
      const qty = getItemEffectiveQty(item);
      const rate = parseFloat(item.unit_rate) || 0;
      return sum + (qty * rate);
    }, 0);

    setRecordData({
      ...recordData,
      items: newItems,
      amount: totalAmount
    });
  };

  const handleRecordFileChange = async (e) => {
    const selectedFiles = Array.from(e.target.files);
    if (selectedFiles.length === 0) return;

    setRecordFiles(prev => [...prev, ...selectedFiles]);
    const file = selectedFiles[0];

    // Auto-fetch rates from PDF
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('pdf', file);

      const response = await fetch(`${API_BASE}/quotations/parse-pdf`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`
        },
        body: formData
      });

      if (!response.ok) throw new Error('Failed to parse PDF');

      const parsedItems = await response.json();

      // Map parsed items to existing items in recordData
      const updatedItems = recordData.items.map(existingItem => {
        const existingDrawingNo = (existingItem.drawing_no || existingItem.item_code || '').toLowerCase().trim();
        const existingMaterialName = (existingItem.material_name || '').toLowerCase().trim();

        // Try to find a match by material name or drawing no
        const match = parsedItems.find(pi => {
          const piDrawingNo = (pi.drawing_no || '').toLowerCase().trim();
          const piMaterialName = (pi.material_name || '').toLowerCase().trim();

          // Match by Drawing No (Exact or one contains the other)
          const drawingMatch = piDrawingNo && existingDrawingNo && (
            piDrawingNo === existingDrawingNo ||
            piDrawingNo.includes(existingDrawingNo) ||
            existingDrawingNo.includes(piDrawingNo)
          );

          // Match by Material Name
          const materialMatch = piMaterialName && existingMaterialName && (
            piMaterialName.includes(existingMaterialName) ||
            existingMaterialName.includes(piMaterialName)
          );

          return drawingMatch || materialMatch;
        });

        if (match) {
          const newRate = parseFloat(match.unit_rate) || 0;
          const newQty = parseFloat(match.quantity) || parseFloat(existingItem.quantity) || 0;
          const newAmount = parseFloat(match.amount) || (newQty * newRate);

          return {
            ...existingItem,
            unit_rate: newRate,
            quantity: newQty,
            uom: match.unit || existingItem.uom || 'NOS',
            amount: newAmount
          };
        }
        return existingItem;
      });

      const totalAmount = updatedItems.reduce((sum, item) => {
        const qty = parseFloat(item.quantity) || parseFloat(item.design_qty) || 0;
        const rate = parseFloat(item.unit_rate) || 0;
        return sum + (qty * rate);
      }, 0);

      setRecordData(prev => ({
        ...prev,
        items: updatedItems,
        amount: totalAmount
      }));

      successToast('Rates auto-filled from PDF');
    } catch (error) {
      console.error('PDF parsing error:', error);
    }
  };

  const handleParseReceivedPDF = async () => {
    if (!recordData.quotationId) return;

    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/quotations/${recordData.quotationId}/parse-received-pdf`, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (!response.ok) throw new Error('Failed to parse saved PDF');

      const parsedItems = await response.json();

      const updatedItems = recordData.items.map(existingItem => {
        const existingDrawingNo = (existingItem.drawing_no || existingItem.item_code || '').toLowerCase().trim();
        const existingMaterialName = (existingItem.material_name || '').toLowerCase().trim();

        const match = parsedItems.find(pi => {
          const piDrawingNo = (pi.drawing_no || '').toLowerCase().trim();
          const piMaterialName = (pi.material_name || '').toLowerCase().trim();

          const drawingMatch = piDrawingNo && existingDrawingNo && (
            piDrawingNo === existingDrawingNo ||
            piDrawingNo.includes(existingDrawingNo) ||
            existingDrawingNo.includes(piDrawingNo)
          );

          const materialMatch = piMaterialName && existingMaterialName && (
            piMaterialName.includes(existingMaterialName) ||
            existingMaterialName.includes(piMaterialName)
          );

          return drawingMatch || materialMatch;
        });

        if (match) {
          const newRate = parseFloat(match.unit_rate) || 0;
          const newQty = parseFloat(match.quantity) || parseFloat(existingItem.quantity) || 0;
          const newAmount = parseFloat(match.amount) || (newQty * newRate);

          return {
            ...existingItem,
            unit_rate: newRate,
            quantity: newQty,
            uom: match.unit || existingItem.uom || 'NOS',
            amount: newAmount
          };
        }
        return existingItem;
      });

      const totalAmount = updatedItems.reduce((sum, item) => sum + (item.amount || 0), 0);

      setRecordData(prev => ({
        ...prev,
        items: updatedItems,
        amount: totalAmount
      }));
      successToast('Data auto-filled from saved PDF');
    } catch (error) {
      errorToast(error.message || 'Failed to parse saved PDF');
    }
  };

  const handleRecordAddEmptyItem = () => {
    setRecordData({
      ...recordData,
      items: [...recordData.items, { drawing_no: '', description: '', material_name: '', material_type: '', quantity: 0, design_qty: 0, planned_qty: 0, uom: 'NOS', unit_rate: 0 }]
    });
  };

  const handleRecordRemoveItem = (index) => {
    const newItems = recordData.items.filter((_, i) => i !== index);
    const totalAmount = newItems.reduce((sum, item) => {
      const qty = parseFloat(item.quantity) || parseFloat(item.design_qty) || 0;
      const rate = parseFloat(item.unit_rate) || 0;
      return sum + (qty * rate);
    }, 0);
    setRecordData({
      ...recordData,
      items: newItems,
      amount: totalAmount
    });
  };

  const handleCreateQuotation = async (e, forcedStatus = null) => {
    if (e) e.preventDefault();

    const headerVendorIds = formData.vendorIds || [];
    const itemVendorIds = [];
    (formData.items || []).forEach(item => {
      if (item.vendorIds) {
        item.vendorIds.forEach(vId => {
          if (vId && !itemVendorIds.includes(String(vId))) {
            itemVendorIds.push(String(vId));
          }
        });
      }
    });

    const allVendorIds = Array.from(new Set([...headerVendorIds.map(String), ...itemVendorIds]));

    if (allVendorIds.length === 0) {
      errorToast('At least one vendor is required');
      return;
    }

    try {
      const token = localStorage.getItem('authToken');
      setLoading(true);

      const rfqGroupId = `GRP-${Date.now()}`;

      // Creation sequentially to avoid DB deadlocks
      for (const vId of allVendorIds) {
        const vendorItems = (formData.items || []).filter(item => {
          const itemVendors = item.vendorIds || [];
          if (itemVendors.length > 0) {
            return itemVendors.map(String).includes(String(vId));
          }
          return headerVendorIds.map(String).includes(String(vId));
        });

        if (vendorItems.length === 0) continue;

        const payload = {
          ...formData,
          vendorId: parseInt(vId),
          validUntil: formData.validUntil || null,
          gst_percentage: formData.gstPercentage !== '' && formData.gstPercentage !== undefined ? parseFloat(formData.gstPercentage) : 18,
          status: forcedStatus || 'SENT',
          rfq_group_id: rfqGroupId,
          items: vendorItems
        };

        // Handle MR vs Sales Order
        if (formData.salesOrderId && String(formData.salesOrderId).startsWith('MR-')) {
          payload.mrId = parseInt(formData.salesOrderId.split('MR-')[1]);
          payload.salesOrderId = null;
        } else {
          payload.salesOrderId = formData.salesOrderId ? parseInt(formData.salesOrderId) : null;
          payload.mrId = null;
        }

        const response = await fetch(`${API_BASE}/quotations`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(payload)
        });

        if (!response.ok) {
          const err = await response.json();
          throw new Error(err.error || `Failed to create quotation for vendor ID ${vId}`);
        }
      }

      successToast(`Successfully created RFQs for ${allVendorIds.length} vendor(s)`);
      navigate(`${deptPrefix}/quotations`);
      setFormData({
        vendorId: '',
        vendorIds: [],
        salesOrderId: '',
        rfq_id: null,
        validUntil: '',
        notes: '',
        hostCompanyId: '',
        gstPercentage: 18,
        items: [{ drawing_no: '', material_name: '', material_type: '', quantity: 0, uom: 'NOS', unit_rate: 0 }]
      });

      // Refresh data
      fetchQuotations();
      fetchRawRfqs();
      fetchStats();
    } catch (error) {
      console.error('RFQ Creation Error:', error);
      errorToast(error.message || 'Failed to create quotations');
    } finally {
      setLoading(false);
    }
  };

  const handleRecordQuote = async (e) => {
    e.preventDefault();

    if (!recordData.quotationId) {
      errorToast('Select a project and vendor to identify the quotation');
      return;
    }
    // Recording a vendor quote needs a Unit Rate on every line
    const missingRates = missingRateLines(recordData.items);
    if (missingRates.length) {
      setRateCheckRecord(true);
      errorToast(`Enter Unit Rate for: ${missingRates.join(', ')}`);
      return;
    }
    const badDims = (recordData.items || []).find(i => i._dim_error);
    if (badDims) {
      errorToast(`${badDims.drawing_no || badDims.item_code || 'A line'}: ${badDims._dim_error}`);
      return;
    }

    try {
      const token = localStorage.getItem('authToken');

      // 1. Update text fields and items
      const response = await fetch(`${API_BASE}/quotations/${recordData.quotationId}`, {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          validUntil: recordData.validUntil || null,
          items: recordData.items,
          notes: recordData.notes,
          gst_percentage: recordData.gstPercentage !== undefined ? recordData.gstPercentage : 18,
          status: 'RECEIVED'
        })
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.message || errorData.error || 'Failed to record quote details');
      }
      const result = await response.json();
      const actualQuotationId = result.data?.id || recordData.quotationId;

      // 2. Upload files if present
      if (recordFiles.length > 0) {
        const fileFormData = new FormData();
        recordFiles.forEach(file => {
          fileFormData.append('pdf', file);
        });

        const uploadRes = await fetch(`${API_BASE}/quotations/${actualQuotationId}/upload-response`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${token}`
          },
          body: fileFormData
        });

        if (!uploadRes.ok) throw new Error('Failed to upload vendor PDFs');
      } else {
        // If no file, manually update status to RECEIVED (upload endpoint does this automatically if file present)
        await fetch(`${API_BASE}/quotations/${actualQuotationId}/status`, {
          method: 'PATCH',
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ status: 'RECEIVED' })
        });
      }

      successToast('Quote details recorded successfully');
      navigate(`${deptPrefix}/quotations`);
      setRecordData({ projectId: '', vendorId: '', quotationId: '', amount: 0, gstPercentage: 18, validUntil: '', items: [], notes: '', recordFile: null });
      setRecordFiles([]);
      fetchQuotations();
      fetchStats();
    } catch (error) {
      errorToast(error.message || 'Failed to record quote');
    }
  };

  const handleViewPDF = async (quotationId) => {
    // Synchronously open tab before async fetch to prevent popup blocker
    const printWindow = window.open('', '_blank');
    if (printWindow) {
      printWindow.document.write('<div style="font-family:sans-serif;padding:30px;text-align:center;color:#475569;"><h3>Generating RFQ PDF Document...</h3><p>Please wait a moment.</p></div>');
    }

    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/quotations/${quotationId}/pdf`, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (!response.ok) {
        if (printWindow) printWindow.close();
        throw new Error('Failed to fetch PDF');
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);

      if (printWindow && !printWindow.closed) {
        printWindow.location.href = url;
      } else {
        const link = document.createElement('a');
        link.href = url;
        link.target = '_blank';
        link.download = `RFQ_${quotationId}.pdf`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }
    } catch (error) {
      if (printWindow && !printWindow.closed) printWindow.close();
      errorToast('Could not view PDF');
      console.error(error);
    }
  };

  const handleDownloadPDF = async (quotationId, quoteNumber) => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/quotations/${quotationId}/pdf`, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (!response.ok) throw new Error('Failed to fetch PDF');

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `RFQ_${quoteNumber || quotationId}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
    } catch (error) {
      errorToast('Could not download PDF');
      console.error(error);
    }
  };

  const handleViewReceivedPDF = async (quotationId) => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/quotations/${quotationId}/received-pdf`, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (!response.ok) throw new Error('Failed to fetch received PDF');

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      window.open(url, '_blank');
    } catch (error) {
      errorToast('Could not view vendor PDF');
      console.error(error);
    }
  };

  const handleApproveQuoteClick = async (quotationId) => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/quotations/${quotationId}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (!response.ok) throw new Error('Failed to fetch quotation details');

      const qData = await response.json();
      setApprovalModalQuote(qData);
      setApprovalModalItems(qData.items || []);
      setShowApprovalModal(true);
    } catch (error) {
      errorToast(error.message || 'Could not load quotation details');
      console.error(error);
    }
  };

  const handleApprovalAction = async (quotationId, action) => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/quotations/${quotationId}/status`, {
        method: 'PATCH',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ status: action })
      });

      if (!response.ok) throw new Error(`Failed to update status to ${action}`);

      successToast(`Quote ${action === 'REVIEWED' ? 'approved' : 'rejected'} successfully`);
      setShowApprovalModal(false);
      fetchQuotations();
      fetchStats();
    } catch (error) {
      errorToast(error.message || 'Failed to update quote status');
    }
  };

  // Procurement: RECEIVED / REJECTED → PENDING_APPROVAL (Admin approves; no PO is created on approval)
  const handleSendForApproval = async (quotationId, isResubmit = false) => {
    const confirm = await Swal.fire({
      title: isResubmit ? 'Resubmit for Admin Approval?' : 'Send for Admin Approval?',
      text: 'The quotation will be locked until Admin approves or rejects it. Purchase Order creation is a separate step after approval.',
      icon: 'question',
      input: 'textarea',
      inputPlaceholder: 'Remarks for Admin (optional)',
      showCancelButton: true,
      confirmButtonText: isResubmit ? 'Resubmit' : 'Send for Approval',
      cancelButtonText: 'Cancel'
    });
    if (!confirm.isConfirmed) return;

    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/quotations/${quotationId}/submit-approval`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ remarks: confirm.value || null })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || data.error || 'Failed to send for approval');
      successToast(isResubmit ? 'Quotation resubmitted for Admin approval' : 'Quotation sent for Admin approval');
      setShowApprovalModal(false);
      fetchQuotations();
      fetchStats();
    } catch (error) {
      errorToast(error.message || 'Failed to send for approval');
    }
  };

  // Procurement: Admin-approved quotation (REVIEWED) → Purchase Order, via the existing PO creation service.
  // The backend locks the quotation, rejects non-approved quotes and blocks a second PO for the same quote.
  const [creatingPOFor, setCreatingPOFor] = useState(null);
  const handleCreatePOFromApproved = async (q) => {
    if (q.status !== 'REVIEWED' || q.linked_po_number) return;
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const money = (v) => `₹${(Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const token = localStorage.getItem('authToken');

    setCreatingPOFor(q.id);
    let detail;
    try {
      const response = await fetch(`${API_BASE}/quotations/${q.id}`, { headers: { 'Authorization': `Bearer ${token}` } });
      detail = await response.json().catch(() => null);
      if (!response.ok || !detail) throw new Error(detail?.message || 'Failed to load quotation');
    } catch (error) {
      setCreatingPOFor(null);
      errorToast(error.message || 'Failed to load quotation');
      return;
    }

    const allItems = Array.isArray(detail.items) ? detail.items : [];
    const awarded = allItems.filter(i => Number(i.is_selected) === 1);
    const rowsHtml = (awarded.length ? awarded : allItems).map((i, idx) => {
      const gst = (Number(i.cgst_percent) || 0) + (Number(i.sgst_percent) || 0);
      return `<tr>
        <td style="padding:4px 6px;border-top:1px solid #f1f5f9">${idx + 1}</td>
        <td style="padding:4px 6px;border-top:1px solid #f1f5f9">${esc(i.drawing_no || i.item_code || '—')}<div style="color:#64748b;font-size:10px">${esc(i.description || i.material_name || '')}</div></td>
        <td style="padding:4px 6px;border-top:1px solid #f1f5f9;text-align:right">${(Number(i.quantity) || 0).toFixed(3)} ${esc(i.unit || i.uom || '')}</td>
        <td style="padding:4px 6px;border-top:1px solid #f1f5f9;text-align:right">${money(i.unit_rate)}</td>
        <td style="padding:4px 6px;border-top:1px solid #f1f5f9;text-align:right">${gst}%</td>
        <td style="padding:4px 6px;border-top:1px solid #f1f5f9;text-align:right">${money(i.total_amount || i.amount)}</td>
      </tr>`;
    }).join('');

    const confirm = await Swal.fire({
      title: 'Approve & Create Purchase Order',
      width: 820,
      html: `<div style="text-align:left;font-size:12px">
        <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 16px;margin-bottom:10px">
          <div><span style="color:#64748b">Vendor:</span> <b>${esc(detail.vendor_name || q.vendor_name || '—')}</b></div>
          <div><span style="color:#64748b">Quotation No:</span> <b>${esc(detail.quote_number || q.quote_number)}</b></div>
          <div><span style="color:#64748b">RFQ / MR:</span> <b>${esc(detail.mr_number || q.mr_number || detail.rfq_group_id || '—')}</b></div>
          <div><span style="color:#64748b">Approval Ref:</span> <b style="color:#047857;font-family:monospace">${esc(detail.approval_code || q.approval_code || '—')}</b></div>
        </div>
        <div style="max-height:260px;overflow:auto;border:1px solid #e2e8f0;border-radius:6px">
          <table style="width:100%;border-collapse:collapse;font-size:11px">
            <thead><tr style="background:#f8fafc;color:#475569;text-align:left">
              <th style="padding:5px 6px">#</th><th style="padding:5px 6px">Item / Drawing</th>
              <th style="padding:5px 6px;text-align:right">Qty</th><th style="padding:5px 6px;text-align:right">Rate</th>
              <th style="padding:5px 6px;text-align:right">GST</th><th style="padding:5px 6px;text-align:right">Total</th>
            </tr></thead>
            <tbody>${rowsHtml || '<tr><td colspan="6" style="padding:8px;text-align:center;color:#94a3b8">No items</td></tr>'}</tbody>
          </table>
        </div>
        <div style="text-align:right;margin-top:8px">Grand Total: <b style="color:#4338ca;font-size:14px">${money(detail.grand_total)}</b></div>
        <div style="margin-top:8px;color:#64748b;font-size:11px">A Purchase Order will be created with these approved rates using the standard PO workflow. Only one PO can be created per approved quotation.</div>
      </div>`,
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Create Purchase Order',
      confirmButtonColor: '#059669',
      cancelButtonText: 'Cancel'
    });

    if (!confirm.isConfirmed) {
      setCreatingPOFor(null);
      return;
    }

    try {
      const response = await fetch(`${API_BASE}/purchase-orders`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ quotationId: q.id })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || data.error || 'Failed to create Purchase Order');
      const po = data.data || {};
      fetchQuotations();
      fetchStats();
      const done = await Swal.fire({
        icon: 'success',
        title: 'Purchase Order Created',
        html: `PO Number<br/><b style="font-size:18px;font-family:monospace">${esc(po.po_number || '')}</b>`,
        showCancelButton: true,
        confirmButtonText: 'View Purchase Order',
        cancelButtonText: 'Close'
      });
      if (done.isConfirmed && po.id) navigate(`${deptPrefix}/purchase-orders/view/${po.id}`);
    } catch (error) {
      errorToast(error.message || 'Failed to create Purchase Order');
      fetchQuotations();
    } finally {
      setCreatingPOFor(null);
    }
  };

  // Approval timeline (Submitted → Rejected → Resubmitted → Approved)
  const [approvalHistoryQuote, setApprovalHistoryQuote] = useState(null);
  const [approvalHistoryRows, setApprovalHistoryRows] = useState([]);
  const openApprovalHistory = async (q) => {
    setApprovalHistoryQuote(q);
    setApprovalHistoryRows([]);
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/quotations/${q.id}/approval-history`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await response.json().catch(() => []);
      if (!response.ok) throw new Error(data.message || 'Failed to load approval history');
      setApprovalHistoryRows(Array.isArray(data) ? data : []);
    } catch (error) {
      errorToast(error.message || 'Failed to load approval history');
    }
  };

  const handleBulkApproveCompared = async () => {
    const result = await Swal.fire({
      title: 'Send Awards for Admin Approval?',
      text: 'The selected vendor awards will be sent to Admin for approval. Purchase Orders are created separately after approval.',
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Award & Send for Approval',
      cancelButtonText: 'Cancel'
    });

    if (!result.isConfirmed) return;

    try {
      const token = localStorage.getItem('authToken');
      const quotationIds = compareData.map(q => q.id);

      const awards = Object.entries(selectedAwards).map(([itemCode, quotationId]) => ({
        itemCode,
        quotationId
      }));

      const response = await fetch(`${API_BASE}/quotations/compare/approve`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          quotationIds,
          awards
        })
      });

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.message || err.error || 'Failed to send awards for approval');
      }

      successToast('Awarded quotations sent for Admin approval');
      setShowCompareModal(false);
      fetchQuotations();
      fetchStats();
    } catch (error) {
      console.error('Bulk Approve Error:', error);
      errorToast(error.message || 'Failed to approve comparison');
    }
  };

  const handleDeleteQuotation = async (quotationId) => {
    const result = await Swal.fire({
      title: 'Delete Quotation?',
      text: 'This action cannot be undone',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Delete',
      cancelButtonText: 'Cancel'
    });

    if (!result.isConfirmed) return;

    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/quotations/${quotationId}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.message || errData.error || 'Failed to delete quotation');
      }

      successToast('Quotation deleted successfully');
      fetchQuotations();
      fetchStats();
    } catch (error) {
      errorToast(error.message || 'Failed to delete quotation');
    }
  };

  const handleDeleteRFQ = async (rfqId) => {
    const result = await Swal.fire({
      title: 'Delete RFQ Request?',
      text: 'This action cannot be undone',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Delete',
      cancelButtonText: 'Cancel'
    });

    if (!result.isConfirmed) return;

    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/rfqs/${rfqId}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.message || errData.error || 'Failed to delete RFQ');
      }

      successToast('RFQ deleted successfully');
      fetchRawRfqs();
      fetchQuotations();
      fetchStats();
    } catch (error) {
      errorToast(error.message || 'Failed to delete RFQ');
    }
  };

  const handleCompare = async () => {
    if (selectedQuotes.length < 2) {
      errorToast('Select at least 2 quotes to compare');
      return;
    }

    try {
      setLoading(true);
      const token = localStorage.getItem('authToken');
      const fetchDetails = selectedQuotes.map(id =>
        fetch(`${API_BASE}/quotations/${id}`, {
          headers: { 'Authorization': `Bearer ${token}` }
        }).then(res => res.json())
      );

      const detailedQuotes = await Promise.all(fetchDetails);
      setCompareData(detailedQuotes);
      setShowCompareModal(true);
    } catch (error) {
      console.error('Error fetching compare data:', error);
      errorToast('Failed to load comparison data');
    } finally {
      setLoading(false);
    }
  };

  const handleOpenMergeQuotes = () => {
    setShowMergeQuotesModal(true);
  };

  const openEmailModal = (quotation) => {
    const vendor = vendors.find(v => v.id === quotation.vendor_id);
    setSelectedQuotation(quotation);
    setEmailData({
      to: vendor?.email || '',
      subject: `Quotation Request - ${quotation.quote_number}`,
      message: `Dear ${vendor?.vendor_name},\n\nPlease find the attached quotation request.\n\nBest regards`,
      attachPDF: true
    });
    setShowEmailModal(true);
  };

  const openRecordModal = (q) => {
    const projectId = q.mr_id ? `MR-${q.mr_id}` : (q.sales_order_id ? String(q.sales_order_id) : '');

    // When recording response, start with zero rates
    const freshItems = (q.items || []).map(item => ({
      ...item,
      unit_rate: 0,
      amount: 0
    }));

    setRecordData({
      projectId: projectId,
      vendorId: String(q.vendor_id),
      quotationId: q.id,
      amount: 0,
      validUntil: q.valid_until ? new Date(q.valid_until).toISOString().split('T')[0] : '',
      items: freshItems,
      notes: q.notes || `Response to ${q.quote_number}`,
      recordFile: null
    });
    navigate(`${deptPrefix}/quotations/record`, { state: { fromRFQ: true } });
  };

  const handleSendEmail = async (e) => {
    e.preventDefault();

    if (!emailData.to) {
      errorToast('Recipient email is required');
      return;
    }

    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/quotations/${selectedQuotation.id}/send-email`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          to: emailData.to,
          subject: emailData.subject,
          message: emailData.message,
          attachPDF: emailData.attachPDF
        })
      });

      if (!response.ok) throw new Error('Failed to send email');

      await fetch(`${API_BASE}/quotations/${selectedQuotation.id}/status`, {
        method: 'PATCH',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ status: 'SENT' })
      });

      successToast('Email sent to vendor successfully');
      setShowEmailModal(false);
      setEmailData({ to: '', subject: '', message: '', attachPDF: true });
      fetchQuotations();
      fetchStats();
    } catch (error) {
      errorToast(error.message || 'Failed to send email');
    }
  };

  const openEditModal = (quotation) => {
    setSelectedQuotation(quotation);

    const paths = quotation.received_pdf_path
      ? quotation.received_pdf_path.split(',').map(p => p.trim()).filter(Boolean)
      : [];
    setEditAttachments(paths);
    setEditUploadFiles([]);

    // Map backend item fields to frontend BOM fields
    const mappedItems = (quotation.items || []).map(item => ({
      id: item.id, // line id: used only to load this line's saved description below
      drawing_no: item.drawing_no || item.item_code || '',
      item_code: item.item_code || '',
      material_name: item.material_name || '',
      material_type: getCorrectMaterialType(item.drawing_no || item.item_code, item.material_type),
      design_qty: item.design_qty || item.quantity || 0,
      planned_qty: item.planned_qty,
      required_weight: parseFloat(item.required_weight) || parseFloat(item.quantity) || 0,
      quantity: parseFloat(item.quantity) || parseFloat(item.required_weight) || 0,
      uom: item.unit || item.uom || 'NOS',
      unit_rate: item.unit_rate || 0,
      laser_cutting: item.laser_cutting || '',
      item_note: item.item_note || '',
      length: item.length || 0,
      width: item.width || 0,
      thickness: item.thickness || 0,
      diameter: item.diameter || 0,
      outer_diameter: item.outer_diameter || 0,
      density: item.density || 0,
      weight_per_unit: item.weight_per_unit || 0,
      shape_type: item.shape_type || item.shape_name || item.shape || '',
      shape_name: item.shape_name || item.shape_type || item.shape || ''
    }));

    const activeHost = hostCompanies.find(c => c.status === 'ACTIVE') || hostCompanies[0];
    const defaultHostId = quotation.host_company_id || (activeHost ? activeHost.id : '');

    setEditFormData({
      vendorId: quotation.vendor_id,
      status: quotation.status || 'SENT',
      validUntil: quotation.valid_until ? new Date(quotation.valid_until).toISOString().split('T')[0] : '',
      hostCompanyId: String(defaultHostId),
      gstPercentage: quotation.gst_percentage !== undefined && quotation.gst_percentage !== null ? parseFloat(quotation.gst_percentage) : 18,
      notes: quotation.notes || '',
      items: mappedItems.length > 0 ? mappedItems : [{ drawing_no: '', material_name: '', material_type: '', quantity: 0, design_qty: 0, uom: 'NOS', unit_rate: 0 }]
    });
    setShowEditModal(true);
    // Quotation for a Material Request with a Sales Order → company locked to that Sales Order's company
    loadEditCompanySource(quotation);
    // Each drawing's saved Description (item_note) straight from the saved quotation, so it always shows on edit
    loadEditItemNotes(quotation.id);
  };

  const loadEditItemNotes = async (quotationId) => {
    if (!quotationId) return;
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${API_BASE}/quotations/${quotationId}`, { headers: { 'Authorization': `Bearer ${token}` } });
      if (!res.ok) return;
      const detail = await res.json();
      const noteById = new Map((detail.items || []).map(i => [String(i.id), i.item_note || '']));
      setEditFormData(prev => ({
        ...prev,
        items: (prev.items || []).map(it => (
          it.id !== undefined && noteById.has(String(it.id)) && !it.item_note
            ? { ...it, item_note: noteById.get(String(it.id)) }
            : it
        ))
      }));
    } catch (e) {
      // keep the list values
    }
  };

  const handleEditQuotation = async (e) => {
    e.preventDefault();
    // A received vendor quotation needs a Unit Rate on every line
    if (String(editFormData.status || '').toUpperCase() === 'RECEIVED') {
      const missing = missingRateLines(editFormData.items);
      if (missing.length) {
        setRateCheckEdit(true);
        errorToast(`Enter Unit Rate for: ${missing.join(', ')}`);
        return;
      }
    }
    const badDims = (editFormData.items || []).find(i => i._dim_error);
    if (badDims) {
      errorToast(`${badDims.drawing_no || 'A line'}: ${badDims._dim_error}`);
      return;
    }

    try {
      const token = localStorage.getItem('authToken');
      setLoading(true);

      let finalPaths = [...editAttachments];

      // 1. Upload new attachments if selected inside edit modal
      if (editUploadFiles.length > 0) {
        const fileFormData = new FormData();
        editUploadFiles.forEach(file => {
          fileFormData.append('pdf', file);
        });
        fileFormData.append('existing_attachments', editAttachments.join(','));

        const uploadRes = await fetch(`${API_BASE}/quotations/${selectedQuotation.id}/upload-response`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${token}`
          },
          body: fileFormData
        });

        if (!uploadRes.ok) {
          const errData = await uploadRes.json().catch(() => ({}));
          throw new Error(errData.message || errData.error || 'Failed to upload new attachments');
        }

        const uploadResult = await uploadRes.json();
        finalPaths = uploadResult.paths || [];
      }

      // 2. Perform the PUT request to update quotation details and final attachments paths list
      const response = await fetch(`${API_BASE}/quotations/${selectedQuotation.id}`, {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          vendorId: parseInt(editFormData.vendorId),
          validUntil: editFormData.validUntil || null,
          hostCompanyId: editFormData.hostCompanyId ? parseInt(editFormData.hostCompanyId) : null,
          gst_percentage: editFormData.gstPercentage !== undefined ? editFormData.gstPercentage : 18,
          items: editFormData.items,
          notes: editFormData.notes !== undefined ? editFormData.notes : (selectedQuotation.notes || ''),
          received_pdf_path: finalPaths.join(','),
          status: editFormData.status || selectedQuotation.status
        })
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.message || errorData.error || 'Failed to update quotation');
      }

      successToast('Quotation updated successfully');
      setShowEditModal(false);
      fetchQuotations();
      fetchStats();
    } catch (error) {
      errorToast(error.message || 'Failed to update quotation');
    } finally {
      setLoading(false);
    }
  };

  const openUploadAttachmentsModal = (quotation) => {
    setSelectedQuotation(quotation);
    const paths = quotation.received_pdf_path
      ? quotation.received_pdf_path.split(',').map(p => p.trim()).filter(Boolean)
      : [];
    setExistingAttachments(paths);
    setUploadModalFiles([]);
    setShowUploadAttachmentsModal(true);
  };

  const handleUploadAttachmentsSave = async (e) => {
    e.preventDefault();
    if (!selectedQuotation) return;

    try {
      setUploadingAttachments(true);
      const token = localStorage.getItem('authToken');

      let finalPaths = [...existingAttachments];

      // 1. Upload new files if any, and merge them with remaining existing attachments
      if (uploadModalFiles.length > 0) {
        const fileFormData = new FormData();
        uploadModalFiles.forEach(file => {
          fileFormData.append('pdf', file);
        });
        fileFormData.append('existing_attachments', existingAttachments.join(','));

        const uploadRes = await fetch(`${API_BASE}/quotations/${selectedQuotation.id}/upload-response`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${token}`
          },
          body: fileFormData
        });

        if (!uploadRes.ok) {
          const errData = await uploadRes.json().catch(() => ({}));
          throw new Error(errData.message || errData.error || 'Failed to upload new files');
        }
      } else {
        // 2. If no new files, perform a single PUT request to update the remaining attachments
        const response = await fetch(`${API_BASE}/quotations/${selectedQuotation.id}`, {
          method: 'PUT',
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            vendorId: parseInt(selectedQuotation.vendor_id),
            validUntil: selectedQuotation.valid_until,
            hostCompanyId: selectedQuotation.host_company_id ? parseInt(selectedQuotation.host_company_id) : null,
            items: (selectedQuotation.items || []).map(item => ({
              drawing_no: item.drawing_no || item.item_code || '',
              material_name: item.material_name || '',
              material_type: getCorrectMaterialType(item.drawing_no || item.item_code, item.material_type),
              design_qty: item.design_qty || item.quantity || 0,
              quantity: item.quantity || 0,
              uom: item.unit || item.uom || 'NOS',
              unit_rate: item.unit_rate || 0,
              length: item.length || 0,
              width: item.width || 0,
              thickness: item.thickness || 0,
              diameter: item.diameter || 0,
              outer_diameter: item.outer_diameter || 0,
              density: item.density || 0,
              weight_per_unit: item.weight_per_unit || 0,
              shape_type: item.shape_type || item.shape_name || item.shape || '',
              shape_name: item.shape_name || item.shape_type || item.shape || '',
              item_note: item.item_note || '' // keep each drawing's description when only attachments change
            })),
            received_pdf_path: finalPaths.join(','),
            status: selectedQuotation.status
          })
        });

        if (!response.ok) {
          const errData = await response.json().catch(() => ({}));
          throw new Error(errData.message || errData.error || 'Failed to update quotation attachments');
        }
      }

      successToast('Attachments updated successfully');
      setShowUploadAttachmentsModal(false);
      fetchQuotations();
      fetchStats();
    } catch (error) {
      console.error(error);
      errorToast(error.message || 'Failed to save attachments');
    } finally {
      setUploadingAttachments(false);
    }
  };

  const handleRemoveExistingAttachment = (indexToRemove) => {
    setExistingAttachments(prev => prev.filter((_, idx) => idx !== indexToRemove));
  };

  const handleRemoveNewUploadFile = (indexToRemove) => {
    setUploadModalFiles(prev => prev.filter((_, idx) => idx !== indexToRemove));
  };

  const handleRemoveRecordFile = (indexToRemove) => {
    setRecordFiles(prev => prev.filter((_, idx) => idx !== indexToRemove));
  };

  // Opened from the Edit (pencil) button: same RFQ screen, titled "Edit Quotation"
  const [rfqEditMode, setRfqEditMode] = useState(false);
  const [rfqEditingRows, setRfqEditingRows] = useState([]); // RFQ lines unlocked with the per-line Edit action

  // ── Size editing on RFQ lines: same weight formula as Item Master (calculateWeight) ──
  const [materialsList, setMaterialsList] = useState([]);
  useEffect(() => {
    const token = localStorage.getItem('authToken');
    fetch(`${API_BASE}/materials`, { headers: { 'Authorization': `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : []))
      .then(d => setMaterialsList(Array.isArray(d) ? d : []))
      .catch(() => {});
  }, []);

  // Density (g/cm³): the line's own → Materials master (by material name) → Item Master (by item code)
  const resolveLineDensity = useCallback((item) => {
    const own = parseFloat(item.density) || 0;
    if (own > 0) return { density: own, source: 'line' };
    const lc = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const matDensity = (m) => (m && parseFloat(m.density) > 0 ? parseFloat(m.density) : 0);
    const name = lc(item.material_name);
    const grade = lc(item.material_grade);
    // 1. Materials master: same name / grade
    const mat = materialsList.find(m => lc(m.name) && (lc(m.name) === name || (grade && lc(m.name) === grade)));
    if (matDensity(mat)) return { density: matDensity(mat), source: `Materials: ${mat.name}` };
    // 2. Item Master rows of the same item code or material name: their linked material, else their own density
    const sameItem = stockItems.filter(s => (item.item_code && s.item_code === item.item_code) || (name && lc(s.material_name) === name));
    for (const s of sameItem) {
      const linked = s.material_id ? materialsList.find(m => String(m.id) === String(s.material_id)) : null;
      if (matDensity(linked)) return { density: matDensity(linked), source: `Materials: ${linked.name}` };
    }
    const sb = sameItem.find(s => parseFloat(s.density) > 0);
    if (sb) return { density: parseFloat(sb.density), source: 'Item Master' };
    // 3. Materials master name the material name starts with (e.g. "MS Bright" → MS) — longest match wins
    const prefix = materialsList
      .filter(m => lc(m.name) && name.startsWith(`${lc(m.name)} `) && matDensity(m))
      .sort((a, b) => lc(b.name).length - lc(a.name).length)[0];
    if (prefix) return { density: matDensity(prefix), source: `Materials: ${prefix.name}` };
    return { density: 0, source: '' };
  }, [materialsList, stockItems]);

  // Shape key from the line's size text (RB, PL, PIPE, FLG …), frozen when editing starts
  const linePrefixOf = (item) => item._dim_prefix || String(formatDimensions(item) || '').split(' ')[0] || '';

  // Weight per piece from the line's CURRENT sizes (for the Edit size strip; shows right away, before any change)
  const previewLineWeight = (it) => {
    const prefix = linePrefixOf(it);
    const shape = PREFIX_TO_CALC_SHAPE[prefix];
    const { density } = resolveLineDensity(it);
    if (!shape || !(density > 0)) return parseFloat(it.weight_per_unit) || 0;
    return calculateWeight({
      shape, density, length: it.length, width: it.width, thickness: it.thickness, diameter: it.diameter,
      outer_diameter: it.outer_diameter, threadPitch: prefix === 'TR' ? it.thickness : 0
    }) || 0;
  };

  const recalcLineWeight = (it, mode = 'rfq') => {
    const prefix = linePrefixOf(it);
    const shape = PREFIX_TO_CALC_SHAPE[prefix] || it.shape_type || it.shape_name || '';
    const dims = {
      shape, length: it.length, width: it.width, thickness: it.thickness, diameter: it.diameter,
      outer_diameter: it.outer_diameter, threadPitch: prefix === 'TR' ? it.thickness : 0
    };
    const check = validateShapeDimensions(dims);
    it._dim_error = check.isValid ? '' : check.error;
    if (!check.isValid) return it;
    const { density } = resolveLineDensity(it);
    if (!(density > 0) || !PREFIX_TO_CALC_SHAPE[prefix]) return it; // no density / no formula → Required stays manual
    const wpu = calculateWeight({ ...dims, density });
    if (!(wpu > 0)) return it;
    it.density = density;
    it.weight_per_unit = wpu;
    const nos = parseFloat(it.planned_qty) || 0;
    if (nos > 0) {
      const required = parseFloat((wpu * nos).toFixed(3));
      if (mode === 'record') {
        it.required_weight = required; // Record Vendor Quote: the "Required" column
      } else if (mode === 'edit') {
        it.required_weight = required; // Edit Quotation (received): "Quoted Qty"
        if (activeTab === 'sent') it.design_qty = required; // Edit Quotation (sent): "Required"
      } else {
        it.design_qty = required; // RFQ screen: the "Required" box
      }
      it.quantity = required;
    }
    return it;
  };

  // Edit Quotation (vendor quote): same per-line size edit; amounts/totals are computed from the lines on screen
  const [editDimRows, setEditDimRows] = useState([]);
  useEffect(() => { if (!showEditModal) { setEditDimRows([]); setRateCheckEdit(false); } }, [showEditModal]);
  const patchEditLineDim = (idx, field, value) => {
    setEditFormData(prev => {
      const items = [...(prev.items || [])];
      const before = items[idx];
      if (!before) return prev;
      items[idx] = recalcLineWeight({ ...before, _dim_prefix: linePrefixOf(before), [field]: value }, 'edit');
      return { ...prev, items };
    });
  };

  // Record Vendor Quote ✓: save this line's size to the quotation now (kept even if the screen is cancelled)
  const saveRecordLineSize = async (idx) => {
    const item = (recordData.items || [])[idx];
    if (!item) return;
    if (item._dim_error) { errorToast(`${item.drawing_no || 'Line'}: ${item._dim_error}`); return; }
    if (!item.id || !recordData.quotationId) { // manually added line: saved with Record Quotation
      setRecordEditingRows(prev => prev.filter(k => k !== idx));
      return;
    }
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${API_BASE}/quotations/${recordData.quotationId}/items/${item.id}/size`, {
        method: 'PUT',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          length: item.length, width: item.width, thickness: item.thickness, diameter: item.diameter,
          outer_diameter: item.outer_diameter, density: item.density, weight_per_unit: item.weight_per_unit,
          quantity: item.required_weight ?? item.quantity
        })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || body.error || 'Failed to save line size');
      setRecordEditingRows(prev => prev.filter(k => k !== idx));
      successToast(`${item.drawing_no || 'Line'} size saved (${formatDimensions(item)})`);
      fetchQuotations(); // so reopening the quotation shows the saved size
    } catch (error) {
      errorToast(error.message || 'Failed to save line size');
    }
  };

  // Record Vendor Quote: same per-line size edit; Required, line amount and the subtotal follow
  const [recordEditingRows, setRecordEditingRows] = useState([]);
  useEffect(() => { if (!showCreateModal) { setRecordEditingRows([]); setRateCheckRecord(false); } }, [showCreateModal]);
  const patchRecordLineDim = (idx, field, value) => {
    setRecordData(prev => {
      const items = [...(prev.items || [])];
      const before = items[idx];
      if (!before) return prev;
      const it = recalcLineWeight({ ...before, _dim_prefix: linePrefixOf(before), [field]: value }, 'record');
      const isLc = (x) => ['WITH MATERIAL', 'WITHOUT MATERIAL', 'WITH_MATERIAL', 'WITHOUT_MATERIAL'].includes(String(x.laser_cutting || '').toUpperCase());
      const effQty = (x) => isLc(x)
        ? (parseFloat(x.planned_qty !== null && x.planned_qty !== undefined && x.planned_qty !== '' ? x.planned_qty : x.design_qty) || 0)
        : (parseFloat(x.required_weight !== null && x.required_weight !== undefined && x.required_weight !== '' ? x.required_weight : x.quantity) || 0);
      it.amount = effQty(it) * (parseFloat(it.unit_rate) || 0);
      items[idx] = it;
      const amount = items.reduce((s, x) => s + effQty(x) * (parseFloat(x.unit_rate) || 0), 0);
      return { ...prev, items, amount };
    });
  };

  const patchRfqLineDim = (idx, field, value) => {
    setFormData(prev => {
      const items = [...(prev.items || [])];
      const before = items[idx];
      if (!before) return prev;
      const it = { ...before, _dim_prefix: linePrefixOf(before), [field]: value };
      items[idx] = recalcLineWeight(it);
      return { ...prev, items };
    });
  };
  useEffect(() => { if (!showCreateModal) { setRfqEditMode(false); setRfqEditingRows([]); } }, [showCreateModal]);

  const openRFQSendModal = (rfq, opts = {}) => {
    setRfqEditMode(!!opts.edit);
    setRfqEditingRows([]);
    // 1. Pre-fill formData with RFQ data
    const mrId = rfq.mr_id;
    const initialMap = {};
    const mrItems = (rfq.items || []).map(item => {
      const assignedIds = (item.assigned_vendors || []).map(v => String(v.vendor_id));
      if (assignedIds.length === 0 && item.vendor_id != null) {
        assignedIds.push(String(item.vendor_id));
      }
      initialMap[item.id] = assignedIds;
      return {
        id: item.id,
        vendor_id: item.vendor_id,
        assigned_vendors: item.assigned_vendors || [],
        drawing_no: item.drawing_no || item.item_code || '—',
        material_name: item.material_name || item.name || item.description || '',
        material_type: getCorrectMaterialType(item.drawing_no || item.item_code, item.material_type),
        quantity: parseFloat(item.quantity) || 0,
        design_qty: parseFloat(item.quantity) || 0,
        planned_qty: parseFloat(item.planned_qty) || 0,
        uom: item.uom || 'NOS',
        unit_rate: 0,
        operation: item.operation || null,
        has_laser_cutting: Boolean(String(item.operation || '').trim().toLowerCase().includes('laser') || item.has_laser_cutting || (item.laser_cutting && item.laser_cutting !== 'Select')),
        laser_cutting: (item.laser_cutting && item.laser_cutting !== 'Select')
          ? item.laser_cutting
          : (String(item.operation || '').trim().toLowerCase().includes('laser') || item.has_laser_cutting ? 'With Material' : ''),
        length: item.length || 0,
        width: item.width || 0,
        thickness: item.thickness || 0,
        diameter: item.diameter || 0,
        outer_diameter: item.outer_diameter || 0,
        density: item.density || 0,
        weight_per_unit: item.weight_per_unit || 0,
        shape_type: item.shape_type || item.shape_name || item.shape || '',
        shape_name: item.shape_name || item.shape_type || item.shape || ''
      };
    });

    setItemVendorMap(initialMap);

    setFormData({
      vendorId: '',
      vendorIds: [],
      salesOrderId: `MR-${mrId}`,
      rfq_id: rfq.id,
      validUntil: rfq.valid_until ? rfq.valid_until.split('T')[0] : '',
      notes: rfq.notes || `RFQ Ref: ${rfq.rfq_number}`,
      items: mrItems.length > 0 ? mrItems : [{ drawing_no: '', material_name: '', material_type: '', quantity: 0, design_qty: 0, planned_qty: 0, uom: 'NOS', unit_rate: 0 }],
      hostCompanyId: selectedHostId || ''
    });
    // Company of the MR's Sales Order (falls back to the current selection when the MR has no Sales Order)
    loadMaterialRequestCompany(mrId);

    // 2. Open create modal
    navigate(`${deptPrefix}/quotations/request`, { state: { fromRFQ: true } });
  };

  // Edit RFQ: save line changes (drawing / material / type / sizes / weight / Required) of lines not yet sent
  const handleUpdateRfq = async () => {
    if (!formData.rfq_id) return;
    const badDims = (formData.items || []).find(i => i._dim_error);
    if (badDims) {
      errorToast(`${badDims.drawing_no || 'A line'}: ${badDims._dim_error}`);
      return;
    }
    const unsent = (formData.items || []).filter(i => i.id && i.vendor_id == null && !(i.assigned_vendors || []).length);
    if (unsent.length === 0) {
      errorToast('All lines are already sent to vendors — edit the vendor quotation instead');
      return;
    }
    setLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${API_BASE}/rfqs/${formData.rfq_id}/items`, {
        method: 'PUT',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: unsent.map(i => ({
            id: i.id, drawing_no: i.drawing_no, material_name: i.material_name, material_type: i.material_type,
            quantity: i.quantity ?? i.design_qty, length: i.length, width: i.width, thickness: i.thickness,
            diameter: i.diameter, outer_diameter: i.outer_diameter, density: i.density, weight_per_unit: i.weight_per_unit
          }))
        })
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || err.message || 'Failed to update RFQ');
      }
      const result = await res.json();
      successToast(`RFQ updated (${result.data?.updated ?? unsent.length} line${(result.data?.updated ?? unsent.length) === 1 ? '' : 's'})`);
      setShowCreateModal(false);
      setItemVendorMap({});
      fetchRawRfqs();
      fetchQuotations();
      navigate(`${deptPrefix}/quotations`);
    } catch (error) {
      errorToast(error.message || 'Failed to update RFQ');
    } finally {
      setLoading(false);
    }
  };

  const handleAssignSendSave = async (quotationStatus = 'SENT') => {
    if (!formData.rfq_id) return;
    const badDims = (formData.items || []).find(i => i._dim_error);
    if (badDims) {
      errorToast(`${badDims.drawing_no || 'A line'}: ${badDims._dim_error}`);
      return;
    }
    setLoading(true);

    try {
      const token = localStorage.getItem('authToken');
      const rfqItems = formData.items || [];

      // Determine which items are newly assigned (have vendors now but didn't before)
      const newlyAssigned = rfqItems.filter(item => {
        const selectedVendorIds = itemVendorMap[item.id] || [];
        const alreadyAssignedIds = (item.assigned_vendors || []).map(v => String(v.vendor_id));
        if (alreadyAssignedIds.length === 0 && item.vendor_id != null) {
          alreadyAssignedIds.push(String(item.vendor_id));
        }

        const newVendors = selectedVendorIds.filter(vId => !alreadyAssignedIds.includes(String(vId)));
        item.newly_assigned_vendor_ids = newVendors;
        return newVendors.length > 0;
      });

      // Group newly assigned items by vendor to create quotations
      const vendorItemsMap = {};
      newlyAssigned.forEach(item => {
        (item.newly_assigned_vendor_ids || []).forEach(vId => {
          if (!vendorItemsMap[vId]) vendorItemsMap[vId] = [];
          vendorItemsMap[vId].push(item);
        });
      });

      const rfqGroupId = `GRP-${Date.now()}`;

      // Create quotations for each vendor's assigned items
      for (const [vId, items] of Object.entries(vendorItemsMap)) {
        const quotationItems = items.map(item => ({
          drawing_no: item.drawing_no || item.item_code || '—',
          item_code: item.item_code || item.drawing_no,
          material_name: item.material_name || item.description || '',
          material_type: item.material_type || 'RAW_MATERIAL',
          quantity: parseFloat(item.quantity) || 0,
          design_qty: parseFloat(item.quantity) || 0,
          planned_qty: parseFloat(item.planned_qty) || 0,
          uom: item.uom || 'NOS',
          unit_rate: 0,
          laser_cutting: item.laser_cutting || null,
          length: item.length || 0,
          width: item.width || 0,
          thickness: item.thickness || 0,
          diameter: item.diameter || 0,
          outer_diameter: item.outer_diameter || 0,
          density: item.density || 0,
          weight_per_unit: item.weight_per_unit || 0,
          shape_type: item.shape_type || item.shape_name || item.shape || '',
          shape_name: item.shape_name || item.shape_type || item.shape || ''
        }));

        const payload = {
          vendorId: parseInt(vId),
          mrId: formData.salesOrderId ? parseInt(formData.salesOrderId.replace('MR-', '')) : null,
          salesOrderId: null,
          rfq_id: formData.rfq_id,
          rfq_group_id: rfqGroupId,
          validUntil: formData.validUntil || null,
          notes: formData.notes || `RFQ Ref`,
          hostCompanyId: formData.hostCompanyId || null,
          status: quotationStatus,
          items: quotationItems
        };

        const res = await fetch(`${API_BASE}/quotations`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });

        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || `Failed to create quotation for vendor ID ${vId}`);
        }
      }

      // Persist per-item vendor assignments in the RFQ
      const assignRes = await fetch(`${API_BASE}/rfqs/${formData.rfq_id}/assign-vendors`, {
        method: 'PUT',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemVendorMap, targetStatus: quotationStatus })
      });

      if (!assignRes.ok) throw new Error('Failed to save vendor assignments');
      const assignData = await assignRes.json();
      const { assigned_items, total_items } = assignData.data || {};

      const assignedCount = newlyAssigned.length + rfqItems.filter(i => i.vendor_id != null).length;
      if (assignedCount >= rfqItems.length) {
        successToast(`All ${total_items} items assigned! Quotations created successfully.`);
      } else {
        successToast(`${assigned_items} of ${total_items} items assigned. Remaining items still pending.`);
      }

      setShowCreateModal(false);
      setFormData({
        vendorId: '',
        vendorIds: [],
        salesOrderId: '',
        rfq_id: null,
        validUntil: '',
        notes: '',
        items: [{ drawing_no: '', material_name: '', material_type: '', quantity: 0, uom: 'NOS', unit_rate: 0 }]
      });
      setItemVendorMap({});
      navigate(`${deptPrefix}/quotations`);
      fetchQuotations();
      fetchRawRfqs();
      fetchStats();
    } catch (error) {
      console.error('Assign & Send error:', error);
      errorToast(error.message || 'Failed to save assignments');
    } finally {
      setLoading(false);
    }
  };

  // Company filter (Company Master): company of the quotation's / RFQ's Sales Order, else its own billing company
  const quoteCompanyFilter = useCompanyFilter();
  const quoteCompanyOf = useCallback((q) => (
    q.isRFQOnly
      ? quoteCompanyFilter.companyOf({ mr: q.mr_id, fallback: q.host_company_id })
      : quoteCompanyFilter.companyOf({ quotation: q.id, mr: q.mr_id, fallback: q.host_company_id })
  ), [quoteCompanyFilter]);

  const tabQuotations = useMemo(() => {
    let combined = [...quotations];

    // In 'sent' tab, also show RFQs that don't have linked quotations yet, or have partial assignments
    if (activeTab === 'sent') {
      const rfqsNeedingAction = rawRfqs.filter(r => {
        if (r.status === 'MERGED') return false; // Hide source RFQs that were merged into another
        const hasAllQuotes = (r.total_items || 0) > 0 && (r.pending_items || 0) === 0 && (r.quotations || []).length > 0;
        return !hasAllQuotes;
      });
      const rfqPlaceholders = rfqsNeedingAction.map(r => ({
        ...r,
        isRFQOnly: true,
        quote_number: r.rfq_number,
        status: r.status === 'DRAFT' ? 'RFQ_REQUESTED' : r.status,
        vendor_id: null,
        grand_total: 0
      }));
      combined = [...combined, ...rfqPlaceholders];
    }

    // Count how many vendors per RFQ group or source RFQ
    const groupCounts = {};
    const rfqCounts = {};
    quotations.forEach(q => {
      if (q.rfq_group_id) groupCounts[q.rfq_group_id] = (groupCounts[q.rfq_group_id] || 0) + 1;
      if (q.rfq_id) rfqCounts[q.rfq_id] = (rfqCounts[q.rfq_id] || 0) + 1;
    });

    const mapped = combined.filter(q => {
      // Hide source quotations that have been merged
      if (q.status === 'MERGED') return false;

      const isTabMatch = activeTab === 'sent'
        ? ['DRAFT', 'SENT', 'EMAIL_RECEIVED', 'PENDING', 'RFQ_REQUESTED', 'PENDING_ITEMS'].includes(q.status)
        : ['RECEIVED', 'PENDING_APPROVAL', 'REVIEWED', 'REJECTED'].includes(q.status);
      const matchesStatus = filterStatus === 'All Quotations' || q.status === filterStatus;
      return isTabMatch && matchesStatus;
    }).map(q => {
      // Logic for single vendor label
      let isSingle = false;
      if (q.isRFQOnly) {
        isSingle = false; // Don't show for unassigned ones yet
      } else if (q.rfq_group_id) {
        isSingle = groupCounts[q.rfq_group_id] === 1;
      } else if (q.rfq_id) {
        isSingle = rfqCounts[q.rfq_id] === 1;
      } else {
        isSingle = true; // Isolated quotation record
      }
      return {
        ...q,
        is_single_vendor: isSingle,
        uniqueKey: `${q.isRFQOnly ? 'rfq' : 'quote'}_${q.id}_${q.status}_${q.vendor_id || 'none'}_${q.version || '1'}`
      };
    });

    // Ensure strictly unique items by uniqueKey to prevent DataTable rendering issues
    const seenKeys = new Set();
    return mapped.filter(item => {
      if (seenKeys.has(item.uniqueKey)) return false;
      seenKeys.add(item.uniqueKey);
      return true;
    });
  }, [quotations, rawRfqs, activeTab, filterStatus]);

  const displayQuotations = useMemo(
    () => tabQuotations.filter(q => quoteCompanyFilter.matches(quoteCompanyOf(q))),
    [tabQuotations, quoteCompanyFilter, quoteCompanyOf]
  );

  const getVendorName = useCallback((vendorId, row = null) => {
    if (row && row.vendor_name) return row.vendor_name;
    if (row && row.company_name) return row.company_name;
    if (!vendorId) return 'Unassigned';
    const found = vendors.find(v => String(v.id) === String(vendorId));
    return found ? found.vendor_name : (vendorId ? `Vendor #${vendorId}` : 'Unassigned');
  }, [vendors]);

  const columns = useMemo(() => {
    const baseCols = [
      {
        key: 'company_name',
        label: 'Client Name',
        sortable: true,
        render: (val, q) => {
          if (!q.isRFQOnly && q.is_merged === 1) {
            return (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-bold bg-purple-100 text-purple-800 border border-purple-200 shadow-xs">
                <GitMerge className="w-3.5 h-3.5 text-purple-600" />
                MERGED PO
              </span>
            );
          }
          const client = (q.company_name && q.company_name !== '-' && q.company_name !== '—') 
            ? q.company_name 
            : (q.client_name || q.customer_name || '—');
          if (client === 'Multiple Clients') {
            return (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 shadow-sm">
                <Users className="w-3 h-3 text-indigo-600" />
                Multiple Clients
              </span>
            );
          }
          return <span className="font-bold text-slate-900 text-xs">{client}</span>;
        }
      },
      {
        key: 'project_name',
        label: 'Project Name',
        sortable: true,
        render: (val, q) => {
          if (!q.isRFQOnly && q.is_merged === 1) {
            const itemProjects = new Set((q.items || []).map(i => i.project_name).filter(Boolean));
            const hasMultipleProjects = itemProjects.size > 1 || q.project_name === 'Multiple Projects';
            const displayProject = hasMultipleProjects ? 'Multiple Projects' : (q.project_name || Array.from(itemProjects)[0] || 'Multiple Projects');
            return (
              <div className="flex flex-col">
                <span className="text-slate-800 text-xs font-bold">
                  {displayProject}
                </span>
                {itemProjects.size > 1 && (
                  <span className="text-[10px] text-slate-400 italic">
                    {itemProjects.size} Projects
                  </span>
                )}
              </div>
            );
          }
          return <span className="text-slate-600 text-xs font-medium italic">{q.project_name || 'General Project'}</span>;
        }
      },
      {
        key: 'quote_number',
        label: 'Quote No.',
        sortable: true,
        render: (val, q) => (
          <div className=" text-slate-900">
            <div className="text-sm flex items-center gap-2">
              <span className="font-semibold">{val}</span>
              {q.version && (
                <span className="px-1.5 py-0.5 bg-indigo-50 text-indigo-600 border border-indigo-100 rounded text-xs">
                  V{q.version}
                </span>
              )}
              {q.isRFQOnly && q.is_merged === 1 && (
                <span className="px-1.5 py-0.5 bg-purple-100 text-purple-700 border border-purple-200 rounded text-[10px] font-bold uppercase flex items-center gap-1">
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                  Merged RFQ
                </span>
              )}
              {!q.isRFQOnly && q.is_merged === 1 && (
                <span className="px-1.5 py-0.5 bg-purple-100 text-purple-700 border border-purple-200 rounded text-[10px] font-bold uppercase flex items-center gap-1 shadow-sm">
                  <GitMerge className="w-3 h-3 text-purple-600" />
                  MERGED QUOTE
                </span>
              )}
              {q.isRFQOnly && q.status === 'PENDING_ITEMS' && !q.is_merged && (
                <span className="px-1.5 py-0.5 bg-yellow-50 text-yellow-600 border border-yellow-100 rounded text-xs">
                  {q.assigned_items} of {q.total_items} Assigned
                </span>
              )}
              {q.isRFQOnly && q.status !== 'PENDING_ITEMS' && !q.is_merged && (
                <span className="px-1.5 py-0.5 bg-amber-50 text-amber-600 border border-amber-100 rounded text-xs">
                  No Vendor Assigned
                </span>
              )}
            </div>
            {(q.sales_order_id || q.mr_number) && (
              <div className="text-xs text-slate-500 mt-1 flex items-center gap-1">
                <span className="px-1.5 py-0.5 bg-slate-100 rounded ">{q.mr_number || `SO-${q.sales_order_id}`}</span>
              </div>
            )}
          </div>
        )
      },
      {
        key: 'drawing_no',
        label: 'Drawing',
        sortable: true,
        render: (val, q) => {
          if (!q.isRFQOnly && q.is_merged === 1) {
            const distinctDrawings = new Set((q.items || []).map(i => i.drawing_no || i.item_code).filter(Boolean));
            const totalItems = (q.items && q.items.length) || q.total_items || 0;
            const isMultiple = distinctDrawings.size > 1 || !q.drawing_no || q.drawing_no === 'Multiple Drawings';
            return (
              <div className="flex flex-col">
                <span className="text-xs font-bold text-slate-900 leading-[16px]">
                  {isMultiple ? 'Multiple Drawings' : (Array.from(distinctDrawings)[0] || q.drawing_no || 'Multiple Drawings')}
                </span>
                <span className="text-[11px] font-medium text-purple-600 leading-[14px] mt-0.5">
                  {totalItems} Item{totalItems !== 1 ? 's' : ''}
                </span>
              </div>
            );
          }
          return (
            <div className="flex flex-col">
              <span className="text-xs font-semibold text-[#111827] leading-[16px]">
                {q.drawing_no || '—'}
              </span>
              {q.finished_good && (
                <span className="text-[10px] text-[#6B7280] leading-[14px] mt-0.5">
                  {q.finished_good}
                </span>
              )}
            </div>
          );
        }
      },
      {
        key: 'vendor_id',
        label: 'Vendor',
        sortable: true,
        render: (val, q) => (
          <div className="flex flex-col">
            {q.isRFQOnly && q.is_merged === 1 ? (
              <>
                <span className="text-purple-700 font-semibold text-sm">
                  {(() => {
                    // Look up vendor name from items[0].vendor_id since merged RFQ has no quotation yet
                    const vendorId = q.items?.[0]?.vendor_id;
                    if (vendorId) {
                      const found = vendors.find(v => String(v.id) === String(vendorId));
                      return found ? found.vendor_name : `Vendor #${vendorId}`;
                    }
                    return 'Vendor Assigned';
                  })()}
                </span>
                <span className="text-xs text-purple-400 italic mt-0.5">{q.total_items} item{q.total_items !== 1 ? 's' : ''} consolidated</span>
              </>
            ) : !q.isRFQOnly && q.is_merged === 1 ? (
              <>
                <span className="text-slate-900 font-semibold">{val ? getVendorName(val, q) : 'Unassigned'}</span>
                <span className="text-[11px] text-purple-600 font-medium mt-0.5">[Merged Vendor]</span>
                {val && <span className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-1 opacity-70">Vendor ID: #{val}</span>}
              </>
            ) : q.isRFQOnly && q.status === 'PENDING_ITEMS' ? (
              <>
                <span className="text-yellow-600 font-medium text-sm">
                  {q.assigned_items} of {q.total_items} Items Assigned
                </span>
                <span className="text-xs text-amber-500 italic mt-0.5">
                  {q.pending_items} Item{q.pending_items !== 1 ? 's' : ''} Pending Vendor Assignment
                </span>
              </>
            ) : q.isRFQOnly ? (
              <>
                <span className="text-slate-500">Unassigned</span>
                <span className="text-xs text-amber-500 italic mt-1">Select vendor below</span>
              </>
            ) : (
              <>
                <span className="text-slate-900 font-semibold text-xs">{val ? getVendorName(val, q) : 'Unassigned'}</span>
                {val && q.is_single_vendor && <span className="text-[10px] text-slate-400 mt-0.5">Single Vendor</span>}
                {val && <span className="text-[10px] text-slate-400 flex items-center gap-1">Vendor ID #{val}</span>}
              </>
            )}
          </div>
        )
      },
      {
        key: activeTab === 'sent' ? 'valid_until' : 'grand_total',
        label: activeTab === 'sent' ? 'Valid Until' : 'Total Amount',
        sortable: true,
        render: (val, _) => activeTab === 'sent' ? (
          <div className="flex flex-col gap-1">
            <span className=" text-slate-700">{formatDate(val)}</span>
            {val && daysValid(val) > 0 && (
              <span className="text-xs  p-1  rounded  bg-emerald-50 text-emerald-600 border border-emerald-100 w-fit">
                {daysValid(val)} days left
              </span>
            )}
            {val && daysValid(val) <= 0 && (
              <span className="text-xs  p-1  rounded  bg-rose-50 text-rose-600 border border-rose-100 w-fit">
                Expired
              </span>
            )}
          </div>
        ) : (
          <div className=" text-indigo-600 text-sm">{formatCurrency(val)}</div>
        )
      },
      {
        key: 'status',
        label: 'Status',
        sortable: true,
        render: (val, q) => (
          <div className="flex flex-col gap-1 items-start">
            {q.isRFQOnly && q.is_merged === 1 ? (
              <span className="inline-flex items-center gap-1 whitespace-nowrap px-2.5 py-0.5 rounded-full text-[11px] border bg-purple-100 text-purple-700 border-purple-200 font-bold">
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                MERGED RFQ
              </span>
            ) : !q.isRFQOnly && q.is_merged === 1 ? (
              <div className="flex flex-col gap-1 items-start">
                <span className={`inline-flex items-center whitespace-nowrap px-2.5 py-0.5 rounded-full text-[11px] font-semibold border border-transparent ${rfqStatusColors[val]?.badge || 'bg-emerald-100 text-emerald-700 border-emerald-200'}`}>
                  {rfqStatusColors[val]?.label?.toUpperCase() || val}
                </span>
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] border bg-purple-50 text-purple-700 border-purple-200 font-bold">
                  <GitMerge className="w-2.5 h-2.5" />
                  MERGED
                </span>
              </div>
            ) : (
              <span className={`inline-flex items-center whitespace-nowrap px-2.5 py-0.5 rounded-full text-[11px] font-semibold border border-transparent ${rfqStatusColors[val]?.badge || 'bg-slate-100 text-slate-600 border-slate-200'}`}>
                {val === 'REJECTED' ? rfqStatusColors[val]?.label : (rfqStatusColors[val]?.label?.toUpperCase() || val)}
              </span>
            )}
            {/* Admin approval details */}
            {!q.isRFQOnly && val === 'REVIEWED' && q.approval_code && (
              <div className="flex flex-col gap-0.5 mt-0.5">
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200" title="Approval Reference Code">
                  <CheckCircle2 className="w-3 h-3" /> {q.approval_code}
                </span>
                <span className="text-[10px] text-slate-500">
                  By {q.approved_by_name || '—'}{q.approved_at ? ` · ${formatDate(q.approved_at)}` : ''}
                </span>
              </div>
            )}
            {!q.isRFQOnly && val === 'PENDING_APPROVAL' && (
              <span className="text-[10px] text-amber-600 italic">Awaiting Admin approval</span>
            )}
            {!q.isRFQOnly && val === 'REJECTED' && q.approval_remarks && (
              <span className="text-[10px] text-rose-600 max-w-[180px] truncate" title={q.approval_remarks}>Reason: {q.approval_remarks}</span>
            )}
          </div>
        )
      },
      {
        key: 'actions',
        label: 'Actions',
        className: 'text-right',
        render: (_, q) => (
          <div className="flex justify-end items-center gap-0.5">
            {!q.isRFQOnly && q.status !== 'REJECTED' && (
              <>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    navigate(`${deptPrefix}/quotations/view/${q.id}`, { state: { autoPrint: true } });
                  }}
                  className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded transition-all border border-transparent hover:border-indigo-100"
                  title="Print RFQ"
                >
                  <Printer className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDownloadPDF(q.id, q.quote_number);
                  }}
                  className="p-1.5 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded transition-all border border-transparent hover:border-emerald-100"
                  title="Download PDF"
                >
                  <Download className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            {q.isRFQOnly && !q.is_merged && (
              <button
                onClick={(e) => { e.stopPropagation(); openRFQSendModal(q); }}
                className="flex items-center gap-1.5 px-2 py-1 bg-amber-50 text-amber-600 border border-amber-100 rounded text-xs    hover:bg-amber-100 transition-all"
                title="Assign Vendor & Send"
              >
                <Mail className="w-3.5 h-3.5" />
                Assign & Send
              </button>
            )}
            {q.isRFQOnly && q.is_merged === 1 && (
              <button
                onClick={(e) => { e.stopPropagation(); openRFQSendModal(q); }}
                className="flex items-center gap-1.5 px-2 py-1 bg-purple-50 text-purple-600 border border-purple-100 rounded text-xs hover:bg-purple-100 transition-all"
                title="Send Merged RFQ to Vendor"
              >
                <Mail className="w-3.5 h-3.5" />
                Send to Vendor
              </button>
            )}

            {activeTab === 'sent' && (
              <>
                {['DRAFT', 'SENT', 'EMAIL_RECEIVED'].includes(q.status) && (
                  <button
                    onClick={(e) => { e.stopPropagation(); openEmailModal(q); }}
                    className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded  transition-all border border-transparent hover:border-blue-100"
                    title={q.status === 'SENT' ? 'Resend RFQ' : 'Send RFQ'}
                  >
                    <Mail className="w-3.5 h-3.5" />
                  </button>
                )}
                {['SENT', 'EMAIL_RECEIVED'].includes(q.status) && (
                  <button
                    onClick={(e) => { e.stopPropagation(); openRecordModal(q); }}
                    className="p-1.5 text-slate-400 hover:text-cyan-600 hover:bg-cyan-50 rounded  transition-all border border-transparent hover:border-cyan-100"
                    title="Record Vendor Response"
                  >
                    <FilePlus className="w-3.5 h-3.5" />
                  </button>
                )}
                {q.status !== 'RECEIVED' && (
                  <button
                    // An RFQ row without vendor quotations yet opens the same Create Quote Request (RFQ) screen as
                    // "Assign & Send" (drawing, project card, vendor per line); real vendor quotations keep Edit Quotation.
                    onClick={(e) => { e.stopPropagation(); if (q.isRFQOnly) { openRFQSendModal(q, { edit: true }); } else { openEditModal(q); } }}
                    className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded  transition-all border border-transparent hover:border-amber-100"
                    title="Edit RFQ"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                )}
              </>
            )}
            {activeTab === 'received' && (
              <>
                {q.status === 'RECEIVED' && (
                  <button
                    onClick={(e) => { e.stopPropagation(); handleApproveQuoteClick(q.id); }}
                    className="flex items-center gap-1 px-1.5 py-1 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded text-[11px] font-medium whitespace-nowrap transition-all border border-emerald-100"
                    title="Review quote and send for Admin approval"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Send for Approval
                  </button>
                )}
                {q.status === 'REJECTED' && !q.isRFQOnly && (
                  <button
                    onClick={(e) => { e.stopPropagation(); handleSendForApproval(q.id, true); }}
                    className="flex items-center gap-1 px-1.5 py-1 text-amber-700 bg-amber-50 hover:bg-amber-100 rounded text-[11px] font-medium whitespace-nowrap transition-all border border-amber-100"
                    title="Resubmit for Admin approval"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Resubmit
                  </button>
                )}
                {!q.isRFQOnly && ['PENDING_APPROVAL', 'REVIEWED', 'REJECTED'].includes(q.status) && (
                  <button
                    onClick={(e) => { e.stopPropagation(); openApprovalHistory(q); }}
                    className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded transition-all border border-transparent hover:border-indigo-100"
                    title="Approval History"
                  >
                    <History className="w-3.5 h-3.5" />
                  </button>
                )}
                {!['REJECTED', 'PENDING_APPROVAL'].includes(q.status) && (
                  <>
                    <button
                      onClick={(e) => { e.stopPropagation(); openUploadAttachmentsModal(q); }}
                      className="p-1.5 text-slate-400 hover:text-cyan-600 hover:bg-cyan-50 rounded transition-all border border-transparent hover:border-cyan-100"
                      title="Upload Attachments"
                    >
                      <Upload className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={(e) => { e.stopPropagation(); openEditModal(q); }}
                      className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded  transition-all border border-transparent hover:border-amber-100"
                      title="Edit Recorded Quote"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
              </>
            )}
            <button
              onClick={(e) => {
                e.stopPropagation();
                if (q.isRFQOnly) {
                  handleDeleteRFQ(q.id);
                } else {
                  handleDeleteQuotation(q.id);
                }
              }}
              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded  transition-all border border-transparent hover:border-rose-100"
              title="Delete"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
            {activeTab === 'received' && (
              <>
                {!q.isRFQOnly && q.status === 'REVIEWED' && (
                  q.linked_po_number ? (
                    <button
                      onClick={(e) => { e.stopPropagation(); if (q.linked_po_id) navigate(`${deptPrefix}/purchase-orders/view/${q.linked_po_id}`); }}
                      className="self-center flex items-center gap-1 px-1.5 py-0.5 text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded text-[10px] font-semibold whitespace-nowrap transition-all border border-indigo-100"
                      title={`View Purchase Order ${q.linked_po_number}`}
                    >
                      <FileCheck2 className="w-3 h-3" /> PO
                    </button>
                  ) : (
                    <button
                      disabled={creatingPOFor === q.id}
                      onClick={(e) => { e.stopPropagation(); handleCreatePOFromApproved(q); }}
                      className="self-center flex items-center gap-1 px-1.5 py-0.5 text-white bg-emerald-600 hover:bg-emerald-700 rounded text-[10px] font-semibold whitespace-nowrap transition-all disabled:opacity-50"
                      title={`Admin approved${q.approval_code ? ` (${q.approval_code})` : ''} — Approve & Create Purchase Order`}
                    >
                      {creatingPOFor === q.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShoppingCart className="w-3 h-3" />} Create PO
                    </button>
                  )
                )}
              </>
            )}
          </div>
        )
      }
    ];

    // Received Quotes and Sent Requests: Client Name + Project Name + Quote No. shown together in one column
    const clientCol = baseCols.find(c => c.key === 'company_name');
    const projectCol = baseCols.find(c => c.key === 'project_name');
    const quoteCol = baseCols.find(c => c.key === 'quote_number');
    const receivedCols = [
      {
        key: 'quote_number',
        label: 'Quote No. / Client / Project',
        sortable: true,
        render: (val, q) => (
          <div className="flex flex-col gap-1 min-w-[230px]">
            {quoteCol.render(q.quote_number, { ...q, mr_number: null, sales_order_id: null })}
            <div className="flex items-center gap-1 flex-wrap text-[10px] leading-tight">
              {(q.mr_number || q.sales_order_id) && (
                <span className="px-1 py-px rounded bg-slate-100 text-slate-500 font-medium">{q.mr_number || `SO-${q.sales_order_id}`}</span>
              )}
              {q.sales_order_no && (
                <span className="px-1 py-px rounded bg-white border border-slate-200 text-slate-600 font-medium" title="Sales Order No.">{q.sales_order_no}</span>
              )}
              {!q.isRFQOnly && q.is_merged === 1 ? (
                clientCol.render(q.company_name, q)
              ) : (
                <span className="text-teal-700 font-semibold">
                  {(q.company_name && q.company_name !== '-' && q.company_name !== '—') ? q.company_name : (q.client_name || q.customer_name || '—')}
                </span>
              )}
              <span className="text-slate-300">•</span>
              <span className="text-amber-700 italic">{q.project_name || 'General Project'}</span>
            </div>
          </div>
        )
      },
      ...baseCols.filter(c => !['company_name', 'project_name', 'quote_number'].includes(c.key))
    ];

    // Dedicated PO Number column (placed just before Status)
    const poCol = {
      key: 'customer_po_number',
      label: 'PO Number',
      sortable: true,
      render: (val, q) => q.customer_po_number ? (
        <span className="text-[11px] text-slate-700 whitespace-nowrap min-w-[130px] inline-block" title="Customer PO">
          <span className="text-slate-400">Cust PO: </span><span className="font-semibold font-mono">{q.customer_po_number}</span>
        </span>
      ) : <span className="text-slate-300">—</span>
    };
    const statusIdx = receivedCols.findIndex(c => c.key === 'status');
    receivedCols.splice(statusIdx >= 0 ? statusIdx : receivedCols.length, 0, poCol);

    if (activeTab === 'received') {
      return [
        {
          key: 'selection',
          label: (
            <input
              type="checkbox"
              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5"
              checked={selectedQuotes.length === displayQuotations.length && displayQuotations.length > 0}
              onChange={(e) => {
                if (e.target.checked) {
                  setSelectedQuotes(displayQuotations.map(q => q.id));
                } else {
                  setSelectedQuotes([]);
                }
              }}
            />
          ),
          render: (_, q) => (
            <input
              type="checkbox"
              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5"
              checked={selectedQuotes.includes(q.id)}
              disabled={q.status === 'MERGED' || !!q.merged_into_quotation_id}
              onChange={(e) => {
                e.stopPropagation();
                if (e.target.checked) {
                  // Validate same vendor selection
                  if (selectedQuotes.length > 0) {
                    const firstSelected = quotations.find(item => selectedQuotes.includes(item.id));
                    if (firstSelected && String(firstSelected.vendor_id) !== String(q.vendor_id)) {
                      errorToast(`All selected quotes must belong to the same vendor. Currently selected: ${getVendorName(firstSelected.vendor_id, firstSelected)}`);
                      return;
                    }
                  }
                  setSelectedQuotes(prev => [...prev, q.id]);
                } else {
                  setSelectedQuotes(prev => prev.filter(id => id !== q.id));
                }
              }}
              onClick={(e) => e.stopPropagation()}
            />
          )
        },
        ...receivedCols
      ];
    }

    // Sent Requests (RFQ): same combined Quote No. / Client / Project column
    return receivedCols;
  }, [activeTab, selectedQuotes, displayQuotations, vendors, quotations, getVendorName, handleApproveQuoteClick, handleDeleteQuotation, openEmailModal, handleSendForApproval, openApprovalHistory, creatingPOFor]);

  const viewPathMatch = location.pathname.match(/\/quotations\/view\/(\d+)/);
  if (viewPathMatch) {
    return (
      <RFQPrintDetail
        quotationId={viewPathMatch[1]}
        onBack={() => navigate(`${deptPrefix}/quotations`)}
      />
    );
  }

  return (
    <div className="space-y-3">
      <div className="relative overflow-hidden flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white px-4 py-3 rounded-xl border border-slate-200 shadow-sm">
        <div className="absolute inset-y-0 left-0 w-1 bg-gradient-to-b from-blue-500 to-indigo-600" />
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-gradient-to-br from-blue-500 to-indigo-600 rounded-xl shadow-md shadow-blue-200">
            <FileText className="w-5 h-5 text-white" />
          </div>
          <div className="flex-1">
            <div className="flex items-center gap-1 text-[11px] text-slate-400 mb-0.5">
              <span>Buying</span>
              <ChevronRight className="w-3 h-3" />
              <span>Procurement</span>
              <ChevronRight className="w-3 h-3" />
              <span className="text-slate-600 font-medium">{activeTab === 'sent' ? 'RFQs' : 'Received Quotes'}</span>
            </div>
            <h1 className="text-lg font-semibold text-slate-900 leading-tight">Supplier PO</h1>
            <p className="text-xs text-slate-500">Send RFQs, record vendor quotes, get Admin approval and create Purchase Orders</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => { fetchQuotations(); fetchRawRfqs(); }}
            className="p-2 text-slate-500 hover:bg-slate-50 hover:text-blue-600 rounded-lg transition-all border border-slate-200 active:scale-95 bg-white"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          {activeTab === 'sent' ? (
            <>
              <button
                id="btn-merge-rfq"
                onClick={() => setShowMergeRfqModal(true)}
                className="flex items-center gap-1.5 px-3 py-2 bg-purple-50 text-purple-700 border border-purple-200 hover:bg-purple-100 rounded-lg text-xs font-semibold transition-all active:scale-95 shadow-sm"
                title="Merge multiple draft RFQs for a single supplier"
              >
                <GitMerge className="w-4 h-4 text-purple-600" />
                <span>Merge RFQ</span>
              </button>
              <button
                id="btn-request-quote"
                onClick={() => navigate(`${deptPrefix}/quotations/request`)}
                className="flex items-center gap-1.5 px-3.5 py-2 bg-gradient-to-r from-blue-600 to-indigo-600 text-white rounded-lg text-xs font-semibold hover:from-blue-700 hover:to-indigo-700 transition-all shadow-md shadow-blue-200 active:scale-95"
              >
                <Plus className="w-4 h-4" />
                <span>Request Quote</span>
              </button>
            </>
          ) : (
            <>
              <button
                id="btn-merge-quotes-top"
                onClick={handleOpenMergeQuotes}
                className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-all active:scale-95 shadow-sm ${
                  selectedQuotes.length >= 2
                    ? 'bg-purple-600 hover:bg-purple-700 text-white border border-transparent'
                    : 'bg-purple-50 text-purple-700 border border-purple-200 hover:bg-purple-100'
                }`}
                title="Merge selected received quotations"
              >
                <GitMerge className="w-4 h-4" />
                <span>{selectedQuotes.length >= 2 ? `Merge Quotes (${selectedQuotes.length})` : 'Merge Quotes'}</span>
              </button>
              <button
                id="btn-record-quote"
                onClick={() => navigate(`${deptPrefix}/quotations/record`)}
                className="flex items-center gap-1.5 px-3.5 py-2 bg-gradient-to-r from-blue-600 to-indigo-600 text-white rounded-lg text-xs font-semibold hover:from-blue-700 hover:to-indigo-700 transition-all shadow-md shadow-blue-200 active:scale-95"
              >
                <Plus className="w-4 h-4" />
                <span>Record Quote</span>
              </button>
            </>
          )}
        </div>
      </div>

      {stats && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {(() => {
            const total = Number(stats.total_quotations) || 0;
            const received = Number(stats.received_quotations || (stats.total_quotations - stats.pending_quotations)) || 0;
            const pct = (v) => (total > 0 ? Math.min(100, Math.round(((Number(v) || 0) / total) * 100)) : 0);
            return [
              { label: 'Total Quotations', value: total, sub: formatCurrency(stats.total_value), subLabel: 'Total value', icon: FileText, tint: 'from-blue-50', ring: 'bg-blue-500', bar: 'bg-blue-500', text: 'text-blue-600' },
              { label: 'Pending Quotes', value: stats.pending_quotations, sub: `${pct(stats.pending_quotations)}%`, subLabel: 'Awaiting vendor response', percent: pct(stats.pending_quotations), icon: Clock, tint: 'from-amber-50', ring: 'bg-amber-500', bar: 'bg-amber-500', text: 'text-amber-600' },
              { label: 'Approved Quotes', value: stats.approved_quotations, sub: `${pct(stats.approved_quotations)}%`, subLabel: 'Ready for PO', percent: pct(stats.approved_quotations), icon: CheckCircle2, tint: 'from-emerald-50', ring: 'bg-emerald-500', bar: 'bg-emerald-500', text: 'text-emerald-600' },
              { label: 'Received', value: received, sub: `${pct(received)}%`, subLabel: 'Vendor responses', percent: pct(received), icon: Mail, tint: 'from-sky-50', ring: 'bg-sky-500', bar: 'bg-sky-500', text: 'text-sky-600' }
            ];
          })().map((stat, idx) => (
            stat.dark ? (
              <div key={idx} className={`relative overflow-hidden rounded-2xl px-4 py-3.5 bg-gradient-to-br ${stat.card} text-white shadow-md shadow-blue-200 hover:shadow-lg transition-all`}>
                <div className="absolute -right-6 -top-6 w-24 h-24 rounded-full bg-white/10" />
                <div className="absolute -right-2 -bottom-8 w-20 h-20 rounded-full bg-white/5" />
                <div className="relative flex items-start justify-between">
                  <div>
                    <p className="text-[11px] font-medium text-blue-100">{stat.label}</p>
                    <p className="text-3xl font-bold leading-tight mt-0.5">{stat.value || 0}</p>
                  </div>
                  <div className="p-2 rounded-xl bg-white/15 backdrop-blur-sm">
                    <stat.icon className="w-5 h-5" />
                  </div>
                </div>
                <div className="relative mt-2 flex items-center justify-between text-[11px]">
                  <span className="text-blue-100">{stat.subLabel}</span>
                  <span className="font-semibold">{stat.sub}</span>
                </div>
              </div>
            ) : (
              <div key={idx} className={`relative overflow-hidden rounded-2xl px-4 py-3.5 bg-gradient-to-br ${stat.tint} to-white border border-slate-200/80 shadow-sm hover:shadow-md transition-all`}>
                <div className="flex items-start justify-between">
                  <div>
                    <p className="text-[11px] font-medium text-slate-500">{stat.label}</p>
                    <p className="text-3xl font-bold text-slate-900 leading-tight mt-0.5">{stat.value || 0}</p>
                  </div>
                  <div className={`p-2 rounded-xl ${stat.ring} text-white shadow-sm`}>
                    <stat.icon className="w-5 h-5" />
                  </div>
                </div>
                <div className="mt-2">
                  <div className="flex items-center justify-between text-[11px] mb-1">
                    <span className="text-slate-500">{stat.subLabel}</span>
                    <span className={`font-semibold ${stat.text}`}>{stat.sub}</span>
                  </div>
                  {stat.percent !== undefined && (
                    <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                      <div className={`h-full rounded-full ${stat.bar} transition-all duration-700`} style={{ width: `${stat.percent}%` }} />
                    </div>
                  )}
                </div>
              </div>
            )
          ))}
        </div>
      )}

      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 bg-white px-3 py-2.5 rounded-xl border border-slate-200 shadow-sm">
        <div className="inline-flex p-1 bg-slate-100 rounded-lg w-fit">
          {[
            { label: 'Sent Requests (RFQ)', value: 'sent', icon: Send },
            { label: 'Received Quotes', value: 'received', icon: History }
          ].map(tab => {
            const isActive = activeTab === tab.value;
            return (
              <button
                key={tab.value}
                onClick={() => {
                  if (tab.value === 'sent') navigate(`${deptPrefix}/quotations`);
                  else navigate(`${deptPrefix}/quotations/received`);
                }}
                className={`flex items-center gap-1.5 px-4 py-1.5 rounded-md text-xs font-semibold transition-all ${isActive ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
              >
                <tab.icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {activeTab === 'received' && (
          <div className="flex items-center gap-2">
            <div className="w-64">
              <SearchableSelect
                options={materialRequests.map(mr => ({
                  label: mr.mr_number,
                  value: mr.id,
                  sub: mr.department
                }))}
                value={selectedMR}
                onChange={(e) => {
                  const mrId = e.target.value;
                  setSelectedMR(mrId);
                  if (mrId) {
                    const related = displayQuotations.filter(q => String(q.mr_id) === String(mrId) && ['RECEIVED', 'PENDING_APPROVAL', 'REVIEWED', 'REJECTED'].includes(q.status));
                    setSelectedQuotes(related.map(q => q.id));
                  } else {
                    setSelectedQuotes([]);
                  }
                }}
                placeholder="Filter by MR to compare"
                labelField="label"
                valueField="value"
                subLabelField="sub"
              />
            </div>
            <Button
              variant={selectedQuotes.length >= 2 ? 'primary' : 'default'}
              size="sm"
              onClick={handleCompare}
              disabled={selectedQuotes.length < 2}
              icon={Activity}
            >
              Compare Quotes {selectedQuotes.length > 0 && `(${selectedQuotes.length})`}
            </Button>
            <Button
              variant={selectedQuotes.length >= 2 ? 'primary' : 'default'}
              size="sm"
              onClick={handleOpenMergeQuotes}
              icon={GitMerge}
              className={selectedQuotes.length >= 2 ? 'bg-purple-600 hover:bg-purple-700 text-white border-transparent' : 'bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100'}
              title="Merge received quotations into a single received quote"
            >
              Merge Quotes {selectedQuotes.length > 0 && `(${selectedQuotes.length})`}
            </Button>
          </div>
        )}
      </div>

      <DataTable
        columns={columns}
        data={displayQuotations}
        rowId="uniqueKey"
        loading={loading}
        pageSize={5}
        searchPlaceholder="Search quote number, PO number, client, project, drawing..."
        searchPosition="right"
        expandable={true}
        renderExpanded={(row) => {
          if (!row.items || row.items.length === 0) {
            return (
              <div className="p-3 bg-slate-50 text-xs text-slate-500 italic">
                No quotation line items recorded
              </div>
            );
          }
          const sourceQuotes = row.is_merged === 1
            ? Array.from(new Set((row.items || []).map(i => i.source_quotation_number).filter(Boolean)))
            : [];
          return (
            <div className="p-3 bg-slate-50/80 border-y border-slate-200">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
                <div className="text-xs font-bold text-slate-700 flex items-center gap-2">
                  <span>Line Items ({row.items.length})</span>
                  {row.is_merged === 1 && (
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-purple-100 text-purple-700 border border-purple-200 uppercase flex items-center gap-1">
                      <GitMerge className="w-2.5 h-2.5" />
                      Consolidated Quote
                    </span>
                  )}
                </div>
                {row.is_merged === 1 && sourceQuotes.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[11px] font-semibold text-purple-800">Source Quotes ({sourceQuotes.length}):</span>
                    {sourceQuotes.map((sq, sIdx) => (
                      <span key={sIdx} className="px-2 py-0.5 rounded text-[10px] font-semibold bg-white text-purple-700 border border-purple-200 shadow-xs">
                        {sq}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="bg-white rounded border border-slate-200 overflow-hidden shadow-sm">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-100 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="p-2 w-8 text-center">#</th>
                      {row.is_merged === 1 && (
                        <>
                          <th className="p-2">Client / Project</th>
                          <th className="p-2">Source Quote</th>
                        </>
                      )}
                      <th className="p-2">Drawing / Code</th>
                      <th className="p-2">Material</th>
                      <th className="p-2 text-right">Design Qty</th>
                      <th className="p-2 text-right">Quoted Qty</th>
                      <th className="p-2 text-right">Unit Rate</th>
                      <th className="p-2 text-right">Total Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {row.items.map((item, idx) => (
                      <tr key={idx} className="hover:bg-slate-50">
                        <td className="p-2 text-center text-slate-400 font-mono">{idx + 1}</td>
                        {row.is_merged === 1 && (
                          <>
                            <td className="p-2">
                              <span className="font-bold text-slate-800 text-xs block">{item.client_name || '—'}</span>
                              <span className="text-[10px] text-slate-500 italic block">{item.project_name || 'General Procurement'}</span>
                            </td>
                            <td className="p-2">
                              <span className="font-semibold text-purple-700">{item.source_quotation_number || '—'}</span>
                            </td>
                          </>
                        )}
                        <td className="p-2 font-medium text-slate-800">{item.drawing_no || item.item_code || '—'}</td>
                        <td className="p-2 text-slate-600">
                          <div>{item.material_name || item.description || '—'}</div>
                          {(item.laser_cutting || String(item.operation || '').toLowerCase().includes('laser')) && (
                            <span style={{ color: '#2563EB' }} className="block text-[10px] font-semibold mt-0.5">
                              Operation: Laser Cutting {item.laser_cutting ? `(${item.laser_cutting})` : ''}
                            </span>
                          )}
                        </td>
                        <td className="p-2 text-right font-medium text-slate-700">
                          {item.design_qty !== null && item.design_qty !== undefined ? item.design_qty : '—'} <span className="text-[10px] text-slate-400">{item.uom || item.unit || 'NOS'}</span>
                        </td>
                        <td className="p-2 text-right font-bold text-slate-900">
                          {item.quantity || 0} <span className="text-[10px] text-purple-600 font-medium">{item.uom || item.unit || 'NOS'}</span>
                        </td>
                        <td className="p-2 text-right font-mono text-slate-700">₹{parseFloat(item.unit_rate || 0).toFixed(2)}</td>
                        <td className="p-2 text-right font-mono font-semibold text-slate-900">₹{parseFloat(item.total_amount || item.amount || 0).toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        }}
        customFilter={(row, rawSearch) => {
          // Allow searching exactly as displayed, e.g. "PO: 5200022440" or "Cust PO: 5200022440"
          const searchLower = String(rawSearch || '').replace(/^\s*(cust(omer)?\s*)?po(\s*[:#]\s*|\s+)/i, '').trim() || rawSearch;
          const matchesQuoteNo = String(row.quote_number || '').toLowerCase().includes(searchLower);
          const matchesVendor = getVendorName(row.vendor_id).toLowerCase().includes(searchLower);
          const matchesProject = String(row.project_name || '').toLowerCase().includes(searchLower);
          const matchesCompany = String(row.company_name || '').toLowerCase().includes(searchLower);
          const matchesItems = (row.items || []).some(item =>
            String(item.drawing_no || item.item_code || '').toLowerCase().includes(searchLower) ||
            String(item.description || '').toLowerCase().includes(searchLower)
          );
          const matchesDrawing = String(row.drawing_no || '').toLowerCase().includes(searchLower) ||
            String(row.finished_good || '').toLowerCase().includes(searchLower);
          const matchesPO = String(row.linked_po_number || '').toLowerCase().includes(searchLower) ||
            String(row.sales_order_no || '').toLowerCase().includes(searchLower) ||
            String(row.customer_po_number || '').toLowerCase().includes(searchLower);
          return matchesQuoteNo || matchesVendor || matchesProject || matchesCompany || matchesItems || matchesDrawing || matchesPO;
        }}
        toolbarRight={
          <div className="flex flex-col md:flex-row items-stretch md:items-center gap-2 w-full md:w-auto">
          <CompanyFilterSelect
            cf={quoteCompanyFilter}
            rows={tabQuotations}
            getCompanyId={quoteCompanyOf}
            className="py-2"
          />
          <div className="relative flex items-center w-full md:w-auto">
            <Filter className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className={`w-full md:w-48 pl-8 pr-3 py-2 border rounded-lg text-xs font-medium focus:ring-2 focus:ring-indigo-500/30 outline-none transition-all cursor-pointer ${filterStatus && filterStatus !== 'All Quotations' ? 'bg-indigo-50 border-indigo-200 text-indigo-700' : 'bg-slate-50 border-slate-200 text-slate-600'}`}
              title="Filter by status"
            >
              <option value="All Quotations">All Statuses</option>
              {activeTab === 'sent' ? (
                <>
                  <option value="RFQ_REQUESTED">RFQ Requested</option>
                  <option value="DRAFT">Draft</option>
                  <option value="SENT">Sent</option>
                  <option value="PENDING">Pending</option>
                  <option value="EMAIL_RECEIVED">Email Received</option>
                </>
              ) : (
                <>
                  <option value="RECEIVED">Received</option>
                  <option value="PENDING_APPROVAL">Pending Approval</option>
                  <option value="REVIEWED">Approved</option>
                  <option value="REJECTED">Rejected</option>
                </>
              )}
            </select>
          </div>
          </div>
        }
      />

      {showCreateModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-2">
          <div className="bg-white rounded  p-2 max-w-5xl w-full max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-start mb-6">
              <div>
                <h3 className="text-md text-slate-900 text-xs">
                  {activeTab === 'sent' ? (rfqEditMode ? 'Edit Quotation' : 'Create Quote Request (RFQ)') : 'Record Vendor Quote'}
                </h3>
                {activeTab !== 'sent' && (
                  <p className="text-xs text-slate-500 mt-1">Record details from vendor response</p>
                )}
              </div>
              <button
                onClick={() => {
                  if (formData.rfq_id) {
                    setShowCreateModal(false);
                    setFormData({
                      vendorId: '',
                      vendorIds: [],
                      salesOrderId: '',
                      rfq_id: null,
                      validUntil: '',
                      notes: '',
                      items: [{ drawing_no: '', material_name: '', material_type: '', quantity: 0, uom: 'NOS', unit_rate: 0 }]
                    });
                    setItemVendorMap({});
                    navigate(`${deptPrefix}/quotations`);
                  } else {
                    navigate(`${deptPrefix}/quotations`);
                  }
                }}
                className="text-slate-500 text-xl leading-none"
              >
                &times;
              </button>
            </div>

            <form onSubmit={activeTab === 'sent' ? handleCreateQuotation : handleRecordQuote} className="">
              {activeTab === 'sent' ? (
                <>
                  {/* Host Company Profile Details */}
                  <div className="space-y-2 mb-6">
                    <div className="flex items-center gap-2 border-b border-slate-100 pb-2">
                      <div className="p-1.5 bg-rose-50 text-rose-600 rounded">
                        <Building2 className="w-4 h-4" />
                      </div>
                      <h3 className="text-xs font-semibold text-slate-800">Host Billing Entity Details</h3>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-3">
                      <div className="flex flex-col md:flex-row gap-3 items-start md:items-center justify-between border-b border-slate-100 pb-2">
                        <div className="w-full md:max-w-md space-y-1">
                          <label className="text-[10px] text-slate-400 ml-1">Select Issuing Billing Profile *</label>
                          <select
                            className="w-full bg-slate-50 border border-slate-200 rounded p-1.5 text-xs focus:border-indigo-500 focus:bg-white outline-none transition-all text-slate-700 font-medium disabled:opacity-80 disabled:cursor-not-allowed"
                            value={selectedHostId}
                            disabled={Boolean(mrCompanySource) && (!mrCompanySource.status || mrCompanySource.status.locked)}
                            title={mrCompanySource ? 'Company of the Sales Order for this Material Request. Use "Request Company Change" (Admin approval).' : undefined}
                            onChange={(e) => {
                              setSelectedHostId(e.target.value);
                            }}
                          >
                            <option value="">Select billing profile...</option>
                            {hostCompanies.map(h => (
                              <option key={h.id} value={h.id}>
                                {h.company_name} {h.status === 'ACTIVE' ? '(ACTIVE)' : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                        {mrCompanySource && (() => {
                          const st = mrCompanySource.status;
                          const canRequest = st ? (st.locked && !st.pending && !(st.invoices?.length > 0)) : true;
                          return (
                            <button
                              type="button"
                              onClick={handleRfqRequestCompanyChange}
                              disabled={!canRequest}
                              className="shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold border border-indigo-200 bg-white text-indigo-700 hover:bg-indigo-50 disabled:opacity-50 disabled:cursor-not-allowed"
                              title={!canRequest ? (st?.pending ? 'A company change is already pending Admin approval' : st?.invoices?.length ? 'An invoice exists for the Sales Order' : 'Company change applies to Customer PO based Sales Orders') : 'Ask Admin to change the Sales Order company'}
                            >
                              Request Company Change
                            </button>
                          );
                        })()}
                      </div>

                      {mrCompanySource && (
                        <div className="text-[11px] px-2 py-1.5 rounded bg-indigo-50/60 border border-indigo-100 text-slate-600 space-y-0.5">
                          <div>🔒 Company from Sales Order <b>{mrCompanySource.orderNo || '—'}</b>{mrCompanySource.mrNumber ? <> (Material Request {mrCompanySource.mrNumber})</> : null}: <b className="text-indigo-700">{mrCompanySource.companyName}</b></div>
                          {mrCompanySource.status?.pending && (
                            <div className="text-amber-700">⏳ Change to <b>{mrCompanySource.status.pending.requested_company_name}</b> pending Admin approval</div>
                          )}
                          {!mrCompanySource.status?.pending && mrCompanySource.status?.latest?.status === 'REJECTED' && (
                            <div className="text-rose-600">Last request rejected: “{mrCompanySource.status.latest.decision_remarks}”</div>
                          )}
                          {mrCompanySource.status?.invoices?.length > 0 && (
                            <div className="text-slate-500">Invoice {mrCompanySource.status.invoices.map(i => i.invoice_no).join(', ')} exists — company cannot be changed.</div>
                          )}
                        </div>
                      )}

                      {selectedHostCompany && (
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs animate-in fade-in duration-300">
                          <div className="flex flex-col items-center justify-center p-2 bg-slate-50 rounded-lg border border-slate-100 text-center">
                            {selectedHostCompany.company_logo ? (
                              <img
                                src={getFileUrl(selectedHostCompany.company_logo)}
                                alt="Logo"
                                className="h-12 max-w-full object-contain mb-1 bg-white border border-slate-200 p-1 rounded shadow-sm"
                              />
                            ) : (
                              <div className="h-10 w-10 rounded-full bg-slate-200 border border-slate-300 flex items-center justify-center text-slate-500 font-bold text-sm mb-1">
                                {selectedHostCompany.company_name.charAt(0).toUpperCase()}
                              </div>
                            )}
                            <span className="text-[10px] font-bold text-slate-800 leading-tight truncate w-full">{selectedHostCompany.company_name}</span>
                            <span className={`text-[8px] mt-1 px-1.5 py-0.5 rounded-full font-semibold border ${selectedHostCompany.status === 'ACTIVE'
                              ? 'bg-emerald-50 border-emerald-100 text-emerald-600'
                              : 'bg-slate-100 border-slate-200 text-slate-500'
                              }`}>
                              {selectedHostCompany.status === 'ACTIVE' ? 'Active Global Billing' : 'Inactive'}
                            </span>
                          </div>

                          <div className="p-2 bg-slate-50 rounded-lg border border-slate-100 space-y-1">
                            <span className="text-[9px] text-slate-400 block font-semibold uppercase">Office & Contact Details</span>
                            <div className="text-[10px] text-slate-600 space-y-0.5 leading-normal">
                              <p className="font-semibold text-slate-700 whitespace-pre-line">{selectedHostCompany.company_address || '—'}</p>
                              {selectedHostCompany.contact_person && (
                                <p className="text-[9px] text-slate-500">
                                  Contact Person: <span className="font-semibold text-slate-700">{selectedHostCompany.contact_person}</span>
                                </p>
                              )}
                              {selectedHostCompany.email && <p>Email: {selectedHostCompany.email}</p>}
                              {selectedHostCompany.phone && <p>Mobile: {selectedHostCompany.phone}</p>}
                              <div className="pt-1 flex flex-col gap-0.5 border-t border-slate-200 mt-1">
                                <p className="text-[9px] font-mono">GSTIN: <span className="font-bold text-slate-700">{selectedHostCompany.gstin || '—'}</span></p>
                                <p className="text-[9px] font-mono">PAN: <span className="font-bold text-slate-700">{selectedHostCompany.pan || '—'}</span></p>
                              </div>
                            </div>
                          </div>

                          <div className="p-2 bg-slate-50 rounded-lg border border-slate-100 space-y-1">
                            <span className="text-[9px] text-slate-400 block font-semibold uppercase">Bank Credentials</span>
                            <div className="text-[10px] text-slate-600 space-y-0.5 leading-normal font-mono">
                              <p className="font-semibold text-slate-700 font-sans">{selectedHostCompany.bank_name || '—'}</p>
                              <p>A/C: {selectedHostCompany.account_number || '—'}</p>
                              {selectedHostCompany.ifsc_code && (
                                <p>IFSC: {selectedHostCompany.ifsc_code.toUpperCase()}</p>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Select Drawing *</label>
                      {formData.rfq_id ? (
                        <input
                          type="text"
                          readOnly
                          className="w-full bg-slate-50 border border-slate-200 rounded p-1.5 text-xs font-medium text-slate-500 cursor-not-allowed"
                          value={(() => {
                            const mrId = formData.salesOrderId?.replace('MR-', '');
                            const mr = materialRequests.find(m => String(m.id) === String(mrId));
                            return mr ? `${mr.drawing_no} - ${mr.finished_good || 'No description'}` : formData.salesOrderId || '';
                          })()}
                        />
                      ) : (
                        <SearchableSelect
                          options={materialRequests.filter(mr => mr.drawing_no).map(mr => ({
                            label: `${mr.drawing_no} - ${mr.finished_good || 'No description'}`,
                            value: `MR-${mr.id}`
                          }))}
                          value={formData.salesOrderId || ''}
                          onChange={handleSalesOrderChange}
                          placeholder="Search & Select Drawing No..."
                          allowCustom={false}
                        />
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Vendor *</label>
                      {formData.rfq_id ? (
                        <div className="p-2 bg-amber-50 text-amber-700 border border-amber-200 rounded text-xs font-medium">
                          Assign vendor per line item below
                        </div>
                      ) : (
                        <MultiSelect
                          options={vendors}
                          value={formData.vendorIds}
                          onChange={(e) => setFormData({ ...formData, vendorIds: e.target.value })}
                          placeholder="Select Vendors..."
                          labelField="vendor_name"
                          valueField="id"
                          subLabelField="email"
                        />
                      )}
                    </div>
                  </div>

                  {(() => {
                    const selectedMRDetails = materialRequests.find(mr => `MR-${mr.id}` === formData.salesOrderId);
                    if (!selectedMRDetails) return null;
                    return (
                      <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 grid grid-cols-2 md:grid-cols-4 gap-3 text-xs animate-in fade-in duration-300">
                        <div>
                          <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">Project No.</span>
                          <span className="text-xs font-semibold text-slate-700">{selectedMRDetails.project_name || '—'}</span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">Material Request</span>
                          <span className="text-xs font-semibold text-slate-700">{selectedMRDetails.mr_number || '—'}</span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">Drawing No.</span>
                          <span className="text-xs font-bold text-indigo-600">{selectedMRDetails.drawing_no || '—'}</span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">Finished Good</span>
                          <span className="text-xs text-slate-600 truncate block" title={selectedMRDetails.finished_good}>{selectedMRDetails.finished_good || '—'}</span>
                        </div>
                      </div>
                    );
                  })()}

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Valid Until</label>
                      <input
                        type="date"
                        value={formData.validUntil}
                        onChange={(e) => setFormData({ ...formData, validUntil: e.target.value })}
                        className="w-full p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Overall GST (%)</label>
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="any"
                          value={formData.gstPercentage !== undefined && formData.gstPercentage !== null ? formData.gstPercentage : 18}
                          onChange={(e) => {
                            const val = e.target.value === '' ? '' : Math.max(0, parseFloat(e.target.value) || 0);
                            setFormData({ ...formData, gstPercentage: val });
                          }}
                          className="w-full p-2 bg-white border border-slate-300 rounded text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                          placeholder="18"
                        />
                        <select
                          value={[0, 5, 12, 18, 28].includes(Number(formData.gstPercentage)) ? Number(formData.gstPercentage) : 'custom'}
                          onChange={(e) => {
                            if (e.target.value !== 'custom') {
                              setFormData({ ...formData, gstPercentage: parseFloat(e.target.value) });
                            }
                          }}
                          className="p-2 bg-slate-100 border border-slate-300 rounded text-xs text-slate-600 focus:outline-none cursor-pointer shrink-0"
                          title="Quick select standard GST rate"
                        >
                          <option value="custom">Preset</option>
                          <option value={0}>0%</option>
                          <option value={5}>5%</option>
                          <option value={12}>12%</option>
                          <option value={18}>18%</option>
                          <option value={28}>28%</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  <div>
                    <div className="flex justify-between my-2 items-center">
                      <div className="flex items-center gap-2">
                        <label className="block text-sm font-semibold text-slate-700">Line Items</label>
                        {formData.rfq_id && (() => {
                          const items = formData.items || [];
                          const already = items.filter(i => i.vendor_id != null).length;
                          const newSel = items.filter(i => i.vendor_id == null && itemVendorMap[i.id]).length;
                          const totalAssigned = already + newSel;
                          return (
                            <span className={`text-xs px-2.5 py-0.5 rounded-full font-medium ${totalAssigned === items.length ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
                              {totalAssigned} of {items.length} Items Assigned
                            </span>
                          );
                        })()}
                      </div>
                      {/* {!formData.rfq_id && (
                        <button
                          type="button"
                          onClick={handleAddItem}
                          className="p-2  bg-blue-600 text-white text-xs rounded  hover:bg-blue-700"
                        >
                          + Add Item
                        </button>
                      )} */}
                    </div>

                    {formData.items.length === 0 ? (
                      <p className="text-xs text-slate-500 p-2 text-center border border-dashed border-slate-200 rounded">
                        No items added yet. Click "Add Item" to include line items in this quotation.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        <div className="grid grid-cols-12 gap-2 pb-2 border-b border-slate-100 text-xs text-slate-500" style={formData.rfq_id ? { gridTemplateColumns: 'repeat(13, minmax(0, 1fr))' } : undefined}>
                          <div className="col-span-2">Item ID</div>
                          <div className="col-span-2">Material Name & Dimensions</div>
                          <div className="col-span-2">Vendor</div>
                          <div className="col-span-1">Type</div>
                          <div className="col-span-2">Laser Cutting</div>
                          <div className="col-span-1 text-center">Design Qty</div>
                          <div className="col-span-2 text-center">Required</div>
                          {formData.rfq_id && <div className="col-span-1 text-center">Action</div>}
                        </div>
                        {formData.items.map((item, idx) => {
                          const alreadyAssignedIds = (item.assigned_vendors || []).map(v => String(v.vendor_id));
                          if (alreadyAssignedIds.length === 0 && item.vendor_id != null) {
                            alreadyAssignedIds.push(String(item.vendor_id));
                          }
                          const isAlreadyAssigned = formData.rfq_id && alreadyAssignedIds.length > 0;
                          
                          const selectedVendorIds = itemVendorMap[item.id] || [];
                          const newlySelectedIds = selectedVendorIds.filter(id => !alreadyAssignedIds.includes(String(id)));
                          const hasNewSelection = !isAlreadyAssigned && newlySelectedIds.length > 0;
                          // RFQ lines are read-only until "Edit" is clicked on that line (lines already sent to a vendor stay locked)
                          const rowKey = String(item.id ?? `idx-${idx}`);
                          const isRowEditing = !!formData.rfq_id && !isAlreadyAssigned && rfqEditingRows.includes(rowKey);
                          const lockRow = !!formData.rfq_id && !isRowEditing;

                          return (
                            <div key={item.id ?? idx} className={`grid grid-cols-12 gap-2 items-start py-2 border-b border-slate-50 last:border-0 ${isRowEditing ? 'bg-blue-50/40' : isAlreadyAssigned ? 'bg-emerald-50/10' : hasNewSelection ? 'bg-amber-50/10' : ''}`} style={formData.rfq_id ? { gridTemplateColumns: 'repeat(13, minmax(0, 1fr))' } : undefined}>
                              <div className="col-span-2 relative">
                                <input
                                  type="text"
                                  placeholder="Drawing No"
                                  value={item.drawing_no}
                                  readOnly={lockRow}
                                  onChange={(e) => handleItemChange(idx, 'drawing_no', e.target.value)}
                                  className={`w-full p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500 ${lockRow ? 'bg-slate-50 cursor-not-allowed' : ''}`}
                                />
                              </div>
                              <div className="col-span-2 space-y-1">
                                <input
                                  type="text"
                                  placeholder="Material Name"
                                  value={item.material_name}
                                  readOnly={lockRow}
                                  onChange={(e) => handleItemChange(idx, 'material_name', e.target.value)}
                                  className={`w-full p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500 ${lockRow ? 'bg-slate-50 cursor-not-allowed' : ''}`}
                                />
                                {formatDimensions(item) && (
                                  <div className="flex flex-wrap gap-x-2 gap-y-1 px-1 font-mono text-[10px] text-slate-500">
                                    {formatDimensions(item)}
                                  </div>
                                )}
                              </div>
                              <div className="col-span-2 space-y-1.5">
                                {formData.rfq_id ? (
                                  <MultiSelect
                                    options={vendors}
                                    value={selectedVendorIds}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setItemVendorMap(prev => ({ ...prev, [item.id]: val }));
                                      const newItems = [...formData.items];
                                      newItems[idx].vendorIds = val;
                                      setFormData(prev => ({ ...prev, items: newItems }));
                                    }}
                                    placeholder="Select Vendors..."
                                    labelField="vendor_name"
                                    valueField="id"
                                    compactDisplay={true}
                                    disabledValues={alreadyAssignedIds}
                                  />
                                ) : (
                                  <MultiSelect
                                    options={getAvailableVendors()}
                                    value={item.vendorIds || []}
                                    onChange={(e) => handleItemChange(idx, 'vendorIds', e.target.value)}
                                    placeholder="Select Vendors..."
                                    labelField="vendor_name"
                                    valueField="id"
                                    compactDisplay={true}
                                  />
                                )}
                              </div>
                              <input
                                type="text"
                                placeholder="Type"
                                value={item.material_type}
                                readOnly={lockRow}
                                onChange={(e) => handleItemChange(idx, 'material_type', e.target.value)}
                                className={`col-span-1 p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500 ${lockRow ? 'bg-slate-50 cursor-not-allowed' : ''}`}
                              />
                              <div className="col-span-2 space-y-0.5">
                                <select
                                  value={item.laser_cutting || ''}
                                  onChange={(e) => handleItemChange(idx, 'laser_cutting', e.target.value)}
                                  className="w-full p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer bg-white"
                                >
                                  <option value="">Select</option>
                                  <option value="With Material">With Material</option>
                                  <option value="Without Material">Without Material</option>
                                </select>
                                {(item.laser_cutting || String(item.operation || '').trim().toLowerCase().includes('laser')) && (
                                  <span style={{ color: '#2563EB' }} className="text-[11px] font-semibold block leading-tight">
                                    Operation: Laser Cutting
                                  </span>
                                )}
                              </div>
                              <div className="col-span-1 flex flex-col items-center">
                                <div className="text-xs text-slate-400 mb-0.5">
                                  {item.planned_qty !== null && item.planned_qty !== undefined && item.planned_qty !== ''
                                    ? (['NOS', 'PCS', 'SETS', 'NO', 'PC'].includes((item.uom || '').toUpperCase())
                                        ? Number(item.planned_qty).toFixed(0)
                                        : Number(item.planned_qty).toFixed(3))
                                    : (item.design_qty ? Number(item.design_qty).toFixed(0) : '-')}
                                  {' Nos'}
                                </div>
                                <div className="text-xs text-slate-600">
                                  Design Qty
                                </div>
                              </div>
                              {(() => {
                                const isItemBoughtOut = (item.material_type || '').toUpperCase().trim().includes('BOUGHT') || (item.drawing_no && String(item.drawing_no).toUpperCase().startsWith('BO-')) || (item.item_code && String(item.item_code).toUpperCase().startsWith('BO-'));
                                if (isItemBoughtOut) {
                                  return (
                                    <div className="col-span-2 flex gap-1">
                                      <input
                                        type="text"
                                        value=""
                                        placeholder="—"
                                        disabled={true}
                                        readOnly={true}
                                        className="w-full p-2 border border-slate-200 rounded text-xs text-center bg-slate-50 text-slate-400 cursor-not-allowed"
                                      />
                                      <div className="p-2 bg-slate-50 border border-slate-200 rounded text-xs text-slate-400 flex items-center justify-center min-w-[40px]">
                                        Nos
                                      </div>
                                    </div>
                                  );
                                }
                                return (
                                  <div className="col-span-2 flex gap-1">
                                    <input
                                      type="number"
                                      placeholder="Required"
                                      value={item.quantity !== undefined && item.quantity !== null && item.quantity !== '' ? item.quantity : (item.design_qty || '')}
                                      readOnly={lockRow}
                                      onChange={(e) => handleItemChange(idx, 'quantity', e.target.value === '' ? '' : (parseFloat(e.target.value) || 0))}
                                      className={`w-full p-2 border border-slate-200 rounded text-xs text-center focus:outline-none focus:ring-1 focus:ring-blue-500 ${lockRow ? 'bg-slate-50 cursor-not-allowed' : ''}`}
                                    />
                                    <div className="p-2 bg-slate-50 border border-slate-200 rounded text-xs  text-slate-500 flex items-center justify-center min-w-[40px]">
                                      {item.uom || 'Kg'}
                                    </div>
                                  </div>
                                );
                              })()}
                              {formData.rfq_id && (
                                <div className="col-span-1 flex items-center justify-center gap-1 pt-1">
                                  {isAlreadyAssigned ? (
                                    <span className="text-[10px] text-emerald-600 text-center leading-tight" title="Already sent to a vendor — edit the vendor quotation instead">Sent</span>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => setRfqEditingRows(prev => prev.includes(rowKey) ? prev.filter(k => k !== rowKey) : [...prev, rowKey])}
                                        className={`p-1.5 rounded transition-colors ${isRowEditing ? 'text-emerald-600 hover:bg-emerald-50' : 'text-blue-600 hover:bg-blue-50'}`}
                                        title={isRowEditing ? 'Done editing this drawing' : 'Edit this drawing'}
                                      >
                                        {isRowEditing ? <Check className="w-3.5 h-3.5" /> : <Pencil className="w-3.5 h-3.5" />}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          const res = await Swal.fire({
                                            title: 'Remove this drawing?',
                                            text: `${item.drawing_no || 'This line'} will not be sent to vendors in this RFQ.`,
                                            icon: 'warning',
                                            showCancelButton: true,
                                            confirmButtonText: 'Remove',
                                            confirmButtonColor: '#ef4444'
                                          });
                                          if (!res.isConfirmed) return;
                                          setItemVendorMap(prev => { const n = { ...prev }; delete n[item.id]; return n; });
                                          setRfqEditingRows(prev => prev.filter(k => k !== rowKey));
                                          handleRemoveItem(idx);
                                        }}
                                        className="p-1.5 text-red-500 hover:bg-red-50 rounded transition-colors"
                                        title="Remove this drawing"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </>
                                  )}
                                </div>
                              )}
                              {isRowEditing && (() => {
                                const prefix = linePrefixOf(item);
                                const { density, source } = resolveLineDensity(item);
                                const hasFormula = !!PREFIX_TO_CALC_SHAPE[prefix];
                                const nos = parseFloat(item.planned_qty) || 0;
                                const wpu = previewLineWeight(item);
                                return (
                                  <div className="mt-1 p-2 bg-white border border-blue-100 rounded" style={{ gridColumn: '1 / -1' }}>
                                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-1.5 text-[11px]">
                                      <span className="font-semibold text-blue-700">Edit size</span>
                                      <span className="font-mono text-slate-700">{formatDimensions(item) || '—'}</span>
                                      {item._dim_error ? (
                                        <span className="text-red-600 font-semibold">⚠️ {item._dim_error}</span>
                                      ) : !hasFormula ? (
                                        <span className="text-amber-700">No weight formula for this shape — enter Required manually.</span>
                                      ) : !(density > 0) ? (
                                        <span className="text-amber-700">Density not found — enter Required manually.</span>
                                      ) : (
                                        <span className="text-slate-600">
                                          Wt/pc <b>{wpu.toFixed(3)} kg</b>{nos > 0 ? <> × {nos} Nos = <b className="text-indigo-700">{(wpu * nos).toFixed(3)} kg</b></> : null}
                                          <span className="text-slate-400"> · density {density} ({source === 'line' ? 'line' : source})</span>
                                        </span>
                                      )}
                                    </div>
                                    <div className="max-w-xl">
                                      <LineDimensionEditor prefix={prefix} item={item} onPatch={(field, value) => patchRfqLineDim(idx, field, value)} />
                                    </div>
                                  </div>
                                );
                              })()}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs  text-slate-700 mb-1">Notes (Optional)</label>
                    <textarea
                      value={formData.notes}
                      onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                      placeholder="Add any notes"
                      className="w-full p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                      rows="3"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Select Drawing *</label>
                      <SearchableSelect
                        options={materialRequests.filter(mr => mr.drawing_no).map(mr => ({
                          label: `${mr.drawing_no} - ${mr.finished_good || 'No description'}`,
                          value: `MR-${mr.id}`
                        }))}
                        value={recordData.projectId || ''}
                        onChange={(e) => handleRecordProjectChange(e.target.value)}
                        placeholder="Search & Select Drawing No..."
                        allowCustom={false}
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Vendor *</label>
                      <select
                        value={recordData.vendorId || ''}
                        onChange={(e) => handleRecordVendorChange(e.target.value)}
                        className="w-full p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                        required
                        disabled={!recordData.projectId}
                      >
                        <option value="">-- Select a Vendor --</option>
                        {vendors.map(v => (
                          <option key={v.id} value={v.id}>{v.vendor_name}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {(() => {
                    const selectedMRDetails = materialRequests.find(mr => `MR-${mr.id}` === recordData.projectId);
                    if (!selectedMRDetails) return null;
                    return (
                      <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 grid grid-cols-2 md:grid-cols-4 gap-3 text-xs animate-in fade-in duration-300">
                        <div>
                          <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">Project No.</span>
                          <span className="text-xs font-semibold text-slate-700">{selectedMRDetails.project_name || '—'}</span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">Material Request</span>
                          <span className="text-xs font-semibold text-slate-700">{selectedMRDetails.mr_number || '—'}</span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">Drawing No.</span>
                          <span className="text-xs font-bold text-indigo-600">{selectedMRDetails.drawing_no || '—'}</span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">Finished Good</span>
                          <span className="text-xs text-slate-600 truncate block" title={selectedMRDetails.finished_good}>{selectedMRDetails.finished_good || '—'}</span>
                        </div>
                      </div>
                    );
                  })()}
                  <div className="grid grid-cols-2 gap-2">
                    <div className="grid grid-cols-4 gap-2">
                      <div className="bg-slate-50 p-2 rounded border border-slate-200">
                        <label className="block text-xs text-slate-500 mb-1 font-semibold">Subtotal</label>
                        <div className="text-sm font-semibold text-slate-700">{recordData.amount > 0 ? formatCurrency(recordData.amount) : '—'}</div>
                      </div>
                      <div className="bg-slate-50 p-2 rounded border border-slate-200">
                        <label className="block text-xs text-slate-500 mb-1 font-semibold">Overall GST (%)</label>
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="any"
                            value={recordData.gstPercentage !== undefined && recordData.gstPercentage !== null ? recordData.gstPercentage : 18}
                            onChange={(e) => {
                              const val = e.target.value === '' ? '' : Math.max(0, parseFloat(e.target.value) || 0);
                              setRecordData({ ...recordData, gstPercentage: val });
                            }}
                            className="w-full p-1 bg-white border border-slate-300 rounded text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                            placeholder="18"
                          />
                          <select
                            value={[0, 5, 12, 18, 28].includes(Number(recordData.gstPercentage)) ? Number(recordData.gstPercentage) : 'custom'}
                            onChange={(e) => {
                              if (e.target.value !== 'custom') {
                                setRecordData({ ...recordData, gstPercentage: parseFloat(e.target.value) });
                              }
                            }}
                            className="p-1 bg-slate-100 border border-slate-300 rounded text-xs text-slate-600 focus:outline-none cursor-pointer shrink-0"
                            title="Quick select standard GST rate"
                          >
                            <option value="custom">Preset</option>
                            <option value={0}>0%</option>
                            <option value={5}>5%</option>
                            <option value={12}>12%</option>
                            <option value={18}>18%</option>
                            <option value={28}>28%</option>
                          </select>
                        </div>
                      </div>
                      <div className="bg-slate-50 p-2 rounded border border-slate-200">
                        <label className="block text-xs text-slate-500 mb-1 font-semibold">GST ({recordData.gstPercentage !== undefined ? recordData.gstPercentage : 18}%)</label>
                        <div className="text-sm font-semibold text-slate-700">
                          {recordData.amount > 0 
                            ? formatCurrency(recordData.amount * ((recordData.gstPercentage !== undefined ? recordData.gstPercentage : 18) / 100)) 
                            : '—'}
                        </div>
                      </div>
                      <div className="bg-blue-50 p-2 rounded border border-blue-200">
                        <label className="block text-xs text-blue-600 mb-1 font-bold">Grand Total</label>
                        <div className="text-base font-bold text-blue-900">
                          {recordData.amount > 0 
                            ? formatCurrency(recordData.amount * (1 + (recordData.gstPercentage !== undefined ? recordData.gstPercentage : 18) / 100)) 
                            : '—'}
                        </div>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2 mt-2">
                      <div>
                        <label className="block text-xs   text-slate-700 mb-1">Valid Until</label>
                        <input
                          type="date"
                          value={recordData.validUntil}
                          onChange={(e) => setRecordData({ ...recordData, validUntil: e.target.value })}
                          className="w-full p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Attach Vendor PDF(s)</label>
                        <input
                          type="file"
                          accept="application/pdf"
                          multiple
                          onChange={handleRecordFileChange}
                          className="w-full p-1 border border-slate-200 rounded text-xs  focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        {recordFiles.length > 0 && (
                          <div className="mt-2 max-h-[120px] overflow-y-auto space-y-1 p-1.5 border border-slate-100 rounded bg-slate-50">
                            {recordFiles.map((file, idx) => (
                              <div key={idx} className="flex items-center justify-between p-1 bg-white border border-slate-200 rounded text-[11px] font-mono">
                                <span className="truncate max-w-[180px]" title={file.name}>{file.name}</span>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span className="text-[9px] text-slate-400 font-sans">({(file.size / 1024).toFixed(1)} KB)</span>
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveRecordFile(idx)}
                                    className="text-red-500 hover:text-red-700 transition-colors p-0.5"
                                    title="Remove attachment"
                                  >
                                    ✕
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  <div>
                    <div className="flex justify-between items-center my-2">
                      <div className="flex items-center gap-2">
                        <label className="block text-sm  text-slate-700">Line Items</label>
                        {recordData.received_pdf_path && (
                          <button
                            type="button"
                            onClick={handleParseReceivedPDF}
                            className="flex items-center gap-1.5 p-2  bg-emerald-50 text-emerald-700text-xs   rounded  border border-emerald-200 hover:bg-emerald-100 transition-all"
                            title="Extract rates and quantities from the PDF received via email"
                          >
                            <FileText className="w-3 h-3" />
                            Auto-fill from Email PDF
                          </button>
                        )}
                      </div>
                      {/* <button
                        type="button"
                        onClick={handleRecordAddEmptyItem}
                        className="p-2  bg-blue-600 text-white text-xs rounded  hover:bg-blue-700"
                      >
                        + Add Item
                      </button> */}
                    </div>

                    <div className="border rounded  overflow-visible">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-50 border-b border-slate-200">
                          <tr>
                            <th className="p-2  text-slate-600" style={{ width: '150px' }}>ITEM ID</th>
                            <th className="p-2  text-slate-600">MATERIAL NAME</th>
                            <th className="p-2  text-slate-600" style={{ width: '100px' }}>TYPE</th>
                            <th className="p-2  text-slate-600" style={{ width: '140px' }}>LASER CUTTING</th>
                            <th className="p-2 text-center  text-slate-600" style={{ width: '80px' }}>Design Qty</th>
                            <th className="p-2 text-center  text-slate-600" style={{ width: '100px' }}>Required</th>
                            <th className="p-2 text-center  text-slate-600" style={{ width: '120px' }}>
                              {recordData.items.some(i => i.laser_cutting === "With Material" || i.laser_cutting === "Without Material" || i.laser_cutting === "WITH_MATERIAL" || i.laser_cutting === "WITHOUT_MATERIAL") ? 'UNIT RATE (₹/Nos)' : 'UNIT RATE (₹/Kg)'}
                            </th>
                            <th className="p-2 text-right  text-slate-600" style={{ width: '100px' }}>AMOUNT</th>
                            <th className="p-2  text-slate-600" style={{ width: '170px' }}>DESCRIPTION</th>
                            <th className="p-2 text-center" style={{ width: '40px' }}></th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {recordData.items.length === 0 ? (
                            <tr>
                              <td colSpan="10" className="px-3 py-8 text-center text-slate-400">
                                Select a project and vendor to load items, or add manually.
                              </td>
                            </tr>
                          ) : (
                            recordData.items.map((item, idx) => {
                              const isLaserCutting = item.laser_cutting === "With Material" || item.laser_cutting === "Without Material" || item.laser_cutting === "WITH_MATERIAL" || item.laser_cutting === "WITHOUT_MATERIAL";
                              const effectiveQty = isLaserCutting
                                ? (parseFloat(item.planned_qty !== null && item.planned_qty !== undefined && item.planned_qty !== '' ? item.planned_qty : item.design_qty) || 0)
                                : (parseFloat(item.required_weight !== null && item.required_weight !== undefined && item.required_weight !== '' ? item.required_weight : item.quantity) || 0);
                              const itemAmount = effectiveQty * (parseFloat(item.unit_rate) || 0);

                              return (
                                <React.Fragment key={idx}>
                                <tr className="hover:bg-slate-50">
                                  <td className="p-2">
                                    <div className="relative">
                                      <input
                                        type="text"
                                        value={item.drawing_no || item.item_code || ''}
                                        onChange={(e) => handleRecordItemChange(idx, 'drawing_no', e.target.value)}
                                        className="w-full px-2 py-1 border border-transparent hover:border-slate-200 focus:border-blue-500 rounded outline-none transition-all"
                                        placeholder="Drawing..."
                                      />
                                    </div>
                                  </td>
                                  <td className="p-2">
                                    <div className="min-w-[200px]">
                                      <SearchableSelect
                                        options={stockItems}
                                        value={item.item_code || item.material_name || ''}
                                        onChange={(e) => {
                                          const selected = stockItems.find(i => i.item_code === e.target.value);
                                          handleRecordItemChange(idx, 'item_code', e.target.value);
                                          handleRecordItemChange(idx, 'material_name', selected?.material_name || e.target.value);
                                          handleRecordItemChange(idx, 'material_type', selected?.material_type || item.material_type);
                                          if (selected?.unit) {
                                            handleRecordItemChange(idx, 'uom', selected.unit);
                                          }
                                          // a line that already has dimensions keeps them; stock dimensions only fill an empty line
                                          const lineHasDims = [item.length, item.width, item.thickness, item.diameter, item.outer_diameter].some(v => parseFloat(v) > 0);
                                          if (!lineHasDims) {
                                            if (selected?.length) handleRecordItemChange(idx, 'length', selected.length);
                                            if (selected?.width) handleRecordItemChange(idx, 'width', selected.width);
                                            if (selected?.thickness) handleRecordItemChange(idx, 'thickness', selected.thickness);
                                            if (selected?.diameter) handleRecordItemChange(idx, 'diameter', selected.diameter);
                                            if (selected?.outer_diameter) handleRecordItemChange(idx, 'outer_diameter', selected.outer_diameter);
                                          }
                                          if (selected?.density) handleRecordItemChange(idx, 'density', selected.density);
                                          if (selected?.weight_per_unit) handleRecordItemChange(idx, 'weight_per_unit', selected.weight_per_unit);
                                          if (!lineHasDims && (selected?.shape_type || selected?.shape_name)) {
                                            handleRecordItemChange(idx, 'shape_type', selected.shape_type || selected.shape_name);
                                            handleRecordItemChange(idx, 'shape_name', selected.shape_name || selected.shape_type);
                                          }
                                        }}
                                        placeholder="Select Item"
                                        labelField="material_name"
                                        valueField="item_code"
                                        subLabelField="item_code"
                                        allowCustom={true}
                                      />
                                    </div>
                                    {item.item_code && item.item_code !== item.drawing_no && (
                                      <div className="px-2 text-xs text-slate-400   truncate max-w-[150px]">
                                        Code: {item.item_code}
                                      </div>
                                    )}
                                    {formatDimensions(item) && (
                                      <div className="px-2 text-[10px] text-slate-500 mt-0.5 font-mono">
                                        {formatDimensions(item)}
                                      </div>
                                    )}
                                  </td>
                                  <td className="p-2">
                                    <input
                                      type="text"
                                      value={item.material_type}
                                      onChange={(e) => handleRecordItemChange(idx, 'material_type', e.target.value)}
                                      className="w-full px-2 py-1 border border-transparent hover:border-slate-200 focus:border-blue-500 rounded outline-none transition-all"
                                      placeholder="Type..."
                                    />
                                  </td>
                                  <td className="p-2">
                                    <select
                                      value={item.laser_cutting || ''}
                                      onChange={(e) => handleRecordItemChange(idx, 'laser_cutting', e.target.value)}
                                      className="w-full px-2 py-1 border border-slate-200 focus:border-blue-500 rounded outline-none text-xs bg-white cursor-pointer"
                                    >
                                      <option value="">Select</option>
                                      <option value="With Material">With Material</option>
                                      <option value="Without Material">Without Material</option>
                                    </select>
                                    {(item.laser_cutting || String(item.operation || '').trim().toLowerCase().includes('laser')) && (
                                      <span style={{ color: '#2563EB' }} className="text-[11px] font-semibold block mt-0.5 leading-tight">
                                        Operation: Laser Cutting
                                      </span>
                                    )}
                                  </td>
                                  <td className="p-2 text-center">
                                    <input
                                      type="number"
                                      value={item.planned_qty === null || item.planned_qty === undefined ? '' : item.planned_qty}
                                      onChange={(e) => handleRecordItemChange(idx, 'planned_qty', e.target.value === '' ? null : parseFloat(e.target.value))}
                                      className="w-16 p-1 border border-slate-200 rounded text-xs text-center focus:outline-none focus:ring-1 focus:ring-blue-500 font-medium text-slate-700"
                                      placeholder="0"
                                    />
                                    <div className="text-[9px] text-slate-400 mt-1">
                                      Nos
                                    </div>
                                  </td>
                                  <td className="p-2">
                                    {(() => {
                                      const isItemBoughtOut = (item.material_type || '').toUpperCase().trim().includes('BOUGHT') || (item.drawing_no && String(item.drawing_no).toUpperCase().startsWith('BO-')) || (item.item_code && String(item.item_code).toUpperCase().startsWith('BO-'));
                                      if (isItemBoughtOut) {
                                        return (
                                          <div className="flex flex-col items-center gap-1">
                                            <input
                                              type="text"
                                              value=""
                                              placeholder="—"
                                              disabled={true}
                                              readOnly={true}
                                              className="w-full px-2 py-1 border border-slate-200 rounded text-center text-xs bg-slate-50 text-slate-400 cursor-not-allowed"
                                            />
                                            <div className="text-[9px] text-slate-400">
                                              Nos
                                            </div>
                                          </div>
                                        );
                                      }
                                      return (
                                        <div className="flex flex-col items-center gap-1">
                                          <input
                                            type="number"
                                            value={item.required_weight !== undefined && item.required_weight !== null && item.required_weight !== '' ? item.required_weight : (item.quantity !== undefined && item.quantity !== null && item.quantity !== '' ? item.quantity : (item.design_qty || ''))}
                                            onChange={(e) => handleRecordItemChange(idx, 'required_weight', e.target.value === '' ? '' : (parseFloat(e.target.value) || 0))}
                                            className="w-full px-2 py-1 border border-transparent hover:border-slate-200 focus:border-blue-500 rounded outline-none transition-all text-center  text-indigo-600"
                                            placeholder="0.000"
                                          />
                                          <div className="text-[9px] text-slate-400 ">
                                            {item.uom || 'Kg'}
                                          </div>
                                        </div>
                                      );
                                    })()}
                                  </td>
                                  <td className="p-2">
                                    <input
                                      type="number"
                                      value={item.unit_rate || ''}
                                      onChange={(e) => handleRecordItemChange(idx, 'unit_rate', parseFloat(e.target.value) || 0)}
                                      className={`w-full px-2 py-1 border rounded text-center outline-none focus:ring-1 focus:ring-blue-500 font-medium ${rateCheckRecord && !(parseFloat(item.unit_rate) > 0) ? 'border-red-500 bg-red-50' : 'border-slate-200'}`}
                                      title={rateCheckRecord && !(parseFloat(item.unit_rate) > 0) ? 'Unit Rate is required' : undefined}
                                      placeholder="0"
                                    />
                                  </td>
                                  <td className="p-2 text-right text-slate-700 font-medium">
                                    {itemAmount > 0 ? formatCurrency(itemAmount) : '—'}
                                  </td>
                                  <td className="p-2">
                                    {/* Description for this drawing (carried over from the RFQ if one was added) — shown in brackets in the PDF */}
                                    <textarea
                                      rows={2}
                                      maxLength={500}
                                      placeholder="( Description )"
                                      title={`Description / note for ${item.drawing_no || item.item_code || 'this drawing'} — shown in brackets in the PDF`}
                                      value={item.item_note || ''}
                                      onChange={(e) => handleRecordItemChange(idx, 'item_note', e.target.value)}
                                      className="w-full px-2 py-1 border border-slate-200 rounded text-xs outline-none focus:ring-1 focus:ring-blue-500 resize-none leading-snug"
                                    />
                                  </td>
                                  <td className="p-2 text-center">
                                    <div className="flex items-center justify-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => (recordEditingRows.includes(idx) ? saveRecordLineSize(idx) : setRecordEditingRows(prev => [...prev, idx]))}
                                        className={`p-1 rounded transition-colors ${recordEditingRows.includes(idx) ? 'text-emerald-600 hover:bg-emerald-50' : 'text-blue-600 hover:bg-blue-50'}`}
                                        title={recordEditingRows.includes(idx) ? 'Save this line size' : 'Edit size of this line'}
                                      >
                                        {recordEditingRows.includes(idx) ? <Check className="w-4 h-4" /> : <Pencil className="w-4 h-4" />}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => { setRecordEditingRows(prev => prev.filter(k => k !== idx).map(k => (k > idx ? k - 1 : k))); handleRecordRemoveItem(idx); }}
                                        className="text-red-400 hover:text-red-600 transition-colors"
                                      >
                                        <Trash2 className="w-4 h-4" />
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                                {recordEditingRows.includes(idx) && (() => {
                                  const prefix = linePrefixOf(item);
                                  const { density, source } = resolveLineDensity(item);
                                  const hasFormula = !!PREFIX_TO_CALC_SHAPE[prefix];
                                  const nos = parseFloat(item.planned_qty) || 0;
                                  const wpu = previewLineWeight(item);
                                  return (
                                    <tr className="bg-blue-50/40">
                                      <td colSpan="11" className="p-2">
                                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-1.5 text-[11px]">
                                          <span className="font-semibold text-blue-700">Edit size</span>
                                          <span className="font-mono text-slate-700">{formatDimensions(item) || '—'}</span>
                                          {item._dim_error ? (
                                            <span className="text-red-600 font-semibold">⚠️ {item._dim_error}</span>
                                          ) : !hasFormula ? (
                                            <span className="text-amber-700">No weight formula for this shape — enter Required manually.</span>
                                          ) : !(density > 0) ? (
                                            <span className="text-amber-700">Density not found — enter Required manually.</span>
                                          ) : (
                                            <span className="text-slate-600">
                                              Wt/pc <b>{wpu.toFixed(3)} kg</b>{nos > 0 ? <> × {nos} Nos = <b className="text-indigo-700">{(wpu * nos).toFixed(3)} kg</b></> : null}
                                              <span className="text-slate-400"> · density {density} ({source === 'line' ? 'line' : source})</span>
                                            </span>
                                          )}
                                        </div>
                                        <div className="max-w-xl">
                                          <LineDimensionEditor prefix={prefix} item={item} onPatch={(field, value) => patchRecordLineDim(idx, field, value)} />
                                        </div>
                                      </td>
                                    </tr>
                                  );
                                })()}
                                </React.Fragment>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>

                    {recordData.items.length > 0 && (
                      <div className="mt-4 p-2 bg-blue-50 rounded flex flex-col gap-2 border border-blue-100">
                        <div className="flex justify-between items-center text-xs text-blue-600">
                          <span>Subtotal</span>
                          <span className="font-semibold">{recordData.amount > 0 ? formatCurrency(recordData.amount) : '—'}</span>
                        </div>
                        <div className="flex justify-between items-center text-xs text-emerald-600 border-t border-blue-100 pt-2">
                          <span>GST ({recordData.gstPercentage !== undefined ? recordData.gstPercentage : 18}%)</span>
                          <span className="font-semibold">
                            {recordData.amount > 0 
                              ? `+ ${formatCurrency(recordData.amount * ((recordData.gstPercentage !== undefined ? recordData.gstPercentage : 18) / 100))}` 
                              : '—'}
                          </span>
                        </div>
                        <div className="flex justify-between items-center border-t-2 border-blue-200 pt-2">
                          <span className="text-sm font-bold text-blue-800">Grand Total</span>
                          <span className="text-xl font-bold text-blue-900">
                            {recordData.amount > 0 
                              ? formatCurrency(recordData.amount * (1 + (recordData.gstPercentage !== undefined ? recordData.gstPercentage : 18) / 100)) 
                              : '—'}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs  text-slate-700 my-2">Notes (Optional)</label>
                    <textarea
                      value={recordData.notes}
                      onChange={(e) => setRecordData({ ...recordData, notes: e.target.value })}
                      placeholder="Add any notes from vendor response"
                      className="w-full p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                      rows="3"
                    />
                  </div>
                </>
              )}

              <div className="flex gap-2 justify-end pt-4 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    if (formData.rfq_id) {
                      setShowCreateModal(false);
                      setFormData({
                        vendorId: '',
                        vendorIds: [],
                        salesOrderId: '',
                        rfq_id: null,
                        validUntil: '',
                        notes: '',
                        items: [{ drawing_no: '', material_name: '', material_type: '', quantity: 0, uom: 'NOS', unit_rate: 0 }]
                      });
                      setItemVendorMap({});
                      navigate(`${deptPrefix}/quotations`);
                    } else {
                      navigate(`${deptPrefix}/quotations`);
                    }
                  }}
                  className="p-2  border border-slate-200 rounded text-xs  hover:bg-slate-50"
                >
                  Cancel
                </button>
                {activeTab === 'sent' && rfqEditMode && formData.rfq_id && (
                  <button
                    type="button"
                    onClick={handleUpdateRfq}
                    className="p-2 bg-green-600 text-white rounded text-xs hover:bg-green-700"
                    disabled={loading}
                    title="Save line changes (sizes, weight, Required) to this RFQ without sending it"
                  >
                    {loading ? 'Saving…' : 'Update Quotation'}
                  </button>
                )}
                {activeTab === 'sent' && !(rfqEditMode && formData.rfq_id) && (
                  <button
                    type="button"
                    onClick={(e) => {
                      if (formData.rfq_id) {
                        handleAssignSendSave('DRAFT');
                      } else {
                        handleCreateQuotation(e, 'DRAFT');
                      }
                    }}
                    className="p-2 border border-blue-600 text-blue-600 rounded text-xs hover:bg-blue-50"
                    disabled={loading}
                  >
                    Save as Draft
                  </button>
                )}
                {!(activeTab === 'sent' && rfqEditMode && formData.rfq_id) && (
                <button
                  type="button"
                  onClick={(e) => {
                    if (activeTab === 'sent') {
                      if (formData.rfq_id) {
                        handleAssignSendSave('SENT');
                      } else {
                        handleCreateQuotation(e, 'SENT');
                      }
                    } else {
                      handleRecordQuote(e);
                    }
                  }}
                  className="p-2  bg-green-600 text-white rounded text-xs  hover:bg-green-700"
                  disabled={loading}
                >
                  {activeTab === 'sent' ? 'Create & Send RFQ' : 'Record Quotation'}
                </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {showEmailModal && selectedQuotation && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-2">
          <div className="bg-white rounded  p-2 max-w-2xl w-full">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-md text-slate-900 text-xs">Send Quotation via Email</h3>
              <button
                onClick={() => {
                  setShowEmailModal(false);
                  fetchQuotations();
                  fetchStats();
                }}
                className="text-slate-500 text-xl "
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSendEmail} className="">
              <div>
                <label className="block text-xs  text-slate-700 mb-1">To</label>
                <input
                  type="email"
                  value={emailData.to}
                  onChange={(e) => setEmailData({ ...emailData, to: e.target.value })}
                  className="w-full p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                  required
                />
              </div>

              <div>
                <label className="block text-xs  text-slate-700 mb-1">Subject</label>
                <input
                  type="text"
                  value={emailData.subject}
                  onChange={(e) => setEmailData({ ...emailData, subject: e.target.value })}
                  className="w-full p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                  required
                />
              </div>

              <div>
                <label className="block text-xs  text-slate-700 mb-1">Message</label>
                <textarea
                  value={emailData.message}
                  onChange={(e) => setEmailData({ ...emailData, message: e.target.value })}
                  className="w-full p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                  rows="5"
                />
              </div>

              <div className="flex items-center gap-2 ">
                <input
                  type="checkbox"
                  id="attachPDF"
                  checked={emailData.attachPDF}
                  onChange={(e) => setEmailData({ ...emailData, attachPDF: e.target.checked })}
                  className="w-4 h-4 text-blue-600 rounded border-slate-300"
                />
                <label htmlFor="attachPDF" className="text-sm text-slate-700">Attach Quotation PDF</label>
              </div>
              <div className="flex gap-2 justify-end pt-4 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    setShowEmailModal(false);
                    fetchQuotations();
                    fetchStats();
                  }}
                  className="p-2  border border-slate-200 rounded text-xs  hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="p-2  bg-blue-600 text-white rounded text-xs  hover:bg-blue-700"
                >
                  Send Email
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showEditModal && selectedQuotation && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-2">
          <div className="bg-white rounded  p-2 max-w-5xl w-full max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-md text-slate-900 text-xs">Edit Quotation</h3>
              <button onClick={() => setShowEditModal(false)} className="text-slate-500 text-xl ">✕</button>
            </div>

            <form onSubmit={handleEditQuotation} className="">
              {/* Host Company Profile Details */}
              <div className="space-y-2 mb-6">
                <div className="flex items-center gap-2 border-b border-slate-100 pb-2">
                  <div className="p-1.5 bg-rose-50 text-rose-600 rounded">
                    <Building2 className="w-4 h-4" />
                  </div>
                  <h3 className="text-xs font-semibold text-slate-800">Host Billing Entity Details</h3>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-3">
                  <div className="flex flex-col md:flex-row gap-3 items-start md:items-center justify-between border-b border-slate-100 pb-2">
                    <div className="w-full md:max-w-md space-y-1">
                      <label className="text-[10px] text-slate-400 ml-1">Select Issuing Billing Profile *</label>
                      <select
                        className="w-full bg-slate-50 border border-slate-200 rounded p-1.5 text-xs focus:border-indigo-500 focus:bg-white outline-none transition-all text-slate-700 font-medium disabled:opacity-80 disabled:cursor-not-allowed"
                        value={editFormData.hostCompanyId || ''}
                        disabled={Boolean(editCompanySource) && (!editCompanySource.status || editCompanySource.status.locked)}
                        title={editCompanySource ? 'Company of the Sales Order for this Material Request. Use "Request Company Change" (Admin approval).' : undefined}
                        onChange={(e) => {
                          setEditFormData({ ...editFormData, hostCompanyId: e.target.value });
                        }}
                      >
                        <option value="">Select billing profile...</option>
                        {hostCompanies.map(h => (
                          <option key={h.id} value={h.id}>
                            {h.company_name} {h.status === 'ACTIVE' ? '(ACTIVE)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    {editCompanySource && (() => {
                      const st = editCompanySource.status;
                      const canRequest = st ? (st.locked && !st.pending && !(st.invoices?.length > 0)) : true;
                      return (
                        <button
                          type="button"
                          onClick={handleEditRequestCompanyChange}
                          disabled={!canRequest}
                          className="shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold border border-indigo-200 bg-white text-indigo-700 hover:bg-indigo-50 disabled:opacity-50 disabled:cursor-not-allowed"
                          title={!canRequest ? (st?.pending ? 'A company change is already pending Admin approval' : st?.invoices?.length ? 'An invoice exists for the Sales Order' : 'Company change applies to Customer PO based Sales Orders') : 'Ask Admin to change the Sales Order company'}
                        >
                          Request Company Change
                        </button>
                      );
                    })()}
                  </div>

                  {editCompanySource && (
                    <div className="text-[11px] px-2 py-1.5 rounded bg-indigo-50/60 border border-indigo-100 text-slate-600 space-y-0.5">
                      <div>🔒 Company from Sales Order <b>{editCompanySource.orderNo || '—'}</b>{editCompanySource.mrNumber ? <> (Material Request {editCompanySource.mrNumber})</> : null}: <b className="text-indigo-700">{editCompanySource.companyName}</b></div>
                      {editCompanySource.quoteCompanyId && editCompanySource.quoteCompanyId !== editCompanySource.companyId && (
                        <div className="text-amber-700">This quotation was saved under {(hostCompanies.find(h => String(h.id) === editCompanySource.quoteCompanyId) || {}).company_name || 'another company'}; saving updates it to the Sales Order company.</div>
                      )}
                      {editCompanySource.status?.pending && (
                        <div className="text-amber-700">⏳ Change to <b>{editCompanySource.status.pending.requested_company_name}</b> pending Admin approval</div>
                      )}
                      {!editCompanySource.status?.pending && editCompanySource.status?.latest?.status === 'REJECTED' && (
                        <div className="text-rose-600">Last request rejected: “{editCompanySource.status.latest.decision_remarks}”</div>
                      )}
                      {editCompanySource.status?.invoices?.length > 0 && (
                        <div className="text-slate-500">Invoice {editCompanySource.status.invoices.map(i => i.invoice_no).join(', ')} exists — company cannot be changed.</div>
                      )}
                    </div>
                  )}

                  {(() => {
                    const selectedEditHostCompany = hostCompanies.find(h => String(h.id) === String(editFormData.hostCompanyId));
                    if (!selectedEditHostCompany) return null;
                    return (
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs animate-in fade-in duration-300">
                        <div className="flex flex-col items-center justify-center p-2 bg-slate-50 rounded-lg border border-slate-100 text-center">
                          {selectedEditHostCompany.company_logo ? (
                            <img
                              src={getFileUrl(selectedEditHostCompany.company_logo)}
                              alt="Logo"
                              className="h-12 max-w-full object-contain mb-1 bg-white border border-slate-200 p-1 rounded shadow-sm"
                            />
                          ) : (
                            <div className="h-10 w-10 rounded-full bg-slate-200 border border-slate-300 flex items-center justify-center text-slate-500 font-bold text-sm mb-1">
                              {selectedEditHostCompany.company_name.charAt(0).toUpperCase()}
                            </div>
                          )}
                          <span className="text-[10px] font-bold text-slate-800 leading-tight truncate w-full">{selectedEditHostCompany.company_name}</span>
                          <span className={`text-[8px] mt-1 px-1.5 py-0.5 rounded-full font-semibold border ${selectedEditHostCompany.status === 'ACTIVE'
                            ? 'bg-emerald-50 border-emerald-100 text-emerald-600'
                            : 'bg-slate-100 border-slate-200 text-slate-500'
                            }`}>
                            {selectedEditHostCompany.status === 'ACTIVE' ? 'Active Global Billing' : 'Inactive'}
                          </span>
                        </div>

                        <div className="p-2 bg-slate-50 rounded-lg border border-slate-100 space-y-1">
                          <span className="text-[9px] text-slate-400 block font-semibold uppercase">Office & Contact Details</span>
                          <div className="text-[10px] text-slate-600 space-y-0.5 leading-normal">
                            <p className="font-semibold text-slate-700 whitespace-pre-line">{selectedEditHostCompany.company_address || '—'}</p>
                            {selectedEditHostCompany.contact_person && (
                              <p className="text-[9px] text-slate-500">
                                Contact Person: <span className="font-semibold text-slate-700">{selectedEditHostCompany.contact_person}</span>
                              </p>
                            )}
                            {selectedEditHostCompany.email && <p>Email: {selectedEditHostCompany.email}</p>}
                            {selectedEditHostCompany.phone && <p>Mobile: {selectedEditHostCompany.phone}</p>}
                            <div className="pt-1 flex flex-col gap-0.5 border-t border-slate-200 mt-1">
                              <p className="text-[9px] font-mono">GSTIN: <span className="font-bold text-slate-700">{selectedEditHostCompany.gstin || '—'}</span></p>
                              <p className="text-[9px] font-mono">PAN: <span className="font-bold text-slate-700">{selectedEditHostCompany.pan || '—'}</span></p>
                            </div>
                          </div>
                        </div>

                        <div className="p-2 bg-slate-50 rounded-lg border border-slate-100 space-y-1">
                          <span className="text-[9px] text-slate-400 block font-semibold uppercase">Bank Credentials</span>
                          <div className="text-[10px] text-slate-600 space-y-0.5 leading-normal font-mono">
                            <p className="font-semibold text-slate-700 font-sans">{selectedEditHostCompany.bank_name || '—'}</p>
                            <p>A/C: {selectedEditHostCompany.account_number || '—'}</p>
                            {selectedEditHostCompany.ifsc_code && (
                              <p>IFSC: {selectedEditHostCompany.ifsc_code.toUpperCase()}</p>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Vendor *</label>
                  <select
                    value={editFormData.vendorId || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, vendorId: e.target.value })}
                    className="w-full p-2 bg-slate-50 border border-slate-200 rounded text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 font-medium"
                  >
                    <option value="">Select Vendor...</option>
                    {vendors.map(v => (
                      <option key={v.id} value={v.id}>{v.vendor_name}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Valid Until</label>
                  <input
                    type="date"
                    value={editFormData.validUntil || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, validUntil: e.target.value })}
                    className="w-full p-2 bg-slate-50 border border-slate-200 rounded text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 font-medium"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Quotation Status *</label>
                  <select
                    value={editFormData.status || 'SENT'}
                    onChange={(e) => setEditFormData({ ...editFormData, status: e.target.value })}
                    className="w-full p-2 bg-slate-50 border border-slate-200 rounded text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 font-bold text-slate-800"
                  >
                    <option value="DRAFT">DRAFT</option>
                    <option value="SENT">SENT (Issued RFQ)</option>
                    <option value="RECEIVED">RECEIVED (Quoted)</option>
                    <option value="REJECTED">REJECTED</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Overall GST (%)</label>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step="any"
                      value={editFormData.gstPercentage !== undefined && editFormData.gstPercentage !== null ? editFormData.gstPercentage : 18}
                      onChange={(e) => {
                        const val = e.target.value === '' ? '' : Math.max(0, parseFloat(e.target.value) || 0);
                        setEditFormData({ ...editFormData, gstPercentage: val });
                      }}
                      className="w-full p-2 bg-white border border-slate-300 rounded text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      placeholder="18"
                    />
                    <select
                      value={[0, 5, 12, 18, 28].includes(Number(editFormData.gstPercentage)) ? Number(editFormData.gstPercentage) : 'custom'}
                      onChange={(e) => {
                        if (e.target.value !== 'custom') {
                          setEditFormData({ ...editFormData, gstPercentage: parseFloat(e.target.value) });
                        }
                      }}
                      className="p-2 bg-slate-100 border border-slate-300 rounded text-xs text-slate-600 focus:outline-none cursor-pointer shrink-0"
                      title="Quick select standard GST rate"
                    >
                      <option value="custom">Preset</option>
                      <option value={0}>0%</option>
                      <option value={5}>5%</option>
                      <option value={12}>12%</option>
                      <option value={18}>18%</option>
                      <option value={28}>28%</option>
                    </select>
                  </div>
                </div>
              </div>

              <div>
                <div className="flex justify-between items-center my-2">
                  <label className="block text-sm  text-slate-700">Line Items</label>
                  {/* <button
                    type="button"
                    onClick={() => {
                      setEditFormData({
                        ...editFormData,
                        items: [...editFormData.items, { drawing_no: '', material_name: '', material_type: '', design_qty: 0, quantity: 0, planned_qty: null, uom: 'NOS', unit_rate: 0 }]
                      });
                    }}
                    className="p-2  bg-blue-600 text-white text-xs rounded  hover:bg-blue-700"
                  >
                    + Add Item
                  </button> */}
                </div>
                {editFormData.items.length === 0 ? (
                  <p className="text-xs text-slate-500 p-2 text-center border border-dashed border-slate-200 rounded">
                    No items added yet.
                  </p>
                ) : (
                  <div className="space-y-2">
                    <div className="grid grid-cols-12 gap-2 pb-2 border-b border-slate-100 text-xs   text-slate-500  " style={{ gridTemplateColumns: 'repeat(14, minmax(0, 1fr))' }}>
                      {activeTab === 'sent' ? (
                        <>
                          <div className="col-span-2">Drawing No</div>
                          <div className="col-span-2">Material Name</div>
                          <div className="col-span-1">Type</div>
                          <div className="col-span-2">Laser Cutting</div>
                          <div className="col-span-2 text-center">Design Qty</div>
                          <div className="col-span-2 text-center">Required</div>
                          <div className="col-span-2">Description</div>
                          <div className="col-span-1"></div>
                        </>
                      ) : (
                        <>
                          <div className="col-span-2">Drawing No</div>
                          <div className="col-span-2">Material Name</div>
                          <div className="col-span-1">Type</div>
                          <div className="col-span-2">Laser Cutting</div>
                          <div className="col-span-1 text-center">Design Qty</div>
                          <div className="col-span-1 text-center">Quoted Qty</div>
                          <div className="col-span-1 text-center">
                            {editFormData.items.some(i => i.laser_cutting === "With Material" || i.laser_cutting === "Without Material" || i.laser_cutting === "WITH_MATERIAL" || i.laser_cutting === "WITHOUT_MATERIAL") ? 'UNIT RATE (₹/Nos)' : 'UNIT RATE (₹/Kg)'}
                          </div>
                          <div className="col-span-1 text-right">Amount</div>
                          <div className="col-span-2">Description</div>
                          <div className="col-span-1"></div>
                        </>
                      )}
                    </div>
                    {editFormData.items.map((item, idx) => {
                      const isLaserCutting = item.laser_cutting === "With Material" || item.laser_cutting === "Without Material" || item.laser_cutting === "WITH_MATERIAL" || item.laser_cutting === "WITHOUT_MATERIAL";
                      const effectiveQty = isLaserCutting
                        ? (parseFloat(item.planned_qty !== null && item.planned_qty !== undefined && item.planned_qty !== '' ? item.planned_qty : item.design_qty) || 0)
                        : (parseFloat(item.required_weight !== null && item.required_weight !== undefined && item.required_weight !== '' ? item.required_weight : item.quantity) || 0);
                      const itemAmount = effectiveQty * (parseFloat(item.unit_rate) || 0);

                      return (
                      <div key={idx} className="grid grid-cols-12 gap-2 items-start py-1" style={{ gridTemplateColumns: 'repeat(14, minmax(0, 1fr))' }}>
                        {activeTab === 'sent' ? (
                          <>
                            <input
                              type="text"
                              placeholder="Drawing No"
                              value={item.drawing_no}
                              onChange={(e) => {
                                const newItems = [...editFormData.items];
                                newItems[idx].drawing_no = e.target.value;
                                newItems[idx].material_type = getCorrectMaterialType(e.target.value, newItems[idx].material_type);
                                setEditFormData({ ...editFormData, items: newItems });
                              }}
                              className="col-span-2 p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
                            />
                            <div className="col-span-2 flex flex-col">
                              <SearchableSelect
                                options={stockItems}
                                value={item.item_code || ''}
                                onChange={(e) => {
                                  const selected = stockItems.find(i => i.item_code === e.target.value);
                                  const newItems = [...editFormData.items];
                                  newItems[idx].item_code = e.target.value;
                                  newItems[idx].material_name = selected?.material_name || e.target.value;
                                  newItems[idx].material_type = selected?.material_type || newItems[idx].material_type;
                                  if (selected?.unit) {
                                    newItems[idx].uom = selected.unit;
                                  }
                                  // a line that already has dimensions keeps them; stock dimensions only fill an empty line
                                  const lineHasDims = [newItems[idx].length, newItems[idx].width, newItems[idx].thickness, newItems[idx].diameter, newItems[idx].outer_diameter].some(v => parseFloat(v) > 0);
                                  if (!lineHasDims) {
                                    if (selected?.length) newItems[idx].length = selected.length;
                                    if (selected?.width) newItems[idx].width = selected.width;
                                    if (selected?.thickness) newItems[idx].thickness = selected.thickness;
                                    if (selected?.diameter) newItems[idx].diameter = selected.diameter;
                                    if (selected?.outer_diameter) newItems[idx].outer_diameter = selected.outer_diameter;
                                  }
                                  if (selected?.density) newItems[idx].density = selected.density;
                                  if (selected?.weight_per_unit) newItems[idx].weight_per_unit = selected.weight_per_unit;
                                  if (!lineHasDims && (selected?.shape_type || selected?.shape_name)) {
                                    newItems[idx].shape_type = selected.shape_type || selected.shape_name;
                                    newItems[idx].shape_name = selected.shape_name || selected.shape_type;
                                  }
                                  setEditFormData({ ...editFormData, items: newItems });
                                }}
                                placeholder="Select Item"
                                labelField="material_name"
                                valueField="item_code"
                                subLabelField="item_code"
                                allowCustom={true}
                              />
                              {formatDimensions(item) && (
                                <div className="flex flex-wrap gap-x-2 gap-y-1 mt-1 opacity-70 font-mono text-[10px] text-slate-500">
                                  {formatDimensions(item)}
                                </div>
                              )}
                            </div>
                            <input
                              type="text"
                              placeholder="Type"
                              value={item.material_type}
                              onChange={(e) => {
                                const newItems = [...editFormData.items];
                                newItems[idx].material_type = e.target.value;
                                setEditFormData({ ...editFormData, items: newItems });
                              }}
                              className="col-span-1 p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
                            />
                            <div className="col-span-2 space-y-0.5">
                              <select
                                value={item.laser_cutting || ''}
                                onChange={(e) => {
                                  const newItems = [...editFormData.items];
                                  newItems[idx].laser_cutting = e.target.value;
                                  setEditFormData({ ...editFormData, items: newItems });
                                }}
                                className="w-full p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer bg-white"
                              >
                                <option value="">Select</option>
                                <option value="With Material">With Material</option>
                                <option value="Without Material">Without Material</option>
                              </select>
                              {(item.laser_cutting || String(item.operation || '').trim().toLowerCase().includes('laser')) && (
                                <span style={{ color: '#2563EB' }} className="text-[11px] font-semibold block leading-tight">
                                  Operation: Laser Cutting
                                </span>
                              )}
                            </div>
                            <div className="col-span-2 flex flex-col items-center">
                              <input
                                type="number"
                                value={item.planned_qty === null || item.planned_qty === undefined ? '' : item.planned_qty}
                                onChange={(e) => {
                                  const newItems = [...editFormData.items];
                                  newItems[idx].planned_qty = e.target.value === '' ? null : parseFloat(e.target.value);
                                  setEditFormData({ ...editFormData, items: newItems });
                                }}
                                className="w-full p-2 border border-slate-200 rounded text-xs text-center focus:outline-none focus:ring-1 focus:ring-blue-500 font-medium text-slate-700"
                                placeholder="0"
                              />
                              <div className="text-[9px] text-slate-400 mt-0.5">
                                Nos
                              </div>
                            </div>
                            <div className="col-span-2 flex flex-col items-center">
                              <input
                                type="number"
                                placeholder="Qty"
                                value={item.quantity !== undefined && item.quantity !== null && item.quantity !== '' ? item.quantity : (item.required_weight || item.design_qty || '')}
                                onChange={(e) => {
                                  const newItems = [...editFormData.items];
                                  const val = e.target.value === '' ? '' : (parseFloat(e.target.value) || 0);
                                  newItems[idx].quantity = val;
                                  newItems[idx].required_weight = val;
                                  setEditFormData({ ...editFormData, items: newItems });
                                }}
                                className="w-full p-2 border border-slate-200 rounded text-xs text-center focus:outline-none focus:ring-1 focus:ring-blue-500"
                              />
                              <span className="text-xs  text-slate-400 mt-0.5 ">{item.uom || 'Kg'}</span>
                            </div>
                          </>
                        ) : (
                          <>
                            <input
                              type="text"
                              placeholder="Drawing No"
                              value={item.drawing_no}
                              onChange={(e) => {
                                const newItems = [...editFormData.items];
                                newItems[idx].drawing_no = e.target.value;
                                newItems[idx].material_type = getCorrectMaterialType(e.target.value, newItems[idx].material_type);
                                setEditFormData({ ...editFormData, items: newItems });
                              }}
                              className="col-span-2 p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
                            />
                            <div className="col-span-2 flex flex-col">
                              <SearchableSelect
                                options={stockItems}
                                value={item.item_code || item.material_name || ''}
                                onChange={(e) => {
                                  const selected = stockItems.find(i => i.item_code === e.target.value);
                                  const newItems = [...editFormData.items];
                                  newItems[idx].item_code = e.target.value;
                                  newItems[idx].material_name = selected?.material_name || e.target.value;
                                  newItems[idx].material_type = selected?.material_type || newItems[idx].material_type;
                                  if (selected?.unit) {
                                    newItems[idx].uom = selected.unit;
                                  }
                                  // a line that already has dimensions keeps them; stock dimensions only fill an empty line
                                  const lineHasDims = [newItems[idx].length, newItems[idx].width, newItems[idx].thickness, newItems[idx].diameter, newItems[idx].outer_diameter].some(v => parseFloat(v) > 0);
                                  if (!lineHasDims) {
                                    if (selected?.length) newItems[idx].length = selected.length;
                                    if (selected?.width) newItems[idx].width = selected.width;
                                    if (selected?.thickness) newItems[idx].thickness = selected.thickness;
                                    if (selected?.diameter) newItems[idx].diameter = selected.diameter;
                                    if (selected?.outer_diameter) newItems[idx].outer_diameter = selected.outer_diameter;
                                  }
                                  if (selected?.density) newItems[idx].density = selected.density;
                                  if (selected?.weight_per_unit) newItems[idx].weight_per_unit = selected.weight_per_unit;
                                  if (!lineHasDims && (selected?.shape_type || selected?.shape_name)) {
                                    newItems[idx].shape_type = selected.shape_type || selected.shape_name;
                                    newItems[idx].shape_name = selected.shape_name || selected.shape_type;
                                  }
                                  setEditFormData({ ...editFormData, items: newItems });
                                }}
                                placeholder="Select Item"
                                labelField="material_name"
                                valueField="item_code"
                                subLabelField="item_code"
                                allowCustom={true}
                              />
                              {formatDimensions(item) && (
                                <div className="flex flex-wrap gap-x-2 gap-y-1 mt-1 opacity-70 font-mono text-[10px] text-slate-500">
                                  {formatDimensions(item)}
                                </div>
                              )}
                            </div>
                            <input
                              type="text"
                              placeholder="Type"
                              value={item.material_type}
                              onChange={(e) => {
                                const newItems = [...editFormData.items];
                                newItems[idx].material_type = e.target.value;
                                setEditFormData({ ...editFormData, items: newItems });
                              }}
                              className="col-span-1 p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
                            />
                            <div className="col-span-2 space-y-0.5">
                              <select
                                value={item.laser_cutting || ''}
                                onChange={(e) => {
                                  const newItems = [...editFormData.items];
                                  newItems[idx].laser_cutting = e.target.value;
                                  setEditFormData({ ...editFormData, items: newItems });
                                }}
                                className="w-full p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer bg-white"
                              >
                                <option value="">Select</option>
                                <option value="With Material">With Material</option>
                                <option value="Without Material">Without Material</option>
                              </select>
                              {(item.laser_cutting || String(item.operation || '').trim().toLowerCase().includes('laser')) && (
                                <span style={{ color: '#2563EB' }} className="text-[11px] font-semibold block leading-tight">
                                  Operation: Laser Cutting
                                </span>
                              )}
                            </div>
                            <div className="col-span-1 flex flex-col items-center">
                              <input
                                type="number"
                                value={item.planned_qty === null || item.planned_qty === undefined ? '' : item.planned_qty}
                                onChange={(e) => {
                                  const newItems = [...editFormData.items];
                                  newItems[idx].planned_qty = e.target.value === '' ? null : parseFloat(e.target.value);
                                  setEditFormData({ ...editFormData, items: newItems });
                                }}
                                className="w-full p-2 border border-slate-200 rounded text-xs text-center focus:outline-none focus:ring-1 focus:ring-blue-500 font-medium text-slate-700"
                                placeholder="0"
                              />
                              <div className="text-[9px] text-slate-400 mt-0.5">
                                Nos
                              </div>
                            </div>
                            {(() => {
                              const isItemBoughtOut = (item.material_type || '').toUpperCase().trim().includes('BOUGHT') || (item.drawing_no && String(item.drawing_no).toUpperCase().startsWith('BO-')) || (item.item_code && String(item.item_code).toUpperCase().startsWith('BO-'));
                              if (isItemBoughtOut) {
                                return (
                                  <div className="col-span-1 flex flex-col items-center">
                                    <input
                                      type="text"
                                      value=""
                                      placeholder="—"
                                      disabled={true}
                                      readOnly={true}
                                      className="w-full p-2 border border-slate-200 rounded text-xs text-center bg-slate-50 text-slate-400 cursor-not-allowed"
                                    />
                                    <div className="text-[9px] text-slate-400 mt-0.5">
                                      Nos
                                    </div>
                                  </div>
                                );
                              }
                              return (
                                <div className="col-span-1 flex flex-col items-center">
                                  <input
                                    type="number"
                                    placeholder="Qty"
                                    value={item.required_weight !== undefined && item.required_weight !== null && item.required_weight !== '' ? item.required_weight : (item.quantity !== undefined && item.quantity !== null && item.quantity !== '' ? item.quantity : (item.design_qty || ''))}
                                    onChange={(e) => {
                                      const newItems = [...editFormData.items];
                                      const val = e.target.value === '' ? '' : (parseFloat(e.target.value) || 0);
                                      newItems[idx].required_weight = val;
                                      newItems[idx].quantity = val;
                                      setEditFormData({ ...editFormData, items: newItems });
                                    }}
                                    className="w-full p-2 border border-slate-200 rounded text-xs text-center focus:outline-none focus:ring-1 focus:ring-blue-500"
                                  />
                                  <div className="text-[9px] text-slate-400 mt-0.5">
                                    {item.uom || 'Kg'}
                                  </div>
                                </div>
                              );
                            })()}
                            <input
                              type="number"
                              placeholder="Rate"
                              value={item.unit_rate}
                              onChange={(e) => {
                                const newItems = [...editFormData.items];
                                newItems[idx].unit_rate = parseFloat(e.target.value) || 0;
                                setEditFormData({ ...editFormData, items: newItems });
                              }}
                              className={`col-span-1 p-2 border rounded text-xs text-center focus:outline-none focus:ring-1 focus:ring-blue-500 font-medium ${rateCheckEdit && !(parseFloat(item.unit_rate) > 0) ? 'border-red-500 bg-red-50' : 'border-slate-200'}`}
                              title={rateCheckEdit && !(parseFloat(item.unit_rate) > 0) ? 'Unit Rate is required' : undefined}
                            />
                            <div className="col-span-1 text-right text-xs text-slate-700 pt-2 font-medium">
                              {itemAmount > 0 ? formatCurrency(itemAmount) : '—'}
                            </div>
                          </>
                        )}
                        {/* Description for this drawing — printed in brackets ( ) in the Description column of the quotation PDF */}
                        <div className="col-span-2 flex flex-col">
                          <textarea
                            rows={2}
                            maxLength={500}
                            placeholder="( Description )"
                            title={`Description / note for ${item.drawing_no || 'this drawing'} — shown in brackets in the PDF`}
                            value={item.item_note || ''}
                            onChange={(e) => {
                              const newItems = [...editFormData.items];
                              newItems[idx] = { ...newItems[idx], item_note: e.target.value };
                              setEditFormData({ ...editFormData, items: newItems });
                            }}
                            className="w-full p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500 resize-none leading-snug"
                          />
                        </div>
                        <div className="col-span-1 flex justify-center items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => setEditDimRows(prev => prev.includes(idx) ? prev.filter(k => k !== idx) : [...prev, idx])}
                            className={`p-1.5 rounded transition-colors ${editDimRows.includes(idx) ? 'text-emerald-600 hover:bg-emerald-50' : 'text-blue-600 hover:bg-blue-50'}`}
                            title={editDimRows.includes(idx) ? 'Done editing size' : 'Edit size of this line'}
                          >
                            {editDimRows.includes(idx) ? <Check className="w-3.5 h-3.5" /> : <Pencil className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const newItems = editFormData.items.filter((_, i) => i !== idx);
                              setEditDimRows(prev => prev.filter(k => k !== idx).map(k => (k > idx ? k - 1 : k)));
                              setEditFormData({ ...editFormData, items: newItems });
                            }}
                            className="p-1.5 text-red-500 hover:bg-red-50 rounded transition-colors"
                          >
                            ✕
                          </button>
                        </div>
                        {editDimRows.includes(idx) && (() => {
                          const prefix = linePrefixOf(item);
                          const { density, source } = resolveLineDensity(item);
                          const hasFormula = !!PREFIX_TO_CALC_SHAPE[prefix];
                          const nos = parseFloat(item.planned_qty) || 0;
                          const wpu = previewLineWeight(item);
                          const req = activeTab === 'sent' ? item.design_qty : item.required_weight;
                          return (
                            <div className="p-2 bg-blue-50/40 border border-blue-100 rounded" style={{ gridColumn: '1 / -1' }}>
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-1.5 text-[11px]">
                                <span className="font-semibold text-blue-700">Edit size</span>
                                <span className="font-mono text-slate-700">{formatDimensions(item) || '—'}</span>
                                {item._dim_error ? (
                                  <span className="text-red-600 font-semibold">⚠️ {item._dim_error}</span>
                                ) : !hasFormula ? (
                                  <span className="text-amber-700">No weight formula for this shape — enter the quantity manually.</span>
                                ) : !(density > 0) ? (
                                  <span className="text-amber-700">Density not found — enter the quantity manually.</span>
                                ) : (
                                  <span className="text-slate-600">
                                    Wt/pc <b>{wpu.toFixed(3)} kg</b>{nos > 0 ? <> × {nos} Nos = <b className="text-indigo-700">{(wpu * nos).toFixed(3)} kg</b></> : null}
                                    <span className="text-slate-400"> · density {density} ({source === 'line' ? 'line' : source})</span>
                                  </span>
                                )}
                              </div>
                              <div className="max-w-xl">
                                <LineDimensionEditor prefix={prefix} item={item} onPatch={(field, value) => patchEditLineDim(idx, field, value)} />
                              </div>
                            </div>
                          );
                        })()}
                      </div>
                      );
                    })}
                  </div>
                )}

                {editFormData.items.length > 0 && (() => {
                  const editSubtotal = editFormData.items.reduce((sum, item) => {
                    const isLaserCutting = item.laser_cutting === "With Material" || item.laser_cutting === "Without Material" || item.laser_cutting === "WITH_MATERIAL" || item.laser_cutting === "WITHOUT_MATERIAL";
                    const qty = isLaserCutting
                      ? (parseFloat(item.planned_qty !== null && item.planned_qty !== undefined && item.planned_qty !== '' ? item.planned_qty : item.design_qty) || 0)
                      : (parseFloat(item.required_weight !== null && item.required_weight !== undefined && item.required_weight !== '' ? item.required_weight : item.quantity) || 0);
                    const rate = parseFloat(item.unit_rate) || 0;
                    return sum + (qty * rate);
                  }, 0);
                  const editGstRate = editFormData.gstPercentage !== undefined ? editFormData.gstPercentage : 18;
                  const editGstAmount = editSubtotal * (editGstRate / 100);
                  const editGrandTotal = editSubtotal + editGstAmount;

                  return (
                    <div className="mt-4 p-3 bg-blue-50 rounded flex flex-col gap-2 border border-blue-100">
                      <div className="flex justify-between items-center text-xs text-blue-600">
                        <span>Subtotal</span>
                        <span className="font-semibold">{editSubtotal > 0 ? formatCurrency(editSubtotal) : '—'}</span>
                      </div>
                      <div className="flex justify-between items-center text-xs text-emerald-600 border-t border-blue-100 pt-2">
                        <span>GST ({editGstRate}%)</span>
                        <span className="font-semibold">{editSubtotal > 0 ? `+ ${formatCurrency(editGstAmount)}` : '—'}</span>
                      </div>
                      <div className="flex justify-between items-center border-t-2 border-blue-200 pt-2">
                        <span className="text-sm font-bold text-blue-800">Grand Total</span>
                        <span className="text-xl font-bold text-blue-900">{editSubtotal > 0 ? formatCurrency(editGrandTotal) : '—'}</span>
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Attachments Section inside Edit Modal */}
              {/* Quotation notes (same as Record Quotation); saved with the quotation and shown as "Note:" in the PDF */}
              <div>
                <label className="block text-xs text-slate-700 my-2">Notes (Optional)</label>
                <textarea
                  value={editFormData.notes || ''}
                  onChange={(e) => setEditFormData({ ...editFormData, notes: e.target.value })}
                  placeholder="Add any notes from vendor response"
                  className="w-full p-2 border border-slate-200 rounded text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                  rows="3"
                />
              </div>

              {activeTab === 'received' && (
                <div className="space-y-2 border-t border-slate-200 pt-4 mt-4">
                  <div className="flex items-center gap-2 border-b border-slate-100 pb-2">
                    <div className="p-1.5 bg-cyan-50 text-cyan-600 rounded">
                      <Upload className="w-4 h-4" />
                    </div>
                    <h3 className="text-xs font-semibold text-slate-800">Quotation Attachments</h3>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {/* Existing Attachments */}
                    <div>
                      <span className="text-[11px] font-semibold text-slate-500 block mb-1">Existing Attachments ({editAttachments.length})</span>
                      {editAttachments.length === 0 ? (
                        <p className="text-xs text-slate-400 italic p-2 border border-dashed border-slate-200 rounded bg-slate-50">No files attached</p>
                      ) : (
                        <div className="max-h-[120px] overflow-y-auto space-y-1 p-1.5 border border-slate-200 rounded bg-slate-50">
                          {editAttachments.map((file, idx) => {
                            const cleanName = file.substring(file.lastIndexOf('/') + 1).substring(file.indexOf('-') + 1);
                            return (
                              <div key={idx} className="flex items-center justify-between p-1 bg-white border border-slate-200 rounded text-[11px]">
                                <a
                                  href={`${API_BASE}/quotations/${selectedQuotation.id}/received-pdf?file=${encodeURIComponent(file)}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-blue-600 hover:underline truncate max-w-[200px]"
                                  title="Download/View file"
                                >
                                  {cleanName}
                                </a>
                                <button
                                  type="button"
                                  onClick={() => setEditAttachments(prev => prev.filter((_, i) => i !== idx))}
                                  className="text-red-500 hover:text-red-700 transition-colors p-0.5"
                                  title="Remove attachment"
                                >
                                  ✕
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Upload New Attachments */}
                    <div className="space-y-1">
                      <span className="text-[11px] font-semibold text-slate-500 block">Upload New Files</span>
                      <input
                        type="file"
                        accept=".pdf"
                        multiple
                        onChange={(e) => {
                          const files = Array.from(e.target.files);
                          setEditUploadFiles(prev => [...prev, ...files]);
                        }}
                        className="w-full p-1 border border-slate-200 rounded text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                      {editUploadFiles.length > 0 && (
                        <div className="max-h-[100px] overflow-y-auto space-y-1 p-1.5 border border-slate-100 rounded mt-1.5 bg-slate-50">
                          {editUploadFiles.map((file, idx) => (
                            <div key={idx} className="flex items-center justify-between p-1 bg-white border border-slate-200 rounded text-[10px] font-mono">
                              <span className="truncate max-w-[180px]">{file.name}</span>
                              <div className="flex items-center gap-1.5 font-sans">
                                <span className="text-[9px] text-slate-400">({(file.size / 1024).toFixed(1)} KB)</span>
                                <button
                                  type="button"
                                  onClick={() => setEditUploadFiles(prev => prev.filter((_, i) => i !== idx))}
                                  className="text-red-500 hover:text-red-700 transition-colors p-0.5"
                                >
                                  ✕
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <div className="flex gap-2 justify-end pt-4 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowEditModal(false)}
                  className="p-2  border border-slate-200 rounded text-xs  hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="p-2  bg-blue-600 text-white rounded text-xs  hover:bg-blue-700"
                >
                  Update Quotation
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {showUploadAttachmentsModal && selectedQuotation && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-2">
          <div className="bg-white rounded p-4 max-w-lg w-full">
            <div className="flex justify-between items-center mb-4 border-b pb-2">
              <h3 className="text-md font-semibold text-slate-800 text-xs">Upload Supplier PO Attachments</h3>
              <button onClick={() => setShowUploadAttachmentsModal(false)} className="text-slate-500 text-xl">✕</button>
            </div>

            <form onSubmit={handleUploadAttachmentsSave} className="space-y-4">
              <div className="text-xs text-slate-500 mb-2">
                Manage and upload multiple attachment files for quotation <strong>{selectedQuotation.quote_number}</strong>.
              </div>

              {/* Existing Attachments */}
              {existingAttachments.length > 0 && (
                <div className="space-y-1.5">
                  <span className="text-xs font-semibold text-slate-600 block">Existing Attachments ({existingAttachments.length})</span>
                  <div className="max-h-[150px] overflow-y-auto space-y-1 border border-slate-100 p-2 rounded bg-slate-50">
                    {existingAttachments.map((file, idx) => {
                      const cleanName = file.substring(file.lastIndexOf('/') + 1).substring(file.indexOf('-') + 1);
                      return (
                        <div key={idx} className="flex items-center justify-between p-1.5 bg-white border border-slate-200 rounded text-xs">
                          <a
                            href={`${API_BASE}/quotations/${selectedQuotation.id}/received-pdf?file=${encodeURIComponent(file)}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-blue-600 hover:underline truncate max-w-[280px]"
                            title="Download/View file"
                          >
                            {cleanName}
                          </a>
                          <button
                            type="button"
                            onClick={() => handleRemoveExistingAttachment(idx)}
                            className="text-red-500 hover:text-red-700 transition-colors p-1"
                            title="Remove file"
                          >
                            ✕
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Upload New Files */}
              <div className="space-y-1.5">
                <span className="text-xs font-semibold text-slate-600 block">Upload New Files</span>
                <div className="flex items-center justify-center border-2 border-dashed border-slate-200 rounded-lg p-4 bg-slate-50 hover:bg-slate-100 transition-colors cursor-pointer relative">
                  <input
                    type="file"
                    accept=".pdf"
                    multiple
                    onChange={(e) => {
                      const files = Array.from(e.target.files);
                      setUploadModalFiles(prev => [...prev, ...files]);
                    }}
                    className="absolute inset-0 opacity-0 cursor-pointer"
                  />
                  <div className="text-center">
                    <Upload className="w-8 h-8 text-slate-400 mx-auto mb-2" />
                    <span className="text-xs text-slate-500 block">Drag & drop or click to select files</span>
                    <span className="text-[10px] text-slate-400 block">Multiple PDF files accepted</span>
                  </div>
                </div>

                {uploadModalFiles.length > 0 && (
                  <div className="max-h-[150px] overflow-y-auto space-y-1 border border-slate-100 p-2 rounded mt-2">
                    {uploadModalFiles.map((file, idx) => (
                      <div key={idx} className="flex items-center justify-between p-1.5 bg-slate-50 border border-slate-200 rounded text-xs font-mono">
                        <span className="truncate max-w-[280px]">{file.name}</span>
                        <div className="flex items-center gap-2">
                          <span className="text-[10px] text-slate-400 font-sans">({(file.size / 1024).toFixed(1)} KB)</span>
                          <button
                            type="button"
                            onClick={() => handleRemoveNewUploadFile(idx)}
                            className="text-red-500 hover:text-red-700 transition-colors p-1"
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t mt-4">
                <button
                  type="button"
                  onClick={() => setShowUploadAttachmentsModal(false)}
                  className="px-3 py-1.5 border border-slate-200 rounded text-xs hover:bg-slate-50"
                  disabled={uploadingAttachments}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-3 py-1.5 bg-blue-600 text-white rounded text-xs hover:bg-blue-700 flex items-center gap-1.5"
                  disabled={uploadingAttachments}
                >
                  {uploadingAttachments ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Saving...
                    </>
                  ) : (
                    'Save Attachments'
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {showCompareModal && compareData.length > 0 && (
        <Modal
          isOpen={showCompareModal}
          onClose={() => setShowCompareModal(false)}
          title="Compare Supplier PO"
          size="6xl"
        >
          <div className="overflow-x-auto">
            <table className="w-full border-collapse min-w-[800px]">
              <thead>
                <tr className="bg-slate-50">
                  <th className="p-2 border text-left text-xs  text-slate-600 sticky left-0 bg-slate-50 z-10">Item / Drawing No.</th>
                  <th className="p-2 border text-center text-xs  text-slate-600 bg-slate-50">Design Qty</th>
                  <th className="p-2 border text-center text-xs  text-slate-600 bg-slate-50">Required</th>
                  {compareData.map((q, idx) => (
                    <th key={idx} className="p-2 border text-center text-xs  text-slate-800 bg-indigo-50/50" colSpan="2">
                      <div className="flex flex-col gap-1">
                        <span className="text-indigo-600">{getVendorName(q.vendor_id)}</span>
                        <span className="text-xs text-slate-500 font-normal">{q.quote_number}</span>
                      </div>
                    </th>
                  ))}
                </tr>
                <tr className="bg-slate-50/50text-xs    text-slate-400">
                  <th className="p-2 border sticky left-0 bg-slate-50/50 z-10"></th>
                  <th className="p-2 border"></th>
                  <th className="p-2 border"></th>
                  {compareData.map((_, idx) => (
                    <React.Fragment key={idx}>
                      <th className="p-2 border text-right">Unit Rate</th>
                      <th className="p-2 border text-right">Total</th>
                    </React.Fragment>
                  ))}
                </tr>
              </thead>
              <tbody className="text-xs">
                {/* Collect all unique items */}
                {Array.from(new Set(compareData.flatMap(q => (q.items || []).map(item => item.item_code || item.drawing_no)))).map((itemCode, itemIdx) => {
                  const firstItem = compareData.flatMap(q => q.items || []).find(it => (it.item_code || it.drawing_no) === itemCode);
                  return (
                    <tr key={itemIdx} className="hover:bg-slate-50 transition-colors">
                      <td className="p-2 border  text-slate-900 sticky left-0 bg-white z-10">
                        <div className="flex flex-col">
                          <span>{itemCode}</span>
                          <span className="text-xs text-slate-400 font-normal">{firstItem?.material_name}</span>
                          {formatDimensions(firstItem) && (
                            <span className="text-[10px] text-slate-400 font-mono mt-0.5">{formatDimensions(firstItem)}</span>
                          )}
                        </div>
                      </td>
                      <td className="p-2 border text-center text-slate-400">
                        {firstItem?.planned_qty !== null && firstItem?.planned_qty !== undefined
                          ? (['NOS', 'PCS', 'SETS', 'NO', 'PC'].includes((firstItem?.uom || '').toUpperCase())
                              ? Number(firstItem.planned_qty).toFixed(0)
                              : Number(firstItem.planned_qty).toFixed(3))
                          : '-'}
                      </td>
                      <td className="p-2 border text-center text-slate-800 ">
                        {Number(firstItem?.quantity || 0).toFixed(3)}
                      </td>
                      {compareData.map((q, qIdx) => {
                        const item = (q.items || []).find(it => (it.item_code || it.drawing_no) === itemCode);
                        return (
                          <React.Fragment key={qIdx}>
                            <td className="p-2 border text-right text-slate-600">
                              {item ? (
                                <div className="flex items-center justify-end gap-1.5">
                                  <input
                                    type="radio"
                                    name={`award-${itemCode}`}
                                    checked={selectedAwards[itemCode] === q.id}
                                    onChange={() => setSelectedAwards(prev => ({ ...prev, [itemCode]: q.id }))}
                                    className="w-3.5 h-3.5 text-emerald-600 focus:ring-emerald-500 border-slate-300 cursor-pointer"
                                  />
                                  <span>{formatCurrency(item.unit_rate)}</span>
                                </div>
                              ) : '—'}
                            </td>
                            <td className={`p-2 border text-right   ${item ? 'text-indigo-600 ' : 'text-slate-300'}`}>
                              {item ? formatCurrency(item.amount || (item.unit_rate * (item.quantity || 0))) : '—'}
                            </td>
                          </React.Fragment>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-slate-50 ">
                  <td className="p-2 border text-right sticky left-0 bg-slate-50 z-10" colSpan="3">GRAND TOTAL</td>
                  {compareData.map((q, idx) => (
                    <td key={idx} className="p-2 border text-right text-indigo-700 text-sm" colSpan="2">
                      {formatCurrency(q.total_amount)}
                    </td>
                  ))}
                </tr>
                <tr className="bg-white">
                  <td className="p-2 border text-right sticky left-0 bg-white z-10 font-semibold" colSpan="3">Award Selection Summary</td>
                  <td className="p-2 border text-left" colSpan={compareData.length * 2}>
                    <div className="flex flex-col gap-1.5 p-2 bg-emerald-50/50 rounded-lg border border-emerald-100 max-w-xl">
                      <span className="font-semibold text-emerald-800">Awarded Items Grouping:</span>
                      {Object.entries(selectedAwards).map(([itemCode, qId]) => {
                        const quote = compareData.find(q => q.id === qId);
                        return (
                          <div key={itemCode} className="flex justify-between items-center text-xs text-slate-700 font-medium">
                            <span className="font-semibold">{itemCode}</span>
                            <span className="text-emerald-700 font-bold">→ {getVendorName(quote?.vendor_id)} ({quote?.quote_number})</span>
                          </div>
                        );
                      })}
                    </div>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="flex justify-end gap-2 pt-4 border-t mt-4 sticky bottom-0 bg-white z-20">
            <button
              type="button"
              onClick={() => setShowCompareModal(false)}
              className="p-2 border border-slate-200 rounded text-xs hover:bg-slate-50"
            >
              Cancel
            </button>
            <Button
              variant="success"
              onClick={handleBulkApproveCompared}
              disabled={Object.keys(selectedAwards).length === 0}
            >
              Approve Awards & Create Purchase Orders
            </Button>
          </div>
        </Modal>
      )}

      {showApprovalModal && approvalModalQuote && (
        <Modal
          isOpen={showApprovalModal}
          onClose={() => setShowApprovalModal(false)}
          title="Review Quotation & Send for Approval"
          size="3xl"
        >
          <div className="space-y-6 text-sm">
            {/* Vendor Details Section */}
            <div className="bg-slate-50 p-4 rounded-lg border border-slate-100">
              <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">Vendor Details</h3>
              <div className="grid grid-cols-2 gap-y-2 gap-x-4 text-xs text-slate-700">
                <div>
                  <span className="text-slate-400">Vendor:</span>{' '}
                  <span className="font-semibold">{getVendorName(approvalModalQuote.vendor_id)}</span>
                </div>
                <div>
                  <span className="text-slate-400">Quotation No.:</span>{' '}
                  <span className="font-semibold">{approvalModalQuote.quote_number}</span>
                </div>
                <div>
                  <span className="text-slate-400">Material Request:</span>{' '}
                  <span className="font-semibold">{approvalModalQuote.mr_id || '—'}</span>
                </div>
                <div>
                  <span className="text-slate-400">Project:</span>{' '}
                  <span className="font-semibold">{approvalModalQuote.project_details || '—'}</span>
                </div>
                <div className="col-span-2 mt-1">
                  <span className="text-slate-400">Valid Until:</span>{' '}
                  <span className="font-semibold text-indigo-600">{formatDate(approvalModalQuote.valid_until)}</span>
                </div>
              </div>
            </div>

            {/* Quoted Items Section */}
            <div>
              <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">Quoted Items</h3>
              <div className="max-h-[220px] overflow-y-auto border border-slate-100 rounded-lg">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50/75 border-b border-slate-100 text-slate-600 text-left">
                      <th className="p-2 font-semibold">Item</th>
                      <th className="p-2 font-semibold">Description</th>
                      <th className="p-2 font-semibold text-center">Qty</th>
                      <th className="p-2 font-semibold text-right">Unit Rate</th>
                      <th className="p-2 font-semibold text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {approvalModalItems.map((item, idx) => (
                      <tr key={idx} className="border-b border-slate-50 hover:bg-slate-50/50">
                        <td className="p-2 text-slate-800 font-medium">{item.item_code || item.drawing_no || '—'}</td>
                        <td className="p-2 text-slate-500 truncate max-w-[200px]" title={item.description || item.material_name}>
                          <div>{item.description || item.material_name || '—'}</div>
                          {formatDimensions(item) && (
                            <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                              {formatDimensions(item)}
                            </div>
                          )}
                          {item.item_note && (
                            <div className="text-[11px] text-slate-700 font-medium mt-0.5 whitespace-normal break-words">({item.item_note})</div>
                          )}
                        </td>
                        <td className="p-2 text-center text-slate-700">{Number(item.quantity || 0).toFixed(3)}</td>
                        <td className="p-2 text-right text-slate-700">{formatCurrency(item.unit_rate)}</td>
                        <td className="p-2 text-right font-medium text-slate-900">
                          {formatCurrency(item.amount || (item.unit_rate * (item.quantity || 0)))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex justify-end items-center gap-2 mt-3 pr-2 text-xs">
                <span className="text-slate-500 font-semibold uppercase">Grand Total:</span>
                <span className="text-sm font-bold text-indigo-700">
                  {formatCurrency(approvalModalQuote.grand_total || approvalModalQuote.total_amount)}
                </span>
              </div>
              {approvalModalQuote.notes && (
                <div className="mt-3 p-2 bg-slate-50 border border-slate-100 rounded text-xs text-slate-700 whitespace-pre-wrap">
                  <span className="font-semibold text-slate-500">Notes: </span>{approvalModalQuote.notes}
                </div>
              )}
            </div>

            {/* Confirmation Alert Box */}
            <div className="bg-amber-50/50 border border-amber-100 rounded-lg p-3 text-xs text-amber-800 space-y-1">
              <p className="font-semibold">Send this vendor quotation for Admin approval?</p>
              <p className="text-amber-700/95">Admin approves or rejects it and an approval reference code is generated. Purchase Order creation remains a separate step after approval.</p>
            </div>

            {/* Footer Buttons */}
            <div className="flex justify-between items-center pt-4 border-t mt-4">
              <div>
                <Button
                  variant="danger"
                  onClick={() => handleApprovalAction(approvalModalQuote.id, 'REJECTED')}
                >
                  Reject Quote
                </Button>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowApprovalModal(false)}
                  className="px-3 py-1.5 border border-slate-200 rounded text-xs hover:bg-slate-50 font-medium text-slate-700"
                >
                  Cancel
                </button>
                <Button
                  variant="success"
                  onClick={() => handleSendForApproval(approvalModalQuote.id)}
                >
                  Send for Approval
                </Button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {approvalHistoryQuote && (
        <Modal
          isOpen={!!approvalHistoryQuote}
          onClose={() => setApprovalHistoryQuote(null)}
          title={`Approval History — ${approvalHistoryQuote.quote_number || ''}`}
          size="2xl"
        >
          <div className="space-y-3 text-xs">
            {approvalHistoryQuote.approval_code && (
              <div className="flex flex-wrap items-center gap-3 p-3 rounded-lg bg-emerald-50 border border-emerald-100">
                <span className="font-mono font-semibold text-emerald-700">{approvalHistoryQuote.approval_code}</span>
                <span className="text-slate-600">Approved by {approvalHistoryQuote.approved_by_name || '—'}</span>
                <span className="text-slate-500">{approvalHistoryQuote.approved_at ? new Date(approvalHistoryQuote.approved_at).toLocaleString('en-IN') : ''}</span>
              </div>
            )}
            {approvalHistoryRows.length === 0 ? (
              <p className="text-slate-400 italic py-6 text-center">No approval history yet.</p>
            ) : (
              <ol className="relative border-l border-slate-200 ml-2 space-y-4">
                {approvalHistoryRows.map(h => {
                  const tone = h.action === 'APPROVED' ? 'bg-emerald-500' : h.action === 'REJECTED' ? 'bg-rose-500' : 'bg-amber-500';
                  return (
                    <li key={h.id} className="ml-4">
                      <span className={`absolute -left-1.5 mt-1 w-3 h-3 rounded-full ${tone}`}></span>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-800">{h.action}</span>
                        <span className="text-slate-500">{h.quote_number}</span>
                        {h.approval_code && <span className="font-mono text-emerald-700">{h.approval_code}</span>}
                      </div>
                      <div className="text-slate-500">
                        {h.acted_by_name || '—'} · {h.acted_at ? new Date(h.acted_at).toLocaleString('en-IN') : ''}
                        {h.grand_total !== null && h.grand_total !== undefined ? ` · ${formatCurrency(h.grand_total)}` : ''}
                      </div>
                      {h.remarks && <div className="text-slate-600 mt-0.5">“{h.remarks}”</div>}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        </Modal>
      )}

      <DrawingPreviewModal
        isOpen={showPreviewModal}
        onClose={() => setShowPreviewModal(false)}
        drawing={previewDrawing}
      />

      <MergeRfqModal
        isOpen={showMergeRfqModal}
        onClose={() => setShowMergeRfqModal(false)}
        onSuccess={() => {
          fetchQuotations();
          fetchRawRfqs();
          setShowMergeRfqModal(false);
          navigate(`${deptPrefix}/quotations`);
        }}
      />

      <MergeReceivedQuotesModal
        isOpen={showMergeQuotesModal}
        onClose={() => setShowMergeQuotesModal(false)}
        selectedQuoteIds={selectedQuotes}
        quotations={quotations}
        vendors={vendors}
        onSuccess={(newQuote) => {
          setSelectedQuotes([]);
          fetchQuotations();
          fetchStats();
        }}
      />
    </div>
  );
};

export default Quotations;

