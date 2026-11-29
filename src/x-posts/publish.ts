import { randomUUID } from 'node:crypto';
import { getEditorialDate, isIsoDate, type IsoDate } from '../shared/dates.ts';
import { findIncompleteFields } from '../tracks/completeness.ts';
import { findDescriptionIssues } from '../tracks/description.ts';
import { isPublishedDate } from '../tracks/publication.ts';
import type { TrackRepository } from '../tracks/repository.ts';
import { composeXPost, xEditionUrl } from './post-text.ts';
import { XRequestError, type createXClient } from './x-client.ts';

// Mantiene el envío muy por delante de la esperada mínima para reconciliar (15 minutos).
const POST_RESERVATION_MS = 60_000;

export type XPostStatus = 'POSTING' | 'POSTED' | 'RETRYABLE' | 'UNKNOWN' | 'BLOCKED' | 'DELETED';
type XPostOutcome = {
  status: Exclude<XPostStatus, 'POSTING'>;
  updatedAt: string;
  postId?: string;
  reason?: string;
  httpStatus?: number;
  rateLimitReset?: number;
};
export type XPostRecord = Omit<XPostOutcome, 'status'> & {
  status: XPostStatus;
  attemptId: string;
};

export interface XPostStore {
  read(date: IsoDate): Promise<XPostRecord | undefined>;
  reserve(date: IsoDate, attemptId: string, at: string, corrected?: XPostRecord): Promise<boolean>;
  finish(date: IsoDate, expected: XPostRecord, next: XPostOutcome): Promise<boolean>;
}

export interface XPublishDependencies {
  now(): Date;
  repository: Pick<TrackRepository, 'getByDate'>;
  store: XPostStore;
  client: Pick<ReturnType<typeof createXClient>, 'publish'>;
}

export async function previewXEdition(
  deps: Pick<XPublishDependencies, 'now' | 'repository'>,
  date: IsoDate,
) {
  if (!isIsoDate(date) || !isPublishedDate(date, getEditorialDate(deps.now()))) {
    return { ok: false, reason: 'UNPUBLISHED_DATE' } as const;
  }
  const track = await deps.repository.getByDate(date);
  if (!track) return { ok: false, reason: 'TRACK_NOT_FOUND' } as const;
  if (findIncompleteFields(track).length > 0) {
    return { ok: false, reason: 'TRACK_NOT_PUBLISHABLE' } as const;
  }
  if (findDescriptionIssues(track.descriptionEn).length > 0) {
    return { ok: false, reason: 'INVALID_ENGLISH_NOTE' } as const;
  }
  return composeXPost({ ...track, note: track.descriptionEn }, xEditionUrl(date));
}

export async function publishXEdition(deps: XPublishDependencies, date: IsoDate) {
  const now = deps.now();
  if (!isIsoDate(date) || !isPublishedDate(date, getEditorialDate(now))) {
    return { date, status: 'UNPUBLISHED_DATE' } as const;
  }
  const current = await deps.store.read(date);
  const locallyBlocked = current?.status === 'BLOCKED' && current.httpStatus === undefined;
  if (
    current &&
    !locallyBlocked &&
    (current.status !== 'RETRYABLE' || (current.rateLimitReset ?? 0) * 1000 > now.getTime())
  ) {
    return { date, ...current };
  }
  const draft = await previewXEdition(deps, date);
  if (locallyBlocked && !draft.ok) return { date, ...current };
  const attemptId = randomUUID();
  const updatedAt = deps.now().toISOString();
  if (
    !(await deps.store.reserve(date, attemptId, updatedAt, locallyBlocked ? current : undefined))
  ) {
    return { date, status: 'RESERVED' } as const;
  }

  let outcome: Omit<XPostOutcome, 'updatedAt'>;
  if (!draft.ok) {
    outcome = { status: 'BLOCKED', reason: draft.reason };
  } else {
    try {
      const postId = await deps.client.publish(
        draft.text,
        Date.parse(updatedAt) + POST_RESERVATION_MS,
      );
      outcome = { status: 'POSTED', postId };
    } catch (error) {
      if (!(error instanceof XRequestError)) throw error;
      const status =
        !error.beforeWrite && (error.reason === 'DUPLICATE' || error.reason === 'AMBIGUOUS')
          ? 'UNKNOWN'
          : error.reason === 'REJECTED'
            ? 'BLOCKED'
            : 'RETRYABLE';
      outcome = {
        status,
        reason: error.reason,
        ...(error.status !== undefined && { httpStatus: error.status }),
        ...(error.rateLimitReset !== undefined && { rateLimitReset: error.rateLimitReset }),
      };
    }
  }
  const next = { ...outcome, updatedAt: deps.now().toISOString() };
  if (!(await deps.store.finish(date, { status: 'POSTING', attemptId, updatedAt }, next))) {
    return { date, status: 'STATE_CHANGED' } as const;
  }
  return { date, ...next };
}
