const DEFAULT_CHECKS = {
  'have-violette': true,
  'have-curacao': true,
  'have-vermouth': true,
};

const VALID_ID = /^[a-z0-9-]{1,64}$/;

const reply = (data, status = 200) =>
  Response.json(data, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
    },
  });

export class NewYear27State {
  constructor(state) {
    this.storage = state.storage;
  }

  async fetch(request) {
    if (request.method === 'GET') {
      const checks = (await this.storage.get('checks')) ?? { ...DEFAULT_CHECKS };
      const updatedAt = (await this.storage.get('updatedAt')) ?? null;
      return reply({ checks, updatedAt });
    }

    if (request.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);

    let body;
    try {
      body = await request.json();
    } catch {
      return reply({ error: 'Invalid JSON' }, 400);
    }

    const updatedAt = new Date().toISOString();

    if (body?.reset === true) {
      const checks = { ...DEFAULT_CHECKS };
      await this.storage.put({ checks, updatedAt });
      return reply({ checks, updatedAt });
    }

    if (typeof body?.id === 'string' && VALID_ID.test(body.id) && typeof body?.checked === 'boolean') {
      let checks;
      await this.storage.transaction(async txn => {
        const current = (await txn.get('checks')) ?? { ...DEFAULT_CHECKS };
        checks = { ...current, [body.id]: body.checked };
        await txn.put({ checks, updatedAt });
      });
      return reply({ checks, updatedAt });
    }

    return reply({ error: 'Expected { id, checked } or { reset: true }' }, 400);
  }
}

export async function handleNewYear27(request, env) {
  const url = new URL(request.url);
  if (url.pathname !== '/api/newyear27/state') return reply({ error: 'Not found' }, 404);
  if (request.method !== 'GET' && request.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);
  const stub = env.NEWYEAR27_STATE.get(env.NEWYEAR27_STATE.idFromName('ny27-main'));
  return stub.fetch(request);
}
