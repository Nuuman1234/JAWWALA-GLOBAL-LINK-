import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ELECTION_CATEGORY_KEYS,
  IncidentStatus,
  IncidentUrgency,
  PuOperationalStatus,
  VerificationStatus,
  getApprovedPuDocId,
  isElectionCategoryOpen,
  normalizeElectionCategory,
  resolveElectionCategoryStates,
  type ApprovedPuResult,
  type ElectionCandidate,
  type GlobalSettings,
  type IncidentReport,
  type PollingUnit,
  type ResultSubmission,
  type Ward,
} from '../../types/fdmis';
import {
  applyAggregationDelta,
  buildCandidateStandings,
  computeAggregationDelta,
  computeWardHeatmapMetrics,
  getCanonicalApprovedPuResults,
  rollUpCandidateVotesToPartyBuckets,
  validateCandidateResultFigures,
} from '../aggregationEngine';

function makeSubmission(
  overrides: Partial<ResultSubmission> & Pick<ResultSubmission, 'id' | 'puId'>
): ResultSubmission {
  return {
    puCode: '20-14-01-001',
    puName: 'Kofan Yamma Primary School',
    lgaId: 'funtua',
    wardId: 'funtua_01',
    wardName: 'Dandutse',
    submittedByUid: 'agent_1',
    submittedByName: 'Agent One',
    apcVotes: 100,
    pdpVotes: 80,
    adcVotes: 10,
    othersVotes: 5,
    registeredVoters: 500,
    accreditedVoters: 250,
    validVotes: 195,
    rejectedVotes: 5,
    totalVotesCast: 200,
    bvasStatus: 'FUNCTIONAL',
    bvasNotes: '',
    submissionNotes: '',
    verificationStatus: VerificationStatus.VERIFIED,
    publiclyApproved: false,
    reviewNote: '',
    reviewedByUid: 'verifier_1',
    reviewedByName: 'Verifier',
    version: 1,
    clientSubmissionId: `cid_${overrides.id}`,
    isTestData: false,
    ...overrides,
  };
}

test('normalizeElectionCategory defaults legacy untagged or legacy-labeled docs deterministically to HOUSE_OF_REPS', () => {
  assert.equal(normalizeElectionCategory(undefined), 'HOUSE_OF_REPS');
  assert.equal(normalizeElectionCategory(''), 'HOUSE_OF_REPS');
  assert.equal(normalizeElectionCategory('House of Representatives'), 'HOUSE_OF_REPS');
  assert.equal(normalizeElectionCategory('PRESIDENTIAL'), 'PRESIDENTIAL');
  assert.equal(normalizeElectionCategory('senatorial'), 'SENATORIAL');
  assert.equal(normalizeElectionCategory('Governorship'), 'GOVERNORSHIP');
  assert.equal(normalizeElectionCategory('STATE_ASSEMBLY'), 'STATE_ASSEMBLY');
});

test('validateCandidateResultFigures and rollUpCandidateVotesToPartyBuckets compute accurate totals and party rollups', () => {
  const entries = [
    { candidateId: 'cand_apc', partyCode: 'APC', partyName: 'All Progressives Congress', candidateName: 'Musa Bello', votes: 145 },
    { candidateId: 'cand_pdp', partyCode: 'PDP', partyName: 'Peoples Democratic Party', candidateName: 'Sani Ibrahim', votes: 112 },
    { candidateId: 'cand_nnpp', partyCode: 'NNPP', partyName: 'New Nigeria Peoples Party', candidateName: 'Kabir Lawal', votes: 63 },
    { candidateId: 'cand_lp', partyCode: 'LP', partyName: 'Labour Party', candidateName: 'Amina Yusuf', votes: 20 },
  ];

  const validCheck = validateCandidateResultFigures({
    entries,
    registeredVoters: 600,
    accreditedVoters: 360,
    validVotes: 340,
    rejectedVotes: 10,
    totalVotesCast: 350,
  });

  assert.equal(validCheck.isValid, true);
  assert.equal(validCheck.partySum, 340);
  assert.equal(validCheck.totalVotesCast, 350);
  assert.equal(validCheck.warnings.length, 0);

  const rollup = rollUpCandidateVotesToPartyBuckets(entries);
  assert.deepEqual(rollup, {
    apcVotes: 145,
    pdpVotes: 112,
    adcVotes: 0,
    othersVotes: 83,
  });

  const mismatchCheck = validateCandidateResultFigures({
    entries,
    registeredVoters: 600,
    accreditedVoters: 330,
    validVotes: 335,
    rejectedVotes: 10,
    totalVotesCast: 345,
  });
  assert.equal(mismatchCheck.isValid, false);
  assert.ok(mismatchCheck.errors.some((e) => e.includes('must equal the sum of all candidate/party votes')));
  assert.ok(mismatchCheck.warnings.some((w) => w.includes('potential over-voting')));
});

test('getCanonicalApprovedPuResults maintains full independence across all 5 categories for the same Polling Unit', () => {
  const puId = 'funtua_01_001';
  const submissions: ResultSubmission[] = ELECTION_CATEGORY_KEYS.map((cat, idx) =>
    makeSubmission({
      id: `sub_${cat}`,
      puId,
      electionCategory: cat,
      apcVotes: 100 + idx * 10,
      pdpVotes: 80 + idx * 5,
      validVotes: 195 + idx * 15,
      totalVotesCast: 200 + idx * 15,
    })
  );

  // Plus a legacy untagged verified submission on a second PU -> maps to HOUSE_OF_REPS
  submissions.push(
    makeSubmission({
      id: 'sub_legacy',
      puId: 'funtua_01_002',
      puCode: '20-14-01-002',
      electionCategory: undefined,
    })
  );

  const allCanonical = getCanonicalApprovedPuResults([], submissions);
  assert.equal(allCanonical.length, 6);

  for (const cat of ELECTION_CATEGORY_KEYS) {
    const filtered = getCanonicalApprovedPuResults([], submissions, cat);
    const expectedCount = cat === 'HOUSE_OF_REPS' ? 2 : 1;
    assert.equal(filtered.length, expectedCount);
    assert.equal(filtered[0].id, getApprovedPuDocId(puId, cat));
  }
});

test('isElectionCategoryOpen enforces global category governance settings accurately', () => {
  const defaultStates = resolveElectionCategoryStates(null);
  for (const cat of ELECTION_CATEGORY_KEYS) {
    assert.equal(defaultStates[cat], 'OPEN');
    assert.equal(isElectionCategoryOpen(null, cat), true);
  }

  const partialSettings: GlobalSettings = {
    inactivityTimeoutMinutes: 30,
    mfaPrepared: false,
    publicSummaryEnabled: false,
    smsFallbackConfigured: false,
    whatsappConfigured: false,
    emailConfigured: false,
    updatedByUid: 'admin_1',
    electionCategoryStates: {
      PRESIDENTIAL: 'OPEN',
      SENATORIAL: 'CLOSED',
      HOUSE_OF_REPS: 'OPEN',
      GOVERNORSHIP: 'CLOSED',
      STATE_ASSEMBLY: 'OPEN',
    },
  };
  assert.equal(isElectionCategoryOpen(partialSettings, 'PRESIDENTIAL'), true);
  assert.equal(isElectionCategoryOpen(partialSettings, 'SENATORIAL'), false);
  assert.equal(isElectionCategoryOpen(partialSettings, 'GOVERNORSHIP'), false);
  assert.equal(isElectionCategoryOpen(partialSettings, 'STATE_ASSEMBLY'), true);
});

test('computeAggregationDelta & applyAggregationDelta isolate category corrections and deletions', () => {
  const initialApproved: ApprovedPuResult = {
    id: getApprovedPuDocId('pu_1', 'GOVERNORSHIP'),
    puId: 'pu_1',
    puCode: '20-14-01-001',
    puName: 'Test PU',
    lgaId: 'funtua',
    wardId: 'ward_1',
    wardName: 'Dandutse',
    electionCategory: 'GOVERNORSHIP',
    sourceSubmissionId: 'sub_1',
    submittedByUid: 'u1',
    submittedByName: 'Agent',
    approvedByUid: 'v1',
    approvedByName: 'Verifier',
    apcVotes: 120,
    pdpVotes: 90,
    adcVotes: 0,
    othersVotes: 40,
    candidateVotes: { cand_apc: 120, cand_pdp: 90, cand_nnpp: 40 },
    candidateBreakdown: [
      { candidateId: 'cand_apc', partyCode: 'APC', partyName: 'APC', candidateName: 'Candidate A', votes: 120 },
      { candidateId: 'cand_pdp', partyCode: 'PDP', partyName: 'PDP', candidateName: 'Candidate B', votes: 90 },
      { candidateId: 'cand_nnpp', partyCode: 'NNPP', partyName: 'NNPP', candidateName: 'Candidate C', votes: 40 },
    ],
    registeredVoters: 500,
    accreditedVoters: 260,
    validVotes: 250,
    rejectedVotes: 5,
    totalVotesCast: 255,
  };

  const addDelta = computeAggregationDelta(null, initialApproved);
  const aggAfterApprove = applyAggregationDelta(
    null,
    {
      id: 'ward_ward_1__GOVERNORSHIP',
      scopeType: 'WARD',
      scopeId: 'ward_1',
      lgaId: 'funtua',
      wardId: 'ward_1',
      label: 'Dandutse',
      electionCategory: 'GOVERNORSHIP',
      actorUid: 'v1',
    },
    addDelta
  );

  assert.equal(aggAfterApprove.verifiedPuCount, 1);
  assert.equal(aggAfterApprove.othersVotes, 40);
  assert.equal(aggAfterApprove.candidateVotes?.cand_nnpp, 40);

  // Reverse the approval cleanly
  const removeDelta = computeAggregationDelta(initialApproved, null);
  const aggAfterDelete = applyAggregationDelta(
    { ...aggAfterApprove, id: 'ward_ward_1__GOVERNORSHIP' },
    {
      id: 'ward_ward_1__GOVERNORSHIP',
      scopeType: 'WARD',
      scopeId: 'ward_1',
      lgaId: 'funtua',
      wardId: 'ward_1',
      label: 'Dandutse',
      electionCategory: 'GOVERNORSHIP',
      actorUid: 'admin_1',
    },
    removeDelta
  );

  assert.equal(aggAfterDelete.verifiedPuCount, 0);
  assert.equal(aggAfterDelete.apcVotes, 0);
  assert.equal(aggAfterDelete.othersVotes, 0);
  assert.equal(aggAfterDelete.candidateVotes?.cand_nnpp, 0);
});

test('buildCandidateStandings ranks custom candidates per category accurately', () => {
  const candidates: ElectionCandidate[] = [
    {
      id: 'c1',
      electionCategory: 'GOVERNORSHIP',
      partyCode: 'APC',
      partyName: 'All Progressives Congress',
      candidateName: 'Dikko Radda',
      ballotOrder: 1,
      isActive: true,
      updatedByUid: 'admin',
      updatedByName: 'Admin',
    },
    {
      id: 'c2',
      electionCategory: 'GOVERNORSHIP',
      partyCode: 'NNPP',
      partyName: 'New Nigeria Peoples Party',
      candidateName: 'Nura Khalil',
      ballotOrder: 2,
      isActive: true,
      updatedByUid: 'admin',
      updatedByName: 'Admin',
    },
  ];
  const approved: ApprovedPuResult[] = [
    {
      id: 'pu_1__GOVERNORSHIP',
      puId: 'pu_1',
      puCode: '20-14-01-001',
      puName: 'PU 1',
      lgaId: 'funtua',
      wardId: 'w1',
      wardName: 'W1',
      electionCategory: 'GOVERNORSHIP',
      sourceSubmissionId: 's1',
      submittedByUid: 'u1',
      submittedByName: 'U1',
      approvedByUid: 'v1',
      approvedByName: 'V1',
      apcVotes: 150,
      pdpVotes: 0,
      adcVotes: 0,
      othersVotes: 180,
      candidateVotes: { c1: 150, c2: 180 },
      candidateBreakdown: [
        { candidateId: 'c1', partyCode: 'APC', partyName: 'All Progressives Congress', candidateName: 'Dikko Radda', votes: 150 },
        { candidateId: 'c2', partyCode: 'NNPP', partyName: 'New Nigeria Peoples Party', candidateName: 'Nura Khalil', votes: 180 },
      ],
      registeredVoters: 500,
      accreditedVoters: 340,
      validVotes: 330,
      rejectedVotes: 5,
      totalVotesCast: 335,
    },
  ];

  const standings = buildCandidateStandings(approved, candidates);
  assert.equal(standings.length, 2);
  assert.equal(standings[0].partyCode, 'NNPP');
  assert.equal(standings[0].rank, 1);
  assert.equal(standings[0].votes, 180);
  assert.equal(standings[1].partyCode, 'APC');
  assert.equal(standings[1].rank, 2);
});

test('computeWardHeatmapMetrics computes category-specific Turnout tiers and Incident intensity tiers accurately', () => {
  const wards: Ward[] = [
    { id: 'w_high', lgaId: 'funtua', wardCode: '20-14-01', name: 'Dandutse', expectedPollingUnits: 1, coordinatorUid: '', coordinatorName: '', isTestData: false, createdByUid: 'admin' },
    { id: 'w_none', lgaId: 'dandume', wardCode: '20-07-01', name: 'Dandume A', expectedPollingUnits: 1, coordinatorUid: '', coordinatorName: '', isTestData: false, createdByUid: 'admin' },
  ];
  const pollingUnits: PollingUnit[] = [
    {
      id: 'pu_high',
      lgaId: 'funtua',
      wardId: 'w_high',
      wardName: 'Dandutse',
      puCode: '20-14-01-001',
      name: 'PU High',
      locationDescription: '',
      coordinatesVerified: false,
      registeredVoters: 500,
      assignedAgentUid: '',
      assignedAgentName: '',
      operationalStatus: PuOperationalStatus.RESULT_VERIFIED,
      isTestData: false,
      createdByUid: 'admin',
    },
    {
      id: 'pu_none',
      lgaId: 'dandume',
      wardId: 'w_none',
      wardName: 'Dandume A',
      puCode: '20-07-01-001',
      name: 'PU None',
      locationDescription: '',
      coordinatesVerified: false,
      registeredVoters: 400,
      assignedAgentUid: '',
      assignedAgentName: '',
      operationalStatus: PuOperationalStatus.NOT_STARTED,
      isTestData: false,
      createdByUid: 'admin',
    },
  ];
  const approvedPuResults: ApprovedPuResult[] = [
    {
      id: 'pu_high__PRESIDENTIAL',
      puId: 'pu_high',
      puCode: '20-14-01-001',
      puName: 'PU High',
      lgaId: 'funtua',
      wardId: 'w_high',
      wardName: 'Dandutse',
      electionCategory: 'PRESIDENTIAL',
      sourceSubmissionId: 's1',
      submittedByUid: 'u1',
      submittedByName: 'Agent',
      approvedByUid: 'v1',
      approvedByName: 'Verifier',
      apcVotes: 200,
      pdpVotes: 120,
      adcVotes: 0,
      othersVotes: 0,
      registeredVoters: 500,
      accreditedVoters: 325,
      validVotes: 320,
      rejectedVotes: 5,
      totalVotesCast: 325,
    },
  ];
  const incidents: IncidentReport[] = [
    {
      id: 'inc_1',
      clientSubmissionId: 'c1',
      puId: 'pu_none',
      puCode: '20-07-01-001',
      puName: 'PU None',
      lgaId: 'dandume',
      wardId: 'w_none',
      reporterUid: 'u2',
      reporterName: 'Officer',
      category: 'Security Threat',
      title: 'Ballot Disruption',
      description: 'Test critical disruption',
      urgency: IncidentUrgency.CRITICAL,
      status: IncidentStatus.NEW,
      internalNotes: '',
      escalatedTo: '',
      reviewedByUid: '',
      isTestData: false,
    },
  ];

  const presMetrics = computeWardHeatmapMetrics({
    wards,
    pollingUnits,
    approvedPuResults,
    results: [],
    incidents,
    categoryFilter: 'PRESIDENTIAL',
  });

  const wHigh = presMetrics.find((m) => m.wardId === 'w_high')!;
  const wNone = presMetrics.find((m) => m.wardId === 'w_none')!;

  assert.equal(wHigh.turnoutPercent, 65);
  assert.equal(wHigh.turnoutTier, 'VERY_HIGH');
  assert.equal(wHigh.incidentTier, 'NONE');

  assert.equal(wNone.turnoutPercent, null);
  assert.equal(wNone.turnoutTier, 'NO_DATA');
  assert.equal(wNone.criticalActiveIncidents, 1);
  assert.equal(wNone.incidentTier, 'CRITICAL');
});
