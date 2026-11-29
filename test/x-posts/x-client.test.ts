import { describe, expect, it, vi } from 'vitest';
import { createXClient, signXRequest } from '../../src/x-posts/x-client.ts';

const credentials = {
  consumerKey: 'app',
  consumerSecret: 'app-secret',
  accessToken: 'user-token',
  accessTokenSecret: 'user-secret',
};

describe('OAuth 1.0a', () => {
  it('reproduce la firma del ejemplo oficial de X', () => {
    const header = signXRequest(
      'POST',
      new URL('https://api.x.com/1.1/statuses/update.json?include_entities=true'),
      {
        consumerKey: 'xvz1evFS4wEEPTGEFPHBog',
        consumerSecret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw',
        accessToken: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb',
        accessTokenSecret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE',
      },
      { nonce: 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg', timestamp: 1318622958 },
      new URLSearchParams({ status: 'Hello Ladies + Gentlemen, a signed OAuth request!' }),
    );
    expect(header).toContain('oauth_signature="Ls93hJiZbQ3akF3HF3x1Bz8%2FzU4%3D"');
  });
});

describe('X client', () => {
  it('rechaza la cuenta incorrecta antes de enviar un POST', async () => {
    const fetcher = vi.fn(async () => Response.json({ data: { id: '123', username: 'other' } }));
    const client = createXClient(credentials, fetcher);
    await expect(client.publish('Test', Infinity)).rejects.toMatchObject({ reason: 'AUTH' });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: '/2/users/me' }),
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('no publica si la reserva venció durante la verificación de identidad', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(async () => {
        clock.mockReturnValue(2_000);
        return Response.json({ data: { id: '123', username: 'daywave365' } });
      });
      await expect(
        createXClient(credentials, fetcher).publish('Test', 2_000),
      ).rejects.toMatchObject({
        reason: 'RESERVATION_EXPIRED',
        beforeWrite: true,
      });
      expect(fetcher).toHaveBeenCalledOnce();
    } finally {
      clock.mockRestore();
    }
  });

  it('permite completar el borrado de un ID que ya no existe en X', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: { id: '123', username: 'Daywave365' } }))
      .mockResolvedValueOnce(Response.json({ detail: 'Not found' }, { status: 404 }));
    await expect(createXClient(credentials, fetcher).delete('456')).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([
    [402, {}, 'CREDITS'],
    [403, { detail: 'You are not allowed to create a post with duplicate content.' }, 'DUPLICATE'],
    [429, {}, 'RATE_LIMIT'],
    [500, {}, 'AMBIGUOUS'],
  ])('clasifica HTTP %s y no repite el POST', async (status, body, reason) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: { id: '123', username: 'Daywave365' } }))
      .mockResolvedValueOnce(
        Response.json(body, { status, headers: { 'x-rate-limit-reset': '1795990000' } }),
      );
    const client = createXClient(credentials, fetcher);
    await expect(client.publish('Test', Infinity)).rejects.toMatchObject({
      reason,
      ...(status === 429 ? { rateLimitReset: 1795990000 } : {}),
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1]?.[1]?.method).toBe('POST');
  });
});
