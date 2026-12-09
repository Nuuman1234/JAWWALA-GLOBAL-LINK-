import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreError';
import {
  FIXED_PARTIES,
  UserRole,
  getElectionCategoryLabel,
  normalizeElectionCategory,
  type ElectionCandidate,
  type ElectionCategoryKey,
  type PartyCode,
  type PartyConfig,
  type UserAccount,
} from '../types/fdmis';
import { toValidDocId } from './officialDirectory';
import { getPartyVisualTheme } from '../utils/aggregationEngine';

function requireAuthUid(): string {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Authenticated user session required.');
  return uid;
}

export interface ResolvedCategoryVoteSlot {
  candidateId: string;
  partyCode: string;
  partyName: string;
  candidateName: string;
  runningMateName?: string;
  ballotOrder: number;
  barColor: string;
  badgeClass: string;
  isCustomCandidate: boolean;
  linkedFixedPartyCode?: PartyCode;
}

export function observeElectionCandidates(
  onData: (candidates: ElectionCandidate[]) => void,
  onError: (err: Error) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'election_candidates'),
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ElectionCandidate, 'id'>),
        }))
        .sort(
          (a, b) =>
            a.electionCategory.localeCompare(b.electionCategory) ||
            (a.ballotOrder ?? 99) - (b.ballotOrder ?? 99) ||
            a.partyCode.localeCompare(b.partyCode) ||
            a.candidateName.localeCompare(b.candidateName)
        );
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'election_candidates');
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export async function saveElectionCandidate(
  actor: UserAccount,
  input: {
    id?: string;
    electionCategory: ElectionCategoryKey;
    partyCode: string;
    partyName: string;
    candidateName: string;
    runningMateName?: string;
    ballotOrder: number;
    isActive: boolean;
  }
): Promise<string> {
  const uid = requireAuthUid();
  if (actor.role !== UserRole.FULL_CONTROL_ADMIN) {
    throw new Error('Only Full Control Admin can manage per-category candidates and party slates.');
  }

  const category = normalizeElectionCategory(input.electionCategory);
  const partyCode = input.partyCode.trim().toUpperCase().replace(/\s+/g, '_').slice(0, 24);
  const partyName = input.partyName.trim().slice(0, 120);
  const candidateName = input.candidateName.trim().slice(0, 120);
  const runningMateName = (input.runningMateName || '').trim().slice(0, 120);
  const ballotOrder = Math.max(1, Math.min(100, Math.floor(Number(input.ballotOrder) || 1)));

  if (!partyCode) {
    throw new Error('Party abbreviation / code is required (e.g. APC, PDP, NNPP).');
  }
  if (!partyName) {
    throw new Error('Full political party name is required.');
  }
  if (candidateName.length < 2) {
    throw new Error('Candidate full name (minimum 2 characters) is required.');
  }

  const docId = input.id
    ? toValidDocId(input.id)
    : toValidDocId(`cand_${category.toLowerCase()}_${partyCode.toLowerCase()}_${Date.now().toString(36)}`);
  const ref = doc(db, 'election_candidates', docId);

  const payload: Record<string, unknown> = {
    electionCategory: category,
    partyCode,
    partyName,
    candidateName,
    ballotOrder,
    isActive: Boolean(input.isActive),
    updatedByUid: uid,
    updatedByName: actor.displayName.slice(0, 120),
    updatedAt: serverTimestamp(),
  };
  if (runningMateName) {
    payload.runningMateName = runningMateName;
  } else {
    payload.runningMateName = '';
  }
  if (!input.id) {
    payload.createdAt = serverTimestamp();
  }

  try {
    await setDoc(ref, payload, { merge: true });
  } catch (error) {
    handleFirestoreError(
      error,
      input.id ? OperationType.UPDATE : OperationType.CREATE,
      `election_candidates/${docId}`
    );
  }

  try {
    await setDoc(doc(collection(db, 'audit_logs')), {
      actorUid: uid,
      actorName: actor.displayName.slice(0, 120),
      actorEmail: actor.email.slice(0, 200),
      actorRole: actor.role,
      action: input.id ? 'ELECTION_CANDIDATE_UPDATED' : 'ELECTION_CANDIDATE_ADDED',
      affectedEntity: 'election_candidates',
      affectedId: docId,
      details: `${input.id ? 'Updated' : 'Added'} candidate ${candidateName} (${partyCode} — ${partyName}) for ${getElectionCategoryLabel(category)} [order=${ballotOrder}, active=${Boolean(input.isActive)}].`,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal audit log
  }

  return docId;
}

export async function deleteElectionCandidate(
  actor: UserAccount,
  candidate: ElectionCandidate
): Promise<void> {
  const uid = requireAuthUid();
  if (actor.role !== UserRole.FULL_CONTROL_ADMIN) {
    throw new Error('Only Full Control Admin can remove configured candidates.');
  }

  try {
    await deleteDoc(doc(db, 'election_candidates', candidate.id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `election_candidates/${candidate.id}`);
  }

  try {
    await setDoc(doc(collection(db, 'audit_logs')), {
      actorUid: uid,
      actorName: actor.displayName.slice(0, 120),
      actorEmail: actor.email.slice(0, 200),
      actorRole: actor.role,
      action: 'ELECTION_CANDIDATE_DELETED',
      affectedEntity: 'election_candidates',
      affectedId: candidate.id,
      details: `Removed candidate ${candidate.candidateName} (${candidate.partyCode}) from ${getElectionCategoryLabel(candidate.electionCategory)}.`,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal audit log
  }
}

/**
 * Resolves the ballot vote-entry slots for an election category.
 * If active custom candidates are configured for the category, returns those sorted by ballotOrder.
 * Otherwise falls back seamlessly to the 4 fixed parties (APC, PDP, ADC, OTHERS).
 */
export function resolveCategoryVoteSlots(
  category: ElectionCategoryKey | string,
  configuredCandidates: ElectionCandidate[],
  _partyConfigs?: Record<PartyCode, PartyConfig | null>
): ResolvedCategoryVoteSlot[] {
  const catKey = normalizeElectionCategory(category);
  const matching = configuredCandidates
    .filter((c) => normalizeElectionCategory(c.electionCategory) === catKey && c.isActive !== false)
    .sort(
      (a, b) =>
        (a.ballotOrder ?? 99) - (b.ballotOrder ?? 99) ||
        a.partyCode.localeCompare(b.partyCode) ||
        a.candidateName.localeCompare(b.candidateName)
    );

  if (matching.length > 0) {
    return matching.map((c, idx) => {
      const upperCode = c.partyCode.trim().toUpperCase();
      const visual = getPartyVisualTheme(upperCode);
      const linkedFixedPartyCode: PartyCode | undefined =
        upperCode === 'APC' || upperCode === 'PDP' || upperCode === 'ADC' || upperCode === 'OTHERS'
          ? upperCode
          : undefined;
      return {
        candidateId: c.id,
        partyCode: upperCode,
        partyName: c.partyName,
        candidateName: c.candidateName,
        runningMateName: c.runningMateName || undefined,
        ballotOrder: c.ballotOrder ?? idx + 1,
        barColor: visual.barColor,
        badgeClass: visual.badgeClass,
        isCustomCandidate: true,
        linkedFixedPartyCode,
      };
    });
  }

  return FIXED_PARTIES.map((party, idx) => ({
    candidateId: party.code,
    partyCode: party.code,
    partyName: party.name,
    candidateName: party.name,
    ballotOrder: idx + 1,
    barColor: party.barColor,
    badgeClass: party.badgeClass,
    isCustomCandidate: false,
    linkedFixedPartyCode: party.code,
  }));
}
