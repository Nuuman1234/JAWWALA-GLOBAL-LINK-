import {
  FIXED_PARTIES,
  LGA_DEFINITIONS,
  TOTAL_EXPECTED_POLLING_UNITS,
  VerificationStatus,
  getApprovedPuDocId,
  isIncidentActive,
  isPuReporting,
  normalizeElectionCategory,
  type AggregatedResult,
  type ApprovedPuResult,
  type CandidateVoteBreakdownEntry,
  type ElectionCandidate,
  type ElectionCategoryKey,
  type IncidentReport,
  type LgaId,
  type PartyCode,
  type PollingUnit,
  type ResultSubmission,
  type Ward,
} from '../types/fdmis';

export interface PartyStanding {
  code: PartyCode;
  name: string;
  barColor: string;
  badgeClass: string;
  votes: number;
  percentage: number;
  rank: number;
}

export interface CandidateStanding {
  candidateId: string;
  partyCode: string;
  partyName: string;
  candidateName: string;
  barColor: string;
  badgeClass: string;
  votes: number;
  percentage: number;
  rank: number;
}

export interface VoteTotalsSummary {
  verifiedPuCount: number;
  expectedPuCount: number;
  pendingSubmissionCount: number;
  apcVotes: number;
  pdpVotes: number;
  adcVotes: number;
  othersVotes: number;
  registeredVoters: number;
  accreditedVoters: number;
  validVotes: number;
  rejectedVotes: number;
  totalVotesCast: number;
  standings: PartyStanding[];
  candidateStandings: CandidateStanding[];
}

export interface SubmissionValidationResult {
  isValid: boolean;
  errors: string[];
  warnings: string[];
  partySum: number;
  totalVotesCast: number;
}

const CUSTOM_PARTY_PALETTES: Array<{ barColor: string; badgeClass: string }> = [
  { barColor: '#059669', badgeClass: 'bg-emerald-100 text-emerald-900 border-emerald-200' },
  { barColor: '#7C3AED', badgeClass: 'bg-violet-100 text-violet-900 border-violet-200' },
  { barColor: '#EA580C', badgeClass: 'bg-orange-100 text-orange-900 border-orange-200' },
  { barColor: '#0891B2', badgeClass: 'bg-cyan-100 text-cyan-900 border-cyan-200' },
  { barColor: '#BE123C', badgeClass: 'bg-rose-100 text-rose-900 border-rose-200' },
  { barColor: '#4F46E5', badgeClass: 'bg-indigo-100 text-indigo-900 border-indigo-200' },
];

export function getPartyVisualTheme(partyCode: string): {
  barColor: string;
  badgeClass: string;
} {
  const normalized = (partyCode || '').trim().toUpperCase();
  const fixed = FIXED_PARTIES.find((p) => p.code === normalized);
  if (fixed) {
    return { barColor: fixed.barColor, badgeClass: fixed.badgeClass };
  }
  let hash = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    hash = (hash * 31 + normalized.charCodeAt(i)) >>> 0;
  }
  return CUSTOM_PARTY_PALETTES[hash % CUSTOM_PARTY_PALETTES.length];
}

export function rollUpCandidateVotesToPartyBuckets(
  entries: Array<{ partyCode: string; votes: number }>
): {
  apcVotes: number;
  pdpVotes: number;
  adcVotes: number;
  othersVotes: number;
} {
  let apcVotes = 0;
  let pdpVotes = 0;
  let adcVotes = 0;
  let othersVotes = 0;

  for (const item of entries) {
    const code = (item.partyCode || '').trim().toUpperCase();
    const votes = Math.max(0, Math.floor(Number(item.votes) || 0));
    if (code === 'APC') apcVotes += votes;
    else if (code === 'PDP') pdpVotes += votes;
    else if (code === 'ADC') adcVotes += votes;
    else othersVotes += votes;
  }

  return { apcVotes, pdpVotes, adcVotes, othersVotes };
}

export function validateResultFigures(input: {
  apcVotes: string | number;
  pdpVotes: string | number;
  adcVotes: string | number;
  othersVotes: string | number;
  registeredVoters: string | number;
  accreditedVoters: string | number;
  validVotes: string | number;
  rejectedVotes: string | number;
  totalVotesCast: string | number;
}): SubmissionValidationResult {
  return validateCandidateResultFigures({
    entries: [
      { candidateId: 'APC', partyCode: 'APC', partyName: 'All Progressives Congress', candidateName: 'APC', votes: input.apcVotes },
      { candidateId: 'PDP', partyCode: 'PDP', partyName: 'Peoples Democratic Party', candidateName: 'PDP', votes: input.pdpVotes },
      { candidateId: 'ADC', partyCode: 'ADC', partyName: 'African Democratic Congress', candidateName: 'ADC', votes: input.adcVotes },
      { candidateId: 'OTHERS', partyCode: 'OTHERS', partyName: 'Other Political Parties', candidateName: 'OTHERS', votes: input.othersVotes },
    ],
    registeredVoters: input.registeredVoters,
    accreditedVoters: input.accreditedVoters,
    validVotes: input.validVotes,
    rejectedVotes: input.rejectedVotes,
    totalVotesCast: input.totalVotesCast,
  });
}

export function validateCandidateResultFigures(input: {
  entries: Array<{
    candidateId: string;
    partyCode: string;
    partyName: string;
    candidateName: string;
    votes: string | number;
  }>;
  registeredVoters: string | number;
  accreditedVoters: string | number;
  validVotes: string | number;
  rejectedVotes: string | number;
  totalVotesCast: string | number;
}): SubmissionValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  let partySum = 0;
  for (const entry of input.entries) {
    const label =
      entry.candidateName && entry.candidateName !== entry.partyCode
        ? `${entry.partyCode} (${entry.candidateName}) votes`
        : `${entry.partyCode} votes`;
    const raw = typeof entry.votes === 'string' ? entry.votes.trim() : String(entry.votes);
    if (raw === '') {
      errors.push(`${label} is required (enter 0 if none).`);
      continue;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
      errors.push(`${label} must be a whole integer.`);
      continue;
    }
    if (parsed < 0) {
      errors.push(`${label} cannot be negative.`);
      continue;
    }
    if (parsed > 50000) {
      errors.push(`${label} exceeds polling unit upper limit (50,000).`);
    }
    partySum += parsed;
  }

  const statFields: Array<{ key: string; label: string; val: string | number }> = [
    { key: 'reg', label: 'Total registered voters', val: input.registeredVoters },
    { key: 'acc', label: 'Total accredited voters', val: input.accreditedVoters },
    { key: 'valid', label: 'Total valid votes', val: input.validVotes },
    { key: 'rej', label: 'Rejected votes', val: input.rejectedVotes },
    { key: 'cast', label: 'Total votes cast', val: input.totalVotesCast },
  ];

  const nums: Record<string, number> = {};
  for (const f of statFields) {
    const raw = typeof f.val === 'string' ? f.val.trim() : String(f.val);
    if (raw === '') {
      errors.push(`${f.label} is required (enter 0 if none).`);
      nums[f.key] = 0;
      continue;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
      errors.push(`${f.label} must be a whole integer.`);
      nums[f.key] = 0;
      continue;
    }
    if (parsed < 0) {
      errors.push(`${f.label} cannot be negative.`);
    }
    if (parsed > 50000) {
      errors.push(`${f.label} exceeds polling unit upper limit (50,000).`);
    }
    nums[f.key] = parsed;
  }

  const expectedTotalCast = nums.valid + nums.rej;

  if (nums.valid !== partySum) {
    errors.push(
      `Total valid votes (${nums.valid.toLocaleString()}) must equal the sum of all candidate/party votes (${partySum.toLocaleString()}).`
    );
  }

  if (nums.cast !== expectedTotalCast) {
    errors.push(
      `Total votes cast (${nums.cast.toLocaleString()}) must equal valid votes + rejected votes (${expectedTotalCast.toLocaleString()}).`
    );
  }

  if (nums.reg > 0 && nums.acc > nums.reg) {
    warnings.push(
      `Accredited voters (${nums.acc.toLocaleString()}) exceed registered voters (${nums.reg.toLocaleString()}).`
    );
  }
  if (nums.acc > 0 && nums.cast > nums.acc) {
    warnings.push(
      `Total votes cast (${nums.cast.toLocaleString()}) exceed accredited voters (${nums.acc.toLocaleString()}) — potential over-voting.`
    );
  }
  if (nums.reg > 0 && nums.cast > nums.reg) {
    warnings.push(
      `Total votes cast (${nums.cast.toLocaleString()}) exceed registered voters (${nums.reg.toLocaleString()}).`
    );
  }

  return {
    isValid: errors.length === 0,
    errors,
    warnings,
    partySum,
    totalVotesCast: nums.cast,
  };
}

export function buildPartyStandings(counts: {
  apcVotes: number;
  pdpVotes: number;
  adcVotes: number;
  othersVotes: number;
  validVotes?: number;
}): PartyStanding[] {
  const partyVoteMap: Record<PartyCode, number> = {
    APC: Math.max(0, counts.apcVotes || 0),
    PDP: Math.max(0, counts.pdpVotes || 0),
    ADC: Math.max(0, counts.adcVotes || 0),
    OTHERS: Math.max(0, counts.othersVotes || 0),
  };

  const denominator =
    counts.validVotes && counts.validVotes > 0
      ? counts.validVotes
      : partyVoteMap.APC + partyVoteMap.PDP + partyVoteMap.ADC + partyVoteMap.OTHERS;

  const sorted = [...FIXED_PARTIES]
    .map((p) => {
      const votes = partyVoteMap[p.code];
      const percentage = denominator > 0 ? Number(((votes / denominator) * 100).toFixed(2)) : 0;
      return {
        code: p.code,
        name: p.name,
        barColor: p.barColor,
        badgeClass: p.badgeClass,
        votes,
        percentage,
        rank: 0,
      };
    })
    .sort((a, b) => b.votes - a.votes);

  let currentRank = 1;
  sorted.forEach((item, idx) => {
    if (idx > 0 && item.votes < sorted[idx - 1].votes) {
      currentRank = idx + 1;
    }
    item.rank = item.votes > 0 ? currentRank : 0;
  });

  return sorted;
}

export function buildCandidateStandings(
  records: ApprovedPuResult[],
  configuredCandidates: ElectionCandidate[] = [],
  partyFallbackCounts?: {
    apcVotes: number;
    pdpVotes: number;
    adcVotes: number;
    othersVotes: number;
    validVotes?: number;
  }
): CandidateStanding[] {
  const tallyMap = new Map<
    string,
    {
      candidateId: string;
      partyCode: string;
      partyName: string;
      candidateName: string;
      votes: number;
      ballotOrder: number;
    }
  >();

  // Seed active configured candidates so 0-vote configured candidates are always listed
  configuredCandidates
    .filter((c) => c.isActive !== false)
    .forEach((c) => {
      tallyMap.set(c.id, {
        candidateId: c.id,
        partyCode: c.partyCode.toUpperCase(),
        partyName: c.partyName,
        candidateName: c.candidateName,
        votes: 0,
        ballotOrder: c.ballotOrder ?? 99,
      });
    });

  let anyCandidateBreakdownFound = false;
  for (const rec of records) {
    if (Array.isArray(rec.candidateBreakdown) && rec.candidateBreakdown.length > 0) {
      anyCandidateBreakdownFound = true;
      for (const entry of rec.candidateBreakdown) {
        const key = entry.candidateId || entry.partyCode.toUpperCase();
        const existing = tallyMap.get(key);
        const addedVotes = Math.max(0, Number(entry.votes) || 0);
        if (existing) {
          existing.votes += addedVotes;
        } else {
          tallyMap.set(key, {
            candidateId: key,
            partyCode: (entry.partyCode || 'OTHERS').toUpperCase(),
            partyName: entry.partyName || entry.partyCode,
            candidateName: entry.candidateName || entry.partyCode,
            votes: addedVotes,
            ballotOrder: 999,
          });
        }
      }
    } else if (rec.candidateVotes && Object.keys(rec.candidateVotes).length > 0) {
      anyCandidateBreakdownFound = true;
      for (const [cid, val] of Object.entries(rec.candidateVotes)) {
        const existing = tallyMap.get(cid);
        const addedVotes = Math.max(0, Number(val) || 0);
        if (existing) {
          existing.votes += addedVotes;
        } else {
          tallyMap.set(cid, {
            candidateId: cid,
            partyCode: cid.toUpperCase(),
            partyName: cid,
            candidateName: cid,
            votes: addedVotes,
            ballotOrder: 999,
          });
        }
      }
    } else if (configuredCandidates.length > 0) {
      // Legacy record without candidateBreakdown while custom candidates exist: attribute by partyCode if unique
      const partyTotals: Array<[PartyCode, number]> = [
        ['APC', Number(rec.apcVotes || 0)],
        ['PDP', Number(rec.pdpVotes || 0)],
        ['ADC', Number(rec.adcVotes || 0)],
        ['OTHERS', Number(rec.othersVotes || 0)],
      ];
      for (const [pCode, v] of partyTotals) {
        if (v <= 0) continue;
        const match = Array.from(tallyMap.values()).find((x) => x.partyCode === pCode);
        if (match) {
          match.votes += v;
        } else {
          const fallbackKey = pCode;
          const prev = tallyMap.get(fallbackKey);
          if (prev) prev.votes += v;
          else {
            const fixedMeta = FIXED_PARTIES.find((p) => p.code === pCode);
            tallyMap.set(fallbackKey, {
              candidateId: fallbackKey,
              partyCode: pCode,
              partyName: fixedMeta?.name || pCode,
              candidateName: pCode,
              votes: v,
              ballotOrder: 999,
            });
          }
        }
      }
    }
  }

  // Fallback to standard 4 parties when no custom candidates and no candidate breakdowns exist
  if (tallyMap.size === 0 || (!anyCandidateBreakdownFound && configuredCandidates.length === 0)) {
    const partyCounts = partyFallbackCounts || {
      apcVotes: records.reduce((s, r) => s + Number(r.apcVotes || 0), 0),
      pdpVotes: records.reduce((s, r) => s + Number(r.pdpVotes || 0), 0),
      adcVotes: records.reduce((s, r) => s + Number(r.adcVotes || 0), 0),
      othersVotes: records.reduce((s, r) => s + Number(r.othersVotes || 0), 0),
      validVotes: records.reduce((s, r) => s + Number(r.validVotes || 0), 0),
    };
    return buildPartyStandings(partyCounts).map((p) => ({
      candidateId: p.code,
      partyCode: p.code,
      partyName: p.name,
      candidateName: p.code,
      barColor: p.barColor,
      badgeClass: p.badgeClass,
      votes: p.votes,
      percentage: p.percentage,
      rank: p.rank,
    }));
  }

  const totalVotesSum = Array.from(tallyMap.values()).reduce((sum, x) => sum + x.votes, 0);
  const validVotesTotal = records.reduce((sum, r) => sum + Number(r.validVotes || 0), 0);
  const denominator = validVotesTotal > 0 ? validVotesTotal : totalVotesSum;

  const sorted = Array.from(tallyMap.values())
    .map((item) => {
      const visual = getPartyVisualTheme(item.partyCode);
      const percentage =
        denominator > 0 ? Number(((item.votes / denominator) * 100).toFixed(2)) : 0;
      return {
        candidateId: item.candidateId,
        partyCode: item.partyCode,
        partyName: item.partyName,
        candidateName: item.candidateName,
        barColor: visual.barColor,
        badgeClass: visual.badgeClass,
        votes: item.votes,
        percentage,
        rank: 0,
        ballotOrder: item.ballotOrder,
      };
    })
    .sort((a, b) => b.votes - a.votes || a.ballotOrder - b.ballotOrder);

  let currentRank = 1;
  sorted.forEach((item, idx) => {
    if (idx > 0 && item.votes < sorted[idx - 1].votes) {
      currentRank = idx + 1;
    }
    item.rank = item.votes > 0 ? currentRank : 0;
  });

  return sorted.map(({ ballotOrder: _ignored, ...rest }) => rest);
}

export function getCanonicalApprovedPuResults(
  approvedPuResults: ApprovedPuResult[],
  submissions: ResultSubmission[],
  categoryFilter?: 'ALL' | ElectionCategoryKey | string
): ApprovedPuResult[] {
  const byPuCategory = new Map<string, ApprovedPuResult>();
  const targetCategory =
    categoryFilter && categoryFilter !== 'ALL' ? normalizeElectionCategory(categoryFilter) : null;

  // First, seed from canonical approved_pu_results collection (authoritative, 1 per (PU, Category))
  for (const item of approvedPuResults) {
    const itemCat = normalizeElectionCategory(item.electionCategory);
    if (targetCategory && itemCat !== targetCategory) continue;
    const compositeKey = getApprovedPuDocId(item.puId, itemCat);
    byPuCategory.set(compositeKey, {
      ...item,
      electionCategory: itemCat,
    });
  }

  // Fallback for any legacy VERIFIED result_submissions created prior to approved_pu_results backfill
  for (const sub of submissions) {
    if (sub.verificationStatus !== VerificationStatus.VERIFIED) continue;
    const subCat = normalizeElectionCategory(sub.electionCategory);
    if (targetCategory && subCat !== targetCategory) continue;
    const compositeKey = getApprovedPuDocId(sub.puId, subCat);
    if (byPuCategory.has(compositeKey)) continue;
    byPuCategory.set(compositeKey, {
      id: compositeKey,
      puId: sub.puId,
      puCode: sub.puCode,
      puName: sub.puName,
      lgaId: sub.lgaId,
      wardId: sub.wardId,
      wardName: sub.wardName,
      electionCategory: subCat,
      sourceSubmissionId: sub.id,
      submittedByUid: sub.submittedByUid,
      submittedByName: sub.submittedByName,
      approvedByUid: sub.reviewedByUid,
      approvedByName: sub.reviewedByName,
      apcVotes: Number(sub.apcVotes || 0),
      pdpVotes: Number(sub.pdpVotes || 0),
      adcVotes: Number(sub.adcVotes || 0),
      othersVotes: Number(sub.othersVotes || 0),
      candidateVotes: sub.candidateVotes,
      candidateBreakdown: sub.candidateBreakdown,
      registeredVoters: sub.registeredVoters,
      accreditedVoters: sub.accreditedVoters,
      validVotes: sub.validVotes,
      rejectedVotes: sub.rejectedVotes,
      totalVotesCast: sub.totalVotesCast,
      approvedAt: sub.reviewedAt || sub.updatedAt,
      updatedAt: sub.updatedAt,
    });
  }

  return Array.from(byPuCategory.values());
}

export function summarizeVoteTotals(
  records: ApprovedPuResult[],
  expectedPuCount: number,
  pendingSubmissionCount = 0,
  configuredCandidates: ElectionCandidate[] = []
): VoteTotalsSummary {
  let apcVotes = 0;
  let pdpVotes = 0;
  let adcVotes = 0;
  let othersVotes = 0;
  let registeredVoters = 0;
  let accreditedVoters = 0;
  let validVotes = 0;
  let rejectedVotes = 0;
  let totalVotesCast = 0;

  for (const r of records) {
    apcVotes += Number(r.apcVotes || 0);
    pdpVotes += Number(r.pdpVotes || 0);
    adcVotes += Number(r.adcVotes || 0);
    othersVotes += Number(r.othersVotes || 0);
    registeredVoters += Number(r.registeredVoters || 0);
    accreditedVoters += Number(r.accreditedVoters || 0);
    validVotes += Number(r.validVotes || 0);
    rejectedVotes += Number(r.rejectedVotes || 0);
    totalVotesCast += Number(r.totalVotesCast || 0);
  }

  return {
    verifiedPuCount: records.length,
    expectedPuCount,
    pendingSubmissionCount,
    apcVotes,
    pdpVotes,
    adcVotes,
    othersVotes,
    registeredVoters,
    accreditedVoters,
    validVotes,
    rejectedVotes,
    totalVotesCast,
    standings: buildPartyStandings({
      apcVotes,
      pdpVotes,
      adcVotes,
      othersVotes,
      validVotes,
    }),
    candidateStandings: buildCandidateStandings(records, configuredCandidates, {
      apcVotes,
      pdpVotes,
      adcVotes,
      othersVotes,
      validVotes,
    }),
  };
}

export interface AggregationDelta {
  puCountDelta: number;
  apcVotesDelta: number;
  pdpVotesDelta: number;
  adcVotesDelta: number;
  othersVotesDelta: number;
  registeredVotersDelta: number;
  accreditedVotersDelta: number;
  validVotesDelta: number;
  rejectedVotesDelta: number;
  totalVotesCastDelta: number;
  candidateVotesDelta: Record<string, number>;
  breakdownTemplate: CandidateVoteBreakdownEntry[];
}

export function computeAggregationDelta(
  prev: Pick<
    ApprovedPuResult,
    | 'apcVotes'
    | 'pdpVotes'
    | 'adcVotes'
    | 'othersVotes'
    | 'candidateVotes'
    | 'candidateBreakdown'
    | 'registeredVoters'
    | 'accreditedVoters'
    | 'validVotes'
    | 'rejectedVotes'
    | 'totalVotesCast'
  > | null,
  next: Pick<
    ApprovedPuResult,
    | 'apcVotes'
    | 'pdpVotes'
    | 'adcVotes'
    | 'othersVotes'
    | 'candidateVotes'
    | 'candidateBreakdown'
    | 'registeredVoters'
    | 'accreditedVoters'
    | 'validVotes'
    | 'rejectedVotes'
    | 'totalVotesCast'
  > | null
): AggregationDelta {
  const prevCand = prev?.candidateVotes || {};
  const nextCand = next?.candidateVotes || {};
  const allCandKeys = new Set([...Object.keys(prevCand), ...Object.keys(nextCand)]);
  const candidateVotesDelta: Record<string, number> = {};
  allCandKeys.forEach((k) => {
    candidateVotesDelta[k] = Number(nextCand[k] ?? 0) - Number(prevCand[k] ?? 0);
  });

  const breakdownMap = new Map<string, CandidateVoteBreakdownEntry>();
  (prev?.candidateBreakdown || []).forEach((b) => {
    breakdownMap.set(b.candidateId, { ...b, votes: 0 });
  });
  (next?.candidateBreakdown || []).forEach((b) => {
    breakdownMap.set(b.candidateId, { ...b, votes: 0 });
  });

  return {
    puCountDelta: (next ? 1 : 0) - (prev ? 1 : 0),
    apcVotesDelta: (next?.apcVotes ?? 0) - (prev?.apcVotes ?? 0),
    pdpVotesDelta: (next?.pdpVotes ?? 0) - (prev?.pdpVotes ?? 0),
    adcVotesDelta: (next?.adcVotes ?? 0) - (prev?.adcVotes ?? 0),
    othersVotesDelta: (next?.othersVotes ?? 0) - (prev?.othersVotes ?? 0),
    registeredVotersDelta: (next?.registeredVoters ?? 0) - (prev?.registeredVoters ?? 0),
    accreditedVotersDelta: (next?.accreditedVoters ?? 0) - (prev?.accreditedVoters ?? 0),
    validVotesDelta: (next?.validVotes ?? 0) - (prev?.validVotes ?? 0),
    rejectedVotesDelta: (next?.rejectedVotes ?? 0) - (prev?.rejectedVotes ?? 0),
    totalVotesCastDelta: (next?.totalVotesCast ?? 0) - (prev?.totalVotesCast ?? 0),
    candidateVotesDelta,
    breakdownTemplate: Array.from(breakdownMap.values()),
  };
}

export function applyAggregationDelta(
  existing: AggregatedResult | null,
  meta: {
    id: string;
    scopeType: 'WARD' | 'LGA' | 'CONSTITUENCY';
    scopeId: string;
    lgaId: string;
    wardId: string;
    label: string;
    electionCategory?: ElectionCategoryKey;
    actorUid: string;
  },
  delta: AggregationDelta
): Omit<AggregatedResult, 'id' | 'updatedAt'> {
  const mergedCandVotes: Record<string, number> = {
    ...(existing?.candidateVotes || {}),
  };
  Object.entries(delta.candidateVotesDelta || {}).forEach(([cid, dv]) => {
    const nextVal = Math.max(0, (mergedCandVotes[cid] ?? 0) + dv);
    if (nextVal > 0 || cid in mergedCandVotes) {
      mergedCandVotes[cid] = nextVal;
    }
  });

  const breakdownMap = new Map<string, CandidateVoteBreakdownEntry>();
  (existing?.candidateBreakdown || []).forEach((b) => {
    breakdownMap.set(b.candidateId, {
      ...b,
      votes: mergedCandVotes[b.candidateId] ?? b.votes,
    });
  });
  (delta.breakdownTemplate || []).forEach((b) => {
    const prevEntry = breakdownMap.get(b.candidateId);
    breakdownMap.set(b.candidateId, {
      ...(prevEntry || b),
      votes: mergedCandVotes[b.candidateId] ?? 0,
    });
  });

  return {
    scopeType: meta.scopeType,
    scopeId: meta.scopeId,
    lgaId: meta.lgaId,
    wardId: meta.wardId,
    label: meta.label,
    ...(meta.electionCategory ? { electionCategory: meta.electionCategory } : {}),
    verifiedPuCount: Math.max(0, (existing?.verifiedPuCount ?? 0) + delta.puCountDelta),
    apcVotes: Math.max(0, (existing?.apcVotes ?? 0) + delta.apcVotesDelta),
    pdpVotes: Math.max(0, (existing?.pdpVotes ?? 0) + delta.pdpVotesDelta),
    adcVotes: Math.max(0, (existing?.adcVotes ?? 0) + delta.adcVotesDelta),
    othersVotes: Math.max(0, (existing?.othersVotes ?? 0) + delta.othersVotesDelta),
    ...(Object.keys(mergedCandVotes).length > 0 ? { candidateVotes: mergedCandVotes } : {}),
    ...(breakdownMap.size > 0
      ? { candidateBreakdown: Array.from(breakdownMap.values()) }
      : {}),
    registeredVoters: Math.max(0, (existing?.registeredVoters ?? 0) + delta.registeredVotersDelta),
    accreditedVoters: Math.max(0, (existing?.accreditedVoters ?? 0) + delta.accreditedVotersDelta),
    validVotes: Math.max(0, (existing?.validVotes ?? 0) + delta.validVotesDelta),
    rejectedVotes: Math.max(0, (existing?.rejectedVotes ?? 0) + delta.rejectedVotesDelta),
    totalVotesCast: Math.max(0, (existing?.totalVotesCast ?? 0) + delta.totalVotesCastDelta),
    updatedByUid: meta.actorUid,
  };
}

function isPendingVerificationStatus(status: VerificationStatus): boolean {
  return (
    status === VerificationStatus.SUBMITTED ||
    status === VerificationStatus.PENDING_VERIFICATION ||
    status === VerificationStatus.UNDER_REVIEW ||
    status === VerificationStatus.DISCREPANCY_DETECTED
  );
}

export function buildWardSummary(
  ward: Ward,
  approved: ApprovedPuResult[],
  pollingUnits: PollingUnit[],
  submissions: ResultSubmission[],
  categoryFilter?: 'ALL' | ElectionCategoryKey | string,
  configuredCandidates: ElectionCandidate[] = []
): VoteTotalsSummary {
  const targetCat =
    categoryFilter && categoryFilter !== 'ALL' ? normalizeElectionCategory(categoryFilter) : null;
  const wardApproved = approved.filter(
    (a) =>
      a.wardId === ward.id &&
      (!targetCat || normalizeElectionCategory(a.electionCategory) === targetCat)
  );
  const wardPus = pollingUnits.filter((p) => p.wardId === ward.id);
  const expected = wardPus.length > 0 ? wardPus.length : ward.expectedPollingUnits;
  const pendingCount = submissions.filter(
    (s) =>
      s.wardId === ward.id &&
      (!targetCat || normalizeElectionCategory(s.electionCategory) === targetCat) &&
      isPendingVerificationStatus(s.verificationStatus)
  ).length;

  return summarizeVoteTotals(wardApproved, expected, pendingCount, configuredCandidates);
}

export function buildLgaSummary(
  lgaId: LgaId,
  approved: ApprovedPuResult[],
  pollingUnits: PollingUnit[],
  submissions: ResultSubmission[],
  categoryFilter?: 'ALL' | ElectionCategoryKey | string,
  configuredCandidates: ElectionCandidate[] = []
): VoteTotalsSummary {
  const targetCat =
    categoryFilter && categoryFilter !== 'ALL' ? normalizeElectionCategory(categoryFilter) : null;
  const lgaApproved = approved.filter(
    (a) =>
      a.lgaId === lgaId &&
      (!targetCat || normalizeElectionCategory(a.electionCategory) === targetCat)
  );
  const lgaPus = pollingUnits.filter((p) => p.lgaId === lgaId);
  const expected = lgaPus.length > 0 ? lgaPus.length : LGA_DEFINITIONS[lgaId].expectedPollingUnits;
  const pendingCount = submissions.filter(
    (s) =>
      s.lgaId === lgaId &&
      (!targetCat || normalizeElectionCategory(s.electionCategory) === targetCat) &&
      isPendingVerificationStatus(s.verificationStatus)
  ).length;

  return summarizeVoteTotals(lgaApproved, expected, pendingCount, configuredCandidates);
}

export function buildConstituencySummary(
  approved: ApprovedPuResult[],
  pollingUnits: PollingUnit[],
  submissions: ResultSubmission[],
  categoryFilter?: 'ALL' | ElectionCategoryKey | string,
  configuredCandidates: ElectionCandidate[] = []
): VoteTotalsSummary {
  const targetCat =
    categoryFilter && categoryFilter !== 'ALL' ? normalizeElectionCategory(categoryFilter) : null;
  const filteredApproved = targetCat
    ? approved.filter((a) => normalizeElectionCategory(a.electionCategory) === targetCat)
    : approved;
  const expected =
    pollingUnits.length > 0 ? pollingUnits.length : TOTAL_EXPECTED_POLLING_UNITS;
  const pendingCount = submissions.filter(
    (s) =>
      (!targetCat || normalizeElectionCategory(s.electionCategory) === targetCat) &&
      isPendingVerificationStatus(s.verificationStatus)
  ).length;

  return summarizeVoteTotals(filteredApproved, expected, pendingCount, configuredCandidates);
}

/**
 * Computes exact surface distance in meters between two WGS84 coordinates (Haversine formula).
 */
export function computeHaversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

export interface ResultDiscrepancyReport {
  hasDiscrepancy: boolean;
  severity: 'NONE' | 'WARNING' | 'CRITICAL';
  flags: string[];
  summary: string;
  duplicateSubmissionIds: string[];
  duplicateOfSubmissionId: string;
}

export interface DiscrepancyCandidateInput {
  id?: string;
  puId: string;
  puCode?: string;
  apcVotes?: number;
  pdpVotes?: number;
  adcVotes?: number;
  othersVotes?: number;
  candidateVotes?: Record<string, number>;
  candidateBreakdown?: CandidateVoteBreakdownEntry[];
  registeredVoters: number;
  accreditedVoters: number;
  validVotes: number;
  rejectedVotes: number;
  totalVotesCast: number;
  ec8aImageBase64?: string | null;
  electionCategory?: string;
}

/**
 * Evaluates a polling unit result submission for mathematical anomalies, over-voting,
 * missing Form EC8A evidence, and duplicate submissions for the same (Polling Unit, Election Category).
 * Never alters figures silently; flags issues strictly for human verifier review.
 */
export function analyzeResultDiscrepancies(
  sub: DiscrepancyCandidateInput,
  allSubmissions: ResultSubmission[]
): ResultDiscrepancyReport {
  const flags: string[] = [];
  let severity: 'NONE' | 'WARNING' | 'CRITICAL' = 'NONE';

  const partySum =
    Array.isArray(sub.candidateBreakdown) && sub.candidateBreakdown.length > 0
      ? sub.candidateBreakdown.reduce((s, e) => s + Number(e.votes ?? 0), 0)
      : sub.candidateVotes && Object.keys(sub.candidateVotes).length > 0
        ? Object.values(sub.candidateVotes).reduce((s, v) => s + Number(v ?? 0), 0)
        : Number(sub.apcVotes ?? 0) +
          Number(sub.pdpVotes ?? 0) +
          Number(sub.adcVotes ?? 0) +
          Number(sub.othersVotes ?? 0);

  if (partySum !== sub.validVotes) {
    flags.push(
      `Candidate/party vote sum (${partySum.toLocaleString()}) does not match recorded valid votes (${sub.validVotes.toLocaleString()}).`
    );
    severity = 'CRITICAL';
  }
  if (sub.validVotes + sub.rejectedVotes !== sub.totalVotesCast) {
    flags.push(
      `Valid (${sub.validVotes.toLocaleString()}) + Rejected (${sub.rejectedVotes.toLocaleString()}) does not equal total votes cast (${sub.totalVotesCast.toLocaleString()}).`
    );
    severity = 'CRITICAL';
  }
  if (sub.accreditedVoters > 0 && sub.totalVotesCast > sub.accreditedVoters) {
    flags.push(
      `Over-voting flag: total votes cast (${sub.totalVotesCast.toLocaleString()}) exceed accredited voters (${sub.accreditedVoters.toLocaleString()}).`
    );
    severity = 'CRITICAL';
  }
  if (sub.registeredVoters > 0 && sub.accreditedVoters > sub.registeredVoters) {
    flags.push(
      `Accredited voters (${sub.accreditedVoters.toLocaleString()}) exceed registered voters (${sub.registeredVoters.toLocaleString()}).`
    );
    severity = 'CRITICAL';
  }
  if (sub.registeredVoters > 0 && sub.totalVotesCast > sub.registeredVoters) {
    flags.push(
      `Total votes cast (${sub.totalVotesCast.toLocaleString()}) exceed registered voters (${sub.registeredVoters.toLocaleString()}).`
    );
    severity = 'CRITICAL';
  }
  if (!sub.ec8aImageBase64) {
    flags.push('Form EC8A photographic evidence is not attached.');
    if (severity === 'NONE') severity = 'WARNING';
  }

  const normalizedCategory = normalizeElectionCategory(sub.electionCategory);
  const duplicates = allSubmissions.filter(
    (other) =>
      other.id !== sub.id &&
      other.puId === sub.puId &&
      other.verificationStatus !== VerificationStatus.REJECTED &&
      normalizeElectionCategory(other.electionCategory) === normalizedCategory
  );
  if (duplicates.length > 0) {
    flags.push(
      `Duplicate submission alert: ${duplicates.length} other active submission(s) exist for PU ${sub.puCode || sub.puId} (${normalizedCategory}).`
    );
    severity = 'CRITICAL';
  }

  return {
    hasDiscrepancy: flags.length > 0,
    severity,
    flags,
    summary: flags.join(' '),
    duplicateSubmissionIds: duplicates.map((d) => d.id),
    duplicateOfSubmissionId: duplicates[0]?.id || '',
  };
}

export interface WardHeatmapMetric {
  wardId: string;
  wardName: string;
  wardCode: string;
  lgaId: LgaId;
  totalPuCount: number;
  reportingPuCount: number;
  reportingRatePercent: number;
  verifiedPuCount: number;
  registeredVotersDirectory: number;
  verifiedRegisteredVoters: number;
  verifiedAccreditedVoters: number;
  verifiedTotalVotesCast: number;
  turnoutPercent: number | null;
  turnoutTier: 'NO_DATA' | 'LOW' | 'MODERATE' | 'HIGH' | 'VERY_HIGH';
  totalIncidents: number;
  activeIncidents: number;
  criticalActiveIncidents: number;
  highActiveIncidents: number;
  incidentSeverityScore: number;
  incidentTier: 'NONE' | 'LOW' | 'ELEVATED' | 'CRITICAL';
}

export function computeWardHeatmapMetrics(params: {
  wards: Ward[];
  pollingUnits: PollingUnit[];
  approvedPuResults: ApprovedPuResult[];
  results: ResultSubmission[];
  incidents: IncidentReport[];
  categoryFilter?: 'ALL' | ElectionCategoryKey | string;
}): WardHeatmapMetric[] {
  const { wards, pollingUnits, approvedPuResults, results, incidents, categoryFilter } = params;
  const canonicalApproved = getCanonicalApprovedPuResults(
    approvedPuResults,
    results,
    categoryFilter
  );

  return wards
    .map((ward) => {
      const wardPus = pollingUnits.filter((p) => p.wardId === ward.id);
      const totalPuCount = wardPus.length > 0 ? wardPus.length : ward.expectedPollingUnits;
      const reportingPuCount = wardPus.filter((p) => isPuReporting(p.operationalStatus)).length;
      const reportingRatePercent =
        totalPuCount > 0 ? Math.round((reportingPuCount / totalPuCount) * 100) : 0;

      const wardApproved = canonicalApproved.filter((a) => a.wardId === ward.id);
      const verifiedPuCount = wardApproved.length;
      const registeredVotersDirectory = wardPus.reduce(
        (sum, p) => sum + Math.max(0, Number(p.registeredVoters || 0)),
        0
      );
      const verifiedRegisteredVoters = wardApproved.reduce(
        (sum, a) => sum + Math.max(0, Number(a.registeredVoters || 0)),
        0
      );
      const verifiedAccreditedVoters = wardApproved.reduce(
        (sum, a) => sum + Math.max(0, Number(a.accreditedVoters || 0)),
        0
      );
      const verifiedTotalVotesCast = wardApproved.reduce(
        (sum, a) => sum + Math.max(0, Number(a.totalVotesCast || 0)),
        0
      );

      // Compute turnout percentage strictly from verified PU figures vs verified/directory registered voters
      const regDenominator =
        verifiedRegisteredVoters > 0 ? verifiedRegisteredVoters : registeredVotersDirectory;
      const turnoutNumerator =
        verifiedTotalVotesCast > 0 ? verifiedTotalVotesCast : verifiedAccreditedVoters;

      let turnoutPercent: number | null = null;
      let turnoutTier: WardHeatmapMetric['turnoutTier'] = 'NO_DATA';
      if (verifiedPuCount > 0 && regDenominator > 0) {
        turnoutPercent = Number(((turnoutNumerator / regDenominator) * 100).toFixed(1));
        if (turnoutPercent >= 60) turnoutTier = 'VERY_HIGH';
        else if (turnoutPercent >= 40) turnoutTier = 'HIGH';
        else if (turnoutPercent >= 20) turnoutTier = 'MODERATE';
        else turnoutTier = 'LOW';
      }

      const wardIncidents = incidents.filter((i) => i.wardId === ward.id);
      const activeWardIncidents = wardIncidents.filter((i) => isIncidentActive(i.status));
      const criticalActiveIncidents = activeWardIncidents.filter(
        (i) => i.urgency === 'CRITICAL'
      ).length;
      const highActiveIncidents = activeWardIncidents.filter((i) => i.urgency === 'HIGH').length;

      const incidentSeverityScore =
        criticalActiveIncidents * 5 +
        highActiveIncidents * 3 +
        Math.max(0, activeWardIncidents.length - criticalActiveIncidents - highActiveIncidents);

      let incidentTier: WardHeatmapMetric['incidentTier'] = 'NONE';
      if (criticalActiveIncidents > 0 || incidentSeverityScore >= 6) {
        incidentTier = 'CRITICAL';
      } else if (highActiveIncidents > 0 || activeWardIncidents.length >= 2) {
        incidentTier = 'ELEVATED';
      } else if (activeWardIncidents.length > 0 || wardIncidents.length > 0) {
        incidentTier = 'LOW';
      }

      return {
        wardId: ward.id,
        wardName: ward.name,
        wardCode: ward.wardCode,
        lgaId: ward.lgaId,
        totalPuCount,
        reportingPuCount,
        reportingRatePercent,
        verifiedPuCount,
        registeredVotersDirectory,
        verifiedRegisteredVoters,
        verifiedAccreditedVoters,
        verifiedTotalVotesCast,
        turnoutPercent,
        turnoutTier,
        totalIncidents: wardIncidents.length,
        activeIncidents: activeWardIncidents.length,
        criticalActiveIncidents,
        highActiveIncidents,
        incidentSeverityScore,
        incidentTier,
      };
    })
    .sort((a, b) => a.lgaId.localeCompare(b.lgaId) || a.wardName.localeCompare(b.wardName));
}


