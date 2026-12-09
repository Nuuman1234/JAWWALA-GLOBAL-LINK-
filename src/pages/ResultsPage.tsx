import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  FileImage,
  History,
  Lock,
  Plus,
  RefreshCw,
  Save,
  Send,
  ShieldAlert,
  Unlock,
  X,
} from 'lucide-react';
import { EmptyState } from '../components/EmptyState';
import { PartyLogo } from '../components/PartyLogo';
import { ResultBarChart } from '../components/ResultBarChart';
import { OfflineSyncBadge, VerificationStatusBadge } from '../components/StatusBadge';
import {
  BVAS_STATUS_OPTIONS,
  ELECTION_CATEGORY_KEYS,
  ELECTION_CATEGORY_META,
  ELECTION_STAGES,
  FIXED_PARTIES,
  LGA_DEFINITIONS,
  UserRole,
  VerificationStatus,
  formatFirestoreTime,
  getElectionCategoryLabel,
  isElectionCategoryOpen,
  normalizeElectionCategory,
  type ApprovedPuResult,
  type CandidateVoteBreakdownEntry,
  type ElectionCandidate,
  type ElectionCategoryKey,
  type GlobalSettings,
  type OfflineQueuedItem,
  type PartyCode,
  type PartyConfig,
  type PollingUnit,
  type ResultHistoryEntry,
  type ResultSubmission,
  type UserAccount,
} from '../types/fdmis';
import {
  analyzeResultDiscrepancies,
  getCanonicalApprovedPuResults,
  getPartyVisualTheme,
  rollUpCandidateVotesToPartyBuckets,
  summarizeVoteTotals,
  validateCandidateResultFigures,
} from '../utils/aggregationEngine';
import { processEvidenceFile } from '../utils/evidenceCompression';
import { resolveCategoryVoteSlots, type ResolvedCategoryVoteSlot } from '../services/candidateService';
import {
  clearDraft,
  enqueueOfflineSubmission,
  loadDraft,
  saveDraft,
} from '../services/offlineQueue';
import {
  fetchResultHistory,
  submitPollingUnitResult,
} from '../services/operationsService';

interface ResultsPageProps {
  user: UserAccount;
  pollingUnits: PollingUnit[];
  results: ResultSubmission[];
  approvedPuResults: ApprovedPuResult[];
  partyConfigs: Record<PartyCode, PartyConfig | null>;
  electionCandidates?: ElectionCandidate[];
  settings?: GlobalSettings | null;
  queuedItems?: OfflineQueuedItem[];
  isOnline: boolean;
  onRetrySync?: () => void;
  syncingNow?: boolean;
}

export function ResultsPage({
  user,
  pollingUnits,
  results,
  approvedPuResults,
  partyConfigs,
  electionCandidates = [],
  settings = null,
  queuedItems = [],
  isOnline,
  onRetrySync,
  syncingNow = false,
}: ResultsPageProps) {
  const isPuAgent = user.role === UserRole.POLLING_UNIT_AGENT;

  // Strictly scope selectable polling units for PU agents to their single assigned PU; Ordinary Users cannot submit results
  const selectablePus = useMemo(() => {
    if (user.role === UserRole.ORDINARY_USER) {
      return [];
    }
    if (isPuAgent) {
      return pollingUnits.filter((p) => p.id === user.assignedPollingUnitId);
    }
    return pollingUnits;
  }, [pollingUnits, isPuAgent, user.assignedPollingUnitId, user.role]);

  const defaultPuId =
    selectablePus.find((p) => p.id === user.assignedPollingUnitId)?.id ||
    selectablePus[0]?.id ||
    '';

  const [showForm, setShowForm] = useState(false);
  const [editingResult, setEditingResult] = useState<ResultSubmission | null>(null);

  const [puId, setPuId] = useState(defaultPuId);
  const [electionCategory, setElectionCategory] = useState<ElectionCategoryKey>('PRESIDENTIAL');
  const [candidateVotesMap, setCandidateVotesMap] = useState<Record<string, string>>({});
  const [registeredVoters, setRegisteredVoters] = useState('0');
  const [accreditedVoters, setAccreditedVoters] = useState('0');
  const [validVotes, setValidVotes] = useState('0');
  const [rejectedVotes, setRejectedVotes] = useState('0');
  const [totalVotesCastInput, setTotalVotesCastInput] = useState('0');
  const [bvasStatus, setBvasStatus] = useState<string>(BVAS_STATUS_OPTIONS[0]);
  const [bvasNotes, setBvasNotes] = useState('');
  const [submissionNotes, setSubmissionNotes] = useState('');
  const [ec8aBase64, setEc8aBase64] = useState<string | null>(null);
  const [ec8aFileName, setEc8aFileName] = useState<string | null>(null);

  const [reviewConfirmOpen, setReviewConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [listCategoryFilter, setListCategoryFilter] = useState<'ALL' | ElectionCategoryKey>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | VerificationStatus>('ALL');
  const [search, setSearch] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [historyTarget, setHistoryTarget] = useState<ResultSubmission | null>(null);
  const [historyEntries, setHistoryEntries] = useState<ResultHistoryEntry[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const selectedPu = useMemo(
    () => selectablePus.find((p) => p.id === puId) || null,
    [selectablePus, puId]
  );

  useEffect(() => {
    if (isPuAgent) {
      setPuId(user.assignedPollingUnitId || '');
    } else if (!puId && defaultPuId) {
      setPuId(defaultPuId);
    }
  }, [isPuAgent, user.assignedPollingUnitId, puId, defaultPuId]);

  const categorySlots = useMemo(
    () => resolveCategoryVoteSlots(electionCategory, electionCandidates, partyConfigs),
    [electionCategory, electionCandidates, partyConfigs]
  );

  // Ensure every active ballot slot has a numeric string input key
  useEffect(() => {
    setCandidateVotesMap((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const slot of categorySlots) {
        if (next[slot.candidateId] === undefined) {
          next[slot.candidateId] = '0';
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [categorySlots]);

  const draftKey = `result_draft_v3_${user.uid}_${puId || 'none'}__${electionCategory}`;

  useEffect(() => {
    if (!showForm || editingResult) return;
    let active = true;
    void loadDraft<Record<string, unknown>>(draftKey).then((draft) => {
      if (!active || !draft) return;
      if (draft.candidateVotesMap && typeof draft.candidateVotesMap === 'object') {
        const loadedMap: Record<string, string> = {};
        Object.entries(draft.candidateVotesMap as Record<string, unknown>).forEach(([k, v]) => {
          loadedMap[k] = String(v ?? '0');
        });
        setCandidateVotesMap((prev) => ({ ...prev, ...loadedMap }));
      }
      if (typeof draft.registeredVoters === 'string') setRegisteredVoters(draft.registeredVoters);
      if (typeof draft.accreditedVoters === 'string') setAccreditedVoters(draft.accreditedVoters);
      if (typeof draft.validVotes === 'string') setValidVotes(draft.validVotes);
      if (typeof draft.rejectedVotes === 'string') setRejectedVotes(draft.rejectedVotes);
      if (typeof draft.totalVotesCastInput === 'string') {
        setTotalVotesCastInput(draft.totalVotesCastInput);
      }
      if (typeof draft.bvasStatus === 'string' && draft.bvasStatus) setBvasStatus(draft.bvasStatus);
      if (typeof draft.bvasNotes === 'string') setBvasNotes(draft.bvasNotes);
      if (typeof draft.submissionNotes === 'string') setSubmissionNotes(draft.submissionNotes);
    });
    return () => {
      active = false;
    };
  }, [draftKey, showForm, editingResult]);

  useEffect(() => {
    if (!showForm || editingResult) return;
    const t = window.setTimeout(() => {
      void saveDraft(draftKey, {
        puId,
        electionCategory,
        candidateVotesMap,
        registeredVoters,
        accreditedVoters,
        validVotes,
        rejectedVotes,
        totalVotesCastInput,
        bvasStatus,
        bvasNotes,
        submissionNotes,
      });
    }, 350);
    return () => window.clearTimeout(t);
  }, [
    showForm,
    editingResult,
    draftKey,
    puId,
    electionCategory,
    candidateVotesMap,
    registeredVoters,
    accreditedVoters,
    validVotes,
    rejectedVotes,
    totalVotesCastInput,
    bvasStatus,
    bvasNotes,
    submissionNotes,
  ]);

  const candidateInputEntries = useMemo(
    () =>
      categorySlots.map((slot) => ({
        slot,
        votesStr: candidateVotesMap[slot.candidateId] ?? '0',
        votesNum: Math.max(0, Math.floor(Number(candidateVotesMap[slot.candidateId] ?? '0') || 0)),
      })),
    [categorySlots, candidateVotesMap]
  );

  const validation = useMemo(
    () =>
      validateCandidateResultFigures({
        entries: candidateInputEntries.map(({ slot, votesStr }) => ({
          candidateId: slot.candidateId,
          partyCode: slot.partyCode,
          partyName: slot.partyName,
          candidateName: slot.candidateName,
          votes: votesStr,
        })),
        registeredVoters,
        accreditedVoters,
        validVotes,
        rejectedVotes,
        totalVotesCast: totalVotesCastInput,
      }),
    [
      candidateInputEntries,
      registeredVoters,
      accreditedVoters,
      validVotes,
      rejectedVotes,
      totalVotesCastInput,
    ]
  );

  const rolledUpBuckets = useMemo(
    () =>
      rollUpCandidateVotesToPartyBuckets(
        candidateInputEntries.map(({ slot, votesNum }) => ({
          partyCode: slot.partyCode,
          votes: votesNum,
        }))
      ),
    [candidateInputEntries]
  );

  const candidateBreakdownPayload = useMemo<CandidateVoteBreakdownEntry[]>(
    () =>
      candidateInputEntries.map(({ slot, votesNum }) => ({
        candidateId: slot.candidateId,
        partyCode: slot.partyCode,
        partyName: slot.partyName,
        candidateName: slot.candidateName,
        votes: votesNum,
      })),
    [candidateInputEntries]
  );

  const candidateVotesRecord = useMemo(() => {
    const record: Record<string, number> = {};
    candidateInputEntries.forEach(({ slot, votesNum }) => {
      record[slot.candidateId] = votesNum;
    });
    return record;
  }, [candidateInputEntries]);

  const numericSnapshot = useMemo(
    () => ({
      apc: rolledUpBuckets.apcVotes,
      pdp: rolledUpBuckets.pdpVotes,
      adc: rolledUpBuckets.adcVotes,
      others: rolledUpBuckets.othersVotes,
      reg: Math.floor(Number(registeredVoters) || 0),
      acc: Math.floor(Number(accreditedVoters) || 0),
      valid: Math.floor(Number(validVotes) || 0),
      rej: Math.floor(Number(rejectedVotes) || 0),
      cast: Math.floor(Number(totalVotesCastInput) || 0),
    }),
    [rolledUpBuckets, registeredVoters, accreditedVoters, validVotes, rejectedVotes, totalVotesCastInput]
  );

  const isSelectedCategoryOpen = isElectionCategoryOpen(settings, electionCategory);
  const isCategoryClosedForActor =
    !isSelectedCategoryOpen && user.role !== UserRole.FULL_CONTROL_ADMIN;

  // Check if the selected (puId, electionCategory) already has an active non-rejected sheet when creating new
  const existingActiveForCategory = useMemo(() => {
    if (!puId || editingResult) return null;
    return (
      results.find(
        (r) =>
          r.puId === puId &&
          normalizeElectionCategory(r.electionCategory) === electionCategory &&
          r.verificationStatus !== VerificationStatus.REJECTED
      ) || null
    );
  }, [puId, editingResult, results, electionCategory]);

  // Quick status map across the 5 categories for the currently selected PU
  const categoryStatusForSelectedPu = useMemo(() => {
    const map: Partial<Record<ElectionCategoryKey, ResultSubmission>> = {};
    if (!puId) return map;
    for (const r of results) {
      if (r.puId !== puId) continue;
      const cat = normalizeElectionCategory(r.electionCategory);
      const existing = map[cat];
      if (!existing || existing.verificationStatus === VerificationStatus.REJECTED) {
        map[cat] = r;
      }
    }
    return map;
  }, [puId, results]);

  const liveDiscrepancyPreview = useMemo(() => {
    if (!selectedPu) return null;
    return analyzeResultDiscrepancies(
      {
        id: editingResult?.id,
        puId: selectedPu.id,
        puCode: selectedPu.puCode,
        apcVotes: numericSnapshot.apc,
        pdpVotes: numericSnapshot.pdp,
        adcVotes: numericSnapshot.adc,
        othersVotes: numericSnapshot.others,
        registeredVoters: numericSnapshot.reg,
        accreditedVoters: numericSnapshot.acc,
        validVotes: numericSnapshot.valid,
        rejectedVotes: numericSnapshot.rej,
        totalVotesCast: numericSnapshot.cast,
        ec8aImageBase64: ec8aBase64,
        electionCategory,
      },
      results
    );
  }, [selectedPu, editingResult?.id, numericSnapshot, ec8aBase64, electionCategory, results]);

  const canonicalApproved = useMemo(
    () => getCanonicalApprovedPuResults(approvedPuResults, results),
    [approvedPuResults, results]
  );

  const scopeSummary = useMemo(() => {
    const categoryCanonical = canonicalApproved.filter(
      (a) => normalizeElectionCategory(a.electionCategory) === electionCategory
    );
    const pendingCount = results.filter(
      (r) =>
        normalizeElectionCategory(r.electionCategory) === electionCategory &&
        (r.verificationStatus === VerificationStatus.SUBMITTED ||
          r.verificationStatus === VerificationStatus.PENDING_VERIFICATION ||
          r.verificationStatus === VerificationStatus.UNDER_REVIEW ||
          r.verificationStatus === VerificationStatus.DISCREPANCY_DETECTED)
    ).length;
    const expectedCount = selectablePus.length > 0 ? selectablePus.length : pollingUnits.length;
    const catCandidates = electionCandidates.filter(
      (c) => normalizeElectionCategory(c.electionCategory) === electionCategory
    );
    return summarizeVoteTotals(categoryCanonical, expectedCount, pendingCount, catCandidates);
  }, [
    canonicalApproved,
    results,
    selectablePus.length,
    pollingUnits.length,
    electionCategory,
    electionCandidates,
  ]);

  const resetFormVoteValues = useCallback(
    (cat: ElectionCategoryKey, targetPu: PollingUnit | null) => {
      const slots = resolveCategoryVoteSlots(cat, electionCandidates, partyConfigs);
      const zeroMap: Record<string, string> = {};
      slots.forEach((s) => {
        zeroMap[s.candidateId] = '0';
      });
      setCandidateVotesMap(zeroMap);
      setRegisteredVoters(String(targetPu?.registeredVoters || 0));
      setAccreditedVoters('0');
      setValidVotes('0');
      setRejectedVotes('0');
      setTotalVotesCastInput('0');
      setBvasStatus(BVAS_STATUS_OPTIONS[0]);
      setBvasNotes('');
      setSubmissionNotes('');
      setEc8aBase64(null);
      setEc8aFileName(null);
    },
    [electionCandidates, partyConfigs]
  );

  const handleSelectCategory = (cat: ElectionCategoryKey) => {
    setElectionCategory(cat);
    if (!editingResult) {
      const targetPu = selectablePus.find((p) => p.id === puId) || null;
      resetFormVoteValues(cat, targetPu);
    }
  };

  const openNewSubmission = (overrideCategory?: ElectionCategoryKey) => {
    const targetCat = overrideCategory || electionCategory;
    setEditingResult(null);
    const targetId = puId || defaultPuId;
    setPuId(targetId);
    setElectionCategory(targetCat);
    const pu = selectablePus.find((p) => p.id === targetId) || null;
    resetFormVoteValues(targetCat, pu);
    setReviewConfirmOpen(false);
    setFeedback(null);
    setShowForm(true);
  };

  const openReviseSubmission = (res: ResultSubmission) => {
    const cat = normalizeElectionCategory(res.electionCategory);
    const slots: ResolvedCategoryVoteSlot[] = resolveCategoryVoteSlots(
      cat,
      electionCandidates,
      partyConfigs
    );
    const initialVotes: Record<string, string> = {};
    slots.forEach((slot) => {
      const matched =
        res.candidateBreakdown?.find((b) => b.candidateId === slot.candidateId) ||
        res.candidateBreakdown?.find(
          (b) => b.partyCode.trim().toUpperCase() === slot.partyCode.trim().toUpperCase()
        );
      if (matched) {
        initialVotes[slot.candidateId] = String(matched.votes ?? 0);
      } else if (
        typeof res.candidateVotes?.[slot.candidateId] === 'number'
      ) {
        initialVotes[slot.candidateId] = String(res.candidateVotes[slot.candidateId]);
      } else if (!slot.isCustomCandidate) {
        initialVotes[slot.candidateId] =
          slot.partyCode === 'APC'
            ? String(res.apcVotes ?? 0)
            : slot.partyCode === 'PDP'
              ? String(res.pdpVotes ?? 0)
              : slot.partyCode === 'ADC'
                ? String(res.adcVotes ?? 0)
                : String(res.othersVotes ?? 0);
      } else {
        initialVotes[slot.candidateId] = '0';
      }
    });

    setEditingResult(res);
    setPuId(res.puId);
    setElectionCategory(cat);
    setCandidateVotesMap(initialVotes);
    setRegisteredVoters(String(res.registeredVoters));
    setAccreditedVoters(String(res.accreditedVoters));
    setValidVotes(String(res.validVotes));
    setRejectedVotes(String(res.rejectedVotes));
    setTotalVotesCastInput(String(res.totalVotesCast));
    setBvasStatus(res.bvasStatus || BVAS_STATUS_OPTIONS[0]);
    setBvasNotes(res.bvasNotes || '');
    setSubmissionNotes(res.submissionNotes || '');
    setEc8aBase64(res.ec8aImageBase64 || null);
    setEc8aFileName(res.ec8aFileName || null);
    setReviewConfirmOpen(false);
    setFeedback(null);
    setShowForm(true);
  };

  const handleEc8aChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFeedback(null);
    try {
      const processed = await processEvidenceFile(file);
      setEc8aBase64(processed.base64Data);
      setEc8aFileName(processed.fileName);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to process Form EC8A image.',
      });
    }
  };

  const executeSubmit = async (asDraft: boolean) => {
    if (!selectedPu) {
      setFeedback({ type: 'err', text: 'Select a valid assigned polling unit first.' });
      return;
    }

    if (isCategoryClosedForActor) {
      setFeedback({
        type: 'err',
        text: `${getElectionCategoryLabel(electionCategory)} is currently CLOSED by Full Control Admin.`,
      });
      return;
    }

    if (existingActiveForCategory && !editingResult) {
      setFeedback({
        type: 'err',
        text: `${selectedPu.puCode} already has a ${existingActiveForCategory.verificationStatus.replace(/_/g, ' ')} submission for ${getElectionCategoryLabel(electionCategory, true)}. Open it to revise instead of creating a duplicate.`,
      });
      return;
    }

    if (!validation.isValid) {
      setFeedback({ type: 'err', text: validation.errors[0] });
      return;
    }

    setSubmitting(true);
    setFeedback(null);

    const payload = {
      apcVotes: numericSnapshot.apc,
      pdpVotes: numericSnapshot.pdp,
      adcVotes: numericSnapshot.adc,
      othersVotes: numericSnapshot.others,
      candidateVotes: candidateVotesRecord,
      candidateBreakdown: candidateBreakdownPayload,
      registeredVoters: numericSnapshot.reg,
      accreditedVoters: numericSnapshot.acc,
      validVotes: numericSnapshot.valid,
      rejectedVotes: numericSnapshot.rej,
      totalVotesCast: numericSnapshot.cast,
      bvasStatus,
      bvasNotes,
      submissionNotes,
      electionCategory,
      ec8aImageBase64: ec8aBase64,
      ec8aFileName,
      targetResultId: editingResult?.id || undefined,
      asDraft,
    };

    const deterministicRevId = editingResult ? `res_rev_${editingResult.id}` : undefined;
    const catShort = getElectionCategoryLabel(electionCategory, true);

    if (!isOnline) {
      await enqueueOfflineSubmission({
        clientSubmissionId: deterministicRevId,
        ownerUid: user.uid,
        reportType: 'RESULT_SUBMISSION',
        puId: selectedPu.id,
        puCode: selectedPu.puCode,
        puName: selectedPu.name,
        lgaId: selectedPu.lgaId,
        wardId: selectedPu.wardId,
        summary: `${asDraft ? 'Draft' : 'Result'} [${catShort}] (APC ${numericSnapshot.apc}, PDP ${numericSnapshot.pdp}, ADC ${numericSnapshot.adc}, OTH ${numericSnapshot.others} · Total ${numericSnapshot.cast}) for ${selectedPu.puCode}`,
        payload,
        status: 'PENDING_SYNC',
      });
      if (!editingResult) {
        await clearDraft(draftKey);
      }
      setFeedback({
        type: 'ok',
        text: `Saved ${catShort} ${asDraft ? 'draft' : 'result'} offline on this device. It will synchronize automatically once internet connectivity returns.`,
      });
      setReviewConfirmOpen(false);
      setShowForm(false);
      setEditingResult(null);
      setSubmitting(false);
      return;
    }

    try {
      await submitPollingUnitResult(
        user,
        selectedPu,
        { ...payload, globalSettings: settings },
        editingResult,
        undefined,
        results
      );
      if (!editingResult) {
        await clearDraft(draftKey);
      }
      setFeedback({
        type: 'ok',
        text: asDraft
          ? `${catShort} result draft saved for ${selectedPu.puCode}.`
          : liveDiscrepancyPreview?.hasDiscrepancy
            ? `${catShort} result recorded for ${selectedPu.puCode} with automated discrepancy flag(s) queued for Verification Officer review.`
            : `${catShort} official result confirmed and recorded for ${selectedPu.puCode}.`,
      });
      setReviewConfirmOpen(false);
      setShowForm(false);
      setEditingResult(null);
    } catch (err) {
      if (!navigator.onLine) {
        await enqueueOfflineSubmission({
          clientSubmissionId: deterministicRevId,
          ownerUid: user.uid,
          reportType: 'RESULT_SUBMISSION',
          puId: selectedPu.id,
          puCode: selectedPu.puCode,
          puName: selectedPu.name,
          lgaId: selectedPu.lgaId,
          wardId: selectedPu.wardId,
          summary: `${asDraft ? 'Draft' : 'Result'} [${catShort}] (Total ${numericSnapshot.cast}) for ${selectedPu.puCode}`,
          payload,
          status: 'PENDING_SYNC',
        });
        setFeedback({
          type: 'ok',
          text: 'Connection lost during transmission. Saved safely offline on this device and queued for automatic synchronization.',
        });
        setReviewConfirmOpen(false);
        setShowForm(false);
        setEditingResult(null);
      } else {
        setFeedback({
          type: 'err',
          text: err instanceof Error ? err.message : 'Unable to submit polling unit result.',
        });
        setReviewConfirmOpen(false);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenReview = (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!selectedPu) {
      setFeedback({ type: 'err', text: 'Select a valid polling unit first.' });
      return;
    }
    if (isCategoryClosedForActor) {
      setFeedback({
        type: 'err',
        text: `${getElectionCategoryLabel(electionCategory)} is currently CLOSED by Full Control Admin.`,
      });
      return;
    }
    if (existingActiveForCategory && !editingResult) {
      setFeedback({
        type: 'err',
        text: `${selectedPu.puCode} already has a ${existingActiveForCategory.verificationStatus.replace(/_/g, ' ')} submission for ${getElectionCategoryLabel(electionCategory, true)}.`,
      });
      return;
    }
    if (!validation.isValid) {
      setFeedback({ type: 'err', text: validation.errors[0] });
      return;
    }
    setReviewConfirmOpen(true);
  };

  const openHistoryModal = async (res: ResultSubmission) => {
    setHistoryTarget(res);
    setHistoryEntries([]);
    setLoadingHistory(true);
    try {
      const entries = await fetchResultHistory(res.id);
      setHistoryEntries(entries);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to load immutable revision history.',
      });
    } finally {
      setLoadingHistory(false);
    }
  };

  const queuedResults = useMemo(
    () =>
      queuedItems.filter(
        (item) => item.reportType === 'RESULT_SUBMISSION' && item.status !== 'SYNCED'
      ),
    [queuedItems]
  );

  const filteredResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    return results.filter((r) => {
      if (
        listCategoryFilter !== 'ALL' &&
        normalizeElectionCategory(r.electionCategory) !== listCategoryFilter
      ) {
        return false;
      }
      if (statusFilter !== 'ALL' && r.verificationStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        r.puCode.toLowerCase().includes(q) ||
        r.puName.toLowerCase().includes(q) ||
        r.wardName.toLowerCase().includes(q) ||
        r.submittedByName.toLowerCase().includes(q)
      );
    });
  }, [results, listCategoryFilter, statusFilter, search]);

  const canRevise = (r: ResultSubmission) => {
    if (r.verificationStatus === VerificationStatus.VERIFIED) {
      return false;
    }
    const isEditableState =
      r.verificationStatus === VerificationStatus.DRAFT ||
      r.verificationStatus === VerificationStatus.REQUIRES_CORRECTION ||
      r.verificationStatus === VerificationStatus.DISCREPANCY_DETECTED;
    return (
      (r.submittedByUid === user.uid && isEditableState) ||
      user.role === UserRole.FULL_CONTROL_ADMIN
    );
  };

  return (
    <div className="space-y-3.5 sm:space-y-4">
      {/* Header Bar */}
      <div className="flex flex-col justify-between gap-3 fdmis-surface p-3 sm:p-3.5 sm:flex-row sm:items-center">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            Polling Unit Results &amp; Form EC8A Registry
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            Supports Stage One (Federal) &amp; Stage Two (State) election categories independently
            per Polling Unit, with mathematical validation and immutable revision tracking.
          </p>
        </div>
        {selectablePus.length > 0 ? (
          <button
            type="button"
            onClick={() => openNewSubmission()}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-lg bg-[#06452F] px-4 py-2 text-sm font-medium text-white hover:bg-[#043B29] whitespace-nowrap"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Submit {getElectionCategoryLabel(electionCategory, true)} Result</span>
          </button>
        ) : null}
      </div>

      {/* Two-Stage & 5-Category Selector */}
      <div className="fdmis-surface p-3 sm:p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-700">
            Election Stage &amp; Category Selection
          </p>
          {selectedPu ? (
            <span className="font-mono text-[11px] text-slate-600">
              Active PU: <strong>{selectedPu.puCode}</strong> ({selectedPu.name})
            </span>
          ) : null}
        </div>
        <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
          {ELECTION_STAGES.map((stage) => (
            <div
              key={stage.key}
              className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 space-y-2"
            >
              <p className="px-1 text-[11px] font-bold uppercase tracking-wide text-[#06452F]">
                {stage.label}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {stage.categories.map((catKey) => {
                  const meta = ELECTION_CATEGORY_META[catKey];
                  const active = electionCategory === catKey;
                  const catOpen = isElectionCategoryOpen(settings, catKey);
                  const existing = categoryStatusForSelectedPu[catKey];
                  return (
                    <button
                      key={catKey}
                      type="button"
                      onClick={() => handleSelectCategory(catKey)}
                      className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                        active
                          ? 'border-[#06452F] bg-[#06452F] text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span>{meta.shortLabel}</span>
                      <span
                        className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                          active
                            ? catOpen
                              ? 'bg-white/20 text-white'
                              : 'bg-red-500/80 text-white'
                            : catOpen
                              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                              : 'bg-red-50 text-red-800 border border-red-200'
                        }`}
                      >
                        {catOpen ? (
                          <Unlock className="h-2.5 w-2.5" aria-hidden="true" />
                        ) : (
                          <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                        )}
                        <span>{catOpen ? 'OPEN' : 'CLOSED'}</span>
                      </span>
                      {existing ? (
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            existing.verificationStatus === VerificationStatus.VERIFIED
                              ? active
                                ? 'bg-emerald-300 text-emerald-950'
                                : 'bg-emerald-100 text-emerald-900'
                              : active
                                ? 'bg-amber-300 text-amber-950'
                                : 'bg-amber-100 text-amber-900'
                          }`}
                        >
                          {existing.verificationStatus === VerificationStatus.VERIFIED
                            ? 'Verified'
                            : existing.verificationStatus === VerificationStatus.DRAFT
                              ? 'Draft'
                              : 'Submitted'}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* PU Agent missing assignment advisory */}
      {isPuAgent && selectablePus.length === 0 ? (
        <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
          <div>
            <p className="font-semibold">No Polling Unit Assigned to Your Account</p>
            <p className="mt-0.5">
              Polling Unit Agents can only submit results for their single assigned Polling Unit.
              Please contact your Ward Coordinator or Administrator to complete your Polling Unit
              assignment.
            </p>
          </div>
        </div>
      ) : null}

      {feedback ? (
        <div
          className={`rounded-lg border px-4 py-3 text-sm ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-900'
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      {/* Verified Scope Chart */}
      <ResultBarChart
        title={
          isPuAgent
            ? `Assigned PU Verified Result · ${getElectionCategoryLabel(electionCategory, true)}`
            : `Verified Standings · ${ELECTION_CATEGORY_META[electionCategory].label}`
        }
        subtitle={`Based strictly on ${scopeSummary.verifiedPuCount} verified polling unit(s) out of ${scopeSummary.expectedPuCount} in scope for ${ELECTION_CATEGORY_META[electionCategory].shortLabel}.`}
        summary={scopeSummary}
        partyConfigs={partyConfigs}
      />

      {/* Submission / Revision Form */}
      {showForm ? (
        <form
          onSubmit={handleOpenReview}
          className="fdmis-surface p-3.5 sm:p-4 space-y-3.5 sm:space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  {editingResult
                    ? `Revise Submission v${editingResult.version + 1} · ${editingResult.puCode}`
                    : 'New Polling Unit Result & Form EC8A Submission'}
                </h3>
                <span className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-[10px] font-bold text-[#06452F]">
                  {ELECTION_CATEGORY_META[electionCategory].stageLabel} ·{' '}
                  {ELECTION_CATEGORY_META[electionCategory].shortLabel}
                </span>
              </div>
              {editingResult?.reviewNote ? (
                <p className="mt-1 text-xs font-medium text-amber-800">
                  Reviewer Note: {editingResult.reviewNote}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setEditingResult(null);
              }}
              aria-label="Close result form"
              className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Closed Category / Existing Conflict Advisory */}
          {isCategoryClosedForActor ? (
            <div className="flex items-start gap-2.5 rounded-lg border border-red-300 bg-red-50 p-3.5 text-xs text-red-950">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
              <div>
                <p className="font-semibold">
                  {ELECTION_CATEGORY_META[electionCategory].label} is CLOSED
                </p>
                <p className="mt-0.5">
                  New submissions and resubmissions for this election category are currently closed
                  by the Full Control Admin. Previously submitted and verified sheets remain preserved.
                </p>
              </div>
            </div>
          ) : null}

          {existingActiveForCategory && !editingResult ? (
            <div
              className={`flex flex-col justify-between gap-2.5 rounded-lg border p-3.5 text-xs sm:flex-row sm:items-center ${
                existingActiveForCategory.verificationStatus === VerificationStatus.VERIFIED
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                  : 'border-amber-300 bg-amber-50 text-amber-950'
              }`}
            >
              <div className="flex items-start gap-2">
                <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div>
                  <p className="font-semibold">
                    {existingActiveForCategory.verificationStatus === VerificationStatus.VERIFIED
                      ? `Verified & Locked for ${ELECTION_CATEGORY_META[electionCategory].shortLabel}`
                      : `Active ${existingActiveForCategory.verificationStatus.replace(/_/g, ' ')} Sheet Exists`}
                  </p>
                  <p className="mt-0.5">
                    {selectedPu?.puCode} already has a sheet for this election category (v
                    {existingActiveForCategory.version}). Duplicate submissions are blocked to
                    protect collation integrity.
                  </p>
                </div>
              </div>
              {canRevise(existingActiveForCategory) ? (
                <button
                  type="button"
                  onClick={() => openReviseSubmission(existingActiveForCategory)}
                  className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg border border-amber-400 bg-white px-3 py-1.5 font-semibold text-amber-950 hover:bg-amber-100"
                >
                  <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Open Existing Sheet</span>
                </button>
              ) : null}
            </div>
          ) : null}

          {/* Polling Unit & Election Category Selector */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="res-pu" className="block text-xs font-medium text-slate-700">
                {isPuAgent ? 'Assigned Polling Unit (Locked)' : 'Polling Unit *'}
              </label>
              <select
                id="res-pu"
                required
                disabled={Boolean(editingResult) || isPuAgent}
                value={puId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setPuId(nextId);
                  const found = selectablePus.find((p) => p.id === nextId);
                  if (found && found.registeredVoters > 0) {
                    setRegisteredVoters(String(found.registeredVoters));
                  }
                }}
                className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 disabled:bg-slate-100"
              >
                {selectablePus.map((pu) => (
                  <option key={pu.id} value={pu.id}>
                    {pu.puCode} · {pu.name} ({pu.wardName})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="res-category" className="block text-xs font-medium text-slate-700">
                Election Stage &amp; Category *
              </label>
              <select
                id="res-category"
                disabled={Boolean(editingResult)}
                value={electionCategory}
                onChange={(e) =>
                  handleSelectCategory(normalizeElectionCategory(e.target.value))
                }
                className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 disabled:bg-slate-100"
              >
                {ELECTION_STAGES.map((stage) => (
                  <optgroup key={stage.key} label={stage.label}>
                    {stage.categories.map((catKey) => (
                      <option key={catKey} value={catKey}>
                        {ELECTION_CATEGORY_META[catKey].label}{' '}
                        {isElectionCategoryOpen(settings, catKey) ? '(OPEN)' : '(CLOSED)'}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
          </div>

          {/* Per-Category Candidate / Party Vote Entries Grid */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                {categorySlots.some((s) => s.isCustomCandidate)
                  ? `Candidate Vote Entries (${categorySlots.length} Registered Candidates — Enter 0 Where Applicable)`
                  : 'Party Vote Entries (All 4 Required — Enter 0 Where Applicable)'}
              </p>
              <span className="font-mono text-xs font-semibold text-[#06452F] tabular-nums">
                Candidate/Party Total: {validation.partySum.toLocaleString()}
              </span>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              {categorySlots.map((slot) => {
                const val = candidateVotesMap[slot.candidateId] ?? '0';
                const fixedCfg = slot.linkedFixedPartyCode
                  ? partyConfigs[slot.linkedFixedPartyCode]
                  : null;
                return (
                  <div
                    key={slot.candidateId}
                    className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {slot.linkedFixedPartyCode ? (
                        <PartyLogo
                          partyCode={slot.linkedFixedPartyCode}
                          partyConfig={fixedCfg}
                          size="md"
                        />
                      ) : (
                        <span
                          className={`inline-flex h-10 min-w-[44px] shrink-0 items-center justify-center rounded-lg border px-1.5 font-mono text-xs font-bold ${slot.badgeClass}`}
                        >
                          {slot.partyCode}
                        </span>
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-xs font-bold text-slate-900">
                            {slot.partyCode}
                          </span>
                          {slot.isCustomCandidate ? (
                            <span className="rounded bg-slate-200/70 px-1 py-0.5 font-mono text-[9px] text-slate-700">
                              #{slot.ballotOrder}
                            </span>
                          ) : null}
                        </div>
                        <p className="truncate text-xs font-medium text-slate-800">
                          {slot.isCustomCandidate ? slot.candidateName : slot.partyName}
                        </p>
                        {slot.isCustomCandidate ? (
                          <p className="truncate text-[11px] text-slate-500">
                            {slot.partyName}
                            {slot.runningMateName ? ` · ${slot.runningMateName}` : ''}
                          </p>
                        ) : null}
                      </div>
                    </div>
                    <div className="w-28 shrink-0">
                      <label htmlFor={`cand-votes-${slot.candidateId}`} className="sr-only">
                        {slot.partyCode} {slot.candidateName} votes
                      </label>
                      <input
                        id={`cand-votes-${slot.candidateId}`}
                        type="number"
                        min={0}
                        max={50000}
                        step={1}
                        required
                        disabled={isCategoryClosedForActor || Boolean(existingActiveForCategory && !editingResult)}
                        value={val}
                        onChange={(e) =>
                          setCandidateVotesMap((prev) => ({
                            ...prev,
                            [slot.candidateId]: e.target.value,
                          }))
                        }
                        className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 text-right font-mono text-sm font-semibold text-slate-900 tabular-nums focus:border-[#06452F] focus:outline-none disabled:bg-slate-100"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Voter Accounting Fields */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label htmlFor="res-reg" className="block text-xs font-medium text-slate-700">
                Total Registered Voters *
              </label>
              <input
                id="res-reg"
                type="number"
                min={0}
                max={50000}
                step={1}
                required
                value={registeredVoters}
                onChange={(e) => setRegisteredVoters(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm tabular-nums"
              />
            </div>

            <div>
              <label htmlFor="res-acc" className="block text-xs font-medium text-slate-700">
                Total Accredited Voters (BVAS) *
              </label>
              <input
                id="res-acc"
                type="number"
                min={0}
                max={50000}
                step={1}
                required
                value={accreditedVoters}
                onChange={(e) => setAccreditedVoters(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm tabular-nums"
              />
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="res-valid" className="block text-xs font-medium text-slate-700">
                  Total Valid Votes *
                </label>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  Party Sum: {validation.partySum.toLocaleString()}
                </span>
              </div>
              <input
                id="res-valid"
                type="number"
                min={0}
                max={50000}
                step={1}
                required
                value={validVotes}
                onChange={(e) => setValidVotes(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm tabular-nums"
              />
            </div>

            <div>
              <label htmlFor="res-rej" className="block text-xs font-medium text-slate-700">
                Rejected / Void Votes *
              </label>
              <input
                id="res-rej"
                type="number"
                min={0}
                max={50000}
                step={1}
                required
                value={rejectedVotes}
                onChange={(e) => setRejectedVotes(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm tabular-nums"
              />
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="res-cast" className="block text-xs font-medium text-slate-700">
                  Total Votes Cast *
                </label>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  Valid+Rej: {(numericSnapshot.valid + numericSnapshot.rej).toLocaleString()}
                </span>
              </div>
              <input
                id="res-cast"
                type="number"
                min={0}
                max={50000}
                step={1}
                required
                value={totalVotesCastInput}
                onChange={(e) => setTotalVotesCastInput(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm tabular-nums"
              />
            </div>

            <div>
              <label htmlFor="res-bvas" className="block text-xs font-medium text-slate-700">
                BVAS Operational Status
              </label>
              <select
                id="res-bvas"
                value={bvasStatus}
                onChange={(e) => setBvasStatus(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
              >
                {BVAS_STATUS_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Blocking Mathematical Errors */}
          {!validation.isValid ? (
            <div className="rounded-lg border border-red-300 bg-red-50 p-3.5 text-xs text-red-950">
              <p className="flex items-center gap-1.5 font-semibold">
                <ShieldAlert className="h-4 w-4 text-red-700" aria-hidden="true" />
                <span>Figure Validation Required Before Submission (Figures Are Not Auto-Modified)</span>
              </p>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
                {validation.errors.map((err) => (
                  <li key={err}>{err}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* Non-blocking Integrity & Duplicate / Discrepancy Preview Warnings */}
          {validation.warnings.length > 0 || (liveDiscrepancyPreview && liveDiscrepancyPreview.flags.length > 0) ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950">
              <p className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-4 w-4 text-amber-700" aria-hidden="true" />
                <span>Automated Discrepancy &amp; Integrity Check (Human Verification Required)</span>
              </p>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
                {Array.from(
                  new Set([...validation.warnings, ...(liveDiscrepancyPreview?.flags || [])])
                ).map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="res-ec8a" className="block text-xs font-medium text-slate-700">
                Form EC8A Photograph or Document (Compressed)
              </label>
              <label className="mt-1 flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 text-xs font-medium text-slate-700 hover:bg-slate-100">
                <FileImage className="h-4 w-4 text-slate-500" aria-hidden="true" />
                <span className="truncate">
                  {ec8aFileName ? `Attached: ${ec8aFileName}` : 'Upload Form EC8A Photo / PDF'}
                </span>
                <input
                  id="res-ec8a"
                  type="file"
                  accept="image/*,.pdf"
                  onChange={handleEc8aChange}
                  className="sr-only"
                />
              </label>
            </div>

            <div>
              <label htmlFor="res-bvas-notes" className="block text-xs font-medium text-slate-700">
                BVAS Notes
              </label>
              <input
                id="res-bvas-notes"
                type="text"
                value={bvasNotes}
                onChange={(e) => setBvasNotes(e.target.value)}
                placeholder="Any BVAS sync, battery, or accreditation observation..."
                className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 text-sm"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="res-sub-notes" className="block text-xs font-medium text-slate-700">
                Additional Remarks / Revision Notes
              </label>
              <input
                id="res-sub-notes"
                type="text"
                value={submissionNotes}
                onChange={(e) => setSubmissionNotes(e.target.value)}
                placeholder="Context for Verification Officers reviewing this sheet..."
                className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 text-sm"
              />
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-3">
            {!editingResult || editingResult.verificationStatus === VerificationStatus.DRAFT ? (
              <button
                type="button"
                disabled={
                  submitting ||
                  !validation.isValid ||
                  isCategoryClosedForActor ||
                  Boolean(existingActiveForCategory && !editingResult)
                }
                onClick={() => void executeSubmit(true)}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                <span>{isOnline ? 'Save Draft' : 'Save Draft Offline'}</span>
              </button>
            ) : null}
            <button
              type="submit"
              disabled={
                submitting ||
                !validation.isValid ||
                isCategoryClosedForActor ||
                Boolean(existingActiveForCategory && !editingResult)
              }
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#06452F] px-4 py-2 text-sm font-medium text-white hover:bg-[#043B29] disabled:opacity-50"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              <span>
                {!isOnline
                  ? 'Review & Queue Offline'
                  : editingResult
                    ? 'Review & Resubmit Result'
                    : 'Review & Confirm Submission'}
              </span>
            </button>
          </div>
        </form>
      ) : null}

      {/* Filter Bar */}
      <div className="flex flex-col gap-3 fdmis-surface p-3 sm:p-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-3">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search PU code, polling unit, ward, or agent..."
            className="min-h-[44px] w-full rounded-lg border border-slate-300 px-3 text-sm sm:max-w-xs"
          />
          <select
            aria-label="Filter by election category"
            value={listCategoryFilter}
            onChange={(e) =>
              setListCategoryFilter(e.target.value as 'ALL' | ElectionCategoryKey)
            }
            className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 text-sm"
          >
            <option value="ALL">All Categories</option>
            {ELECTION_STAGES.map((stage) => (
              <optgroup key={stage.key} label={stage.shortLabel}>
                {stage.categories.map((catKey) => (
                  <option key={catKey} value={catKey}>
                    {ELECTION_CATEGORY_META[catKey].shortLabel}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <select
            aria-label="Filter by verification status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'ALL' | VerificationStatus)}
            className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 text-sm"
          >
            <option value="ALL">All Statuses</option>
            {Object.values(VerificationStatus).map((st) => (
              <option key={st} value={st}>
                {st.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
        </div>
        <span className="font-mono text-xs text-slate-500 tabular-nums">
          {filteredResults.length} submission{filteredResults.length === 1 ? '' : 's'}
        </span>
      </div>

      {/* Pending Offline Results Queue */}
      {queuedResults.length > 0 ? (
        <section className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-amber-950">
                Pending Offline Result Submissions ({queuedResults.length})
              </h3>
              <p className="text-xs text-amber-900">
                Saved safely on this device. These polling unit results synchronize automatically once internet returns.
              </p>
            </div>
            {onRetrySync ? (
              <button
                type="button"
                disabled={!isOnline || syncingNow}
                onClick={onRetrySync}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${syncingNow ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>{syncingNow ? 'Syncing...' : 'Retry Sync'}</span>
              </button>
            ) : null}
          </div>
          <div className="divide-y divide-amber-200/70 rounded-lg border border-amber-200 bg-white">
            {queuedResults.map((item) => (
              <div
                key={item.clientSubmissionId}
                className="flex flex-col justify-between gap-2 p-3 sm:flex-row sm:items-center"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900">
                    {item.puCode} · {item.puName}
                  </p>
                  <p className="text-[11px] text-slate-600">{item.summary}</p>
                  <p className="text-[11px] text-slate-500">
                    Original Created: {formatFirestoreTime(item.createdAtIso)}
                    {item.syncedAtIso ? ` · Server Synced: ${formatFirestoreTime(item.syncedAtIso)}` : ''}
                  </p>
                  {item.errorMessage ? (
                    <p className="mt-0.5 text-[11px] text-red-700">{item.errorMessage}</p>
                  ) : null}
                </div>
                <OfflineSyncBadge status={item.status} />
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* Results List */}
      {filteredResults.length === 0 && queuedResults.length === 0 ? (
        <EmptyState
          title="No operational data has been submitted yet."
          description="No polling unit results or Form EC8A sheets have been submitted in your authorized scope yet."
        />
      ) : filteredResults.length === 0 ? null : (
        <div className="space-y-3">
          {filteredResults.map((res) => {
            const partyScores: Record<PartyCode, number> = {
              APC: Number(res.apcVotes ?? 0),
              PDP: Number(res.pdpVotes ?? 0),
              ADC: Number(res.adcVotes ?? 0),
              OTHERS: Number(res.othersVotes ?? 0),
            };
            return (
              <div
                key={res.id}
                className="fdmis-surface p-3.5 sm:p-4 space-y-3"
              >
                <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-start">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-[#06452F]">
                        {res.puCode}
                      </span>
                      <VerificationStatusBadge status={res.verificationStatus} />
                      <span className="font-mono text-[11px] text-slate-500">
                        v{res.version}
                      </span>
                      <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                        {getElectionCategoryLabel(res.electionCategory, true)}
                      </span>
                    </div>
                    <h3 className="mt-1 font-display text-sm font-semibold text-slate-900">
                      {res.puName}
                    </h3>
                    <p className="text-xs text-slate-500">
                      {res.wardName} · {LGA_DEFINITIONS[res.lgaId]?.shortName} · Submitted by{' '}
                      {res.submittedByName} · Orig: {formatFirestoreTime(res.clientCreatedAtIso || res.createdAt)} · Synced:{' '}
                      {formatFirestoreTime(res.serverSyncedAt || res.updatedAt)}
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void openHistoryModal(res)}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <History className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>History</span>
                    </button>
                    {canRevise(res) ? (
                      <button
                        type="button"
                        onClick={() => openReviseSubmission(res)}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#06452F] px-3 py-1 text-xs font-medium text-[#06452F] hover:bg-emerald-50"
                      >
                        <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {res.verificationStatus === VerificationStatus.DRAFT
                            ? 'Complete Draft'
                            : 'Revise'}
                        </span>
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* Candidate / Party Vote Pills */}
                {res.candidateBreakdown && res.candidateBreakdown.length > 0 ? (
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    {res.candidateBreakdown.map((entry) => {
                      const upperCode = entry.partyCode.trim().toUpperCase();
                      const isFixed =
                        upperCode === 'APC' ||
                        upperCode === 'PDP' ||
                        upperCode === 'ADC' ||
                        upperCode === 'OTHERS';
                      const visual = getPartyVisualTheme(upperCode);
                      return (
                        <div
                          key={`${entry.candidateId}_${entry.partyCode}`}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            {isFixed ? (
                              <PartyLogo
                                partyCode={upperCode as PartyCode}
                                partyConfig={partyConfigs[upperCode as PartyCode]}
                                size="xs"
                              />
                            ) : (
                              <span
                                className={`rounded border px-1 py-0.5 font-mono text-[10px] font-bold ${visual.badgeClass}`}
                              >
                                {upperCode}
                              </span>
                            )}
                            <div className="min-w-0">
                              <p className="font-mono text-xs font-bold text-slate-900">
                                {upperCode}
                              </p>
                              {entry.candidateName && entry.candidateName !== entry.partyName ? (
                                <p className="truncate text-[10px] text-slate-600">
                                  {entry.candidateName}
                                </p>
                              ) : null}
                            </div>
                          </div>
                          <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                            {Number(entry.votes ?? 0).toLocaleString()}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    {FIXED_PARTIES.map((p) => (
                      <div
                        key={p.code}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <PartyLogo
                            partyCode={p.code}
                            partyConfig={partyConfigs[p.code]}
                            size="xs"
                          />
                          <span className="font-mono text-xs font-bold text-slate-900">{p.code}</span>
                        </div>
                        <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                          {partyScores[p.code].toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                  <div className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                    <p className="text-[11px] text-slate-500">Registered</p>
                    <p className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                      {res.registeredVoters.toLocaleString()}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                    <p className="text-[11px] text-slate-500">Accredited</p>
                    <p className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                      {res.accreditedVoters.toLocaleString()}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                    <p className="text-[11px] text-slate-500">Valid Votes</p>
                    <p className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                      {res.validVotes.toLocaleString()}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                    <p className="text-[11px] text-slate-500">Rejected</p>
                    <p className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                      {res.rejectedVotes.toLocaleString()}
                    </p>
                  </div>
                  <div className="col-span-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 sm:col-span-1">
                    <p className="text-[11px] text-emerald-900">Total Cast</p>
                    <p className="font-mono text-sm font-bold text-[#06452F] tabular-nums">
                      {res.totalVotesCast.toLocaleString()}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                  <span>
                    BVAS: <span className="font-medium text-slate-800">{res.bvasStatus}</span>
                    {res.bvasNotes ? ` · ${res.bvasNotes}` : ''}
                  </span>
                  {res.ec8aFileName ? (
                    <span className="font-mono text-[11px] text-emerald-800">
                      EC8A Attached: {res.ec8aFileName}
                    </span>
                  ) : (
                    <span className="text-amber-700">No EC8A attachment</span>
                  )}
                </div>

                {res.discrepancyFlag && res.discrepancySummary ? (
                  <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
                    <span>
                      <strong>Discrepancy Flagged:</strong> {res.discrepancySummary}
                    </span>
                  </div>
                ) : null}

                {res.reviewNote ? (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                    <span className="font-semibold">
                      Verification Note ({res.reviewedByName || 'Reviewer'}):
                    </span>{' '}
                    {res.reviewNote}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {/* Review & Confirm Submission Modal */}
      {reviewConfirmOpen && selectedPu ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto fdmis-surface p-4 sm:p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Review &amp; Confirm PU Result · {getElectionCategoryLabel(electionCategory, true)}
                </h3>
                <p className="text-xs text-slate-500">
                  {selectedPu.puCode} · {selectedPu.name} ({selectedPu.wardName}) ·{' '}
                  {ELECTION_CATEGORY_META[electionCategory].label}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReviewConfirmOpen(false)}
                aria-label="Close confirmation modal"
                className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4 text-xs">
              <div className="space-y-2">
                <p className="font-semibold uppercase tracking-wide text-slate-500">
                  Candidate &amp; Party Votes Summary
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {candidateInputEntries.map(({ slot, votesNum }) => (
                    <div
                      key={slot.candidateId}
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        {slot.linkedFixedPartyCode ? (
                          <PartyLogo
                            partyCode={slot.linkedFixedPartyCode}
                            partyConfig={partyConfigs[slot.linkedFixedPartyCode]}
                            size="xs"
                          />
                        ) : (
                          <span
                            className={`rounded border px-1 py-0.5 font-mono text-[10px] font-bold ${slot.badgeClass}`}
                          >
                            {slot.partyCode}
                          </span>
                        )}
                        <div className="min-w-0">
                          <p className="font-mono font-bold text-slate-900">{slot.partyCode}</p>
                          {slot.isCustomCandidate ? (
                            <p className="truncate text-[10px] text-slate-600">
                              {slot.candidateName}
                            </p>
                          ) : null}
                        </div>
                      </div>
                      <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                        {votesNum.toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p>
                  Registered:{' '}
                  <strong className="font-mono">{numericSnapshot.reg.toLocaleString()}</strong>
                </p>
                <p>
                  Accredited:{' '}
                  <strong className="font-mono">{numericSnapshot.acc.toLocaleString()}</strong>
                </p>
                <p>
                  Valid Votes:{' '}
                  <strong className="font-mono">{numericSnapshot.valid.toLocaleString()}</strong>
                </p>
                <p>
                  Rejected:{' '}
                  <strong className="font-mono">{numericSnapshot.rej.toLocaleString()}</strong>
                </p>
                <p className="col-span-2 font-semibold text-[#06452F]">
                  Total Votes Cast:{' '}
                  <span className="font-mono">{numericSnapshot.cast.toLocaleString()}</span>
                </p>
              </div>

              {validation.warnings.length > 0 ? (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950">
                  <p className="font-semibold">Warnings Attached:</p>
                  <ul className="mt-1 list-disc pl-4">
                    {validation.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="text-slate-600">
                <p>
                  BVAS Status: <strong className="text-slate-800">{bvasStatus}</strong>
                </p>
                <p>
                  Form EC8A Attachment:{' '}
                  <strong className="text-slate-800">{ec8aFileName || 'None attached'}</strong>
                </p>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setReviewConfirmOpen(false)}
                className="min-h-[44px] rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Edit Figures
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void executeSubmit(false)}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#06452F] px-4 py-2 text-sm font-semibold text-white hover:bg-[#043B29] disabled:opacity-60"
              >
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                <span>
                  {submitting
                    ? 'Transmitting...'
                    : !isOnline
                      ? 'Confirm & Queue Offline'
                      : 'Confirm & Submit Result'}
                </span>
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Immutable Revision History Modal */}
      {historyTarget ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto fdmis-surface p-4 sm:p-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Immutable Result Revision History · {historyTarget.puCode}
                </h3>
                <p className="text-xs text-slate-500">
                  {historyTarget.puName} ·{' '}
                  {getElectionCategoryLabel(historyTarget.electionCategory)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistoryTarget(null)}
                aria-label="Close history modal"
                className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              {loadingHistory ? (
                <p className="text-sm text-slate-500">Loading revision trail...</p>
              ) : historyEntries.length === 0 ? (
                <p className="text-sm text-slate-500">No historical snapshots recorded.</p>
              ) : (
                historyEntries.map((entry) => (
                  <div
                    key={entry.id}
                    className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-slate-900">
                        {entry.action} ({entry.previousStatus} -&gt; {entry.newStatus})
                      </span>
                      <span className="font-mono text-slate-500">
                        {formatFirestoreTime(entry.createdAt)}
                      </span>
                    </div>
                    {entry.candidateBreakdown && entry.candidateBreakdown.length > 0 ? (
                      <p className="font-mono font-medium text-slate-800 tabular-nums">
                        {entry.candidateBreakdown
                          .map((b) => `${b.partyCode}: ${b.votes}`)
                          .join(' · ')}
                      </p>
                    ) : typeof entry.apcVotes === 'number' ? (
                      <p className="font-mono font-medium text-slate-800 tabular-nums">
                        APC: {entry.apcVotes} · PDP: {entry.pdpVotes ?? 0} · ADC:{' '}
                        {entry.adcVotes ?? 0} · OTHERS: {entry.othersVotes ?? 0}
                      </p>
                    ) : null}
                    <p className="font-mono text-slate-700 tabular-nums">
                      Reg: {entry.registeredVoters} · Acc: {entry.accreditedVoters} · Valid:{' '}
                      {entry.validVotes} · Rej: {entry.rejectedVotes} · Total:{' '}
                      {entry.totalVotesCast}
                    </p>
                    <p className="text-slate-600">
                      Actor: <span className="font-medium text-slate-800">{entry.actorName}</span>
                      {entry.note ? ` · ${entry.note}` : ''}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
