import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Card, Modal, FormControl, StatusBadge, SearchableSelect, Tabs, Button, DataTable } from '../components/ui.jsx';
import DrawingPreviewModal from '../components/DrawingPreviewModal.jsx';
import OutwardChallanModal from '../components/OutwardChallanModal.jsx';
import ItemsMaster from './ItemsMaster.jsx';
import {
  Eye, BarChart2, Settings, Send, Edit2, FileText, Trash2,
  Search, Filter, Plus, Zap, CheckCircle2, FileJson,
  MoreVertical, Activity, Layers, Target, Clock, AlertCircle, X,
  ArrowLeft, Save, RefreshCw, Package, Truck
} from 'lucide-react';
import Swal from 'sweetalert2';
import { successToast, errorToast } from '../utils/toast';
import { formatDimensions, validateShapeDimensions, calculateWeight } from '../utils/formatters';
import { PipeCalcFields, FlangeFields, isFlangeShape } from '../components/ShapeCalcFields.jsx';
import LineDimensionEditor, { PREFIX_TO_CALC_SHAPE } from '../components/LineDimensionEditor.jsx';

const API_BASE = import.meta.env.VITE_API_BASE_URL || (import.meta.env.PROD ? '/api' : 'http://localhost:5000');

// Date + 12-hour time picker (same style as Production Scheduling): date, hour 01–12, minutes, AM/PM.
// value / onChange use 'YYYY-MM-DDTHH:MM' (24-hour) like a datetime-local input.
// shiftFirst: an hour picked is read as Shift A time (8:00 AM – 8:00 PM): 8–11 → AM, 12 and 1–7 → PM;
// the AM/PM box can still be changed by hand for a Shift B (night) time
const shiftAPm = (h12) => Number(h12) === 12 || Number(h12) < 8;
const PlanDateTime12 = ({ value, onChange, shiftFirst = false }) => {
  const [d = '', t = '08:00'] = String(value || '').split('T');
  const [hh = '08', mm = '00'] = String(t || '08:00').split(':');
  const h24 = Number(hh) || 0;
  const pm = h24 >= 12;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const [minDraft, setMinDraft] = useState(null);
  const emit = (date, nh12, nm, npm) => {
    if (!date) return;
    const H = (Number(nh12) % 12) + (npm ? 12 : 0);
    onChange(`${date}T${String(H).padStart(2, '0')}:${String(nm).padStart(2, '0')}`);
  };
  const commitMin = () => {
    if (minDraft === null) return;
    const v = Math.min(Math.max(Number(minDraft) || 0, 0), 59);
    setMinDraft(null);
    emit(d, h12, v, pm);
  };
  // compact sizes so Start + End fit in one row of the setups table
  const cls = 'h-7 px-1 border border-slate-200 rounded text-[11px] bg-white';
  return (
    <span className="inline-flex items-center gap-0.5 flex-nowrap whitespace-nowrap">
      <input type="date" className={`${cls} w-[108px]`} value={d} onChange={(e) => e.target.value && emit(e.target.value, h12, mm, pm)} />
      <select className={`${cls} w-[44px]`} value={h12} onChange={(e) => emit(d, e.target.value, mm, shiftFirst ? shiftAPm(e.target.value) : pm)} title={shiftFirst ? 'Hour (read as Shift A time; change AM/PM for night shift)' : 'Hour'}>
        {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{String(n).padStart(2, '0')}</option>)}
      </select>
      <span className="text-slate-400">:</span>
      <input
        type="text" inputMode="numeric" maxLength={2} title="Minutes (00–59)"
        className={`${cls} w-8 text-center`}
        value={minDraft ?? String(mm).padStart(2, '0')}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setMinDraft(e.target.value.replace(/\D/g, '').slice(0, 2))}
        onBlur={commitMin}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitMin(); } }}
      />
      <select className={`${cls} w-[48px]`} value={pm ? 'PM' : 'AM'} onChange={(e) => emit(d, h12, mm, e.target.value === 'PM')} title="AM / PM">
        <option value="AM">AM</option>
        <option value="PM">PM</option>
      </select>
    </span>
  );
};

const ProductionPlan = ({ salesOrderId: propSalesOrderId }) => {
  const navigate = useNavigate();
  const location = useLocation();

  const getDeptPrefix = () => {
    const segments = location.pathname.split('/').filter(Boolean);
    const prefixes = ['sales', 'design', 'production', 'procurement', 'inventory', 'quality', 'shipment', 'accounts', 'hr', 'admin'];
    return prefixes.includes(segments[0]) ? `/${segments[0]}` : '';
  };
  const deptPrefix = getDeptPrefix();

  const [plans, setPlans] = useState([]);
  const [loading, setLoading] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [isViewing, setIsViewing] = useState(false);
  const [activeTab, setActiveTab] = useState('Basic Info');
  const [readyItems, setReadyItems] = useState([]);
  const [workstations, setWorkstations] = useState([]);
  const [nextPlanCode, setNextPlanCode] = useState('');
  const [productionReadyOrders, setProductionReadyOrders] = useState([]);
  const [selectedOrderId, setSelectedOrderId] = useState('');
  const [selectedOrderDetails, setSelectedOrderDetails] = useState(null);
  const [designOrderItems, setDesignOrderItems] = useState([]);
  const [availableBoms, setAvailableBoms] = useState([]);
  const [selectedBomId, setSelectedBomId] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  const [mrModalOpen, setMrModalOpen] = useState(false);
  const [configModalOpen, setConfigModalOpen] = useState(false);
  const [selectedPlanConfig, setSelectedPlanConfig] = useState(null);
  const [activeConfigTab, setActiveConfigTab] = useState('ops');
  const [initiatingProduction, setInitiatingProduction] = useState(false);
  const [mrItems, setMrItems] = useState([]);
  const [mrPlanDetails, setMrPlanDetails] = useState(null);
  const [transmittingMr, setTransmittingMr] = useState(false);
  const [allStockItems, setAllStockItems] = useState([]);
  const [showAddItem, setShowAddItem] = useState(false);
  const [selectedNewItem, setSelectedNewItem] = useState(null);
  const [newItemQty, setNewItemQty] = useState(1);
  const [newItemDesignQty, setNewItemDesignQty] = useState('');
  const [newItemRemarks, setNewItemRemarks] = useState('');
  const [newItemUnit, setNewItemUnit] = useState('');
  const [expandedRows, setExpandedRows] = useState(new Set());
  const [itemSelectionModalOpen, setItemSelectionModalOpen] = useState(false);
  const [selectedMasterItem, setSelectedMasterItem] = useState(null);
  const [enterQtyModalOpen, setEnterQtyModalOpen] = useState(false);
  const [shapes, setShapes] = useState([]);
  const [newItemItemGroup, setNewItemItemGroup] = useState('');
  const [newItemWeight, setNewItemWeight] = useState('');
  const [newItemMaterialType, setNewItemMaterialType] = useState('');
  const [newItemShapeType, setNewItemShapeType] = useState('');
  const [newItemLength, setNewItemLength] = useState('');
  const [newItemWidth, setNewItemWidth] = useState('');
  const [newItemThickness, setNewItemThickness] = useState('');
  const [newItemDiameter, setNewItemDiameter] = useState('');
  const [newItemOuterDiameter, setNewItemOuterDiameter] = useState('');
  const [newItemThreadPitch, setNewItemThreadPitch] = useState('');
  const [newItemRate, setNewItemRate] = useState('');
  const [itemGroups, setItemGroups] = useState([]);
  const [materials, setMaterials] = useState([]);
  const [newItemMaterialId, setNewItemMaterialId] = useState('');
  const [newItemShapeId, setNewItemShapeId] = useState('');
  const [newItemDensity, setNewItemDensity] = useState(0);

  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [bulkPreviewData, setBulkPreviewData] = useState(null);
  const [bulkPreviewLoading, setBulkPreviewLoading] = useState(false);
  const [bulkCreatingLoading, setBulkCreatingLoading] = useState(false);

  const [selectedPlanIds, setSelectedPlanIds] = useState(new Set());
  const [bulkMrModalOpen, setBulkMrModalOpen] = useState(false);
  const [bulkMrLoading, setBulkMrLoading] = useState(false);
  const [bulkMrPreview, setBulkMrPreview] = useState(null);
  const [bulkMrCreating, setBulkMrCreating] = useState(false);

  const [newPlan, setNewPlan] = useState({
    planCode: '',
    planDate: new Date().toISOString().split('T')[0],
    startDate: '',
    endDate: '',
    remarks: '',
    namingSeries: 'PP',
    operationalStatus: 'Draft',
    targetQuantity: 0,
    items: []
  });

  const isWeightBased = (uom) => {
    const u = (uom || '').toLowerCase();
    return u === 'kg' || u === 'kg.' || u === 'kilogram' || u === 'litre' || u === 'ltr' || u === 'meter' || u === 'mtr';
  };

  useEffect(() => {
    fetchPlans();
    fetchWorkstations();
    // Fetch shapes, groups, and materials for selector
    const fetchMasterData = async () => {
      try {
        const token = localStorage.getItem('authToken');

        // 1. Shapes
        const shapesRes = await fetch(`${API_BASE}/shapes`, {
          headers: { 'Authorization': `Bearer ${token}` }
        });
        if (shapesRes.ok) {
          const shapesData = await shapesRes.json();
          setShapes(shapesData);
        }

        // 2. Groups
        const groupsRes = await fetch(`${API_BASE}/stock/groups`, {
          headers: { 'Authorization': `Bearer ${token}` }
        });
        if (groupsRes.ok) {
          const groupsData = await groupsRes.json();
          setItemGroups(groupsData);
        }

        // 3. Materials
        const materialsRes = await fetch(`${API_BASE}/materials`, {
          headers: { 'Authorization': `Bearer ${token}` }
        });
        if (materialsRes.ok) {
          const materialsData = await materialsRes.json();
          setMaterials(materialsData);
        }
      } catch (e) {
        console.error('Failed to fetch master data:', e);
      }
    };
    fetchMasterData();
  }, []);

  useEffect(() => {
    const sId = propSalesOrderId || location.state?.salesOrderId;
    if (sId) {
      handleCreateNew();
      handleOrderSelect(sId.toString());
    }
  }, [propSalesOrderId, location.state?.salesOrderId]);

  // Auto-calculate Weight per Unit for Material Request Item
  useEffect(() => {
    if (!newItemShapeType) return;
    const density = parseFloat(newItemDensity) || 0;
    if (density <= 0) return;

    const calculatedWeight = calculateWeight({
      shape: newItemShapeType,
      density: newItemDensity,
      length: newItemLength,
      width: newItemWidth,
      thickness: newItemThickness,
      diameter: newItemDiameter,
      outerDiameter: newItemOuterDiameter,
      threadPitch: newItemThreadPitch
    });

    if (calculatedWeight > 0) {
      setNewItemWeight(parseFloat(calculatedWeight.toFixed(3)));
    }
  }, [
    newItemLength,
    newItemWidth,
    newItemThickness,
    newItemDiameter,
    newItemOuterDiameter,
    newItemThreadPitch,
    newItemDensity,
    newItemShapeType
  ]);

  // Sync item quantities with header target quantity
  useEffect(() => {
    if (newPlan.targetQuantity > 0) {
      setNewPlan(prev => ({
        ...prev,
        items: prev.items.map(item => ({
          ...item,
          plannedQty: prev.targetQuantity
        }))
      }));
    }
  }, [newPlan.targetQuantity]);

  useEffect(() => {
    const path = location.pathname;
    if (path.endsWith('/production-plan/new')) {
      if (!isCreating || isViewing) {
        initializeNewPlan();
      }
    } else if (path.includes('/production-plan/view/')) {
      const planId = path.split('/').pop();
      if (planId && (!isViewing || newPlan.id?.toString() !== planId)) {
        loadPlanDetails(planId);
      }
    } else if (path.includes('/production-plan/edit/')) {
      const planId = path.split('/').pop();
      if (planId && (isViewing || !isCreating || newPlan.id?.toString() !== planId)) {
        loadPlanForEdit(planId);
      }
    } else if (path.endsWith('/production-plan')) {
      if (isCreating || isViewing) {
        setIsCreating(false);
        setIsViewing(false);
        setNewPlan({
          planCode: '',
          planDate: new Date().toISOString().split('T')[0],
          startDate: '',
          endDate: '',
          remarks: '',
          namingSeries: 'PP',
          operationalStatus: 'Draft',
          targetQuantity: 0,
          items: []
        });
      }
    }
  }, [location.pathname]);

  const fetchPlans = async () => {
    try {
      setLoading(true);
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/production-plans`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();
        // the API can return the same plan id twice; duplicate row keys leave stale rows in the table while searching
        const seenPlanIds = new Set();
        setPlans(Array.isArray(data) ? data.filter(p => {
          if (seenPlanIds.has(p.id)) return false;
          seenPlanIds.add(p.id);
          return true;
        }) : data);
      }
    } catch (error) {
      console.error('Error fetching plans:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleDeletePlan = async (id) => {
    try {
      const result = await Swal.fire({
        title: 'Delete Production Plan?',
        text: "This action cannot be undone and will delete all associated data.",
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#ef4444',
        cancelButtonColor: '#64748b',
        confirmButtonText: 'Yes, delete it!',
        cancelButtonText: 'Cancel',
        background: '#ffffff',
        customClass: {
          title: 'text-md  text-slate-900',
          content: 'text-xs text-slate-600',
          confirmButton: 'p-2  text-xs   ',
          cancelButton: 'p-2  text-xs   '
        }
      });

      if (result.isConfirmed) {
        const token = localStorage.getItem('authToken');
        const response = await fetch(`${API_BASE}/production-plans/${id}`, {
          method: 'DELETE',
          headers: { 'Authorization': `Bearer ${token}` }
        });

        if (response.ok) {
          successToast('Plan deleted successfully');
          fetchPlans();
        } else {
          const error = await response.json();
          errorToast(error.message || 'Failed to delete plan');
        }
      }
    } catch (error) {
      console.error('Error deleting plan:', error);
      errorToast('An unexpected error occurred');
    }
  };

  const fetchWorkstations = async () => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/workstations`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();
        setWorkstations(data);
      }
    } catch (error) {
      console.error('Error fetching workstations:', error);
    }
  };

  const fetchReadyItems = async () => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/production-plans/ready-items`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();
        setReadyItems(data);
      }
    } catch (error) {
      console.error('Error fetching ready items:', error);
    }
  };

  const fetchReadyOrders = async () => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/production-plans/ready-orders`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();
        setProductionReadyOrders(data);
      }
    } catch (error) {
      console.error('Error fetching ready orders:', error);
    }
  };

  const fetchNextCode = async () => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/production-plans/next-code`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();
        setNextPlanCode(data.planCode);
        setNewPlan(prev => ({ ...prev, planCode: data.planCode }));
      }
    } catch (error) {
      console.error('Error fetching next code:', error);
    }
  };

  const renderDimensions = (dims) => {
    if (!dims) return null;
    let effectiveDims = {
      ...dims,
      ...(dims.dimensions && typeof dims.dimensions === 'object' ? dims.dimensions : {}),
      shape_type: dims.shape_type || dims.shape_name || dims.shape || dims.dimensions?.shape_type || dims.dimensions?.shape_name || dims.dimensions?.shape || '',
      length: dims.length !== undefined && dims.length !== null && dims.length !== '' ? dims.length : (dims.dimensions?.length ?? 0),
      width: dims.width !== undefined && dims.width !== null && dims.width !== '' ? dims.width : (dims.dimensions?.width ?? 0),
      thickness: dims.thickness !== undefined && dims.thickness !== null && dims.thickness !== '' ? dims.thickness : (dims.dimensions?.thickness ?? 0),
      diameter: dims.diameter !== undefined && dims.diameter !== null && dims.diameter !== '' ? dims.diameter : (dims.dimensions?.diameter ?? 0),
      outer_diameter: dims.outer_diameter !== undefined && dims.outer_diameter !== null && dims.outer_diameter !== '' ? dims.outer_diameter : (dims.dimensions?.outer_diameter ?? dims.dimensions?.outerDiameter ?? 0),
      thread_pitch: dims.thread_pitch !== undefined && dims.thread_pitch !== null && dims.thread_pitch !== '' ? dims.thread_pitch : (dims.dimensions?.thread_pitch ?? dims.dimensions?.threadPitch ?? 0)
    };

    if (!dims.is_manual && newPlan?.items?.length) {
      const allBomMats = newPlan.items.flatMap(item => item.materials || []);
      const cleanName = (str) => (str || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const targetName = cleanName(effectiveDims.material_name || effectiveDims.description || effectiveDims.item_name);
      const matched = allBomMats.find(bm => {
        const bmName = cleanName(bm.material_name || bm.description || bm.item_name);
        return bmName && (bmName === targetName || (targetName && (bmName.includes(targetName) || targetName.includes(bmName))));
      });
      if (matched) {
        effectiveDims = {
          ...effectiveDims,
          shape_type: effectiveDims.shape_type || matched.shape_type || matched.shape_name || matched.shape,
          shape_name: effectiveDims.shape_name || matched.shape_name || matched.shape_type || matched.shape,
          shape: effectiveDims.shape || matched.shape || matched.shape_type,
          length: effectiveDims.length || matched.length,
          width: effectiveDims.width || matched.width,
          thickness: effectiveDims.thickness || matched.thickness,
          diameter: effectiveDims.diameter || matched.diameter,
          outer_diameter: effectiveDims.outer_diameter || matched.outer_diameter,
          thread_pitch: effectiveDims.thread_pitch || matched.thread_pitch
        };
      }
    }
    const formatted = formatDimensions(effectiveDims);
    if (!formatted) return null;
    return (
      <div className="flex flex-wrap items-center gap-1 mt-0.5 text-xs text-slate-500">
        <span>{formatted}</span>
      </div>
    );
  };

  const [refreshingOperations, setRefreshingOperations] = useState(false);

  const handleOpenConfig = async (plan) => {
    try {
      setLoading(true);
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/production-plans/${plan.id}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();
        setSelectedPlanConfig({ ...data, target_qty: data.saved_target_qty ?? data.target_qty, wo_count: plan.wo_count });
        setConfigModalOpen(true);
        setActiveConfigTab('ops');
      } else {
        errorToast('Failed to fetch plan configuration');
      }
    } catch (error) {
      console.error('Error fetching config:', error);
      errorToast('Failed to load configuration details');
    } finally {
      setLoading(false);
    }
  };

  // ── Configure Work Order: add / edit operations for THIS plan only (BOM unchanged; before work orders exist) ──
  const [opEditor, setOpEditor] = useState(null); // { op_ref?, operation_name, workstation, process_type, cycle_time_min, setup_time_min, hourly_rate, source_item }
  const [savingOp, setSavingOp] = useState(false);
  // Start of the first operation ('YYYY-MM-DDTHH:MM'); empty = plan start date at 08:00. Display only (not saved).
  const [opStartAt, setOpStartAt] = useState('');
  // Start / End of each setup row as shown in the operation form (row 0 = the operation itself), saved with it
  const editorTimesRef = useRef([]);
  useEffect(() => { setOpStartAt(''); }, [selectedPlanConfig?.id]);
  // search box of the Configure Work Order list: operation name, part code or part name (display only)
  const [opSearch, setOpSearch] = useState('');
  useEffect(() => { setOpSearch(''); }, [selectedPlanConfig?.id]);
  const [operationsMaster, setOperationsMaster] = useState([]);
  useEffect(() => {
    if (!configModalOpen || operationsMaster.length) return;
    const token = localStorage.getItem('authToken');
    fetch(`${API_BASE}/operations`, { headers: { 'Authorization': `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : []))
      .then(d => setOperationsMaster(Array.isArray(d) ? d : (Array.isArray(d?.data) ? d.data : [])))
      .catch(() => {});
  }, [configModalOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  // subcontractors for a Sub-Contract operation (Production › Subcontractor Master, active only; reloaded each time the page opens)
  const [subcontractorsList, setSubcontractorsList] = useState([]);
  useEffect(() => {
    if (!configModalOpen) return;
    const token = localStorage.getItem('authToken');
    fetch(`${API_BASE}/subcontractors?active=1`, { headers: { 'Authorization': `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : []))
      .then(d => setSubcontractorsList(Array.isArray(d) ? d : (Array.isArray(d?.data) ? d.data : [])))
      .catch(() => {});
  }, [configModalOpen]);
  const isSubContract = (pt) => /sub|out/i.test(String(pt || ''));
  useEffect(() => { if (!configModalOpen) setOpEditor(null); }, [configModalOpen]);
  // Configure Work Order opens as a page: start at its top
  useEffect(() => {
    if (configModalOpen) setTimeout(() => document.querySelector('.cwo-page')?.scrollIntoView({ block: 'start' }), 0);
  }, [configModalOpen]);
  // Jobs already scheduled in Production Scheduling for this plan's work orders (read only: Job 1, Job 2 … per operation)
  const [planSchedJobs, setPlanSchedJobs] = useState({ workOrders: [], jobs: [] });
  useEffect(() => {
    const id = selectedPlanConfig?.id;
    if (!configModalOpen || !id) { setPlanSchedJobs({ workOrders: [], jobs: [] }); return; }
    const token = localStorage.getItem('authToken');
    fetch(`${API_BASE}/production-scheduling/plans/${id}/jobs`, { headers: { 'Authorization': `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : null))
      .then(d => setPlanSchedJobs(d && Array.isArray(d.jobs) ? d : { workOrders: [], jobs: [] }))
      .catch(() => {});
  }, [configModalOpen, selectedPlanConfig?.id]);

  // Operations added after the work orders were made that are not in their item's work order yet ([{ woNumber, itemCode, operations }])
  const [pendingWoOps, setPendingWoOps] = useState([]);
  const [addingWoOps, setAddingWoOps] = useState(false);
  const loadPendingWoOps = () => {
    const id = selectedPlanConfig?.id;
    if (!configModalOpen || !id || !(selectedPlanConfig?.wo_count > 0)) { setPendingWoOps([]); return; }
    const token = localStorage.getItem('authToken');
    fetch(`${API_BASE}/work-orders/plan-operations/${id}/pending`, { headers: { 'Authorization': `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : []))
      .then(d => setPendingWoOps(Array.isArray(d) ? d : []))
      .catch(() => setPendingWoOps([]));
  };
  useEffect(loadPendingWoOps, [configModalOpen, selectedPlanConfig]); // eslint-disable-line react-hooks/exhaustive-deps
  // Job cards of the plan's work orders (read only): a Sub-Contract operation's truck icon opens the Outward Challan
  // of its job card — the same screen as Job Card › truck icon
  const [planJobCards, setPlanJobCards] = useState([]);
  const [jobCardsReload, setJobCardsReload] = useState(0);
  useEffect(() => {
    const id = selectedPlanConfig?.id;
    if (!configModalOpen || !id || !(selectedPlanConfig?.wo_count > 0)) { setPlanJobCards([]); return; }
    const token = localStorage.getItem('authToken');
    fetch(`${API_BASE}/work-orders/plan-operations/${id}/job-cards`, { headers: { 'Authorization': `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : []))
      .then(d => setPlanJobCards(Array.isArray(d) ? d : []))
      .catch(() => setPlanJobCards([]));
  }, [configModalOpen, selectedPlanConfig, jobCardsReload]);
  // the job card of an operation: same operation name, on the work order of the operation's item
  // (an operation for the main item / no item → the plan's own item)
  const jobCardOfOp = (op, cards = planJobCards) => {
    const norm = (v) => String(v || '').trim().toUpperCase();
    const name = norm(setupBaseName(op?.operation_name));
    let item = norm(op?.source_item);
    if (!item || item === 'MAIN ITEM') item = norm(selectedPlanConfig?.item_code);
    const same = cards.filter((jc) => norm(jc.operation_name) === name);
    // a single job card of that operation in the plan is used even when its item code is written differently
    return same.find((jc) => norm(jc.item_code) === item) || (same.length === 1 ? same[0] : null);
  };
  // the Outward Challan opens here, inside Configure Work Order (same form and API as the Job Card page)
  const [challanJc, setChallanJc] = useState(null);
  // the operation's subcontractor (Configure Work Order) goes with it, to fill the challan
  // qty: the operation's own planned qty in Configure Work Order (e.g. 2 of 4) → the challan is for that qty
  // sendQty: what is still to send for this operation / this plan (Plan 1, Plan 2 …) → the new challan's qty
  const openOutwardChallan = (jc, op, qty, sendQty) => setChallanJc({
    ...jc,
    ...(parseFloat(qty) > 0 ? { planned_qty: Math.min(parseFloat(qty), parseFloat(jc.planned_qty) || parseFloat(qty)) } : {}),
    ...(parseFloat(sendQty) > 0 ? { challan_qty: parseFloat(sendQty) } : {}),
    subcontractor_id: op?.subcontractor_id || null, subcontractor_name: op?.subcontractor_name || ''
  });
  // silent: from the truck icon — no confirm box, the challan opens right after
  const addPendingOpsToWorkOrders = async (silent = false) => {
    if (!silent) {
      const list = pendingWoOps.map((p) => `${p.itemCode} (${p.woNumber}): ${p.operations.join(', ')}`).join('\n');
      const ok = await Swal.fire({
        title: 'Add new operations to the work orders?',
        text: `Each operation is added to its own part's existing work order — no new work order is made.\n\n${list}`,
        icon: 'question', showCancelButton: true, confirmButtonColor: '#4f46e5', cancelButtonColor: '#64748b',
        confirmButtonText: 'Yes, add them', cancelButtonText: 'Cancel'
      });
      if (!ok.isConfirmed) return false;
    }
    try {
      setAddingWoOps(true);
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${API_BASE}/work-orders/plan-operations/${selectedPlanConfig.id}/add`, { method: 'POST', headers: { 'Authorization': `Bearer ${token}` } });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(b.error || 'Failed to add operations to the work orders');
      successToast(b.message || 'Operations added to the work orders');
      loadPendingWoOps();
      setJobCardsReload(n => n + 1); // new job cards → truck icons become active
      return true;
    } catch (e) {
      errorToast(e.message);
      return false;
    } finally {
      setAddingWoOps(false);
    }
  };
  // truck icon of an operation that has no job card yet: add it to the work order first (same confirm as
  // the Update Work Order button), then open the challan of its new job card
  const openChallanAfterWoUpdate = async (op, qty, sendQty) => {
    if (!(await addPendingOpsToWorkOrders(true))) return;
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${API_BASE}/work-orders/plan-operations/${selectedPlanConfig.id}/job-cards`, { headers: { 'Authorization': `Bearer ${token}` } });
      const cards = r.ok ? await r.json() : [];
      const jc = jobCardOfOp(op, Array.isArray(cards) ? cards : []);
      if (jc) openOutwardChallan(jc, op, qty, sendQty);
      else errorToast('Job card not found for this operation');
    } catch (e) {
      errorToast(e.message);
    }
  };

  const reloadPlanConfig = async () => {
    if (!selectedPlanConfig?.id) return;
    const token = localStorage.getItem('authToken');
    const response = await fetch(`${API_BASE}/production-plans/${selectedPlanConfig.id}`, { headers: { 'Authorization': `Bearer ${token}` } });
    if (response.ok) {
      const data = await response.json();
      setSelectedPlanConfig(prev => ({ ...data, target_qty: data.saved_target_qty ?? data.target_qty, wo_count: prev?.wo_count || 0 }));
    }
  };

  const planSourceItems = () => {
    const set = new Set();
    (selectedPlanConfig?.operations || []).forEach(o => { if (o.source_item) set.add(o.source_item); });
    if (selectedPlanConfig?.item_code) set.add(selectedPlanConfig.item_code);
    // every item of the plan — the assembly and all its parts — even before any operation is added for it
    Object.keys(selectedPlanConfig?.item_names || {}).forEach((code) => { if (code) set.add(code); });
    return Array.from(set);
  };

  const startAddOperation = () => setOpEditor({
    op_ref: null, operation_name: '', workstation: '', process_type: 'In-House',
    cycle_time_min: '', setup_time_min: '', hourly_rate: '', source_item: planSourceItems()[0] || '',
    subcontractor_id: '', vendor_rate: '',
    extra_setups: [], extra_lots: []
  });
  const startEditOperation = (op) => {
    const fields = {
      operation_name: op.operation_name || '', workstation: op.workstation || '',
      process_type: op.process_type || op.operation_type || 'In-House',
      cycle_time_min: parseFloat(op.cycle_time_min) || Math.round(parseFloat(op.net_time || op.base_time || 0) * 60) || '',
      setup_time_min: parseFloat(op.setup_time_min) || '', hourly_rate: parseFloat(op.hourly_rate) || '',
      source_item: op.source_item || '',
      // saved planned start / end ('YYYY-MM-DDTHH:MM'), empty when never saved
      start_at: op.start_at || '', end_at: op.end_at || '',
      // saved planned qty of this setup, empty = the plan qty
      row_qty: parseFloat(op.planned_qty) > 0 ? String(parseFloat(op.planned_qty)) : '',
      // Sub-Contract: saved subcontractor (Subcontractor Master) and rate per unit
      subcontractor_id: op.subcontractor_id ? String(op.subcontractor_id) : '',
      vendor_rate: op.vendor_rate !== null && op.vendor_rate !== undefined ? String(op.vendor_rate) : ''
    };
    // initial: the values as opened, so "Add Setup" alone does not mark the operation as Edited
    setOpEditor({ op_ref: op.op_ref, ...fields, initial: fields, extra_setups: [], extra_lots: [] });
  };
  // The main operation row (pencil on the operation header): the full form opens above the table with Setup 1 and
  // every saved setup of that plan, all editable together. Saved setups keep their own row (updated, not added again);
  // a setup removed in the form is removed on save. The setup rows themselves stay editable inline.
  const startEditOperationGroup = (members) => {
    const setupNo = (o) => Number((String(o.operation_name || '').match(SETUP_RE) || [])[1]) || 1;
    const sorted = [...members].sort((a, b) => setupNo(a) - setupNo(b));
    const head = sorted.find(isLotHead) || sorted[0];
    if (!head?.op_ref) return;
    startEditOperation(head);
    setOpEditor((prev) => ({
      ...prev,
      full_form: true,
      removed_setups: [],
      extra_setups: sorted.filter((o) => o !== head).map((o) => ({
        op_ref: o.op_ref,
        override_id: o.plan_override_id,
        setup_no: setupNo(o),
        cycle_time_min: parseFloat(o.cycle_time_min) || '',
        setup_time_min: parseFloat(o.setup_time_min) || '',
        start_at: o.start_at || '',
        end_at: o.end_at || ''
      }))
    }));
    setTimeout(() => document.getElementById('cwo-op-editor')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 0);
  };

  // Setups of one operation (same naming as Production Scheduling): "Milling" = Setup 1, then "Milling · Setup 2", "Milling · Setup 3" ...
  const SETUP_RE = /\s*·\s*Setup\s+(\d+)\s*$/i;
  const setupBaseName = (name) => String(name || '').replace(SETUP_RE, '').trim();
  const nextSetupNo = (name) => {
    const base = setupBaseName(name).toLowerCase();
    let max = 1; // the operation without a number counts as Setup 1
    (selectedPlanConfig?.operations || []).forEach((o) => {
      if (setupBaseName(o.operation_name).toLowerCase() !== base) return;
      const m = String(o.operation_name || '').match(SETUP_RE);
      if (m) max = Math.max(max, Number(m[1]));
    });
    const own = String(name || '').match(SETUP_RE);
    if (own) max = Math.max(max, Number(own[1]));
    return max + 1;
  };
  // ── Planned qty of the setups (Configure Work Order) ──
  const planTargetQty = () => parseFloat(selectedPlanConfig?.target_qty) || 1;
  // saved planned qty of one plan operation (empty = the whole plan qty)
  const opPlannedQty = (op) => {
    const q = parseFloat(op.planned_qty);
    return q > 0 ? Math.min(q, planTargetQty()) : planTargetQty();
  };
  const planOpGroupKey = (name, sourceItem) => `${setupBaseName(name).toLowerCase()}|${String(sourceItem || '')}`;
  // The Planned Qty is one qty for the operation: every setup of it (Setup 1, 2, 3 …) works that same qty.
  // Adding the same operation again is a new lot: its first row is saved under the plain operation name
  // (setups as "<operation> · Setup N"), so the lots of an operation are its rows without "· Setup N".
  const isLotHead = (o) => !SETUP_RE.test(String(o.operation_name || ''));
  // qty already planned in the other lots of the same operation + item (the row being edited is left out)
  const alreadyPlannedFor = (name, sourceItem, excludeRef) => (selectedPlanConfig?.operations || [])
    .filter((o) => o.plan_added && isLotHead(o) && o.op_ref !== excludeRef && planOpGroupKey(o.operation_name, o.source_item) === planOpGroupKey(name, sourceItem))
    .reduce((t, o) => t + opPlannedQty(o), 0);
  // ── Plans (lots) of one operation: Plan 1, Plan 2 … each with its own Planned Qty and Start / End ──
  // Plan number of every added row: the saved lot_no; rows saved before plans existed get it from their order
  // (each plain-named row starts the next plan, its "· Setup N" rows follow it). Display / numbering only.
  const planOpLots = () => {
    const lots = new Map();
    const maxOf = new Map();
    (selectedPlanConfig?.operations || []).filter((o) => o.plan_added).forEach((o) => {
      const k = planOpGroupKey(o.operation_name, o.source_item);
      const cur = maxOf.get(k) || 0;
      const lot = Number(o.lot_no) > 0 ? Number(o.lot_no) : (isLotHead(o) ? cur + 1 : Math.max(cur, 1));
      lots.set(o.op_ref, lot);
      maxOf.set(k, Math.max(cur, lot));
    });
    return { lotOf: (o) => lots.get(o.op_ref) || 1, maxLot: (name, item) => maxOf.get(planOpGroupKey(name, item)) || 0 };
  };
  // plan numbers used by the editor: Plan of the row being edited (a new operation = the next free number),
  // then the numbers of the plans added in the form
  const editorLotNos = (ed) => {
    const { lotOf, maxLot } = planOpLots();
    const next = maxLot(ed?.operation_name, ed?.source_item) + 1;
    const editing = ed?.op_ref ? (selectedPlanConfig?.operations || []).find((o) => o.op_ref === ed.op_ref) : null;
    const first = editing ? lotOf(editing) : next;
    const startOthers = editing ? next : next + 1;
    return { first, others: (ed?.extra_lots || []).map((_, j) => startOthers + j) };
  };
  const typedQty = (v) => { const q = parseFloat(v); return q > 0 ? q : 0; };
  // qty still free for Plan 1 of the editor: plan qty − other saved plans − qty typed in the plans added in the form
  // (a single "· Setup N" row opened with the pencil can take up to the plan qty)
  const editorQtyCap = (ed) => {
    if (!ed) return 0;
    if (!isLotHead(ed)) return planTargetQty();
    const lotsTyped = (ed.extra_lots || []).reduce((t, l) => t + typedQty(l.row_qty), 0);
    return Math.max(planTargetQty() - alreadyPlannedFor(ed.operation_name, ed.source_item, ed.op_ref) - lotsTyped, 0);
  };
  // the qty every setup of Plan 1 uses: the Planned Qty typed (never above what is free), empty = all that is free
  const editorQty = (ed) => {
    const q = parseFloat(ed?.row_qty);
    const cap = editorQtyCap(ed);
    return q > 0 ? Math.min(q, cap) : cap;
  };
  // the same for plan j added in the form
  const lotQtyCap = (ed, j) => {
    if (!ed) return 0;
    const others = (ed.extra_lots || []).reduce((t, l, k) => (k === j ? t : t + typedQty(l.row_qty)), 0);
    return Math.max(planTargetQty() - alreadyPlannedFor(ed.operation_name, ed.source_item, ed.op_ref) - editorQty(ed) - others, 0);
  };
  const lotQty = (ed, j) => {
    const q = parseFloat(ed?.extra_lots?.[j]?.row_qty);
    const cap = lotQtyCap(ed, j);
    return q > 0 ? Math.min(q, cap) : cap;
  };
  // qty of the operation not planned yet (all saved plans + the plans in the form)
  const editorRemaining = (ed) => Math.max(
    planTargetQty() - alreadyPlannedFor(ed?.operation_name, ed?.source_item, ed?.op_ref) - editorQty(ed)
      - (ed?.extra_lots || []).reduce((t, _, j) => t + lotQty(ed, j), 0),
    0
  );
  // the setups of Plan 1 (the operation + the setups added in the form), copied into a new plan
  const editorSetupCopies = (ed) => [
    { cycle_time_min: ed.cycle_time_min, setup_time_min: ed.setup_time_min },
    ...(ed.extra_setups || []).map((s) => ({ cycle_time_min: s.cycle_time_min, setup_time_min: s.setup_time_min }))
  ];
  // "+ Add Plan": copies the operation and its setups; the qty starts as the qty still remaining and
  // the start as "after the previous plan" (both can be changed)
  const addPlanLot = () => setOpEditor((prev) => {
    const fixed = { ...prev, row_qty: prev.row_qty || String(editorQty(prev) || '') };
    const lotsFixed = (fixed.extra_lots || []).map((l, j) => ({ ...l, row_qty: l.row_qty || String(lotQty(fixed, j) || '') }));
    const withNew = { ...fixed, extra_lots: [...lotsFixed, { row_qty: '', start_at: '', setups: editorSetupCopies(prev) }] };
    const j = withNew.extra_lots.length - 1;
    const cap = lotQtyCap(withNew, j);
    withNew.extra_lots[j] = { ...withNew.extra_lots[j], row_qty: cap > 0 ? String(cap) : '' };
    return withNew;
  });
  const updatePlanLot = (j, patch) => setOpEditor((prev) => ({
    ...prev,
    extra_lots: prev.extra_lots.map((l, k) => (k === j ? { ...l, ...patch } : l))
  }));
  const updatePlanLotSetup = (j, i, patch) => setOpEditor((prev) => ({
    ...prev,
    extra_lots: prev.extra_lots.map((l, k) => (k === j ? { ...l, setups: l.setups.map((s, m) => (m === i ? { ...s, ...patch } : s)) } : l))
  }));
  const removePlanLot = (j) => setOpEditor((prev) => ({ ...prev, extra_lots: prev.extra_lots.filter((_, k) => k !== j) }));
  // "Create Additional Plan" from the saved list (any time later): opens the same Add Operation form as a new plan of
  // that operation — operation, process type, workstation, item and every setup (net / setup time) copied from its
  // last plan, Planned Qty = the qty still remaining, Start = after the saved operations (all can be changed)
  const startAdditionalPlan = (op) => {
    const key = planOpGroupKey(op.operation_name, op.source_item);
    const { lotOf } = planOpLots();
    const members = (selectedPlanConfig?.operations || []).filter((o) => o.plan_added && planOpGroupKey(o.operation_name, o.source_item) === key);
    if (!members.length) return;
    const lastLot = Math.max(...members.map(lotOf));
    const setupNo = (o) => Number((String(o.operation_name || '').match(SETUP_RE) || [])[1]) || 1;
    const inLot = members.filter((o) => lotOf(o) === lastLot).sort((a, b) => setupNo(a) - setupNo(b));
    const head = inLot.find(isLotHead) || inLot[0];
    const base = setupBaseName(head.operation_name);
    const remaining = planTargetQty() - alreadyPlannedFor(base, head.source_item, null);
    if (remaining <= 0) { errorToast(`The full plan qty is already planned for ${base}`); return; }
    setOpEditor({
      op_ref: null,
      operation_name: base,
      workstation: head.workstation || '',
      process_type: head.process_type || head.operation_type || 'In-House',
      cycle_time_min: parseFloat(head.cycle_time_min) || '',
      setup_time_min: parseFloat(head.setup_time_min) || '',
      hourly_rate: parseFloat(head.hourly_rate) || '',
      source_item: head.source_item || '',
      subcontractor_id: head.subcontractor_id ? String(head.subcontractor_id) : '',
      vendor_rate: head.vendor_rate !== null && head.vendor_rate !== undefined ? String(head.vendor_rate) : '',
      row_qty: String(remaining),
      extra_setups: inLot.filter((o) => o !== head).map((o) => ({
        cycle_time_min: parseFloat(o.cycle_time_min) || '', setup_time_min: parseFloat(o.setup_time_min) || ''
      })),
      extra_lots: []
    });
    setTimeout(() => document.getElementById('cwo-op-editor')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 0);
  };
  // qty of an operation not planned yet (all its saved plans), for the "Create Additional Plan" button
  const opRemainingQty = (op) => Math.max(planTargetQty() - alreadyPlannedFor(op.operation_name, op.source_item, null), 0);
  // qty planned in Configure Work Order (the lots of one operation add up; the most of any operation counts), 0 = none
  const planPlannedTotal = () => {
    const byOp = new Map();
    (selectedPlanConfig?.operations || []).filter((o) => o.plan_added && isLotHead(o)).forEach((o) => {
      const k = planOpGroupKey(o.operation_name, o.source_item);
      byOp.set(k, (byOp.get(k) || 0) + opPlannedQty(o));
    });
    return Math.min(byOp.size ? Math.max(...byOp.values()) : 0, planTargetQty());
  };
  // qty already in work orders of the plan's item (read only, from Production Scheduling's plan jobs)
  const planWoQty = () => {
    const code = String(selectedPlanConfig?.item_code || '').trim().toLowerCase();
    const wos = planSchedJobs.workOrders || [];
    const mine = wos.filter((w) => code && String(w.itemCode || '').trim().toLowerCase() === code);
    if (!mine.length) return wos.length ? planTargetQty() : 0;
    return mine.reduce((t, w) => t + (Number(w.qty) || 0), 0);
  };
  // planned qty that has no work order yet (an additional plan made after the first work order)
  const planPendingWoQty = () => (selectedPlanConfig?.wo_count > 0 ? Math.max(planPlannedTotal() - planWoQty(), 0) : 0);
  // Start / End of every row of the plans added in the form ([plan][row] = { s, e }), saved with them
  const editorLotTimesRef = useRef([]);
  // a setup added to Plan 1 is added to every plan of the form too (all plans keep the same setups)
  const addSetupRow = () => setOpEditor((prev) => ({
    ...prev,
    extra_setups: [...(prev.extra_setups || []), { cycle_time_min: prev.cycle_time_min, setup_time_min: prev.setup_time_min }],
    extra_lots: (prev.extra_lots || []).map((l) => ({ ...l, setups: [...l.setups, { cycle_time_min: prev.cycle_time_min, setup_time_min: prev.setup_time_min }] }))
  }));
  // A change to a setup's time (qty, net time, setup time, start or end) puts the setups after it back to automatic:
  // each starts when the previous one ends, without clicking anything
  const TIME_KEYS = ['row_qty', 'cycle_time_min', 'setup_time_min', 'start_at', 'end_at'];
  const autoFrom = (list, from) => (list || []).map((s, k) => (k >= from ? { ...s, start_at: '', end_at: '' } : s));
  const updateMainRow = (patch) => setOpEditor((prev) => ({ ...prev, ...patch, extra_setups: autoFrom(prev.extra_setups, 0) }));
  const updateSetupRow = (i, patch) => setOpEditor((prev) => {
    const list = prev.extra_setups.map((s, k) => (k === i ? { ...s, ...patch } : s));
    return { ...prev, extra_setups: Object.keys(patch).some((k) => TIME_KEYS.includes(k)) ? autoFrom(list, i + 1) : list };
  });
  const removeSetupRow = (i) => setOpEditor((prev) => ({
    ...prev,
    // a saved setup removed in the full form is deleted when the form is saved
    removed_setups: prev.extra_setups[i]?.override_id ? [...(prev.removed_setups || []), prev.extra_setups[i].override_id] : prev.removed_setups,
    // the setups after the removed one move up (automatic start)
    extra_setups: autoFrom(prev.extra_setups.filter((_, k) => k !== i), i),
    extra_lots: (prev.extra_lots || []).map((l) => ({ ...l, setups: l.setups.filter((_, m) => m !== i + 1) }))
  }));

  const saveOperation = async () => {
    if (!opEditor?.operation_name?.trim()) { errorToast('Enter the operation name'); return; }
    // one Planned Qty for the operation and all its setups; saved with every row
    const opQty = editorQty(opEditor);
    if (!(opQty > 0)) { errorToast('No qty remaining for this operation — the plan qty is already planned'); return; }
    const rowQtys = [opEditor.row_qty, ...(opEditor.extra_setups || [])].map(() => opQty);
    const lotQtys = (opEditor.extra_lots || []).map((_, j) => lotQty(opEditor, j));
    const emptyLot = lotQtys.findIndex((q) => !(q > 0));
    if (emptyLot >= 0) { errorToast(`No qty remaining for plan ${emptyLot + 2} — lower the qty of the other plans or remove it`); return; }
    const lotNos = editorLotNos(opEditor);
    try {
      setSavingOp(true);
      const token = localStorage.getItem('authToken');
      const { extra_setups: extrasAll = [], extra_lots: lotsAll = [], initial, full_form: fullForm, removed_setups: removedSetups = [], ...mainRaw } = opEditor;
      // Sub-Contract (outsourced) has no times and no setups: new setups are not added (saved ones are kept, without times),
      // each plan is saved as one row
      const subOp = isSubContract(opEditor.process_type);
      const extras = subOp ? extrasAll.filter((s) => s.op_ref) : extrasAll;
      const lots = subOp ? lotsAll.map((l) => ({ ...l, setups: l.setups.slice(0, 1) })) : lotsAll;
      // the Start / End shown in the form are saved with each row ('YYYY-MM-DDTHH:MM')
      const times = editorTimesRef.current || [];
      const p2 = (v) => String(v).padStart(2, '0');
      const dtOut = (d) => (d instanceof Date && !Number.isNaN(d.getTime())
        ? `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`
        : '');
      // a new Plan 2, 3 … of an operation (also allowed after its work order exists)
      const additionalPlan = !opEditor.op_ref && lotNos.first > 1;
      const main = { ...mainRaw, start_at: dtOut(times[0]?.s), end_at: dtOut(times[0]?.e), planned_qty: rowQtys[0], lot_no: lotNos.first, additional_plan: additionalPlan };
      const putOp = async (payload) => {
        const r = await fetch(`${API_BASE}/production-plans/${selectedPlanConfig.id}/operations`, {
          method: 'PUT',
          headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const b = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(b.error || b.message || 'Failed to save operation');
      };
      // the operation itself: saved as before (skipped only when it was not changed and setups are being added)
      const unchanged = initial && (extras.length > 0 || lots.length > 0) && Object.keys(initial).every((k) => String(initial[k] ?? '') === String(main[k] ?? ''));
      if (!unchanged) await putOp(main);
      // saved setups removed in the full form: deleted first, so the numbers below do not count them
      for (const overrideId of removedSetups) {
        const r = await fetch(`${API_BASE}/production-plans/${selectedPlanConfig.id}/operations/${overrideId}`, {
          method: 'DELETE', headers: { 'Authorization': `Bearer ${token}` }
        });
        if (!r.ok) { const b = await r.json().catch(() => ({})); throw new Error(b.error || b.message || 'Failed to remove setup'); }
      }
      // each new setup becomes its own operation of this plan: "<operation> · Setup N"
      const base = setupBaseName(main.operation_name);
      let no = nextSetupNo(main.operation_name);
      const common = {
        op_ref: null,
        workstation: main.workstation, process_type: main.process_type, hourly_rate: main.hourly_rate,
        subcontractor_id: main.subcontractor_id, vendor_rate: main.vendor_rate,
        source_item: main.source_item || planSourceItems()[0] || '',
        additional_plan: additionalPlan
      };
      for (const [xi, s] of extras.entries()) {
        await putOp({
          ...common,
          start_at: dtOut(times[xi + 1]?.s), end_at: dtOut(times[xi + 1]?.e),
          planned_qty: rowQtys[xi + 1],
          lot_no: lotNos.first,
          // full form: the form lists every setup of the operation, so they are numbered in order (Setup 2, 3 …;
          // the operation itself is Setup 1) — a saved setup keeps its row; otherwise a new setup gets the next number
          ...(fullForm
            ? { ...(s.op_ref ? { op_ref: s.op_ref } : {}), operation_name: `${base} · Setup ${xi + 2}` }
            : s.op_ref ? { op_ref: s.op_ref, operation_name: `${base} · Setup ${s.setup_no}` } : { operation_name: `${base} · Setup ${no++}` }),
          cycle_time_min: s.cycle_time_min, setup_time_min: s.setup_time_min
        });
      }
      // each plan added in the form: its first row under the plain operation name, its setups as "<operation> · Setup N"
      const lotTimes = editorLotTimesRef.current || [];
      for (const [j, lot] of lots.entries()) {
        for (const [i, s] of lot.setups.entries()) {
          await putOp({
            ...common,
            start_at: dtOut(lotTimes[j]?.[i]?.s), end_at: dtOut(lotTimes[j]?.[i]?.e),
            planned_qty: lotQtys[j],
            lot_no: lotNos.others[j],
            operation_name: i === 0 ? base : `${base} · Setup ${no++}`,
            cycle_time_min: s.cycle_time_min, setup_time_min: s.setup_time_min
          });
        }
      }
      successToast(lots.length
        ? `${lots.length + 1} plans saved for ${base}`
        : fullForm
          ? `${base} updated for this plan`
        : extras.length
          ? `${extras.length} setup${extras.length > 1 ? 's' : ''} added for ${base}`
          : opEditor.op_ref && !String(opEditor.op_ref).startsWith('ADD:') ? 'Operation updated for this plan' : 'Operation saved for this plan');
      setOpEditor(null);
      await reloadPlanConfig();
    } catch (e) {
      errorToast(e.message);
    } finally {
      setSavingOp(false);
    }
  };

  const removeOperationChange = async (op) => {
    const isAdded = !!op.plan_added;
    const confirm = await Swal.fire({
      title: isAdded ? 'Remove this added operation?' : 'Undo the change to this operation?',
      text: isAdded ? `${op.operation_name} will be removed from this plan.` : `${op.operation_name} goes back to the BOM values.`,
      icon: 'warning', showCancelButton: true, confirmButtonColor: '#ef4444', confirmButtonText: isAdded ? 'Remove' : 'Undo'
    });
    if (!confirm.isConfirmed) return;
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${API_BASE}/production-plans/${selectedPlanConfig.id}/operations/${op.plan_override_id}`, {
        method: 'DELETE', headers: { 'Authorization': `Bearer ${token}` }
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || body.message || 'Failed');
      successToast(isAdded ? 'Operation removed' : 'Change undone');
      await reloadPlanConfig();
    } catch (e) {
      errorToast(e.message);
    }
  };

  const handleRefreshPlanConfig = async () => {
    if (!selectedPlanConfig?.id) return;
    const currentPlanId = selectedPlanConfig.id;
    const currentWoCount = selectedPlanConfig.wo_count || 0;
    try {
      setRefreshingOperations(true);
      // Clear previous cached state immediately
      setSelectedPlanConfig(null);
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/production-plans/${currentPlanId}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();
        setSelectedPlanConfig({ ...data, target_qty: data.saved_target_qty ?? data.target_qty, wo_count: currentWoCount });
        successToast('Operations & process routing refreshed from BOM!');
      } else {
        errorToast('Failed to refresh configuration');
      }
    } catch (error) {
      console.error('Error refreshing plan config:', error);
      errorToast('Failed to refresh configuration');
    } finally {
      setRefreshingOperations(false);
    }
  };

  // woQty: qty planned in Configure Work Order (empty = as before); additional: a work order for an additional plan
  const handleCreateWorkOrders = async (planId, woQty = null, additional = false) => {
    try {
      const result = await Swal.fire({
        title: additional ? `Create Work Order for ${woQty} qty?` : 'Create Work Orders?',
        text: additional
          ? `A new work order is created for the additional plan (${woQty} qty). The existing work orders are not changed.`
          : "This will generate work orders for all assemblies and parts in this plan.",
        icon: 'question',
        showCancelButton: true,
        confirmButtonColor: '#4f46e5',
        cancelButtonColor: '#64748b',
        confirmButtonText: 'Yes, create them!',
        cancelButtonText: 'Cancel'
      });

      if (result.isConfirmed) {
        setInitiatingProduction(true);
        const token = localStorage.getItem('authToken');
        const response = await fetch(`${API_BASE}/work-orders/create-from-plan/${planId}`, {
          method: 'POST',
          headers: woQty
            ? { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' }
            : { 'Authorization': `Bearer ${token}` },
          ...(woQty ? { body: JSON.stringify({ qty: woQty, additional }) } : {})
        });

        if (response.ok) {
          const data = await response.json();
          successToast(data.message || 'Work orders created successfully');
          setConfigModalOpen(false);
          // stay on the Production Plan page (no redirect); refresh the list so it shows the new work orders
          await fetchPlans();
        } else {
          const error = await response.json();
          errorToast(error.error || 'Failed to create work orders');
        }
      }
    } catch (error) {
      console.error('Error creating work orders:', error);
      errorToast('An unexpected error occurred');
    } finally {
      setInitiatingProduction(false);
    }
  };

  const handleTransmitMR = async (planId) => {
    try {
      setLoading(true);
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/production-plans/material-request-items/${planId}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();
        const items = data.items || [];
        const filtered = items.filter(item => {
          const code = (item.item_code || '').toUpperCase().trim();
          return !code.startsWith('ASSEMBLY');
        });
        setMrItems(filtered);
        setMrPlanDetails({
          id: planId,
          planCode: data.plan_code,
          startDate: data.start_date,
          mrId: data.mr_id,
          mrStatus: data.mr_status
        });
        setShowAddItem(false);
        setSelectedNewItem(null);
        setNewItemQty(1);
        setMrModalOpen(true);
        fetchAllStockItems();
      } else {
        const error = await response.json();
        errorToast(error.message || 'Failed to fetch items for Material Request');
      }
    } catch (error) {
      console.error('Error fetching MR items:', error);
      errorToast('Failed to load items for transmission');
    } finally {
      setLoading(false);
    }
  };

  const confirmTransmitMR = async () => {
    if (!mrPlanDetails) return;
    const badSize = mrItems.find(item => !item.request_exists && item._dim_error);
    if (badSize) {
      errorToast(`${badSize.material_name || badSize.item_code || 'Line'}: ${badSize._dim_error}`);
      return;
    }

    try {
      setTransmittingMr(true);
      const token = localStorage.getItem('authToken');

      // Send all items that haven't been requested yet (including IN STOCK items for MR visibility)
      const itemsToRequest = mrItems
        .filter(item => !item.request_exists)
        .map(item => ({
          ...item,
          // If quantity is 0 (e.g. IN STOCK item added manually), fall back to design_qty or 1
          quantity: (Number(item.quantity) > 0)
            ? item.quantity
            : (Number(item.design_qty) > 0 ? item.design_qty : 1)
        }));

      if (itemsToRequest.length === 0) {
        errorToast('No new items found to request');
        return;
      }

      const response = await fetch(`${API_BASE}/production-plans/transmit-mr/${mrPlanDetails.id}`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ items: itemsToRequest })
      });

      if (response.ok) {
        const data = await response.json();
        successToast(data.message || 'Material Request created successfully');
        setMrModalOpen(false);
        fetchPlans();
      } else {
        const error = await response.json();
        errorToast(error.message || 'Failed to transmit Material Request');
      }
    } catch (error) {
      console.error('Error transmitting MR:', error);
      errorToast('An unexpected error occurred');
    } finally {
      setTransmittingMr(false);
    }
  };

  const fetchAllStockItems = async () => {
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/stock/balance?includeAll=true`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();
        setAllStockItems(data);
      }
    } catch (error) {
      console.error('Error fetching stock items:', error);
    }
  };

  const mrMaterialOptions = useMemo(() => {
    const groupedMap = new Map();

    (allStockItems || []).forEach(item => {
      const rawCode = (item.item_code ? String(item.item_code).trim() : '').toUpperCase();
      const rawName = (item.material_name || item.item_name || item.item_description || item.description || '').trim();
      const type = (item.material_type || item.item_group || '').toLowerCase();
      const isRaw = (type.includes('raw') || type === 'rm' || rawCode.startsWith('RAW-') || rawCode.startsWith('RM-')) &&
                    !rawCode.startsWith('CON-') && !rawCode.startsWith('BO-') && !rawCode.startsWith('PAC-') && !rawCode.startsWith('TOOL-') && !rawCode.startsWith('SER-');
      const isConsumable = (type.includes('consum') || type.includes('hardware') || type.includes('packing') || rawCode.startsWith('CON-') || rawCode.startsWith('PAC-'));

      let compositeKey = '';
      if (isRaw) {
        // Grouping key strictly preserving meaningful raw material differences:
        // Material Name + Material Grade + Drawing No
        const gradeKey = (item.material_grade || '').trim().toUpperCase();
        const dwgKey = (item.drawing_no && item.drawing_no !== 'N/A' && item.drawing_no !== '—') ? item.drawing_no.trim().toUpperCase() : '';
        compositeKey = `RAW:::${rawName.toUpperCase()}:::${gradeKey}:::${dwgKey}`;
      } else if (isConsumable) {
        // Group consumables by material_name (or item_code if no name)
        compositeKey = `CON:::${rawName.toUpperCase() || rawCode}`;
      } else {
        // Bought-out, parts, and other items
        compositeKey = `OTHER:::${rawCode || rawName.toUpperCase()}`;
      }

      if (!groupedMap.has(compositeKey)) {
        groupedMap.set(compositeKey, {
          compositeKey,
          isRaw,
          isConsumable,
          material_name: rawName,
          primaryItem: item,
          variants: [item],
          variantCodes: rawCode ? [rawCode] : []
        });
      } else {
        const group = groupedMap.get(compositeKey);
        group.variants.push(item);
        if (rawCode && !group.variantCodes.includes(rawCode)) {
          group.variantCodes.push(rawCode);
        }
        if (!group.primaryItem.shape_id && item.shape_id) {
          group.primaryItem = item;
        }
        if (!group.primaryItem.item_code?.startsWith('RM-') && item.item_code?.startsWith('RM-')) {
          group.primaryItem = item;
        }
        if (item.item_code && group.primaryItem.item_code && item.item_code < group.primaryItem.item_code) {
          group.primaryItem = item;
        }
      }
    });

    const opts = [];
    groupedMap.forEach(group => {
      const primary = group.primaryItem;
      const dims = formatDimensions(primary);
      const variantCount = group.variants.length;
      const matName = group.material_name || primary.material_name || primary.item_code || '';

      let sub = '';
      if ((group.isRaw || group.isConsumable) && variantCount > 1) {
        sub = `${primary.item_code || ''} • ${variantCount} stock sizes available`;
      } else {
        sub = `${dims ? `${dims}\n` : ''}${primary.item_code || ''}${primary.drawing_no && primary.drawing_no !== 'N/A' ? ` [Drg: ${primary.drawing_no}]` : ''}`;
      }

      opts.push({
        label: matName,
        value: primary.item_code || '',
        subLabel: sub,
        description: `${group.variantCodes.join(' ')} ${primary.item_description || ''}`,
        isRaw: group.isRaw,
        isConsumable: group.isConsumable,
        variants: group.variants,
        variantCodes: group.variantCodes,
        primaryItem: primary
      });
    });

    return opts.sort((a, b) => (a.label || '').localeCompare(b.label || ''));
  }, [allStockItems]);

  const selectedMrMaterialValue = useMemo(() => {
    if (!selectedNewItem?.item_code) return '';
    const matched = mrMaterialOptions.find(opt =>
      opt.value === selectedNewItem.item_code ||
      opt.variantCodes?.includes(selectedNewItem.item_code)
    );
    return matched ? matched.value : selectedNewItem.item_code;
  }, [mrMaterialOptions, selectedNewItem]);

  const currentMrMaterialVariants = useMemo(() => {
    if (!selectedNewItem?.item_code) return [];
    const matched = mrMaterialOptions.find(opt =>
      opt.value === selectedNewItem.item_code ||
      opt.variantCodes?.includes(selectedNewItem.item_code)
    );
    return matched?.variants || [];
  }, [mrMaterialOptions, selectedNewItem]);

  const handleSelectMrItem = useCallback((itemCode) => {
    const item = allStockItems.find(i => i.item_code === itemCode);
    setSelectedNewItem(item || null);
    if (item) {
      setNewItemQty(1);
      setNewItemUnit(item.unit || item.uom || 'Nos');

      // Group mapping
      const ig = (item.material_type || item.item_group || "").toLowerCase().replace(/_/g, ' ').trim();
      const matchingGroup = itemGroups.find(g => {
        const gName = g.name.toLowerCase().replace(/_/g, ' ').trim();
        return gName === ig || ig.includes(gName) || gName.includes(ig);
      });
      setNewItemItemGroup(matchingGroup ? matchingGroup.name : item.material_type || item.item_group || '');

      setNewItemWeight(parseFloat(item.weight_per_unit || 0));

      // Material Type
      const materialObj = materials.find(m => String(m.id) === String(item.material_id));
      setNewItemMaterialId(item.material_id || '');
      setNewItemMaterialType(materialObj ? materialObj.name : item.material_grade || '');
      setNewItemDensity(materialObj ? parseFloat(materialObj.density) : parseFloat(item.density || 0));

      // Shape Type
      const shapeObj = shapes.find(s => String(s.id) === String(item.shape_id));
      setNewItemShapeId(item.shape_id || '');
      setNewItemShapeType(shapeObj ? shapeObj.name : '');

      setNewItemLength(item.length || '');
      setNewItemWidth(item.width || '');
      setNewItemThickness(item.thickness || '');
      setNewItemDiameter(item.diameter || '');
      setNewItemOuterDiameter(item.outer_diameter || '');
      setNewItemThreadPitch(item.thread_pitch || item.threadPitch || '');
      setNewItemRate(item.valuation_rate || 0);
    } else {
      setNewItemQty(1);
      setNewItemUnit('');
      setNewItemItemGroup('');
      setNewItemWeight('');
      setNewItemMaterialId('');
      setNewItemMaterialType('');
      setNewItemDensity(0);
      setNewItemShapeId('');
      setNewItemShapeType('');
      setNewItemLength('');
      setNewItemWidth('');
      setNewItemThickness('');
      setNewItemDiameter('');
      setNewItemOuterDiameter('');
      setNewItemThreadPitch('');
      setNewItemRate('');
    }
  }, [allStockItems, itemGroups, materials, shapes]);

  const handleAddNewMrItem = () => {
    if (!selectedNewItem || newItemQty <= 0) return;

    // The stock API object uses item_name and item_code
    const itemCode = selectedNewItem.item_code;
    const itemName = selectedNewItem.item_name || selectedNewItem.material_name;

    // Build a dimension signature for the incoming item
    const incomingDimSig = [
      newItemLength || selectedNewItem.length || '',
      newItemWidth || selectedNewItem.width || '',
      newItemThickness || selectedNewItem.thickness || '',
      newItemDiameter || selectedNewItem.diameter || '',
      newItemOuterDiameter || selectedNewItem.outer_diameter || ''
    ].join('|');

    // Allow same material code but different dimensions. Block only exact duplicates.
    const exists = mrItems.some(item => {
      if (item.item_code !== itemCode && item.material_name !== itemName) return false;
      const d = item.dimensions || {};
      const existingSig = [
        d.length || '',
        d.width || '',
        d.thickness || '',
        d.diameter || '',
        d.outer_diameter || ''
      ].join('|');
      return existingSig === incomingDimSig;
    });

    if (exists) {
      errorToast('This item with the same dimensions already exists in the request list');
      return;
    }

    // Assign a unique localId so deletion is always precise
    const newItem = {
      localId: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      item_code: itemCode,
      material_name: itemName,
      quantity: Number(newItemQty),
      design_qty: newItemDesignQty !== '' ? parseFloat(newItemDesignQty) : null,
      remarks: newItemRemarks || null,
      uom: newItemUnit || selectedNewItem.unit || selectedNewItem.uom || 'Nos',
      inventory: selectedNewItem.current_balance || 0,
      is_fulfilled: false,
      request_exists: false,
      is_manual: true,
      weight_per_unit: parseFloat(newItemWeight || selectedNewItem.weight_per_unit || 0),
      shape_type: newItemShapeType || selectedNewItem.shape_type || '',
      material_grade: newItemMaterialType || selectedNewItem.material_grade || '',
      dimensions: {
        length: newItemLength || selectedNewItem.length || '',
        width: newItemWidth || selectedNewItem.width || '',
        thickness: newItemThickness || selectedNewItem.thickness || '',
        diameter: newItemDiameter || selectedNewItem.diameter || '',
        outer_diameter: newItemOuterDiameter || selectedNewItem.outer_diameter || ''
      }
    };

    setMrItems(prev => [...prev, newItem]);
    setShowAddItem(false);
    setSelectedNewItem(null);
    setNewItemQty(1);
    setNewItemDesignQty('');
    setNewItemRemarks('');
    setNewItemUnit('');
    successToast('Item added to material request');
  };

  const initializeNewPlan = () => {
    fetchReadyItems();
    fetchReadyOrders();
    fetchNextCode();
    setSelectedOrderId('');
    setSelectedOrderDetails(null);
    setDesignOrderItems([]);
    setAvailableBoms([]);
    setSelectedBomId('');
    setIsViewing(false);
    setNewPlan({
      planCode: '',
      planDate: new Date().toISOString().split('T')[0],
      startDate: '',
      endDate: '',
      remarks: '',
      namingSeries: 'PP',
      operationalStatus: 'Draft',
      targetQuantity: 0,
      items: []
    });
    setIsCreating(true);
  };

  const loadPlanDetails = async (id) => {
    try {
      setLoading(true);
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/production-plans/${id}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();

        // Fetch BOM details for each item to support explosion in UI
        const itemsWithBom = await Promise.all(data.items.map(async item => {
          let bomDetails = { materials: [], components: [], operations: [] };
          try {
            const bomResp = await fetch(`${API_BASE}/production-plans/item-bom/${item.sales_order_item_id}`, {
              headers: { 'Authorization': `Bearer ${token}` }
            });
            if (bomResp.ok) {
              bomDetails = await bomResp.json();
            }
          } catch (_e) {
            console.error('Error fetching BOM for item:', item.item_code);
          }

          return {
            salesOrderId: item.sales_order_id,
            salesOrderItemId: item.sales_order_item_id,
            projectName: item.project_name,
            orderNo: item.order_no,
            itemCode: item.item_code,
            description: item.description,
            plannedQty: item.planned_qty,
            totalQty: item.design_qty,
            designQty: item.design_qty,
            alreadyPlannedQty: 0,
            workstationId: item.workstation_id,
            plannedStartDate: item.planned_start_date,
            plannedEndDate: item.planned_end_date,
            materials: bomDetails.materials || [],
            components: bomDetails.components || [],
            operations: bomDetails.operations || []
          };
        }));

        // Enrich materials with authentic BOM shapes & dimensions
        const allBomMaterials = itemsWithBom.flatMap(item => item.materials || []);
        const cleanName = (str) => (str || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const enrichedMaterials = (data.materials || []).map(mat => {
          const matNameClean = cleanName(mat.material_name || mat.description || '');
          const matchedBomMat = allBomMaterials.find(bm => {
            const bmNameClean = cleanName(bm.material_name || bm.description || '');
            return bmNameClean && (bmNameClean === matNameClean || (matNameClean && (bmNameClean.includes(matNameClean) || matNameClean.includes(bmNameClean))));
          });
          if (matchedBomMat) {
            return {
              ...mat,
              shape_type: matchedBomMat.shape_type || matchedBomMat.shape_name || matchedBomMat.shape,
              shape_name: matchedBomMat.shape_name || matchedBomMat.shape_type || matchedBomMat.shape,
              shape: matchedBomMat.shape || matchedBomMat.shape_type,
              dimensions: matchedBomMat.dimensions || mat.dimensions,
              length: mat.length || matchedBomMat.length,
              width: mat.width || matchedBomMat.width,
              thickness: mat.thickness || matchedBomMat.thickness,
              diameter: mat.diameter || matchedBomMat.diameter,
              outer_diameter: mat.outer_diameter || matchedBomMat.outer_diameter,
              thread_pitch: matchedBomMat.thread_pitch || mat.thread_pitch
            };
          }
          return mat;
        });

        setNewPlan({
          id: data.id,
          planCode: data.plan_code,
          planDate: data.plan_date?.split('T')[0],
          startDate: data.start_date?.split('T')[0],
          endDate: data.end_date?.split('T')[0],
          remarks: data.remarks || '',
          namingSeries: data.naming_series || 'PP',
          operationalStatus: data.status,
          materialIssued: !!data.material_issued,
          targetQuantity: data.saved_target_qty ?? data.target_qty,
          items: itemsWithBom,
          subAssemblies: data.subAssemblies,
          materials: enrichedMaterials,
          operations: data.operations
        });

        setSelectedOrderId(data.sales_order_id?.toString() || '');
        setSelectedBomId(data.bom_no?.toString() || '');

        if (data.sales_order_id) {
          fetchOrderDetails(data.sales_order_id, data.bom_no?.toString(), true); // saved plan: keep its saved qty
        } else if (data.items && data.items.length > 0) {
          const boms = data.items.map(item => ({
            id: item.sales_order_item_id,
            item_code: item.item_code,
            description: item.description
          }));
          setAvailableBoms(boms);
        }

        setIsViewing(true);
        setIsCreating(true);
      }
    } catch (error) {
      console.error('Error fetching plan details:', error);
      errorToast('Failed to fetch plan details');
    } finally {
      setLoading(false);
    }
  };

  const loadPlanForEdit = async (id) => {
    try {
      setLoading(true);
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/production-plans/${id}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();

        // Fetch BOM details for each item to support explosion in UI
        const itemsWithBom = await Promise.all(data.items.map(async item => {
          let bomDetails = { materials: [], components: [], operations: [] };
          try {
            const bomResp = await fetch(`${API_BASE}/production-plans/item-bom/${item.sales_order_item_id}`, {
              headers: { 'Authorization': `Bearer ${token}` }
            });
            if (bomResp.ok) {
              bomDetails = await bomResp.json();
            }
          } catch (_e) {
            console.error('Error fetching BOM for item:', item.item_code);
          }

          return {
            salesOrderId: item.sales_order_id,
            salesOrderItemId: item.sales_order_item_id,
            projectName: item.project_name,
            orderNo: item.order_no,
            itemCode: item.item_code,
            description: item.description,
            plannedQty: item.planned_qty,
            totalQty: item.design_qty,
            designQty: item.design_qty,
            alreadyPlannedQty: 0,
            workstationId: item.workstation_id,
            plannedStartDate: item.planned_start_date,
            plannedEndDate: item.planned_end_date,
            materials: bomDetails.materials || [],
            components: bomDetails.components || [],
            operations: bomDetails.operations || []
          };
        }));

        // Enrich materials with authentic BOM shapes & dimensions
        const allBomMaterials = itemsWithBom.flatMap(item => item.materials || []);
        const cleanName = (str) => (str || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const enrichedMaterials = (data.materials || []).map(mat => {
          const matNameClean = cleanName(mat.material_name || mat.description || '');
          const matchedBomMat = allBomMaterials.find(bm => {
            const bmNameClean = cleanName(bm.material_name || bm.description || '');
            return bmNameClean && (bmNameClean === matNameClean || (matNameClean && (bmNameClean.includes(matNameClean) || matNameClean.includes(bmNameClean))));
          });
          if (matchedBomMat) {
            return {
              ...mat,
              shape_type: matchedBomMat.shape_type || matchedBomMat.shape_name || matchedBomMat.shape,
              shape_name: matchedBomMat.shape_name || matchedBomMat.shape_type || matchedBomMat.shape,
              shape: matchedBomMat.shape || matchedBomMat.shape_type,
              dimensions: matchedBomMat.dimensions || mat.dimensions,
              length: mat.length || matchedBomMat.length,
              width: mat.width || matchedBomMat.width,
              thickness: mat.thickness || matchedBomMat.thickness,
              diameter: mat.diameter || matchedBomMat.diameter,
              outer_diameter: mat.outer_diameter || matchedBomMat.outer_diameter,
              thread_pitch: matchedBomMat.thread_pitch || mat.thread_pitch
            };
          }
          return mat;
        });

        setNewPlan({
          id: data.id,
          planCode: data.plan_code,
          planDate: data.plan_date?.split('T')[0],
          startDate: data.start_date?.split('T')[0],
          endDate: data.end_date?.split('T')[0],
          remarks: data.remarks || '',
          namingSeries: data.naming_series || 'PP',
          operationalStatus: data.status,
          materialIssued: !!data.material_issued,
          targetQuantity: data.saved_target_qty ?? data.target_qty,
          items: itemsWithBom,
          subAssemblies: data.subAssemblies,
          materials: enrichedMaterials,
          operations: data.operations
        });

        setSelectedOrderId(data.sales_order_id?.toString() || '');
        setSelectedBomId(data.bom_no?.toString() || '');
        if (data.sales_order_id) {
          fetchOrderDetails(data.sales_order_id, data.bom_no?.toString(), true); // saved plan: keep its saved qty
        }
        setIsViewing(false);
        setIsCreating(true);
      }
    } catch (error) {
      console.error('Error fetching plan details:', error);
      errorToast('Failed to fetch plan details');
    } finally {
      setLoading(false);
    }
  };

  const handleEditPlan = (id) => {
    navigate(`${deptPrefix}/production-plan/edit/${id}`);
  };

  const handleCreateNew = () => {
    navigate(`${deptPrefix}/production-plan/new`);
  };

  const handleViewPlan = async (id) => {
    navigate(`${deptPrefix}/production-plan/view/${id}`);
  };

  // keepSavedQty: a saved plan is being opened (view / edit) — its saved Target / Planned Qty is kept,
  // the design order qty is only shown as Design Qty
  const fetchOrderDetails = async (orderId, targetBomIdToSelect = null, keepSavedQty = false) => {
    try {
      const token = localStorage.getItem('authToken');

      // Fetch Design Order Items
      let designData = [];
      const designResp = await fetch(`${API_BASE}/design-orders/by-sales-order/${orderId}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (designResp.ok) {
        designData = await designResp.json();
        setDesignOrderItems(designData);
      }

      const response = await fetch(`${API_BASE}/production-plans/sales-order/${orderId}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();
        setSelectedOrderDetails(data);

        // Populate available BOMs from SO items
        // Filter to ensure we only show BOMs for this specific order and avoid duplicates by identity
        const rawItems = (data.items && data.items.length > 0) ? data.items : (designData || []);
        const seen = new Set();
        const filteredBoms = rawItems.filter(item => {
          if (!item) return false;

          // Ensure item belongs to the selected order (some fallback items might not)
          const itemOrderId = item.order_id || item.sales_order_id;
          if (itemOrderId && String(itemOrderId) !== String(orderId)) return false;

          // 1. Exclude Child Parts (parent_bom_id must be null or undefined)
          if (item.parent_bom_id !== null && item.parent_bom_id !== undefined) return false;

          // 2. Exclude "No Code" / placeholder BOMs (e.g. XXX, No Code, or null/empty item code)
          const code = (item.item_code || '').toUpperCase().trim();
          const desc = (item.description || '').toUpperCase().trim();
          if (!code || code === 'XXX' || code === 'NO CODE' || code.includes('NO CODE') || desc.includes('NO CODE') || code.startsWith('XXX-') || code.includes('NO_CODE')) return false;

          // 3. Prevent duplicate PART BOMs by keeping track of uniqueness
          const identityKey = `${code}-${(item.drawing_no || '').trim()}`;
          if (seen.has(identityKey)) return false;
          seen.add(identityKey);

          return true;
        });
        setAvailableBoms(filteredBoms);

        if (targetBomIdToSelect) {
          setSelectedBomId(targetBomIdToSelect);
          const itemInReady = (filteredBoms || []).find(item => {
            if (!item) return false;
            const itemId = (item.id || item.sales_order_item_id || item.order_item_id)?.toString();
            const itemDrawing = (item.drawing_no || item.bom_no)?.toString();
            const isMatch = itemId === String(targetBomIdToSelect) || itemDrawing === String(targetBomIdToSelect);
            if (orderId && isMatch) {
              const itemOrderId = item.sales_order_id || item.order_id;
              return String(itemOrderId) === String(orderId);
            }
            return isMatch;
          }) || (readyItems || []).find(item => {
            if (!item) return false;
            const itemId = (item.id || item.sales_order_item_id || item.order_item_id)?.toString();
            const itemDrawing = (item.drawing_no || item.bom_no)?.toString();
            const isMatch = itemId === String(targetBomIdToSelect) || itemDrawing === String(targetBomIdToSelect);
            if (orderId && isMatch) {
              const itemOrderId = item.sales_order_id || item.order_id;
              return String(itemOrderId) === String(orderId);
            }
            return isMatch;
          });

          if (itemInReady) {
            const designItem = designData.find(d =>
              String(d.item_code).trim() === String(itemInReady.item_code).trim() &&
              (String(d.drawing_no || '').trim() === String(itemInReady.drawing_no || '').trim())
            );

            const designQty = designItem ? parseFloat(designItem.qty || 0) : parseFloat(itemInReady.total_qty || itemInReady.quantity || 1);
            
            // Map to readyItems to resolve correct sales_order_item_id (soi.id) if possible
            const matchingReadyItem = (readyItems || []).find(r => 
              r && 
              String(r.item_code).trim() === String(itemInReady.item_code).trim() &&
              String(r.drawing_no || '').trim() === String(itemInReady.drawing_no || '').trim() &&
              String(r.sales_order_id || r.order_id) === String(itemInReady.sales_order_id || itemInReady.order_id)
            );
            const resolvedItem = itemInReady || matchingReadyItem;
            const salesOrderItemId = itemInReady.sales_order_item_id || itemInReady.id || matchingReadyItem?.sales_order_item_id || matchingReadyItem?.id || itemInReady.order_item_id;
            const orderNo = itemInReady.order_no || data.order_no;
            const projectName = itemInReady.project_name || data.project_name;

            let bomDetails = { materials: [], components: [], operations: [] };
            try {
              const drawingParam = encodeURIComponent(itemInReady.drawing_no || '');
              const itemCodeParam = encodeURIComponent(itemInReady.item_code || '');
              const bomResp = await fetch(`${API_BASE}/production-plans/item-bom/${salesOrderItemId}?drawing_no=${drawingParam}&item_code=${itemCodeParam}`, {
                headers: { 'Authorization': `Bearer ${token}` }
              });
              if (bomResp.ok) {
                const bomData = await bomResp.json();
                if (bomData) bomDetails = bomData;
              }
            } catch (error) {
              console.error('Error fetching BOM details:', error);
            }

            setNewPlan(prev => {
              // a saved plan keeps the qty it was saved with; a new plan takes the design order qty
              const savedQty = keepSavedQty ? (parseFloat(prev.targetQuantity) || designQty) : designQty;
              return {
              ...prev,
              targetQuantity: savedQty,
              items: [{
                salesOrderId: itemInReady.sales_order_id,
                salesOrderItemId: salesOrderItemId,
                projectName: projectName,
                orderNo: orderNo,
                itemCode: itemInReady.item_code,
                description: itemInReady.description,
                plannedQty: savedQty,
                totalQty: parseFloat(itemInReady.total_qty || itemInReady.quantity || 0),
                designQty: designQty,
                alreadyPlannedQty: parseFloat(itemInReady.already_planned_qty || 0),
                bom_no: itemInReady.drawing_no || itemInReady.bom_no || 'BOM-' + (salesOrderItemId || 'REF'),
                workstationId: '',
                plannedStartDate: prev.startDate,
                plannedEndDate: prev.endDate,
                materials: bomDetails.materials || [],
                components: bomDetails.components || [],
                operations: bomDetails.operations || []
              }]
              };
            });
          }
        } else if (filteredBoms.length === 1 && filteredBoms[0]) {
          const firstBom = filteredBoms[0];
          const singleBomId = firstBom.drawing_no || firstBom.bom_no || (firstBom.id || firstBom.sales_order_item_id || firstBom.order_item_id)?.toString();
          if (singleBomId) {
            setSelectedBomId(singleBomId);
            handleBomSelect(singleBomId, filteredBoms, designData);
          }
        }
      }
    } catch (error) {
      console.error('Error fetching SO details:', error);
      errorToast('Failed to fetch sales order details');
    }
  };

  const handleOrderSelect = async (orderId) => {
    // Validation: block Sales Orders without a ready BOM (cost > 0 with materials/components)
    if (orderId) {
      const so = productionReadyOrders.find(o => String(o.id) === String(orderId));
      if (so && so.bom_ready === false) {
        errorToast(`BOM not ready for ${so.order_no}. Add materials and approve the BOM (cost > 0) for at least one drawing${so.bom_pending_drawings ? `: ${so.bom_pending_drawings}` : ''}.`);
        return;
      }
    }
    setSelectedOrderId(orderId);
    setSelectedBomId('');
    setAvailableBoms([]);
    setDesignOrderItems([]);
    setIsViewing(false);

    if (!orderId) {
      setSelectedOrderDetails(null);
      setNewPlan(prev => ({
        ...prev,
        targetQuantity: 0,
        items: []
      }));
      return;
    }

    await fetchOrderDetails(orderId);
  };

  const handleBomSelect = (bomId, itemsOverride = null, designItemsOverride = null) => {
    const finalBomId = bomId?.toString();
    setSelectedBomId(finalBomId);
    setIsViewing(false);
    if (!finalBomId) {
      setNewPlan(prev => ({
        ...prev,
        targetQuantity: 0,
        items: []
      }));
      return;
    }

    // When a BOM is selected, find the item in designOrderItems or selectedOrderDetails and select it
    // The user wants STRICT behavior: only this item should be in the plan
    const itemsToSearch = itemsOverride || selectedOrderDetails?.items || readyItems || [];
    const itemInReady = itemsToSearch.find(item => {
      if (!item) return false;
      const itemId = (item.id || item.sales_order_item_id || item.order_item_id)?.toString();
      const itemDrawing = (item.drawing_no || item.bom_no)?.toString();
      const isMatch = itemId === finalBomId || itemDrawing === finalBomId;
      if (selectedOrderId && isMatch) {
        const itemOrderId = item.sales_order_id || item.order_id;
        return String(itemOrderId) === String(selectedOrderId);
      }
      return isMatch;
    });

    if (itemInReady) {
      const itemOrderId = itemInReady.sales_order_id;
      if (!selectedOrderId && itemOrderId && String(itemOrderId) !== String(selectedOrderId)) {
        // User selected the Drawing first: perform bidirectional sync
        setSelectedOrderId(String(itemOrderId));
        fetchOrderDetails(itemOrderId, finalBomId);
        return;
      }

      const designItemsToSearch = designItemsOverride || designOrderItems;
      // Find matching design order item to get quantity
      const designItem = designItemsToSearch.find(d =>
        String(d.item_code).trim() === String(itemInReady.item_code).trim() &&
        (String(d.drawing_no || '').trim() === String(itemInReady.drawing_no || '').trim())
      );

      const designQty = designItem ? parseFloat(designItem.qty || 0) : parseFloat(itemInReady.total_qty || itemInReady.quantity || 1);

      // Map to readyItems to resolve correct sales_order_item_id (soi.id) if possible
      const matchingReadyItem = (readyItems || []).find(r => 
        r && 
        String(r.item_code).trim() === String(itemInReady.item_code).trim() &&
        String(r.drawing_no || '').trim() === String(itemInReady.drawing_no || '').trim() &&
        String(r.sales_order_id || r.order_id) === String(itemInReady.sales_order_id || itemInReady.order_id)
      );
      const resolvedItem = itemInReady || matchingReadyItem;
      // Clear existing items and only add this one
      const salesOrderItemId = itemInReady.sales_order_item_id || itemInReady.id || matchingReadyItem?.sales_order_item_id || matchingReadyItem?.id || itemInReady.order_item_id;
      const orderNo = itemInReady.order_no || selectedOrderDetails?.order_no;
      const projectName = itemInReady.project_name || selectedOrderDetails?.project_name;

      const fetchAndSetItem = async () => {
        let bomDetails = { materials: [], components: [], operations: [] };
        try {
          const token = localStorage.getItem('authToken');
          const drawingParam = encodeURIComponent(itemInReady.drawing_no || '');
          const itemCodeParam = encodeURIComponent(itemInReady.item_code || '');
          const response = await fetch(`${API_BASE}/production-plans/item-bom/${salesOrderItemId}?drawing_no=${drawingParam}&item_code=${itemCodeParam}`, {
            headers: { 'Authorization': `Bearer ${token}` }
          });
          if (response.ok) {
            const data = await response.json();
            if (data) {
              bomDetails = data;
            }
          }
        } catch (error) {
          console.error('Error fetching BOM details:', error);
        }

        setNewPlan(prev => ({
          ...prev,
          targetQuantity: designQty,
          items: [{
            salesOrderId: itemInReady.sales_order_id,
            salesOrderItemId: salesOrderItemId,
            projectName: projectName,
            orderNo: orderNo,
            itemCode: itemInReady.item_code,
            description: itemInReady.description,
            plannedQty: designQty,
            totalQty: parseFloat(itemInReady.total_qty || itemInReady.quantity || 0),
            designQty: designQty,
            alreadyPlannedQty: parseFloat(itemInReady.already_planned_qty || 0),
            bom_no: itemInReady.drawing_no || itemInReady.bom_no || 'BOM-' + (salesOrderItemId || 'REF'),
            workstationId: '',
            plannedStartDate: prev.startDate,
            plannedEndDate: prev.endDate,
            materials: bomDetails.materials || [],
            components: bomDetails.components || [],
            operations: bomDetails.operations || []
          }]
        }));
      };

      fetchAndSetItem();
    }
  };

  const toggleItemSelection = async (item, designItemsOverride = null) => {
    const itemsToUse = designItemsOverride || designOrderItems;
    const salesOrderItemId = item.id || item.sales_order_item_id || item.order_item_id;
    const exists = newPlan.items.find(i => i.salesOrderItemId === salesOrderItemId);

    if (exists) {
      setNewPlan(prev => ({
        ...prev,
        items: prev.items.filter(i => i.salesOrderItemId !== salesOrderItemId)
      }));
    } else {
      // Fetch BOM details for this item
      let bomDetails = { materials: [], components: [], operations: [] };
      try {
        const token = localStorage.getItem('authToken');
        const drawingParam = encodeURIComponent(item.drawing_no || '');
        const itemCodeParam = encodeURIComponent(item.item_code || '');
        const response = await fetch(`${API_BASE}/production-plans/item-bom/${salesOrderItemId}?drawing_no=${drawingParam}&item_code=${itemCodeParam}`, {
          headers: { 'Authorization': `Bearer ${token}` }
        });
        if (response.ok) {
          bomDetails = await response.json();
        }
      } catch (error) {
        console.error('Error fetching BOM details:', error);
      }

      // Find matching design order item to get quantity
      const designItem = itemsToUse.find(d =>
        String(d.item_code).trim() === String(item.item_code).trim() &&
        (String(d.drawing_no || '').trim() === String(item.drawing_no || '').trim())
      );

      const designQty = designItem ? parseFloat(designItem.qty || 0) : parseFloat(item.total_qty || item.quantity || 1);

      setNewPlan(prev => ({
        ...prev,
        targetQuantity: designQty,
        items: [...prev.items, {
          salesOrderId: item.sales_order_id,
          salesOrderItemId: salesOrderItemId,
          projectName: item.project_name,
          orderNo: item.order_no,
          itemCode: item.item_code,
          description: item.description,
          plannedQty: designQty,
          totalQty: parseFloat(item.total_qty || item.quantity || 0),
          designQty: designQty,
          alreadyPlannedQty: parseFloat(item.already_planned_qty || 0),
          workstationId: '',
          plannedStartDate: prev.startDate,
          plannedEndDate: prev.endDate,
          // Store fetched BOM details
          materials: bomDetails.materials || [],
          components: bomDetails.components || [],
          operations: bomDetails.operations || []
        }]
      }));
    }
  };

  const planDetails = useMemo(() => {
    // 0. Pre-build a map: itemCode → effective planned qty for each plan item.
    //    For a Part item that is 3× per Assembly (Assembly qty=5), effective qty = 15.
    //    This is derived from the ASSEMBLY's component list (comp.quantity × Assembly.plannedQty).
    //    Falls back to item.plannedQty (= design qty = 5) for top-level FG items.
    const itemEffectiveQtyMap = new Map();
    newPlan.items.forEach(item => {
      const ownQty = parseFloat(item.plannedQty || newPlan.targetQuantity || 1);
      (item.components || []).forEach(comp => {
        const compCode = comp.component_code || comp.item_code;
        if (!compCode) return;
        const compQty = parseFloat(comp.quantity || comp.required_qty || 0);
        const effectiveQty = compQty * ownQty;
        // If the same component appears in multiple parent assemblies, sum up
        itemEffectiveQtyMap.set(compCode, (itemEffectiveQtyMap.get(compCode) || 0) + effectiveQty);
      });
      // Ensure every plan item has at least its own qty registered
      if (!itemEffectiveQtyMap.has(item.itemCode)) {
        itemEffectiveQtyMap.set(item.itemCode, ownQty);
      }
    });

    // 1. Collect materials
    const consolidatedMaterialsMap = new Map();
    const processedMaterialSOItems = new Set();

    newPlan.items.forEach(item => {
      const soItemId = item.salesOrderItemId;

      (item.materials || []).forEach(mat => {
        const itemCode = mat.item_code || mat.material_code || mat.itemCode || '';
        const matName = mat.description || mat.material_name || mat.materialName || mat.item || '';
        const matCat = mat.material_category || ((mat.depth <= 1) ? 'CORE' : 'EXPLODED');

        const weightMultiplier = mat.is_kg_material ? (parseFloat(mat.total_wt) || 1) : 1;
        
        let baseQty = 0;
        if (mat.required_qty !== undefined && mat.required_qty !== null && mat.required_qty !== '') {
          baseQty = parseFloat(mat.required_qty);
        } else {
          baseQty = parseFloat(mat.qty_per_pc || 0) * weightMultiplier;
        }

        const itemPlannedQty = parseFloat(item.plannedQty || newPlan.targetQuantity || 1);
        const plannedQty = baseQty * itemPlannedQty;

        // Calculate pieces required per top-level assembly item
        const pcsPerTopAssembly = mat.is_kg_material
          ? (mat.total_wt > 0 ? (baseQty / mat.total_wt) : parseFloat(mat.qty_per_pc || 0))
          : baseQty;

        const designQtyForMaterial = Math.round(pcsPerTopAssembly * itemPlannedQty);

        // Determine which source item produced this material:
        const sourceItemCode = mat.source_assembly || item.itemCode;

        // Use a key that represents the material identity - de-duplicate by code, name, type, shape, unit, and dimensions
        const len = Number(mat.length || (mat.dimensions && mat.dimensions.length)) || 0;
        const wid = Number(mat.width || (mat.dimensions && mat.dimensions.width)) || 0;
        const thk = Number(mat.thickness || (mat.dimensions && mat.dimensions.thickness)) || 0;
        const dia = Number(mat.diameter || (mat.dimensions && mat.dimensions.diameter)) || 0;
        const od = Number(mat.outer_diameter || (mat.dimensions && mat.dimensions.outer_diameter)) || 0;

        const itemCodeKey = (mat.item_code || mat.material_code || mat.itemCode || mat.item || '').toLowerCase().trim();
        const matTypeKey = (mat.material_type || mat.materialType || '').toLowerCase().trim();
        const shapeTypeKey = (mat.shape_type || mat.shape_name || mat.shape || '').toLowerCase().trim();

        const mKey = `${itemCodeKey}_${matName.toLowerCase().trim()}_${matTypeKey}_${shapeTypeKey}_${(mat.uom || mat.unit || '').toLowerCase().trim()}-${len}-${wid}-${thk}-${dia}-${od}`;

        // If this is a material and we've already processed this identity from this SO Item,
        // we might be double-counting if the recursion hits it multiple times.
        const soItemMaterialKey = `${soItemId}-${mKey}`;

        const bomRef = mat.bom_no || mat.bom_ref || item.bom_no || 'BOM-REF';

        if (consolidatedMaterialsMap.has(mKey)) {
          const existing = consolidatedMaterialsMap.get(mKey);

          // Sum up quantities for the same material
          existing.totalPlannedQty += plannedQty;
          existing.required_qty = (parseFloat(existing.required_qty) || 0) + plannedQty;
          
          // Sum the design qty instead of taking the largest
          existing.totalDesignQty = (parseFloat(existing.totalDesignQty) || 0) + designQtyForMaterial;

          if (matCat === 'CORE') existing.material_category = 'CORE';

          // Merge BOM reference
          if (bomRef && existing.bom_no && !existing.bom_no.includes(bomRef)) {
            existing.bom_no = `${existing.bom_no}, ${bomRef}`;
          }
          // Merge source assembly
          if (sourceItemCode && existing.source_assembly && !existing.source_assembly.includes(sourceItemCode)) {
            existing.source_assembly = `${existing.source_assembly}, ${sourceItemCode}`;
          }
        } else {
          consolidatedMaterialsMap.set(mKey, {
            ...mat,
            item_code: itemCode,
            material_name: matName,
            material_category: matCat,
            totalDesignQty: designQtyForMaterial,
            totalPlannedQty: plannedQty,
            required_qty: plannedQty,
            bomQty: baseQty,
            bom_no: bomRef,
            source_assembly: sourceItemCode,
            source_fg: item.description || item.itemCode
          });
        }
        processedMaterialSOItems.add(soItemMaterialKey);
      });
    });
    const allMaterials = Array.from(consolidatedMaterialsMap.values());

    // 2. Collect all potential sub-assemblies (components)
    const consolidatedComponentsMap = new Map();
    if (isViewing) {
      (newPlan.subAssemblies || []).forEach(sa => {
        const key = sa.item_code || sa.itemCode;
        consolidatedComponentsMap.set(key, sa);
      });
    } else {
      newPlan.items.forEach(item => {
        (item.components || []).forEach(comp => {
          const uom = (comp.unit || comp.uom || '').toUpperCase();
          const isKg = uom === 'KG';
          const weight = parseFloat(comp.weight_per_unit || 0);
          const weightMultiplier = (isKg && weight > 0) ? weight : 1;

          const baseQty = parseFloat(comp.quantity || 0) * weightMultiplier;
          const itemPlannedQty = parseFloat(item.plannedQty || newPlan.targetQuantity || 1);
          const totalQty = baseQty * itemPlannedQty;
          const itemCode = comp.item_code || comp.component_code;
          const key = itemCode;

          if (consolidatedComponentsMap.has(key)) {
            const existing = consolidatedComponentsMap.get(key);
            existing.plannedQty += totalQty;
            existing.requiredQty += totalQty;
            existing.required_qty += totalQty;
            existing.bomQty = baseQty;
          } else {
            consolidatedComponentsMap.set(key, {
              ...comp,
              itemCode: itemCode,
              item_code: itemCode,
              bomNo: comp.bom_no || 'BOM-SUB',
              designQty: itemPlannedQty,
              plannedQty: totalQty,
              parentDesignQty: itemPlannedQty,
              parentPlannedQty: itemPlannedQty,
              requiredQty: totalQty,
              required_qty: totalQty,
              bomQty: baseQty,
              source_fg: item.description || item.itemCode,
              is_kg_material: isKg,
              total_wt: weight
            });
          }
        });
      });
    }
    const rawComponents = Array.from(consolidatedComponentsMap.values());

    // 3. Keep exactly the 32 Part items in Scope to Produce (subAssembliesToDisplay) unchanged
    const subAssembliesToDisplay = rawComponents.filter(c => {
      const code = (c.itemCode || c.item_code || '').toUpperCase();
      return !code.startsWith('CON-');
    });

    // Helper: identify direct Bought-Out / hardware / consumable items to include in Materials section
    const isBoughtOutComponent = (comp) => {
      const code = String(comp.component_code || comp.item_code || comp.itemCode || '').toUpperCase().trim();
      const group = String(comp.item_group || '').toUpperCase().trim();
      const type = String(comp.item_type || comp.material_type || '').toUpperCase().trim();

      if (
        comp.is_bought_out === true || comp.is_bought_out === 1 ||
        group.includes('BOUGHT') || group.includes('CONSUMABLE') || group.includes('HARDWARE') || group.includes('STANDARD') ||
        type.includes('BOUGHT') || code.startsWith('BO-') || code.startsWith('BO_') || code.startsWith('CONS-') || code.startsWith('CON-')
      ) {
        return true;
      }

      // If not a manufactured part (does not start with PART- or ASSEMBLY- or SA-)
      const isManufactured = code.startsWith('PART-') || code.startsWith('ASSEMBLY-') || code.startsWith('SA-') || code.startsWith('FG-');
      if (!isManufactured) {
        return true;
      }

      return false;
    };

    // Direct Bought-Out items belonging to Parent Assembly BOM are routed to the Materials section
    const componentsAsMaterials = rawComponents.filter(c => {
      return isBoughtOutComponent(c);
    }).map(c => {
      const uom = c.unit || c.uom || 'Nos';
      const isKg = uom.toUpperCase() === 'KG' || Boolean(c.is_kg_material);

      return {
        ...c,
        material_name: c.description || c.item_name || 'Bought-Out Item',
        description: c.description || 'Bought-Out item from BOM',
        required_qty: isViewing ? (c.required_qty || c.plannedQty) : c.plannedQty,
        design_qty: isViewing ? (c.design_qty || c.designQty) : c.designQty,
        uom: uom,
        unit: uom,
        warehouse: c.targetWarehouse || c.warehouse || 'Store - NC',
        material_category: 'CORE',
        bom_ref: c.bomNo || c.bom_no || '-',
        item_code: c.itemCode || c.item_code || c.component_code,
        totalDesignQty: c.designQty || c.parentDesignQty || 0,
        totalPlannedQty: isViewing ? (c.required_qty || c.plannedQty) : c.plannedQty,
        bom_no: c.bomNo || c.bom_no || '-',
        bomQty: c.bomQty || 1,
        source_fg: c.source_fg || '-',
        dimensions: c.dimensions || null,
        is_kg_material: isKg,
        total_wt: c.total_wt || c.weight_per_unit || 0
      };
    });

    // 4. Combine into final Material list (all direct materials + direct bought-out items)
    let materialsToDisplay = isViewing ? (newPlan.materials || []).map(m => {
      const allBomMats = newPlan.items.flatMap(it => it.materials || []);
      const cleanName = (str) => (str || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const matNameClean = cleanName(m.material_name || m.description || '');
      const matchedBomMat = allBomMats.find(bm => {
        const bmName = cleanName(bm.material_name || bm.description || '');
        return bmName && (bmName === matNameClean || (matNameClean && (bmName.includes(matNameClean) || matNameClean.includes(bmName))));
      });
      return {
        ...m,
        shape_type: matchedBomMat?.shape_type || matchedBomMat?.shape_name || matchedBomMat?.shape || m.shape_type,
        shape_name: matchedBomMat?.shape_name || matchedBomMat?.shape_type || matchedBomMat?.shape || m.shape_name,
        shape: matchedBomMat?.shape || matchedBomMat?.shape_type || m.shape,
        length: m.length || matchedBomMat?.length,
        width: m.width || matchedBomMat?.width,
        thickness: m.thickness || matchedBomMat?.thickness,
        diameter: m.diameter || matchedBomMat?.diameter,
        outer_diameter: m.outer_diameter || matchedBomMat?.outer_diameter,
        thread_pitch: matchedBomMat?.thread_pitch || m.thread_pitch,
        bomQty: m.bom_qty || (parseFloat(m.design_qty || newPlan.targetQuantity || 1) > 0 ? parseFloat(m.required_qty || 0) / parseFloat(m.design_qty || newPlan.targetQuantity || 1) : 0)
      };
    }) : allMaterials;

    // Merge direct bought-out items into materials if not already present
    componentsAsMaterials.forEach(cam => {
      const codeMatch = (m) => {
        const mCode = String(m.item_code || m.itemCode || '').trim().toLowerCase();
        const camCode = String(cam.item_code || cam.itemCode || '').trim().toLowerCase();
        const mDesc = String(m.material_name || m.description || '').trim().toLowerCase();
        const camDesc = String(cam.material_name || cam.description || '').trim().toLowerCase();
        return (mCode && camCode && mCode === camCode) || (mDesc && camDesc && mDesc === camDesc);
      };
      if (!materialsToDisplay.some(codeMatch)) {
        materialsToDisplay.push(cam);
      }
    });

    const coreMaterials = materialsToDisplay.filter(m => m.material_category === 'CORE');
    const explodedMaterials = materialsToDisplay.filter(m => m.material_category === 'EXPLODED');

    const operationsToDisplay = (isViewing
      ? (newPlan.operations || []).map(op => ({
        ...op,
        operation_name: op.operation_name || op.name,
        workstation: op.workstation || op.workstation_name,
        base_hour: op.base_hour ?? op.base_time ?? op.cycle_time_min ?? 0,
        itemCode: (op.itemCode || op.source_item || '').toString().trim()
      }))
      : newPlan.items.flatMap(item => (item.operations || []).map(op => ({
        ...op,
        itemCode: (op.source_item || op.itemCode || item.itemCode || item.item_code || '').toString().trim(),
        operation_name: op.operation_name || op.name,
        workstation: op.workstation || op.workstation_name,
        base_hour: op.base_hour ?? op.base_time ?? op.cycle_time_min ?? 0,
        source_fg: item.itemCode
      })))).sort((a, b) => {
        const typeA = (a.item_type || a.itemType || 'FG').toUpperCase();
        const typeB = (b.item_type || b.itemType || 'FG').toUpperCase();
        const isA_SA = typeA === 'SUB ASSEMBLY' || typeA === 'SA';
        const isB_SA = typeB === 'SUB ASSEMBLY' || typeB === 'SA';
        if (isA_SA && !isB_SA) return -1;
        if (!isA_SA && isB_SA) return 1;
        return (a.step_no || a.step || 0) - (b.step_no || b.step || 0);
      });

    return {
      materialsToDisplay,
      subAssembliesToDisplay,
      operationsToDisplay,
      coreMaterials,
      explodedMaterials,
      totalMaterialCount: materialsToDisplay.length
    };
  }, [newPlan.items, newPlan.targetQuantity, isViewing, newPlan.materials, newPlan.subAssemblies, newPlan.operations]);

  const toggleRow = (id) => {
    setExpandedRows(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const renderOperationsAccordion = (itemCode, allOperations) => {
    const targetCode = String(itemCode || '').trim().toUpperCase();

    const filteredOps = allOperations.filter(op => {
      const opCode = String(op.itemCode || op.item_code || op.source_item || op.sourceItem || '').trim().toUpperCase();
      return opCode === targetCode;
    });

    if (filteredOps.length === 0) {
      return (
        <div className="p-4 text-center text-slate-400 italic bg-slate-50/30">
          No operations defined for this item.
        </div>
      );
    }

    return (
      <div className="bg-slate-50/50 p-4 border-t border-slate-100 shadow-inner">
        <div className="flex items-center gap-2 mb-3">
          <Activity className="w-4 h-4 text-indigo-500" />
          <h4 className="text-xs  text-slate-700  ">Manufacturing Operations</h4>
        </div>
        <div className="grid grid-cols-1 gap-2">
          {filteredOps.map((op, i) => {
            const cycleTime = parseFloat(op.cycle_time_min || op.base_time || 0);
            const setupTime = parseFloat(op.setup_time_min || 0);
            const hourlyRate = parseFloat(op.hourly_rate || op.rate || 0);
            const totalHours = (cycleTime + setupTime) / 60;
            const totalCost = totalHours * hourlyRate;

            return (
              <div key={i} className="flex items-center justify-between bg-white p-3 rounded border border-slate-200 shadow-sm hover:border-indigo-200 transition-colors">
                <div className="flex items-center gap-3">
                  <div className="w-6 h-6 bg-indigo-50 text-indigo-600  flex items-center justify-center text-xs  ">
                    {i + 1}
                  </div>
                  <div>
                    <div className="text-xs  text-slate-800">{op.operation_name}</div>
                    <div className="flex items-center gap-3 mt-1 text-xs  text-slate-500 ">
                      <span className="flex items-center gap-1">
                        <Settings className="w-3 h-3" /> {op.workstation || 'N/A'}
                      </span>
                      <span className="flex items-center gap-1">
                        <Layers className="w-3 h-3" /> {op.process_type || op.operation_type || 'In-House'}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-6">
                  <div className="text-right">
                    <div className="text-xs  text-slate-400  er">Cycle / Setup</div>
                    <div className="text-xs  text-slate-700">{cycleTime}m / {setupTime}m</div>
                  </div>
                  <div className="text-right">
                    <div className="text-xs  text-slate-400  er">Rate / Hr</div>
                    <div className="text-xs  text-slate-700">₹{hourlyRate.toFixed(2)}</div>
                  </div>
                  <div className="text-right min-w-[80px]">
                    <div className="text-xs  text-slate-400  er">Total Cost</div>
                    <div className="text-xs  text-emerald-600">₹{totalCost.toFixed(2)}</div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const renderCreateForm = () => {
    const {
      materialsToDisplay,
      subAssembliesToDisplay,
      operationsToDisplay,
      coreMaterials,
      explodedMaterials
    } = planDetails;

    const totalMaterialCount = materialsToDisplay.length;

    const fgColumns = [
      {
        label: 'No.',
        key: 'no',
        width: '50px',
        render: (_, __, idx) => idx + 1
      },
      {
        label: 'Item Code',
        key: 'itemCode',
        render: (_, item) => (
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 bg-blue-50 rounded flex items-center justify-center text-blue-600 shrink-0">
              <Package className="w-4 h-4" />
            </div>
            <div>
              <div className="text-slate-800 text-xs ">{item.itemCode || item.item_code}</div>
              <div className="text-[10px] text-slate-400 truncate max-w-[200px]">{item.description}</div>
            </div>
          </div>
        )
      },
      {
        label: 'BOM No',
        key: 'bom_no',
        className: 'text-center',
        render: (val, item) => (
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 bg-slate-50 text-indigo-600 text-[10px] rounded border border-slate-100">
            <FileText className="w-3 h-3" />
            {val || 'BOM-' + (item.salesOrderItemId || 'REF')}
          </span>
        )
      },
      {
        label: 'Design Qty',
        key: 'designQty',
        className: 'text-center',
        render: (val, item) => Number(val || item.totalQty || item.quantity || 0).toFixed(3)
      },
      {
        label: 'Planned Qty',
        key: 'plannedQty',
        className: 'text-center text-indigo-600 ',
        render: (val) => val
      },
      {
        label: 'UOM',
        key: 'uom',
        className: 'text-center text-slate-400',
        render: () => 'Nos'
      },
      {
        label: 'Finished Goods Warehouse',
        key: 'warehouse',
        render: () => (
          <div className="flex items-center gap-2 text-slate-600">
            <Package className="w-3 h-3 text-slate-300" />
            <span className="text-[10px]">Finished Goods - NC</span>
          </div>
        )
      },
      {
        label: 'Planned Start Date',
        key: 'plannedStartDate',
        render: (val) => (
          <div className="flex items-center gap-2 text-slate-600">
            <Clock className="w-3 h-3 text-slate-300" />
            <span className="text-[10px]">{val || '2026-02-04'}</span>
          </div>
        )
      },
      {
        label: 'Action',
        key: 'action',
        className: 'text-center',
        render: (_, item, idx) => {
          const rowId = `fg-${item.id || item.itemCode}-${idx}`;
          const isExpanded = expandedRows.has(rowId);
          return (
            <button
              onClick={(e) => {
                e.stopPropagation();
                toggleRow(rowId);
              }}
              className={`flex items-center gap-1 mx-auto px-2 py-1 rounded transition-all text-[10px] ${isExpanded ? 'bg-indigo-600 text-white shadow-md shadow-indigo-200' : 'bg-indigo-50 text-indigo-600 hover:bg-indigo-100 border border-indigo-100'}`}
            >
              <Activity className="w-3 h-3" />
              {isExpanded ? 'Hide Ops' : 'Operations'}
            </button>
          );
        }
      }
    ];

    const saColumns = [
      {
        label: 'No.',
        key: 'no',
        width: '50px',
        render: (_, __, idx) => idx + 1
      },
      {
        label: 'Sub Assembly Item Code',
        key: 'itemCode',
        render: (_, sa) => (
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 bg-rose-50 rounded flex items-center justify-center text-rose-600 shrink-0">
              <Layers className="w-4 h-4" />
            </div>
            <div>
              <div className="text-slate-800 text-xs ">{sa.itemCode || sa.item_code}</div>
              <div className="text-[10px] text-slate-400 truncate max-w-[200px]">{sa.description || 'Sub-Assembly'}</div>
            </div>
          </div>
        )
      },
      {
        label: 'Target Warehouse',
        key: 'targetWarehouse',
        render: (val, sa) => (
          <div className="flex items-center gap-2 text-slate-600">
            <Package className="w-4 h-4 text-slate-300" />
            <span className="text-[10px]">{val || sa.target_warehouse || 'Work In Progress - NC'}</span>
          </div>
        )
      },
      {
        label: 'Scheduled Date',
        key: 'scheduledDate',
        render: (val, sa) => (
          <div className="flex items-center gap-2 text-slate-600">
            <Clock className="w-4 h-4 text-slate-300" />
            <span className="text-[10px]">{isViewing ? (sa.scheduled_date ? sa.scheduled_date.split('T')[0] : '-') : (val || '2026-02-04')}</span>
          </div>
        )
      },
      {
        label: 'Design Qty',
        key: 'designQty',
        className: 'text-center',
        render: (val, sa) => Number(isViewing ? (sa.design_qty || sa.required_qty) : (val || 0)).toFixed(0)
      },
      {
        label: 'Planned Qty',
        key: 'plannedQty',
        className: 'text-center',
        render: (val, sa) => (
          <div>
            <div className="text-rose-600 ">{Number(isViewing ? sa.required_qty : (val || 0)).toFixed(3)}</div>
            <div className="text-[8px] text-slate-400 uppercase">Nos</div>
          </div>
        )
      },
      {
        label: 'Bom No',
        key: 'bomNo',
        render: (val, sa) => (
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 bg-slate-50 text-rose-600 text-[10px] rounded border border-slate-100">
            <FileText className="w-3 h-3" />
            {val || sa.bom_no}
          </span>
        )
      },
      {
        label: 'Source FG',
        key: 'sourceFg',
        render: (val, sa) => <span className="text-[10px] text-slate-500">{val || sa.source_fg || '-'}</span>
      },
      {
        label: 'Manufacturing Type',
        key: 'manufacturingType',
        className: 'text-center',
        render: (val, sa) => (
          <span className="px-2 py-0.5 bg-rose-50 text-rose-600 text-[10px] rounded border border-rose-100">
            {val || sa.manufacturing_type || 'In House'}
          </span>
        )
      },
      {
        label: 'Action',
        key: 'action',
        className: 'text-center',
        render: (_, sa, idx) => {
          const rowId = `sa-${sa.id || (sa.itemCode || sa.item_code)}-${idx}`;
          const isExpanded = expandedRows.has(rowId);
          return (
            <button
              onClick={(e) => {
                e.stopPropagation();
                toggleRow(rowId);
              }}
              className={`flex items-center gap-1 mx-auto px-2 py-1 rounded transition-all text-[10px] ${isExpanded ? 'bg-rose-600 text-white shadow-md shadow-rose-200' : 'bg-rose-50 text-rose-600 hover:bg-rose-100 border border-rose-100'}`}
            >
              <Activity className="w-3 h-3" />
              {isExpanded ? 'Hide Ops' : 'Operations'}
            </button>
          );
        }
      }
    ];

    const coreMatColumns = [
      {
        label: 'Item',
        key: 'material_name',
        render: (val, mat) => (
          <div>
            <div className="text-slate-800 text-xs ">{val}</div>
            <div className="text-[10px] text-slate-500 mt-0.5">
              {renderDimensions(mat) || (mat.description || mat.item_code || mat.itemCode || 'Direct Material')}
            </div>
          </div>
        )
      },
      {
        label: 'Design Qty',
        key: 'design_qty',
        className: 'text-right',
        render: (val, mat) => Number(isViewing ? (val || mat.totalDesignQty || newPlan.targetQuantity) : mat.totalDesignQty).toFixed(0)
      },
      {
        label: 'Planned Qty',
        key: 'required_qty',
        className: 'text-right',
        render: (val, mat) => (
          <div>
            <div className="text-amber-600 ">
              {Number(isViewing ? val : mat.totalPlannedQty).toFixed(3)}
            </div>
            <div className="text-[10px] text-slate-400">
              {mat.uom || mat.unit || 'Nos'}
              {isWeightBased(mat.uom || mat.unit) && (
                <span className="ml-1 text-slate-300">
                  ({Number(isViewing ? (mat.design_qty || mat.totalDesignQty || newPlan.targetQuantity) : mat.totalDesignQty).toFixed(0)} × {Number((parseFloat(val || mat.totalPlannedQty) || 0) / (parseFloat(isViewing ? (mat.design_qty || mat.totalDesignQty || newPlan.targetQuantity) : mat.totalDesignQty) || 1)).toFixed(3)})
                </span>
              )}
            </div>
          </div>
        )
      },
      {
        label: 'Warehouse',
        key: 'warehouse',
        render: (val) => <span className="text-[10px] text-slate-600">{val || 'Store - NC'}</span>
      },
      {
        label: 'BOM Ref',
        key: 'bom_ref',
        render: (val, mat) => <span className="text-[10px] text-slate-400">{isViewing ? val : mat.bom_no}</span>
      },
      {
        label: 'Status',
        key: 'status',
        className: 'text-center',
        render: (val) => (
          <span className={`px-2 py-0.5 rounded text-[10px] border ${val === 'FULFILLED' ? 'bg-emerald-50 text-emerald-600 border-emerald-100' :
            val === 'SUBMITTED' ? 'bg-indigo-50 text-indigo-600 border-indigo-100' :
              'bg-slate-100 text-slate-500 border-slate-200'
            }`}>
            {isViewing ? (val === 'FULFILLED' ? '✅ FULFILLED' : val) : '--'}
          </span>
        )
      }
    ];

    const explodedMatColumns = [
      {
        label: 'Component Specification',
        key: 'material_name',
        render: (val, mat) => (
          <div>
            <div className="text-slate-800 text-xs ">{val || mat.materialName}</div>
            <div className="text-[10px] text-slate-500 mt-0.5">
              {mat.dimensions ? (
                <div className="flex flex-wrap gap-1">
                  {mat.dimensions.length > 0 && <span>L: {mat.dimensions.length}</span>}
                  {mat.dimensions.width > 0 && <span>W: {mat.dimensions.width}</span>}
                  {mat.dimensions.thickness > 0 && <span>T: {mat.dimensions.thickness}</span>}
                  {mat.dimensions.diameter > 0 && <span>D: {mat.dimensions.diameter}</span>}
                </div>
              ) : (mat.description || 'Consumable / Component')}
            </div>
          </div>
        )
      },
      {
        label: 'Design Qty',
        key: 'design_qty',
        className: 'text-right',
        render: (val, mat) => Number(isViewing ? (val || mat.totalDesignQty || newPlan.targetQuantity) : mat.totalDesignQty).toFixed(3)
      },
      {
        label: 'Planned Qty',
        key: 'required_qty',
        className: 'text-right',
        render: (val, mat) => (
          <div>
            <div className="text-rose-600 ">
              {Number(isViewing ? val : mat.totalPlannedQty).toFixed(3)}
            </div>
            <div className="text-[10px] text-slate-400">{mat.uom || mat.unit || 'Nos'}</div>
          </div>
        )
      },
      {
        label: 'Source Assembly',
        key: 'source_fg',
        render: (val, mat) => <span className="text-[10px] text-slate-500">{val || mat.sourceFg || '-'}</span>
      },
      {
        label: 'BOM Ref',
        key: 'bom_ref',
        render: (val, mat) => <span className="text-[10px] text-slate-400">{isViewing ? val : mat.bom_no}</span>
      }
    ];

    return (
      <div className="space-y-2 animate-in fade-in duration-500">
        {/* Header Section */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-2 bg-white border border-slate-200 rounded sticky top-0 z-30 shadow-sm">
          <div className="flex items-center gap-4">
            <Button
              variant="secondary"
              onClick={() => navigate(`${deptPrefix}/production-plan`)}
              icon={ArrowLeft}
            />
            <div className="flex items-center gap-3">

              <div>
                <h1 className="text-xl  text-slate-900 leading-tight">
                  {isViewing ? `Plan: ${newPlan.planCode}` : 'New Production Plan'}
                </h1>
                <div className="flex items-center gap-2 mt-0.5">
                  <span className={`p-1 text-xs       ${newPlan.operationalStatus === 'Draft' ? ' text-amber-600 ' : ' text-emerald-600 '
                    }`}>
                    {isViewing ? newPlan.operationalStatus : 'Draft'}
                  </span>
                  <span className="text-xs text-slate-400 ">Production Strategy</span>
                </div>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Button
              variant="secondary"
              onClick={() => navigate(`${deptPrefix}/production-plan`)}
            >
              {isViewing ? 'Close' : 'Discard'}
            </Button>
            {!isViewing && (
              <div className="flex items-center gap-2">
                <Button
                  variant="primary"
                  onClick={handleSubmit}
                  icon={Save}
                  title="Create one Production Plan for the selected Drawing"
                >
                  Create Production Plan
                </Button>
                <button
                  type="button"
                  onClick={handleBulkCreateClick}
                  className="flex items-center gap-1.5 px-3 py-2 bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-700 hover:to-blue-700 text-white rounded text-xs font-semibold shadow-xs transition-all active:scale-95 cursor-pointer"
                  title="Automatically fetch all Drawings of this Sales Order and create separate Production Plans in bulk"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Bulk Create Production Plans</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Tab Navigation & Content Container */}
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto p-2 space-y-2">
            {/* Tab Navigation */}


            {/* Section 01: Strategic Parameters */}
            <Card className="bg-white border border-slate-200  rounded  ">
              <div className="p-2">
                <div className="flex items-center gap-2 mb-4">
                  <div>
                    <div className="flex items-center gap-2 ">
                      <span className="text-xs  text-indigo-600">01</span>
                      <h2 className="text-sm  text-slate-800">STRATEGIC PARAMETERS</h2>
                    </div>
                    <p className="text-xs text-slate-400">Core planning identities and source selection</p>
                  </div>
                  <button className="ml-auto p-1 hover:bg-slate-50 rounded text-indigo-400">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 15l7-7 7 7" /></svg>
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  <FormControl label="Source Sales Order *">
                    <div className="relative">
                      {(() => {
                        const soOptions = [...productionReadyOrders];
                        if (selectedOrderId && !soOptions.some(so => String(so.id) === String(selectedOrderId))) {
                          let orderNo = selectedOrderDetails?.order_no || selectedOrderDetails?.orderNo;
                          let companyName = selectedOrderDetails?.company_name || selectedOrderDetails?.client_name || selectedOrderDetails?.companyName;

                          if (!orderNo || !companyName) {
                            const matchedItem = (readyItems || []).find(item => String(item.sales_order_id || item.order_id) === String(selectedOrderId));
                            if (matchedItem) {
                              orderNo = matchedItem.order_no;
                              companyName = matchedItem.company_name || matchedItem.client_name;
                            }
                          }

                          if (orderNo) {
                            soOptions.push({
                              id: selectedOrderId,
                              order_no: orderNo,
                              company_name: companyName || 'Active Order'
                            });
                          }
                        }
                        return (
                          <SearchableSelect
                            options={soOptions.map(so => ({
                              label: `${so.order_no} - ${so.company_name || 'No Client'}${so.bom_ready === false ? ' (BOM pending)' : ''}`,
                              value: so.id.toString(),
                              order_no: so.order_no
                            }))}
                            value={selectedOrderId}
                            onChange={(e) => handleOrderSelect(e.target.value)}
                            placeholder="Search and select sales order..."
                            allowCustom={false}
                            disabled={isViewing}
                          />
                        );
                      })()}
                      {selectedOrderId && !isViewing && (
                        <button
                          onClick={() => handleOrderSelect('')}
                          className="absolute right-8 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" /></svg>
                        </button>
                      )}
                    </div>
                  </FormControl>
                  <FormControl label="Drawing No. / Part No. *">
                    <div className="relative">
                      {(() => {
                        const bomOptions = [...(selectedOrderId ? (availableBoms || []) : (readyItems || []))].filter(bom => {
                          if (!bom) return false;
                          const code = (bom.item_code || bom.itemCode || '').toUpperCase().trim();
                          const desc = (bom.description || '').toUpperCase().trim();
                          if (!code || code === 'XXX' || code === 'NO CODE' || code.includes('NO CODE') || desc.includes('NO CODE')) return false;
                          return true;
                        });

                        // If a drawing is selected, but not found in the list (e.g., loading or already planned),
                        // append it dynamically using details from newPlan.items[0]
                        if (selectedBomId && !bomOptions.some(bom => String(bom.id || bom.sales_order_item_id || bom.order_item_id) === String(selectedBomId))) {
                          const activeItem = newPlan.items?.[0];
                          if (activeItem) {
                            bomOptions.push({
                              id: activeItem.salesOrderItemId,
                              bom_no: activeItem.bom_no || selectedBomId,
                              drawing_no: activeItem.bom_no || selectedBomId,
                              description: activeItem.description || 'Selected Drawing'
                            });
                          }
                        }

                        return (
                          <SearchableSelect
                            options={bomOptions.map((bom, idx) => {
                              const id = (bom.id || bom.sales_order_item_id || bom.order_item_id || idx)?.toString();
                              const optionValue = id;
                              const drawingNo = bom.drawing_no || bom.bom_no || bom.item_code || bom.itemCode || 'No Code';
                              const orderNoVal = bom.order_no || selectedOrderDetails?.order_no || 'No Order';
                              return {
                                label: `${drawingNo} - ${bom.description || 'No Description'} (${orderNoVal})`,
                                value: optionValue
                              };
                            })}
                            value={selectedBomId}
                            onChange={(e) => handleBomSelect(e.target.value)}
                            placeholder={selectedOrderId ? (availableBoms.length === 0 ? 'No Drawing No. / Part No. Available' : 'Search & Select Drawing No. / Part No...') : (readyItems.length === 0 ? 'No Drawing No. / Part No. Available' : 'Search & Select Drawing No. / Part No...')}
                            allowCustom={false}
                            disabled={isViewing}
                          />
                        );
                      })()}
                      {selectedBomId && !isViewing && (
                        <button
                          onClick={() => handleBomSelect('')}
                          className="absolute right-8 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" /></svg>
                        </button>
                      )}
                    </div>
                  </FormControl>
                  <FormControl label="Target Quantity *">
                    <div className="flex items-center">
                      <input
                        type="number"
                        value={newPlan.targetQuantity === 0 ? '' : newPlan.targetQuantity}
                        onChange={(e) => {
                          const val = e.target.value;
                          setNewPlan(prev => ({
                            ...prev,
                            targetQuantity: val === '' ? '' : (parseFloat(val) || 0)
                          }));
                        }}
                        className="flex-1 p-2 .5 bg-white border border-slate-200 rounded-l-lg text-xs  focus:outline-none transition-all"
                      />
                      <span className="p-2 .5 bg-slate-50 border border-l-0 border-slate-200 rounded-r-lg text-xs  text-slate-400">UNIT</span>
                    </div>
                    <p className="text-xs text-indigo-600 mt-1 ">Quantity fetched from Design Order</p>
                  </FormControl>
                </div>
              </div>
            </Card>

            {/* Section 02: Finished Goods */}
            <Card className="bg-white border border-slate-200  rounded  ">
              <div className="p-2">
                <div className="flex items-center gap-2 mb-6">

                  <div>
                    <div className="flex items-center gap-2 ">
                      <span className="text-xs  text-blue-600">02</span>
                      <h2 className="text-sm  text-slate-800">ASSEMBLY</h2>
                      <span className="p-1  bg-blue-50 text-blue-600 text-xs   rounded  ml-2  ">{newPlan.items.length} ITEMS</span>
                    </div>
                    <p className="text-xs text-slate-400">Assembly items and target fulfillment</p>
                  </div>
                  <button className="ml-auto p-1 hover:bg-slate-50 rounded text-blue-400">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 15l7-7 7 7" /></svg>
                  </button>
                </div>

                <div className="">
                  <DataTable
                    columns={fgColumns}
                    data={newPlan.items.map((item, idx) => ({ ...item, rowId: `fg-${item.id || item.itemCode}-${idx}` }))}
                    renderExpanded={(item) => renderOperationsAccordion(item.itemCode || item.item_code, operationsToDisplay)}
                    expandedRows={expandedRows}
                    onExpandedChange={setExpandedRows}
                    rowId="rowId"
                    hideHeader
                  />
                  {newPlan.items.length === 0 && (
                    <div className="px-4 py-8 text-center text-slate-400 italic text-xs border border-slate-100 rounded-b">
                      No assemblies selected. Please select a sales order and BOM.
                    </div>
                  )}
                </div>
              </div>
            </Card>

            {/* Section 04: Sub Assemblies */}
            <Card className="bg-white border border-slate-200  rounded  ">
              <div className="p-2">
                <div className="flex items-center gap-2 mb-6">

                  <div>
                    <div className="flex items-center gap-2 ">
                      <span className="text-xs  text-rose-600">04</span>
                      <h2 className="text-sm  text-slate-800">PART</h2>
                      <span className="p-1  bg-rose-50 text-rose-600 text-xs   rounded  ml-2  ">{subAssembliesToDisplay.length} ITEMS</span>
                    </div>
                    <p className="text-xs text-slate-400">Manufacturing breakdown of intermediate parts</p>
                    <p className="text-xs text-rose-600 mt-1   ">Target Quantity: {newPlan.targetQuantity} UNIT (Quantity fetched from Design Order)</p>
                  </div>
                  <button className="ml-auto p-1 hover:bg-slate-50 rounded text-rose-400">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 15l7-7 7 7" /></svg>
                  </button>
                </div>

                <div className="overflow-x-auto border border-slate-100 rounded ">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50/50">
                      <tr className="text-lefttext-xs   text-slate-400  ">
                        <th className="p-2  ">No.</th>
                        <th className="p-2  ">Part Item Code</th>
                        <th className="p-2  ">Target Warehouse</th>
                        <th className="p-2  ">Scheduled Date</th>
                        <th className="p-2   text-center">Design Qty</th>
                        <th className="p-2   text-center">Planned Qty</th>
                        <th className="p-2  ">Bom No</th>
                        <th className="p-2  ">Source FG</th>
                        <th className="p-2   text-center">Manufacturing Type</th>
                        <th className="p-2   text-center">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {subAssembliesToDisplay.map((sa, idx) => {
                        const rowId = `sa-${sa.id || (sa.itemCode || sa.item_code)}-${idx}`;
                        const isExpanded = expandedRows.has(rowId);
                        return (
                          <React.Fragment key={idx}>
                            <tr className="group hover:bg-slate-50/50 transition-colors">
                              <td className="p-2  text-slate-400 ">{idx + 1}</td>
                              <td className="p-2 ">
                                <div className="flex items-center gap-2">
                                  <div className="w-8 h-8 bg-rose-50 rounded flex items-center justify-center text-rose-600">
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" /></svg>
                                  </div>
                                  <div>
                                    <div className=" text-slate-800 text-xs">{sa.itemCode || sa.item_code}</div>
                                    <div className="text-xs text-slate-400">{sa.description || 'PART'}</div>
                                  </div>
                                </div>
                              </td>
                              <td className="p-2 ">
                                <div className="flex items-center gap-2  text-slate-600">
                                  <svg className="w-4 h-4 text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" /></svg>
                                  <span className="text-xs ">{sa.targetWarehouse || sa.target_warehouse || 'Work In Progress - NC'}</span>
                                </div>
                              </td>
                              <td className="p-2 ">
                                <div className="flex items-center gap-2  text-slate-600">
                                  <svg className="w-4 h-4 text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2-2v12a2 2 0 002 2z" /></svg>
                                  <span className="text-xs ">{isViewing ? (sa.scheduled_date ? sa.scheduled_date.split('T')[0] : '-') : '2026-02-04'}</span>
                                </div>
                              </td>
                              <td className="p-2  text-center  text-slate-700">
                                {Number(isViewing ? (sa.design_qty || sa.required_qty) : (sa.designQty || 0)).toFixed(0)}
                              </td>
                              <td className="p-2  text-center">
                                <div className=" text-rose-600">{Number(isViewing ? sa.required_qty : (sa.plannedQty || 0)).toFixed(3)}</div>
                                <div className="text-[8px] text-slate-400   ">NOS</div>
                              </td>
                              <td className="p-2 ">
                                <span className="inline-flex items-center gap-1.5 p-1  bg-slate-50 text-rose-600text-xs   rounded border border-slate-100">
                                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                                  {sa.bomNo || sa.bom_no}
                                </span>
                              </td>
                              <td className="p-2 ">
                                <span className="text-xs text-slate-500 ">
                                  {sa.sourceFg || sa.source_fg || '-'}
                                </span>
                              </td>
                              <td className="p-2  text-center">
                                <span className="p-1  bg-rose-50 text-rose-600text-xs   rounded  border border-rose-100">{sa.manufacturingType || sa.manufacturing_type || 'In House'}</span>
                              </td>
                              <td className="p-2  text-center">
                                <button
                                  onClick={() => toggleRow(rowId)}
                                  className={`flex items-center gap-1 mx-auto px-2 py-1 rounded transition-all text-xs     ${isExpanded ? 'bg-rose-600 text-white shadow-md shadow-rose-200' : 'bg-rose-50 text-rose-600 hover:bg-rose-100 border border-rose-100'}`}
                                >
                                  <Activity className="w-3 h-3" />
                                  {isExpanded ? 'Hide Ops' : 'Operations'}
                                </button>
                              </td>
                            </tr>
                            {isExpanded && (
                              <tr>
                                <td colSpan="10" className="p-0 border-none overflow-hidden">
                                  {renderOperationsAccordion(sa.itemCode || sa.item_code, operationsToDisplay)}
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                      {subAssembliesToDisplay.length === 0 && (
                        <tr>
                          <td colSpan="8" className="px-4 p-2 text-center text-slate-400 italic text-xs">
                            No sub assemblies required.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </Card>

            {/* Section 03: Materials */}
            <Card className="bg-white border border-slate-200  rounded  ">
              <div className="p-2">
                <div className="flex items-center gap-2 mb-4">

                  <div>
                    <div className="flex items-center gap-2 ">
                      <span className="text-xs  text-amber-600">03</span>
                      <h2 className="text-sm  text-slate-800">Materials</h2>
                      <span className="p-1  bg-amber-50 text-amber-600 text-xs   rounded  ml-2  ">{totalMaterialCount} ITEMS</span>
                    </div>
                    <p className="text-xs text-slate-400">Consolidated material explosion across all levels</p>
                    <p className="text-xs text-amber-600 mt-1   ">Target Quantity: {newPlan.targetQuantity} UNIT (Quantity fetched from Design Order)</p>
                  </div>
                  <button className="ml-auto p-1 hover:bg-slate-50 rounded text-amber-400">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 15l7-7 7 7" /></svg>
                  </button>
                </div>

                {/* Core Materials */}
                <div className="mb-8">
                  <div className="flex items-center gap-2  mb-4">
                    <div className="w-2 h-2 bg-amber-500 rounded "></div>
                    <h3 className="text-xs  text-amber-600  ">Core Materials</h3>
                  </div>
                  <div className="overflow-x-auto custom-scrollbar">
                    <table className="w-full text-xs">
                      <thead className="text-left text-xs  text-slate-400   border-b border-slate-100">
                        <tr>
                          <th className="p-2  ">Item</th>
                          <th className="p-2   text-right">Design Qty</th>
                          <th className="p-2   text-right">Planned Qty</th>
                          <th className="p-2  ">Warehouse</th>
                          <th className="p-2  ">BOM Ref</th>
                          <th className="p-2   text-center">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-50">
                        {(isViewing ? materialsToDisplay.filter(m => m.material_category === 'CORE') : coreMaterials).map((mat, idx) => (
                          <tr key={idx} className="hover:bg-slate-50/50">
                            <td className="p-2 ">
                              <div className=" text-slate-800 text-xs ">{mat.description || mat.material_name}</div>
                              <div className="text-xs text-slate-500 flex items-center gap-1.5 flex-wrap">
                                {renderDimensions(mat) || (
                                  <span>{mat.description || mat.item_code || mat.itemCode || 'Direct Material'}</span>
                                )}
                              </div>
                            </td>
                            <td className="p-2  text-right  text-slate-700">
                              {Number(isViewing ? (mat.design_qty || mat.totalDesignQty || newPlan.targetQuantity) : mat.totalDesignQty).toFixed(0)}
                            </td>
                            <td className="p-2  text-right">
                              <div className=" text-amber-600 ">
                                {Number(isViewing ? mat.required_qty : mat.totalPlannedQty).toFixed(3)}
                              </div>
                              <div className="text-xs text-slate-400 ">
                                {mat.uom || mat.unit || 'Nos'}
                                {isWeightBased(mat.uom || mat.unit) && (
                                  <span className="ml-1 text-slate-300">
                                    ({Number(isViewing ? (mat.design_qty || mat.totalDesignQty || newPlan.targetQuantity) : mat.totalDesignQty).toFixed(0)} × {Number((parseFloat(mat.required_qty || mat.totalPlannedQty) || 0) / (parseFloat(isViewing ? (mat.design_qty || mat.totalDesignQty || newPlan.targetQuantity) : mat.totalDesignQty) || 1)).toFixed(3)})
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="p-2 ">
                              <div className="text-xs text-slate-600 ">{mat.warehouse || 'Store - NC'}</div>
                            </td>
                            <td className="p-2 ">
                              <span className="text-xs text-slate-400 ">{isViewing ? mat.bom_ref : mat.bom_no}</span>
                            </td>
                            <td className="p-2  text-center">
                              <span className={`p-1 rounded text-xs   border
                            ${mat.status === 'FULFILLED' ? 'bg-emerald-50 text-emerald-600 border-emerald-100' :
                                  mat.status === 'SUBMITTED' ? 'bg-indigo-50 text-indigo-600 border-indigo-100' :
                                    'bg-slate-100 text-slate-500 border-slate-200'}`}
                              >
                                {isViewing ? (mat.status === 'FULFILLED' ? '✅ FULFILLED' : mat.status) : '--'}
                              </span>
                            </td>
                          </tr>
                        ))}
                        {(isViewing ? materialsToDisplay.filter(m => m.material_category === 'CORE') : coreMaterials).length === 0 && (
                          <tr>
                            <td colSpan="6" className="px-4 py-8 text-center text-slate-400 italic text-xs">No core materials required</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Exploded Components / Consumables */}
                <div>
                  <div className="flex items-center gap-2  mb-4">
                    <div className="w-2 h-2 bg-rose-500 rounded "></div>
                    <h3 className="text-xs  text-rose-600   ">Exploded Components</h3>
                  </div>
                  <div className="overflow-x-auto custom-scrollbar">
                    <table className="w-full text-xs">
                      <thead className="text-left text-xs  text-slate-400   border-b border-slate-100">
                        <tr>
                          <th className="p-2  ">Component Specification</th>
                          <th className="p-2   text-right">Design Qty</th>
                          <th className="p-2   text-right">Planned Qty</th>
                          <th className="p-2  ">Source Assembly</th>
                          <th className="p-2  ">BOM Ref</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-50">
                        {(isViewing ? materialsToDisplay.filter(m => m.material_category === 'EXPLODED') : explodedMaterials).map((mat, idx) => (
                          <tr key={idx} className="hover:bg-slate-50/50">
                            <td className="p-2 ">
                              <div className=" text-slate-800 text-xs ">{mat.description || mat.material_name || mat.materialName}</div>
                              <div className="text-xs text-slate-500 flex items-center gap-1.5 flex-wrap">
                                {renderDimensions(mat) || (
                                  <span>{mat.item_code || mat.itemCode}</span>
                                )}
                              </div>
                            </td>
                            <td className="p-2  text-right  text-slate-700">
                              {Number(isViewing ? (mat.design_qty || mat.totalDesignQty || newPlan.targetQuantity) : mat.totalDesignQty).toFixed(0)}
                            </td>
                            <td className="p-2  text-right">
                              <div className=" text-rose-600 ">
                                {Number(isViewing ? mat.required_qty : mat.totalPlannedQty).toFixed(3)}
                              </div>
                              <div className="text-xs text-slate-400 ">
                                {mat.uom || mat.unit || 'Nos'}
                                {isWeightBased(mat.uom || mat.unit) && (
                                  <span className="ml-1 text-slate-300">
                                    ({Number(isViewing ? (mat.design_qty || mat.totalDesignQty || newPlan.targetQuantity) : mat.totalDesignQty).toFixed(0)} × {Number((parseFloat(mat.required_qty || mat.totalPlannedQty) || 0) / (parseFloat(isViewing ? (mat.design_qty || mat.totalDesignQty || newPlan.targetQuantity) : mat.totalDesignQty) || 1)).toFixed(3)})
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="p-2 ">
                              <div className="text-xs text-slate-500 ">{mat.source_assembly || mat.sourceFg || '-'}</div>
                            </td>
                            <td className="p-2 ">
                              <span className="text-xs text-slate-400 ">{isViewing ? mat.bom_ref : mat.bom_no}</span>
                            </td>
                          </tr>
                        ))}
                        {(isViewing ? materialsToDisplay.filter(m => m.material_category === 'EXPLODED') : explodedMaterials).length === 0 && (
                          <tr>
                            <td colSpan="5" className="px-4 py-8 text-center text-slate-400 italic text-xs">No exploded components available</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>



              </div>
            </Card>

            {/* Section 05: Operations (Hidden) */}
            {/*
        <Card className="bg-white border border-slate-200  rounded  ">
          <div className="p-6">
            <div className="flex items-center gap-2 mb-6">
              <div className="w-4 h-4 bg-indigo-50 text-indigo-600 rounded  flex items-center justify-center">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
              </div>
              <div>
                <div className="flex items-center gap-2 ">
                  <span className="text-xs  text-indigo-600">05</span>
                  <h2 className="text-sm  text-slate-800">Operations</h2>
                  <span className="p-1  bg-indigo-50 text-indigo-600 text-xs   rounded  ml-2  ">{operationsToDisplay.length} OPERATIONS</span>
                </div>
                <p className="text-xs text-slate-400">Sequential manufacturing steps and workstation routing</p>
              </div>
              <button className="ml-auto p-1 hover:bg-slate-50 rounded text-indigo-400">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 15l7-7 7 7" /></svg>
              </button>
            </div>

            <div className="overflow-x-auto border border-slate-100 rounded ">
              <table className="w-full text-xs">
                <thead className="bg-slate-50/50">
                  <tr className="text-lefttext-xs   text-slate-400  ">
                    <th className="p-2  ">Step</th>
                    <th className="p-2  ">Operation Name</th>
                    <th className="p-2  ">Workstation</th>
                    <th className="p-2   text-center">Base Time</th>
                    <th className="p-2  ">Source Item</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {operationsToDisplay.map((op, idx) => (
                    <tr key={idx} className="group hover:bg-slate-50/50 transition-colors">
                      <td className="p-2  text-slate-400 ">0{idx + 1}</td>
                      <td className="p-2 ">
                        <div className=" text-slate-800 text-xs">{op.operation_name}</div>
                        <div className="text-xs text-slate-400">Standard manufacturing process</div>
                      </td>
                      <td className="p-2 ">
                        <div className="flex items-center gap-2  text-slate-600">
                          <svg className="w-4 h-4 text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" /></svg>
                          <span className="text-xs ">{op.workstation || 'General Workstation'}</span>
                        </div>
                      </td>
                      <td className="p-2  text-center">
                        <div className=" text-indigo-600">{op.base_hour || '1.0'}</div>
                        <div className="text-[8px] text-slate-400   ">HRS</div>
                      </td>
                      <td className="p-2 ">
                        <span className="inline-flex items-center gap-1.5 p-1  bg-slate-50 text-indigo-600 text-xs   rounded border border-slate-100">
                          {op.itemCode || op.source_item}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {(!newPlan.items.some(item => item.operations?.length > 0)) && (
                    <tr>
                      <td colSpan="5" className="px-4 p-2 text-center text-slate-400 italic text-xs">
                        No operations defined for the selected items.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </Card>
        */}

          </div>
        </div>

        {/* Sticky Bottom Bar */}
        <div className="bg-white border-t border-slate-200 p-2 flex items-center justify-between z-20 flex-shrink-0 shadow-[0_-4px_12px_rgba(0,0,0,0.03)]">
          <div className="flex items-center gap-8">
            <div>
              <span className="text-xs  text-slate-400   block mb-0.5">Plan Status</span>
              <div className="flex items-center gap-2 ">
                <span className="p-1 bg-slate-100 text-slate-600 text-xs   rounded border border-slate-200">{isViewing ? newPlan.operationalStatus : 'draft'}</span>
              </div>
            </div>
            <div className="h-8 w-px bg-slate-100"></div>
            <div>
              <span className="text-xs  text-slate-400   block mb-0.5">Calculated Materials</span>
              <span className="text-xs  text-slate-700 ">{totalMaterialCount} Items Identified</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => handleCreateWorkOrders(newPlan.id)}
              disabled={!newPlan.materialIssued}
              title={newPlan.materialIssued ? undefined : 'No material has been issued for this plan yet'}
              className="flex items-center gap-2 p-2 bg-emerald-50 text-emerald-600 rounded hover:bg-emerald-100 text-xs  transition-all border border-emerald-200/50 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Plus className="w-4 h-4" />
              Generate Work Orders
            </button>
            <button className="flex items-center gap-2 p-2 bg-indigo-50 text-indigo-600 rounded hover:bg-indigo-100 text-xs  transition-all border border-indigo-200/50 shadow-sm">
              <Zap className="w-4 h-4" />
              Transmit MR
            </button>
            {!isViewing && (
              <div className="flex items-center gap-3">
                <button
                  onClick={handleSubmit}
                  className="flex items-center gap-2 px-5 py-2.5 bg-slate-900 text-white rounded hover:bg-slate-800 text-xs transition-all shadow-md shadow-slate-200 font-semibold active:scale-95 cursor-pointer"
                  title="Create one Production Plan for the selected Drawing"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {newPlan.id ? 'Update Production Plan' : 'Create Production Plan'}
                </button>
                <button
                  type="button"
                  onClick={handleBulkCreateClick}
                  className="flex items-center gap-2 px-5 py-2.5 bg-gradient-to-r from-indigo-600 to-blue-600 text-white rounded hover:from-indigo-700 hover:to-blue-700 text-xs transition-all shadow-md shadow-indigo-100 font-semibold active:scale-95 cursor-pointer"
                  title="Automatically fetch all Drawings of this Sales Order and create separate Production Plans in bulk"
                >
                  <Layers className="w-4 h-4" />
                  <span>Bulk Create Production Plans</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Bulk Production Plan Creation Review Modal */}
        {renderBulkModal()}
      </div>
    );
  };
  const handleItemChange = (index, field, value) => {
    const updatedItems = [...newPlan.items];
    updatedItems[index][field] = value;
    setNewPlan(prev => ({ ...prev, items: updatedItems }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (newPlan.items.length === 0) {
      errorToast('Please select at least one item');
      return;
    }

    if (!newPlan.id && selectedOrderId && selectedBomId) {
      const duplicateExists = plans.some(plan =>
        String(plan.sales_order_id) === String(selectedOrderId) &&
        String(plan.bom_no).trim().toLowerCase() === String(selectedBomId).trim().toLowerCase()
      );

      if (duplicateExists) {
        errorToast('Production Plan already exists for the selected Sales Order and Drawing. Duplicate Production Plans are not allowed.');
        return;
      }
    }

    try {
      const token = localStorage.getItem('authToken');
      const today = new Date().toISOString().split('T')[0];

      // Calculate latest details to ensure sub-assemblies and materials are included
      const {
        materialsToDisplay,
        subAssembliesToDisplay,
        operationsToDisplay
      } = planDetails;

      const payload = {
        ...newPlan,
        targetQty: newPlan.targetQuantity || 0,
        planDate: newPlan.planDate || today,
        startDate: newPlan.startDate || null,
        endDate: newPlan.endDate || null,
        salesOrderId: selectedOrderId,
        bomNo: selectedBomId,
        finishedGoods: newPlan.items.map(item => ({
          ...item,
          designQty: item.designQty || item.totalQty || item.quantity || 0,
          uom: item.uom || 'Nos',
          plannedStartDate: item.plannedStartDate || newPlan.startDate || today
        })),
        items: newPlan.items.map(item => ({
          ...item,
          designQty: item.designQty || item.totalQty || item.quantity || 0,
          uom: item.uom || 'Nos',
          plannedStartDate: item.plannedStartDate || newPlan.startDate || today
        })),
        subAssemblies: subAssembliesToDisplay.map(sa => ({
          ...sa,
          description: sa.description || sa.item_description || sa.item_name || null,
          designQty: newPlan.targetQuantity || 0,
          requiredQty: parseFloat(sa.quantity || 0) * (sa.parentPlannedQty || 1),
          bomNo: sa.bomNo || sa.bom_no || null,
          itemCode: sa.itemCode || sa.subAssemblyItemCode || null,
          scheduledDate: sa.scheduledDate || sa.scheduled_date || newPlan.startDate || today
        })),
        materials: materialsToDisplay.map(m => ({
          ...m,
          itemCode: m.material_code || m.item_code || m.item || null,
          materialName: m.material_name || m.item || null,
          // Use the material's own effective exploded design qty (e.g. 15 for 5 assemblies × 3 parts),
          // NOT the top-level targetQuantity which only reflects the top-level assembly count.
          designQty: m.totalDesignQty ?? m.design_qty ?? newPlan.targetQuantity ?? 0,
          requiredQty: m.totalPlannedQty || m.required_qty || 0,
          bomRef: m.bom_ref || m.bom_no || null,
          sourceAssembly: m.source_assembly || null,
          category: m.material_category || null
        })),
        operations: operationsToDisplay.map((op, idx) => ({
          ...op,
          step: (idx + 1).toString().padStart(2, '0'),
          operationName: op.operation_name || null,
          baseTime: op.base_hour ?? op.baseTime ?? 0,
          sourceItem: op.itemCode || op.source_item || null,
          cycle_time_min: op.cycle_time_min || op.cycleTimeMin || 0,
          setup_time_min: op.setup_time_min || op.setupTimeMin || 0
        }))
      };

      const url = newPlan.id
        ? `${API_BASE}/production-plans/${newPlan.id}`
        : `${API_BASE}/production-plans`;

      const response = await fetch(url, {
        method: newPlan.id ? 'PUT' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });

      if (response.ok) {
        successToast(`Production plan ${newPlan.id ? 'updated' : 'created'} successfully`);
        navigate(`${deptPrefix}/production-plan`);
        fetchPlans();
      } else {
        const error = await response.json();
        errorToast(error.message || 'Failed to create production plan');
      }
    } catch (error) {
      errorToast('An unexpected error occurred');
    }
  };

  const handleBulkCreateClick = async () => {
    console.log("Bulk Create clicked");
    console.log("Selected Sales Order ID:", selectedOrderId);
    console.log("Selected Sales Order:", selectedOrderDetails);

    if (!selectedOrderId) {
      errorToast("Please select a Source Sales Order first.");
      return;
    }

    setBulkModalOpen(true);
    setBulkPreviewLoading(true);
    setBulkPreviewData(null);

    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/production-plans/sales-order/${selectedOrderId}/bulk-preview`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });

      let previewData = null;
      if (response.ok) {
        previewData = await response.json();
      } else {
        const rawBoms = availableBoms.length > 0 ? availableBoms : (selectedOrderDetails?.items || []);
        const drawings = rawBoms.map(bom => {
          const dwgNo = (bom.drawing_no || bom.bom_no || bom.item_code || '').trim();
          const existing = plans.find(p =>
            String(p.sales_order_id) === String(selectedOrderId) &&
            String(p.bom_no).trim().toLowerCase() === String(dwgNo).trim().toLowerCase()
          );
          return {
            salesOrderItemId: bom.id || bom.sales_order_item_id || bom.order_item_id,
            drawingNo: dwgNo,
            itemCode: bom.item_code,
            description: bom.description,
            targetQty: parseFloat(bom.quantity || bom.total_qty || bom.design_qty || 1),
            existingPlanCode: existing ? existing.plan_code : null,
            status: existing ? 'ALREADY_EXISTS' : 'READY',
            statusText: existing ? `Already Exists (${existing.plan_code})` : 'Ready for Creation'
          };
        });
        previewData = {
          orderNo: selectedOrderDetails?.order_no || 'Selected Order',
          companyName: selectedOrderDetails?.company_name || selectedOrderDetails?.client_name || '',
          totalCount: drawings.length,
          readyCount: drawings.filter(d => d.status === 'READY').length,
          alreadyExistsCount: drawings.filter(d => d.status === 'ALREADY_EXISTS').length,
          missingBomCount: 0,
          drawings
        };
      }

      console.log("Sales Order Items:", previewData?.drawings || []);
      console.log("Bulk Preview:", previewData);

      if (!previewData?.drawings || previewData.drawings.length === 0) {
        errorToast("No drawings found for this Sales Order.");
      }
      setBulkPreviewData(previewData);
    } catch (err) {
      console.error('Error fetching bulk preview:', err);
      errorToast('Failed to load drawings for bulk preview');
    } finally {
      setBulkPreviewLoading(false);
    }
  };

  const handleConfirmBulkCreate = async () => {
    if (!selectedOrderId) return;
    setBulkCreatingLoading(true);

    try {
      const token = localStorage.getItem('authToken');
      const today = new Date().toISOString().split('T')[0];
      const payload = {
        salesOrderId: selectedOrderId,
        planDate: newPlan.planDate || today,
        namingSeries: newPlan.namingSeries || 'PP'
      };

      const response = await fetch(`${API_BASE}/production-plans/bulk`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });

      const resData = await response.json();
      if (!response.ok) {
        throw new Error(resData.message || 'Failed to bulk create production plans');
      }

      setBulkModalOpen(false);

      const createdCount = resData.summary?.created ?? resData.created?.length ?? 0;
      const alreadyExistsCount = resData.summary?.alreadyExists ?? resData.alreadyExists?.length ?? 0;
      const failedCount = resData.summary?.failed ?? resData.failed?.length ?? 0;

      await Swal.fire({
        icon: createdCount > 0 ? 'success' : (failedCount > 0 ? 'warning' : 'info'),
        title: 'Bulk Creation Completed',
        html: `
          <div style="text-align: left; font-size: 13px; line-height: 1.5;">
            <div style="padding: 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 12px;">
              <p style="font-weight: 700; color: #1e293b; margin: 0 0 8px 0;">
                Order: ${bulkPreviewData?.orderNo || selectedOrderDetails?.order_no || 'Selected Sales Order'}
              </p>
              <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; text-align: center;">
                <div style="background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 6px; padding: 8px;">
                  <div style="font-size: 18px; font-weight: 700; color: #047857;">${createdCount}</div>
                  <div style="font-size: 11px; color: #065f46; font-weight: 600;">Created</div>
                </div>
                <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 6px; padding: 8px;">
                  <div style="font-size: 18px; font-weight: 700; color: #1d4ed8;">${alreadyExistsCount}</div>
                  <div style="font-size: 11px; color: #1e40af; font-weight: 600;">Already Exists</div>
                </div>
                <div style="background: #fff1f2; border: 1px solid #fecdd3; border-radius: 6px; padding: 8px;">
                  <div style="font-size: 18px; font-weight: 700; color: #be123c;">${failedCount}</div>
                  <div style="font-size: 11px; color: #9f1239; font-weight: 600;">Failed</div>
                </div>
              </div>
            </div>
            ${resData.created?.length > 0 ? `
              <div style="margin-bottom: 10px;">
                <p style="font-size: 11px; font-weight: 700; color: #047857; text-transform: uppercase; margin: 0 0 4px 0;">Newly Created Plans:</p>
                <div style="max-height: 100px; overflow-y: auto; border: 1px solid #e2e8f0; border-radius: 6px; padding: 4px 8px; background: #fff;">
                  ${resData.created.map(c => `<div style="padding: 4px 0; border-bottom: 1px solid #f1f5f9; display: flex; justify-content: space-between;"><span><strong>${c.planCode}</strong>: ${c.drawingNo}</span><span style="color: #64748b;">Qty: ${c.targetQty}</span></div>`).join('')}
                </div>
              </div>
            ` : ''}
            ${resData.alreadyExists?.length > 0 ? `
              <div style="margin-bottom: 10px;">
                <p style="font-size: 11px; font-weight: 700; color: #1d4ed8; text-transform: uppercase; margin: 0 0 4px 0;">Already Existed (Skipped):</p>
                <div style="max-height: 90px; overflow-y: auto; border: 1px solid #e2e8f0; border-radius: 6px; padding: 4px 8px; background: #fff;">
                  ${resData.alreadyExists.map(a => `<div style="padding: 3px 0; border-bottom: 1px solid #f1f5f9; display: flex; justify-content: space-between;"><span>${a.drawingNo}</span><span style="color: #1d4ed8; font-family: monospace;">${a.existingPlanCode || 'Existing'}</span></div>`).join('')}
                </div>
              </div>
            ` : ''}
            ${resData.failed?.length > 0 ? `
              <div>
                <p style="font-size: 11px; font-weight: 700; color: #be123c; text-transform: uppercase; margin: 0 0 4px 0;">Failed / Missing BOM:</p>
                <div style="max-height: 90px; overflow-y: auto; border: 1px solid #fecdd3; border-radius: 6px; padding: 4px 8px; background: #fff5f5;">
                  ${resData.failed.map(f => `<div style="padding: 3px 0; color: #9f1239;"><strong>${f.drawingNo}</strong>: ${f.reason}</div>`).join('')}
                </div>
              </div>
            ` : ''}
          </div>
        `,
        confirmButtonText: 'View Production Plans',
        confirmButtonColor: '#4f46e5'
      });

      navigate(`${deptPrefix}/production-plan`);
      fetchPlans();
    } catch (err) {
      console.error('Bulk create error:', err);
      errorToast(err.message || 'Error occurred during bulk creation');
    } finally {
      setBulkCreatingLoading(false);
    }
  };

  const renderBulkModal = () => (
    <Modal
      isOpen={bulkModalOpen}
      onClose={() => !bulkCreatingLoading && setBulkModalOpen(false)}
      title={
        <div className="flex items-center gap-2.5">
          <div className="p-2 bg-indigo-50 text-indigo-600 rounded-lg border border-indigo-100">
            <Layers className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">Bulk Create Production Plans</h2>
            <div className="flex items-center gap-3 text-xs text-slate-500 mt-0.5">
              <span>Sales Order: <strong className="text-slate-800 font-semibold">{bulkPreviewData?.orderNo || selectedOrderDetails?.order_no || 'Selected Order'}</strong></span>
              {(bulkPreviewData?.companyName || selectedOrderDetails?.company_name || selectedOrderDetails?.client_name) && (
                <>
                  <span>•</span>
                  <span>Customer: <strong className="text-slate-700">{bulkPreviewData?.companyName || selectedOrderDetails?.company_name || selectedOrderDetails?.client_name}</strong></span>
                </>
              )}
              <span>•</span>
              <span>Total Drawings: <strong className="text-slate-800 font-semibold">{bulkPreviewData?.totalCount ?? 0}</strong></span>
            </div>
          </div>
        </div>
      }
      size="4xl"
    >
      <div className="space-y-4 py-1">
        {bulkPreviewLoading ? (
          <div className="py-16 text-center text-slate-500 space-y-2">
            <RefreshCw className="w-6 h-6 animate-spin mx-auto text-indigo-600" />
            <p className="text-xs font-medium">Fetching all drawings and validating BOM readiness...</p>
          </div>
        ) : (
          <>
            {/* Summary Statistics Bar */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
                <span className="text-slate-500 block text-[11px]">Total Drawings</span>
                <span className="text-base font-bold text-slate-800">{bulkPreviewData?.totalCount || 0}</span>
              </div>
              <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-lg">
                <span className="text-emerald-700 block text-[11px] font-semibold">Ready for Creation</span>
                <span className="text-base font-bold text-emerald-800">{bulkPreviewData?.readyCount || 0}</span>
              </div>
              <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-lg">
                <span className="text-blue-700 block text-[11px] font-semibold">Already Exists</span>
                <span className="text-base font-bold text-blue-800">{bulkPreviewData?.alreadyExistsCount || 0}</span>
              </div>
              <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg">
                <span className="text-amber-700 block text-[11px] font-semibold">Missing BOM</span>
                <span className="text-base font-bold text-amber-800">{bulkPreviewData?.missingBomCount || 0}</span>
              </div>
            </div>

            {/* Drawings Review Table */}
            <div className="border border-slate-200 rounded-lg overflow-hidden max-h-[50vh] overflow-y-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] font-semibold border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="px-3 py-2 w-12 text-center">No</th>
                    <th className="px-3 py-2">Drawing No.</th>
                    <th className="px-3 py-2">Description</th>
                    <th className="px-3 py-2 text-center w-28">Qty</th>
                    <th className="px-3 py-2 text-center w-40">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {bulkPreviewData?.drawings?.length > 0 ? (
                    bulkPreviewData.drawings.map((dwg, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/60 transition-colors">
                        <td className="px-3 py-2.5 text-center text-slate-400 font-mono">{idx + 1}</td>
                        <td className="px-3 py-2.5">
                          <span className="font-mono font-bold text-slate-800">{dwg.drawingNo}</span>
                          {dwg.itemCode && dwg.itemCode !== dwg.drawingNo && (
                            <span className="block text-[11px] text-slate-400 font-normal">{dwg.itemCode}</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-slate-600 max-w-[240px] truncate" title={dwg.description}>
                          {dwg.description || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-center font-bold text-slate-700">
                          {dwg.targetQty} <span className="text-[10px] text-slate-400 font-normal">{dwg.unit || 'Nos'}</span>
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          {dwg.status === 'READY' && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                              ✓ Ready
                            </span>
                          )}
                          {dwg.status === 'ALREADY_EXISTS' && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-blue-100 text-blue-800 border border-blue-200" title={`Already planned in ${dwg.existingPlanCode}`}>
                              ℹ️ Already Exists ({dwg.existingPlanCode || 'Exists'})
                            </span>
                          )}
                          {dwg.status === 'MISSING_BOM' && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800 border border-amber-200" title="BOM is missing or has no materials/operations">
                              ⚠️ Missing BOM
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan="5" className="px-3 py-8 text-center text-slate-400">
                        No drawings found for this Sales Order.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Informational Guidance */}
            <div className="p-2.5 bg-slate-50 border border-slate-200/80 rounded-lg text-xs text-slate-600 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-indigo-500 shrink-0 mt-0.5" />
              <div className="text-[11px] leading-relaxed">
                Clicking <strong>Confirm & Bulk Create Production Plans</strong> will automatically generate individual, standalone Production Plan records (e.g. <code className="font-mono text-indigo-700">PP-XXXX</code>) for all <strong className="text-emerald-700">{bulkPreviewData?.readyCount || 0} ready drawings</strong>. Drawings that already have plans will be skipped safely without duplicates.
              </div>
            </div>

            {/* Modal Actions */}
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <Button
                variant="secondary"
                onClick={() => setBulkModalOpen(false)}
                disabled={bulkCreatingLoading}
              >
                Cancel
              </Button>
              <button
                type="button"
                onClick={handleConfirmBulkCreate}
                disabled={bulkCreatingLoading || (bulkPreviewData?.readyCount === 0)}
                className="flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-700 hover:to-blue-700 text-white rounded text-xs font-semibold shadow-sm transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                {bulkCreatingLoading ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Creating Production Plans...</span>
                  </>
                ) : (
                  <>
                    <Layers className="w-3.5 h-3.5" />
                    <span>Confirm & Bulk Create Production Plans ({bulkPreviewData?.readyCount || 0})</span>
                  </>
                )}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );

  const handleOpenBulkMRModal = async () => {
    const planIdsArray = Array.from(selectedPlanIds);
    if (planIdsArray.length === 0) {
      errorToast('Please select at least one Production Plan');
      return;
    }

    setBulkMrModalOpen(true);
    setBulkMrLoading(true);
    setBulkMrPreview(null);

    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/production-plans/bulk-material-request-preview`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ planIds: planIdsArray })
      });

      if (response.ok) {
        const data = await response.json();
        setBulkMrPreview(data);
      } else {
        const err = await response.json();
        errorToast(err.message || 'Failed to load Bulk Material Request preview');
      }
    } catch (error) {
      console.error('Error fetching Bulk MR preview:', error);
      errorToast('Failed to load Bulk Material Request preview');
    } finally {
      setBulkMrLoading(false);
    }
  };

  const handleConfirmBulkMR = async () => {
    const planIdsArray = Array.from(selectedPlanIds);
    if (planIdsArray.length === 0) return;

    setBulkMrCreating(true);

    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${API_BASE}/production-plans/bulk-material-request`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ planIds: planIdsArray })
      });

      const resData = await response.json();
      if (!response.ok) {
        throw new Error(resData.message || 'Failed to create Bulk Material Requests');
      }

      setBulkMrModalOpen(false);
      setSelectedPlanIds(new Set());
      fetchPlans();

      const createdCount = resData.summary?.created ?? 0;
      const alreadyExistsCount = resData.summary?.alreadyExists ?? 0;
      const noPendingCount = resData.summary?.noPendingMaterials ?? 0;
      const failedCount = resData.summary?.failed ?? 0;

      await Swal.fire({
        icon: createdCount > 0 ? 'success' : (failedCount > 0 ? 'warning' : 'info'),
        title: 'Bulk Material Request Completed',
        html: `
          <div style="text-align: left; font-size: 13px; line-height: 1.5;">
            <div style="padding: 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 12px;">
              <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; text-align: center;">
                <div style="background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 6px; padding: 6px;">
                  <div style="font-size: 16px; font-weight: 700; color: #047857;">${createdCount}</div>
                  <div style="font-size: 10px; color: #065f46; font-weight: 600;">Created</div>
                </div>
                <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 6px; padding: 6px;">
                  <div style="font-size: 16px; font-weight: 700; color: #1d4ed8;">${alreadyExistsCount}</div>
                  <div style="font-size: 10px; color: #1e40af; font-weight: 600;">Already Exists</div>
                </div>
                <div style="background: #fefce8; border: 1px solid #fef08a; border-radius: 6px; padding: 6px;">
                  <div style="font-size: 16px; font-weight: 700; color: #a16207;">${noPendingCount}</div>
                  <div style="font-size: 10px; color: #854d0e; font-weight: 600;">No Pending</div>
                </div>
                <div style="background: #fff1f2; border: 1px solid #fecdd3; border-radius: 6px; padding: 6px;">
                  <div style="font-size: 16px; font-weight: 700; color: #be123c;">${failedCount}</div>
                  <div style="font-size: 10px; color: #9f1239; font-weight: 600;">Failed</div>
                </div>
              </div>
            </div>
            ${resData.results?.created?.length > 0 ? `
              <div style="margin-bottom: 10px;">
                <p style="font-size: 11px; font-weight: 700; color: #047857; text-transform: uppercase; margin: 0 0 4px 0;">Newly Created Material Requests:</p>
                <div style="max-height: 100px; overflow-y: auto; border: 1px solid #e2e8f0; border-radius: 6px; padding: 4px 8px; background: #fff;">
                  ${resData.results.created.map(c => `<div style="padding: 4px 0; border-bottom: 1px solid #f1f5f9; display: flex; justify-content: space-between;"><span><strong>${c.planCode}</strong> → <span style="color: #4f46e5; font-weight: 600;">${c.mrNumber}</span> (${c.drawingNo})</span><span style="color: #64748b;">${c.itemsCount} item(s)</span></div>`).join('')}
                </div>
              </div>
            ` : ''}
            ${resData.results?.alreadyExists?.length > 0 ? `
              <div style="margin-bottom: 10px;">
                <p style="font-size: 11px; font-weight: 700; color: #1d4ed8; text-transform: uppercase; margin: 0 0 4px 0;">Already Existed (Skipped):</p>
                <div style="max-height: 80px; overflow-y: auto; border: 1px solid #e2e8f0; border-radius: 6px; padding: 4px 8px; background: #fff;">
                  ${resData.results.alreadyExists.map(a => `<div style="padding: 3px 0; border-bottom: 1px solid #f1f5f9; display: flex; justify-content: space-between;"><span>${a.planCode} (${a.drawingNo})</span><span style="color: #1d4ed8; font-family: monospace;">${a.existingMrNumber || 'Existing'}</span></div>`).join('')}
                </div>
              </div>
            ` : ''}
            ${resData.results?.noPendingMaterials?.length > 0 ? `
              <div style="margin-bottom: 10px;">
                <p style="font-size: 11px; font-weight: 700; color: #a16207; text-transform: uppercase; margin: 0 0 4px 0;">No Pending Materials (Skipped):</p>
                <div style="max-height: 80px; overflow-y: auto; border: 1px solid #e2e8f0; border-radius: 6px; padding: 4px 8px; background: #fff;">
                  ${resData.results.noPendingMaterials.map(n => `<div style="padding: 3px 0; border-bottom: 1px solid #f1f5f9;"><span>${n.planCode} (${n.drawingNo})</span></div>`).join('')}
                </div>
              </div>
            ` : ''}
            ${resData.results?.failed?.length > 0 ? `
              <div>
                <p style="font-size: 11px; font-weight: 700; color: #be123c; text-transform: uppercase; margin: 0 0 4px 0;">Failed:</p>
                <div style="max-height: 80px; overflow-y: auto; border: 1px solid #fecdd3; border-radius: 6px; padding: 4px 8px; background: #fff5f5;">
                  ${resData.results.failed.map(f => `<div style="padding: 3px 0; color: #9f1239;"><strong>${f.planCode}</strong>: ${f.reason}</div>`).join('')}
                </div>
              </div>
            ` : ''}
          </div>
        `,
        confirmButtonText: 'View Production Plans',
        confirmButtonColor: '#4f46e5'
      });
    } catch (err) {
      console.error('Bulk MR error:', err);
      errorToast(err.message || 'Error occurred during bulk Material Request creation');
    } finally {
      setBulkMrCreating(false);
    }
  };

  const renderBulkMRModal = () => (
    <Modal
      isOpen={bulkMrModalOpen}
      onClose={() => !bulkMrCreating && setBulkMrModalOpen(false)}
      title={
        <div className="flex items-center gap-2.5">
          <div className="p-2 bg-indigo-50 text-indigo-600 rounded-lg border border-indigo-100">
            <Send className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">Bulk Material Request</h2>
            <p className="text-xs text-slate-500">
              Selected Production Plans: <strong className="text-slate-700">{selectedPlanIds.size}</strong>
            </p>
          </div>
        </div>
      }
      size="4xl"
    >
      <div className="space-y-4 py-1">
        {bulkMrLoading ? (
          <div className="py-16 text-center text-slate-500 space-y-2">
            <RefreshCw className="w-6 h-6 animate-spin mx-auto text-indigo-600" />
            <p className="text-xs font-medium">Validating materials and evaluating pending quantities...</p>
          </div>
        ) : (
          <>
            {/* Summary Statistics Bar */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
                <span className="text-slate-500 block text-[11px]">Total Selected</span>
                <span className="text-base font-bold text-slate-800">{bulkMrPreview?.total || 0}</span>
              </div>
              <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-lg">
                <span className="text-emerald-700 block text-[11px] font-semibold">Ready for Request</span>
                <span className="text-base font-bold text-emerald-800">{bulkMrPreview?.readyCount || 0}</span>
              </div>
              <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-lg">
                <span className="text-blue-700 block text-[11px] font-semibold">Already Requested</span>
                <span className="text-base font-bold text-blue-800">{bulkMrPreview?.alreadyRequestedCount || 0}</span>
              </div>
              <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg">
                <span className="text-amber-700 block text-[11px] font-semibold">No Pending Materials</span>
                <span className="text-base font-bold text-amber-800">{bulkMrPreview?.noPendingMaterialsCount || 0}</span>
              </div>
            </div>

            {/* Plans Review Table */}
            <div className="border border-slate-200 rounded-lg overflow-hidden max-h-[50vh] overflow-y-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] font-semibold border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="px-3 py-2 w-12 text-center">#</th>
                    <th className="px-3 py-2">Production Plan</th>
                    <th className="px-3 py-2">Drawing / Part No.</th>
                    <th className="px-3 py-2">Description</th>
                    <th className="px-3 py-2 text-center w-24">Qty</th>
                    <th className="px-3 py-2 text-center w-48">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {bulkMrPreview?.plans?.length > 0 ? (
                    bulkMrPreview.plans.map((p, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/60 transition-colors">
                        <td className="px-3 py-2.5 text-center text-slate-400 font-mono">{idx + 1}</td>
                        <td className="px-3 py-2.5 font-mono font-bold text-slate-800">
                          {p.planCode}
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="font-mono font-medium text-indigo-600">{p.drawingNo}</span>
                        </td>
                        <td className="px-3 py-2.5 text-slate-600 max-w-[220px] truncate" title={p.description}>
                          {p.description || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-center font-bold text-slate-700">
                          {p.targetQty}
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          {p.status === 'READY' && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                              ✓ Ready ({p.pendingItemsCount} items)
                            </span>
                          )}
                          {p.status === 'ALREADY_REQUESTED' && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-blue-100 text-blue-800 border border-blue-200" title={`Already in ${p.existingMrNumber}`}>
                              ℹ️ Already Requested
                            </span>
                          )}
                          {p.status === 'NO_PENDING_MATERIALS' && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800 border border-amber-200">
                              ℹ️ No Pending Materials
                            </span>
                          )}
                          {p.status === 'NOT_FOUND' && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-rose-100 text-rose-800 border border-rose-200">
                              ⚠️ Not Found
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan="6" className="px-3 py-8 text-center text-slate-400">
                        No production plans selected.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Informational Guidance */}
            <div className="p-2.5 bg-slate-50 border border-slate-200/80 rounded-lg text-xs text-slate-600 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-indigo-500 shrink-0 mt-0.5" />
              <div className="text-[11px] leading-relaxed">
                Clicking <strong>Confirm & Create Material Requests</strong> will generate an individual, separate Material Request record for each eligible Production Plan. Each Material Request remains linked to its respective Production Plan and will immediately appear in the <strong>Inventory / Material Request</strong> workflow.
              </div>
            </div>

            {/* Modal Actions */}
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <Button
                variant="secondary"
                onClick={() => setBulkMrModalOpen(false)}
                disabled={bulkMrCreating}
              >
                Cancel
              </Button>
              <button
                type="button"
                onClick={handleConfirmBulkMR}
                disabled={bulkMrCreating || (bulkMrPreview?.readyCount === 0)}
                className="flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-700 hover:to-blue-700 text-white rounded text-xs font-semibold shadow-sm transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                {bulkMrCreating ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Creating Material Requests...</span>
                  </>
                ) : (
                  <>
                    <Send className="w-3.5 h-3.5" />
                    <span>Confirm & Create Material Requests ({bulkMrPreview?.readyCount || 0})</span>
                  </>
                )}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );

  // Search every value shown in the table row (plan, sales order, customer, drawing, description, status);
  // all typed words must match.
  const filteredPlans = plans.filter(plan => {
    const terms = searchQuery.toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return true;
    const haystack = [
      plan.plan_code,
      plan.order_no || 'Direct Order',
      plan.project_id,
      plan.project_name,
      plan.company_name,
      plan.bom_no,
      plan.drawing_no,
      plan.item_code,
      plan.item_description,
      plan.description,
      plan.status,
      plan.mr_status === 'Completed' ? 'MR: Fulfilled' : `MR: ${plan.mr_status || 'Pending'}`
    ].filter(v => v !== null && v !== undefined).join(' ').toLowerCase();
    return terms.every(term => haystack.includes(term));
  });

  // ── Material Request: edit a line's size before it is requested (same editor + weight formula as RFQ "Edit size").
  // The edited size / density / weight live on the row and go into the Material Request when it is sent.
  const mrLineDims = (row) => {
    const d = row.dimensions && typeof row.dimensions === 'object' ? row.dimensions : {};
    const pick = (k, alt) => (row[k] !== undefined && row[k] !== null && row[k] !== '' ? row[k] : (d[k] ?? (alt ? d[alt] : undefined) ?? 0));
    return {
      ...row,
      length: pick('length'), width: pick('width'), diameter: pick('diameter'),
      outer_diameter: pick('outer_diameter', 'outerDiameter'),
      thickness: pick('thickness') || pick('thread_pitch', 'threadPitch')
    };
  };
  const mrLinePrefix = (row) => row._dim_prefix || String(formatDimensions(mrLineDims(row)) || '').split(' ')[0] || '';

  // Density (g/cm³): the line's own → Materials master (by name / grade) → Item Master item (linked material,
  // grade or its own density) → Materials master name the material name starts with (e.g. "MS Bright" → MS)
  const resolveMrDensity = (row) => {
    // Typed in the Density box: used as typed (empty → no weight calculation until a value is entered)
    if (row._density_source === 'entered') return { density: parseFloat(row.density) || 0, source: 'entered' };
    const own = parseFloat(row.density) || 0;
    if (own > 0) return { density: own, source: row._density_source || row.density_source || 'saved' };
    const lc = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const matD = (m) => (m && parseFloat(m.density) > 0 ? parseFloat(m.density) : 0);
    const mats = Array.isArray(materials) ? materials : [];
    const byName = (n) => (lc(n) ? mats.find(m => lc(m.name) === lc(n)) : null);
    const name = lc(row.material_name);
    const direct = byName(row.material_name) || byName(row.material_grade);
    if (matD(direct)) return { density: matD(direct), source: `Materials: ${direct.name}` };
    const code = String(row.item_code || '').trim().toUpperCase();
    const sameItem = (allStockItems || []).filter(s => (code && String(s.item_code || '').trim().toUpperCase() === code) || (name && lc(s.material_name) === name));
    for (const s of sameItem) {
      const linked = (s.material_id ? mats.find(m => String(m.id) === String(s.material_id)) : null) || byName(s.material_grade) || byName(s.material_type);
      if (matD(linked)) return { density: matD(linked), source: `Materials: ${linked.name}` };
    }
    const sb = sameItem.find(s => parseFloat(s.density) > 0);
    if (sb) return { density: parseFloat(sb.density), source: 'Item Master' };
    const prefix = mats
      .filter(m => lc(m.name) && name.startsWith(`${lc(m.name)} `) && matD(m))
      .sort((a, b) => lc(b.name).length - lc(a.name).length)[0];
    if (prefix) return { density: matD(prefix), source: `Materials: ${prefix.name}` };
    return { density: 0, source: '' };
  };

  const isMrWeightLine = (row) => /^(KG|KGS|KILOGRAM)/i.test(String(row.uom || row.unit || '').trim());

  // Material Request: weight per piece from the shared Item Master / BOM / RFQ formula (3 decimals),
  // so Required matches those screens (e.g. PL 4×135×16 @ 2.83 → 0.024 kg/pc × 4 Nos = 0.096 kg).
  const mrWeightPerUnit = (args) => calculateWeight(args) || 0;

  // Recalculate weight per piece and, for Kg lines, Required = Wt/pc × Design Qty (Nos)
  const recalcMrLine = (it) => {
    const prefix = mrLinePrefix(it);
    const shape = PREFIX_TO_CALC_SHAPE[prefix];
    const dims = {
      shape: shape || it.shape_type || '', length: it.length, width: it.width, thickness: it.thickness,
      diameter: it.diameter, outer_diameter: it.outer_diameter, threadPitch: prefix === 'TR' ? it.thickness : 0
    };
    it.dimensions = { ...(it.dimensions || {}), length: it.length, width: it.width, thickness: it.thickness, diameter: it.diameter, outer_diameter: it.outer_diameter };
    if (prefix === 'TR') it.thread_pitch = it.thickness;
    const check = validateShapeDimensions(dims);
    it._dim_error = check.isValid ? '' : check.error;
    if (!check.isValid || !shape) return it;
    const { density, source } = resolveMrDensity(it);
    if (!(density > 0)) return it; // no density → Required stays as it is
    const wpu = mrWeightPerUnit({ ...dims, density });
    if (!(wpu > 0)) return it;
    if (it._density_source !== 'entered') { // keep a typed density exactly as typed (e.g. "7." while typing)
      it.density = density;
      it._density_source = source;
    }
    it.weight_per_unit = wpu;
    const nos = parseFloat(it.design_qty) || 0;
    if (isMrWeightLine(it) && nos > 0) it.quantity = parseFloat((wpu * nos).toFixed(3));
    return it;
  };

  const startMrSizeEdit = (row) => setMrItems(prev => prev.map(r => (r === row
    ? { ...mrLineDims(r), _dim_prefix: mrLinePrefix(r), _editing: true }
    : r)));
  const patchMrLine = (row, field, value) => setMrItems(prev => prev.map(r => (r === row
    ? recalcMrLine({ ...r, [field]: value, ...(field === 'density' ? { _density_source: 'entered' } : {}) })
    : r)));
  const finishMrSizeEdit = async (row) => {
    if (row._dim_error) { errorToast(`${row.material_name || row.item_code || 'Line'}: ${row._dim_error}`); return; }
    // Plan lines (from the production plan) are saved on the plan so the size stays after reopening.
    // Lines added here with "Add Item" are not on the plan yet – they keep the size until the request is sent.
    const ppmIds = (Array.isArray(row.ppm_ids) && row.ppm_ids.length ? row.ppm_ids : [row.ppm_id]).filter(Boolean);
    if (ppmIds.length > 0 && mrPlanDetails?.id) {
      if (row._saving) return;
      setMrItems(prev => prev.map(r => (r === row ? { ...r, _saving: true } : r)));
      try {
        const token = localStorage.getItem('authToken');
        const res = await fetch(`${API_BASE}/production-plans/${mrPlanDetails.id}/materials/size`, {
          method: 'PUT',
          headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ppm_ids: ppmIds,
            length: row.length, width: row.width, thickness: row.thickness,
            diameter: row.diameter, outer_diameter: row.outer_diameter,
            density: parseFloat(row.density) || 0,
            weight_per_unit: parseFloat(row.weight_per_unit) || 0,
            quantity: parseFloat(row.quantity) || 0
          })
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          errorToast(err.message || 'Failed to save size');
          setMrItems(prev => prev.map(r => (r.ppm_id === row.ppm_id && r._saving ? { ...r, _saving: false } : r)));
          return;
        }
        successToast('Size saved');
      } catch (e) {
        console.error('Error saving MR line size:', e);
        errorToast('Failed to save size');
        setMrItems(prev => prev.map(r => (r.ppm_id === row.ppm_id && r._saving ? { ...r, _saving: false } : r)));
        return;
      }
      setMrItems(prev => prev.map(r => (r.ppm_id === row.ppm_id && r._saving ? { ...r, _saving: false, _editing: false } : r)));
      return;
    }
    setMrItems(prev => prev.map(r => (r === row ? { ...r, _editing: false } : r)));
  };

  const renderMrSizeEditor = (row) => {
    const prefix = mrLinePrefix(row);
    const hasFormula = !!PREFIX_TO_CALC_SHAPE[prefix];
    const { density, source } = resolveMrDensity(row);
    const nos = parseFloat(row.design_qty) || 0;
    const wpu = hasFormula && density > 0
      ? mrWeightPerUnit({
          shape: PREFIX_TO_CALC_SHAPE[prefix], density, length: row.length, width: row.width, thickness: row.thickness,
          diameter: row.diameter, outer_diameter: row.outer_diameter, threadPitch: prefix === 'TR' ? row.thickness : 0
        })
      : (parseFloat(row.weight_per_unit) || 0);
    return (
      <div className="mt-1 p-2 bg-blue-50/60 border border-blue-100 rounded space-y-1.5 min-w-[360px] overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="text-[10px] leading-snug">
          <span className="font-semibold text-blue-700">Edit size</span>
          {row._dim_error ? (
            <span className="text-red-600 font-semibold"> · ⚠️ {row._dim_error}</span>
          ) : !hasFormula ? (
            <span className="text-amber-700"> · No weight formula for this shape — Required stays as it is.</span>
          ) : !(density > 0) ? (
            <span className="text-amber-700"> · Density not found — set it in the Materials master.</span>
          ) : (
            <span className="text-slate-600">
              {' '}· Wt/pc <b>{wpu.toFixed(3)} kg</b>{nos > 0 ? <> × {nos} Nos = <b className="text-indigo-700">{(wpu * nos).toFixed(3)} kg</b></> : null}
              <span className="text-slate-400"> · density {density} ({source})</span>
            </span>
          )}
        </div>
        {/* UI only: each label on its own line above its input, so long pipe / flange labels
            ("Outer Diameter (OD) (mm)") don't push the inputs out of the box into the next column */}
        <div className="min-w-0 [&_label]:block [&_label]:leading-tight [&_label]:mb-0.5 [&_label]:break-words [&_input]:min-w-0 [&_select]:min-w-0 [&_select]:w-full">
          <LineDimensionEditor prefix={prefix} item={row} onPatch={(field, value) => patchMrLine(row, field, value)} />
        </div>
        {hasFormula && (
          <div className="flex items-center gap-1.5">
            <label className="text-[10px] text-slate-400 font-medium whitespace-nowrap">Density (g/cm³)</label>
            {/* Read-only: density comes from the Materials / Item master, not typed per line */}
            <input
              type="number" placeholder="—"
              value={row._density_source === 'entered' ? (row.density ?? '') : (parseFloat(row.density) > 0 ? row.density : (density > 0 ? density : ''))}
              readOnly
              disabled
              title="Density comes from the Materials master"
              className="w-20 p-1 bg-slate-100 border border-slate-200 rounded text-[11px] text-slate-500 cursor-not-allowed outline-none"
            />
          </div>
        )}
      </div>
    );
  };

  const mrColumns = [
    {
      label: 'Material Name',
      key: 'material_name',
      render: (val, row) => (
        <span className="text-xs font-semibold text-slate-800">{val || row.itemName || '—'}</span>
      )
    },
    {
      label: 'Item Code',
      key: 'item_code',
      render: (val) => (
        <span className="text-[10px] text-slate-500 font-mono font-medium uppercase">{val || '—'}</span>
      )
    },
    {
      label: 'Dimensions',
      key: 'dimensions',
      render: (_, row) => (
        <>
          {renderDimensions(row)}
          {row._editing && !row.request_exists && renderMrSizeEditor(row)}
        </>
      )
    },
    {
      label: 'Design Qty',
      key: 'design_qty',
      className: 'text-center',
      render: (val, row) => (
        <div className="flex flex-col items-center">
          <span className="text-xs font-semibold text-slate-800">
            {val !== undefined && val !== null ? Number(val).toFixed(0) : '—'}
          </span>
          <span className="text-[9px] text-slate-400 uppercase">Nos</span>
        </div>
      )
    },
    {
      label: 'Required Qty',
      key: 'quantity',
      className: 'text-center',
      render: (val, row) => (
        <div className="flex flex-col items-center">
          <span className="text-xs font-semibold text-indigo-600">
            {Number(val || 0).toFixed(3)}
          </span>
          <span className="text-[9px] text-slate-400 uppercase">{row.uom || row.unit || 'Nos'}</span>
        </div>
      )
    },
    {
      label: 'Issued Qty',
      key: 'inventory',
      className: 'text-center',
      render: (val, row) => (
        <div className="flex flex-col items-center">
          <span className={`text-xs font-semibold ${parseFloat(val || 0) > 0 ? 'text-emerald-600' : 'text-rose-500'}`}>
            {Number(val || 0).toFixed(3)}
          </span>
          <span className="text-[9px] text-slate-400 uppercase">{row.uom || row.unit || 'Nos'}</span>
        </div>
      )
    },
    {
      label: 'Status',
      key: 'request_exists',
      render: (val, row) => {
        const inv = parseFloat(row.inventory || 0);
        const req = parseFloat(row.quantity || 0);

        if (val) {
          // Sent lines: FULFILLED only when the Material Request itself is fulfilled/completed,
          // otherwise REQUESTED (stock on hand does not make a request "partially fulfilled")
          if (row.is_fulfilled) {
            return (
              <div className="flex items-center gap-1 text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded text-[10px] border border-emerald-100 font-medium">
                <CheckCircle2 className="w-3 h-3" />
                FULFILLED
              </div>
            );
          } else {
            return (
              <div className="flex items-center gap-1 text-blue-600 bg-blue-50 px-2 py-0.5 rounded text-[10px] border border-blue-100 font-medium">
                <Clock className="w-3 h-3" />
                REQUESTED
              </div>
            );
          }
        }

        if (inv >= req) {
          return (
            <div className="flex items-center gap-1 text-blue-600 bg-blue-50 px-2 py-0.5 rounded text-[10px] border border-blue-100">
              <Package className="w-3 h-3" />
              IN STOCK
            </div>
          );
        }

        return (
          <div className="flex items-center gap-1 text-amber-600 bg-amber-50 px-2 py-0.5 rounded text-[10px] border border-amber-100">
            <Clock className="w-3 h-3" />
            PENDING
          </div>
        );
      }
    },
    {
      label: 'Actions',
      key: 'actions',
      className: 'text-center',
      render: (_, row) => !row.request_exists && (
        <div className="flex items-center justify-center gap-1">
        <button
          type="button"
          onClick={() => (row._editing ? finishMrSizeEdit(row) : startMrSizeEdit(row))}
          disabled={!!row._saving}
          className={`p-1 rounded disabled:opacity-50 ${row._editing ? 'text-emerald-600 hover:bg-emerald-50' : 'text-blue-600 hover:bg-blue-50'}`}
          title={row._editing ? 'Save size' : 'Edit size of this line'}
        >
          {row._editing ? <CheckCircle2 size={14} /> : <Edit2 size={14} />}
        </button>
        {row.is_manual && (
        <button
          onClick={async () => {
            if (row.ppm_id) {
              try {
                const token = localStorage.getItem('authToken');
                const res = await fetch(`${API_BASE}/production-plans/${mrPlanDetails?.id}/materials/${row.ppm_id}`, {
                  method: 'DELETE',
                  headers: { 'Authorization': `Bearer ${token}` }
                });
                if (!res.ok) {
                  errorToast('Failed to remove item');
                  return;
                }
              } catch (e) {
                errorToast('Failed to remove item');
                return;
              }
            }
            // Use localId for newly added items, ppm_id for DB items.
            // Never filter by item_code alone — multiple rows can share the same code (different dimensions).
            setMrItems(prev => prev.filter(item => {
              if (row.localId) return item.localId !== row.localId;
              return item.ppm_id !== row.ppm_id;
            }));
          }}
          className="p-1 text-rose-500 hover:bg-rose-50 rounded"
          title="Remove"
        >
          <Trash2 size={14} />
        </button>
        )}
        </div>
      )
    }
  ];

  const columns = [
    {
      label: 'Production Plan',
      key: 'plan_code',
      sortable: true,
      render: (val, row) => (
        <div className="flex flex-col">
          <span className="text-xs font-semibold text-slate-800">{val}</span>
          <span className="text-[10px] text-slate-400 mt-0.5">
            {row.plan_date ? new Date(row.plan_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}
          </span>
        </div>
      )
    },
    {
      label: 'Sales Order',
      key: 'order_no',
      sortable: true,
      render: (val, row) => (
        <div className="flex flex-col">
          <span className="text-xs font-semibold text-slate-800">{val || 'Direct Order'}</span>
          {row.project_id && (
            <span className="text-[10px] text-slate-500 font-medium mt-0.5">
              {row.project_id}
            </span>
          )}
          <span className="text-[9px] text-slate-400 mt-0.5 truncate max-w-[180px]">
            {row.company_name || row.project_name || '—'}
          </span>
        </div>
      )
    },
    {
      label: 'Drawing / Finished Good',
      key: 'bom_no',
      sortable: true,
      render: (val, row) => {
        const displayDrawing = row.drawing_no || row.item_code || val || '—';
        return (
          <div className="flex flex-col">
            <span className="text-xs font-medium text-indigo-600">{displayDrawing}</span>
            <span className="text-[10px] text-slate-500 mt-0.5 line-clamp-1 max-w-[220px]">
              {row.item_description || row.description || '—'}
            </span>
          </div>
        );
      }
    },
    {
      label: 'Qty',
      key: 'target_qty',
      render: (val, row) => {
        const target = parseFloat(val || 0);
        const totalOps = row.total_ops || 0;
        const completedOps = row.completed_ops || 0;
        const ratio = totalOps > 0 ? (completedOps / totalOps) : (row.status === 'Completed' ? 1 : 0);
        const produced = Math.round(target * ratio);
        const balance = Math.max(0, target - produced);
        return (
          <div className="flex flex-col">
            <span className="text-xs font-semibold text-slate-800">Planned: {target}</span>
            <div className="text-[10px] text-slate-400 mt-0.5 space-x-1.5">
              <span className="text-emerald-600 font-medium">Produced: {produced}</span>
              <span className="text-slate-300">|</span>
              <span className="text-amber-600 font-medium">Balance: {balance}</span>
            </div>
          </div>
        );
      }
    },
    {
      label: 'Status',
      key: 'status',
      render: (val, row) => {
        const statusColor = val === 'Draft' ? 'text-amber-600 bg-amber-50 border-amber-100' :
          val === 'Completed' ? 'text-emerald-600 bg-emerald-50 border-emerald-100' :
            'text-indigo-600 bg-indigo-50 border-indigo-100';
        const mrColor = row.mr_status === 'Completed' ? 'text-emerald-600' : 'text-slate-400';
        const mrLabel = row.mr_status === 'Completed' ? 'MR: Fulfilled' : (row.mr_status ? `MR: ${row.mr_status}` : 'MR: Pending');
        return (
          <div className="flex flex-col items-start gap-1">
            <span className={`px-2 py-0.5 rounded text-[10px] border font-medium ${statusColor}`}>
              {val}
            </span>
            <span className={`text-[10px] font-medium ${mrColor}`}>
              {mrLabel}
            </span>
          </div>
        );
      }
    },
    {
      label: 'Progress',
      key: 'completed_ops',
      render: (_, row) => {
        const total = row.total_ops || 0;
        const completed = row.completed_ops || 0;
        const status = (row.status || '').toUpperCase();
        let progress = 0;
        if (total > 0) progress = Math.round((completed / total) * 100);
        else if (status === 'COMPLETED') progress = 100;

        return (
          <div className="w-28 flex flex-col">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] font-semibold text-slate-700">{progress}%</span>
              <span className="text-[10px] text-slate-400">{completed} / {total} WO</span>
            </div>
            <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-indigo-500 rounded-full transition-all duration-500"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
        );
      }
    },
    {
      label: 'Actions',
      key: 'actions',
      className: 'text-right',
      render: (_, row) => (
        <div className="flex items-center justify-end gap-1">
          <button onClick={() => handleViewPlan(row.id)} className="p-1 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded transition-all" title="View Details">
            <Eye className="w-3 h-3" />
          </button>
          <button onClick={() => handleOpenConfig(row)} className="p-1 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded transition-all" title="Settings">
            <Settings className="w-3 h-3" />
          </button>
          <button onClick={() => handleTransmitMR(row.id)} className="p-1 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded transition-all" title="Transmit">
            <Send className="w-3 h-3" />
          </button>
          <button onClick={() => handleEditPlan(row.id)} className="p-1 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded transition-all" title="Edit Strategy">
            <Edit2 className="w-3 h-3" />
          </button>
          <button onClick={() => handleDeletePlan(row.id)} className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded transition-all" title="Delete">
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      )
    }
  ];

  if (isCreating) {
    return renderCreateForm();
  }

  return (
    // While Configure Work Order is open it is the page: the plan list is hidden (pop-ups, which are "fixed", still show)
    <div className={`space-y-2 animate-in fade-in duration-500 pb-10 ${configModalOpen ? '[&>*:not(.cwo-page):not(.fixed)]:hidden' : ''}`}>
      {/* Header Section */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3">

          <div>
            <h1 className="text-xl  text-slate-900 ">Production Plans</h1>
            <p className="text-xs text-slate-500 ">Manage manufacturing strategies and resource allocation</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {selectedPlanIds.size > 0 && (
            <button
              type="button"
              onClick={handleOpenBulkMRModal}
              className="flex items-center gap-1.5 px-3 py-2 bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-700 hover:to-blue-700 text-white rounded text-xs font-semibold shadow-xs transition-all active:scale-95 cursor-pointer"
              title="Create Material Requests for all selected Production Plans"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Bulk Material Request ({selectedPlanIds.size})</span>
            </button>
          )}
          <Button
            variant="secondary"
            onClick={fetchPlans}
            icon={RefreshCw}
            className={loading ? 'animate-spin' : ''}
          />
          <Button
            variant="primary"
            onClick={handleCreateNew}
            icon={Plus}
          >
            New Production Plan
          </Button>
        </div>
      </div>

      {/* SEARCH & FILTER SECTION */}


      {/* Content Section */}
      <div className="">
        {/* Bulk Action Banner when 1 or more Production Plans are selected */}
        {selectedPlanIds.size > 0 && (
          <div className="mb-2 p-2.5 bg-indigo-50/90 border border-indigo-200 rounded-lg flex items-center justify-between shadow-xs animate-in fade-in slide-in-from-top-1 duration-200">
            <div className="flex items-center gap-2.5">
              <span className="flex items-center justify-center w-6 h-6 rounded-full bg-indigo-600 text-white text-xs font-bold shadow-xs">
                {selectedPlanIds.size}
              </span>
              <span className="text-xs font-semibold text-indigo-950">
                {selectedPlanIds.size} {selectedPlanIds.size === 1 ? 'Production Plan' : 'Production Plans'} Selected
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedPlanIds(new Set())}
                className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-200/60 rounded transition-colors cursor-pointer"
              >
                Clear Selection
              </button>
              <button
                type="button"
                onClick={handleOpenBulkMRModal}
                className="flex items-center gap-2 px-4 py-1.5 bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-700 hover:to-blue-700 text-white rounded text-xs font-semibold shadow-xs transition-all active:scale-95 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Bulk Material Request ({selectedPlanIds.size})</span>
              </button>
            </div>
          </div>
        )}

        <DataTable
          columns={columns}
          data={filteredPlans}
          loading={loading}
          searchPlaceholder="Search strategic formulations..."
          onSearchChange={setSearchQuery}
          customFilter={() => true}
          selectable={true}
          selectedRows={selectedPlanIds}
          onSelectionChange={setSelectedPlanIds}
          rowId="id"
        />

        {/* Summary Footer */}
        <div className="p-2 border-t border-slate-100 flex items-center justify-between bg-white/30">
          <div className="text-xs  text-slate-400   flex items-center gap-2 ">
            Showing {filteredPlans.length} of {plans.length} strategic formulations
          </div>
          <div className="flex items-center gap-2">
            <div className="w-2 h-2 bg-emerald-500  animate-pulse shadow-[0_0_8px_rgba(16,185,129,0.5)]" />
            <span className="text-xs   text-slate-900  ">Neural Link Active</span>
          </div>
        </div>
      </div>

      {/* Material Request Preview Modal */}
      <Modal
        isOpen={mrModalOpen}
        onClose={() => !transmittingMr && setMrModalOpen(false)}
        title={
          <div className="flex items-center gap-2">

            <div>
              <h2 className="text-lg  text-slate-800 ">Material Request</h2>
              <div className="flex items-center gap-1 text-xs text-indigo-500   ">
                <Activity className="w-3 h-3" />
                Resource Acquisition Phase
              </div>
            </div>
          </div>
        }
        size="4xl"
      >
        <div className="space-y-2">
          {/* MR Header Info */}
          <div className="grid grid-cols-3 gap-2">
            <div className="p-2 bg-slate-50/50 rounded  border border-slate-100">
              <label className="text-xs text-slate-400    block mb-1">Request Identifier</label>
              <div className="text-xs  text-slate-800">{mrPlanDetails?.planCode || '---'}</div>
            </div>
            <div className="p-2 bg-slate-50/50 rounded  border border-slate-100">
              <label className="text-xs text-slate-400    block mb-1">Originating Dept</label>
              <div className="text-xs  text-slate-800">Production</div>
            </div>
            <div className="p-2 bg-slate-50/50 rounded  border border-slate-100">
              <label className="text-xs text-slate-400    block mb-1">SLA Target Date</label>
              <div className="text-xs  text-slate-800">
                {mrPlanDetails?.startDate ? new Date(mrPlanDetails.startDate).toLocaleDateString() : '---'}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between border-b border-slate-100 pb-0">
            <Tabs
              tabs={[
                { id: 'pending', label: 'Pending Request', value: 'pending', icon: Clock },
                { id: 'complete', label: 'Complete Request', value: 'complete', icon: CheckCircle2 }
              ]}
              activeTab={activeTab === 'Pending Request' || activeTab === 'pending' ? 'pending' : 'complete'}
              onTabChange={(val) => setActiveTab(val)}
              className="border-none px-0"
            />
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-2">
                <div className="w-1.5 h-6 bg-indigo-500 rounded" />
                <span className="text-xs   text-slate-700">Items to Request ({mrItems.filter(item => !item.request_exists && (parseFloat(item.inventory || 0) < parseFloat(item.quantity) || item.is_manual)).length})</span>
              </div>
              <button
                onClick={() => setShowAddItem(!showAddItem)}
                className="flex items-center gap-1.5 p-1.5 bg-indigo-600 text-white rounded  hover:bg-indigo-700 transition-all text-xs  shadow-sm"
              >
                <Plus className="w-3 h-3" />
                Add Item
              </button>
            </div>
          </div>

          {/* Items to Request Section */}
          <div className="flex-1 flex flex-col min-h-0">
            {showAddItem && (
              <div className="p-4 bg-slate-50 border border-slate-200 rounded mb-4 space-y-4">
                <div className="flex justify-between items-center pb-2 border-b border-slate-100">
                  <h5 className="text-xs font-semibold text-slate-700 flex items-center gap-2">
                    <span className="w-1.5 h-1.5 bg-indigo-500 rounded"></span>
                    Add Material Request Item
                  </h5>
                </div>

                <div className="grid grid-cols-12 gap-3 items-end">
                  <div className="col-span-4 space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="text-xs text-slate-500 ml-1 block font-medium">
                        Material Selection <span className="text-rose-500">*</span>
                      </label>
                      {currentMrMaterialVariants.length > 1 && (
                        <div className="flex items-center gap-1">
                          <span className="text-[10px] text-slate-400 font-medium">Stock Size:</span>
                          <select
                            className="text-[10px] bg-slate-50 border border-slate-200 rounded px-1.5 py-0.5 text-slate-700 outline-none focus:ring-1 focus:ring-indigo-500 font-medium"
                            value={selectedNewItem?.item_code || ''}
                            onChange={(e) => handleSelectMrItem(e.target.value)}
                          >
                            {currentMrMaterialVariants.map(v => {
                              const dims = [
                                v.length ? `L:${v.length}` : '',
                                v.width ? `W:${v.width}` : '',
                                v.thickness ? `T:${v.thickness}` : '',
                                v.diameter ? `Ø:${v.diameter}` : ''
                              ].filter(Boolean).join('×');
                              return (
                                <option key={v.id || v.item_code} value={v.item_code}>
                                  {v.item_code} {dims ? `(${dims} mm)` : ''}
                                </option>
                              );
                            })}
                          </select>
                        </div>
                      )}
                    </div>
                    <SearchableSelect
                      placeholder="Select material..."
                      onFocus={fetchAllStockItems}
                      options={mrMaterialOptions}
                      value={selectedMrMaterialValue}
                      onChange={(e) => handleSelectMrItem(e.target.value)}
                      subLabelField="subLabel"
                    />
                  </div>

                  <div className="col-span-2 space-y-1">
                    <label className="text-xs text-slate-500 ml-1 block font-medium">Quantity <span className="text-rose-500">*</span></label>
                    <input
                      type="number"
                      className="w-full p-2 bg-white border border-slate-200 rounded text-xs text-slate-700 focus:ring-2 focus:ring-indigo-500 outline-none"
                      placeholder="0.00"
                      step="any"
                      value={newItemQty}
                      onChange={(e) => setNewItemQty(e.target.value)}
                    />
                  </div>

                  <div className="col-span-2 space-y-1">
                    <label className="text-xs text-slate-500 ml-1 block font-medium">UOM</label>
                    <select
                      className="w-full p-2 bg-white border border-slate-200 rounded text-xs text-slate-700 focus:ring-2 focus:ring-indigo-500 outline-none"
                      value={newItemUnit}
                      onChange={(e) => setNewItemUnit(e.target.value)}
                    >
                      {['NOS', 'KG', 'MTR', 'SET', 'LTR', 'SQM', 'GM', 'TON'].map(u => (
                        <option key={u} value={u}>{u}</option>
                      ))}
                    </select>
                  </div>

                  <div className="col-span-4 space-y-1">
                    <label className="text-xs text-slate-500 ml-1 block font-medium">Item Group</label>
                    <select
                      className="w-full p-2 bg-white border border-slate-200 rounded text-xs text-slate-700 focus:ring-2 focus:ring-indigo-500 outline-none"
                      value={newItemItemGroup}
                      onChange={(e) => setNewItemItemGroup(e.target.value)}
                    >
                      <option value="">Select Group</option>
                      {itemGroups.map(group => (
                        <option key={group.id} value={group.name}>{group.name}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {(newItemUnit.toUpperCase() === 'KG' || (newItemItemGroup || '').toLowerCase().includes('raw') || !!newItemShapeType) && (
                  <div className="grid grid-cols-12 gap-3 items-end">
                    <div className="col-span-5 space-y-1">
                      <label className="text-xs text-slate-500 ml-1 block font-medium font-semibold">Select Material Type</label>
                      <select
                        className="w-full p-2 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                        value={newItemMaterialId || ''}
                        onChange={(e) => {
                          const mId = e.target.value;
                          const selectedMat = materials.find(m => String(m.id) === String(mId));
                          setNewItemMaterialId(mId);
                          setNewItemMaterialType(selectedMat ? selectedMat.name : '');
                          setNewItemDensity(selectedMat ? parseFloat(selectedMat.density) : 0);
                        }}
                      >
                        <option value="">Select Material</option>
                        {materials.map(m => (
                          <option key={m.id} value={m.id}>
                            {m.name} {m.density ? `[Density = ${parseFloat(m.density).toFixed(4)} ${m.density_unit || 'g/cm³'}]` : ''}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="col-span-5 space-y-1">
                      <label className="text-xs text-slate-500 ml-1 block font-medium font-semibold">Select Shape Type</label>
                      <select
                        className="w-full p-2 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                        value={newItemShapeId || ''}
                        onChange={(e) => {
                          const sId = e.target.value;
                          const selectedShp = shapes.find(s => String(s.id) === String(sId));
                          setNewItemShapeId(sId);
                          setNewItemShapeType(selectedShp ? selectedShp.name : '');
                          // Clear dimension values on shape change to start fresh
                          setNewItemLength('');
                          setNewItemWidth('');
                          setNewItemThickness('');
                          setNewItemDiameter('');
                          setNewItemOuterDiameter('');
                        }}
                      >
                        <option value="">Select Shape</option>
                        {shapes.map(s => (
                          <option key={s.id} value={s.id}>{s.name}</option>
                        ))}
                      </select>
                    </div>

                    <div className="col-span-2 space-y-1">
                      <label className="text-xs text-slate-500 ml-1 block font-medium font-semibold">Weight/Unit (Kg)</label>
                      <input
                        type="text"
                        className="w-full p-2 bg-slate-100 border border-slate-200 rounded text-xs text-slate-500 outline-none"
                        value={newItemWeight ? parseFloat(newItemWeight).toFixed(3) : ''}
                        disabled
                        placeholder="Auto"
                      />
                    </div>
                  </div>
                )}

                {(newItemUnit.toUpperCase() === 'KG' || (newItemItemGroup || '').toLowerCase().includes('raw') || !!newItemShapeType) && newItemShapeType && (
                  <div className="p-3 bg-white rounded border border-slate-200 space-y-2">
                    <div className="flex items-center gap-2 text-indigo-700 text-xs font-semibold">
                      <div className="w-1.5 h-1.5 rounded bg-indigo-500"></div>
                      {newItemShapeType} Dimensions (All in mm)
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                      {(newItemShapeType.toLowerCase() === 'plate' || newItemShapeType.toLowerCase().includes('plate') || newItemShapeType.toLowerCase().includes('sheet') || newItemShapeType.toLowerCase() === 'flat' || newItemShapeType.toLowerCase().includes('flat')) && (
                        <>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Length (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemLength}
                              onChange={(e) => setNewItemLength(e.target.value)}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Width (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemWidth}
                              onChange={(e) => setNewItemWidth(e.target.value)}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Thickness (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemThickness}
                              onChange={(e) => setNewItemThickness(e.target.value)}
                            />
                          </div>
                        </>
                      )}
                      {(newItemShapeType.toLowerCase() === 'square bar' || (newItemShapeType.toLowerCase().includes('square') && !newItemShapeType.toLowerCase().includes('tube'))) && (
                        <>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Outside Side (A) (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemWidth}
                              onChange={(e) => setNewItemWidth(e.target.value)}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Length (L) (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemLength}
                              onChange={(e) => setNewItemLength(e.target.value)}
                            />
                          </div>
                        </>
                      )}
                      {newItemShapeType.toLowerCase() === 'round' && (
                        <>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Diameter (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemDiameter}
                              onChange={(e) => setNewItemDiameter(e.target.value)}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Length (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemLength}
                              onChange={(e) => setNewItemLength(e.target.value)}
                            />
                          </div>
                        </>
                      )}
                      {newItemShapeType.toLowerCase() === 'pipe' && (
                        <PipeCalcFields
                          od={newItemOuterDiameter}
                          thickness={newItemThickness}
                          length={newItemLength}
                          diameter={newItemDiameter}
                          setOd={setNewItemOuterDiameter}
                          setThickness={setNewItemThickness}
                          setLength={setNewItemLength}
                          setDiameter={setNewItemDiameter}
                          inputClass="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                          labelClass="text-[10px] text-slate-400 font-medium"
                          selectWrapClass="md:col-span-4 space-y-1"
                          required={false}
                        />
                      )}
                      {isFlangeShape(newItemShapeType) && (
                        <FlangeFields
                          od={newItemOuterDiameter}
                          diameter={newItemDiameter}
                          thickness={newItemThickness}
                          setOd={setNewItemOuterDiameter}
                          setDiameter={setNewItemDiameter}
                          setThickness={setNewItemThickness}
                          inputClass="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                          labelClass="text-[10px] text-slate-400 font-medium"
                          noteClass="md:col-span-4"
                          required={false}
                        />
                      )}
                      {newItemShapeType.toLowerCase().includes('square tube') && (
                        <>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Outside Side (A) (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemWidth}
                              onChange={(e) => setNewItemWidth(e.target.value)}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Wall Thickness (T) (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemThickness}
                              onChange={(e) => setNewItemThickness(e.target.value)}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Length (L) (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemLength}
                              onChange={(e) => setNewItemLength(e.target.value)}
                            />
                          </div>
                        </>
                      )}
                      {newItemShapeType.toLowerCase().includes('rectangular tube') && (
                        <>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Width (B) (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemWidth}
                              onChange={(e) => setNewItemWidth(e.target.value)}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Height (H) (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemOuterDiameter}
                              onChange={(e) => setNewItemOuterDiameter(e.target.value)}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Wall Thickness (T) (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemThickness}
                              onChange={(e) => setNewItemThickness(e.target.value)}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Length (L) (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemLength}
                              onChange={(e) => setNewItemLength(e.target.value)}
                            />
                          </div>
                        </>
                      )}
                      {newItemShapeType.toLowerCase() === 'hexagonal bar' && (
                        <>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Across Flats (AF) (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemWidth}
                              onChange={(e) => setNewItemWidth(e.target.value)}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Length (L) (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemLength}
                              onChange={(e) => setNewItemLength(e.target.value)}
                            />
                          </div>
                        </>
                      )}
                      {(newItemShapeType.toLowerCase().includes('threaded') || newItemShapeType.toLowerCase().includes('thread')) && (
                        <>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Outer Diameter (D) (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemDiameter}
                              onChange={(e) => setNewItemDiameter(e.target.value)}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Thread Pitch (P) (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemThreadPitch}
                              onChange={(e) => setNewItemThreadPitch(e.target.value)}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-400 font-medium">Length (L) (mm)</label>
                            <input
                              type="number"
                              step="0.01"
                              className="w-full p-1.5 bg-white border border-slate-200 rounded text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                              value={newItemLength}
                              onChange={(e) => setNewItemLength(e.target.value)}
                            />
                          </div>
                        </>
                      )}
                      {(() => {
                        const valResult = validateShapeDimensions({
                          shape: newItemShapeType,
                          width: newItemWidth,
                          thickness: newItemThickness,
                          diameter: newItemDiameter,
                          outerDiameter: newItemOuterDiameter,
                          outer_diameter: newItemOuterDiameter,
                          threadPitch: newItemThreadPitch
                        });
                        if (!valResult.isValid) {
                          return (
                            <div className="col-span-full text-xs text-amber-700 font-semibold bg-amber-50 border border-amber-200 p-2 rounded flex items-center gap-1.5 mt-2">
                              <span>⚠️ {valResult.error}</span>
                            </div>
                          );
                        }
                        return null;
                      })()}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-12 gap-3 items-end">
                  <div className="col-span-9 space-y-1">
                    <label className="text-xs text-slate-500 ml-1 block font-medium">Remarks (Optional)</label>
                    <input
                      type="text"
                      className="w-full p-2 bg-white border border-slate-200 rounded text-xs text-slate-700 focus:ring-2 focus:ring-indigo-500 outline-none"
                      placeholder="Enter remarks..."
                      value={newItemRemarks}
                      onChange={(e) => setNewItemRemarks(e.target.value)}
                    />
                  </div>
                  <div className="col-span-3 flex gap-2">
                    <button
                      onClick={async () => {
                        if (!selectedNewItem || newItemQty <= 0) return;
                        const itemCode = selectedNewItem.item_code;
                        const itemName = selectedNewItem.material_name || selectedNewItem.itemName;

                        const isKg = newItemUnit.toUpperCase() === 'KG' || (newItemItemGroup || '').toLowerCase().includes('raw') || !!newItemShapeType;

                        const exists = mrItems.some(item => {
                          if (item.item_code !== itemCode) return false;
                          if (isKg) {
                            const itemLen = item.length !== undefined && item.length !== null && item.length !== '' ? item.length : (item.dimensions?.length ?? '');
                            const itemWid = item.width !== undefined && item.width !== null && item.width !== '' ? item.width : (item.dimensions?.width ?? '');
                            const itemThk = item.thickness !== undefined && item.thickness !== null && item.thickness !== '' ? item.thickness : (item.dimensions?.thickness ?? '');
                            const itemDia = item.diameter !== undefined && item.diameter !== null && item.diameter !== '' ? item.diameter : (item.dimensions?.diameter ?? '');
                            const itemOd = item.outer_diameter !== undefined && item.outer_diameter !== null && item.outer_diameter !== '' ? item.outer_diameter : (item.dimensions?.outer_diameter ?? item.dimensions?.outerDiameter ?? '');
                            const itemPitch = item.thread_pitch || item.threadPitch || item.dimensions?.thread_pitch || item.dimensions?.threadPitch || '';

                            return String(itemLen) === String(newItemLength || '') &&
                              String(itemWid) === String(newItemWidth || '') &&
                              String(itemThk) === String(newItemThickness || '') &&
                              String(itemDia) === String(newItemDiameter || '') &&
                              String(itemOd) === String(newItemOuterDiameter || '') &&
                              String(itemPitch) === String(newItemThreadPitch || '');
                          }
                          return true;
                        });

                        if (exists) {
                          errorToast('Item with same code and dimensions already exists in the request list');
                          return;
                        }

                        let finalLen = 0;
                        let finalWid = 0;
                        let finalThk = 0;
                        let finalDia = 0;
                        let finalOd = 0;
                        let finalPitch = 0;

                        if (isKg) {
                          const shape = (newItemShapeType || '').toLowerCase().trim();
                          if (shape === 'plate' || shape.includes('plate') || shape.includes('sheet') || shape === 'flat' || shape.includes('flat')) {
                            finalLen = parseFloat(newItemLength) || 0;
                            finalWid = parseFloat(newItemWidth) || 0;
                            finalThk = parseFloat(newItemThickness) || 0;
                          } else if (shape === 'square bar' || (shape.includes('square') && !shape.includes('tube'))) {
                            finalLen = parseFloat(newItemLength) || 0;
                            finalWid = parseFloat(newItemWidth) || 0;
                          } else if (shape === 'round' || shape.includes('round') || (shape.includes('rod') && !shape.includes('threaded'))) {
                            finalLen = parseFloat(newItemLength) || 0;
                            finalDia = parseFloat(newItemDiameter) || 0;
                          } else if (shape === 'pipe' || shape.includes('pipe')) {
                            finalLen = parseFloat(newItemLength) || 0;
                            finalThk = parseFloat(newItemThickness) || 0;
                            finalOd = parseFloat(newItemOuterDiameter) || 0;
                          } else if (shape.includes('square tube')) {
                            finalLen = parseFloat(newItemLength) || 0;
                            finalWid = parseFloat(newItemWidth) || 0;
                            finalThk = parseFloat(newItemThickness) || 0;
                          } else if (shape.includes('rectangular tube')) {
                            finalLen = parseFloat(newItemLength) || 0;
                            finalWid = parseFloat(newItemWidth) || 0;
                            finalThk = parseFloat(newItemThickness) || 0;
                            finalOd = parseFloat(newItemOuterDiameter) || 0;
                          } else if (shape.includes('rectangular bar') || (shape.includes('rect') && shape.includes('bar'))) {
                            finalLen = parseFloat(newItemLength) || 0;
                            finalWid = parseFloat(newItemWidth) || 0;
                            finalOd = parseFloat(newItemOuterDiameter) || 0;
                          } else if (shape === 'hexagonal bar' || shape.includes('hex')) {
                            finalLen = parseFloat(newItemLength) || 0;
                            finalWid = parseFloat(newItemWidth) || 0;
                          } else if (shape.includes('threaded') || shape.includes('thread')) {
                            finalLen = parseFloat(newItemLength) || 0;
                            finalDia = parseFloat(newItemDiameter) || 0;
                            finalPitch = parseFloat(newItemThreadPitch) || 0;
                            finalThk = finalPitch;
                          }

                          // Defensive fallback: if values are entered, keep them
                          if (finalLen === 0 && newItemLength) finalLen = parseFloat(newItemLength) || 0;
                          if (finalWid === 0 && newItemWidth) finalWid = parseFloat(newItemWidth) || 0;
                          if (finalThk === 0 && newItemThickness) finalThk = parseFloat(newItemThickness) || 0;
                          if (finalDia === 0 && newItemDiameter) finalDia = parseFloat(newItemDiameter) || 0;
                          if (finalOd === 0 && newItemOuterDiameter) finalOd = parseFloat(newItemOuterDiameter) || 0;
                          if (finalPitch === 0 && newItemThreadPitch) finalPitch = parseFloat(newItemThreadPitch) || 0;
                        }

                        const payload = {
                          item_code: itemCode,
                          material_name: itemName,
                          quantity: isKg ? (parseFloat(newItemWeight || 0) * Number(newItemQty)) : Number(newItemQty),
                          design_qty: Number(newItemQty),
                          remarks: newItemRemarks || null,
                          uom: newItemUnit || selectedNewItem.unit || selectedNewItem.uom || 'Nos',
                          rate: newItemRate || selectedNewItem.valuation_rate || 0,
                          warehouse: 'Consumables Store',
                          is_manual: true,
                          shape_type: isKg ? (newItemShapeType || '') : '',
                          weight_per_unit: isKg ? parseFloat(newItemWeight || 0) : 0,
                          density: isKg ? parseFloat(newItemDensity || 0) : 0,
                          length: finalLen,
                          width: finalWid,
                          thickness: finalThk,
                          diameter: finalDia,
                          outer_diameter: finalOd,
                          thread_pitch: finalPitch,
                          threadPitch: finalPitch
                        };

                        try {
                          const token = localStorage.getItem('authToken');
                          const saveRes = await fetch(`${API_BASE}/production-plans/${mrPlanDetails.id}/materials`, {
                            method: 'POST',
                            headers: {
                              'Authorization': `Bearer ${token}`,
                              'Content-Type': 'application/json'
                            },
                            body: JSON.stringify(payload)
                          });

                          if (!saveRes.ok) {
                            const err = await saveRes.json();
                            errorToast(err.message || 'Failed to save material');
                            return;
                          }

                          // Refresh items from server so manual item persists
                          const refreshRes = await fetch(`${API_BASE}/production-plans/material-request-items/${mrPlanDetails.id}`, {
                            headers: { 'Authorization': `Bearer ${token}` }
                          });
                          if (refreshRes.ok) {
                            const data = await refreshRes.json();
                            const items = (data.items || []).filter(item => {
                              const code = (item.item_code || '').toUpperCase().trim();
                              return !code.startsWith('ASSEMBLY');
                            });
                            setMrItems(items);
                          }
                        } catch (e) {
                          errorToast('Failed to save material');
                          return;
                        }

                        setShowAddItem(false);
                        setSelectedNewItem(null);
                        setNewItemQty(1);
                        setNewItemRemarks('');
                        setNewItemUnit('');
                        setNewItemItemGroup('');
                        setNewItemWeight('');
                        setNewItemMaterialType('');
                        setNewItemShapeType('');
                        setNewItemLength('');
                        setNewItemWidth('');
                        setNewItemThickness('');
                        setNewItemDiameter('');
                        setNewItemOuterDiameter('');
                        setNewItemRate('');
                      }}
                      disabled={!selectedNewItem || !newItemQty || newItemQty <= 0}
                      className="flex-1 h-9 bg-indigo-600 hover:bg-indigo-700 text-white rounded text-xs font-semibold shadow-sm transition-all"
                    >
                      + Add Material
                    </button>

                    <button
                      onClick={() => setShowAddItem(false)}
                      className="h-9 w-9 flex items-center justify-center bg-white border border-slate-200 rounded text-slate-400 hover:text-rose-500 hover:border-rose-200 transition-all shadow-sm"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="flex-1 min-h-[400px]">
              <DataTable
                columns={mrColumns}
                data={mrItems}
                searchPlaceholder="Search request items..."
                searchKey="material_name"
                pageSize={100}
                className="border border-slate-100 rounded overflow-hidden"
              />
            </div>
          </div>
          {/* Modal Actions */}
          <div className="flex items-center justify-end gap-2 pt-6 border-t border-slate-100">
            <button
              onClick={() => setMrModalOpen(false)}
              disabled={transmittingMr}
              className="p-2 text-xs text-slate-400 hover:text-slate-600 transition-colors"
            >
              Close
            </button>
            {mrItems.length > 0 && mrItems.some(item => !item.request_exists) && (
              <button
                onClick={confirmTransmitMR}
                disabled={transmittingMr}
                className="flex items-center gap-2 px-6 py-2.5 bg-slate-900 text-white rounded  hover:bg-slate-800 transition-all text-xs  shadow-lg shadow-slate-200 disabled:opacity-50"
              >
                {transmittingMr ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white/20 border-t-white rounded animate-spin" />
                    Transmitting...
                  </>
                ) : (
                  <>
                    <Send className="w-3.5 h-3.5" />
                    Material Request
                  </>
                )}
              </button>
            )}
          </div>

        </div>
      </Modal>



      {/* Configure Work Order — shown as a page inside the app (menu bar and header stay visible); the plan list is hidden meanwhile */}
      {configModalOpen && (
      <div className="cwo-page bg-white rounded-lg border border-slate-200">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-slate-100 bg-white/95 p-2">
          <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between w-full pr-6">
            <div className="flex items-center gap-2">
              {/* back to the Production Plan list (same as closing this page) */}
              <button type="button" onClick={() => !initiatingProduction && setConfigModalOpen(false)} title="Back to Production Plans"
                className="w-9 h-9 flex items-center justify-center rounded bg-sky-500 text-white hover:bg-sky-600 transition-colors">
                <ArrowLeft className="w-4 h-4" />
              </button>
              <div className="w-8 h-8 bg-indigo-50 text-indigo-600 rounded flex items-center justify-center">
                <Zap className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-lg text-slate-800  ">Configure Work Order</h2>
                <div className="flex items-center gap-1 text-xs text-indigo-500   ">
                  <Activity className="w-3 h-3" />
                  Strategy Implementation Phase
                </div>
              </div>
            </div>
          </div>
          </div>
          <button type="button" onClick={() => !initiatingProduction && setConfigModalOpen(false)} className="p-2 rounded text-slate-600 hover:bg-slate-100" title="Close">
            <X className="w-3 h-3" />
          </button>
        </div>
        <div className="p-2">
        <div className="space-y-3">
          {/* Line 2: plan info */}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
            <span className="text-slate-600">Item Code <b className="ml-1 text-slate-900">{selectedPlanConfig?.item_code || '---'}</b></span>
            <span className="text-slate-600">BOM Reference <b className="ml-1 text-slate-900">{selectedPlanConfig?.bom_no || '---'}</b></span>
            <span className="text-slate-600">Target Qty <b className="ml-1 text-slate-900">{selectedPlanConfig?.target_qty || 0} Units</b></span>
            {(() => {
              // Qty scheduled / finished in Production Scheduling (read only). Jobs are grouped by operation:
              // Planned = the most qty scheduled for any one operation, Done = the qty finished in every operation.
              const target = parseFloat(selectedPlanConfig?.target_qty) || 0;
              const byOp = new Map();
              (planSchedJobs.jobs || []).forEach((j) => {
                const k = setupBaseName(j.operation).toLowerCase();
                if (!k || k === 'shipment') return;
                const g = byOp.get(k) || { done: 0 };
                if (String(j.status || '').toUpperCase() === 'DONE') g.done += Number(j.qty) || 0;
                byOp.set(k, g);
              });
              const groups = [...byOp.values()];
              const done = groups.length ? Math.min(...groups.map((g) => g.done)) : 0;
              // Planned = qty planned in Configure Work Order: the lots of one operation add up (its setups share the lot's qty),
              // the most of any operation counts
              const plannedByOp = new Map();
              (selectedPlanConfig?.operations || []).filter((o) => o.plan_added && isLotHead(o)).forEach((o) => {
                const k = planOpGroupKey(o.operation_name, o.source_item);
                plannedByOp.set(k, (plannedByOp.get(k) || 0) + opPlannedQty(o));
              });
              const planned = Math.min(plannedByOp.size ? Math.max(...plannedByOp.values()) : 0, target);
              return (
                <>
                  <span className="text-slate-600">Planned Qty <b className="ml-1 text-indigo-700">{planned} / {target}</b></span>
                  <span className="text-slate-600">Remaining Qty <b className="ml-1 text-amber-700">{Math.max(target - planned, 0)}</b></span>
                  <span className="text-slate-600">Done Qty <b className="ml-1 text-emerald-700">{done} / {target}</b></span>
                </>
              );
            })()}
            <span className="text-slate-600 inline-flex items-center gap-1.5">Priority<span className="w-1.5 h-1.5 bg-amber-500" /><b className="text-amber-700">Medium</b></span>
          </div>

          {/* Line 3: tabs (left) · search, start date & time, Add Operation (right, Operational Sequence tab) */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-slate-200">
            <div className="flex items-center gap-8">
              <button
                onClick={() => setActiveConfigTab('ops')}
                className={`pb-2.5 text-xs font-medium transition-all relative ${activeConfigTab === 'ops' ? 'text-indigo-700' : 'text-slate-600 hover:text-slate-900'}`}
              >
                {/* count of the operations shown in the list (added on this page; its setups and plans count once; BOM operations are hidden) */}
                Operational Sequence ({new Set((selectedPlanConfig?.operations || []).filter((o) => o.plan_added).map((o) => planOpGroupKey(o.operation_name, o.source_item))).size})
                {activeConfigTab === 'ops' && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-indigo-600 " />}
              </button>
              <button
                onClick={() => setActiveConfigTab('mats')}
                className={`pb-2.5 text-xs font-medium transition-all relative ${activeConfigTab === 'mats' ? 'text-indigo-700' : 'text-slate-600 hover:text-slate-900'}`}
              >
                Resource Allocation ({selectedPlanConfig?.materials?.length || 0})
                {activeConfigTab === 'mats' && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-indigo-600 " />}
              </button>
            </div>
            {activeConfigTab === 'ops' && (
              <div className="flex flex-wrap items-center gap-2 pb-2">
                {/* search the list by operation, part code or part name (display only) */}
                <div className="relative w-64">
                  <Search className="w-4 h-4 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={opSearch}
                    onChange={(e) => setOpSearch(e.target.value)}
                    placeholder="Search operation or part…"
                    className="w-full h-8 pl-8 pr-7 border border-slate-300 rounded text-xs text-slate-900 bg-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                  {opSearch && (
                    <button type="button" onClick={() => setOpSearch('')} title="Clear"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                {/* start of the first operation; operations run one after another (each Start / End comes from its execution time) */}
                <label className="flex items-center gap-1.5 text-[11px] font-medium text-slate-700"
                  title="Operations run one after another — each Start / End comes from its execution time.">
                  Start
                  <input
                    type="datetime-local"
                    value={opStartAt || (() => {
                      const sd = selectedPlanConfig?.start_date ? new Date(selectedPlanConfig.start_date) : new Date();
                      const d = Number.isNaN(sd.getTime()) ? new Date() : sd;
                      d.setHours(8, 0, 0, 0);
                      const p = (v) => String(v).padStart(2, '0');
                      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
                    })()}
                    onChange={(e) => setOpStartAt(e.target.value)}
                    className="h-8 px-1.5 border border-slate-300 rounded text-xs text-slate-900 bg-white"
                  />
                </label>
                {/* shown until the plan is dispatched / shipped: operations can be added for any part / the assembly,
                    also after work orders exist */}
                {selectedPlanConfig && !selectedPlanConfig.shipment_done && (
                  <button
                    type="button"
                    onClick={startAddOperation}
                    disabled={!!opEditor}
                    className="flex items-center gap-1 h-8 px-3 bg-indigo-600 text-white rounded text-xs hover:bg-indigo-700 disabled:opacity-50"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Operation
                  </button>
                )}
              </div>
            )}
            </div>

            <div className="min-h-[300px]">
              {activeConfigTab === 'ops' ? (
                <>
                {(() => {
                  // Workstation and Rate/Hr are hidden on this screen (display only — their values are still
                  // filled from the Operation Master and saved as before). Set to true to show them again.
                  const SHOW_WS_RATE = false;
                  // Start / End columns are hidden too (list and operation form); the times are still worked out and saved as before
                  const SHOW_START_END = false;
                  const colCount = 6 + (SHOW_WS_RATE ? 2 : 0) + (SHOW_START_END ? 2 : 0);
                  // Execution time = (unit qty × net time) + (unit qty × setup time)
                  const planQty = parseFloat(selectedPlanConfig?.target_qty) || 1;
                  const netMinOf = (op) => parseFloat(op.cycle_time_min) || (parseFloat(op.net_time || op.base_time || 0) * 60);
                  // a setup's own planned qty (saved in Configure Work Order) replaces the plan qty
                  const opQtyOf = (op) => { const q = parseFloat(op.planned_qty); return q > 0 ? Math.min(q, planQty) : planQty; };
                  const execMinOf = (op) => netMinOf(op) * opQtyOf(op) + (parseFloat(op.setup_time_min) || 0) * opQtyOf(op);
                  const setupNoOf = (op) => Number((String(op.operation_name || '').match(SETUP_RE) || [])[1]) || 1;
                  // Setups of one operation ("WELDING", "WELDING · Setup 2" ...) are shown together:
                  // the operation once (header with the total), then each setup under it. Display only.
                  const allOpRows = (() => {
                    // only the operations added manually on this page are shown; operations fetched from the BOM are hidden (display only)
                    const ops = (selectedPlanConfig?.operations || []).filter((op) => op.plan_added || String(op.operation_name || '').trim().toLowerCase() === 'shipment');
                    const keyOf = (op) => `${setupBaseName(op.operation_name).toLowerCase()}|${op.source_item || op.itemCode || ''}`;
                    const groups = new Map();
                    ops.forEach((op) => {
                      const k = keyOf(op);
                      if (!groups.has(k)) groups.set(k, []);
                      groups.get(k).push(op);
                    });
                    const out = [];
                    const done = new Set();
                    const { lotOf } = planOpLots();
                    ops.forEach((op) => {
                      const k = keyOf(op);
                      if (done.has(k)) return;
                      done.add(k);
                      const members = groups.get(k);
                      // Plan 1, Plan 2 … of the same operation are shown one under the other, each with its own setups
                      const lotNos = [...new Set(members.filter((m) => m.plan_added).map((m) => lotOf(m)))].sort((a, b) => a - b);
                      if (lotNos.length > 1) {
                        const base = setupBaseName(op.operation_name);
                        lotNos.forEach((lot) => {
                          const inLot = members.filter((m) => m.plan_added && lotOf(m) === lot).sort((a, b) => setupNoOf(a) - setupNoOf(b));
                          out.push({ header: true, lot, base, first: inLot[0], members: inLot });
                          inLot.forEach((m, i) => out.push({ op: m, sub: true, no: i + 1, last: i === inLot.length - 1 }));
                        });
                        return;
                      }
                      if (members.length === 1 && !SETUP_RE.test(op.operation_name || '')) { out.push({ op, sub: false }); return; }
                      const sorted = [...members].sort((a, b) => setupNoOf(a) - setupNoOf(b));
                      out.push({ header: true, base: setupBaseName(op.operation_name), first: sorted[0], members: sorted });
                      // numbered by position (two plain "WELDING" rows become S1 and S2, never two S1)
                      sorted.forEach((m, i) => out.push({ op: m, sub: true, no: i + 1, last: i === sorted.length - 1 }));
                    });
                    return out;
                  })();
                  // search box: an operation (with its setups and plans) stays when its name, part code or part name matches;
                  // Start / End and the operation numbers still come from the full list
                  const opQ = opSearch.trim().toLowerCase();
                  const opMatches = (op) => {
                    const code = String(op?.source_item || op?.itemCode || '');
                    const nm = selectedPlanConfig?.item_names?.[code.trim()] || '';
                    return [setupBaseName(op?.operation_name), code, nm].some((v) => String(v).toLowerCase().includes(opQ));
                  };
                  const opDisplayRows = !opQ ? allOpRows : allOpRows.filter((e) => {
                    const op = e.header ? e.first : e.op;
                    if (!e.header && !e.sub && String(op?.operation_name || '').trim().toLowerCase() === 'shipment') return false;
                    return opMatches(op);
                  });
                  // Start / End of every operation from its execution time: they run one after another
                  // (each starts when the previous one ends), from the start date-time above the table.
                  const pad2 = (v) => String(v).padStart(2, '0');
                  const toLocalInput = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
                  const planStartDefault = (() => {
                    const sd = selectedPlanConfig?.start_date ? new Date(selectedPlanConfig.start_date) : new Date();
                    const d = Number.isNaN(sd.getTime()) ? new Date() : sd;
                    d.setHours(8, 0, 0, 0);
                    return toLocalInput(d);
                  })();
                  const startInput = opStartAt || planStartDefault;
                  const timeline = new Map(); // op -> { s, e } (Date)
                  {
                    let cur = new Date(startInput);
                    if (Number.isNaN(cur.getTime())) cur = new Date();
                    allOpRows.forEach((r) => {
                      if (r.header) return;
                      // Sub-Contract (outsourced) takes no time on the plan: the next operation starts where the last one ended
                      if (isSubContract(r.op.process_type || r.op.operation_type)) { timeline.set(r.op, { s: new Date(cur), e: new Date(cur) }); return; }
                      // saved Start / End (from the operation form) are shown as saved; otherwise one after another
                      const savedS = r.op.start_at ? new Date(r.op.start_at) : null;
                      const savedE = r.op.end_at ? new Date(r.op.end_at) : null;
                      const s = savedS && !Number.isNaN(savedS.getTime()) ? savedS : new Date(cur);
                      const e = savedE && !Number.isNaN(savedE.getTime()) && savedE > s
                        ? savedE
                        : new Date(s.getTime() + Math.round(execMinOf(r.op)) * 60000);
                      timeline.set(r.op, { s, e });
                      cur = e;
                    });
                  }
                  const fmtDate = (d) => d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
                  const fmtTime = (d) => d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
                  const dtCell = (d, cls = '') => SHOW_START_END && (
                    <td className={`py-2.5 px-3 text-right whitespace-nowrap ${cls}`}>
                      {d ? (<><div className="text-slate-900">{fmtTime(d)}</div><div className="text-[11px] text-slate-600">{fmtDate(d)}</div></>) : <span className="text-slate-400">—</span>}
                    </td>
                  );
                  // Inline editor (add / edit) — shared datalists for operation names and workstations
                  const editorRow = opEditor && (
                    <tr className="bg-indigo-50/50">
                      <td colSpan={colCount} className="p-2">
                        <div className="space-y-2">
                        {/* 1. Operation details */}
                        <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end">
                          <div className="md:col-span-4">
                            <label className="text-[10px] text-slate-500">Operation * <span className="text-slate-400">(Operation Master)</span></label>
                            {/* searchable: type part of the operation name or code; picking works as before */}
                            <SearchableSelect
                              value={opEditor.operation_name}
                              allowCustom={false}
                              placeholder="Search operation…"
                              className="!p-1.5"
                              options={[
                                ...(opEditor.operation_name && !operationsMaster.some(o => String(o.operation_name || '').toLowerCase() === String(opEditor.operation_name).toLowerCase())
                                  ? [{ value: opEditor.operation_name, label: `${opEditor.operation_name} (from BOM)` }] : []),
                                ...operationsMaster
                                  .filter(o => o.is_active === undefined || o.is_active === null || Number(o.is_active) === 1 || o.is_active === true)
                                  .map(o => ({ value: o.operation_name, label: `${o.operation_name}${o.operation_code ? ` (${o.operation_code})` : ''}` }))
                              ]}
                              onChange={(e) => {
                                const name = e.target.value;
                                const m = operationsMaster.find(o => String(o.operation_name || '').toLowerCase() === name.toLowerCase());
                                // Picking from the Operation Master fills its workstation, type, rate and standard time
                                const ws = m?.workstation_id ? workstations.find(w => String(w.id) === String(m.workstation_id)) : null;
                                const stdMin = m ? (String(m.time_uom || 'Hr').toLowerCase().startsWith('min') ? parseFloat(m.std_time) || 0 : (parseFloat(m.std_time) || 0) * 60) : 0;
                                setOpEditor(prev => ({
                                  ...prev,
                                  operation_name: name,
                                  workstation: ws ? (ws.workstation_code || ws.workstation_name) : prev.workstation,
                                  // master types: In-House / Outsourced → this screen's In-House / Sub-Contract
                                  process_type: m?.operation_type
                                    ? (/out|sub/i.test(m.operation_type) ? 'Sub-Contract' : 'In-House')
                                    : prev.process_type,
                                  hourly_rate: m && parseFloat(m.hourly_rate) > 0 ? parseFloat(m.hourly_rate) : prev.hourly_rate,
                                  cycle_time_min: (prev.cycle_time_min === '' || prev.cycle_time_min === 0) && stdMin > 0 ? parseFloat(stdMin.toFixed(2)) : prev.cycle_time_min
                                }));
                              }}
                            />
                          </div>
                          <div className={SHOW_WS_RATE ? '' : 'hidden'}>
                            <label className="text-[10px] text-slate-500">Workstation</label>
                            {/* Filter workstations by selected operation using keyword match */}
                            {(() => {
                              const opName = (opEditor.operation_name || '').toLowerCase().trim();
                              // Build keyword map: operation keyword → workstation name keywords
                              const keywordMap = [
                                { keys: ['welding'],          wsKeys: ['welding'] },
                                { keys: ['cnc turning', 'cnc turning'], wsKeys: ['cnc turning'] },
                                { keys: ['cnc'],              wsKeys: ['cnc turning'] },
                                { keys: ['vmc', 'milling'],   wsKeys: ['vmc', 'milling'] },
                                { keys: ['drilling'],         wsKeys: ['drilling'] },
                                { keys: ['tapping'],          wsKeys: ['tapping'] },
                                { keys: ['qc', 'inspection'], wsKeys: ['qc', 'inspection'] },
                                { keys: ['laser'],            wsKeys: ['laser'] },
                                { keys: ['assembly', 'fitment'], wsKeys: ['assembly', 'fitment'] },
                              ];
                              let filteredWs = workstations;
                              if (opName) {
                                const rule = keywordMap.find(r => r.keys.some(k => opName.includes(k)));
                                if (rule) {
                                  const matches = workstations.filter(w =>
                                    rule.wsKeys.some(k => (w.workstation_name || '').toLowerCase().includes(k))
                                  );
                                  if (matches.length > 0) filteredWs = matches;
                                }
                              }
                              return (
                                <select value={opEditor.workstation} onChange={(e) => setOpEditor(prev => ({ ...prev, workstation: e.target.value }))}
                                  className="w-full p-1.5 border border-slate-200 rounded text-xs bg-white cursor-pointer">
                                  <option value="">-- Select --</option>
                                  {opEditor.workstation && !workstations.some(w => (w.workstation_code || w.workstation_name) === opEditor.workstation) && (
                                    <option value={opEditor.workstation}>{opEditor.workstation}</option>
                                  )}
                                  {filteredWs.map(w => (
                                    <option key={w.id} value={w.workstation_code || w.workstation_name}>
                                      {w.workstation_code || w.workstation_name}{w.workstation_name && w.workstation_code ? ` – ${w.workstation_name}` : ''}
                                    </option>
                                  ))}
                                </select>
                              );
                            })()}
                          </div>
                          <div className="md:col-span-2">
                            <label className="text-[10px] text-slate-500">Planned Qty <span className={editorQtyCap(opEditor) > 0 ? 'text-slate-400' : 'text-rose-500'}>(remaining {editorQtyCap(opEditor)})</span></label>
                            {/* one qty for the operation: every setup below works this qty. Empty = all the remaining qty */}
                            {(() => {
                              const maxQ = editorQtyCap(opEditor);
                              return (
                                <input type="number" min="1" max={maxQ} step="1" placeholder={String(maxQ)} value={opEditor.row_qty ?? ''}
                                  onChange={(e) => {
                                    const v = e.target.value;
                                    // a new qty puts every End back to automatic (Start + Execution Time)
                                    setOpEditor(prev => ({
                                      ...prev,
                                      row_qty: v === '' ? '' : String(Math.min(maxQ, Math.max(0, parseFloat(v) || 0))),
                                      end_at: '',
                                      extra_setups: (prev.extra_setups || []).map(x => ({ ...x, end_at: '' }))
                                    }));
                                  }}
                                  className="w-full p-1.5 border border-slate-200 rounded text-xs bg-white" />
                              );
                            })()}
                          </div>
                          <div className="md:col-span-3">
                            <label className="text-[10px] text-slate-500">Process Type</label>
                            <select value={opEditor.process_type} onChange={(e) => setOpEditor(prev => ({ ...prev, process_type: e.target.value }))}
                              className="w-full p-1.5 border border-slate-200 rounded text-xs bg-white">
                              <option value="In-House">In-House</option>
                              <option value="Sub-Contract">Sub-Contract</option>
                            </select>
                          </div>
                          <div className={SHOW_WS_RATE ? '' : 'hidden'}>
                            <label className="text-[10px] text-slate-500">Rate/Hr (₹)</label>
                            <input type="number" min="0" step="0.01" value={opEditor.hourly_rate} onChange={(e) => setOpEditor(prev => ({ ...prev, hourly_rate: e.target.value }))}
                              className="w-full p-1.5 border border-slate-200 rounded text-xs bg-white text-right" />
                          </div>
                          {!opEditor.op_ref || String(opEditor.op_ref).startsWith('ADD:') ? (
                            <div className="md:col-span-3">
                              <label className="text-[10px] text-slate-500">For item</label>
                              {/* searchable: part code with its name (the saved value stays the code); the plan's own item first */}
                              <SearchableSelect
                                value={opEditor.source_item}
                                allowCustom={false}
                                placeholder="Search item or part…"
                                className="!p-1.5"
                                options={(() => {
                                  const main = String(selectedPlanConfig?.item_code || '').trim();
                                  return planSourceItems()
                                    .map((s) => {
                                      const code = String(s).trim();
                                      const nm = selectedPlanConfig?.item_names?.[code];
                                      return { value: s, label: nm && nm !== code ? `${code} — ${nm}` : code, main: code === main };
                                    })
                                    .sort((a, b) => Number(b.main) - Number(a.main));
                                })()}
                                onChange={(e) => { const v = e.target.value; setOpEditor(prev => ({ ...prev, source_item: v })); }}
                              />
                            </div>
                          ) : null}
                        </div>

                        {/* Sub-Contract: subcontractor from Production › Subcontractor Master and rate per unit */}
                        {isSubContract(opEditor.process_type) && (
                          <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end rounded border border-orange-200 bg-orange-50/60 p-2">
                            <div className="md:col-span-4">
                              <label className="text-[10px] text-slate-500">Subcontractor <span className="text-slate-400">(Subcontractor Master)</span></label>
                              <SearchableSelect
                                value={opEditor.subcontractor_id || ''}
                                allowCustom={false}
                                placeholder={subcontractorsList.length ? 'Select Subcontractor' : 'No subcontractors — add in Subcontractor Master'}
                                className="!p-1.5"
                                options={[
                                  // a saved subcontractor that is now inactive still shows on its operation
                                  ...(opEditor.subcontractor_id && !subcontractorsList.some(s => String(s.id) === String(opEditor.subcontractor_id))
                                    ? [{ value: String(opEditor.subcontractor_id), label: (selectedPlanConfig?.operations || []).find(o => String(o.subcontractor_id) === String(opEditor.subcontractor_id))?.subcontractor_name || `Subcontractor ${opEditor.subcontractor_id}` }]
                                    : []),
                                  ...subcontractorsList.map(s => ({
                                    value: String(s.id),
                                    label: `${s.subcontractor_name}${s.subcontractor_code ? ` (${s.subcontractor_code})` : ''}${s.services ? ` — ${s.services}` : ''}`
                                  }))
                                ]}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  const s = subcontractorsList.find(x => String(x.id) === String(v));
                                  // the subcontractor's default rate fills the rate when it is empty
                                  setOpEditor(prev => ({
                                    ...prev,
                                    subcontractor_id: v,
                                    vendor_rate: (prev.vendor_rate === '' || prev.vendor_rate === null || prev.vendor_rate === undefined) && parseFloat(s?.default_rate) > 0 ? String(parseFloat(s.default_rate)) : prev.vendor_rate
                                  }));
                                }}
                              />
                            </div>
                            <div className="md:col-span-2">
                              <label className="text-[10px] text-slate-500">Rate per Unit (₹)</label>
                              <input type="number" min="0" step="0.01" placeholder="0.00" value={opEditor.vendor_rate ?? ''}
                                onChange={(e) => setOpEditor(prev => ({ ...prev, vendor_rate: e.target.value }))}
                                className="w-full p-1.5 border border-slate-200 rounded text-xs bg-white text-right" />
                            </div>
                            <div className="md:col-span-6 text-[11px] text-slate-500">
                              {(() => {
                                const rate = parseFloat(opEditor.vendor_rate) || 0;
                                const qty = editorQty(opEditor);
                                return rate > 0 && qty > 0 ? <>Subcontract cost: {qty} × ₹{rate.toFixed(2)} = <b className="text-slate-800">₹{(qty * rate).toFixed(2)}</b></> : 'This operation is done outside by the subcontractor.';
                              })()}
                            </div>
                          </div>
                        )}

                        {/* 2. Setups: Setup 1 = the operation itself; Setup 2, 3 ... are saved as "<operation> · Setup N" */}
                        {(() => {
                          const base = setupBaseName(opEditor.operation_name);
                          const firstNo = nextSetupNo(opEditor.operation_name);
                          const setupRows = [
                            {
                              key: 'main',
                              idx: 0,
                              label: SETUP_RE.test(opEditor.operation_name) ? opEditor.operation_name : base ? `${base} · Setup 1` : 'Setup 1',
                              tag: (String(opEditor.operation_name || '').match(SETUP_RE) || [])[1] || '1',
                              qtyVal: opEditor.row_qty,
                              onQty: (v) => updateMainRow({ row_qty: v, end_at: '' }),
                              cycle: opEditor.cycle_time_min,
                              setup: opEditor.setup_time_min,
                              onCycle: (v) => updateMainRow({ cycle_time_min: v, end_at: '' }),
                              onSetup: (v) => updateMainRow({ setup_time_min: v, end_at: '' }),
                              startAt: opEditor.start_at || '',
                              // a new Start puts the End back to automatic (Start + Execution Time)
                              onStart: (v) => updateMainRow({ start_at: v, end_at: '' }),
                              endAt: opEditor.end_at || '',
                              onEnd: (v) => updateMainRow({ end_at: v }),
                              onRemove: null
                            },
                            ...(opEditor.extra_setups || []).map((s, i) => ({
                              key: `x${i}`,
                              idx: i + 1,
                              // a new plan numbers its own setups S1, S2 …; an opened row keeps the operation's numbering
                              // a saved setup (full form) shows its own number; new setups continue after the saved ones
                              // (full form: numbered in order, as they are saved — Setup 2, 3 …)
                              label: `${base || 'Operation'} · Setup ${opEditor.full_form ? i + 2 : s.setup_no || (opEditor.op_ref ? firstNo + (opEditor.extra_setups || []).slice(0, i).filter((x) => !x.setup_no).length : i + 2)}`,
                              tag: String(opEditor.full_form ? i + 2 : s.setup_no || (opEditor.op_ref ? firstNo + (opEditor.extra_setups || []).slice(0, i).filter((x) => !x.setup_no).length : i + 2)),
                              qtyVal: s.row_qty,
                              onQty: (v) => updateSetupRow(i, { row_qty: v, end_at: '' }),
                              cycle: s.cycle_time_min,
                              setup: s.setup_time_min,
                              onCycle: (v) => updateSetupRow(i, { cycle_time_min: v, end_at: '' }),
                              onSetup: (v) => updateSetupRow(i, { setup_time_min: v, end_at: '' }),
                              startAt: s.start_at || '',
                              onStart: (v) => updateSetupRow(i, { start_at: v, end_at: '' }),
                              endAt: s.end_at || '',
                              onEnd: (v) => updateSetupRow(i, { end_at: v }),
                              onRemove: () => removeSetupRow(i)
                            }))
                          ];
                          const numCls = 'w-14 h-7 px-1 border border-slate-200 rounded text-xs bg-white text-right';
                          // a real table: the header and every row share the same column widths (compact, no side scroll)
                          // value columns are only as wide as their fields (w-px); the Setup name column takes the spare width,
                          // so every gap between columns is the same
                          const th = 'px-1.5 py-1.5 text-[10px] font-medium text-slate-500 whitespace-nowrap w-px';
                          const td = 'px-1.5 py-1.5 align-middle';
                          // Execution time of a setup = (unit qty × net time) + (unit qty × setup time)
                          const qty = parseFloat(selectedPlanConfig?.target_qty) || 1;
                          const n = (v) => parseFloat(v) || 0;
                          const fmt = (v) => String(Math.round(v * 100) / 100);
                          // every setup of a plan works that plan's one Planned Qty
                          const execWith = (q, r) => q * n(r.cycle) + q * n(r.setup);
                          const plan1Qty = editorQty(opEditor);
                          const execOf = (r) => execWith(plan1Qty, r);
                          // Start / End of each setup: Setup 1 starts where this operation sits in the plan
                          // (a new operation: after the last one), the next setups follow one after another
                          const editedOp = opEditor.op_ref ? (selectedPlanConfig?.operations || []).find((o) => o.op_ref === opEditor.op_ref) : null;
                          let edCur = editedOp && timeline.get(editedOp)
                            ? new Date(timeline.get(editedOp).s)
                            : (() => {
                                const ends = [...timeline.values()].map((x) => x.e.getTime());
                                const st = new Date(startInput);
                                return ends.length ? new Date(Math.max(...ends)) : (Number.isNaN(st.getTime()) ? new Date() : st);
                              })();
                          // Start / End of the rows of one plan: a Start typed in a row is used as is, otherwise the row
                          // starts when the previous one ends; an End typed is used when it is after the Start,
                          // otherwise End = Start + Execution Time
                          // Setups never overlap: Setup 2, 3 … never start before the previous setup ends (a Start typed
                          // earlier, or saved before an earlier setup got longer, is moved to that end and its End is recalculated)
                          const timesFor = (rows, q, from) => {
                            let cur = new Date(from);
                            return rows.map((r, ri) => {
                              const typedRaw = r.startAt ? new Date(r.startAt) : null;
                              const typedOk = typedRaw && !Number.isNaN(typedRaw.getTime());
                              const pushed = ri > 0 && typedOk && typedRaw < cur;
                              const s = typedOk && !pushed ? typedRaw : new Date(cur);
                              const typedEnd = r.endAt && !pushed ? new Date(r.endAt) : null;
                              const e = typedEnd && !Number.isNaN(typedEnd.getTime()) && typedEnd > s
                                ? typedEnd
                                : new Date(s.getTime() + Math.round(execWith(q, r)) * 60000);
                              cur = e;
                              return { s, e };
                            });
                          };
                          const rowTimes = timesFor(setupRows, plan1Qty, edCur);
                          editorTimesRef.current = rowTimes; // saved with the rows on "Save Operation"
                          // Plans added in the form (Plan 2, 3 …): the same setups (copied), each plan with its own qty;
                          // it starts when the previous plan ends unless a Start is typed in its rows
                          const lotNos = editorLotNos(opEditor);
                          const lotList = opEditor.extra_lots || [];
                          const lotRowsOf = (lot, j) => lot.setups.map((s, i) => ({
                            key: `l${j}s${i}`,
                            label: `${base || 'Operation'} · Setup ${i + 1}`,
                            tag: String(i + 1),
                            cycle: s.cycle_time_min,
                            setup: s.setup_time_min,
                            onCycle: (v) => updatePlanLotSetup(j, i, { cycle_time_min: v }),
                            onSetup: (v) => updatePlanLotSetup(j, i, { setup_time_min: v }),
                            // the plan's Start (lot.start_at, older forms) counts as the Start of its first setup
                            startAt: s.start_at || (i === 0 ? lot.start_at || '' : ''),
                            onStart: (v) => updatePlanLotSetup(j, i, { start_at: v, end_at: '' }),
                            endAt: s.end_at || '',
                            onEnd: (v) => updatePlanLotSetup(j, i, { end_at: v }),
                            onRemove: null
                          }));
                          let lotCur = rowTimes.length ? new Date(rowTimes[rowTimes.length - 1].e) : new Date(edCur);
                          const lotRowsList = lotList.map((lot, j) => lotRowsOf(lot, j));
                          const lotTimes = lotRowsList.map((rows, j) => {
                            const t = timesFor(rows, lotQty(opEditor, j), lotCur);
                            if (t.length) lotCur = new Date(t[t.length - 1].e);
                            return t;
                          });
                          editorLotTimesRef.current = lotTimes; // saved with the plans on "Save Operation"
                          const dt2 = (d) => (
                            <span className="text-right leading-tight">
                              <span className="block text-xs text-slate-700">{fmtTime(d)}</span>
                              <span className="block text-[10px] text-slate-400">{fmtDate(d)}</span>
                            </span>
                          );
                          // The full setup table of one plan (the same for Plan 1 and every plan added in the form):
                          // Net Time, Setup, Execution Time, Start time and End time of each setup, then the total
                          // Sub-Contract: the operation is done outside, so the In-House setup table is not shown
                          // (the times above are still worked out and saved as before)
                          const hideSetups = isSubContract(opEditor.process_type);
                          const renderSetupTable = (rows, times, q) => {
                            if (hideSetups) return null;
                            const total = rows.reduce((t, r) => t + execWith(q, r), 0);
                            return (
                              <table className="w-full text-xs">
                                <thead className="bg-indigo-50/60 border-b border-indigo-50">
                                  <tr>
                                    <th className={`${th.replace(' w-px', '')} text-left pl-2`}>Setup ({rows.length})</th>
                                    <th className={`${th} text-right`}>Net Time<br />(min/unit)</th>
                                    <th className={`${th} text-right`}>Setup<br />(min)</th>
                                    <th className={`${th} text-right text-indigo-600`}>Exec. Time<br /><span className="font-normal text-slate-400">(qty {fmt(q)} × time)</span></th>
                                    {SHOW_START_END && <th className={`${th} text-left`}>Start time</th>}
                                    {SHOW_START_END && <th className={`${th} text-left`}>End time</th>}
                                    <th className={`${th} min-w-[2rem]`} />
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-50">
                                  {rows.map((r, ri) => (
                                    <tr key={r.key}>
                                      <td className={`${td} pl-2`}>
                                        <span className="flex items-center gap-1.5">
                                          <span className="shrink-0 w-6 h-5 flex items-center justify-center rounded bg-indigo-100 text-[10px] font-bold text-indigo-700">S{r.tag}</span>
                                          {/* full name, wraps onto two lines when the space is small */}
                                          <span className="text-[11px] font-medium leading-tight text-slate-700" title={r.label}>{r.label}</span>
                                        </span>
                                      </td>
                                      <td className={`${td} text-right`}>
                                        <input type="number" min="0" step="0.1" placeholder="0" value={r.cycle} onChange={(e) => r.onCycle(e.target.value)} className={numCls} />
                                      </td>
                                      <td className={`${td} text-right`}>
                                        <input type="number" min="0" step="0.1" placeholder="0" value={r.setup} onChange={(e) => r.onSetup(e.target.value)} className={numCls} />
                                      </td>
                                      <td className={`${td} text-right whitespace-nowrap text-xs font-semibold text-indigo-600`}>{fmt(execWith(q, r))} min</td>
                                      {/* Start time: date + 12-hour time (hour, minutes, AM/PM) */}
                                      {SHOW_START_END && <td className={`${td} whitespace-nowrap`}>
                                        <span className="inline-flex items-center rounded-md border border-blue-300 bg-blue-50 px-1 py-0.5" title="Start date and time">
                                          <PlanDateTime12 shiftFirst value={r.startAt || toLocalInput(times[ri].s)} onChange={r.onStart} />
                                        </span>
                                      </td>}
                                      {/* End time: Start + Execution Time by default, can be changed */}
                                      {SHOW_START_END && <td className={`${td} whitespace-nowrap`}>
                                        <span className="inline-flex items-center rounded-md border border-blue-300 bg-blue-50 px-1 py-0.5" title="End date and time">
                                          <PlanDateTime12 value={toLocalInput(times[ri].e)} onChange={r.onEnd} />
                                        </span>
                                        {r.endAt && (
                                          <button type="button" onClick={() => r.onEnd('')} className="ml-1.5 text-[10px] text-indigo-600 hover:underline" title="Back to Start + Execution Time">Auto</button>
                                        )}
                                      </td>}
                                      <td className={`${td} text-center`}>
                                        {r.onRemove && (
                                          <button type="button" onClick={r.onRemove} className="p-1.5 text-rose-500 hover:bg-rose-50 rounded" title="Remove this setup (from every plan)">
                                            <Trash2 className="w-3.5 h-3.5" />
                                          </button>
                                        )}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                                {rows.length > 0 && (
                                  <tfoot className="border-t border-indigo-50 bg-indigo-50/40">
                                    <tr>
                                      <td className={`${td} text-[11px] font-medium text-slate-600`} colSpan={3}>Total ({rows.length} setup{rows.length === 1 ? '' : 's'})</td>
                                      <td className={`${td} text-right whitespace-nowrap text-xs font-bold text-indigo-700`}>{fmt(total)} min</td>
                                      {SHOW_START_END && <td className={`${td} whitespace-nowrap text-xs font-semibold text-slate-700`}>{fmtDate(times[0].s)}, {fmtTime(times[0].s)}</td>}
                                      {SHOW_START_END && <td className={`${td} whitespace-nowrap text-xs font-bold text-indigo-800`}>{fmtDate(times[times.length - 1].e)}, {fmtTime(times[times.length - 1].e)}</td>}
                                      <td className={td} />
                                    </tr>
                                    <tr>
                                      <td className="px-2 pb-1.5 text-[11px] text-slate-600" colSpan={SHOW_START_END ? 7 : 5}>
                                        ℹ Starts <b>{fmtDate(times[0].s)}, {fmtTime(times[0].s)}</b> + {fmt(Math.round((times[times.length - 1].e - times[0].s) / 60000))} min = ends <b>{fmtDate(times[times.length - 1].e)}, {fmtTime(times[times.length - 1].e)}</b>
                                      </td>
                                    </tr>
                                  </tfoot>
                                )}
                              </table>
                            );
                          };
                          // "Plan N" bar above a plan's table (shown once the operation has more than one plan)
                          const showPlanBars = lotList.length > 0 || lotNos.first > 1;
                          return (
                            <div className="space-y-2">
                            <div className={hideSetups && !showPlanBars ? 'hidden' : 'rounded border border-indigo-100 bg-white'}>
                              {showPlanBars && (
                                <div className="flex flex-wrap items-center gap-3 px-2 py-1.5 bg-indigo-50 border-b border-indigo-100">
                                  <span className="px-1.5 py-0.5 rounded bg-indigo-600 text-white text-[10px] font-bold">Plan {lotNos.first}</span>
                                  <span className="text-[11px] text-slate-600">Planned Qty <b className="text-indigo-700">{fmt(plan1Qty)}</b> <span className="text-slate-400">(set above)</span></span>
                                </div>
                              )}
                              {renderSetupTable(setupRows, rowTimes, plan1Qty)}
                            </div>
                            {/* Plans added in the form: same operation and setups (copied, can be changed), own Planned Qty and Start / End */}
                            {lotList.map((lot, j) => {
                              const lq = lotQty(opEditor, j);
                              const cap = lotQtyCap(opEditor, j);
                              return (
                                <div key={`lot${j}`} className="rounded border border-sky-200 bg-white">
                                  <div className="flex flex-wrap items-center gap-3 px-2 py-1.5 bg-sky-50 border-b border-sky-100">
                                    <span className="px-1.5 py-0.5 rounded bg-sky-600 text-white text-[10px] font-bold">Plan {lotNos.others[j]}</span>
                                    <label className="flex items-center gap-1 text-[10px] text-slate-500">
                                      Planned Qty <span className={cap > 0 ? 'text-slate-400' : 'text-rose-500'}>(remaining {fmt(cap)})</span>
                                      <input type="number" min="1" max={cap} step="1" placeholder={fmt(cap)} value={lot.row_qty ?? ''}
                                        onChange={(e) => {
                                          const v = e.target.value;
                                          // a new qty puts the End times of this plan back to automatic
                                          updatePlanLot(j, {
                                            row_qty: v === '' ? '' : String(Math.min(cap, Math.max(0, parseFloat(v) || 0))),
                                            setups: lot.setups.map((s) => ({ ...s, end_at: '' }))
                                          });
                                        }}
                                        className="w-16 h-7 px-1 border border-slate-200 rounded text-xs bg-white text-right" />
                                    </label>
                                    <span className="text-[11px] text-slate-500">Process: <b className="text-slate-700">{opEditor.process_type || 'In-House'}</b></span>
                                    <span className="text-[11px] text-slate-500">For item: <b className="text-slate-700">{opEditor.source_item || '—'}</b></span>
                                    <button type="button" onClick={() => removePlanLot(j)} className="ml-auto p-1.5 text-rose-500 hover:bg-rose-50 rounded" title="Remove this plan">
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                  {renderSetupTable(lotRowsList[j], lotTimes[j] || [], lq)}
                                </div>
                              );
                            })}
                            </div>
                          );
                        })()}

                        {/* 3. Actions */}
                        <div className="flex items-center justify-between gap-2">
                          {/* setups are In-House only: hidden for a Sub-Contract operation */}
                          {!isSubContract(opEditor.process_type) && (
                          <button type="button" onClick={addSetupRow} disabled={!opEditor.operation_name?.trim()}
                            title={opEditor.operation_name?.trim() ? 'Add another setup of this operation' : 'Select the operation first'}
                            className="flex items-center gap-1 px-2.5 py-1.5 border border-dashed border-indigo-300 text-indigo-700 bg-white rounded text-xs hover:bg-indigo-50 disabled:opacity-40">
                            <Plus className="w-3.5 h-3.5" /> Add Setup
                          </button>
                          )}
                          {/* another plan of the same operation (own qty and start); only from the operation itself, not from a single setup */}
                          {isLotHead(opEditor) && (
                            <>
                              <button type="button" onClick={addPlanLot}
                                disabled={!opEditor.operation_name?.trim() || editorRemaining(opEditor) <= 0}
                                title={!opEditor.operation_name?.trim() ? 'Select the operation first'
                                  : editorRemaining(opEditor) <= 0 ? 'No qty remaining — enter a smaller Planned Qty first' : 'Plan the remaining qty separately (same setups, own qty and start)'}
                                className="flex items-center gap-1 px-2.5 py-1.5 border border-dashed border-sky-300 text-sky-700 bg-white rounded text-xs hover:bg-sky-50 disabled:opacity-40">
                                <Plus className="w-3.5 h-3.5" /> Add Plan
                              </button>
                              <span className="text-[11px] text-slate-500">
                                Remaining qty <b className={editorRemaining(opEditor) > 0 ? 'text-amber-600' : 'text-emerald-600'}>{editorRemaining(opEditor)}</b> / {planTargetQty()}
                              </span>
                            </>
                          )}
                          <div className="flex gap-2 ml-auto">
                            <button type="button" onClick={() => setOpEditor(null)} className="px-3 py-1.5 text-xs text-slate-500 hover:text-slate-700">Cancel</button>
                            <button type="button" onClick={saveOperation} disabled={savingOp} className="px-3 py-1.5 bg-indigo-600 text-white rounded text-xs hover:bg-indigo-700 disabled:opacity-50">
                              {savingOp ? 'Saving…' : 'Save Operation'}
                            </button>
                          </div>
                        </div>
                        </div>
                      </td>
                    </tr>
                  );
                  // operations can be edited / removed also after work orders exist, until the plan is dispatched / shipped
                  const canEdit = !selectedPlanConfig?.shipment_done;
                  // after dispatch / shipment the Action column stays only for "Create Additional Plan" (edit / remove locked)
                  const showActions = canEdit || (selectedPlanConfig?.operations || []).some((o) => o.plan_added);
                  // Operation numbers: 1, 2, 3 ... (a grouped operation counts once; its setups are S1, S2 ...; Shipment has none)
                  const opNoByIdx = (() => {
                    // numbered on the full list (a search keeps each operation's own number)
                    const byEntry = new Map();
                    let c = 0;
                    allOpRows.forEach((e, i) => {
                      // Plan 2, 3 … of an operation keep the operation's number
                      if (e.header) byEntry.set(e, e.lot && allOpRows.slice(0, i).some((p) => p.header && p.lot && p.base === e.base && p.first?.source_item === e.first?.source_item) ? c : ++c);
                      else if (!e.sub && String(e.op?.operation_name || '').trim().toLowerCase() !== 'shipment') byEntry.set(e, ++c);
                    });
                    const m = new Map();
                    opDisplayRows.forEach((e, i) => { if (byEntry.has(e)) m.set(i, byEntry.get(e)); });
                    return m;
                  })();
                  // Jobs scheduled in Production Scheduling for one operation row (read only): WO qty • planned • balance, Job 1, Job 2 …
                  const normTxt = (v) => String(v || '').trim().toLowerCase();
                  const SchedJobs = ({ op }) => {
                    const { workOrders, jobs } = planSchedJobs;
                    if (!workOrders.length) return null;
                    const item = normTxt(op.source_item || op.itemCode);
                    const wo = workOrders.find((w) => item && normTxt(w.itemCode) === item) || (workOrders.length === 1 ? workOrders[0] : null);
                    const name = normTxt(op.operation_name);
                    const mine = jobs.filter((j) => {
                      const jn = normTxt(j.operation);
                      return (jn === name || jn === `${name} · setup 1`) && (!wo || j.workOrderId === wo.id);
                    });
                    const planned = mine.reduce((t, j) => t + (Number(j.qty) || 0), 0);
                    const woQty = wo ? Number(wo.qty) || 0 : 0;
                    const stCls = { DONE: 'bg-emerald-100 text-emerald-700', RUNNING: 'bg-blue-100 text-blue-700', HOLD: 'bg-amber-100 text-amber-700' };
                    return (
                      <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px] leading-tight">
                        {wo && (
                          <span className="text-slate-500">
                            WO {woQty} • planned {planned} • balance <b className={planned >= woQty ? 'text-emerald-600' : 'text-amber-600'}>{Math.max(woQty - planned, 0)}</b>
                          </span>
                        )}
                        {mine.length === 0
                          ? <span className="text-slate-400">• not scheduled yet</span>
                          : mine.map((j, k) => (
                            <span key={j.id} className={`px-1.5 py-0.5 rounded ${stCls[j.status] || 'bg-slate-100 text-slate-600'}`}
                              title={`${j.operation} · ${j.status}${j.startAt ? ` · ${j.startAt}` : ''}`}>
                              Job {k + 1}: {j.qty} pcs{j.machine ? ` · ${j.machine}` : ''}{j.status && j.status !== 'PENDING' ? ` · ${j.status.toLowerCase()}` : ''}
                            </span>
                          ))}
                      </div>
                    );
                  };
                  // an operation with its setups sits inside one light-blue box (header = top, last setup = bottom)
                  const BLUE_BOX = 'bg-blue-50/70 [&>td]:border-blue-300 [&>td:first-child]:border-l-2 [&>td:last-child]:border-r-2';
                  const NoBadge =({ n }) => (n ? <span className="shrink-0 min-w-[1.5rem] h-6 px-1 flex items-center justify-center rounded-full bg-slate-100 text-[11px] font-semibold text-slate-600">{n}</span> : <div className="w-1.5 h-1.5 bg-indigo-400 " />);
                  // "+ Create Additional Plan": a new plan of the operation with its remaining qty (setups copied)
                  const PlanMoreButton = ({ op }) => {
                    const rem = opRemainingQty(op);
                    return (
                      <button type="button" onClick={() => startAdditionalPlan(op)} disabled={!!opEditor || rem <= 0}
                        title={rem <= 0 ? 'The full plan qty is already planned for this operation' : `Plan the remaining ${rem} qty as a new plan (same setups)`}
                        className="inline-flex items-center gap-1 whitespace-nowrap px-2 py-1 border border-dashed border-sky-300 text-sky-700 bg-white rounded text-[10px] hover:bg-sky-50 disabled:opacity-40">
                        <Plus className="w-3 h-3" /> Create Additional Plan{rem > 0 ? ` (${rem})` : ''}
                      </button>
                    );
                  };
                  // Sub-Contract operation: truck icon opens the Outward Challan of its job card (same screen as Job Card › truck icon).
                  // Disabled until the operation has a job card (Update Work Order / Work Order first).
                  // qty of one plan (Plan 1, Plan 2 …) of an operation — same as the "Qty" shown on its header
                  const groupQtyOf = (g) => Math.min(g.members.filter(isLotHead).reduce((t, m) => t + opQtyOf(m), 0) || opQtyOf(g.first), planQty);
                  const ChallanButton = ({ op, group, idx }) => {
                    const jc = jobCardOfOp(op);
                    // Plan 1, Plan 2 … share one job card: challans sent on it fill Plan 1 first, then Plan 2 …
                    // so each plan has its own truck icon for its own qty
                    let myQty = Math.min(opQtyOf(op), parseFloat(jc?.planned_qty) || opQtyOf(op));
                    let prevQty = 0;
                    if (group?.lot) {
                      myQty = groupQtyOf(group);
                      prevQty = opDisplayRows.slice(0, idx)
                        .filter((p) => p.header && p.lot && p.base === group.base && p.first?.source_item === group.first?.source_item)
                        .reduce((t, p) => t + groupQtyOf(p), 0);
                    }
                    const sent = parseFloat(jc?.dispatch_qty || 0);
                    const left = myQty - Math.min(Math.max(sent - prevQty, 0), myQty);
                    // hide only when this operation / plan qty is fully sent (partial → icon stays for the rest)
                    if (jc && left <= 0) return null;
                    // no job card yet but the plan has work orders → clicking adds it to the work order, then opens the challan
                    const canAddToWo = !jc && selectedPlanConfig?.wo_count > 0;
                    const tip = jc
                      ? `Create Outward Challan — ${jc.job_card_no || 'job card'}${jc.wo_number ? ` (${jc.wo_number})` : ''}`
                      : canAddToWo
                        ? 'Create Outward Challan — adds this operation to the work order first'
                        : 'No work order yet — create the Work Order first';
                    return (
                      <button type="button" onClick={() => (jc ? openOutwardChallan(jc, op, myQty, left) : canAddToWo && openChallanAfterWoUpdate(op, myQty, myQty))}
                        disabled={(!jc && !canAddToWo) || addingWoOps} title={tip}
                        className="inline-flex align-middle p-1 mr-1 text-amber-700 hover:bg-amber-50 rounded disabled:opacity-30 disabled:cursor-not-allowed">
                        <Truck className="w-4 h-4" />
                      </button>
                    );
                  };
                  const renderGroupHeader = (g, idx) => (
                    <tr key={`g${idx}`} className="bg-slate-100/80 border-t-2 border-slate-200">
                      <td className="py-2.5 px-3">
                        <div className="flex items-start gap-2.5">
                          <NoBadge n={opNoByIdx.get(idx)} />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-semibold text-slate-900">{g.base}</span>
                              {g.lot && <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-600 text-white font-semibold">Plan {g.lot}</span>}
                            </div>
                            <div className="text-xs text-slate-700 truncate" title={g.first.source_item || ''}>
                              {(() => {
                                const code = g.first.source_item || g.first.itemCode || 'Main Item';
                                const nm = selectedPlanConfig?.item_names?.[String(code).trim()];
                                return nm && nm !== code ? `${code} — ${nm}` : code;
                              })()}
                            </div>
                            {/* setups · this plan's qty; the remaining qty of the operation only when something is left */}
                            <div className="mt-0.5 text-[11px] text-slate-600">
                              {g.members.length} setup{g.members.length === 1 ? '' : 's'}
                              <span className="mx-1 text-slate-300">|</span>
                              Qty <b className="text-slate-900">{Math.min(g.members.filter(isLotHead).reduce((t, m) => t + opQtyOf(m), 0) || opQtyOf(g.first), planQty)}</b>
                              {!opDisplayRows.slice(0, idx).some((p) => p.header && p.base === g.base && p.first?.source_item === g.first?.source_item) && (() => {
                                const totalPlanned = Math.min(planQty - opRemainingQty(g.first), planQty);
                                const rem = Math.max(planQty - totalPlanned, 0);
                                const multi = opDisplayRows.some((p, k) => k !== idx && p.header && p.base === g.base && p.first?.source_item === g.first?.source_item);
                                if (!multi && rem <= 0) return null;
                                return (
                                  <>
                                    <span className="mx-1 text-slate-300">|</span>
                                    Planned <b className="text-slate-900">{totalPlanned} / {planQty}</b>
                                    {rem > 0 && <><span className="mx-1 text-slate-300">|</span><span className="text-amber-700 font-medium">Remaining {rem}</span></>}
                                  </>
                                );
                              })()}
                            </div>
                          </div>
                        </div>
                      </td>
                      {SHOW_WS_RATE && <td className="py-2.5 px-3" />}
                      <td className="py-2.5 px-3">
                        <span className={`px-2 py-0.5 rounded text-xs font-medium ${(g.first.process_type || g.first.operation_type || 'In-House') === 'Sub-Contract'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-indigo-100 text-indigo-800'
                          }`}>
                          {g.first.process_type || g.first.operation_type || 'In-House'}
                        </span>
                        {g.first.subcontractor_name && isSubContract(g.first.process_type || g.first.operation_type) && (
                          <div className="text-[11px] text-amber-800 mt-0.5 truncate max-w-[160px]" title={g.first.subcontractor_name}>{g.first.subcontractor_name}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3" />
                      <td className="py-2.5 px-3" />
                      {/* Sub-Contract (outsourced): no times — shown as "—" */}
                      {isSubContract(g.first.process_type || g.first.operation_type) ? (
                        <>
                          <td className="py-2.5 px-3 text-right text-slate-400" title="Outsourced — no time">—</td>
                          {dtCell(null)}
                          {dtCell(null)}
                        </>
                      ) : (
                        <>
                          <td className="py-2.5 px-3 text-right text-indigo-800 font-bold whitespace-nowrap" title="Total of all setups">
                            {Math.round(g.members.reduce((t, m) => t + execMinOf(m), 0))} min
                          </td>
                          {dtCell(timeline.get(g.members[0])?.s, 'font-semibold')}
                          {dtCell(timeline.get(g.members[g.members.length - 1])?.e, 'font-semibold')}
                        </>
                      )}
                      {SHOW_WS_RATE && <td className="py-2.5 px-3" />}
                      {showActions && (
                        <td className="py-2.5 px-3">
                          <div className="flex items-center justify-center gap-2">
                            {isSubContract(g.first?.process_type || g.first?.operation_type) && <ChallanButton op={g.first} group={g} idx={idx} />}
                            {/* main operation: edit it with all its setups in the full form (setups below stay inline editable) */}
                            {canEdit && g.first?.plan_added && (
                              <button type="button" onClick={() => startEditOperationGroup(g.members)} disabled={!!opEditor}
                                className="p-1 text-blue-700 hover:bg-blue-50 rounded disabled:opacity-40" title="Edit operation with all setups (full form)">
                                <Edit2 className="w-4 h-4" />
                              </button>
                            )}
                            {/* on the last plan of the operation, while qty is left: plan the remaining qty as a new plan */}
                            {g.first?.plan_added && opRemainingQty(g.first) > 0 && !opDisplayRows.slice(idx + 1).some((p) => p.header && p.base === g.base && p.first?.source_item === g.first?.source_item) && (
                              <PlanMoreButton op={g.first} />
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                  return (
                <>
                {/* Add Operation form: opens above the table */}
                {opEditor && (!opEditor.op_ref || opEditor.full_form) && (
                  <table id="cwo-op-editor" className="w-full text-left text-xs mb-3 rounded-lg border border-indigo-100"><tbody>{editorRow}</tbody></table>
                )}
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 z-10 border-y border-slate-200">
                    <tr className="text-[11px] uppercase tracking-wide text-slate-700">
                      <th className="py-2.5 px-3 font-semibold">Item / Operation</th>
                      {SHOW_WS_RATE && <th className="py-2.5 px-3 font-semibold">Workstation</th>}
                      <th className="py-2.5 px-3 font-semibold">Process Type</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Net Time (M/U)</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Setup (min)</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Execution Time</th>
                      {SHOW_START_END && <th className="py-2.5 px-3 font-semibold text-right">Start</th>}
                      {SHOW_START_END && <th className="py-2.5 px-3 font-semibold text-right">End</th>}
                      {SHOW_WS_RATE && <th className="py-2.5 px-3 font-semibold text-right">Rate/Hr</th>}
                      {showActions && <th className="py-2.5 px-3 font-semibold text-center">Action</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {opDisplayRows.length > 0 ? (
                      opDisplayRows.map((entry, idx) => entry.header ? renderGroupHeader(entry, idx) : ((op, sub, no) => (
                        String(op.operation_name || '').trim().toLowerCase() === 'shipment' && !sub ? (
                        // the last step (Shipment) is shown as a blue description box instead of an operation row
                        <tr key={idx}>
                          <td colSpan={colCount} className="px-2 py-3">
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-blue-300 bg-blue-50 px-3 py-2">
                              <span className="text-xs font-semibold text-blue-700">Shipment</span>
                              <span className="text-xs text-blue-600">Final step — goods are dispatched after the last operation.</span>
                              <span className="text-xs text-slate-500">{op.source_item || op.itemCode || 'Main Item'}</span>
                              <span className="ml-auto text-xs text-blue-700">
                                {timeline.get(op)?.s ? `${fmtTime(timeline.get(op).s)} · ${fmtDate(timeline.get(op).s)}` : ''}
                              </span>
                            </div>
                          </td>
                        </tr>
                        ) :
                        <React.Fragment key={idx}>
                        <tr className={`hover:bg-slate-50 transition-colors ${sub ? 'bg-white' : op.plan_edited ? 'bg-amber-50/40' : 'bg-white'}`}>
                          <td className={sub ? 'py-2 px-3' : 'py-3 px-3'}>
                            {sub ? (
                              // a setup under its operation: tree line + "S2  Setup 2" (its qty is the operation's qty, shown above)
                              <div className="flex items-center gap-2 pl-2">
                                <span className="w-4 text-center font-mono text-sm leading-none text-slate-400">{entry.last ? '└' : '├'}</span>
                                <span className="shrink-0 w-6 h-5 flex items-center justify-center rounded bg-indigo-100 text-[10px] font-bold text-indigo-800">S{no}</span>
                                <span className="text-slate-800">Setup {no}</span>
                              </div>
                            ) : null}
                            {sub && <div className="pl-[3.75rem]"><SchedJobs op={op} /></div>}
                            {sub ? null : (
                            <div className="flex items-center gap-2">
                              <NoBadge n={opNoByIdx.get(idx)} />
                              <div>
                                <span className="text-sm font-semibold text-slate-900">{op.operation_name}</span>
                                {op.plan_added && <span className="ml-2 text-[11px] text-slate-600" title="Planned qty">Qty <b className="text-slate-900">{opQtyOf(op)} / {planQty}</b></span>}
                                <div className="text-xs text-slate-700 font-normal flex items-center gap-1">
                                  {(() => {
                                    const itemCodeStr = (op.source_item || op.itemCode || '').toUpperCase();
                                    const itemType = (op.item_type || '').toUpperCase();
                                    const itemGroup = (op.item_group || '').toUpperCase();
                                    const isParentPartPlan = Boolean(selectedPlanConfig?.is_part_plan);

                                    let isPart = false;
                                    if (
                                      itemGroup === 'PART' ||
                                      itemType === 'PART' ||
                                      itemType === 'SA' ||
                                      itemType === 'SUB ASSEMBLY' ||
                                      itemType === 'SUB-ASSEMBLY' ||
                                      itemCodeStr.startsWith('PART-') ||
                                      isParentPartPlan
                                    ) {
                                      isPart = true;
                                    }

                                    const badgeColor = isPart ? 'text-rose-700 font-semibold' : 'text-indigo-700 font-semibold';
                                    const labelText = isPart ? 'PART' : 'ASSEMBLY';

                                    return (
                                      <span className={badgeColor}>
                                        {labelText}:
                                      </span>
                                    );
                                  })()}
                                  <span className="text-slate-700">
                                    {(() => {
                                      const code = op.source_item || op.itemCode || 'Main Item';
                                      const nm = selectedPlanConfig?.item_names?.[String(code).trim()];
                                      return nm && nm !== code ? `${code} — ${nm}` : code;
                                    })()}
                                  </span>
                                </div>
                                <SchedJobs op={op} />
                              </div>
                            </div>
                            )}
                          </td>
                          {SHOW_WS_RATE && <td className="py-2.5 px-3 text-slate-700">{op.workstation || 'Unassigned'}</td>}
                          <td className="py-2.5 px-3">
                            {/* a setup works under its operation's process type (shown on the operation row) */}
                            {sub ? null : (<>
                              <span className={`px-2 py-0.5 rounded text-xs font-medium ${(op.process_type || op.operation_type || 'In-House') === 'Sub-Contract'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-indigo-100 text-indigo-800'
                                }`}>
                                {op.process_type || op.operation_type || 'In-House'}
                              </span>
                              {op.subcontractor_name && isSubContract(op.process_type || op.operation_type) && (
                                <div className="text-[11px] text-amber-800 mt-0.5 truncate max-w-[160px]" title={op.subcontractor_name}>{op.subcontractor_name}</div>
                              )}
                            </>)}
                          </td>
                          {/* Sub-Contract (outsourced): no net / setup / execution time and no start / end — shown as "—" */}
                          {isSubContract(op.process_type || op.operation_type) ? (
                            <>
                              <td className="py-2.5 px-3 text-right text-slate-400" title="Outsourced — no time">—</td>
                              <td className="py-2.5 px-3 text-right text-slate-400" title="Outsourced — no time">—</td>
                              <td className="py-2.5 px-3 text-right text-slate-400" title="Outsourced — no time">—</td>
                              {dtCell(null)}
                              {dtCell(null)}
                            </>
                          ) : (
                            <>
                              <td className="py-2.5 px-3 text-right text-slate-800 whitespace-nowrap">{parseFloat(op.cycle_time_min) || Math.round(parseFloat(op.net_time || op.base_time || 0) * 60)} min</td>
                              <td className="py-2.5 px-3 text-right text-slate-800 whitespace-nowrap">{parseFloat(op.setup_time_min) || 0} min</td>
                              <td className="py-2.5 px-3 text-right text-indigo-700 font-semibold whitespace-nowrap">
                                {/* Execution time = (unit qty × net time) + (unit qty × setup time) — same as the Setups table in the editor */}
                                {Math.round(execMinOf(op))} min
                              </td>
                              {dtCell(timeline.get(op)?.s)}
                              {dtCell(timeline.get(op)?.e)}
                            </>
                          )}
                          {SHOW_WS_RATE && <td className="py-2.5 px-3 text-right text-slate-700">₹{op.hourly_rate || 0}</td>}
                          {showActions && (
                            <td className="py-2.5 px-3 text-center whitespace-nowrap">
                              {!sub && isSubContract(op.process_type || op.operation_type) && <ChallanButton op={op} />}
                              {!canEdit ? null : op.op_ref ? (
                                <div className="inline-flex items-center justify-center gap-1 align-middle">
                                  {op.plan_edited && <span className="text-[10px] px-1.5 rounded bg-amber-100 text-amber-800">Edited</span>}
                                  <button type="button" onClick={() => startEditOperation(op)} disabled={!!opEditor}
                                    className="p-1 text-blue-700 hover:bg-blue-50 rounded disabled:opacity-40" title="Edit for this plan">
                                    <Edit2 className="w-4 h-4" />
                                  </button>
                                  {(op.plan_added || op.plan_edited) && (
                                    <button type="button" onClick={() => removeOperationChange(op)} disabled={!!opEditor}
                                      className="p-1 text-rose-600 hover:bg-rose-50 rounded disabled:opacity-40"
                                      title={op.plan_added ? 'Remove added operation' : 'Undo change (back to BOM)'}>
                                      {op.plan_added ? <Trash2 className="w-4 h-4" /> : <RefreshCw className="w-4 h-4" />}
                                    </button>
                                  )}
                                </div>
                              ) : <span className="text-[10px] text-slate-400">—</span>}
                              {/* a single-setup operation, while qty is left: plan its remaining qty as a new plan */}
                              {!sub && op.plan_added && opRemainingQty(op) > 0 && (
                                <div className="mt-1"><PlanMoreButton op={op} /></div>
                              )}
                            </td>
                          )}
                        </tr>
                        {opEditor && opEditor.op_ref && !opEditor.full_form && opEditor.op_ref === op.op_ref && editorRow}
                        </React.Fragment>
                      ))(entry.op, entry.sub, entry.no))
                    ) : (
                      <tr>
                        <td colSpan={colCount} className="py-12 text-center text-slate-500 italic">
                          {opQ ? <>No operation or part matches “{opSearch}”</> : <>No operations added yet — use <b>Add Operation</b> to add them</>}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                </>
                  );
                })()}
                </>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-white z-10 border-b border-slate-100">
                    <tr>
                      <th className="py-3 px-2  text-slate-400  ">Component</th>
                      <th className="py-3 px-2  text-slate-400   text-right">Required</th>
                      <th className="py-3 px-2  text-slate-400   text-right">Available</th>
                      <th className="py-3 px-2  text-slate-400   text-center">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50 ">
                    {selectedPlanConfig?.materials?.length > 0 ? (
                      selectedPlanConfig.materials.map((mat, idx) => (
                        <tr key={idx} className="hover:bg-slate-50/50 transition-colors">
                          <td className="py-4 px-2">
                            <div className=" text-slate-700">{mat.item_code}</div>
                            <div className="text-xs text-slate-400   mt-0.5">{mat.material_name}</div>
                          </td>
                          <td className="py-4 px-2 text-right  text-slate-900">{mat.required_qty} <span className="text-slate-400 font-normal">{mat.uom}</span></td>
                          <td className="py-4 px-2 text-right  text-slate-500">0.00 <span className="text-slate-400 font-normal">{mat.uom}</span></td>
                          <td className="py-4 px-2 text-center">
                            <div className="w-4 h-4 bg-rose-50 text-rose-500  flex items-center justify-center mx-auto border border-rose-100">
                              <AlertCircle className="w-3 h-3" />
                            </div>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan="4" className="py-12 text-center text-slate-400 italic">No material allocations defined</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-between pt-6 border-t border-slate-100">
            <div className="flex items-center gap-2 px-3 py-1.5 bg-emerald-50 text-emerald-600  border border-emerald-100 shadow-sm">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span className="text-xs   ">All Stocks Verified</span>
            </div>

            <div className="flex items-center gap-3">
              <button
                onClick={() => setConfigModalOpen(false)}
                className="p-2 text-xs  text-slate-400 hover:text-slate-600 transition-colors  "
              >
                Discard
              </button>
              {/* operations added after the work orders were made: added to their own part's existing work order */}
              {selectedPlanConfig?.wo_count > 0 && pendingWoOps.length > 0 && (
                <button
                  onClick={() => addPendingOpsToWorkOrders()}
                  disabled={addingWoOps}
                  title={pendingWoOps.map((p) => `${p.itemCode} (${p.woNumber}): ${p.operations.join(', ')}`).join('\n')}
                  className="flex items-center gap-2 p-2 bg-indigo-600 text-white rounded hover:bg-indigo-700 transition-all text-xs shadow-sm shadow-indigo-100 disabled:opacity-50"
                >
                  <Settings className="w-4 h-4" />
                  {addingWoOps ? 'Processing...' : `Update Work Order (${pendingWoOps.reduce((t, p) => t + p.operations.length, 0)} new operation${pendingWoOps.reduce((t, p) => t + p.operations.length, 0) === 1 ? '' : 's'})`}
                </button>
              )}
              {(selectedPlanConfig?.wo_count === 0 || planPendingWoQty() > 0) && (
                <button
                  onClick={() => {
                    if (selectedPlanConfig?.wo_count > 0) {
                      // an additional plan made after the first work order: its own work order for the qty not in a work order yet
                      handleCreateWorkOrders(selectedPlanConfig.id, planPendingWoQty(), true);
                      return;
                    }
                    // first work order: the qty planned in Configure Work Order (nothing planned / full target = as before)
                    const planned = planPlannedTotal();
                    handleCreateWorkOrders(selectedPlanConfig.id, planned > 0 && planned < planTargetQty() ? planned : null);
                  }}
                  disabled={initiatingProduction || !selectedPlanConfig?.material_issued}
                  title={selectedPlanConfig?.material_issued ? undefined : 'No material has been issued for this plan yet'}
                  className="flex items-center gap-2 p-2 bg-indigo-600 text-white rounded hover:bg-indigo-700 transition-all text-xs  shadow-sm shadow-indigo-100 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {initiatingProduction ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white/20 border-t-white rounded animate-spin" />
                      Processing...
                    </>
                  ) : (
                    <>
                      <Settings className="w-4 h-4" />
                      Create Work Order{selectedPlanConfig?.wo_count > 0 ? ` (${planPendingWoQty()} qty)` : ''}
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
        </div>
      </div>
      )}

      {/* Bulk Production Plan Creation Review Modal */}
      {renderBulkModal()}

      {/* Bulk Material Request Review Modal */}
      {renderBulkMRModal()}

      {/* Outward Challan of a Sub-Contract operation's job card (Configure Work Order › truck icon) */}
      <OutwardChallanModal
        jobCard={challanJc}
        onClose={() => setChallanJc(null)}
        onSaved={() => setJobCardsReload((n) => n + 1)}
      />
    </div>
  );
};

export default ProductionPlan;

