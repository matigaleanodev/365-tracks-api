import { createHmac, randomUUID } from 'node:crypto';

export interface XCredentials {
  consumerKey: string;
  consumerSecret: string;
  accessToken: string;
  accessTokenSecret: string;
}

const encode = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase(),
  );

export function signXRequest(
  method: string,
  url: URL,
  credentials: XCredentials,
  { nonce, timestamp }: { nonce: string; timestamp: number },
  form?: URLSearchParams,
): string {
  const oauth = Object.entries({
    oauth_consumer_key: credentials.consumerKey,
    oauth_nonce: nonce,
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(timestamp),
    oauth_token: credentials.accessToken,
    oauth_version: '1.0',
  });
  const parameters = [...oauth, ...url.searchParams, ...(form ?? [])]
    .map(([key, value]) => [encode(key), encode(value)] as const)
    .sort(([a, b], [c, d]) => (a < c ? -1 : a > c ? 1 : b < d ? -1 : b > d ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  const base = [method.toUpperCase(), encode(url.origin + url.pathname), encode(parameters)].join(
    '&',
  );
  const key = [credentials.consumerSecret, credentials.accessTokenSecret].map(encode).join('&');
  const signature = createHmac('sha1', key).update(base).digest('base64');
  const header = [...oauth, ['oauth_signature', signature]]
    .map(([key, value]) => `${key}="${encode(value!)}"`)
    .join(', ');
  return `OAuth ${header}`;
}

export type XFailure =
  | 'AUTH'
  | 'CREDITS'
  | 'RATE_LIMIT'
  | 'DUPLICATE'
  | 'AMBIGUOUS'
  | 'REJECTED'
  | 'RESERVATION_EXPIRED';

export class XRequestError extends Error {
  readonly reason: XFailure;
  readonly status?: number;
  readonly rateLimitReset?: number;
  readonly beforeWrite: boolean;

  constructor(reason: XFailure, status?: number, rateLimitReset?: number, beforeWrite = false) {
    super(`X request failed: ${reason}`);
    this.reason = reason;
    this.beforeWrite = beforeWrite;
    if (status !== undefined) this.status = status;
    if (rateLimitReset !== undefined) this.rateLimitReset = rateLimitReset;
  }
}

type XPayload = {
  data?: { id?: string; username?: string; deleted?: boolean } | XTimelinePost[];
  detail?: string;
  errors?: { code?: number; detail?: string; message?: string }[];
  meta?: { next_token?: string; result_count?: number };
};

export interface XTimelinePost {
  id: string;
  entities?: { urls?: { expanded_url?: string }[] };
}

export function createXClient(credentials: XCredentials, fetcher: typeof fetch = fetch) {
  async function request(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    text?: string,
    deadline = Infinity,
  ) {
    const url = new URL(path, 'https://api.x.com');
    const authorization = signXRequest(method, url, credentials, {
      nonce: randomUUID(),
      timestamp: Math.floor(Date.now() / 1000),
    });
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new XRequestError('RESERVATION_EXPIRED', undefined, undefined, true);
    let response: Response;
    try {
      response = await fetcher(url, {
        method,
        headers: {
          Authorization: authorization,
          ...(text !== undefined && { 'Content-Type': 'application/json' }),
        },
        ...(text !== undefined && { body: JSON.stringify({ text }) }),
        redirect: 'error',
        signal: AbortSignal.timeout(Math.min(5_000, remaining)),
      });
    } catch {
      throw new XRequestError('AMBIGUOUS');
    }
    const parsed: unknown = await response.json().catch(() => undefined);
    const body = parsed && typeof parsed === 'object' ? (parsed as XPayload) : undefined;
    const status = response.status;
    if (status === 402) throw new XRequestError('CREDITS', status);
    if (status === 429) {
      const reset = response.headers.get('x-rate-limit-reset');
      throw new XRequestError(
        'RATE_LIMIT',
        status,
        reset && /^\d+$/.test(reset) ? Number(reset) : undefined,
      );
    }
    if (
      status === 403 &&
      [
        body?.detail,
        ...(Array.isArray(body?.errors)
          ? body.errors.flatMap((error) => [error?.code, error?.message, error?.detail])
          : []),
      ].some(
        (detail) =>
          detail === 187 ||
          (typeof detail === 'string' && /duplicate content|status is a duplicate/i.test(detail)),
      )
    ) {
      throw new XRequestError('DUPLICATE', status);
    }
    if (status === 401 || status === 403) throw new XRequestError('AUTH', status);
    if (status >= 500 || status === 408 || (response.ok && !body))
      throw new XRequestError('AMBIGUOUS', status);
    if (!response.ok) throw new XRequestError('REJECTED', status);
    return body!;
  }

  async function verifyIdentity(): Promise<string> {
    const { data } = await request('GET', '/2/users/me');
    if (
      Array.isArray(data) ||
      typeof data?.id !== 'string' ||
      !/^\d+$/.test(data.id) ||
      typeof data.username !== 'string' ||
      data.username.toLowerCase() !== 'daywave365'
    ) {
      throw new XRequestError('AUTH');
    }
    return data.id;
  }

  return {
    verifyIdentity,
    async publish(text: string, deadline: number): Promise<string> {
      try {
        await verifyIdentity();
      } catch (error) {
        if (!(error instanceof XRequestError)) throw error;
        throw new XRequestError(error.reason, error.status, error.rateLimitReset, true);
      }
      const { data } = await request('POST', '/2/tweets', text, deadline);
      if (Array.isArray(data) || typeof data?.id !== 'string' || !/^\d+$/.test(data.id)) {
        throw new XRequestError('AMBIGUOUS');
      }
      return data.id;
    },
    async delete(postId: string): Promise<void> {
      if (!/^\d+$/.test(postId)) throw new XRequestError('REJECTED');
      await verifyIdentity();
      try {
        const { data } = await request('DELETE', `/2/tweets/${postId}`);
        if (Array.isArray(data) || data?.deleted !== true) throw new XRequestError('AMBIGUOUS');
      } catch (error) {
        if (!(error instanceof XRequestError) || error.status !== 404) throw error;
      }
    },
    async ownPosts(startTime: string, endTime: string, paginationToken?: string) {
      const userId = await verifyIdentity();
      const query = new URLSearchParams({
        start_time: startTime,
        end_time: endTime,
        'tweet.fields': 'entities',
        max_results: '100',
      });
      if (paginationToken) query.set('pagination_token', paginationToken);
      const { data, errors, meta } = await request('GET', `/2/users/${userId}/tweets?${query}`);
      if (
        errors?.length ||
        (data !== undefined && !Array.isArray(data)) ||
        (data === undefined && meta?.result_count !== 0) ||
        (meta?.next_token !== undefined && typeof meta.next_token !== 'string')
      ) {
        throw new XRequestError('AMBIGUOUS');
      }
      return { posts: data ?? [], nextToken: meta?.next_token };
    },
  };
}
