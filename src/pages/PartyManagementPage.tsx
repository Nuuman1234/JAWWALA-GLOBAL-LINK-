import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Edit3,
  Flag,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { PartyLogo } from '../components/PartyLogo';
import {
  deleteElectionCandidate,
  saveElectionCandidate,
} from '../services/candidateService';
import {
  fetchPartyConfigsFromServer,
  hasConfiguredPartyLogo,
  removePartyLogo,
  resolvePartyLogoDisplayUrl,
  uploadPartyLogo,
  validatePartyLogoFile,
} from '../services/partyService';
import {
  ELECTION_CATEGORY_META,
  ELECTION_STAGES,
  FIXED_PARTIES,
  FIXED_PARTY_MAP,
  UserRole,
  formatFirestoreTime,
  normalizeElectionCategory,
  type ElectionCandidate,
  type ElectionCategoryKey,
  type PartyCode,
  type PartyConfig,
  type UserAccount,
} from '../types/fdmis';
import { getPartyVisualTheme } from '../utils/aggregationEngine';

interface PartyManagementPageProps {
  user: UserAccount;
  partyConfigs: Record<PartyCode, PartyConfig | null>;
  electionCandidates?: ElectionCandidate[];
  onPartyConfigsRefreshed?: (configs: Record<PartyCode, PartyConfig | null>) => void;
}

function formatErrorMessage(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as { error?: string; operationType?: string; path?: string };
    if (parsed && typeof parsed.error === 'string') {
      if (parsed.error.toLowerCase().includes('permission')) {
        return 'Permission denied while saving to cloud storage. Confirm you are signed in as Full Control Admin and try again.';
      }
      return parsed.error;
    }
  } catch {
    // Plain error message
  }
  return raw;
}

function formatStorageLabel(config?: PartyConfig | null): string {
  if (!config || !hasConfiguredPartyLogo(config)) {
    return 'No logo uploaded — showing party abbreviation fallback';
  }
  switch (config.storageMode) {
    case 'firebase_storage':
      return 'Persisted in Firebase Cloud Storage';
    case 'firestore_asset_store':
      return 'Persisted in Cloud Asset Storage';
    case 'firestore_cloud':
      return 'Persisted in Cloud Database (Legacy Record)';
    default:
      return 'No logo uploaded — showing party abbreviation fallback';
  }
}

function formatFileSize(bytes?: number | null): string | null {
  if (!bytes || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  return `${Math.round(bytes / 1024)} KB`;
}

export function PartyManagementPage({
  user,
  partyConfigs,
  electionCandidates = [],
  onPartyConfigsRefreshed,
}: PartyManagementPageProps) {
  const isFullAdmin = user.role === UserRole.FULL_CONTROL_ADMIN;

  const [pendingFiles, setPendingFiles] = useState<Partial<Record<PartyCode, File>>>({});
  const [previewUrls, setPreviewUrls] = useState<Partial<Record<PartyCode, string>>>({});
  const [validatingParty, setValidatingParty] = useState<PartyCode | null>(null);
  const [uploadingParty, setUploadingParty] = useState<PartyCode | null>(null);
  const [removingParty, setRemovingParty] = useState<PartyCode | null>(null);
  const [confirmRemoveParty, setConfirmRemoveParty] = useState<PartyCode | null>(null);
  const [reloadingServer, setReloadingServer] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Per-category candidate & party slate state
  const [selectedCategory, setSelectedCategory] = useState<ElectionCategoryKey>('PRESIDENTIAL');
  const [showCandidateForm, setShowCandidateForm] = useState(false);
  const [editingCandidateId, setEditingCandidateId] = useState<string | null>(null);
  const [candPartyCode, setCandPartyCode] = useState('APC');
  const [candPartyName, setCandPartyName] = useState('All Progressives Congress');
  const [candName, setCandName] = useState('');
  const [candRunningMate, setCandRunningMate] = useState('');
  const [candBallotOrder, setCandBallotOrder] = useState('1');
  const [candIsActive, setCandIsActive] = useState(true);
  const [savingCandidate, setSavingCandidate] = useState(false);
  const [confirmDeleteCandidate, setConfirmDeleteCandidate] = useState<ElectionCandidate | null>(null);
  const [deletingCandidate, setDeletingCandidate] = useState(false);

  const previewUrlsRef = useRef(previewUrls);
  previewUrlsRef.current = previewUrls;

  const candidatesForCategory = useMemo(
    () =>
      electionCandidates
        .filter((c) => normalizeElectionCategory(c.electionCategory) === selectedCategory)
        .sort(
          (a, b) =>
            (a.ballotOrder ?? 99) - (b.ballotOrder ?? 99) ||
            a.partyCode.localeCompare(b.partyCode) ||
            a.candidateName.localeCompare(b.candidateName)
        ),
    [electionCandidates, selectedCategory]
  );

  const candidateCountByCategory = useMemo(() => {
    const counts: Record<ElectionCategoryKey, number> = {
      PRESIDENTIAL: 0,
      SENATORIAL: 0,
      HOUSE_OF_REPS: 0,
      GOVERNORSHIP: 0,
      STATE_ASSEMBLY: 0,
    };
    for (const c of electionCandidates) {
      if (c.isActive !== false) {
        counts[normalizeElectionCategory(c.electionCategory)] += 1;
      }
    }
    return counts;
  }, [electionCandidates]);

  // Clean up any ephemeral preview object URLs on unmount
  useEffect(() => {
    return () => {
      Object.values(previewUrlsRef.current).forEach((url) => {
        if (url && url.startsWith('blob:')) {
          URL.revokeObjectURL(url);
        }
      });
    };
  }, []);

  if (!isFullAdmin) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-900">
        Access Restricted: Only Full Control Admin can manage political party logos.
      </div>
    );
  }

  const revokeStagedPreview = (partyCode: PartyCode) => {
    const existing = previewUrlsRef.current[partyCode];
    if (existing && existing.startsWith('blob:')) {
      URL.revokeObjectURL(existing);
    }
  };

  const clearStagedSelection = (partyCode: PartyCode) => {
    revokeStagedPreview(partyCode);
    setPendingFiles((prev) => {
      const next = { ...prev };
      delete next[partyCode];
      return next;
    });
    setPreviewUrls((prev) => {
      const next = { ...prev };
      delete next[partyCode];
      return next;
    });
  };

  const handleSelectFile = async (partyCode: PartyCode, e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset input value so re-selecting the same file after error or replacement always fires onChange
    e.target.value = '';
    if (!file) return;

    setFeedback(null);
    setValidatingParty(partyCode);
    try {
      await validatePartyLogoFile(file);
      revokeStagedPreview(partyCode);
      // Ephemeral preview URL used strictly for pre-upload preview in browser memory (never persisted)
      const localPreviewUrl = URL.createObjectURL(file);
      setPendingFiles((prev) => ({ ...prev, [partyCode]: file }));
      setPreviewUrls((prev) => ({ ...prev, [partyCode]: localPreviewUrl }));
    } catch (err) {
      clearStagedSelection(partyCode);
      setFeedback({
        type: 'err',
        text: formatErrorMessage(
          err,
          'Invalid logo file. Only valid PNG, JPG, JPEG, or WebP images up to 5 MB are allowed.'
        ),
      });
    } finally {
      setValidatingParty(null);
    }
  };

  const refreshFromServer = async (silent = false) => {
    setReloadingServer(true);
    try {
      const serverConfigs = await fetchPartyConfigsFromServer();
      await Promise.all(
        Object.values(serverConfigs).map((cfg) =>
          cfg && hasConfiguredPartyLogo(cfg)
            ? resolvePartyLogoDisplayUrl(cfg, { forceServer: true })
            : Promise.resolve(null)
        )
      );
      onPartyConfigsRefreshed?.(serverConfigs);
      if (!silent) {
        const activeCount = Object.values(serverConfigs).filter((c) =>
          hasConfiguredPartyLogo(c)
        ).length;
        setFeedback({
          type: 'ok',
          text: `Reloaded authoritative party records from cloud server (${activeCount}/4 party logos confirmed).`,
        });
      }
    } catch (err) {
      if (!silent) {
        setFeedback({
          type: 'err',
          text: formatErrorMessage(
            err,
            'Unable to verify party logos from server. Check your internet connection.'
          ),
        });
      }
    } finally {
      setReloadingServer(false);
    }
  };

  const handleUpload = async (partyCode: PartyCode) => {
    const file = pendingFiles[partyCode];
    if (!file) return;
    setUploadingParty(partyCode);
    setFeedback(null);
    try {
      const result = await uploadPartyLogo(user, partyCode, file);

      // Reload authoritative server state immediately so UI reflects verified cloud storage
      try {
        const latestServerConfigs = await fetchPartyConfigsFromServer();
        onPartyConfigsRefreshed?.(latestServerConfigs);
      } catch {
        onPartyConfigsRefreshed?.({
          ...partyConfigs,
          [partyCode]: result.config,
        });
      }

      clearStagedSelection(partyCode);
      setFeedback({
        type: 'ok',
        text: `${result.replacedExisting ? 'Replaced' : 'Uploaded'} and verified official ${result.config.partyCode} (${result.config.partyName}) logo in permanent cloud storage. It will remain saved across refreshes, logins, and authorized devices.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: formatErrorMessage(
          err,
          `Unable to save ${partyCode} logo permanently. Verify your connection and try again.`
        ),
      });
    } finally {
      setUploadingParty(null);
    }
  };

  const handleConfirmRemove = async () => {
    if (!confirmRemoveParty) return;
    const partyCode = confirmRemoveParty;
    setRemovingParty(partyCode);
    setFeedback(null);
    try {
      const updated = await removePartyLogo(user, partyCode);
      clearStagedSelection(partyCode);

      try {
        const latestServerConfigs = await fetchPartyConfigsFromServer();
        onPartyConfigsRefreshed?.(latestServerConfigs);
      } catch {
        onPartyConfigsRefreshed?.({
          ...partyConfigs,
          [partyCode]: updated,
        });
      }

      setConfirmRemoveParty(null);
      setFeedback({
        type: 'ok',
        text: `Removed logo for ${partyCode} (${FIXED_PARTY_MAP[partyCode].name}) from permanent cloud storage. The party record remains preserved with its abbreviation badge.`,
      });
    } catch (err) {
      setConfirmRemoveParty(null);
      setFeedback({
        type: 'err',
        text: formatErrorMessage(
          err,
          `Unable to remove ${partyCode} logo from cloud storage. Please try again.`
        ),
      });
    } finally {
      setRemovingParty(null);
    }
  };

  const configuredCount = FIXED_PARTIES.filter((p) =>
    hasConfiguredPartyLogo(partyConfigs[p.code])
  ).length;

  const openAddCandidate = () => {
    setEditingCandidateId(null);
    setCandPartyCode('APC');
    setCandPartyName(FIXED_PARTY_MAP.APC.name);
    setCandName('');
    setCandRunningMate('');
    setCandBallotOrder(String(candidatesForCategory.length + 1));
    setCandIsActive(true);
    setFeedback(null);
    setShowCandidateForm(true);
  };

  const openEditCandidate = (c: ElectionCandidate) => {
    setEditingCandidateId(c.id);
    setCandPartyCode(c.partyCode);
    setCandPartyName(c.partyName);
    setCandName(c.candidateName);
    setCandRunningMate(c.runningMateName || '');
    setCandBallotOrder(String(c.ballotOrder ?? 1));
    setCandIsActive(c.isActive !== false);
    setFeedback(null);
    setShowCandidateForm(true);
  };

  const applyQuickParty = (code: string, fullName: string) => {
    setCandPartyCode(code);
    setCandPartyName(fullName);
  };

  const handleSaveCandidate = async (e: FormEvent) => {
    e.preventDefault();
    setSavingCandidate(true);
    setFeedback(null);
    try {
      await saveElectionCandidate(user, {
        id: editingCandidateId || undefined,
        electionCategory: selectedCategory,
        partyCode: candPartyCode,
        partyName: candPartyName,
        candidateName: candName,
        runningMateName: candRunningMate,
        ballotOrder: Number(candBallotOrder) || 1,
        isActive: candIsActive,
      });
      setFeedback({
        type: 'ok',
        text: `${editingCandidateId ? 'Updated' : 'Added'} ${candName.trim()} (${candPartyCode.trim().toUpperCase()}) for ${ELECTION_CATEGORY_META[selectedCategory].label}.`,
      });
      setShowCandidateForm(false);
      setEditingCandidateId(null);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: formatErrorMessage(err, 'Unable to save election candidate record.'),
      });
    } finally {
      setSavingCandidate(false);
    }
  };

  const handleToggleCandidateActive = async (c: ElectionCandidate) => {
    setSavingCandidate(true);
    setFeedback(null);
    try {
      await saveElectionCandidate(user, {
        id: c.id,
        electionCategory: normalizeElectionCategory(c.electionCategory),
        partyCode: c.partyCode,
        partyName: c.partyName,
        candidateName: c.candidateName,
        runningMateName: c.runningMateName || '',
        ballotOrder: c.ballotOrder ?? 1,
        isActive: c.isActive === false,
      });
      setFeedback({
        type: 'ok',
        text: `${c.candidateName} (${c.partyCode}) marked ${c.isActive === false ? 'Active' : 'Inactive'} on the ${ELECTION_CATEGORY_META[selectedCategory].shortLabel} ballot.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: formatErrorMessage(err, 'Unable to update candidate active status.'),
      });
    } finally {
      setSavingCandidate(false);
    }
  };

  const handleConfirmDeleteCandidate = async () => {
    if (!confirmDeleteCandidate) return;
    setDeletingCandidate(true);
    setFeedback(null);
    try {
      await deleteElectionCandidate(user, confirmDeleteCandidate);
      setFeedback({
        type: 'ok',
        text: `Removed candidate ${confirmDeleteCandidate.candidateName} (${confirmDeleteCandidate.partyCode}) from ${ELECTION_CATEGORY_META[selectedCategory].shortLabel}.`,
      });
      setConfirmDeleteCandidate(null);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: formatErrorMessage(err, 'Unable to remove candidate.'),
      });
      setConfirmDeleteCandidate(null);
    } finally {
      setDeletingCandidate(false);
    }
  };

  return (
    <div className="space-y-3.5 sm:space-y-4">
      <div className="fdmis-surface p-3.5 sm:p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#06452F] text-white">
              <Flag className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Fixed Political Party Management
              </h2>
              <p className="mt-0.5 text-xs text-slate-600">
                Exactly four immutable party options are authorized across FDMIS: APC, PDP, ADC,
                and OTHERS. Logos are validated (PNG, JPG, JPEG, WebP up to 5 MB) and stored
                permanently in cloud storage linked by party ID.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-900">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
              <span>{configuredCount}/4 Logos Saved</span>
            </span>
            <button
              type="button"
              disabled={reloadingServer || uploadingParty !== null || removingParty !== null}
              onClick={() => void refreshFromServer(false)}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-slate-500 ${reloadingServer ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{reloadingServer ? 'Verifying...' : 'Reload from Server'}</span>
            </button>
          </div>
        </div>
      </div>

      {feedback ? (
        <div
          role={feedback.type === 'err' ? 'alert' : 'status'}
          className={`flex items-start gap-2.5 rounded-lg border px-4 py-3 text-sm ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-900'
          }`}
        >
          {feedback.type === 'ok' ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
          ) : (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
          )}
          <span className="flex-1">{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss notification"
            className="rounded p-0.5 opacity-70 hover:opacity-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:gap-4 md:grid-cols-2">
        {FIXED_PARTIES.map((party) => {
          const config = partyConfigs[party.code];
          const hasSavedLogo = hasConfiguredPartyLogo(config);
          const stagedPreview = previewUrls[party.code];
          const stagedFile = pendingFiles[party.code];
          const isValidating = validatingParty === party.code;
          const isUploading = uploadingParty === party.code;
          const isRemoving = removingParty === party.code;
          const isBusy = isValidating || isUploading || isRemoving;
          const sizeLabel = formatFileSize(config?.fileSizeBytes);

          return (
            <div
              key={party.code}
              className="flex flex-col justify-between fdmis-surface p-3.5 sm:p-4"
            >
              <div>
                <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
                  <div className="flex items-center gap-3.5">
                    {stagedPreview ? (
                      <div className="relative flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-xl border-2 border-[#06452F] bg-white p-1">
                        <img
                          src={stagedPreview}
                          alt={`${party.code} pending upload preview`}
                          className="h-full w-full object-contain"
                        />
                        <span className="absolute bottom-0 left-0 right-0 bg-[#06452F]/90 py-0.5 text-center text-[9px] font-semibold uppercase tracking-wide text-white">
                          Preview
                        </span>
                      </div>
                    ) : (
                      <PartyLogo partyCode={party.code} partyConfig={config} size="xl" />
                    )}
                    <div>
                      <span
                        className={`inline-block rounded border px-2 py-0.5 font-mono text-xs font-bold ${party.badgeClass}`}
                      >
                        {party.code}
                      </span>
                      <h3 className="mt-1.5 font-display text-base font-semibold text-slate-900">
                        {party.name}
                      </h3>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {formatStorageLabel(config)}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="mt-4 space-y-2 text-xs text-slate-600">
                  <div className="flex items-center justify-between gap-2">
                    <span>Party ID:</span>
                    <span className="font-mono font-semibold text-slate-800">{party.code}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span>Current Asset:</span>
                    <span className="truncate font-mono text-slate-800">
                      {hasSavedLogo && config?.fileName
                        ? `${config.fileName}${sizeLabel ? ` (${sizeLabel})` : ''}`
                        : 'Abbreviation fallback only'}
                    </span>
                  </div>
                  {hasSavedLogo && config?.storagePath ? (
                    <div className="flex items-center justify-between gap-2">
                      <span>Storage Ref:</span>
                      <span className="truncate font-mono text-[11px] text-slate-600">
                        {config.storagePath}
                      </span>
                    </div>
                  ) : null}
                  {config?.updatedAt ? (
                    <div className="flex items-center justify-between gap-2">
                      <span>Last Updated:</span>
                      <span className="font-mono text-slate-800">
                        {formatFirestoreTime(config.updatedAt)} · {config.updatedByName}
                      </span>
                    </div>
                  ) : null}
                  {hasSavedLogo && config?.sha256Hash ? (
                    <div className="flex items-center justify-between gap-2">
                      <span>SHA-256:</span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {config.sha256Hash.slice(0, 16)}...
                      </span>
                    </div>
                  ) : null}
                </div>
              </div>

              <div className="mt-5 space-y-3 border-t border-slate-100 pt-4">
                <div className="flex items-center gap-2">
                  <label
                    className={`flex min-h-[44px] flex-1 cursor-pointer items-center justify-center gap-2 rounded-lg border border-slate-300 bg-slate-50 px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 ${
                      isBusy ? 'pointer-events-none opacity-60' : ''
                    }`}
                  >
                    <Upload className="h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
                    <span className="truncate">
                      {isValidating
                        ? 'Validating image...'
                        : stagedFile
                          ? `Selected: ${stagedFile.name}`
                          : hasSavedLogo
                            ? `Replace ${party.code} Logo`
                            : `Upload ${party.code} Logo`}
                    </span>
                    <input
                      type="file"
                      accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                      disabled={isBusy}
                      onChange={(e) => void handleSelectFile(party.code, e)}
                      className="sr-only"
                    />
                  </label>

                  {hasSavedLogo && !stagedFile ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setFeedback(null);
                        setConfirmRemoveParty(party.code);
                      }}
                      className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800 hover:bg-red-100 disabled:opacity-60"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                      <span>Remove</span>
                    </button>
                  ) : null}
                </div>

                {stagedFile ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleUpload(party.code)}
                      className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg bg-[#06452F] px-4 py-2 text-xs font-semibold text-white hover:bg-[#043B29] disabled:opacity-60"
                    >
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {isUploading
                          ? 'Saving & Verifying on Server...'
                          : hasSavedLogo
                            ? `Confirm & Replace ${party.code} Logo`
                            : `Confirm & Save ${party.code} Logo`}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => clearStagedSelection(party.code)}
                      className="min-h-[44px] rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                    >
                      Cancel
                    </button>
                  </div>
                ) : null}

                <p className="text-[11px] text-slate-500">
                  Accepted formats: PNG, JPG, JPEG, WebP (max 5 MB). Saved logos are verified on
                  the cloud server before confirmation.
                </p>
              </div>
            </div>
          );
        })}
      </div>

      {/* Per-Category Candidate & Party Slates Section */}
      <div className="fdmis-surface p-3.5 sm:p-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-[#06452F] border border-emerald-200">
              <Users className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900">
                Per-Category Candidate &amp; Party Slates
              </h3>
              <p className="mt-0.5 text-xs text-slate-600">
                Configure independent candidates and participating parties for each Federal and State
                election category. Categories without active custom candidates automatically default to
                the 4 fixed parties (APC, PDP, ADC, OTHERS).
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={openAddCandidate}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#06452F] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#043B29]"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Add {ELECTION_CATEGORY_META[selectedCategory].shortLabel} Candidate</span>
          </button>
        </div>

        {/* Stage & Category Tabs */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {ELECTION_STAGES.map((stage) => (
            <div
              key={stage.key}
              className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 space-y-2"
            >
              <p className="px-1 text-[11px] font-bold uppercase tracking-wide text-slate-600">
                {stage.label}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {stage.categories.map((catKey) => {
                  const meta = ELECTION_CATEGORY_META[catKey];
                  const active = selectedCategory === catKey;
                  const count = candidateCountByCategory[catKey];
                  return (
                    <button
                      key={catKey}
                      type="button"
                      onClick={() => {
                        setSelectedCategory(catKey);
                        setShowCandidateForm(false);
                        setEditingCandidateId(null);
                      }}
                      className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                        active
                          ? 'border-[#06452F] bg-[#06452F] text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span>{meta.shortLabel}</span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                          active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {count > 0 ? `${count} cand.` : '4 fixed'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Add / Edit Candidate Form */}
        {showCandidateForm ? (
          <form
            onSubmit={handleSaveCandidate}
            className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-3.5"
          >
            <div className="flex items-center justify-between border-b border-emerald-200/70 pb-2.5">
              <div>
                <h4 className="text-sm font-semibold text-slate-900">
                  {editingCandidateId
                    ? `Edit Candidate · ${ELECTION_CATEGORY_META[selectedCategory].label}`
                    : `Add Candidate · ${ELECTION_CATEGORY_META[selectedCategory].label}`}
                </h4>
                <p className="text-[11px] text-slate-600">
                  Scope: {ELECTION_CATEGORY_META[selectedCategory].constituencyScopeLabel}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowCandidateForm(false);
                  setEditingCandidateId(null);
                }}
                aria-label="Close candidate form"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-slate-600">Quick Party:</span>
              {[
                ...FIXED_PARTIES.map((p) => ({ code: p.code, name: p.name })),
                { code: 'NNPP', name: 'New Nigeria Peoples Party' },
                { code: 'LP', name: 'Labour Party' },
                { code: 'SDP', name: 'Social Democratic Party' },
                { code: 'APGA', name: 'All Progressives Grand Alliance' },
              ].map((qp) => (
                <button
                  key={qp.code}
                  type="button"
                  onClick={() => applyQuickParty(qp.code, qp.name)}
                  className={`rounded border px-2 py-0.5 font-mono text-[11px] font-semibold ${
                    candPartyCode.trim().toUpperCase() === qp.code
                      ? 'border-[#06452F] bg-[#06452F] text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {qp.code}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label htmlFor="cand-party-code" className="block text-xs font-medium text-slate-700">
                  Party Abbreviation / Code *
                </label>
                <input
                  id="cand-party-code"
                  type="text"
                  required
                  maxLength={24}
                  value={candPartyCode}
                  onChange={(e) => setCandPartyCode(e.target.value.toUpperCase())}
                  placeholder="e.g. APC, PDP, NNPP"
                  className="mt-1 min-h-[42px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm uppercase"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="cand-party-name" className="block text-xs font-medium text-slate-700">
                  Full Political Party Name *
                </label>
                <input
                  id="cand-party-name"
                  type="text"
                  required
                  maxLength={120}
                  value={candPartyName}
                  onChange={(e) => setCandPartyName(e.target.value)}
                  placeholder="e.g. All Progressives Congress"
                  className="mt-1 min-h-[42px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                />
              </div>

              <div>
                <label htmlFor="cand-name" className="block text-xs font-medium text-slate-700">
                  Candidate Full Name *
                </label>
                <input
                  id="cand-name"
                  type="text"
                  required
                  minLength={2}
                  maxLength={120}
                  value={candName}
                  onChange={(e) => setCandName(e.target.value)}
                  placeholder="Enter candidate full name"
                  className="mt-1 min-h-[42px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                />
              </div>

              <div>
                <label htmlFor="cand-running-mate" className="block text-xs font-medium text-slate-700">
                  Running Mate {selectedCategory === 'PRESIDENTIAL' || selectedCategory === 'GOVERNORSHIP' ? '(Optional)' : '(Optional)'}
                </label>
                <input
                  id="cand-running-mate"
                  type="text"
                  maxLength={120}
                  value={candRunningMate}
                  onChange={(e) => setCandRunningMate(e.target.value)}
                  placeholder="Deputy / Running Mate name"
                  className="mt-1 min-h-[42px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                />
              </div>

              <div>
                <label htmlFor="cand-order" className="block text-xs font-medium text-slate-700">
                  Ballot Display Order *
                </label>
                <input
                  id="cand-order"
                  type="number"
                  min={1}
                  max={100}
                  required
                  value={candBallotOrder}
                  onChange={(e) => setCandBallotOrder(e.target.value)}
                  className="mt-1 min-h-[42px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm tabular-nums"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-emerald-200/70 pt-3">
              <label className="flex items-center gap-2 text-xs font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={candIsActive}
                  onChange={(e) => setCandIsActive(e.target.checked)}
                  className="h-4 w-4 accent-[#06452F]"
                />
                <span>Active on Election Day result submission ballot</span>
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={savingCandidate}
                  onClick={() => {
                    setShowCandidateForm(false);
                    setEditingCandidateId(null);
                  }}
                  className="min-h-[40px] rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingCandidate}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#06452F] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#043B29] disabled:opacity-60"
                >
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>{savingCandidate ? 'Saving Candidate...' : 'Save Candidate'}</span>
                </button>
              </div>
            </div>
          </form>
        ) : null}

        {/* Candidates List for Selected Category */}
        {candidatesForCategory.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-xs text-slate-600">
            <p className="font-semibold text-slate-800">
              Using Default 4-Party Ballot for {ELECTION_CATEGORY_META[selectedCategory].label}
            </p>
            <p className="mt-1">
              No custom candidates are configured yet for this category, so field agents will record
              votes directly for APC, PDP, ADC, and OTHERS. Click{' '}
              <strong>Add {ELECTION_CATEGORY_META[selectedCategory].shortLabel} Candidate</strong>{' '}
              above to define named candidates and parties for this race.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
            {candidatesForCategory.map((cand) => {
              const upperParty = cand.partyCode.trim().toUpperCase();
              const isFixedLogo =
                upperParty === 'APC' ||
                upperParty === 'PDP' ||
                upperParty === 'ADC' ||
                upperParty === 'OTHERS';
              const visual = getPartyVisualTheme(upperParty);
              const active = cand.isActive !== false;
              return (
                <div
                  key={cand.id}
                  className="flex flex-col justify-between gap-3 p-3.5 sm:flex-row sm:items-center"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 font-mono text-xs font-bold text-slate-700">
                      #{cand.ballotOrder ?? 1}
                    </span>
                    {isFixedLogo ? (
                      <PartyLogo
                        partyCode={upperParty as PartyCode}
                        partyConfig={partyConfigs[upperParty as PartyCode]}
                        size="sm"
                      />
                    ) : (
                      <span
                        className={`inline-flex h-8 min-w-[44px] shrink-0 items-center justify-center rounded-lg border px-1.5 font-mono text-xs font-bold ${visual.badgeClass}`}
                      >
                        {upperParty}
                      </span>
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold text-sm text-slate-900">{cand.candidateName}</p>
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${visual.badgeClass}`}
                        >
                          {upperParty}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            active
                              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                              : 'bg-slate-100 text-slate-500 border border-slate-200'
                          }`}
                        >
                          {active ? 'Active' : 'Inactive'}
                        </span>
                      </div>
                      <p className="truncate text-xs text-slate-600">
                        {cand.partyName}
                        {cand.runningMateName ? ` · Running Mate: ${cand.runningMateName}` : ''}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={savingCandidate}
                      onClick={() => void handleToggleCandidateActive(cand)}
                      className="min-h-[34px] rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {active ? 'Deactivate' : 'Activate'}
                    </button>
                    <button
                      type="button"
                      disabled={savingCandidate}
                      onClick={() => openEditCandidate(cand)}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      disabled={deletingCandidate}
                      onClick={() => setConfirmDeleteCandidate(cand)}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-800 hover:bg-red-100 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Remove</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Explicit Confirmation Modal for Removing a Party Logo */}
      {confirmRemoveParty ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="remove-logo-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="w-full max-w-md fdmis-surface p-4 sm:p-5 shadow-xl">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-red-100 text-red-700">
                <Trash2 className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h3
                  id="remove-logo-modal-title"
                  className="font-display text-base font-semibold text-slate-900"
                >
                  Remove {confirmRemoveParty} Party Logo?
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  This will permanently delete the uploaded logo image for{' '}
                  <span className="font-semibold text-slate-900">
                    {confirmRemoveParty} ({FIXED_PARTY_MAP[confirmRemoveParty].name})
                  </span>{' '}
                  from cloud storage and revert all dashboards, result tables, and charts to the
                  official party abbreviation badge. The party record itself will not be deleted.
                </p>
              </div>
            </div>

            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={removingParty !== null}
                onClick={() => setConfirmRemoveParty(null)}
                className="min-h-[40px] rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={removingParty !== null}
                onClick={() => void handleConfirmRemove()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-red-700 px-4 py-2 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-60"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {removingParty === confirmRemoveParty
                    ? 'Removing from Cloud...'
                    : `Confirm Remove ${confirmRemoveParty} Logo`}
                </span>
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Confirmation Modal for Deleting an Election Candidate */}
      {confirmDeleteCandidate ? (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="w-full max-w-md fdmis-surface p-4 sm:p-5 shadow-xl">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-red-100 text-red-700">
                <Trash2 className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Remove {confirmDeleteCandidate.candidateName}?
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  Removes <strong>{confirmDeleteCandidate.candidateName}</strong> (
                  {confirmDeleteCandidate.partyCode}) from the{' '}
                  {ELECTION_CATEGORY_META[selectedCategory].label} slate. Existing submitted and
                  verified polling unit results remain completely preserved.
                </p>
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deletingCandidate}
                onClick={() => setConfirmDeleteCandidate(null)}
                className="min-h-[40px] rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingCandidate}
                onClick={() => void handleConfirmDeleteCandidate()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-red-700 px-4 py-2 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-60"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{deletingCandidate ? 'Removing...' : 'Confirm Remove'}</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
