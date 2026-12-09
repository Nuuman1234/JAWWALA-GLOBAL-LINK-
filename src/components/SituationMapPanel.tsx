import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart2,
  CheckCircle2,
  Compass,
  Filter,
  Flame,
  Info,
  Layers,
  MapPin,
  Navigation,
  Search,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import {
  ELECTION_CATEGORY_META,
  ELECTION_STAGES,
  LGA_DEFINITIONS,
  PU_STATUS_META,
  PuOperationalStatus,
  VerificationStatus,
  formatFirestoreTime,
  getElectionCategoryLabel,
  isIncidentActive,
  type AgentCheckIn,
  type ApprovedPuResult,
  type ElectionCandidate,
  type ElectionCategoryKey,
  type IncidentReport,
  type LgaId,
  type PollingUnit,
  type ResultSubmission,
  type UserAccount,
  type Ward,
} from '../types/fdmis';
import {
  buildWardSummary,
  computeWardHeatmapMetrics,
  getCanonicalApprovedPuResults,
  type WardHeatmapMetric,
} from '../utils/aggregationEngine';

interface SituationMapPanelProps {
  wards: Ward[];
  pollingUnits: PollingUnit[];
  checkIns: AgentCheckIn[];
  incidents: IncidentReport[];
  results: ResultSubmission[];
  approvedPuResults?: ApprovedPuResult[];
  electionCandidates?: ElectionCandidate[];
  selectedElectionCategory?: ElectionCategoryKey;
  users?: UserAccount[];
}

type MapLayerMode = 'OPERATIONAL' | 'TURNOUT_HEATMAP' | 'INCIDENT_HEATMAP';

type MapCategoryFilter =
  | 'ALL'
  | 'ACTIVE_INCIDENTS'
  | 'VERIFIED_RESULTS'
  | 'PENDING_RESULTS'
  | 'MISSING_REPORTS'
  | 'CHECKED_IN'
  | 'UNASSIGNED';

type PuVisualStateKey =
  | 'INCIDENT_REPORTED'
  | 'VERIFIED'
  | 'RESULT_PENDING'
  | 'ACTIVE_VOTING'
  | 'CHECKED_IN'
  | 'AGENT_ASSIGNED'
  | 'UNASSIGNED'
  | 'NOT_REPORTED';

const STATE_VISUALS: Record<
  PuVisualStateKey,
  { label: string; dotClass: string; fillHex: string; badgeClass: string }
> = {
  INCIDENT_REPORTED: {
    label: 'Incident Reported',
    dotClass: 'bg-rose-600',
    fillHex: '#e11d48',
    badgeClass: 'bg-rose-50 text-rose-800 border-rose-200',
  },
  VERIFIED: {
    label: 'Result Verified',
    dotClass: 'bg-emerald-600',
    fillHex: '#059669',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  RESULT_PENDING: {
    label: 'Result Submitted / Pending',
    dotClass: 'bg-amber-500',
    fillHex: '#d97706',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  ACTIVE_VOTING: {
    label: 'Materials / Voting Active',
    dotClass: 'bg-sky-600',
    fillHex: '#0284c7',
    badgeClass: 'bg-sky-50 text-sky-800 border-sky-200',
  },
  CHECKED_IN: {
    label: 'Officer / Agent Checked In',
    dotClass: 'bg-teal-600',
    fillHex: '#0d9488',
    badgeClass: 'bg-teal-50 text-teal-800 border-teal-200',
  },
  AGENT_ASSIGNED: {
    label: 'Agent Assigned (No Check-In)',
    dotClass: 'bg-indigo-500',
    fillHex: '#6366f1',
    badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  },
  UNASSIGNED: {
    label: 'Unassigned / Coverage Gap',
    dotClass: 'bg-slate-400',
    fillHex: '#94a3b8',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
  },
  NOT_REPORTED: {
    label: 'Not Yet Reported',
    dotClass: 'bg-slate-300',
    fillHex: '#cbd5e1',
    badgeClass: 'bg-slate-50 text-slate-600 border-slate-200',
  },
};

const TURNOUT_TIER_STYLES: Record<
  WardHeatmapMetric['turnoutTier'],
  { label: string; cardClass: string; badgeClass: string; dotClass: string }
> = {
  NO_DATA: {
    label: 'No Verified Data',
    cardClass: 'border-slate-200 bg-slate-50 text-slate-900',
    badgeClass: 'bg-slate-200/80 text-slate-700',
    dotClass: 'bg-slate-300',
  },
  LOW: {
    label: '< 20% Low',
    cardClass: 'border-amber-200 bg-amber-50/90 text-amber-950',
    badgeClass: 'bg-amber-200/70 text-amber-950',
    dotClass: 'bg-amber-400',
  },
  MODERATE: {
    label: '20–39% Moderate',
    cardClass: 'border-emerald-200 bg-emerald-50 text-emerald-950',
    badgeClass: 'bg-emerald-200/70 text-emerald-950',
    dotClass: 'bg-emerald-400',
  },
  HIGH: {
    label: '40–59% Strong',
    cardClass: 'border-emerald-400 bg-emerald-200/85 text-emerald-950',
    badgeClass: 'bg-emerald-700 text-white',
    dotClass: 'bg-emerald-600',
  },
  VERY_HIGH: {
    label: '60%+ High Turnout',
    cardClass: 'border-[#06452F] bg-[#06452F] text-white',
    badgeClass: 'bg-white/20 text-white',
    dotClass: 'bg-[#06452F]',
  },
};

const INCIDENT_TIER_STYLES: Record<
  WardHeatmapMetric['incidentTier'],
  { label: string; cardClass: string; badgeClass: string; dotClass: string }
> = {
  NONE: {
    label: 'Clear (0 Incidents)',
    cardClass: 'border-emerald-200 bg-emerald-50/70 text-emerald-950',
    badgeClass: 'bg-emerald-100 text-emerald-900',
    dotClass: 'bg-emerald-500',
  },
  LOW: {
    label: 'Low Alert',
    cardClass: 'border-amber-200 bg-amber-50 text-amber-950',
    badgeClass: 'bg-amber-200/80 text-amber-950',
    dotClass: 'bg-amber-500',
  },
  ELEVATED: {
    label: 'Elevated Risk',
    cardClass: 'border-orange-300 bg-orange-100/90 text-orange-950',
    badgeClass: 'bg-orange-600 text-white',
    dotClass: 'bg-orange-500',
  },
  CRITICAL: {
    label: 'Critical Alert',
    cardClass: 'border-rose-400 bg-rose-100 text-rose-950',
    badgeClass: 'bg-rose-700 text-white',
    dotClass: 'bg-rose-600',
  },
};

export const SituationMapPanel: React.FC<SituationMapPanelProps> = ({
  wards,
  pollingUnits,
  checkIns,
  incidents,
  results,
  approvedPuResults = [],
  electionCandidates = [],
  selectedElectionCategory,
  users = [],
}) => {
  const [activeLayer, setActiveLayer] = useState<MapLayerMode>('OPERATIONAL');
  const [heatmapCategory, setHeatmapCategory] = useState<'ALL' | ElectionCategoryKey>(
    selectedElectionCategory || 'HOUSE_OF_REPS'
  );
  const [selectedHeatmapWardId, setSelectedHeatmapWardId] = useState<string | null>(null);

  useEffect(() => {
    if (selectedElectionCategory) {
      setHeatmapCategory(selectedElectionCategory);
    }
  }, [selectedElectionCategory]);

  const [selectedLga, setSelectedLga] = useState<'all' | LgaId>('all');
  const [selectedWardId, setSelectedWardId] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<MapCategoryFilter>('ALL');
  const [dateFilter, setDateFilter] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [viewMode, setViewMode] = useState<'GEO_PLOT' | 'WARD_MATRIX' | 'UNCOORDINATED'>('GEO_PLOT');
  const [selectedPuId, setSelectedPuId] = useState<string | null>(null);

  const visibleWards = useMemo(
    () =>
      selectedLga === 'all'
        ? wards
        : wards.filter((w) => w.lgaId === selectedLga),
    [wards, selectedLga]
  );

  // --- HEATMAP METRICS ACROSS WARDS ---
  const heatmapMetrics = useMemo(
    () =>
      computeWardHeatmapMetrics({
        wards: visibleWards,
        pollingUnits,
        approvedPuResults,
        results,
        incidents,
        categoryFilter: heatmapCategory,
      }),
    [visibleWards, pollingUnits, approvedPuResults, results, incidents, heatmapCategory]
  );

  const canonicalHeatmapApproved = useMemo(
    () => getCanonicalApprovedPuResults(approvedPuResults, results, heatmapCategory),
    [approvedPuResults, results, heatmapCategory]
  );

  const heatmapCandidates = useMemo(
    () =>
      heatmapCategory === 'ALL'
        ? []
        : electionCandidates.filter(
            (c) => c.electionCategory === heatmapCategory && c.isActive !== false
          ),
    [electionCandidates, heatmapCategory]
  );

  const selectedHeatmapWard = useMemo(
    () => heatmapMetrics.find((m) => m.wardId === selectedHeatmapWardId) || null,
    [heatmapMetrics, selectedHeatmapWardId]
  );

  const selectedHeatmapWardObj = useMemo(
    () => (selectedHeatmapWard ? wards.find((w) => w.id === selectedHeatmapWard.wardId) || null : null),
    [selectedHeatmapWard, wards]
  );

  const selectedWardSummary = useMemo(() => {
    if (!selectedHeatmapWardObj) return null;
    return buildWardSummary(
      selectedHeatmapWardObj,
      canonicalHeatmapApproved,
      pollingUnits,
      results,
      heatmapCategory,
      heatmapCandidates
    );
  }, [
    selectedHeatmapWardObj,
    canonicalHeatmapApproved,
    pollingUnits,
    results,
    heatmapCategory,
    heatmapCandidates,
  ]);

  const selectedWardIncidents = useMemo(() => {
    if (!selectedHeatmapWard) return [];
    return incidents
      .filter((i) => i.wardId === selectedHeatmapWard.wardId)
      .slice(0, 8);
  }, [selectedHeatmapWard, incidents]);

  // --- OPERATIONAL LAYER INDICES ---
  const latestCheckInByPu = useMemo(() => {
    const map = new Map<string, AgentCheckIn>();
    for (const c of checkIns) {
      if (dateFilter) {
        const iso = c.clientCreatedAtIso || '';
        if (iso && !iso.startsWith(dateFilter)) continue;
      }
      if (!map.has(c.puId)) map.set(c.puId, c);
    }
    return map;
  }, [checkIns, dateFilter]);

  const incidentsByPu = useMemo(() => {
    const map = new Map<string, IncidentReport[]>();
    for (const inc of incidents) {
      if (dateFilter) {
        const iso = inc.clientCreatedAtIso || '';
        if (iso && !iso.startsWith(dateFilter)) continue;
      }
      const list = map.get(inc.puId) || [];
      list.push(inc);
      map.set(inc.puId, list);
    }
    return map;
  }, [incidents, dateFilter]);

  const latestResultByPu = useMemo(() => {
    const map = new Map<string, ResultSubmission>();
    for (const r of results) {
      if (dateFilter) {
        const iso = r.clientCreatedAtIso || '';
        if (iso && !iso.startsWith(dateFilter)) continue;
      }
      if (!map.has(r.puId)) map.set(r.puId, r);
    }
    return map;
  }, [results, dateFilter]);

  const assignedUsersByPu = useMemo(() => {
    const map = new Map<string, UserAccount>();
    for (const u of users) {
      if (u.assignedPollingUnitId) {
        map.set(u.assignedPollingUnitId, u);
      }
    }
    return map;
  }, [users]);

  const enrichedUnits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return pollingUnits
      .filter((pu) => {
        if (selectedLga !== 'all' && pu.lgaId !== selectedLga) return false;
        if (selectedWardId !== 'all' && pu.wardId !== selectedWardId) return false;
        if (
          q &&
          !pu.puCode.toLowerCase().includes(q) &&
          !pu.name.toLowerCase().includes(q) &&
          !pu.wardName.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      })
      .map((pu) => {
        const checkIn = latestCheckInByPu.get(pu.id) || null;
        const puIncidents = incidentsByPu.get(pu.id) || [];
        const activeIncidents = puIncidents.filter((i) => isIncidentActive(i.status));
        const result = latestResultByPu.get(pu.id) || null;
        const assignedUser = assignedUsersByPu.get(pu.id) || null;
        const hasAssignedAgent = Boolean(pu.assignedAgentUid || assignedUser);

        let visualState: PuVisualStateKey = 'NOT_REPORTED';
        if (activeIncidents.length > 0 || pu.operationalStatus === PuOperationalStatus.INCIDENT_REPORTED) {
          visualState = 'INCIDENT_REPORTED';
        } else if (
          result?.verificationStatus === VerificationStatus.VERIFIED ||
          pu.operationalStatus === PuOperationalStatus.RESULT_VERIFIED
        ) {
          visualState = 'VERIFIED';
        } else if (
          result &&
          result.verificationStatus !== VerificationStatus.DRAFT
        ) {
          visualState = 'RESULT_PENDING';
        } else if (
          pu.operationalStatus === PuOperationalStatus.MATERIALS_ARRIVED ||
          pu.operationalStatus === PuOperationalStatus.VOTING_STARTED ||
          pu.operationalStatus === PuOperationalStatus.VOTING_IN_PROGRESS ||
          pu.operationalStatus === PuOperationalStatus.VOTING_COMPLETED ||
          pu.operationalStatus === PuOperationalStatus.COUNTING_STARTED
        ) {
          visualState = 'ACTIVE_VOTING';
        } else if (
          checkIn ||
          pu.operationalStatus === PuOperationalStatus.AGENT_CHECKED_IN
        ) {
          visualState = 'CHECKED_IN';
        } else if (hasAssignedAgent) {
          visualState = 'AGENT_ASSIGNED';
        } else {
          visualState = 'UNASSIGNED';
        }

        const hasVerifiedCoords =
          Boolean(pu.coordinatesVerified) &&
          typeof pu.latitude === 'number' &&
          typeof pu.longitude === 'number';
        const gpsCheckInCoords =
          typeof checkIn?.latitude === 'number' && typeof checkIn?.longitude === 'number'
            ? { lat: checkIn.latitude, lng: checkIn.longitude }
            : null;

        return {
          pu,
          checkIn,
          puIncidents,
          activeIncidents,
          result,
          assignedUser,
          hasAssignedAgent,
          visualState,
          hasVerifiedCoords,
          gpsCheckInCoords,
        };
      })
      .filter((item) => {
        if (categoryFilter === 'ACTIVE_INCIDENTS') return item.activeIncidents.length > 0;
        if (categoryFilter === 'VERIFIED_RESULTS') return item.visualState === 'VERIFIED';
        if (categoryFilter === 'PENDING_RESULTS') return item.visualState === 'RESULT_PENDING';
        if (categoryFilter === 'MISSING_REPORTS') return !item.result && !item.checkIn;
        if (categoryFilter === 'CHECKED_IN') return Boolean(item.checkIn);
        if (categoryFilter === 'UNASSIGNED') return !item.hasAssignedAgent;
        return true;
      });
  }, [
    pollingUnits,
    selectedLga,
    selectedWardId,
    searchQuery,
    latestCheckInByPu,
    incidentsByPu,
    latestResultByPu,
    assignedUsersByPu,
    categoryFilter,
  ]);

  const plottedPoints = useMemo(() => {
    const pts: Array<{
      puId: string;
      puCode: string;
      name: string;
      wardName: string;
      lat: number;
      lng: number;
      source: 'VERIFIED_PU' | 'GPS_CHECKIN';
      visualState: PuVisualStateKey;
    }> = [];

    for (const item of enrichedUnits) {
      if (item.hasVerifiedCoords && typeof item.pu.latitude === 'number' && typeof item.pu.longitude === 'number') {
        pts.push({
          puId: item.pu.id,
          puCode: item.pu.puCode,
          name: item.pu.name,
          wardName: item.pu.wardName,
          lat: item.pu.latitude,
          lng: item.pu.longitude,
          source: 'VERIFIED_PU',
          visualState: item.visualState,
        });
      } else if (item.gpsCheckInCoords) {
        pts.push({
          puId: item.pu.id,
          puCode: item.pu.puCode,
          name: item.pu.name,
          wardName: item.pu.wardName,
          lat: item.gpsCheckInCoords.lat,
          lng: item.gpsCheckInCoords.lng,
          source: 'GPS_CHECKIN',
          visualState: item.visualState,
        });
      }
    }
    return pts;
  }, [enrichedUnits]);

  const uncoordinatedUnits = useMemo(
    () => enrichedUnits.filter((item) => !item.hasVerifiedCoords && !item.gpsCheckInCoords),
    [enrichedUnits]
  );

  const geoBounds = useMemo(() => {
    if (plottedPoints.length === 0) return null;
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    for (const p of plottedPoints) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lng < minLng) minLng = p.lng;
      if (p.lng > maxLng) maxLng = p.lng;
    }
    const latPad = Math.max(0.015, (maxLat - minLat) * 0.14);
    const lngPad = Math.max(0.015, (maxLng - minLng) * 0.14);
    return {
      minLat: minLat - latPad,
      maxLat: maxLat + latPad,
      minLng: minLng - lngPad,
      maxLng: maxLng + lngPad,
    };
  }, [plottedPoints]);

  const wardBreakdown = useMemo(() => {
    const byWard = new Map<string, typeof enrichedUnits>();
    for (const item of enrichedUnits) {
      const list = byWard.get(item.pu.wardId) || [];
      list.push(item);
      byWard.set(item.pu.wardId, list);
    }
    return visibleWards.map((w) => {
      const units = byWard.get(w.id) || [];
      return {
        ward: w,
        units,
        verified: units.filter((u) => u.visualState === 'VERIFIED').length,
        checkedIn: units.filter((u) => Boolean(u.checkIn)).length,
        incidents: units.filter((u) => u.activeIncidents.length > 0).length,
        unassigned: units.filter((u) => !u.hasAssignedAgent).length,
      };
    });
  }, [enrichedUnits, visibleWards]);

  const selectedUnit = useMemo(
    () => enrichedUnits.find((u) => u.pu.id === selectedPuId) || null,
    [enrichedUnits, selectedPuId]
  );

  const verifiedCoordsCount = enrichedUnits.filter((u) => u.hasVerifiedCoords).length;
  const gpsCheckInPinCount = plottedPoints.filter((p) => p.source === 'GPS_CHECKIN').length;

  const groupedHeatmapLgas = useMemo(() => {
    const lgaOrder: LgaId[] =
      selectedLga === 'all' ? ['funtua', 'dandume'] : [selectedLga];
    return lgaOrder
      .map((id) => ({
        lgaId: id,
        label: LGA_DEFINITIONS[id]?.displayName || id,
        wards: heatmapMetrics.filter((m) => m.lgaId === id),
      }))
      .filter((g) => g.wards.length > 0);
  }, [heatmapMetrics, selectedLga]);

  return (
    <section className="fdmis-surface overflow-hidden">
      {/* Header & Layer Switcher */}
      <div className="px-4 py-3.5 sm:px-5 sm:py-4 border-b border-slate-200 flex flex-col gap-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Compass className="w-4 h-4 text-[#06452F]" />
              <h2 className="text-base font-bold text-slate-900">
                Interactive Constituency Situation Map &amp; Ward Heatmaps
              </h2>
            </div>
            <p className="text-xs text-slate-600 mt-0.5 tabular-nums">
              Showing {visibleWards.length} ward(s) · {enrichedUnits.length} polling unit(s) ·{' '}
              {verifiedCoordsCount} verified GPS coordinates · {gpsCheckInPinCount} check-in pins
            </p>
          </div>

          {/* Primary Map Layer Switcher */}
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setActiveLayer('OPERATIONAL')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                activeLayer === 'OPERATIONAL'
                  ? 'bg-[#06452F] text-white shadow-xs'
                  : 'text-slate-700 hover:bg-white/80'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Operational Status</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveLayer('TURNOUT_HEATMAP')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                activeLayer === 'TURNOUT_HEATMAP'
                  ? 'bg-[#06452F] text-white shadow-xs'
                  : 'text-slate-700 hover:bg-white/80'
              }`}
            >
              <BarChart2 className="w-3.5 h-3.5" />
              <span>Turnout Heatmap</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveLayer('INCIDENT_HEATMAP')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                activeLayer === 'INCIDENT_HEATMAP'
                  ? 'bg-rose-700 text-white shadow-xs'
                  : 'text-slate-700 hover:bg-white/80'
              }`}
            >
              <Flame className="w-3.5 h-3.5" />
              <span>Incident Heatmap</span>
            </button>
          </div>
        </div>

        {/* Sub-view switcher for Operational Status layer */}
        {activeLayer === 'OPERATIONAL' ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setViewMode('GEO_PLOT')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                viewMode === 'GEO_PLOT'
                  ? 'bg-emerald-700 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              GPS Coordinate Map ({plottedPoints.length})
            </button>
            <button
              type="button"
              onClick={() => setViewMode('WARD_MATRIX')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                viewMode === 'WARD_MATRIX'
                  ? 'bg-emerald-700 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Ward Coverage Grid ({visibleWards.length})
            </button>
            <button
              type="button"
              onClick={() => setViewMode('UNCOORDINATED')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                viewMode === 'UNCOORDINATED'
                  ? 'bg-emerald-700 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Uncoordinated PU Directory ({uncoordinatedUnits.length})
            </button>
          </div>
        ) : null}
      </div>

      {/* Filters Bar */}
      {activeLayer === 'OPERATIONAL' ? (
        <div className="px-4 py-3 sm:px-5 bg-slate-50 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search PU code, name, ward..."
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/30"
            />
          </div>

          <select
            value={selectedLga}
            onChange={(e) => {
              setSelectedLga(e.target.value as 'all' | LgaId);
              setSelectedWardId('all');
            }}
            className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 bg-white"
          >
            <option value="all">All LGAs (Funtua &amp; Dandume)</option>
            <option value="funtua">{LGA_DEFINITIONS.funtua.displayName}</option>
            <option value="dandume">{LGA_DEFINITIONS.dandume.displayName}</option>
          </select>

          <select
            value={selectedWardId}
            onChange={(e) => setSelectedWardId(e.target.value)}
            className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 bg-white"
          >
            <option value="all">All Wards ({visibleWards.length})</option>
            {visibleWards.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} ({w.lgaId.toUpperCase()})
              </option>
            ))}
          </select>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as MapCategoryFilter)}
            className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 bg-white"
          >
            <option value="ALL">All Operational States</option>
            <option value="ACTIVE_INCIDENTS">Active Incidents Only</option>
            <option value="VERIFIED_RESULTS">Verified Results Only</option>
            <option value="PENDING_RESULTS">Submitted / Pending Results</option>
            <option value="CHECKED_IN">Checked-In Units</option>
            <option value="MISSING_REPORTS">Not Yet Reported</option>
            <option value="UNASSIGNED">Unassigned / Coverage Gaps</option>
          </select>

          <div className="flex items-center gap-1.5">
            <input
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              aria-label="Filter reports by date"
              className="flex-1 px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 bg-white"
            />
            {(dateFilter || searchQuery || selectedLga !== 'all' || selectedWardId !== 'all' || categoryFilter !== 'ALL') && (
              <button
                type="button"
                onClick={() => {
                  setSelectedLga('all');
                  setSelectedWardId('all');
                  setCategoryFilter('ALL');
                  setDateFilter('');
                  setSearchQuery('');
                }}
                className="px-2 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-300 rounded-lg bg-white whitespace-nowrap"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="px-4 py-3 sm:px-5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter heatmap by LGA"
              value={selectedLga}
              onChange={(e) => setSelectedLga(e.target.value as 'all' | LgaId)}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 bg-white font-medium"
            >
              <option value="all">All LGAs (Funtua &amp; Dandume)</option>
              <option value="funtua">{LGA_DEFINITIONS.funtua.displayName}</option>
              <option value="dandume">{LGA_DEFINITIONS.dandume.displayName}</option>
            </select>

            {activeLayer === 'TURNOUT_HEATMAP' ? (
              <select
                aria-label="Filter turnout heatmap by Election Category"
                value={heatmapCategory}
                onChange={(e) =>
                  setHeatmapCategory(e.target.value as 'ALL' | ElectionCategoryKey)
                }
                className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 bg-white font-medium"
              >
                <option value="ALL">All Election Categories Combined</option>
                {ELECTION_STAGES.map((stage) => (
                  <optgroup key={stage.key} label={`${stage.shortLabel}: ${stage.label}`}>
                    {stage.categories.map((cat) => (
                      <option key={cat} value={cat}>
                        {ELECTION_CATEGORY_META[cat].label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            ) : null}
          </div>

          <p className="text-[11px] text-slate-600">
            Click any ward tile to inspect verified ward metrics &amp; breakdowns.
          </p>
        </div>
      )}

      {/* Legend */}
      {activeLayer === 'OPERATIONAL' ? (
        <div className="px-4 py-2.5 sm:px-5 border-b border-slate-200 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-600 bg-white">
          <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
            <Filter className="w-3 h-3" /> Legend:
          </span>
          {(Object.keys(STATE_VISUALS) as PuVisualStateKey[]).map((key) => (
            <span key={key} className="inline-flex items-center gap-1.5">
              <span className={`w-2.5 h-2.5 rounded-full ${STATE_VISUALS[key].dotClass}`} />
              {STATE_VISUALS[key].label}
            </span>
          ))}
        </div>
      ) : activeLayer === 'TURNOUT_HEATMAP' ? (
        <div className="px-4 py-2.5 sm:px-5 border-b border-slate-200 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-600 bg-white">
          <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
            <BarChart2 className="w-3 h-3 text-[#06452F]" /> Turnout Scale ({heatmapCategory === 'ALL' ? 'All Categories' : getElectionCategoryLabel(heatmapCategory)}):
          </span>
          {(['NO_DATA', 'LOW', 'MODERATE', 'HIGH', 'VERY_HIGH'] as const).map((tier) => (
            <span key={tier} className="inline-flex items-center gap-1.5">
              <span className={`w-2.5 h-2.5 rounded-full ${TURNOUT_TIER_STYLES[tier].dotClass}`} />
              {TURNOUT_TIER_STYLES[tier].label}
            </span>
          ))}
        </div>
      ) : (
        <div className="px-4 py-2.5 sm:px-5 border-b border-slate-200 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-600 bg-white">
          <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
            <Flame className="w-3 h-3 text-rose-600" /> Incident Intensity Scale:
          </span>
          {(['NONE', 'LOW', 'ELEVATED', 'CRITICAL'] as const).map((tier) => (
            <span key={tier} className="inline-flex items-center gap-1.5">
              <span className={`w-2.5 h-2.5 rounded-full ${INCIDENT_TIER_STYLES[tier].dotClass}`} />
              {INCIDENT_TIER_STYLES[tier].label}
            </span>
          ))}
        </div>
      )}

      {/* LAYER BODY */}
      {activeLayer === 'OPERATIONAL' ? (
        <div className="grid grid-cols-1 xl:grid-cols-3 divide-y xl:divide-y-0 xl:divide-x divide-slate-200">
          <div className="xl:col-span-2 p-4">
            {viewMode === 'GEO_PLOT' && (
              <div>
                {plottedPoints.length === 0 || !geoBounds ? (
                  <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center space-y-3">
                    <MapPin className="w-8 h-8 text-slate-400 mx-auto" />
                    <div className="max-w-lg mx-auto">
                      <h3 className="text-sm font-bold text-slate-900">
                        No Verified GPS Coordinates Plotted Yet
                      </h3>
                      <p className="text-xs text-slate-600 mt-1">
                        FDMIS strictly plots only verified Polling Unit GPS coordinates or live officer GPS
                        check-ins and never fabricates map locations. Switch to Turnout Heatmap, Incident
                        Heatmap, or Ward Coverage Grid to inspect all 22 wards immediately.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setActiveLayer('TURNOUT_HEATMAP')}
                        className="px-3 py-1.5 rounded-lg bg-[#06452F] text-white text-xs font-semibold hover:bg-[#043B29] whitespace-nowrap"
                      >
                        View Turnout Heatmap
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode('WARD_MATRIX')}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-100 whitespace-nowrap"
                      >
                        Open Ward Coverage Grid
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode('UNCOORDINATED')}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-100 whitespace-nowrap"
                      >
                        Browse {uncoordinatedUnits.length} Uncoordinated PUs
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <div className="relative rounded-xl border border-slate-200 bg-slate-900 overflow-hidden">
                      <div className="px-3 py-2 bg-slate-800/80 border-b border-slate-700 flex items-center justify-between text-[11px] text-slate-300 tabular-nums">
                        <span>
                          Constituency Verified Coordinate Canvas · Lat {geoBounds.minLat.toFixed(4)}° to{' '}
                          {geoBounds.maxLat.toFixed(4)}° · Lng {geoBounds.minLng.toFixed(4)}° to{' '}
                          {geoBounds.maxLng.toFixed(4)}°
                        </span>
                        <span>Click any marker to inspect Polling Unit</span>
                      </div>
                      <svg
                        viewBox="0 0 800 420"
                        className="w-full h-[360px] block select-none"
                        role="img"
                        aria-label="Funtua-Dandume verified polling unit GPS coordinate map"
                      >
                        {[1, 2, 3, 4, 5].map((i) => (
                          <g key={i} stroke="#1e293b" strokeWidth="1">
                            <line x1={(800 / 6) * i} y1="0" x2={(800 / 6) * i} y2="420" />
                            <line x1="0" y1={(420 / 6) * i} x2="800" y2={(420 / 6) * i} />
                          </g>
                        ))}

                        {plottedPoints.map((pt) => {
                          const x =
                            40 +
                            ((pt.lng - geoBounds.minLng) / (geoBounds.maxLng - geoBounds.minLng)) *
                              720;
                          const y =
                            380 -
                            ((pt.lat - geoBounds.minLat) / (geoBounds.maxLat - geoBounds.minLat)) *
                              340;
                          const isSelected = selectedPuId === pt.puId;
                          const color = STATE_VISUALS[pt.visualState].fillHex;
                          return (
                            <g
                              key={pt.puId}
                              onClick={() => setSelectedPuId(pt.puId)}
                              className="cursor-pointer"
                            >
                              {isSelected && (
                                <circle
                                  cx={x}
                                  cy={y}
                                  r={14}
                                  fill="none"
                                  stroke="#ffffff"
                                  strokeWidth={2}
                                />
                              )}
                              <circle
                                cx={x}
                                cy={y}
                                r={isSelected ? 8 : 6}
                                fill={color}
                                stroke={pt.source === 'VERIFIED_PU' ? '#ffffff' : '#fde68a'}
                                strokeWidth={1.8}
                              />
                              <title>
                                {pt.puCode} — {pt.name} ({pt.wardName}) ·{' '}
                                {pt.source === 'VERIFIED_PU'
                                  ? 'Verified PU Coordinates'
                                  : 'GPS Check-In Location'}
                              </title>
                            </g>
                          );
                        })}
                      </svg>
                      <div className="px-3 py-2 bg-slate-800/80 border-t border-slate-700 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
                        <span>White ring = Verified PU Coordinates · Gold ring = Live GPS Check-In Pin</span>
                        {uncoordinatedUnits.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setViewMode('UNCOORDINATED')}
                            className="text-emerald-300 hover:underline font-medium"
                          >
                            View {uncoordinatedUnits.length} PUs without verified GPS →
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {viewMode === 'WARD_MATRIX' && (
              <div className="space-y-3 max-h-[460px] overflow-y-auto pr-1">
                {wardBreakdown.map(({ ward, units, verified, checkedIn, incidents: incCount, unassigned }) => (
                  <div
                    key={ward.id}
                    className="rounded-xl border border-slate-200 p-3.5 bg-slate-50/50"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                      <div>
                        <h3 className="text-xs font-bold text-slate-900">
                          {ward.name}{' '}
                          <span className="font-normal text-slate-500">
                            · {LGA_DEFINITIONS[ward.lgaId]?.displayName || ward.lgaId}
                          </span>
                        </h3>
                        <p className="text-[11px] text-slate-600 tabular-nums">
                          {units.length} PUs · {checkedIn} checked in · {verified} verified ·{' '}
                          {incCount} active incidents · {unassigned} unassigned
                        </p>
                      </div>
                    </div>
                    {units.length === 0 ? (
                      <p className="text-[11px] text-slate-500">No polling units match current filter.</p>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {units.map((u) => (
                          <button
                            key={u.pu.id}
                            type="button"
                            onClick={() => setSelectedPuId(u.pu.id)}
                            title={`${u.pu.puCode} · ${u.pu.name} (${STATE_VISUALS[u.visualState].label})`}
                            className={`px-2 py-1 rounded-md text-[11px] font-mono font-medium border transition-colors ${
                              selectedPuId === u.pu.id
                                ? 'ring-2 ring-slate-900 border-slate-900 bg-white text-slate-900'
                                : STATE_VISUALS[u.visualState].badgeClass
                            }`}
                          >
                            {u.pu.puCode.split('/').slice(-1)[0] || u.pu.puCode}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {viewMode === 'UNCOORDINATED' && (
              <div className="space-y-2">
                <div className="flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
                  <Info className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                  <span>
                    These polling units have official INEC/FDMIS records but do not yet have verified GPS
                    coordinates or a GPS check-in pin. Select any row to inspect operational status.
                  </span>
                </div>
                <div className="max-h-[390px] overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                  {uncoordinatedUnits.length === 0 ? (
                    <p className="p-6 text-center text-xs text-slate-500">
                      All polling units in this filter have verified coordinates or GPS check-in pins.
                    </p>
                  ) : (
                    uncoordinatedUnits.slice(0, 200).map((item) => (
                      <button
                        key={item.pu.id}
                        type="button"
                        onClick={() => setSelectedPuId(item.pu.id)}
                        className={`w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50 transition-colors ${
                          selectedPuId === item.pu.id ? 'bg-emerald-50/70' : ''
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-bold text-slate-900">
                              {item.pu.puCode}
                            </span>
                            <span className="text-xs text-slate-800 truncate">{item.pu.name}</span>
                          </div>
                          <p className="text-[11px] text-slate-500 truncate">
                            {item.pu.wardName} · {LGA_DEFINITIONS[item.pu.lgaId]?.displayName}
                          </p>
                        </div>
                        <span
                          className={`shrink-0 px-2 py-0.5 text-[10px] font-semibold rounded-md border ${
                            STATE_VISUALS[item.visualState].badgeClass
                          }`}
                        >
                          {STATE_VISUALS[item.visualState].label}
                        </span>
                      </button>
                    ))
                  )}
                </div>
                {uncoordinatedUnits.length > 200 && (
                  <p className="text-[11px] text-slate-500 text-right">
                    Showing first 200 of {uncoordinatedUnits.length} — refine search or ward filter to narrow down.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Right Detail Panel (Operational PU Inspector) */}
          <div className="p-4 bg-slate-50/40">
            {!selectedUnit ? (
              <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center p-4">
                <Navigation className="w-7 h-7 text-slate-300 mb-2" />
                <h3 className="text-sm font-bold text-slate-800">Polling Unit Inspector</h3>
                <p className="text-xs text-slate-500 mt-1 max-w-[240px]">
                  Select any GPS marker, Ward Grid cell, or Polling Unit directory entry to view full
                  status, assigned personnel, check-ins, incidents, and verification progress.
                </p>
              </div>
            ) : (
              <div className="space-y-3.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="font-mono text-xs font-bold text-emerald-800">
                      {selectedUnit.pu.puCode}
                    </span>
                    <h3 className="text-sm font-bold text-slate-900 mt-0.5">
                      {selectedUnit.pu.name}
                    </h3>
                    <p className="text-xs text-slate-600">
                      {selectedUnit.pu.wardName} ·{' '}
                      {LGA_DEFINITIONS[selectedUnit.pu.lgaId]?.displayName}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedPuId(null)}
                    className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
                    aria-label="Close polling unit detail"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`px-2 py-0.5 text-[11px] font-semibold rounded-md border ${
                      STATE_VISUALS[selectedUnit.visualState].badgeClass
                    }`}
                  >
                    {STATE_VISUALS[selectedUnit.visualState].label}
                  </span>
                  <span className="px-2 py-0.5 text-[11px] font-medium rounded-md border border-slate-200 bg-white text-slate-700">
                    {PU_STATUS_META[selectedUnit.pu.operationalStatus]?.label ||
                      selectedUnit.pu.operationalStatus}
                  </span>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2 text-xs">
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Coordinates</span>
                    <span className="font-mono text-slate-800 text-right">
                      {selectedUnit.hasVerifiedCoords
                        ? `${selectedUnit.pu.latitude?.toFixed(5)}, ${selectedUnit.pu.longitude?.toFixed(5)} (Verified)`
                        : selectedUnit.gpsCheckInCoords
                          ? `${selectedUnit.gpsCheckInCoords.lat.toFixed(5)}, ${selectedUnit.gpsCheckInCoords.lng.toFixed(5)} (Check-in)`
                          : 'Not yet verified'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Assigned Agent</span>
                    <span className="font-medium text-slate-900 text-right">
                      {selectedUnit.pu.assignedAgentName ||
                        selectedUnit.assignedUser?.displayName ||
                        'Unassigned'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Latest Check-In</span>
                    <span className="text-slate-800 text-right">
                      {selectedUnit.checkIn
                        ? `${selectedUnit.checkIn.agentName} · ${selectedUnit.checkIn.arrivalTimeText}`
                        : 'Not yet reported'}
                    </span>
                  </div>
                  {selectedUnit.checkIn?.locationExceptionFlag && (
                    <div className="rounded-md bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-[11px] text-amber-900">
                      Location review note: GPS reading was{' '}
                      {selectedUnit.checkIn.locationExceptionDistanceMeters}m from verified PU point (
                      {selectedUnit.checkIn.exceptionReviewStatus || 'PENDING_REVIEW'}).
                    </div>
                  )}
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Active Incidents</span>
                    <span className="font-semibold text-slate-900 tabular-nums">
                      {selectedUnit.activeIncidents.length} active / {selectedUnit.puIncidents.length} total
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Latest Result Status</span>
                    <span className="font-semibold text-slate-900">
                      {selectedUnit.result ? selectedUnit.result.verificationStatus : 'Not yet reported'}
                    </span>
                  </div>
                  {selectedUnit.result && (
                    <div className="pt-2 border-t border-slate-100 grid grid-cols-4 gap-1.5 text-center tabular-nums">
                      <div className="rounded bg-slate-50 py-1">
                        <div className="text-[10px] text-slate-500">APC</div>
                        <div className="text-xs font-bold text-slate-900">{selectedUnit.result.apcVotes ?? 0}</div>
                      </div>
                      <div className="rounded bg-slate-50 py-1">
                        <div className="text-[10px] text-slate-500">PDP</div>
                        <div className="text-xs font-bold text-slate-900">{selectedUnit.result.pdpVotes ?? 0}</div>
                      </div>
                      <div className="rounded bg-slate-50 py-1">
                        <div className="text-[10px] text-slate-500">ADC</div>
                        <div className="text-xs font-bold text-slate-900">{selectedUnit.result.adcVotes ?? 0}</div>
                      </div>
                      <div className="rounded bg-slate-50 py-1">
                        <div className="text-[10px] text-slate-500">OTH</div>
                        <div className="text-xs font-bold text-slate-900">{selectedUnit.result.othersVotes ?? 0}</div>
                      </div>
                    </div>
                  )}
                  <div className="flex justify-between gap-2 pt-1 border-t border-slate-100 text-[11px] text-slate-500">
                    <span>Last Updated</span>
                    <span>
                      {selectedUnit.pu.updatedAt
                        ? formatFirestoreTime(selectedUnit.pu.updatedAt)
                        : 'Not yet reported'}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg border border-slate-200 bg-white p-2">
                    <UserCheck className="w-3.5 h-3.5 text-teal-600 mx-auto" />
                    <div className="text-[10px] text-slate-500 mt-0.5">Presence</div>
                    <div className="text-xs font-bold text-slate-900">
                      {selectedUnit.checkIn ? 'Checked In' : 'Pending'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-2">
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-600 mx-auto" />
                    <div className="text-[10px] text-slate-500 mt-0.5">Incidents</div>
                    <div className="text-xs font-bold text-slate-900 tabular-nums">
                      {selectedUnit.activeIncidents.length}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-2">
                    {selectedUnit.visualState === 'VERIFIED' ? (
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 mx-auto" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5 text-slate-400 mx-auto" />
                    )}
                    <div className="text-[10px] text-slate-500 mt-0.5">EC8A</div>
                    <div className="text-xs font-bold text-slate-900">
                      {selectedUnit.result?.ec8aImageBase64 ? 'Attached' : 'None'}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* TURNOUT HEATMAP or INCIDENT HEATMAP ACROSS WARDS */
        <div className="grid grid-cols-1 xl:grid-cols-3 divide-y xl:divide-y-0 xl:divide-x divide-slate-200">
          <div className="xl:col-span-2 p-4 space-y-4">
            {groupedHeatmapLgas.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-600">
                No electoral wards loaded for the selected LGA scope.
              </div>
            ) : (
              groupedHeatmapLgas.map((group) => (
                <div key={group.lgaId} className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      {group.label} ({group.wards.length} Wards)
                    </h3>
                    <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                      {group.wards.reduce((s, w) => s + w.verifiedPuCount, 0)} verified PUs ·{' '}
                      {group.wards.reduce((s, w) => s + w.activeIncidents, 0)} active alerts
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
                    {group.wards.map((wm) => {
                      const isSelected = selectedHeatmapWardId === wm.wardId;
                      if (activeLayer === 'TURNOUT_HEATMAP') {
                        const style = TURNOUT_TIER_STYLES[wm.turnoutTier];
                        return (
                          <button
                            key={wm.wardId}
                            type="button"
                            onClick={() => setSelectedHeatmapWardId(wm.wardId)}
                            className={`rounded-xl border p-3 text-left transition-all ${style.cardClass} ${
                              isSelected ? 'ring-2 ring-slate-900 ring-offset-1' : 'hover:opacity-95'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-1.5">
                              <span className="text-xs font-bold leading-tight line-clamp-1">
                                {wm.wardName}
                              </span>
                              <span
                                className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums ${style.badgeClass}`}
                              >
                                {wm.turnoutPercent !== null ? `${wm.turnoutPercent}%` : '—'}
                              </span>
                            </div>
                            <p className="mt-1 font-mono text-[10px] opacity-80">
                              {wm.wardCode}
                            </p>
                            <div className="mt-2 flex items-center justify-between text-[11px] tabular-nums">
                              <span>
                                {wm.verifiedPuCount}/{wm.totalPuCount} PUs ver.
                              </span>
                              <span className="font-mono font-semibold">
                                {wm.verifiedTotalVotesCast.toLocaleString()} votes
                              </span>
                            </div>
                          </button>
                        );
                      }

                      const incStyle = INCIDENT_TIER_STYLES[wm.incidentTier];
                      return (
                        <button
                          key={wm.wardId}
                          type="button"
                          onClick={() => setSelectedHeatmapWardId(wm.wardId)}
                          className={`rounded-xl border p-3 text-left transition-all ${incStyle.cardClass} ${
                            isSelected ? 'ring-2 ring-slate-900 ring-offset-1' : 'hover:opacity-95'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-1.5">
                            <span className="text-xs font-bold leading-tight line-clamp-1">
                              {wm.wardName}
                            </span>
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums ${incStyle.badgeClass}`}
                            >
                              {wm.activeIncidents} active
                            </span>
                          </div>
                          <p className="mt-1 font-mono text-[10px] opacity-80">
                            {wm.wardCode}
                          </p>
                          <div className="mt-2 flex items-center justify-between text-[11px] tabular-nums">
                            <span>
                              {wm.criticalActiveIncidents > 0
                                ? `${wm.criticalActiveIncidents} critical`
                                : wm.highActiveIncidents > 0
                                  ? `${wm.highActiveIncidents} high`
                                  : 'Clear'}
                            </span>
                            <span className="font-mono">{wm.totalIncidents} total</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Right Detail Panel (Ward Heatmap Drilldown) */}
          <div className="p-4 bg-slate-50/40">
            {!selectedHeatmapWard ? (
              <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center p-4">
                <Compass className="w-7 h-7 text-slate-300 mb-2" />
                <h3 className="text-sm font-bold text-slate-800">Ward Intelligence Drilldown</h3>
                <p className="text-xs text-slate-500 mt-1 max-w-[240px]">
                  Select any ward tile in the {activeLayer === 'TURNOUT_HEATMAP' ? 'Turnout' : 'Incident'}{' '}
                  Heatmap to inspect turnout rates, verified PU tallies, and incident reports.
                </p>
              </div>
            ) : (
              <div className="space-y-3.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="font-mono text-xs font-bold text-[#06452F]">
                      {selectedHeatmapWard.wardCode}
                    </span>
                    <h3 className="text-sm font-bold text-slate-900 mt-0.5">
                      {selectedHeatmapWard.wardName} Ward
                    </h3>
                    <p className="text-xs text-slate-600">
                      {LGA_DEFINITIONS[selectedHeatmapWard.lgaId]?.displayName}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedHeatmapWardId(null)}
                    className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
                    aria-label="Close ward heatmap inspector"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                    <p className="text-[10.5px] text-slate-500">Turnout Rate</p>
                    <p className="mt-0.5 font-mono text-base font-bold text-[#06452F] tabular-nums">
                      {selectedHeatmapWard.turnoutPercent !== null
                        ? `${selectedHeatmapWard.turnoutPercent}%`
                        : 'No Data'}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                    <p className="text-[10.5px] text-slate-500">Verified PUs</p>
                    <p className="mt-0.5 font-mono text-base font-bold text-slate-900 tabular-nums">
                      {selectedHeatmapWard.verifiedPuCount} / {selectedHeatmapWard.totalPuCount}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                    <p className="text-[10.5px] text-slate-500">Reporting Rate</p>
                    <p className="mt-0.5 font-mono text-sm font-bold text-slate-900 tabular-nums">
                      {selectedHeatmapWard.reportingRatePercent}% ({selectedHeatmapWard.reportingPuCount} PUs)
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                    <p className="text-[10.5px] text-slate-500">Active Incidents</p>
                    <p
                      className={`mt-0.5 font-mono text-sm font-bold tabular-nums ${
                        selectedHeatmapWard.criticalActiveIncidents > 0
                          ? 'text-rose-700'
                          : 'text-slate-900'
                      }`}
                    >
                      {selectedHeatmapWard.activeIncidents} ({selectedHeatmapWard.criticalActiveIncidents} critical)
                    </p>
                  </div>
                </div>

                {selectedWardSummary && selectedWardSummary.verifiedPuCount > 0 ? (
                  <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2 text-xs">
                    <p className="font-semibold text-slate-800">
                      Verified Standings ({heatmapCategory === 'ALL' ? 'All Categories' : getElectionCategoryLabel(heatmapCategory)})
                    </p>
                    <div className="space-y-1.5">
                      {selectedWardSummary.candidateStandings.map((st) => (
                        <div key={st.candidateId} className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium text-slate-700">
                            <strong className="font-mono text-slate-900">{st.partyCode}</strong>
                            {st.candidateName !== st.partyCode ? ` · ${st.candidateName}` : ''}
                          </span>
                          <span className="font-mono font-bold text-slate-900 tabular-nums shrink-0">
                            {st.votes.toLocaleString()} ({st.percentage.toFixed(1)}%)
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-slate-200 bg-white p-3 text-xs text-slate-500">
                    No verified polling unit tallies recorded for this ward in the selected election category yet.
                  </div>
                )}

                {selectedWardIncidents.length > 0 ? (
                  <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2 text-xs">
                    <p className="font-semibold text-slate-800">
                      Recent Ward Incidents ({selectedHeatmapWard.totalIncidents})
                    </p>
                    <div className="space-y-1.5 max-h-40 overflow-y-auto">
                      {selectedWardIncidents.map((inc) => (
                        <div
                          key={inc.id}
                          className="rounded border border-slate-100 bg-slate-50 px-2.5 py-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-[10px] font-semibold text-slate-700">
                              {inc.puCode}
                            </span>
                            <span className="text-[10px] font-semibold text-rose-700">
                              {inc.urgency} · {inc.status}
                            </span>
                          </div>
                          <p className="font-medium text-slate-900 truncate">{inc.title}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
