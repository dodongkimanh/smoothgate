import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import {
  getSelectedAdAccounts,
  getAdAccountBilling,
  updateAdAccountBilling,
  getMetaCampaigns,
  getMetaAdSets,
  getMetaAdsPerformance,
  getMetaAdsDebug,
  getCampaignPerformance,
  getCampaignFunnel,
  updateMetaBudget,
  getBudgetSchedules,
  saveBudgetSchedule,
  getOrdersByAd,
  updateOrderReview,
  getAdNotes,
  getAdNoteCounts,
  addAdNote,
  getAdSavedViews,
  createAdSavedView,
  deleteAdSavedView,
  getMetaAdDaily,
} from '../services/api'
import toast from 'react-hot-toast'
import { MetaToggle, DeliveryStatus } from '../components/MetaAdControls'
import { useAuthStore, isStaffUser } from '../store/authStore'
import { AlertCircle, ArrowDown, ArrowUp, ArrowUpDown, ArrowLeft, BarChart3, Bookmark, Bug, ChevronDown, ChevronRight, Clock, DollarSign, Eye, Layers3, LineChart as LineChartIcon, Megaphone, Network, Palette, Phone, RefreshCw, Search, ShoppingCart, StickyNote, Trash2, TrendingUp, Users, X } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Tooltip,
  Legend,
  Filler,
} from 'chart.js'
import { Line } from 'react-chartjs-2'

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Legend, Filler)

const TABS = [
  { id: 'accounts', label: 'Tài khoản quảng cáo' },
  { id: 'campaigns', label: 'Chiến dịch' },
  { id: 'adsets', label: 'Nhóm quảng cáo' },
  { id: 'ads', label: 'Quảng cáo' },
]

function dateKey(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const CAMPAIGN_PAGE_SIZE = 50
const ADS_PAGE_SIZE = 50
// Light fills for "group by ad set" view; one per ad set, cycling.
const ADSET_GROUP_COLORS = [
  { row: 'bg-sky-50', head: 'bg-sky-100 text-sky-900', bar: 'border-l-sky-400' },
  { row: 'bg-amber-50', head: 'bg-amber-100 text-amber-900', bar: 'border-l-amber-400' },
  { row: 'bg-violet-50', head: 'bg-violet-100 text-violet-900', bar: 'border-l-violet-400' },
  { row: 'bg-pink-50', head: 'bg-pink-100 text-pink-900', bar: 'border-l-pink-400' },
  { row: 'bg-emerald-50', head: 'bg-emerald-100 text-emerald-900', bar: 'border-l-emerald-400' },
  { row: 'bg-orange-50', head: 'bg-orange-100 text-orange-900', bar: 'border-l-orange-400' },
  { row: 'bg-teal-50', head: 'bg-teal-100 text-teal-900', bar: 'border-l-teal-400' },
  { row: 'bg-indigo-50', head: 'bg-indigo-100 text-indigo-900', bar: 'border-l-indigo-400' },
]
const ADS_GROUP_STORAGE_KEY = 'smitgate-ads-group-by-adset'
const ADSET_PAGE_SIZE = 50

const DATE_PRESETS = [
  { id: 'LIFETIME', label: 'Tối đa' },
  { id: 'TODAY', label: 'Hôm nay' },
  { id: 'YESTERDAY', label: 'Hôm qua' },
  { id: 'LAST_3_DAYS', label: '3 ngày qua' },
  { id: 'LAST_7_DAYS', label: '7 ngày qua' },
  { id: 'LAST_30_DAYS', label: '30 ngày qua' },
  { id: 'THIS_WEEK', label: 'Tuần này' },
  { id: 'LAST_WEEK', label: 'Tuần trước' },
  { id: 'THIS_MONTH', label: 'Tháng này' },
  { id: 'LAST_MONTH', label: 'Tháng trước' },
]

function toDateKeySafe(date) {
  const d = new Date(date)
  if (Number.isNaN(d.getTime())) return dateKey(new Date())
  return dateKey(d)
}

function getPresetRange(presetId) {
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())

  const startOfWeek = new Date(today)
  const day = startOfWeek.getDay() === 0 ? 7 : startOfWeek.getDay()
  startOfWeek.setDate(startOfWeek.getDate() - day + 1)

  const startOfLastWeek = new Date(startOfWeek)
  startOfLastWeek.setDate(startOfLastWeek.getDate() - 7)
  const endOfLastWeek = new Date(startOfWeek)
  endOfLastWeek.setDate(endOfLastWeek.getDate() - 1)

  const startOfMonth = new Date(today.getFullYear(), today.getMonth(), 1)
  const startOfLastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1)
  const endOfLastMonth = new Date(today.getFullYear(), today.getMonth(), 0)

  switch (presetId) {
    case 'LIFETIME': {
      const lifetime = new Date(today)
      lifetime.setMonth(lifetime.getMonth() - 24)
      return { from: toDateKeySafe(lifetime), to: toDateKeySafe(today) }
    }
    case 'TODAY':
      return { from: toDateKeySafe(today), to: toDateKeySafe(today) }
    case 'YESTERDAY': {
      const y = new Date(today)
      y.setDate(y.getDate() - 1)
      return { from: toDateKeySafe(y), to: toDateKeySafe(y) }
    }
    case 'LAST_3_DAYS': {
      const from = new Date(today)
      from.setDate(from.getDate() - 2)
      return { from: toDateKeySafe(from), to: toDateKeySafe(today) }
    }
    case 'LAST_7_DAYS': {
      const from = new Date(today)
      from.setDate(from.getDate() - 6)
      return { from: toDateKeySafe(from), to: toDateKeySafe(today) }
    }
    case 'LAST_30_DAYS': {
      const from = new Date(today)
      from.setDate(from.getDate() - 29)
      return { from: toDateKeySafe(from), to: toDateKeySafe(today) }
    }
    case 'THIS_WEEK':
      return { from: toDateKeySafe(startOfWeek), to: toDateKeySafe(today) }
    case 'LAST_WEEK':
      return { from: toDateKeySafe(startOfLastWeek), to: toDateKeySafe(endOfLastWeek) }
    case 'THIS_MONTH':
      return { from: toDateKeySafe(startOfMonth), to: toDateKeySafe(today) }
    case 'LAST_MONTH':
      return { from: toDateKeySafe(startOfLastMonth), to: toDateKeySafe(endOfLastMonth) }
    default:
      return { from: toDateKeySafe(today), to: toDateKeySafe(today) }
  }
}

function getDataSourceId(account) {
  return account?.dataSourceId || account?.id || null
}

function getExternalAccountId(account) {
  return account?.externalAccountId || account?.accountId || null
}

function buildUniqueKey(adAccountId, id) {
  return `${adAccountId || 'unknown'}:${id || 'unknown'}`
}

// An ad set reporting status ACTIVE is not really delivering if every ad inside it is off.
function isAdSetEffectivelyActive(adSet, adsPerformance) {
  if ((adSet.status || '').toUpperCase() !== 'ACTIVE') return false
  const childrenAds = (adsPerformance || []).filter(ad => ad.adSetId === adSet.id)
  if (childrenAds.length === 0) return true
  return childrenAds.some(ad => (ad.delivery || ad.status || ad.effective_status || '').toUpperCase() === 'ACTIVE')
}

function useSort(defaultField = null, defaultDir = null) {
  const [sortField, setSortField] = useState(defaultField)
  const [sortDir, setSortDir] = useState(defaultDir) // 'asc' | 'desc' | null
  const toggle = (field) => {
    if (sortField === field) {
      if (sortDir === 'desc') setSortDir('asc')
      else if (sortDir === 'asc') { setSortField(null); setSortDir(null) }
      else setSortDir('desc')
    } else {
      setSortField(field)
      setSortDir('desc')
    }
  }
  return { sortField, sortDir, toggle }
}

function sortRows(rows, sortField, sortDir, valueExtractor) {
  if (!sortField || !sortDir) return rows
  const sorted = [...rows].sort((a, b) => {
    const va = valueExtractor(a, sortField)
    const vb = valueExtractor(b, sortField)
    if (va == null && vb == null) return 0
    if (va == null) return 1
    if (vb == null) return -1
    if (typeof va === 'string') return va.localeCompare(vb, 'vi')
    return va - vb
  })
  return sortDir === 'desc' ? sorted.reverse() : sorted
}

function SortIcon({ field, sortField, sortDir }) {
  if (sortField !== field) return <ArrowUpDown size={14} strokeWidth={2.5} className="text-slate-500 ml-1 inline-block" />
  if (sortDir === 'desc') return <ArrowDown size={14} strokeWidth={3} className="text-blue-600 ml-1 inline-block" />
  return <ArrowUp size={14} strokeWidth={3} className="text-blue-600 ml-1 inline-block" />
}

const MIN_COLUMN_WIDTH = 70
const RESIZE_EDGE_ZONE = 60
const RESIZE_EDGE_SPEED = 18

function findScrollParent(el) {
  let node = el instanceof Element ? el.parentElement : null
  while (node && node !== document.body) {
    const style = window.getComputedStyle(node)
    // Match on the overflow-x-auto container itself, not on whether it's
    // ALREADY overflowing — at the start of a resize drag the table often
    // still fits exactly, so scrollWidth === clientWidth and a stricter
    // check here would silently disable auto-scroll for the entire drag.
    if (style.overflowX === 'auto' || style.overflowX === 'scroll') return node
    node = node.parentElement
  }
  return null
}

function useResizableColumns(storageKey, fields) {
  const defaults = useMemo(() => Object.fromEntries(fields.map((f) => [f.field, f.defaultWidth])), [fields])

  const [widths, setWidths] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || '{}')
      return { ...defaults, ...saved }
    } catch {
      return defaults
    }
  })

  const dragRef = useRef(null)
  const rafRef = useRef(null)

  useEffect(() => {
    const recomputeWidth = () => {
      const drag = dragRef.current
      if (!drag) return
      const next = Math.max(
        MIN_COLUMN_WIDTH,
        drag.startWidth + (drag.lastClientX - drag.startX) + drag.scrollAccum
      )
      setWidths((prev) => (prev[drag.field] === next ? prev : { ...prev, [drag.field]: next }))
    }

    // Driven once per animation frame rather than on every raw mousemove —
    // a 50-row table re-renders on each width change, so recomputing
    // synchronously per event (which can fire 100+/sec) made the drag feel
    // like it stalled whenever a row's content made that re-render heavier
    // (e.g. a long, previously-unclipped ad name). Also auto-scrolls the
    // table container while the cursor sits near its edge, so a column can
    // keep growing past the visible viewport instead of feeling capped.
    const frameTick = () => {
      const drag = dragRef.current
      if (!drag) {
        rafRef.current = null
        return
      }
      if (drag.scrollParent) {
        let delta = 0
        if (drag.lastClientX > window.innerWidth - RESIZE_EDGE_ZONE) delta = RESIZE_EDGE_SPEED
        else if (drag.lastClientX < RESIZE_EDGE_ZONE) delta = -RESIZE_EDGE_SPEED
        if (delta !== 0) {
          const el = drag.scrollParent
          const maxScroll = el.scrollWidth - el.clientWidth
          const nextScroll = Math.min(maxScroll, Math.max(0, el.scrollLeft + delta))
          drag.scrollAccum += nextScroll - el.scrollLeft
          el.scrollLeft = nextScroll
        }
      }
      recomputeWidth()
      rafRef.current = requestAnimationFrame(frameTick)
    }

    const onMouseMove = (e) => {
      const drag = dragRef.current
      if (!drag) return
      drag.lastClientX = e.clientX
      if (!rafRef.current) rafRef.current = requestAnimationFrame(frameTick)
    }
    const onMouseUp = () => {
      if (!dragRef.current) return
      dragRef.current = null
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      setWidths((prev) => {
        localStorage.setItem(storageKey, JSON.stringify(prev))
        return prev
      })
    }
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
    return () => {
      document.removeEventListener('mousemove', onMouseMove)
      document.removeEventListener('mouseup', onMouseUp)
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
    }
  }, [storageKey])

  const startResize = useCallback((field) => (e) => {
    e.preventDefault()
    e.stopPropagation()
    dragRef.current = {
      field,
      startX: e.clientX,
      lastClientX: e.clientX,
      startWidth: widths[field] || defaults[field] || 140,
      scrollParent: findScrollParent(e.currentTarget),
      scrollAccum: 0,
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }, [widths, defaults])

  return { widths, startResize }
}

function ColumnResizeHandle({ onMouseDown }) {
  return (
    <div
      onMouseDown={onMouseDown}
      onClick={(e) => e.stopPropagation()}
      className="absolute top-0 right-0 h-full w-3 cursor-col-resize select-none z-10 hover:bg-blue-400/40 active:bg-blue-500/60"
    />
  )
}

function SortableTh({ field, label, sortField, sortDir, onToggle, align = 'right', className = '', width, onResizeStart }) {
  const isActive = sortField === field
  return (
    <th
      style={width ? { width, minWidth: width, maxWidth: width } : undefined}
      className={`group relative px-4 py-2.5 font-semibold border-b border-slate-200 text-xs uppercase tracking-wide cursor-pointer select-none transition-colors overflow-hidden ${isActive ? 'bg-blue-50/80 text-blue-700' : 'hover:bg-slate-200/50'} ${align === 'left' ? 'text-left' : 'text-right'} ${className}`}
      onClick={() => onToggle(field)}
    >
      <span className="inline-flex items-center gap-0.5 whitespace-nowrap">
        {label}
        <SortIcon field={field} sortField={sortField} sortDir={sortDir} />
      </span>
      {onResizeStart && <ColumnResizeHandle onMouseDown={onResizeStart(field)} />}
    </th>
  )
}

export default function Campaigns() {
  const isStaff = isStaffUser(useAuthStore((s) => s.user))
  const navigate = useNavigate()
  const [activeTab, setActiveTab] = useState('accounts')
  const [search, setSearch] = useState('')
  const [selectedAccountIds, setSelectedAccountIds] = useState([])
  const [selectedCampaign, setSelectedCampaign] = useState(null)
  const [selectedCampaignIds, setSelectedCampaignIds] = useState([])
  const [selectedAdSet, setSelectedAdSet] = useState(null)
  const [campaignPage, setCampaignPage] = useState(1)
  const [adsPage, setAdsPage] = useState(1)
  const [adsGroupByAdSet, setAdsGroupByAdSet] = useState(() => {
    try { return localStorage.getItem(ADS_GROUP_STORAGE_KEY) === '1' } catch { return false }
  })
  const changeAdsGroupByAdSet = (on) => {
    setAdsGroupByAdSet(on)
    setAdsPage(1)
    try { localStorage.setItem(ADS_GROUP_STORAGE_KEY, on ? '1' : '0') } catch { /* ignore */ }
  }
  const [campaignStatusFilter, setCampaignStatusFilter] = useState('ALL')
  const [adSetStatusFilter, setAdSetStatusFilter] = useState('ALL')
  const [openFilter, setOpenFilter] = useState(null)
  const [selectedAdSetIds, setSelectedAdSetIds] = useState([])
  const [filterSearch, setFilterSearch] = useState({ accounts: '', campaigns: '', adsets: '' })
  const defaultToday = dateKey(new Date())
  const campaignSort = useSort()
  const adsSort = useSort()
  const [fromDate, setFromDate] = useState(defaultToday)
  const [toDate, setToDate] = useState(defaultToday)
  const [activePreset, setActivePreset] = useState('TODAY')
  const hasInitializedAccounts = useRef(false)
  const queryClient = useQueryClient()
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [highlightedAdRowKeys, setHighlightedAdRowKeys] = useState([])
  const [activeAdView, setActiveAdView] = useState(null)
  const toggleHighlightedAdRow = useCallback((key) => {
    setHighlightedAdRowKeys(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key])
  }, [])

  const handleRefreshData = useCallback(async () => {
    setIsRefreshing(true)
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['meta-selected-accounts'] }),
        queryClient.invalidateQueries({ queryKey: ['meta-campaign-hierarchy-multi'] }),
        queryClient.invalidateQueries({ queryKey: ['meta-adset-hierarchy-multi'] }),
        queryClient.invalidateQueries({ queryKey: ['campaign-performance-bridge'] }),
        queryClient.invalidateQueries({ queryKey: ['meta-ads-performance-multi'] }),
        queryClient.invalidateQueries({ queryKey: ['campaign-funnel-inline'] }),
      ])
    } finally {
      setIsRefreshing(false)
    }
  }, [queryClient])

  const { data: accounts = [], isLoading: accountsLoading } = useQuery({
    queryKey: ['meta-selected-accounts'],
    queryFn: () => getSelectedAdAccounts().then((r) => r.data?.data || []),
    retry: 1,
  })

  const { data: accountBilling = {} } = useQuery({
    queryKey: ['meta-account-billing'],
    queryFn: () => getAdAccountBilling().then((r) => r.data?.data || {}),
    enabled: activeTab === 'accounts' && accounts.length > 0,
    staleTime: 5 * 60 * 1000,
    retry: 1,
  })

  useEffect(() => {
    if (accounts.length > 0 && !hasInitializedAccounts.current) {
      setSelectedAccountIds(accounts.map((a) => a.id))
      hasInitializedAccounts.current = true
    }
  }, [accounts])

  const selectedAccounts = useMemo(() => {
    return accounts.filter((a) => selectedAccountIds.includes(a.id))
  }, [accounts, selectedAccountIds])

  const activeAccounts = selectedAccounts

  const {
    data: campaigns = [],
    isLoading: campaignsLoading,
    error: campaignsError,
  } = useQuery({
    queryKey: [
      'meta-campaign-hierarchy-multi',
      activeAccounts.map((a) => `${getDataSourceId(a)}:${getExternalAccountId(a)}`).join('|'),
    ],
    queryFn: async () => {
      const batches = await Promise.all(
        activeAccounts.map(async (account) => {
          const dataSourceId = getDataSourceId(account)
          const externalAccountId = getExternalAccountId(account)
          if (!dataSourceId || !externalAccountId) return []
          const data = await getMetaCampaigns(dataSourceId, externalAccountId).then((r) => r.data?.data || [])
          return data.map((item) => ({
            ...item,
            adAccountId: externalAccountId,
            adAccountName: account.name || externalAccountId,
            dataSourceId,
            _rowKey: buildUniqueKey(externalAccountId, item.id),
          }))
        })
      )
      return batches.flat()
    },
    enabled: activeAccounts.length > 0,
    retry: 1,
  })

  const {
    data: adSets = [],
    isLoading: adSetsLoading,
    error: adSetsError,
  } = useQuery({
    queryKey: [
      'meta-adset-hierarchy-multi',
      activeAccounts.map((a) => `${getDataSourceId(a)}:${getExternalAccountId(a)}`).join('|'),
      selectedCampaign?.id || '',
    ],
    queryFn: async () => {
      const batches = await Promise.all(
        activeAccounts.map(async (account) => {
          const dataSourceId = getDataSourceId(account)
          const externalAccountId = getExternalAccountId(account)
          if (!dataSourceId || !externalAccountId) return []
          const data = await getMetaAdSets(dataSourceId, externalAccountId, selectedCampaign?.id).then((r) => r.data?.data || [])
          return data.map((item) => ({
            ...item,
            adAccountId: externalAccountId,
            adAccountName: account.name || externalAccountId,
            dataSourceId,
            _rowKey: buildUniqueKey(externalAccountId, item.id),
          }))
        })
      )
      return batches.flat()
    },
    enabled: activeAccounts.length > 0,
    retry: 1,
  })

  const { data: reportCampaigns = [] } = useQuery({
    queryKey: ['campaign-performance-bridge', fromDate, toDate],
    queryFn: () => getCampaignPerformance(fromDate, toDate, 'META').then((r) => r.data?.data || []),
    enabled: activeAccounts.length > 0,
    retry: 1,
  })

  const reportCampaignMap = useMemo(() => {
    const map = new Map()
    reportCampaigns.forEach((item) => {
      map.set(String(item.campaignExternalId || ''), item)
    })
    return map
  }, [reportCampaigns])

  const selectedReportCampaign = useMemo(() => {
    if (!selectedCampaign) return null
    const byExternalId = reportCampaignMap.get(String(selectedCampaign.id || ''))
    if (byExternalId) return byExternalId
    return reportCampaigns.find((item) => (item.campaignName || '').trim() === (selectedCampaign.name || '').trim()) || null
  }, [reportCampaignMap, reportCampaigns, selectedCampaign])

  const {
    data: campaignFunnel,
    isLoading: campaignFunnelLoading,
    error: campaignFunnelError,
  } = useQuery({
    queryKey: ['campaign-funnel-inline', selectedReportCampaign?.campaignId || null, fromDate, toDate],
    queryFn: () => getCampaignFunnel(selectedReportCampaign.campaignId, fromDate, toDate, 0).then((r) => r.data?.data || null),
    enabled: Boolean(selectedReportCampaign?.campaignId),
    retry: 1,
  })

  const {
    data: adsPerformance = [],
    isLoading: adsPerfLoading,
    error: adsPerfError,
  } = useQuery({
    queryKey: [
      'meta-ads-performance-multi',
      activeAccounts.map((a) => `${getDataSourceId(a)}:${getExternalAccountId(a)}`).join('|'),
      selectedCampaign?.id || '',
      selectedAdSet?.id || '',
      fromDate,
      toDate,
    ],
    queryFn: async () => {
      const batches = await Promise.all(
        activeAccounts.map(async (account) => {
          const dataSourceId = getDataSourceId(account)
          const adAccountId = getExternalAccountId(account)
          if (!dataSourceId || !adAccountId) return []
          const data = await getMetaAdsPerformance({
            dataSourceId,
            adAccountId,
            campaignId: selectedCampaign?.id,
            adSetId: selectedAdSet?.id,
            from: fromDate,
            to: toDate,
          }).then((r) => r.data?.data || [])
          return data.map((item) => ({
            ...item,
            adAccountId,
            adAccountName: item.adAccountName || account.name || adAccountId,
            _rowKey: buildUniqueKey(adAccountId, item.adId),
          }))
        })
      )
      return batches.flat()
    },
    enabled: activeAccounts.length > 0,
    retry: 1,
  })

  const breadcrumb = useMemo(() => {
    const nodes = []
    if (activeAccounts.length > 0) nodes.push(`${activeAccounts.length} tài khoản quảng cáo`)
    if (selectedCampaign) nodes.push(selectedCampaign.name || selectedCampaign.id)
    if (selectedAdSet) nodes.push(selectedAdSet.name || selectedAdSet.id)
    return nodes
  }, [activeAccounts.length, selectedCampaign, selectedAdSet])

  const filteredAccounts = accounts.filter((item) => {
    const txt = `${item.name || ''} ${item.externalAccountId || ''}`.toLowerCase()
    return txt.includes(search.toLowerCase())
  })

  const filteredCampaigns = campaigns.filter((item) => {
    const txt = `${item.name || ''} ${item.id || ''} ${item.adAccountName || ''}`.toLowerCase()
    const matchSearch = txt.includes(search.toLowerCase())
    const matchStatus = campaignStatusFilter === 'ALL' || (item.status || item.effective_status || '').toUpperCase() === campaignStatusFilter
    return matchSearch && matchStatus
  })

  const campaignStatusCounts = useMemo(() => {
    const counts = {}
    campaigns.forEach((c) => {
      const s = (c.status || c.effective_status || 'UNKNOWN').toUpperCase()
      counts[s] = (counts[s] || 0) + 1
    })
    return counts
  }, [campaigns])

  const adSetStatusCounts = useMemo(() => {
    const counts = {}
    adSets.forEach((as) => {
      const s = (as.status || 'UNKNOWN').toUpperCase()
      if (s === 'ACTIVE' && !isAdSetEffectivelyActive(as, adsPerformance)) return
      counts[s] = (counts[s] || 0) + 1
    })
    return counts
  }, [adSets, adsPerformance])

  useEffect(() => {
    setCampaignPage(1)
  }, [search, selectedAccountIds.join('|'), campaignStatusFilter])

  // Sort campaigns before pagination
  const sortedCampaigns = useMemo(() => {
    return sortRows(filteredCampaigns, campaignSort.sortField, campaignSort.sortDir, (row, field) => {
      const report = reportCampaignMap.get(String(row.id || ''))
      switch (field) {
        case 'name': return (row.name || '').toLowerCase()
        case 'adAccountName': return (row.adAccountName || '').toLowerCase()
        case 'status': return (row.status || '').toLowerCase()
        case 'newContacts': return Number(report?.newContacts || 0)
        case 'messageContacts': return Number(report?.messageContacts || 0)
        case 'validOrders': return Number(report?.validOrders || 0)
        case 'totalRevenue': return Number(report?.totalRevenue || 0)
        case 'totalSpend': return Number(report?.totalSpend || 0)
        case 'costPerOrder': { const vo = Number(report?.validOrders || 0); return vo > 0 ? Number(report?.totalSpend || 0) / vo : 0 }
        case 'profitAfterAds': return Number(report?.totalOrderProfit || 0) - Number(report?.totalSpend || 0)
        default: return 0
      }
    })
  }, [filteredCampaigns, campaignSort.sortField, campaignSort.sortDir, reportCampaignMap])

  const campaignTotalPages = Math.max(1, Math.ceil(sortedCampaigns.length / CAMPAIGN_PAGE_SIZE))
  const campaignPageSafe = Math.min(campaignPage, campaignTotalPages)
  const campaignPageStart = (campaignPageSafe - 1) * CAMPAIGN_PAGE_SIZE
  const pagedCampaigns = sortedCampaigns.slice(campaignPageStart, campaignPageStart + CAMPAIGN_PAGE_SIZE)

  const filteredAdSets = adSets.filter((item) => {
    const txt = `${item.name || ''} ${item.id || ''} ${item.campaignName || ''}`.toLowerCase()
    const matchSearch = txt.includes(search.toLowerCase())
    if (!matchSearch) return false
    if (selectedCampaignIds.length > 0) {
      const campaignKey = buildUniqueKey(item.adAccountId, item.campaignId)
      if (!selectedCampaignIds.includes(campaignKey)) return false
    }
    const matchStatus = adSetStatusFilter === 'ALL' || (item.status || '').toUpperCase() === adSetStatusFilter
    if (!matchStatus) return false
    if (adSetStatusFilter === 'ACTIVE' && !isAdSetEffectivelyActive(item, adsPerformance)) return false
    return true
  })

  const filteredAdsPerformance = adsPerformance.filter((item) => {
    const txt = `${item.adName || ''} ${item.adId || ''} ${item.campaignName || ''} ${item.adSetName || ''} ${item.adAccountName || ''}`.toLowerCase()
    const matchSearch = txt.includes(search.toLowerCase())
    if (!matchSearch) return false
    if (selectedCampaignIds.length > 0) {
      const campaignKey = buildUniqueKey(item.adAccountId, item.campaignId)
      if (!selectedCampaignIds.includes(campaignKey)) return false
    }
    return true
  })

  const campaignTotals = useMemo(() => {
    const campaignsToSum = selectedCampaignIds.length > 0
      ? filteredCampaigns.filter((c) => selectedCampaignIds.includes(c._rowKey || c.id))
      : filteredCampaigns
    return campaignsToSum.reduce((acc, row) => {
      const report = reportCampaignMap.get(String(row.id || ''))
      const spend = Number(report?.totalSpend || 0)
      const revenue = Number(report?.totalRevenue || 0)
      const orderProfit = Number(report?.totalOrderProfit || 0)
      acc.totalSpend += spend
      acc.totalRevenue += revenue
      acc.totalProfitAfterAds += orderProfit - spend
      return acc
    }, { totalSpend: 0, totalRevenue: 0, totalProfitAfterAds: 0 })
  }, [filteredCampaigns, reportCampaignMap, selectedCampaignIds])

  const formatCurrency = (value) => new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
    maximumFractionDigits: 0,
  }).format(Number(value || 0))

  const totalEntities = {
    accounts: filteredAccounts.length,
    campaigns: filteredCampaigns.length,
    adsets: filteredAdSets.length,
    ads: filteredAdsPerformance.length,
  }

  const applyPreset = (presetId) => {
    const range = getPresetRange(presetId)
    setFromDate(range.from)
    setToDate(range.to)
    setActivePreset(presetId)
  }

  const toggleAccount = (id) => {
    setSelectedAccountIds((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])
  }

  const selectAllAccounts = () => {
    setSelectedAccountIds(accounts.map((a) => a.id))
  }

  const clearAccountSelection = () => {
    setSelectedAccountIds([])
  }

  const toggleCampaign = (id) => {
    setSelectedCampaignIds((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])
  }

  const selectAllCampaigns = () => {
    setSelectedCampaignIds(filteredCampaigns.map((c) => c._rowKey || c.id))
  }

  const spentCampaignKeys = useMemo(() => filteredCampaigns
    .filter((c) => Number(reportCampaignMap.get(String(c.id || ''))?.totalSpend || 0) > 0)
    .map((c) => c._rowKey || c.id), [filteredCampaigns, reportCampaignMap])

  const selectSpentCampaigns = () => {
    setSelectedCampaignIds(spentCampaignKeys)
  }

  const clearCampaignSelection = () => {
    setSelectedCampaignIds([])
  }

  const toggleAdSet = (id) => {
    setSelectedAdSetIds((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])
  }

  const effectiveAdsForDisplay = useMemo(() => {
    let ads = filteredAdsPerformance
    if (selectedAdSetIds.length > 0) {
      ads = ads.filter(ad => {
        const adSetKey = buildUniqueKey(ad.adAccountId, ad.adSetId)
        return selectedAdSetIds.includes(adSetKey)
      })
    }
    if (activeAdView) {
      ads = ads.filter(ad => activeAdView.adKeys.includes(ad._rowKey))
    }
    return ads
  }, [filteredAdsPerformance, selectedAdSetIds, activeAdView])

  const effectiveAdsTotals = useMemo(() => {
    const base = effectiveAdsForDisplay.reduce((acc, row) => {
      const spend = Number(row.spend || 0)
      const orderProfit = Number(row.orderProfit || 0)
      acc.totalSpend += spend
      acc.totalSales += Number(row.sales || 0)
      acc.totalOrderProfit += orderProfit
      acc.totalProfitAfterAds += orderProfit - spend
      acc.totalPhoneCount += Number(row.phoneCount || 0)
      acc.totalOrderCount += Number(row.orderCount || 0)
      acc.totalProfitOrderCount += Number(row.profitOrderCount || 0)
      return acc
    }, { totalSpend: 0, totalSales: 0, totalOrderProfit: 0, totalProfitAfterAds: 0, totalPhoneCount: 0, totalOrderCount: 0, totalProfitOrderCount: 0 })
    // Messages only for the ads on screen. Campaign-level counts (deduplicated by Meta) are used
    // when whole campaigns are shown; once ad sets or a saved view narrow it down, sum the ads.
    const adLevelFilter = selectedAdSetIds.length > 0 || Boolean(activeAdView)
    let totalMessageContacts = 0
    if (adLevelFilter) {
      effectiveAdsForDisplay.forEach((row) => { totalMessageContacts += Number(row.messageContacts || 0) })
    } else {
      const adsByCampaign = new Map()
      effectiveAdsForDisplay.forEach((row) => {
        const id = String(row.campaignId || '')
        adsByCampaign.set(id, (adsByCampaign.get(id) || 0) + Number(row.messageContacts || 0))
      })
      adsByCampaign.forEach((adSum, campaignId) => {
        const report = reportCampaignMap.get(campaignId)
        totalMessageContacts += report ? Number(report.messageContacts || 0) : adSum
      })
    }
    base.totalMessageContacts = totalMessageContacts
    // Each budget counted once: ad-set budgets per ad set, CBO budgets per campaign.
    // Only running ad sets with a daily budget count toward today's budget.
    const budgetByOwner = new Map()
    effectiveAdsForDisplay.forEach((row) => {
      if ((row.adSetStatus || '').toUpperCase() !== 'ACTIVE') return
      if (row.budgetSource === 'ADSET_DAILY') {
        budgetByOwner.set(`adset:${buildUniqueKey(row.adAccountId, row.adSetId)}`, Number(row.budget || 0))
      } else if (row.budgetSource === 'CAMPAIGN_DAILY') {
        budgetByOwner.set(`campaign:${buildUniqueKey(row.adAccountId, row.campaignId)}`, Number(row.budget || 0))
      }
    })
    base.totalDailyBudget = [...budgetByOwner.values()].reduce((sum, v) => sum + v, 0)
    return base
  }, [effectiveAdsForDisplay, reportCampaignMap, selectedAdSetIds, activeAdView])

  const adSetMetrics = useMemo(() => {
    const map = {}
    adsPerformance.forEach((ad) => {
      const key = buildUniqueKey(ad.adAccountId, ad.adSetId)
      if (!map[key]) {
        map[key] = { spend: 0, messageContacts: 0, phoneCount: 0, sales: 0, orderProfit: 0, comments: 0, orderCount: 0, profitOrderCount: 0 }
      }
      map[key].spend += Number(ad.spend || 0)
      map[key].messageContacts += Number(ad.messageContacts || 0)
      map[key].phoneCount += Number(ad.phoneCount || 0)
      map[key].sales += Number(ad.sales || 0)
      map[key].orderProfit += Number(ad.orderProfit || 0)
      map[key].comments += Number(ad.comments || 0)
      map[key].orderCount += Number(ad.orderCount || 0)
      map[key].profitOrderCount += Number(ad.profitOrderCount || 0)
    })
    return map
  }, [adsPerformance])

  // Ads sorting + pagination
  const sortedAds = useMemo(() => {
    return sortRows(effectiveAdsForDisplay, adsSort.sortField, adsSort.sortDir, (row, field) => {
      switch (field) {
        case 'adName': return (row.adName || '').toLowerCase()
        case 'adAccountName': return (row.adAccountName || '').toLowerCase()
        case 'createdDate': return row.createdDate || ''
        case 'delivery': return (row.delivery || '').toLowerCase()
        case 'budget': return Number(row.budget || 0)
        case 'comments': return Number(row.comments || 0)
        case 'messageContacts': return Number(row.messageContacts || 0)
        case 'costPerMessage': { const m = Number(row.messageContacts || 0); return m > 0 ? Number(row.spend || 0) / m : 0 }
        case 'phoneCount': return Number(row.phoneCount || 0)
        case 'costPerPhone': { const p = Number(row.phoneCount || 0); return p > 0 ? Number(row.spend || 0) / p : 0 }
        case 'phoneRate': { const msg = Number(row.messageContacts || 0); return msg > 0 ? Number(row.phoneCount || 0) / msg : 0 }
        case 'orderCount': return Number(row.orderCount || 0)
        case 'sales': return Number(row.sales || 0)
        case 'profitOrderCount': return Number(row.profitOrderCount || 0)
        case 'orderProfit': return Number(row.orderProfit || 0)
        case 'spend': return Number(row.spend || 0)
        case 'cpm': { const i = Number(row.impressions || 0); return i > 0 ? Number(row.spend || 0) / i * 1000 : 0 }
        case 'ctr': { const i = Number(row.impressions || 0); return i > 0 ? Number(row.clicks || 0) / i * 100 : 0 }
        case 'frequency': { const r = Number(row.reach || 0); return r > 0 ? Number(row.impressions || 0) / r : 0 }
        case 'costPerOrder': { const o = Number(row.orderCount || 0); return o > 0 ? Number(row.spend || 0) / o : 0 }
        case 'profitAfterAds': return Number(row.orderProfit || 0) - Number(row.spend || 0)
        case 'postId': return (row.postId || '').toLowerCase()
        default: return 0
      }
    })
  }, [effectiveAdsForDisplay, adsSort.sortField, adsSort.sortDir])

  // Group view: ads of the same ad set sit together; groups keep the order of their best-sorted ad,
  // ads inside a group keep the current sort. Each row carries its group's totals for the header row.
  const displayAds = useMemo(() => {
    if (!adsGroupByAdSet) return sortedAds
    const groups = new Map()
    sortedAds.forEach((row) => {
      const key = `${row.adAccountId || ''}:${row.adSetId || row.adId}`
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(row)
    })
    const out = []
    let gi = 0
    groups.forEach((list, key) => {
      const total = list.reduce((t, r) => ({
        spend: t.spend + Number(r.spend || 0),
        messages: t.messages + Number(r.messageContacts || 0),
        phones: t.phones + Number(r.phoneCount || 0),
        orders: t.orders + Number(r.orderCount || 0),
        sales: t.sales + Number(r.sales || 0),
      }), { spend: 0, messages: 0, phones: 0, orders: 0, sales: 0 })
      list.forEach((r, i) => out.push({ ...r, _group: { key, index: gi, size: list.length, pos: i, total } }))
      gi += 1
    })
    return out
  }, [sortedAds, adsGroupByAdSet])

  const adsTotalPages = Math.max(1, Math.ceil(displayAds.length / ADS_PAGE_SIZE))
  const adsPageSafe = Math.min(adsPage, adsTotalPages)
  const adsPageStart = (adsPageSafe - 1) * ADS_PAGE_SIZE
  const pagedAds = displayAds.slice(adsPageStart, adsPageStart + ADS_PAGE_SIZE)

  useEffect(() => {
    setAdsPage(1)
  }, [selectedAdSetIds, selectedCampaignIds, search, fromDate, toDate])

  const FILTER_LEVELS = [
    { id: 'accounts', label: 'Tài khoản quảng cáo', icon: Users, count: selectedAccountIds.length, total: accounts.length },
    { id: 'campaigns', label: 'Chiến dịch', icon: Megaphone, count: selectedCampaignIds.length, total: campaigns.length },
    { id: 'adsets', label: 'Nhóm quảng cáo', icon: Layers3, count: selectedAdSetIds.length, total: filteredAdSets.length },
    { id: 'ads', label: 'Quảng cáo', icon: BarChart3, count: null, total: effectiveAdsForDisplay.length },
  ]

  return (
    <div className="landscape-mobile-host">
    <div className="landscape-mobile space-y-4 animate-fade-in p-4 lg:p-0">
      <div className="bg-white border border-slate-200 shadow-sm rounded-2xl overflow-hidden">
        {/* Title bar */}
        <div className="px-4 py-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => navigate('/dashboard')}
              className="w-8 h-8 flex items-center justify-center rounded-lg bg-slate-50 border border-slate-200 text-slate-500 shrink-0 lg:hidden"
            >
              <ArrowLeft size={16} />
            </button>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-800 truncate">Trình quản lý quảng cáo</h2>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleRefreshData}
              disabled={isRefreshing}
              title="Tải lại dữ liệu"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-50 transition-colors"
            >
              <RefreshCw size={13} className={isRefreshing ? 'animate-spin' : ''} />
              <span className="hidden sm:inline">{isRefreshing ? 'Đang tải...' : 'Tải lại'}</span>
            </button>
            <span className="px-2 py-1 rounded-lg bg-slate-100 text-slate-600 text-xs font-semibold">
              {totalEntities[activeTab]}
            </span>
          </div>
        </div>

        {/* Tab Bar */}
        <div className="flex border-t border-slate-200">
          {FILTER_LEVELS.map((level) => {
            const isActive = activeTab === level.id
            const LevelIcon = level.icon
            return (
              <button
                key={level.id}
                type="button"
                onClick={() => setActiveTab(level.id)}
                className={`flex-1 flex items-center justify-center gap-2 px-3 py-2.5 text-sm font-medium transition-all border-b-2 ${
                  isActive
                    ? 'border-blue-500 text-blue-700 bg-blue-50/50'
                    : 'border-transparent text-slate-500 hover:text-slate-700 hover:bg-slate-50'
                }`}
              >
                <LevelIcon size={16} />
                <span>{level.label}</span>
                <span className="text-xs text-slate-400">({level.total})</span>
              </button>
            )
          })}
        </div>

        {/* Search + Date range */}
        <div className="px-4 py-2 space-y-2 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[180px] max-w-[280px]">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm kiếm..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={fromDate}
                onChange={(e) => {
                  setFromDate(e.target.value)
                  setActivePreset('CUSTOM')
                }}
                className="px-2 py-1.5 border border-gray-200 rounded-lg text-xs"
              />
              <span className="text-gray-400 text-xs">–</span>
              <input
                type="date"
                value={toDate}
                onChange={(e) => {
                  setToDate(e.target.value)
                  setActivePreset('CUSTOM')
                }}
                className="px-2 py-1.5 border border-gray-200 rounded-lg text-xs"
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {DATE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyPreset(preset.id)}
                className={`px-3 py-1.5 text-xs rounded-lg border transition-colors ${
                  activePreset === preset.id
                    ? 'border-blue-500 bg-blue-50 text-blue-700 font-medium'
                    : 'border-gray-200 text-gray-600 hover:bg-gray-50'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {accountsLoading ? (
        <LoadingBox text="Đang tải tài khoản quảng cáo..." />
      ) : accounts.length === 0 ? (
        <WarningBox text="Chưa có tài khoản Meta được chọn. Vào Kết nối QC để kết nối và chọn tài khoản." />
      ) : activeAccounts.length === 0 && activeTab !== 'accounts' ? (
        <WarningBox text="Chưa chọn tài khoản quảng cáo nào. Nhấn 'Tất cả' hoặc chọn từng tài khoản để xem dữ liệu." />
      ) : (
        <>
          {activeTab === 'accounts' && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={selectAllAccounts}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 text-slate-700"
                >
                  Chọn tất cả
                </button>
                <button
                  type="button"
                  onClick={clearAccountSelection}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 text-slate-700"
                >
                  Bỏ chọn
                </button>
                <span className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-100">
                  Đã chọn {selectedAccountIds.length} tài khoản
                </span>
              </div>

              <DataTable
                icon={<Network size={16} />}
                title="Danh sách tài khoản quảng cáo"
                columns={['Chọn', 'Tên tài khoản', 'Mã tài khoản', 'Số tiền đã chi tiêu', 'Thẻ thanh toán', 'Số dư hiện tại', 'Ngưỡng (Bạn sẽ thanh toán khi)', 'Ngày thanh toán']}
                rows={filteredAccounts.map((row) => {
                  const accountSpend = reportCampaigns
                    .filter(c => String(c.campaignExternalId || '').length > 0 &&
                      campaigns.some(camp => String(camp.id) === String(c.campaignExternalId) &&
                        (camp.adAccountId === row.externalAccountId || camp.adAccountId === 'act_' + row.externalAccountId)))
                    .reduce((sum, c) => sum + Number(c.totalSpend || 0), 0)
                  const spendFromAds = adsPerformance
                    .filter(ad => ad.adAccountId === row.externalAccountId || ad.adAccountId === 'act_' + row.externalAccountId)
                    .reduce((sum, ad) => sum + Number(ad.spend || 0), 0)
                  const totalSpend = Math.max(accountSpend, spendFromAds)
                  const extId = String(row.externalAccountId || '')
                  const billing = accountBilling[extId.startsWith('act_') ? extId : `act_${extId}`] || {}
                  const formatMoney = (value) => new Intl.NumberFormat('vi-VN', {
                    style: 'currency', currency: billing.currency || 'VND', maximumFractionDigits: 0,
                  }).format(Number(value || 0))
                  // Warn when the balance reaches 80% of the threshold or the bill date is within 3 days
                  const nearThreshold = row.billingThreshold > 0 && billing.balance != null &&
                    Number(billing.balance) >= Number(row.billingThreshold) * 0.8
                  const daysToBill = row.nextBillDate
                    ? (new Date(row.nextBillDate) - new Date(toDateKeySafe(new Date()))) / 86400000
                    : null
                  const dueSoon = daysToBill != null && daysToBill <= 3
                  return {
                    key: row.id,
                    selected: selectedAccountIds.includes(row.id),
                    values: [
                      <input
                        type="checkbox"
                        checked={selectedAccountIds.includes(row.id)}
                        onChange={() => toggleAccount(row.id)}
                        className="w-4 h-4"
                      />,
                      row.name || '',
                      row.externalAccountId || '',
                      <span className="font-semibold text-slate-800">
                        {new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).format(totalSpend)}
                      </span>,
                      billing.paymentMethod || '—',
                      billing.balance != null ? (
                        <span className="font-semibold text-slate-800">{formatMoney(billing.balance)}</span>
                      ) : '—',
                      <EditableBillingCell
                        accountId={row.id}
                        field="billingThreshold"
                        readOnly={isStaff}
                        inputType="number"
                        value={row.billingThreshold}
                        display={formatMoney(row.billingThreshold)}
                        className={nearThreshold ? 'font-semibold text-red-600' : 'text-slate-800'}
                      />,
                      <EditableBillingCell
                        accountId={row.id}
                        field="nextBillDate"
                        readOnly={isStaff}
                        inputType="date"
                        value={row.nextBillDate}
                        display={row.nextBillDate && new Date(row.nextBillDate).toLocaleDateString('vi-VN')}
                        className={dueSoon ? 'font-semibold text-red-600' : 'text-slate-800'}
                      />,
                    ],
                  }
                })}
                emptyText="Không tìm thấy tài khoản phù hợp"
              />
            </div>
          )}

          {activeTab === 'campaigns' && (
            <StateWrapper loading={campaignsLoading} error={campaignsError} loadingText="Đang tải chiến dịch...">
              <div className="space-y-4">
                {/* Campaign status filter */}
                <div className="flex flex-wrap items-center gap-2 bg-white rounded-xl p-1.5 shadow-sm border border-gray-100">
                  <button
                    onClick={() => setCampaignStatusFilter('ALL')}
                    className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                      campaignStatusFilter === 'ALL' ? 'bg-blue-500 text-white shadow-sm' : 'text-gray-500 hover:bg-gray-50'
                    }`}
                  >
                    Tất cả ({campaigns.length})
                  </button>
                  {Object.entries(campaignStatusCounts).map(([status, count]) => (
                    <button
                      key={status}
                      onClick={() => setCampaignStatusFilter(status)}
                      className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                        campaignStatusFilter === status ? 'bg-blue-500 text-white shadow-sm' : 'text-gray-500 hover:bg-gray-50'
                      }`}
                    >
                      {status} ({count})
                    </button>
                  ))}
                </div>

                {/* Campaigns totals summary */}
                <div className="grid grid-cols-3 gap-2">
                  <StatCard label="Chi phí QC" value={formatCurrency(campaignTotals.totalSpend)} color="text-slate-800" />
                  <StatCard label="Doanh thu" value={formatCurrency(campaignTotals.totalRevenue)} color="text-emerald-700" />
                  <StatCard label="LN sau QC" value={formatCurrency(campaignTotals.totalProfitAfterAds)} color="text-slate-800" />
                </div>

                <CampaignPerformanceTable
                  rows={pagedCampaigns}
                  reportCampaignMap={reportCampaignMap}
                  adsPerformance={adsPerformance}
                  selectedCampaign={selectedCampaign}
                  selectedCampaignIds={selectedCampaignIds}
                  onToggleCampaign={toggleCampaign}
                  onSelectAllCampaigns={selectAllCampaigns}
                  onSelectSpentCampaigns={selectSpentCampaigns}
                  spentCampaignCount={spentCampaignKeys.length}
                  onClearCampaignSelection={clearCampaignSelection}
                  onSelectCampaign={(row) => {
                    setSelectedCampaign(row)
                    setSelectedAdSet(null)
                  }}
                  sortField={campaignSort.sortField}
                  sortDir={campaignSort.sortDir}
                  onSortToggle={(field) => { campaignSort.toggle(field); setCampaignPage(1) }}
                />

                {filteredCampaigns.length > 0 && (
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between px-1">
                    <div className="text-xs text-slate-500">
                      Hiển thị {campaignPageStart + 1}-{Math.min(campaignPageStart + CAMPAIGN_PAGE_SIZE, filteredCampaigns.length)} / {filteredCampaigns.length} chiến dịch
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        className="px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 text-slate-600 disabled:opacity-50"
                        disabled={campaignPageSafe <= 1}
                        onClick={() => setCampaignPage((p) => Math.max(1, p - 1))}
                      >
                        Trang trước
                      </button>
                      <span className="text-xs text-slate-500">Trang {campaignPageSafe}/{campaignTotalPages}</span>
                      <button
                        type="button"
                        className="px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 text-slate-600 disabled:opacity-50"
                        disabled={campaignPageSafe >= campaignTotalPages}
                        onClick={() => setCampaignPage((p) => Math.min(campaignTotalPages, p + 1))}
                      >
                        Trang sau
                      </button>
                    </div>
                  </div>
                )}

                <CampaignFunnelPanel
                  selectedCampaign={selectedCampaign}
                  selectedReportCampaign={selectedReportCampaign}
                  campaignFunnel={campaignFunnel}
                  isLoading={campaignFunnelLoading}
                  error={campaignFunnelError}
                />
              </div>
            </StateWrapper>
          )}

          {activeTab === 'adsets' && (
            <StateWrapper loading={adSetsLoading} error={adSetsError} loadingText="Đang tải nhóm quảng cáo...">
              <AdSetsTable
                rows={filteredAdSets}
                adSetMetrics={adSetMetrics}
                adsPerformance={adsPerformance}
                selectedAdSetIds={selectedAdSetIds}
                onToggleAdSet={toggleAdSet}
                onSelectAllAdSets={() => setSelectedAdSetIds(filteredAdSets.map(as => as._rowKey || as.id))}
                onClearAdSetSelection={() => setSelectedAdSetIds([])}
                onClickAdSet={(row) => {
                  setSelectedAdSet(row)
                  setActiveTab('ads')
                }}
                statusFilter={adSetStatusFilter}
                onStatusFilterChange={setAdSetStatusFilter}
                statusCounts={adSetStatusCounts}
                totalCount={adSets.length}
              />
            </StateWrapper>
          )}

          {activeTab === 'ads' && (
            <StateWrapper loading={adsPerfLoading} error={adsPerfError} loadingText="Đang tải hiệu suất quảng cáo...">
              <AdsPerformanceTable
                rows={pagedAds}
                totalRows={effectiveAdsForDisplay.length}
                totals={effectiveAdsTotals}
                activeAccounts={activeAccounts}
                fromDate={fromDate}
                toDate={toDate}
                selectedCampaign={selectedCampaign}
                currentPage={adsPageSafe}
                totalPages={adsTotalPages}
                onPageChange={setAdsPage}
                pageSize={ADS_PAGE_SIZE}
                sortField={adsSort.sortField}
                sortDir={adsSort.sortDir}
                onSortToggle={(field) => { adsSort.toggle(field); setAdsPage(1) }}
                highlightedRowKeys={highlightedAdRowKeys}
                onToggleHighlight={toggleHighlightedAdRow}
                activeAdView={activeAdView}
                onApplyView={setActiveAdView}
                onClearView={() => setActiveAdView(null)}
                groupByAdSet={adsGroupByAdSet}
                onGroupByAdSetChange={changeAdsGroupByAdSet}
              />
            </StateWrapper>
          )}
        </>
      )}
    </div>
    </div>
  )
}

function CampaignPerformanceTable({ rows, reportCampaignMap, adsPerformance, selectedCampaign, selectedCampaignIds, onToggleCampaign, onSelectAllCampaigns, onSelectSpentCampaigns, spentCampaignCount, onClearCampaignSelection, onSelectCampaign, sortField, sortDir, onSortToggle }) {
  const campaignAdsMetrics = useMemo(() => {
    const map = {}
    ;(adsPerformance || []).forEach(ad => {
      const cid = ad.campaignId || ''
      if (!map[cid]) map[cid] = { impressions: 0, clicks: 0, reach: 0, spend: 0 }
      map[cid].impressions += Number(ad.impressions || 0)
      map[cid].clicks += Number(ad.clicks || 0)
      map[cid].reach += Number(ad.reach || 0)
      map[cid].spend += Number(ad.spend || 0)
    })
    return map
  }, [adsPerformance])
  const formatCurrency = (value) => new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
    maximumFractionDigits: 0,
  }).format(Number(value || 0))

  const formatNumber = (value) => new Intl.NumberFormat('vi-VN').format(Number(value || 0))

  const allChecked = rows.length > 0 && rows.every(r => selectedCampaignIds.includes(r._rowKey || r.id))
  const someChecked = selectedCampaignIds.length > 0

  const columns = [
    { field: 'name', label: 'Chiến dịch', align: 'left', defaultWidth: 220 },
    { field: 'adAccountName', label: 'Tài khoản quảng cáo', align: 'left', defaultWidth: 180 },
    { field: 'status', label: 'Phân phối', align: 'left', defaultWidth: 130 },
    { field: 'totalSpend', label: 'Số tiền đã chi tiêu', defaultWidth: 150 },
    { field: 'cpm', label: 'CPM', defaultWidth: 100 },
    { field: 'ctr', label: 'CTR', defaultWidth: 90 },
    { field: 'frequency', label: 'Tần suất', defaultWidth: 100 },
    { field: 'newContacts', label: 'SĐT', defaultWidth: 90 },
    { field: 'messageContacts', label: 'Tin nhắn', defaultWidth: 100 },
    { field: 'validOrders', label: 'Đơn xác nhận', defaultWidth: 120 },
    { field: 'totalRevenue', label: 'Doanh thu', defaultWidth: 140 },
    { field: 'costPerOrder', label: 'Chi phí/Đơn hàng', defaultWidth: 150 },
    { field: 'profitAfterAds', label: 'Lợi nhuận sau quảng cáo', defaultWidth: 180 },
  ]
  const { widths, startResize } = useResizableColumns('smitgate-col-widths-campaigns', columns)

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-100 flex items-center gap-3 bg-slate-50/80">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-700">
          <Layers3 size={16} />
          <span>Bảng hiệu suất chiến dịch</span>
        </div>
        {someChecked && (
          <span className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-100">
            Đã chọn {selectedCampaignIds.length} chiến dịch
          </span>
        )}
        <button type="button" onClick={onSelectAllCampaigns} className="px-2.5 py-1 rounded-lg text-xs font-medium border border-slate-200 text-slate-600 hover:bg-slate-100">Chọn tất cả</button>
        <button type="button" onClick={onSelectSpentCampaigns} disabled={!spentCampaignCount} className="px-2.5 py-1 rounded-lg text-xs font-medium border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-50 disabled:hover:bg-transparent">Chọn đã chi tiêu ({spentCampaignCount || 0})</button>
        {someChecked && <button type="button" onClick={onClearCampaignSelection} className="px-2.5 py-1 rounded-lg text-xs font-medium border border-slate-200 text-slate-600 hover:bg-slate-100">Bỏ chọn</button>}
      </div>
      <div className="overflow-x-auto">
        <table className="text-sm table-fixed">
          <colgroup>
            <col style={{ width: 48 }} />
            <col style={{ width: 56 }} />
            {columns.map((c) => <col key={c.field} style={{ width: widths[c.field] }} />)}
          </colgroup>
          <thead className="sticky top-0 z-10">
            <tr className="bg-slate-100 text-slate-600">
              <th className="w-12 px-4 py-2.5 border-b border-slate-200">
                <input
                  type="checkbox"
                  checked={allChecked}
                  onChange={() => allChecked ? onClearCampaignSelection() : onSelectAllCampaigns()}
                  className="w-4 h-4 rounded"
                />
              </th>
              <th className="w-14 px-2 py-2.5 border-b border-slate-200 text-center text-xs uppercase tracking-wide font-semibold">Tắt/B</th>
              {columns.map((c) => (
                <SortableTh
                  key={c.field}
                  field={c.field}
                  label={c.label}
                  sortField={sortField}
                  sortDir={sortDir}
                  onToggle={onSortToggle}
                  align={c.align}
                  width={widths[c.field]}
                  onResizeStart={startResize}
                />
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={11} className="px-4 py-10 text-center text-gray-400">
                  Không có chiến dịch trong điều kiện lọc hiện tại
                </td>
              </tr>
            ) : (
              rows.map((row) => {
                const key = row._rowKey || row.id
                const isChecked = selectedCampaignIds.includes(key)
                const report = reportCampaignMap.get(String(row.id || ''))
                const spend = Number(report?.totalSpend || 0)
                const revenue = Number(report?.totalRevenue || 0)
                const orderProfit = Number(report?.totalOrderProfit || 0)
                const profitAfterAds = orderProfit - spend
                return (
                  <tr
                    key={row._rowKey}
                    className={`border-b border-slate-100 hover:bg-cyan-50/40 transition-colors ${
                      isChecked ? 'bg-blue-50/70' : ''
                    } ${selectedCampaign?._rowKey === row._rowKey ? 'ring-1 ring-blue-200' : ''}`}
                  >
                    <td className="px-4 py-2.5 align-top" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => onToggleCampaign(key)}
                        className="w-4 h-4 rounded"
                      />
                    </td>
                    <td className="px-2 py-2.5 align-top text-center">
                      <MetaToggle
                        objectId={row.id}
                        dataSourceId={row.dataSourceId}
                        status={row.configuredStatus || row.status || row.effective_status}
                        name={row.name}
                      />
                    </td>
                    <td className="px-4 py-2.5 text-slate-700 align-top cursor-pointer" onClick={() => onSelectCampaign(row)}>
                      <div className="font-medium text-slate-800">{row.name || '-'}</div>
                      <div className="text-xs text-slate-400 font-mono mt-0.5">{row.id || '-'}</div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700 align-top">
                      <div className="font-medium text-slate-800">{row.adAccountName || '-'}</div>
                      <div className="font-mono text-xs text-slate-500 mt-0.5">{row.adAccountId || '-'}</div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700 align-top whitespace-nowrap">
                      <DeliveryStatus status={row.status || row.effective_status} />
                    </td>
                    <td className="px-4 py-2.5 text-right text-slate-700 align-top font-medium">{formatCurrency(spend)}</td>
                    <td className="px-4 py-2.5 text-right text-slate-700 align-top">
                      {(() => { const m = campaignAdsMetrics[row.id] || {}; return m.impressions > 0 ? formatCurrency(m.spend / m.impressions * 1000) : '-' })()}
                    </td>
                    <td className="px-4 py-2.5 text-right text-slate-700 align-top">
                      {(() => { const m = campaignAdsMetrics[row.id] || {}; return m.impressions > 0 ? (m.clicks / m.impressions * 100).toFixed(2) + '%' : '-' })()}
                    </td>
                    <td className="px-4 py-2.5 text-right text-slate-700 align-top">
                      {(() => { const m = campaignAdsMetrics[row.id] || {}; return m.reach > 0 ? (m.impressions / m.reach).toFixed(2) : '-' })()}
                    </td>
                    <td className="px-4 py-2.5 text-right text-slate-700 align-top">{formatNumber(report?.newContacts)}</td>
                    <td className="px-4 py-2.5 text-right text-slate-700 align-top">{formatNumber(report?.messageContacts)}</td>
                    <td className="px-4 py-2.5 text-right text-slate-700 align-top">{formatNumber(report?.validOrders)}</td>
                    <td className="px-4 py-2.5 text-right text-emerald-700 align-top font-medium">{formatCurrency(revenue)}</td>
                    <td className="px-4 py-2.5 text-right text-orange-700 align-top font-medium">{Number(report?.validOrders || 0) > 0 ? formatCurrency(spend / Number(report.validOrders)) : '-'}</td>
                    <td className="px-4 py-2.5 text-right align-top font-medium text-slate-800">{formatCurrency(profitAfterAds)}</td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function CampaignFunnelPanel({ selectedCampaign, selectedReportCampaign, campaignFunnel, isLoading, error }) {
  const formatCurrency = (value) => new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
    maximumFractionDigits: 0,
  }).format(Number(value || 0))

  const formatNumber = (value) => new Intl.NumberFormat('vi-VN').format(Number(value || 0))

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/80">
        <h3 className="text-sm font-semibold text-slate-800">Tra cứu hiệu quả chiến dịch đã chọn</h3>
        <p className="text-xs text-slate-500 mt-0.5">Hiển thị số điện thoại, số đơn và doanh thu theo đúng yêu cầu khách hàng.</p>
      </div>

      {selectedCampaign == null ? (
        <div className="p-4 text-sm text-slate-500">Chọn 1 chiến dịch trong bảng bên trên để xem hiệu quả.</div>
      ) : selectedReportCampaign == null ? (
        <div className="p-4 text-sm text-amber-700 bg-amber-50 border-t border-amber-100">
          Chưa map được chiến dịch {selectedCampaign.name || selectedCampaign.id} vào dữ liệu báo cáo. Hãy chạy đồng bộ Ads + Orders rồi thử lại.
        </div>
      ) : error ? (
        <div className="p-4 text-sm text-red-700 bg-red-50 border-t border-red-100">
          {error?.response?.data?.message || 'Không tải được dữ liệu hiệu quả chiến dịch.'}
        </div>
      ) : isLoading ? (
        <div className="p-4 text-sm text-slate-500">Đang tải dữ liệu hiệu quả chiến dịch...</div>
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-3 p-4 bg-slate-50/40">
          <MetricCard label="SĐT mới" value={formatNumber(campaignFunnel?.uniquePhones)} icon={Phone} color="text-teal-600 bg-teal-50" />
          <MetricCard label="Đơn đã gán" value={formatNumber(campaignFunnel?.attributedOrders)} icon={BarChart3} color="text-indigo-600 bg-indigo-50" />
          <MetricCard label="Đơn hợp lệ" value={formatNumber(campaignFunnel?.validOrders)} icon={ShoppingCart} color="text-green-600 bg-green-50" />
          <MetricCard label="Doanh thu" value={formatCurrency(campaignFunnel?.totalRevenue)} icon={DollarSign} color="text-emerald-600 bg-emerald-50" />
          <MetricCard label="TB / đơn" value={formatCurrency(campaignFunnel?.avgRevenuePerOrder)} icon={DollarSign} color="text-blue-600 bg-blue-50" />
          <MetricCard label="Tỉ lệ chốt" value={`${Number(campaignFunnel?.conversionRate || 0).toFixed(2)}%`} icon={TrendingUp} color="text-orange-600 bg-orange-50" />
        </div>
      )}
    </div>
  )
}

function AdSetsTable({ rows, adSetMetrics, adsPerformance, selectedAdSetIds, onToggleAdSet, onSelectAllAdSets, onClearAdSetSelection, onClickAdSet, statusFilter, onStatusFilterChange, statusCounts, totalCount }) {
  const adSetSort = useSort()
  const { data: budgetSchedules = {} } = useQuery({
    queryKey: ['budget-schedules'],
    queryFn: () => getBudgetSchedules().then((r) =>
      Object.fromEntries((r.data?.data || []).map((s) => [s.objectId, s]))),
    staleTime: 60_000,
  })
  const [adSetPage, setAdSetPage] = useState(1)
  const allChecked = rows.length > 0 && rows.every(r => selectedAdSetIds.includes(r._rowKey || r.id))
  const someChecked = selectedAdSetIds.length > 0

  const formatCurrency = (value) => new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
    maximumFractionDigits: 0,
  }).format(Number(value || 0))

  const formatNumber = (value) => new Intl.NumberFormat('vi-VN').format(Number(value || 0))

  const formatPercent = (value) => {
    const num = Number(value || 0)
    return num > 0 ? `${num.toFixed(1)}%` : '-'
  }

  const sortedRows = useMemo(() => {
    return sortRows(rows, adSetSort.sortField, adSetSort.sortDir, (row, field) => {
      const key = row._rowKey || row.id
      const metrics = adSetMetrics[key] || {}
      const spend = Number(metrics.spend || 0)
      const messages = Number(metrics.messageContacts || 0)
      const phones = Number(metrics.phoneCount || 0)
      switch (field) {
        case 'name': return (row.name || '').toLowerCase()
        case 'adAccountName': return (row.adAccountName || '').toLowerCase()
        case 'campaignName': return (row.campaignName || row.campaignId || '').toLowerCase()
        case 'status': return (row.status || '').toLowerCase()
        case 'budget': return Number(row.budget || 0)
        case 'comments': return Number(metrics.comments || 0)
        case 'messageContacts': return messages
        case 'costPerMessage': return messages > 0 ? spend / messages : 0
        case 'phoneCount': return phones
        case 'costPerPhone': return phones > 0 ? spend / phones : 0
        case 'phoneRate': return messages > 0 ? phones / messages : 0
        case 'orderCount': return Number(metrics.orderCount || 0)
        case 'sales': return Number(metrics.sales || 0)
        case 'profitOrderCount': return Number(metrics.profitOrderCount || 0)
        case 'orderProfit': return Number(metrics.orderProfit || 0)
        case 'spend': return spend
        case 'costPerOrder': { const o = Number(metrics.orderCount || 0); return o > 0 ? spend / o : 0 }
        case 'profitAfterAds': return Number(metrics.orderProfit || 0) - spend
        default: return 0
      }
    })
  }, [rows, adSetSort.sortField, adSetSort.sortDir, adSetMetrics])

  useEffect(() => {
    setAdSetPage(1)
  }, [rows, statusFilter])

  const adSetTotalPages = Math.max(1, Math.ceil(sortedRows.length / ADSET_PAGE_SIZE))
  const adSetPageSafe = Math.min(adSetPage, adSetTotalPages)
  const adSetPageStart = (adSetPageSafe - 1) * ADSET_PAGE_SIZE
  const pagedRows = sortedRows.slice(adSetPageStart, adSetPageStart + ADSET_PAGE_SIZE)

  const columns = [
    { field: 'name', label: 'Nhóm quảng cáo', align: 'left', defaultWidth: 200 },
    { field: 'adAccountName', label: 'Tài khoản QC', align: 'left', defaultWidth: 160 },
    { field: 'campaignName', label: 'Chiến dịch', align: 'left', defaultWidth: 180 },
    { field: 'status', label: 'Phân phối', align: 'left', defaultWidth: 130 },
    { field: 'budget', label: 'Ngân sách', defaultWidth: 130 },
    { field: 'spend', label: 'Số tiền đã chi tiêu', defaultWidth: 150 },
    { field: 'cpm', label: 'CPM', defaultWidth: 100 },
    { field: 'ctr', label: 'CTR', defaultWidth: 90 },
    { field: 'frequency', label: 'Tần suất', defaultWidth: 100 },
    { field: 'comments', label: 'Bình luận', defaultWidth: 100 },
    { field: 'messageContacts', label: 'Tin nhắn mới', defaultWidth: 110 },
    { field: 'costPerMessage', label: 'Chi phí tin nhắn', defaultWidth: 140 },
    { field: 'phoneCount', label: 'SĐT mới', defaultWidth: 100 },
    { field: 'costPerPhone', label: 'Chi phí SĐT', defaultWidth: 130 },
    { field: 'phoneRate', label: 'Tỷ lệ ra SĐT', defaultWidth: 120 },
    { field: 'orderCount', label: 'Số Đơn Chốt', defaultWidth: 120 },
    { field: 'sales', label: 'Doanh số', defaultWidth: 130 },
    { field: 'profitOrderCount', label: 'Đơn Đã Gửi', defaultWidth: 120 },
    { field: 'orderProfit', label: 'Lợi nhuận đã nhận', defaultWidth: 150 },
    { field: 'costPerOrder', label: 'Chi phí/Đơn hàng', defaultWidth: 150 },
    { field: 'profitAfterAds', label: 'Lợi nhuận sau QC', defaultWidth: 160 },
  ]
  const { widths, startResize } = useResizableColumns('smitgate-col-widths-adsets', columns)

  return (
    <div className="space-y-3">
      {/* Status filter */}
      <div className="flex flex-wrap items-center gap-2 bg-white rounded-xl p-1.5 shadow-sm border border-gray-100">
        <button
          onClick={() => onStatusFilterChange('ALL')}
          className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
            statusFilter === 'ALL' ? 'bg-blue-500 text-white shadow-sm' : 'text-gray-500 hover:bg-gray-50'
          }`}
        >
          Tất cả ({totalCount})
        </button>
        {Object.entries(statusCounts).map(([status, count]) => (
          <button
            key={status}
            onClick={() => onStatusFilterChange(status)}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              statusFilter === status ? 'bg-blue-500 text-white shadow-sm' : 'text-gray-500 hover:bg-gray-50'
            }`}
          >
            {status} ({count})
          </button>
        ))}
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 flex items-center gap-3 bg-slate-50/80">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-700">
            <Layers3 size={16} />
            <span>Danh sách nhóm quảng cáo</span>
          </div>
          {someChecked && (
            <span className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-teal-50 text-teal-700 border border-teal-100">
              Đã chọn {selectedAdSetIds.length} nhóm
            </span>
          )}
          <button type="button" onClick={onSelectAllAdSets} className="px-2.5 py-1 rounded-lg text-xs font-medium border border-slate-200 text-slate-600 hover:bg-slate-100">Chọn tất cả</button>
          {someChecked && <button type="button" onClick={onClearAdSetSelection} className="px-2.5 py-1 rounded-lg text-xs font-medium border border-slate-200 text-slate-600 hover:bg-slate-100">Bỏ chọn</button>}
        </div>
        <div className="overflow-x-auto">
          <table className="text-sm table-fixed">
            <colgroup>
              <col style={{ width: 48 }} />
              <col style={{ width: 56 }} />
              {columns.map((c) => <col key={c.field} style={{ width: widths[c.field] }} />)}
            </colgroup>
            <thead className="sticky top-0 z-10">
              <tr className="bg-slate-100 text-slate-600">
                <th className="w-12 px-4 py-2.5 border-b border-slate-200">
                  <input
                    type="checkbox"
                    checked={allChecked}
                    onChange={() => allChecked ? onClearAdSetSelection() : onSelectAllAdSets()}
                    className="w-4 h-4 rounded"
                  />
                </th>
                <th className="w-14 px-2 py-2.5 border-b border-slate-200 text-center text-xs uppercase tracking-wide font-semibold">Tắt/B</th>
                {columns.map((c) => (
                  <SortableTh
                    key={c.field}
                    field={c.field}
                    label={c.label}
                    sortField={adSetSort.sortField}
                    sortDir={adSetSort.sortDir}
                    onToggle={adSetSort.toggle}
                    align={c.align}
                    width={widths[c.field]}
                    onResizeStart={startResize}
                  />
                ))}
              </tr>
            </thead>
            <tbody>
              {pagedRows.length === 0 ? (
                <tr>
                  <td colSpan={columns.length + 2} className="px-4 py-8 text-center text-gray-400">
                    Không có nhóm quảng cáo cho điều kiện đang chọn
                  </td>
                </tr>
              ) : (
                pagedRows.map((row) => {
                  const key = row._rowKey || row.id
                  const isChecked = selectedAdSetIds.includes(key)
                  const metrics = adSetMetrics[key] || {}
                  const spend = Number(metrics.spend || 0)
                  const messages = Number(metrics.messageContacts || 0)
                  const phones = Number(metrics.phoneCount || 0)
                  const orderProfit = Number(metrics.orderProfit || 0)
                  const costPerMessage = messages > 0 ? spend / messages : 0
                  const costPerPhone = phones > 0 ? spend / phones : 0
                  const phoneRate = messages > 0 ? (phones / messages) * 100 : 0
                  const profitAfterAds = orderProfit - spend
                  return (
                    <tr
                      key={key}
                      className={`border-b border-slate-100 hover:bg-cyan-50/40 transition-colors ${isChecked ? 'bg-blue-50/70' : ''}`}
                    >
                      <td className="px-4 py-2.5 align-top">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => onToggleAdSet(key)}
                          className="w-4 h-4 rounded"
                        />
                      </td>
                      <td className="px-2 py-2.5 align-top text-center">
                        <MetaToggle
                          objectId={row.id}
                          dataSourceId={row.dataSourceId}
                          status={row.configuredStatus || row.status}
                          name={row.name}
                        />
                      </td>
                      <td className="px-4 py-2.5 text-slate-700 align-top cursor-pointer" onClick={() => onClickAdSet(row)}>
                        <div className="font-medium text-slate-800 hover:text-blue-600">{row.name || '-'}</div>
                        <div className="text-xs text-slate-400 font-mono mt-0.5">{row.id || '-'}</div>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700 align-top">{row.adAccountName || '-'}</td>
                      <td className="px-4 py-2.5 text-slate-700 align-top">{row.campaignName || row.campaignId || '-'}</td>
                      <td className="px-4 py-2.5 align-top">
                        <DeliveryStatus
                          status={row.status}
                          childrenAds={adsPerformance?.filter(ad => ad.adSetId === row.id)}
                        />
                      </td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">
                        {(() => {
                          // CBO: the budget lives on the campaign, shared by its ad sets
                          const isCampaignBudget = String(row.budgetSource || '').startsWith('CAMPAIGN')
                          const budgetOwnerId = isCampaignBudget ? row.campaignId : row.id
                          if (!row.budgetSource || row.budgetSource === 'NONE') return '-'
                          return (
                            <div>
                              <EditableBudget
                                objectId={budgetOwnerId}
                                dataSourceId={row.dataSourceId}
                                currentBudget={row.budget}
                                isDaily={row.budgetSource === 'ADSET_DAILY' || row.budgetSource === 'CAMPAIGN_DAILY'}
                                schedule={budgetSchedules[budgetOwnerId]}
                              />
                              {isCampaignBudget && <div className="text-[10px] text-slate-400 mt-0.5">NS chiến dịch (CBO)</div>}
                              {row.budgetSource.endsWith('LIFETIME') && <div className="text-[10px] text-slate-400 mt-0.5">trọn đời</div>}
                            </div>
                          )
                        })()}
                      </td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top font-medium">{formatCurrency(spend)}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">
                        {(() => { const ads = (adsPerformance || []).filter(a => a.adSetId === row.id); const imp = ads.reduce((s,a) => s + Number(a.impressions||0), 0); return imp > 0 ? formatCurrency(spend / imp * 1000) : '-' })()}
                      </td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">
                        {(() => { const ads = (adsPerformance || []).filter(a => a.adSetId === row.id); const imp = ads.reduce((s,a) => s + Number(a.impressions||0), 0); const cl = ads.reduce((s,a) => s + Number(a.clicks||0), 0); return imp > 0 ? (cl / imp * 100).toFixed(2) + '%' : '-' })()}
                      </td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">
                        {(() => { const ads = (adsPerformance || []).filter(a => a.adSetId === row.id); const imp = ads.reduce((s,a) => s + Number(a.impressions||0), 0); const rc = ads.reduce((s,a) => s + Number(a.reach||0), 0); return rc > 0 ? (imp / rc).toFixed(2) : '-' })()}
                      </td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">{formatNumber(metrics.comments)}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">{formatNumber(messages)}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">{messages > 0 ? formatCurrency(costPerMessage) : '-'}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">{formatNumber(phones)}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">{phones > 0 ? formatCurrency(costPerPhone) : '-'}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">{formatPercent(phoneRate)}</td>
                      <td className="px-4 py-2.5 text-right text-blue-700 align-top font-medium">{formatNumber(metrics.orderCount)}</td>
                      <td className="px-4 py-2.5 text-right text-emerald-700 align-top font-medium">{formatCurrency(metrics.sales)}</td>
                      <td className="px-4 py-2.5 text-right text-blue-700 align-top font-medium">{formatNumber(metrics.profitOrderCount)}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top font-medium">{formatCurrency(orderProfit)}</td>
                      <td className="px-4 py-2.5 text-right text-orange-700 align-top font-medium">{Number(metrics.orderCount || 0) > 0 ? formatCurrency(spend / Number(metrics.orderCount)) : '-'}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top font-medium">{formatCurrency(profitAfterAds)}</td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {sortedRows.length > 0 && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between px-1">
          <div className="text-xs text-slate-500">
            Hiển thị {adSetPageStart + 1}-{Math.min(adSetPageStart + ADSET_PAGE_SIZE, sortedRows.length)} / {sortedRows.length} nhóm quảng cáo
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 text-slate-600 disabled:opacity-50"
              disabled={adSetPageSafe <= 1}
              onClick={() => setAdSetPage((p) => Math.max(1, p - 1))}
            >
              Trang trước
            </button>
            <span className="text-xs text-slate-500">Trang {adSetPageSafe}/{adSetTotalPages}</span>
            <button
              type="button"
              className="px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 text-slate-600 disabled:opacity-50"
              disabled={adSetPageSafe >= adSetTotalPages}
              onClick={() => setAdSetPage((p) => Math.min(adSetTotalPages, p + 1))}
            >
              Trang sau
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function AdsPerformanceTable({ rows, totalRows, totals, activeAccounts, fromDate, toDate, selectedCampaign, currentPage, totalPages, onPageChange, pageSize, sortField, sortDir, onSortToggle, highlightedRowKeys, onToggleHighlight, activeAdView, onApplyView, onClearView, groupByAdSet = false, onGroupByAdSetChange }) {
  const [debugData, setDebugData] = useState(null)
  const [debugLoading, setDebugLoading] = useState(false)
  const [showDebug, setShowDebug] = useState(false)
  const isStaff = isStaffUser(useAuthStore((s) => s.user))
  const [selectedAdIds, setSelectedAdIds] = useState([])
  const [orderModal, setOrderModal] = useState(null)
  const [noteModal, setNoteModal] = useState(null)
  const [chartModal, setChartModal] = useState(null)
  const [viewModalOpen, setViewModalOpen] = useState(false)

  const toggleAd = (key) => setSelectedAdIds(prev => prev.includes(key) ? prev.filter(x => x !== key) : [...prev, key])
  const allAdsChecked = rows.length > 0 && rows.every(r => selectedAdIds.includes(r._rowKey))
  const someAdsChecked = selectedAdIds.length > 0

  const adIdsOnPage = useMemo(() => rows.map((r) => r.adId).filter(Boolean), [rows])
  const { data: noteCounts = {} } = useQuery({
    queryKey: ['ad-note-counts', adIdsOnPage],
    queryFn: () => getAdNoteCounts(adIdsOnPage).then((r) => r.data?.data || {}),
    enabled: adIdsOnPage.length > 0,
    staleTime: 30_000,
  })

  const queryClient = useQueryClient()
  const { data: budgetSchedules = {} } = useQuery({
    queryKey: ['budget-schedules'],
    queryFn: () => getBudgetSchedules().then((r) =>
      Object.fromEntries((r.data?.data || []).map((s) => [s.objectId, s]))),
    staleTime: 60_000,
  })
  const { data: savedViews = [] } = useQuery({
    queryKey: ['ad-saved-views'],
    queryFn: () => getAdSavedViews().then((r) => r.data?.data || []),
    staleTime: 30_000,
  })

  const createViewMutation = useMutation({
    mutationFn: ({ name, adKeys }) => createAdSavedView(name, adKeys),
    onSuccess: (res) => {
      queryClient.setQueryData(['ad-saved-views'], (old) => [res.data?.data, ...(old || [])])
      toast.success('Đã lưu chế độ xem')
    },
    onError: () => toast.error('Không thể lưu chế độ xem'),
  })

  const deleteViewMutation = useMutation({
    mutationFn: (id) => deleteAdSavedView(id),
    onSuccess: (_res, id) => {
      queryClient.setQueryData(['ad-saved-views'], (old) => (old || []).filter((v) => v.id !== id))
      if (activeAdView?.id === id) onClearView()
      toast.success('Đã xóa chế độ xem')
    },
    onError: () => toast.error('Không thể xóa chế độ xem'),
  })

  const formatCurrency = (value) => new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
    maximumFractionDigits: 0,
  }).format(Number(value || 0))

  const formatNumber = (value) => new Intl.NumberFormat('vi-VN').format(Number(value || 0))

  const formatPercent = (value) => {
    const num = Number(value || 0)
    return num > 0 ? `${num.toFixed(1)}%` : '-'
  }

  const loadDebugData = async () => {
    if (!activeAccounts || activeAccounts.length === 0) return
    setDebugLoading(true)
    setShowDebug(true)
    try {
      const account = activeAccounts[0]
      const dataSourceId = account?.dataSourceId || account?.id
      const adAccountId = account?.externalAccountId || account?.accountId
      const res = await getMetaAdsDebug({
        dataSourceId,
        adAccountId,
        from: fromDate,
        to: toDate,
        campaignId: selectedCampaign?.id || '',
      })
      setDebugData(res.data?.data || null)
    } catch (e) {
      setDebugData({ error: e?.response?.data?.message || e.message || 'Lỗi tải dữ liệu debug' })
    } finally {
      setDebugLoading(false)
    }
  }

  const columns = [
    { field: 'adName', label: 'Quảng cáo', align: 'left', defaultWidth: 220 },
    { field: 'adAccountName', label: 'Tài khoản quảng cáo', align: 'left', defaultWidth: 180 },
    { field: 'createdDate', label: 'Ngày tạo', align: 'left', defaultWidth: 110 },
    { field: 'delivery', label: 'Phân phối', align: 'left', defaultWidth: 130 },
    { field: 'budget', label: 'Ngân sách', defaultWidth: 130 },
    { field: 'spend', label: 'Số tiền đã chi tiêu', defaultWidth: 150 },
    { field: 'impressions', label: 'Lượt hiển thị', defaultWidth: 130 },
    { field: 'cpm', label: 'CPM', defaultWidth: 100 },
    { field: 'ctr', label: 'CTR', defaultWidth: 90 },
    { field: 'frequency', label: 'Tần suất', defaultWidth: 100 },
    { field: 'comments', label: 'Bình luận', defaultWidth: 100 },
    { field: 'messageContacts', label: 'Tin nhắn mới', defaultWidth: 110 },
    { field: 'costPerMessage', label: 'Chi phí tin nhắn mới', defaultWidth: 150 },
    { field: 'phoneCount', label: 'Số điện thoại mới', defaultWidth: 140 },
    { field: 'costPerPhone', label: 'Chi phí số điện thoại', defaultWidth: 150 },
    { field: 'phoneRate', label: 'Tỷ lệ ra SĐT', defaultWidth: 120 },
    { field: 'orderCount', label: 'Số Đơn Chốt', defaultWidth: 120 },
    { field: 'sales', label: 'Doanh số', defaultWidth: 130 },
    { field: 'profitOrderCount', label: 'Đơn Đã Gửi', defaultWidth: 120 },
    { field: 'orderProfit', label: 'Lợi nhuận đã nhận', defaultWidth: 150 },
    { field: 'costPerOrder', label: 'Chi phí/Đơn hàng', defaultWidth: 150 },
    { field: 'profitAfterAds', label: 'Lợi nhuận sau quảng cáo', defaultWidth: 180 },
    { field: 'postId', label: 'ID Bài viết', defaultWidth: 150 },
  ]
  const { widths, startResize } = useResizableColumns('smitgate-col-widths-ads', columns)
  // table-fixed with an implicit (auto) table width can still let the browser's
  // shrink-to-fit sizing fight back against a very long cell's content on some
  // engines. Pin the table to the exact sum of its column widths so resizing is
  // never influenced by what's inside a row.
  const adsTableWidth = 48 + 56 + columns.reduce((sum, c) => sum + (widths[c.field] || c.defaultWidth), 0) + 48 + 48 + 48

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 sm:grid-cols-8 gap-2">
        <StatCard label="Chi phí QC" value={formatCurrency(totals.totalSpend)} color="text-slate-800" />
        <StatCard label="Doanh Số" value={formatCurrency(totals.totalSales)} color="text-emerald-700" />
        <StatCard label="Tin nhắn" value={formatNumber(totals.totalMessageContacts)} color="text-violet-700" />
        <StatCard label="SĐT mới" value={formatNumber(totals.totalPhoneCount)} color="text-teal-700" />
        <StatCard label="Đơn hàng" value={formatNumber(totals.totalOrderCount)} color="text-blue-700" />
        <StatCard label="Đã gửi" value={formatNumber(totals.totalProfitOrderCount)} color="text-indigo-700" />
        <StatCard label="LN đã nhận" value={formatCurrency(totals.totalOrderProfit)} color="text-slate-800" />
        <StatCard label="LN sau QC" value={formatCurrency(totals.totalProfitAfterAds)} color="text-slate-800" />
      </div>
      <div className="grid grid-cols-3 sm:grid-cols-8 gap-2">
        <StatCard label="Tổng ngân sách trong ngày" value={formatCurrency(totals.totalDailyBudget)} color="text-amber-700" />
        <StatCard
          label="Chi phí TB / tin nhắn"
          value={totals.totalMessageContacts > 0 ? formatCurrency(totals.totalSpend / totals.totalMessageContacts) : '-'}
          color="text-violet-700"
        />
        <StatCard
          label="Chi phí / SĐT"
          value={totals.totalPhoneCount > 0 ? formatCurrency(totals.totalSpend / totals.totalPhoneCount) : '-'}
          color="text-teal-700"
        />
      </div>

      {/* Debug: Xem dữ liệu gốc từ Meta (admin only) */}
      {!isStaff && <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={loadDebugData}
          disabled={debugLoading || !activeAccounts?.length}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 disabled:opacity-50"
        >
          <Bug size={14} />
          {debugLoading ? 'Đang tải...' : 'Xem dữ liệu gốc Meta API'}
        </button>
        {showDebug && (
          <button
            type="button"
            onClick={() => setShowDebug(false)}
            className="px-2 py-1.5 rounded-lg text-xs text-slate-500 border border-slate-200 hover:bg-slate-50"
          >
            Ẩn
          </button>
        )}
      </div>}

      {showDebug && debugData && (
        <DebugInsightsPanel data={debugData} loading={debugLoading} />
      )}

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 flex items-center gap-3 bg-slate-50/80 flex-wrap">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-700">
            <Megaphone size={16} />
            <span>Bảng hiệu suất quảng cáo chi tiết</span>
          </div>
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-medium">
            <button type="button" onClick={() => onGroupByAdSetChange?.(false)}
              className={`px-2.5 py-1 rounded-md ${!groupByAdSet ? 'bg-blue-500 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
              Danh sách
            </button>
            <button type="button" onClick={() => onGroupByAdSetChange?.(true)}
              className={`px-2.5 py-1 rounded-md ${groupByAdSet ? 'bg-blue-500 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
              Theo nhóm QC
            </button>
          </div>
          {someAdsChecked && (
            <span className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-violet-50 text-violet-700 border border-violet-100">
              Đã chọn {selectedAdIds.length} quảng cáo
            </span>
          )}
          <button type="button" onClick={() => setSelectedAdIds(rows.map(r => r._rowKey))} className="px-2.5 py-1 rounded-lg text-xs font-medium border border-slate-200 text-slate-600 hover:bg-slate-100">Chọn tất cả</button>
          {someAdsChecked && <button type="button" onClick={() => setSelectedAdIds([])} className="px-2.5 py-1 rounded-lg text-xs font-medium border border-slate-200 text-slate-600 hover:bg-slate-100">Bỏ chọn</button>}

          <span className="w-px h-5 bg-slate-200 mx-1" />

          <button
            type="button"
            onClick={() => setViewModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border border-slate-200 text-slate-600 hover:bg-slate-100"
          >
            <Bookmark size={13} /> Chế độ xem
          </button>

          {activeAdView && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-100">
              Đang xem: {activeAdView.name}
              <button type="button" onClick={onClearView} className="text-blue-400 hover:text-blue-700" title="Bỏ lọc">
                <X size={12} />
              </button>
            </span>
          )}

          <div className="flex-1" />

          {someAdsChecked && (
            <button
              type="button"
              onClick={() => setViewModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
            >
              <Bookmark size={13} /> Lưu thành chế độ xem
            </button>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="text-sm table-fixed" style={{ width: adsTableWidth, minWidth: adsTableWidth }}>
            <colgroup>
              <col style={{ width: 48 }} />
              <col style={{ width: 56 }} />
              {columns.map((c) => <col key={c.field} style={{ width: widths[c.field] }} />)}
              <col style={{ width: 48 }} />
              <col style={{ width: 48 }} />
              <col style={{ width: 48 }} />
            </colgroup>
            <thead className="sticky top-0 z-10">
              <tr className="bg-slate-100 text-slate-600">
                <th className="w-12 px-4 py-2.5 border-b border-slate-200">
                  <input
                    type="checkbox"
                    checked={allAdsChecked}
                    onChange={() => allAdsChecked ? setSelectedAdIds([]) : setSelectedAdIds(rows.map(r => r._rowKey))}
                    className="w-4 h-4 rounded"
                  />
                </th>
                <th className="w-14 px-2 py-2.5 border-b border-slate-200 text-center text-xs uppercase tracking-wide font-semibold">Tắt/B</th>
                {columns.map((c) => (
                  <SortableTh
                    key={c.field}
                    field={c.field}
                    label={c.label}
                    sortField={sortField}
                    sortDir={sortDir}
                    onToggle={onSortToggle}
                    align={c.align}
                    width={widths[c.field]}
                    onResizeStart={startResize}
                  />
                ))}
                <th className="w-12 px-2 py-2.5 border-b border-slate-200 text-center text-xs uppercase tracking-wide font-semibold" title="Ghi chú">
                  <StickyNote size={14} className="inline-block text-slate-400" />
                </th>
                <th className="w-12 px-2 py-2.5 border-b border-slate-200 text-center text-xs uppercase tracking-wide font-semibold" title="Đánh dấu hàng">
                  <Palette size={14} className="inline-block text-slate-400" />
                </th>
                <th className="w-12 px-2 py-2.5 border-b border-slate-200 text-center text-xs uppercase tracking-wide font-semibold" title="Biểu đồ chỉ số">
                  <LineChartIcon size={14} className="inline-block text-slate-400" />
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={columns.length + 5} className="px-4 py-10 text-center text-gray-400">
                    Không có dữ liệu quảng cáo theo bộ lọc hiện tại
                  </td>
                </tr>
              ) : (
                rows.map((row, rowIdx) => {
                  const revenue = Number(row.sales || 0)
                  const spend = Number(row.spend || 0)
                  const orderProfit = Number(row.orderProfit || 0)
                  const profitAfterAds = orderProfit - spend
                  const messages = Number(row.messageContacts || 0)
                  const phones = Number(row.phoneCount || 0)
                  const costPerMessage = messages > 0 ? spend / messages : 0
                  const costPerPhone = phones > 0 ? spend / phones : 0
                  const phoneRate = messages > 0 ? (phones / messages) * 100 : 0
                  const isChecked = selectedAdIds.includes(row._rowKey)
                  const isHighlighted = highlightedRowKeys.includes(row._rowKey)
                  const g = groupByAdSet ? row._group : null
                  const gColor = g ? ADSET_GROUP_COLORS[g.index % ADSET_GROUP_COLORS.length] : null
                  // Header row at the start of each group (also when a group continues from the previous page)
                  const showGroupHead = g && (g.pos === 0 || rowIdx === 0)
                  const groupBg = gColor ? (isChecked ? 'bg-blue-100/70' : gColor.row) : (isChecked ? 'bg-blue-50/70' : '')
                  return (
                    <Fragment key={row._rowKey}>
                    {showGroupHead && (
                      <tr className={`${gColor.head} border-t-2 border-white`}>
                        <td colSpan={columns.length + 5} className={`px-4 py-1.5 text-xs border-l-4 ${gColor.bar}`}>
                          <span className="font-semibold">{row.adSetName || '(Không rõ nhóm)'}</span>
                          <span className="font-mono opacity-60 ml-2">{row.adSetId || ''}</span>
                          <span className="ml-3 opacity-80">{g.size} quảng cáo{g.pos > 0 ? ' (tiếp)' : ''}</span>
                          <span className="ml-3">Chi {formatCurrency(g.total.spend)}</span>
                          <span className="ml-3">Tin nhắn {formatNumber(g.total.messages)}</span>
                          <span className="ml-3">SĐT {formatNumber(g.total.phones)}{g.total.phones > 0 ? ` (${formatCurrency(g.total.spend / g.total.phones)}/SĐT)` : ''}</span>
                          <span className="ml-3">Đơn {formatNumber(g.total.orders)}{g.total.orders > 0 ? ` (${formatCurrency(g.total.spend / g.total.orders)}/đơn)` : ''}</span>
                          <span className="ml-3">Doanh số {formatCurrency(g.total.sales)}</span>
                        </td>
                      </tr>
                    )}
                    <tr
                      className={`border-b border-slate-100 hover:bg-cyan-50/40 transition-colors ${gColor ? `border-l-4 ${gColor.bar}` : ''} ${isHighlighted ? 'bg-amber-200/80 hover:bg-amber-200/80' : groupBg}`}
                    >
                      <td className="px-4 py-2.5 align-top">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleAd(row._rowKey)}
                          className="w-4 h-4 rounded"
                        />
                      </td>
                      <td className="px-2 py-2.5 align-top text-center">
                        <MetaToggle
                          objectId={row.adId}
                          dataSourceId={row.dataSourceId}
                          status={row.configuredStatus || row.delivery}
                          name={row.adName}
                        />
                      </td>
                      <td className="px-4 py-2.5 text-slate-700 align-top overflow-hidden">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {row.thumbnailUrl ? (
                            <img
                              src={row.thumbnailUrl}
                              alt=""
                              className="w-10 h-10 rounded-lg object-cover shrink-0 border border-slate-200"
                              loading="lazy"
                            />
                          ) : (
                            <div className="w-10 h-10 rounded-lg bg-slate-100 shrink-0 flex items-center justify-center">
                              <Megaphone size={14} className="text-slate-300" />
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-slate-800 truncate" title={row.adName || ''}>{row.adName || '-'}</div>
                            <div className="text-xs text-slate-400 font-mono mt-0.5 truncate">{row.adId || '-'}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700 align-top overflow-hidden">
                        <div className="font-medium text-slate-800 truncate" title={row.adAccountName || ''}>{row.adAccountName || '-'}</div>
                        <div className="font-mono text-xs text-slate-500 mt-0.5 truncate">{row.adAccountId || '-'}</div>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700 align-top whitespace-nowrap">
                        {row.createdDate ? new Date(row.createdDate).toLocaleDateString('vi-VN') : '-'}
                      </td>
                      <td className="px-4 py-2.5 align-top whitespace-nowrap"><DeliveryStatus status={row.delivery} /></td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">
                        {(() => {
                          // CBO: the budget lives on the campaign, not the ad set
                          const budgetOwnerId = String(row.budgetSource || '').startsWith('CAMPAIGN')
                            ? row.campaignId
                            : (row.adSetId || row.adId)
                          return (
                            <EditableBudget
                              objectId={budgetOwnerId}
                              dataSourceId={row.dataSourceId}
                              currentBudget={row.budget}
                              isDaily={row.budgetSource === 'ADSET_DAILY' || row.budgetSource === 'CAMPAIGN_DAILY'}
                              schedule={budgetSchedules[budgetOwnerId]}
                            />
                          )
                        })()}
                      </td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top font-medium">{formatCurrency(spend)}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">{formatNumber(row.impressions)}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">{Number(row.impressions || 0) > 0 ? formatCurrency(spend / Number(row.impressions) * 1000) : '-'}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">{Number(row.impressions || 0) > 0 ? (Number(row.clicks || 0) / Number(row.impressions) * 100).toFixed(2) + '%' : '-'}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">{Number(row.reach || 0) > 0 ? (Number(row.impressions || 0) / Number(row.reach)).toFixed(2) : '-'}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">{formatNumber(row.comments)}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">{formatNumber(messages)}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">{messages > 0 ? formatCurrency(costPerMessage) : '-'}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">{formatNumber(phones)}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">{phones > 0 ? formatCurrency(costPerPhone) : '-'}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top">{formatPercent(phoneRate)}</td>
                      <td className="px-4 py-2.5 text-right text-blue-700 align-top font-medium">
                        <span className="inline-flex items-center gap-1.5 justify-end">
                          {formatNumber(row.orderCount)}
                          {Number(row.orderCount || 0) > 0 && (
                            <button
                              type="button"
                              title="Xem chi tiết đơn hàng"
                              onClick={() => setOrderModal({ adId: row.adId, adName: row.adName, profitOnly: false, title: 'Số Đơn Chốt' })}
                              className="text-slate-400 hover:text-blue-600"
                            >
                              <Eye size={14} />
                            </button>
                          )}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right text-emerald-700 align-top font-medium">{formatCurrency(revenue)}</td>
                      <td className="px-4 py-2.5 text-right text-blue-700 align-top font-medium">
                        <span className="inline-flex items-center gap-1.5 justify-end">
                          {formatNumber(row.profitOrderCount)}
                          {Number(row.profitOrderCount || 0) > 0 && (
                            <button
                              type="button"
                              title="Xem chi tiết đơn hàng"
                              onClick={() => setOrderModal({ adId: row.adId, adName: row.adName, profitOnly: true, title: 'Đơn Đã Gửi' })}
                              className="text-slate-400 hover:text-blue-600"
                            >
                              <Eye size={14} />
                            </button>
                          )}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top font-medium">{formatCurrency(orderProfit)}</td>
                      <td className="px-4 py-2.5 text-right text-orange-700 align-top font-medium">{Number(row.orderCount || 0) > 0 ? formatCurrency(spend / Number(row.orderCount)) : '-'}</td>
                      <td className="px-4 py-2.5 text-right text-slate-700 align-top font-medium">{formatCurrency(profitAfterAds)}</td>
                      <td className="px-4 py-2.5 text-slate-700 align-top font-mono text-xs">{row.postId || '-'}</td>
                      <td className="px-2 py-2.5 align-top text-center">
                        <button
                          type="button"
                          title="Ghi chú"
                          onClick={() => setNoteModal({ adId: row.adId, adName: row.adName })}
                          className={`relative p-1.5 rounded-lg border transition-colors ${Number(noteCounts[row.adId] || 0) > 0 ? 'bg-blue-50 border-blue-200 text-blue-600' : 'border-slate-200 text-slate-400 hover:bg-slate-100 hover:text-slate-600'}`}
                        >
                          <StickyNote size={14} />
                          {Number(noteCounts[row.adId] || 0) > 0 && (
                            <span className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-blue-600 text-white text-[9px] leading-[14px] font-semibold">
                              {Number(noteCounts[row.adId]) > 9 ? '9+' : noteCounts[row.adId]}
                            </span>
                          )}
                        </button>
                      </td>
                      <td className="px-2 py-2.5 align-top text-center">
                        <button
                          type="button"
                          title={isHighlighted ? 'Bỏ đánh dấu hàng' : 'Đánh dấu hàng (tô vàng)'}
                          onClick={() => onToggleHighlight(row._rowKey)}
                          className={`p-1.5 rounded-lg border transition-colors ${isHighlighted ? 'bg-amber-400 border-amber-500 text-white' : 'border-slate-200 text-slate-400 hover:bg-slate-100 hover:text-slate-600'}`}
                        >
                          <Palette size={14} />
                        </button>
                      </td>
                      <td className="px-2 py-2.5 align-top text-center">
                        <button
                          type="button"
                          title="Xem biểu đồ chỉ số"
                          onClick={() => setChartModal({ adId: row.adId, adName: row.adName, dataSourceId: row.dataSourceId })}
                          className="p-1.5 rounded-lg border border-slate-200 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors"
                        >
                          <LineChartIcon size={14} />
                        </button>
                      </td>
                    </tr>
                    </Fragment>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {totalRows > 0 && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between px-1">
          <div className="text-xs text-slate-500">
            Hiển thị {(currentPage - 1) * pageSize + 1}-{Math.min(currentPage * pageSize, totalRows)} / {totalRows} quảng cáo
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 text-slate-600 disabled:opacity-50"
              disabled={currentPage <= 1}
              onClick={() => onPageChange(currentPage - 1)}
            >
              Trang trước
            </button>
            <span className="text-xs text-slate-500">Trang {currentPage}/{totalPages}</span>
            <button
              type="button"
              className="px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 text-slate-600 disabled:opacity-50"
              disabled={currentPage >= totalPages}
              onClick={() => onPageChange(currentPage + 1)}
            >
              Trang sau
            </button>
          </div>
        </div>
      )}

      {orderModal && (
        <OrderListModal
          adId={orderModal.adId}
          adName={orderModal.adName}
          title={orderModal.title}
          profitOnly={orderModal.profitOnly}
          fromDate={fromDate}
          toDate={toDate}
          onClose={() => setOrderModal(null)}
        />
      )}

      {noteModal && (
        <AdNoteModal
          adId={noteModal.adId}
          adName={noteModal.adName}
          onClose={() => setNoteModal(null)}
        />
      )}

      {chartModal && (
        <AdChartModal
          adId={chartModal.adId}
          adName={chartModal.adName}
          dataSourceId={chartModal.dataSourceId}
          onClose={() => setChartModal(null)}
        />
      )}

      {viewModalOpen && (
        <AdViewModal
          savedViews={savedViews}
          selectedAdIds={selectedAdIds}
          activeAdView={activeAdView}
          onApply={(view) => { onApplyView(view); setSelectedAdIds(view.adKeys); setViewModalOpen(false) }}
          onSave={(name) => createViewMutation.mutate({ name, adKeys: selectedAdIds })}
          onDelete={(id) => deleteViewMutation.mutate(id)}
          isSaving={createViewMutation.isPending}
          onClose={() => setViewModalOpen(false)}
        />
      )}
    </div>
  )
}

const REVIEW_STATUS_OPTIONS = [
  { value: 'PENDING', label: 'Đang chờ' },
  { value: 'SHIPPING', label: 'Đang Vận Chuyển' },
  { value: 'DONE', label: 'Hoàn Thành' },
  { value: 'CANCELLED', label: 'Hủy' },
]

const REVIEW_STATUS_STYLES = {
  PENDING: 'bg-white text-slate-700 border-slate-200',
  SHIPPING: 'bg-orange-500 text-white border-orange-500',
  DONE: 'bg-emerald-500 text-white border-emerald-500',
  CANCELLED: 'bg-red-500 text-white border-red-500',
}

function OrderListModal({ adId, adName, title, profitOnly, fromDate, toDate, onClose }) {
  const queryClient = useQueryClient()
  const queryKey = ['ordersByAd', adId, fromDate, toDate, profitOnly]
  const { data, isLoading, error } = useQuery({
    queryKey,
    queryFn: () => getOrdersByAd(adId, fromDate, toDate, profitOnly),
    enabled: !!adId,
  })

  const orders = data?.data?.data?.items || []
  const [noteDrafts, setNoteDrafts] = useState({})

  const applyOrderUpdate = (orderId, updated) => {
    queryClient.setQueryData(queryKey, (old) => {
      if (!old?.data?.data?.items) return old
      return {
        ...old,
        data: {
          ...old.data,
          data: {
            ...old.data.data,
            items: old.data.data.items.map((o) => (o.id === orderId ? { ...o, ...updated } : o)),
          },
        },
      }
    })
  }

  const reviewMutation = useMutation({
    mutationFn: ({ orderId, updates }) => updateOrderReview(orderId, updates),
    onSuccess: (res, variables) => applyOrderUpdate(variables.orderId, res.data?.data || {}),
    onError: () => toast.error('Không thể lưu thay đổi'),
  })

  const handleStatusChange = (orderId, reviewStatus) => {
    reviewMutation.mutate({ orderId, updates: { reviewStatus } })
  }

  const handleNoteBlur = (orderId, originalNote) => {
    const draft = noteDrafts[orderId]
    if (draft === undefined || draft === (originalNote || '')) return
    reviewMutation.mutate({ orderId, updates: { note: draft } })
  }

  const formatCurrency = (value) => new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
    maximumFractionDigits: 0,
  }).format(Number(value || 0))

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl p-6 w-full max-w-4xl mx-4 max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4 mb-3">
          <div>
            <div className="text-sm font-semibold text-slate-800">{title} — {adName || adId}</div>
            <div className="text-xs text-slate-400 font-mono mt-0.5">{adId}</div>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600 text-lg leading-none">×</button>
        </div>

        <div className="overflow-auto flex-1 -mx-2">
          {isLoading ? (
            <div className="text-center text-slate-400 py-8 text-sm">Đang tải...</div>
          ) : error ? (
            <div className="text-center text-red-500 py-8 text-sm">Không thể tải danh sách đơn hàng</div>
          ) : orders.length === 0 ? (
            <div className="text-center text-slate-400 py-8 text-sm">Không có đơn hàng</div>
          ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-slate-50">
                <tr className="text-slate-500 text-xs uppercase tracking-wide">
                  <th className="px-2 py-2 text-left">Mã đơn</th>
                  <th className="px-2 py-2 text-left">Khách hàng</th>
                  <th className="px-2 py-2 text-left">SĐT</th>
                  <th className="px-2 py-2 text-left">Trạng thái</th>
                  <th className="px-2 py-2 text-right">Doanh số</th>
                  <th className="px-2 py-2 text-right">Lợi Nhuận</th>
                  <th className="px-2 py-2 text-left">Ngày đặt</th>
                  <th className="px-2 py-2 text-left">Ghi chú</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id} className="border-t border-slate-100">
                    <td className="px-2 py-2 font-mono text-xs text-slate-600">{o.orderId || '-'}</td>
                    <td className="px-2 py-2 text-slate-700">{o.customerName || '-'}</td>
                    <td className="px-2 py-2 text-slate-700">{o.customerPhone || '-'}</td>
                    <td className="px-2 py-2">
                      <select
                        value={o.reviewStatus || 'PENDING'}
                        onChange={(e) => handleStatusChange(o.id, e.target.value)}
                        className={`text-xs border rounded-lg px-1.5 py-1 font-medium ${REVIEW_STATUS_STYLES[o.reviewStatus || 'PENDING'] || REVIEW_STATUS_STYLES.PENDING}`}
                      >
                        {REVIEW_STATUS_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-2 text-right text-emerald-700 font-medium">{formatCurrency(o.revenue)}</td>
                    <td className="px-2 py-2 text-right text-slate-700">{formatCurrency(o.orderProfit)}</td>
                    <td className="px-2 py-2 text-slate-600 whitespace-nowrap">{o.orderTime ? new Date(o.orderTime).toLocaleDateString('vi-VN') : '-'}</td>
                    <td className="px-2 py-2">
                      <input
                        type="text"
                        value={noteDrafts[o.id] ?? (o.note || '')}
                        onChange={(e) => setNoteDrafts((prev) => ({ ...prev, [o.id]: e.target.value }))}
                        onBlur={() => handleNoteBlur(o.id, o.note)}
                        placeholder="Ghi chú..."
                        className="w-full text-xs border border-slate-200 rounded-lg px-2 py-1"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  )
}

function AdNoteModal({ adId, adName, onClose }) {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState('')
  const queryKey = ['ad-notes', adId]

  const { data: notes = [], isLoading, error } = useQuery({
    queryKey,
    queryFn: () => getAdNotes(adId).then((r) => r.data?.data || []),
    enabled: !!adId,
  })

  const addNoteMutation = useMutation({
    mutationFn: (content) => addAdNote(adId, content),
    onSuccess: (res) => {
      const newNote = res.data?.data
      if (newNote) {
        queryClient.setQueryData(queryKey, (old) => [...(old || []), newNote])
      }
      queryClient.invalidateQueries({ queryKey: ['ad-note-counts'] })
      setDraft('')
    },
    onError: () => toast.error('Không thể lưu ghi chú'),
  })

  const handleSubmit = (e) => {
    e.preventDefault()
    const content = draft.trim()
    if (!content) return
    addNoteMutation.mutate(content)
  }

  const formatTime = (value) => {
    if (!value) return ''
    const d = new Date(value)
    if (Number.isNaN(d.getTime())) return ''
    const hh = String(d.getHours()).padStart(2, '0')
    const mm = String(d.getMinutes()).padStart(2, '0')
    const dd = String(d.getDate()).padStart(2, '0')
    const mo = String(d.getMonth() + 1).padStart(2, '0')
    const yyyy = d.getFullYear()
    return `${hh}:${mm} ${dd}/${mo}/${yyyy}`
  }

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl p-6 w-full max-w-lg mx-4 max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4 mb-3">
          <div>
            <div className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
              <StickyNote size={16} className="text-blue-600" />
              Ghi chú — {adName || adId}
            </div>
            <div className="text-xs text-slate-400 font-mono mt-0.5">{adId}</div>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600 text-lg leading-none">×</button>
        </div>

        <form onSubmit={handleSubmit} className="flex items-start gap-2 mb-4">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Thêm ghi chú mới..."
            rows={2}
            className="flex-1 text-sm border border-slate-200 rounded-lg px-3 py-2 resize-none focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400"
          />
          <button
            type="submit"
            disabled={!draft.trim() || addNoteMutation.isPending}
            className="px-3 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Thêm
          </button>
        </form>

        <div className="overflow-auto flex-1 -mx-2 px-2">
          {isLoading ? (
            <div className="text-center text-slate-400 py-8 text-sm">Đang tải...</div>
          ) : error ? (
            <div className="text-center text-red-500 py-8 text-sm">Không thể tải lịch sử ghi chú</div>
          ) : notes.length === 0 ? (
            <div className="text-center text-slate-400 py-8 text-sm">Chưa có ghi chú nào</div>
          ) : (
            <div className="space-y-3">
              {notes.map((n) => (
                <div key={n.id} className="border border-slate-100 rounded-lg px-3 py-2 bg-slate-50/60">
                  <div className="text-sm text-slate-700 whitespace-pre-wrap">
                    <span className="text-slate-400">{formatTime(n.createdAt)}:</span> {n.content}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

const AD_CHART_METRICS = [
  { key: 'spend', label: 'Số tiền đã chi tiêu', type: 'currency' },
  { key: 'cpm', label: 'CPM', type: 'currency' },
  { key: 'ctr', label: 'CTR', type: 'percent' },
  { key: 'frequency', label: 'Tần suất', type: 'decimal' },
  { key: 'comments', label: 'Bình luận', type: 'number' },
  { key: 'messageContacts', label: 'Tin nhắn', type: 'number' },
  { key: 'costPerMessage', label: 'Chi phí tin nhắn', type: 'currency' },
  { key: 'phoneCount', label: 'Số điện thoại', type: 'number' },
  { key: 'costPerPhone', label: 'Chi phí số điện thoại', type: 'currency' },
  { key: 'phoneRate', label: 'Tỷ lệ ra số', type: 'percent' },
  { key: 'orderCount', label: 'Số đơn', type: 'number' },
  { key: 'orderProfit', label: 'Lợi nhuận', type: 'currency' },
]

function buildAdChartMonthOptions() {
  const now = new Date()
  const opts = []
  for (let i = 0; i < 12; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    opts.push({
      value: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
      label: `Tháng ${d.getMonth() + 1}/${d.getFullYear()}`,
    })
  }
  return opts
}

function deriveAdChartDay(day) {
  const spend = Number(day?.spend || 0)
  const impressions = Number(day?.impressions || 0)
  const clicks = Number(day?.clicks || 0)
  const reach = Number(day?.reach || 0)
  const comments = Number(day?.comments || 0)
  const messageContacts = Number(day?.messageContacts || 0)
  const phoneCount = Number(day?.phoneCount || 0)
  const orderCount = Number(day?.orderCount || 0)
  const orderProfit = Number(day?.orderProfit || 0)
  return {
    spend,
    cpm: impressions > 0 ? (spend / impressions) * 1000 : 0,
    ctr: impressions > 0 ? (clicks / impressions) * 100 : 0,
    frequency: reach > 0 ? impressions / reach : 0,
    comments,
    messageContacts,
    costPerMessage: messageContacts > 0 ? spend / messageContacts : 0,
    phoneCount,
    costPerPhone: phoneCount > 0 ? spend / phoneCount : 0,
    phoneRate: messageContacts > 0 ? (phoneCount / messageContacts) * 100 : 0,
    orderCount,
    orderProfit,
  }
}

function AdChartModal({ adId, adName, dataSourceId, onClose }) {
  const monthOptions = useMemo(() => buildAdChartMonthOptions(), [])
  const [selectedMonth, setSelectedMonth] = useState(monthOptions[0]?.value || '')
  const [selectedMetric, setSelectedMetric] = useState('spend')

  const { from, to } = useMemo(() => {
    const [year, month] = selectedMonth.split('-').map(Number)
    if (!year || !month) return { from: '', to: '' }
    const pad = (n) => String(n).padStart(2, '0')
    const today = new Date()
    const isCurrentMonth = year === today.getFullYear() && month === today.getMonth() + 1
    const lastDay = isCurrentMonth ? today.getDate() : new Date(year, month, 0).getDate()
    return {
      from: `${year}-${pad(month)}-01`,
      to: `${year}-${pad(month)}-${pad(lastDay)}`,
    }
  }, [selectedMonth])

  const { data: dailyRaw = [], isLoading, error } = useQuery({
    queryKey: ['ad-daily-metrics', adId, dataSourceId, from, to],
    queryFn: () => getMetaAdDaily(adId, dataSourceId, from, to).then((r) => r.data?.data || []),
    enabled: !!adId && !!dataSourceId && !!from && !!to,
  })

  const formatCurrency = (value) => new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
    maximumFractionDigits: 0,
  }).format(Number(value || 0))

  const formatMetricValue = (metric, value) => {
    const num = Number(value || 0)
    if (metric.type === 'currency') return formatCurrency(num)
    if (metric.type === 'percent') return `${num.toFixed(2)}%`
    if (metric.type === 'decimal') return num.toFixed(2)
    return new Intl.NumberFormat('vi-VN').format(num)
  }

  const activeMetric = AD_CHART_METRICS.find((m) => m.key === selectedMetric) || AD_CHART_METRICS[0]

  const { labels, values } = useMemo(() => {
    const byDate = new Map(dailyRaw.map((d) => [d.date, deriveAdChartDay(d)]))
    const [year, month] = selectedMonth.split('-').map(Number)
    if (!year || !month) return { labels: [], values: [] }
    const pad = (n) => String(n).padStart(2, '0')
    const today = new Date()
    const isCurrentMonth = year === today.getFullYear() && month === today.getMonth() + 1
    const lastDay = isCurrentMonth ? today.getDate() : new Date(year, month, 0).getDate()
    const lbls = []
    const vals = []
    for (let day = 1; day <= lastDay; day++) {
      const dateStr = `${year}-${pad(month)}-${pad(day)}`
      lbls.push(String(day))
      vals.push(Number(byDate.get(dateStr)?.[activeMetric.key] || 0))
    }
    return { labels: lbls, values: vals }
  }, [dailyRaw, selectedMonth, activeMetric])

  const chartData = {
    labels,
    datasets: [
      {
        label: activeMetric.label,
        data: values,
        borderColor: '#2563EB',
        backgroundColor: 'rgba(37, 99, 235, 0.12)',
        fill: true,
        tension: 0.3,
        pointRadius: 2,
        pointHoverRadius: 4,
        borderWidth: 2,
      },
    ],
  }

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { display: false },
      tooltip: {
        callbacks: {
          label: (ctx) => formatMetricValue(activeMetric, ctx.parsed.y),
        },
      },
    },
    scales: {
      x: { grid: { display: false } },
      y: {
        beginAtZero: true,
        ticks: {
          callback: (value) => formatMetricValue(activeMetric, value),
        },
      },
    },
  }

  const total = values.reduce((sum, v) => sum + v, 0)
  const avg = values.length > 0 ? total / values.length : 0

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl p-6 w-full max-w-6xl mx-4 max-h-[85vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4 mb-4">
          <div>
            <div className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
              <LineChartIcon size={16} className="text-blue-600" />
              Biểu đồ chỉ số — {adName || adId}
            </div>
            <div className="text-xs text-slate-400 font-mono mt-0.5">{adId}</div>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600 text-lg leading-none">×</button>
        </div>

        <div className="flex flex-wrap items-center gap-2 mb-4">
          <select
            value={selectedMetric}
            onChange={(e) => setSelectedMetric(e.target.value)}
            className="text-sm border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400"
          >
            {AD_CHART_METRICS.map((m) => (
              <option key={m.key} value={m.key}>{m.label}</option>
            ))}
          </select>
          <select
            value={selectedMonth}
            onChange={(e) => setSelectedMonth(e.target.value)}
            className="text-sm border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400"
          >
            {monthOptions.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
          {values.length > 0 && (
            <div className="ml-auto text-xs text-slate-500 flex items-center gap-3">
              <span>Tổng: <strong className="text-slate-700">{formatMetricValue(activeMetric, total)}</strong></span>
              <span>TB/ngày: <strong className="text-slate-700">{formatMetricValue(activeMetric, avg)}</strong></span>
            </div>
          )}
        </div>

        <div className="flex-1 min-h-[420px]">
          {isLoading ? (
            <div className="h-full flex items-center justify-center text-slate-400 text-sm">Đang tải dữ liệu...</div>
          ) : error ? (
            <div className="h-full flex items-center justify-center text-red-500 text-sm">Không thể tải dữ liệu biểu đồ</div>
          ) : values.every((v) => v === 0) ? (
            <div className="h-full flex items-center justify-center text-slate-400 text-sm">Không có dữ liệu trong tháng này</div>
          ) : (
            <Line data={chartData} options={chartOptions} />
          )}
        </div>
      </div>
    </div>
  )
}

function AdViewModal({ savedViews, selectedAdIds, activeAdView, onApply, onSave, onDelete, isSaving, onClose }) {
  const [name, setName] = useState('')

  const handleSave = (e) => {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed || selectedAdIds.length === 0) return
    onSave(trimmed)
    setName('')
  }

  const formatTime = (value) => {
    if (!value) return ''
    const d = new Date(value)
    if (Number.isNaN(d.getTime())) return ''
    return d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' })
  }

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl p-6 w-full max-w-lg mx-4 max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4 mb-3">
          <div className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
            <Bookmark size={16} className="text-blue-600" />
            Chế độ xem tùy chỉnh
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600 text-lg leading-none">×</button>
        </div>

        <form onSubmit={handleSave} className="mb-4">
          <label className="text-xs font-medium text-gray-600 mb-1.5 block">
            Lưu {selectedAdIds.length} quảng cáo đang chọn thành chế độ xem mới
          </label>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ví dụ: Tùy chọn xem 1"
              className="flex-1 text-sm border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400"
            />
            <button
              type="submit"
              disabled={!name.trim() || selectedAdIds.length === 0 || isSaving}
              className="px-3 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Lưu
            </button>
          </div>
          {selectedAdIds.length === 0 && (
            <div className="text-xs text-amber-600 mt-1.5">Hãy tích chọn quảng cáo ở bảng trước khi lưu.</div>
          )}
        </form>

        <div className="text-xs font-medium text-gray-600 mb-2">Các chế độ xem đã lưu</div>
        <div className="overflow-auto flex-1 -mx-2 px-2">
          {savedViews.length === 0 ? (
            <div className="text-center text-slate-400 py-8 text-sm">Chưa có chế độ xem nào được lưu</div>
          ) : (
            <div className="space-y-2">
              {savedViews.map((v) => (
                <div
                  key={v.id}
                  className={`flex items-center justify-between gap-2 border rounded-lg px-3 py-2 ${activeAdView?.id === v.id ? 'border-blue-300 bg-blue-50/60' : 'border-slate-100 bg-slate-50/60'}`}
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-800 truncate">{v.name}</div>
                    <div className="text-xs text-slate-400">{v.adKeys.length} quảng cáo · {formatTime(v.createdAt)}</div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onApply(v)}
                      className="px-2.5 py-1 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-700"
                    >
                      Áp dụng
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(v.id)}
                      title="Xóa chế độ xem"
                      className="p-1.5 rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// Click-to-edit cell for manually entered billing info (Meta's API doesn't expose it)
function EditableBillingCell({ accountId, field, value, inputType, display, className = '', readOnly = false }) {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const mutation = useMutation({
    mutationFn: (next) => updateAdAccountBilling(accountId, { [field]: next === '' ? null : next }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['meta-selected-accounts'] })
      setEditing(false)
    },
    onError: (err) => toast.error(err?.response?.data?.message || 'Không lưu được'),
  })

  if (readOnly) {
    return value == null || value === '' ? '—' : <span className={className}>{display}</span>
  }

  if (editing) {
    const save = () => {
      if (draft === String(value ?? '')) setEditing(false)
      else mutation.mutate(draft)
    }
    return (
      <input
        type={inputType}
        autoFocus
        value={draft}
        min={inputType === 'number' ? 0 : undefined}
        disabled={mutation.isPending}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') save()
          if (e.key === 'Escape') setEditing(false)
        }}
        className="w-36 px-2 py-1 border border-blue-300 rounded text-xs"
      />
    )
  }
  return (
    <button
      type="button"
      title="Bấm để nhập"
      onClick={() => {
        setDraft(value == null ? '' : String(value))
        setEditing(true)
      }}
      className={`text-left hover:underline decoration-dotted ${className}`}
    >
      {value == null || value === '' ? <span className="text-slate-400">+ Nhập</span> : display}
    </button>
  )
}

function MetricCard({ label, value, icon: Icon, color }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-500">{label}</span>
        <span className={`w-7 h-7 rounded-lg flex items-center justify-center ${color}`}>
          <Icon size={14} />
        </span>
      </div>
      <div className="mt-2 text-lg font-semibold text-slate-800">{value}</div>
    </div>
  )
}

function StateWrapper({ loading, error, loadingText, children }) {
  if (loading) return <LoadingBox text={loadingText} />
  if (error) return <WarningBox text={error?.response?.data?.message || 'Không thể tải dữ liệu từ Meta'} />
  return children
}

function LoadingBox({ text }) {
  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-8 text-sm text-gray-500">
      {text}
    </div>
  )
}

function WarningBox({ text }) {
  return (
    <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800 flex items-center gap-2">
      <AlertCircle size={16} />
      <span>{text}</span>
    </div>
  )
}

function CascadingFilterDropdown({ items, selectedIds, onToggle, onSelectAll, onClearAll, onClose, search, onSearchChange }) {
  const filtered = items.filter(item => {
    const text = `${item.name || ''} ${item.subtext || ''} ${item.key || ''}`.toLowerCase()
    return text.includes((search || '').toLowerCase())
  })

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div className="absolute top-full left-0 z-50 w-[420px] bg-white rounded-b-xl rounded-br-xl shadow-2xl border border-slate-200 border-t-0 overflow-hidden" style={{ marginTop: '-1px' }}>
        {/* Search */}
        <div className="p-3 bg-slate-50/80 border-b border-slate-100">
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Tìm kiếm..."
              className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400 focus:border-blue-400"
              autoFocus
            />
          </div>
          <div className="flex items-center gap-3 mt-2.5">
            <button
              type="button"
              onClick={onSelectAll}
              className="text-xs font-medium text-blue-600 hover:text-blue-800 transition-colors"
            >
              Chọn tất cả
            </button>
            <span className="text-slate-300">|</span>
            <button
              type="button"
              onClick={onClearAll}
              className="text-xs font-medium text-slate-500 hover:text-slate-700 transition-colors"
            >
              Bỏ chọn tất cả
            </button>
            <span className="ml-auto text-xs text-slate-400 font-medium">
              {selectedIds.length}/{items.length} đã chọn
            </span>
          </div>
        </div>

        {/* Items list */}
        <div className="max-h-80 overflow-y-auto overscroll-contain">
          {filtered.length === 0 ? (
            <div className="px-4 py-8 text-sm text-slate-400 text-center">
              Không tìm thấy kết quả
            </div>
          ) : (
            filtered.map((item) => {
              const isSelected = selectedIds.includes(item.key)
              return (
                <label
                  key={item.key}
                  className={`flex items-center gap-3 px-4 py-2.5 cursor-pointer border-b border-slate-50 transition-colors ${
                    isSelected ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="relative shrink-0">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => onToggle(item.key)}
                      className="sr-only peer"
                    />
                    <div className={`w-5 h-5 rounded-md border-2 flex items-center justify-center transition-all ${
                      isSelected
                        ? 'bg-blue-500 border-blue-500'
                        : 'border-slate-300 bg-white peer-hover:border-blue-400'
                    }`}>
                      {isSelected && (
                        <svg className="w-3 h-3 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                        </svg>
                      )}
                    </div>
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className={`text-sm truncate ${isSelected ? 'font-semibold text-slate-800' : 'font-medium text-slate-700'}`}>{item.name}</div>
                    {item.subtext && (
                      <div className="text-xs text-slate-400 font-mono truncate mt-0.5">{item.subtext}</div>
                    )}
                  </div>
                  {item.status && (
                    <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold uppercase tracking-wider shrink-0 ${
                      (item.status || '').toUpperCase() === 'ACTIVE'
                        ? 'bg-emerald-100 text-emerald-700'
                        : (item.status || '').toUpperCase() === 'PAUSED'
                        ? 'bg-amber-100 text-amber-700'
                        : 'bg-slate-100 text-slate-500'
                    }`}>
                      {item.status}
                    </span>
                  )}
                </label>
              )
            })
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-slate-100 bg-slate-50/60 flex items-center justify-between">
          <span className="text-xs text-slate-400">
            {filtered.length === items.length ? `${items.length} mục` : `${filtered.length}/${items.length} mục`}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="text-xs font-medium text-blue-600 hover:text-blue-800 px-3 py-1 rounded-md hover:bg-blue-50 transition-colors"
          >
            Đóng
          </button>
        </div>
      </div>
    </>
  )
}

function DebugInsightsPanel({ data, loading }) {
  const formatNumber = (value) => new Intl.NumberFormat('vi-VN').format(Number(value || 0))

  if (loading) {
    return (
      <div className="bg-amber-50 rounded-xl border border-amber-200 p-4 text-sm text-amber-800">
        Đang tải dữ liệu gốc từ Meta API...
      </div>
    )
  }

  if (data?.error) {
    return (
      <div className="bg-red-50 rounded-xl border border-red-200 p-4 text-sm text-red-800">
        Lỗi: {data.error}
      </div>
    )
  }

  const campaignRows = data?.campaignLevel || []
  const adRows = data?.adLevel || []

  return (
    <div className="bg-amber-50/50 rounded-2xl border border-amber-200 shadow-sm overflow-hidden">
      <div className="px-4 py-3 border-b border-amber-200 bg-amber-100/60">
        <h3 className="text-sm font-bold text-amber-900 flex items-center gap-2">
          <Bug size={16} />
          Dữ liệu gốc từ Meta API — So sánh Campaign-level vs Ad-level
        </h3>
        <p className="text-xs text-amber-700 mt-1">
          Tài khoản: {data?.adAccountId || '-'} | Từ {data?.from || '-'} đến {data?.to || '-'}
          {data?.campaignIdFilter ? ` | Campaign: ${data.campaignIdFilter}` : ''}
        </p>
      </div>

      {/* Summary comparison */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-4">
        <div className="rounded-xl border-2 border-green-300 bg-green-50 p-4">
          <div className="text-xs font-bold text-green-800 uppercase tracking-wide mb-2">
            Campaign-Level (SỐ CHÍNH XÁC — khớp Meta Ads Manager)
          </div>
          <div className="space-y-1">
            <div className="flex justify-between text-sm">
              <span className="text-green-700">Tin nhắn liên hệ:</span>
              <span className="font-bold text-green-900 text-lg">{formatNumber(data?.campaignLevel_totalMessageContacts)}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-green-700">Lead (tất cả loại):</span>
              <span className="font-bold text-green-900 text-lg">{formatNumber(data?.campaignLevel_totalLeads)}</span>
            </div>
          </div>
          <div className="mt-2 text-xs text-green-600 italic">
            Meta TỰ ĐỘNG deduplicate ở level campaign. 1 người nhắn qua 2 ads = chỉ đếm 1 lần.
          </div>
        </div>

        <div className="rounded-xl border-2 border-orange-300 bg-orange-50 p-4">
          <div className="text-xs font-bold text-orange-800 uppercase tracking-wide mb-2">
            Ad-Level (TỔNG mỗi ad cộng lại — CÓ THỂ BỊ TRÙNG)
          </div>
          <div className="space-y-1">
            <div className="flex justify-between text-sm">
              <span className="text-orange-700">Tin nhắn liên hệ:</span>
              <span className="font-bold text-orange-900 text-lg">{formatNumber(data?.adLevel_totalMessageContacts)}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-orange-700">Lead (tất cả loại):</span>
              <span className="font-bold text-orange-900 text-lg">{formatNumber(data?.adLevel_totalLeads)}</span>
            </div>
          </div>
          <div className="mt-2 text-xs text-orange-600 italic">
            Ad-level KHÔNG deduplicate. 1 người nhắn qua 2 ads = đếm 2 lần. Tổng luôn &gt;= campaign-level.
          </div>
        </div>
      </div>

      {/* Delta explanation */}
      {Number(data?.adLevel_totalMessageContacts || 0) > Number(data?.campaignLevel_totalMessageContacts || 0) && (
        <div className="mx-4 mb-4 px-3 py-2 rounded-lg bg-blue-50 border border-blue-200 text-sm text-blue-800">
          <strong>Chênh lệch:</strong> Ad-level ({formatNumber(data?.adLevel_totalMessageContacts)}) - Campaign-level ({formatNumber(data?.campaignLevel_totalMessageContacts)}) = <strong>{formatNumber(Number(data?.adLevel_totalMessageContacts || 0) - Number(data?.campaignLevel_totalMessageContacts || 0))}</strong> tin nhắn bị đếm trùng do 1 người nhắn qua nhiều quảng cáo.
        </div>
      )}

      {/* Campaign-level detail */}
      {campaignRows.length > 0 && (
        <div className="px-4 pb-4">
          <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wide mb-2">Chi tiết Campaign-Level (từ Meta API)</h4>
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="min-w-full text-xs">
              <thead>
                <tr className="bg-green-100 text-green-800">
                  <th className="text-left px-3 py-2 font-semibold">Campaign</th>
                  <th className="text-right px-3 py-2 font-semibold">Spend</th>
                  <th className="text-left px-3 py-2 font-semibold">Actions (raw từ Meta)</th>
                </tr>
              </thead>
              <tbody>
                {campaignRows.map((row, idx) => (
                  <tr key={idx} className="border-t border-slate-100">
                    <td className="px-3 py-2 text-slate-700">
                      <div className="font-medium">{row.campaign_name || '-'}</div>
                      <div className="text-slate-400 font-mono">{row.campaign_id}</div>
                    </td>
                    <td className="px-3 py-2 text-right text-slate-700">{row.spend}</td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        {(row.actions || []).map((a, i) => (
                          <span key={i} className={`inline-block px-1.5 py-0.5 rounded text-xs ${
                            a.action_type?.includes('messaging') ? 'bg-violet-100 text-violet-800 font-bold' :
                            a.action_type?.includes('lead') ? 'bg-teal-100 text-teal-800 font-bold' :
                            'bg-slate-100 text-slate-600'
                          }`}>
                            {a.action_type}: {a.value}
                          </span>
                        ))}
                        {(!row.actions || row.actions.length === 0) && <span className="text-slate-400">Không có actions</span>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Ad-level detail */}
      {adRows.length > 0 && (
        <div className="px-4 pb-4">
          <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wide mb-2">Chi tiết Ad-Level (từ Meta API)</h4>
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="min-w-full text-xs">
              <thead>
                <tr className="bg-orange-100 text-orange-800">
                  <th className="text-left px-3 py-2 font-semibold">Quảng cáo</th>
                  <th className="text-left px-3 py-2 font-semibold">Campaign</th>
                  <th className="text-right px-3 py-2 font-semibold">Spend</th>
                  <th className="text-left px-3 py-2 font-semibold">Actions (raw từ Meta)</th>
                </tr>
              </thead>
              <tbody>
                {adRows.map((row, idx) => (
                  <tr key={idx} className="border-t border-slate-100">
                    <td className="px-3 py-2 text-slate-700">
                      <div className="font-medium">{row.ad_name || '-'}</div>
                      <div className="text-slate-400 font-mono">{row.ad_id}</div>
                    </td>
                    <td className="px-3 py-2 text-slate-600 text-xs">{row.campaign_name || row.campaign_id || '-'}</td>
                    <td className="px-3 py-2 text-right text-slate-700">{row.spend || '0'}</td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        {(row.actions || []).map((a, i) => (
                          <span key={i} className={`inline-block px-1.5 py-0.5 rounded text-xs ${
                            a.action_type?.includes('messaging') ? 'bg-violet-100 text-violet-800 font-bold' :
                            a.action_type?.includes('lead') ? 'bg-teal-100 text-teal-800 font-bold' :
                            'bg-slate-100 text-slate-600'
                          }`}>
                            {a.action_type}: {a.value}
                          </span>
                        ))}
                        {(!row.actions || row.actions.length === 0) && <span className="text-slate-400">Không có actions</span>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}

function DataTable({ icon, title, columns, rows, emptyText }) {
  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-100 flex items-center gap-2 text-sm font-semibold text-slate-700 bg-slate-50/80">
        {icon}
        <span>{title}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead className="sticky top-0 z-10">
            <tr className="bg-slate-100 text-slate-600">
              {columns.map((col) => (
                <th key={col} className="text-left px-4 py-2.5 font-semibold border-b border-slate-200 whitespace-nowrap text-xs uppercase tracking-wide">
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-4 py-8 text-center text-gray-400">
                  {emptyText}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr
                  key={row.key}
                  onClick={row.onClick}
                  className={`${row.onClick ? 'cursor-pointer hover:bg-cyan-50/70' : ''} ${
                    row.selected ? 'bg-blue-50/70 ring-1 ring-blue-100' : ''
                  } border-b border-slate-100 transition-colors`}
                >
                  {row.values.map((val, idx) => (
                    <td key={idx} className="px-4 py-2.5 text-slate-700 align-top">
                      {val}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function EditableBudget({ objectId, dataSourceId, currentBudget, isDaily, schedule }) {
  const budgetVnd = Math.round(Number(currentBudget || 0))
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [displayBudget, setDisplayBudget] = useState(budgetVnd)
  const [saving, setSaving] = useState(false)
  const [scheduleOpen, setScheduleOpen] = useState(false)

  const formatCurrency = (v) => new Intl.NumberFormat('vi-VN', {
    style: 'currency', currency: 'VND', maximumFractionDigits: 0,
  }).format(Number(v || 0))

  const handleEdit = () => {
    setValue(String(displayBudget))
    setEditing(true)
  }

  const handleSave = async () => {
    const newBudget = parseInt(value, 10)
    if (isNaN(newBudget) || newBudget < 0) {
      toast.error('Ngân sách không hợp lệ')
      return
    }
    setSaving(true)
    try {
      await updateMetaBudget(objectId, dataSourceId, newBudget, 'daily_budget')
      setDisplayBudget(newBudget)
      toast.success('Đã cập nhật ngân sách: ' + formatCurrency(newBudget))
    } catch (err) {
      toast.error(err.response?.data?.message || 'Không thể cập nhật ngân sách')
    } finally {
      setSaving(false)
      setEditing(false)
    }
  }

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleSave()
    }
    if (e.key === 'Escape') setEditing(false)
  }

  if (editing) {
    return (
      <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
        <input
          type="number"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={saving}
          className="w-28 px-2 py-1 border-2 border-blue-500 rounded text-xs text-right focus:outline-none"
          autoFocus
          onFocus={(e) => e.target.select()}
        />
        <span className="text-[10px] text-slate-400">đ</span>
        <button
          onClick={handleSave}
          disabled={saving}
          className="text-[10px] px-1.5 py-0.5 bg-blue-500 text-white rounded hover:bg-blue-600 disabled:opacity-50"
        >
          OK
        </button>
      </div>
    )
  }

  const schedulePct = Number(schedule?.increasePercent || 0)
  const hasSchedule = schedulePct !== 0

  return (
    <div className="flex flex-col items-end">
      <div className="flex items-center">
        <button
          onClick={handleEdit}
          className="text-right hover:bg-blue-50 hover:text-blue-700 px-2 py-0.5 rounded transition-colors cursor-pointer group"
          title="Nhấn để sửa ngân sách"
        >
          {formatCurrency(displayBudget)}
          <span className="ml-1 text-slate-300 group-hover:text-blue-500 text-[10px]">✎</span>
        </button>
        {isDaily && (
          <button
            onClick={(e) => { e.stopPropagation(); setScheduleOpen(true) }}
            className={`p-0.5 rounded hover:bg-amber-50 ${hasSchedule ? 'text-amber-600' : 'text-slate-300 hover:text-amber-600'}`}
            title="Hẹn giờ tự tăng/giảm ngân sách hằng ngày"
          >
            <Clock size={12} />
          </button>
        )}
      </div>
      {hasSchedule && (
        <button
          onClick={(e) => { e.stopPropagation(); setScheduleOpen(true) }}
          className={`text-[10px] rounded px-1.5 mt-0.5 ${schedulePct > 0
            ? 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100'
            : 'text-red-600 bg-red-50 hover:bg-red-100'}`}
          title={schedule.lastResult ? `Lần chạy gần nhất: ${schedule.lastResult}` : 'Chưa chạy lần nào'}
        >
          {schedulePct > 0 ? '+' : '−'}{Math.abs(schedulePct)}% lúc {schedule.runTime}
        </button>
      )}
      {scheduleOpen && (
        <BudgetScheduleModal
          objectId={objectId}
          dataSourceId={dataSourceId}
          currentBudget={displayBudget}
          schedule={schedule}
          onClose={() => setScheduleOpen(false)}
        />
      )}
    </div>
  )
}

function BudgetScheduleModal({ objectId, dataSourceId, currentBudget, schedule, onClose }) {
  const queryClient = useQueryClient()
  const savedPercent = Number(schedule?.increasePercent || 0)
  const [direction, setDirection] = useState(savedPercent < 0 ? 'down' : 'up')
  const [percent, setPercent] = useState(schedule ? String(Math.abs(savedPercent)) : '10')
  const [runTime, setRunTime] = useState(schedule?.runTime || '18:00')
  const [budgetLimit, setBudgetLimit] = useState(schedule?.budgetLimit ? String(schedule.budgetLimit) : '')
  const [saving, setSaving] = useState(false)

  const formatCurrency = (v) => new Intl.NumberFormat('vi-VN', {
    style: 'currency', currency: 'VND', maximumFractionDigits: 0,
  }).format(Number(v || 0))

  const isUp = direction === 'up'
  const pct = Number(percent || 0)
  const signedPct = isUp ? pct : -pct
  const preview = Math.round(Number(currentBudget || 0) * (1 + signedPct / 100))
  const boundedPreview = budgetLimit
    ? (isUp ? Math.min(preview, Number(budgetLimit)) : Math.max(preview, Number(budgetLimit)))
    : preview

  const save = async (removing = false) => {
    if (!removing && (isNaN(pct) || pct < 0 || pct > (isUp ? 100 : 90))) {
      toast.error(isUp ? 'Phần trăm tăng phải từ 0 đến 100' : 'Phần trăm giảm phải từ 0 đến 90')
      return
    }
    setSaving(true)
    try {
      await saveBudgetSchedule({
        objectId,
        dataSourceId,
        increasePercent: removing ? 0 : signedPct,
        runTime,
        budgetLimit: budgetLimit || null,
      })
      await queryClient.invalidateQueries({ queryKey: ['budget-schedules'] })
      toast.success(removing || pct === 0
        ? 'Đã tắt tự điều chỉnh ngân sách'
        : `Sẽ tự ${isUp ? 'tăng' : 'giảm'} ${pct}% lúc ${runTime} mỗi ngày`)
      onClose()
    } catch (err) {
      toast.error(err.response?.data?.message || 'Không thể lưu lịch điều chỉnh ngân sách')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30" onClick={(e) => { e.stopPropagation(); onClose() }}>
      <div className="bg-white rounded-xl shadow-xl w-80 p-4 text-left" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <div className="font-semibold text-slate-800 text-sm">Tự điều chỉnh ngân sách hằng ngày</div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600"><X size={16} /></button>
        </div>
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-100 rounded-lg">
            {[['up', 'Tăng'], ['down', 'Giảm']].map(([key, label]) => (
              <button key={key} type="button" onClick={() => setDirection(key)}
                className={`py-1.5 rounded-md font-medium ${direction === key
                  ? (key === 'up' ? 'bg-white text-emerald-700 shadow-sm' : 'bg-white text-red-600 shadow-sm')
                  : 'text-slate-500'}`}>
                {label}
              </button>
            ))}
          </div>
          <label className="block">
            <span className="text-slate-600">{isUp ? 'Tăng' : 'Giảm'} (%) — để 0 là không đổi</span>
            <input type="number" min="0" max={isUp ? 100 : 90} step="1" value={percent} onChange={(e) => setPercent(e.target.value)}
              className="mt-1 w-full px-2 py-1.5 border border-slate-300 rounded focus:outline-none focus:border-blue-500" />
          </label>
          <label className="block">
            <span className="text-slate-600">Giờ chạy (giờ Việt Nam)</span>
            <input type="time" value={runTime} onChange={(e) => setRunTime(e.target.value)}
              className="mt-1 w-full px-2 py-1.5 border border-slate-300 rounded focus:outline-none focus:border-blue-500" />
          </label>
          <label className="block">
            <span className="text-slate-600">
              {isUp ? 'Ngân sách tối đa — không tăng quá mức này' : 'Ngân sách tối thiểu — không giảm dưới mức này'} (không bắt buộc)
            </span>
            <input type="number" min="0" value={budgetLimit} onChange={(e) => setBudgetLimit(e.target.value)} placeholder="Không giới hạn"
              className="mt-1 w-full px-2 py-1.5 border border-slate-300 rounded focus:outline-none focus:border-blue-500" />
          </label>
          {pct > 0 && (
            <div className={`rounded px-2 py-1.5 ${isUp ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>
              Lần tới: {formatCurrency(currentBudget)} → <b>{formatCurrency(boundedPreview)}</b>
            </div>
          )}
          {schedule?.lastResult && (
            <div className="text-slate-500">
              Lần chạy gần nhất{schedule.lastRunAt ? ` (${new Date(schedule.lastRunAt).toLocaleString('vi-VN')})` : ''}: {schedule.lastResult}
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 mt-4">
          {schedule && (
            <button onClick={() => save(true)} disabled={saving}
              className="px-3 py-1.5 text-xs rounded border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-50">
              Tắt tự điều chỉnh
            </button>
          )}
          <button onClick={() => save(false)} disabled={saving}
            className="px-3 py-1.5 text-xs rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">
            {saving ? 'Đang lưu...' : 'Lưu'}
          </button>
        </div>
      </div>
    </div>
  )
}

function StatCard({ label, value, color }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
      <div className="text-[11px] text-slate-500 whitespace-nowrap">{label}</div>
      <div className={`text-sm font-bold mt-0.5 whitespace-nowrap ${color}`}>{value}</div>
    </div>
  )
}
