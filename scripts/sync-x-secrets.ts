import { SSMClient } from '@aws-sdk/client-ssm';
import { REGION, SSM_PREFIX } from '../infra/delivery.ts';
import { PARAMETER_KEYS, parameterName, SsmParameterStore } from '../src/config/parameters.ts';
import { createXClient } from '../src/x-posts/x-client.ts';

async function syncXSecrets() {
  if (process.env.GITHUB_ACTIONS !== 'true' && !process.env.AWS_PROFILE) {
    throw new Error('Set AWS_PROFILE to an authorized profile');
  }
  const consumerKey = process.env.X_CONSUMER_KEY?.trim();
  const consumerSecret = process.env.X_CONSUMER_SECRET?.trim();
  const accessToken = process.env.X_ACCESS_TOKEN?.trim();
  const accessTokenSecret = process.env.X_ACCESS_TOKEN_SECRET?.trim();
  if (!consumerKey && !consumerSecret && !accessToken && !accessTokenSecret) {
    console.log('No X credentials configured');
    return;
  }
  if (!consumerKey || !consumerSecret || !accessToken || !accessTokenSecret) {
    throw new Error('Configure all four X credentials');
  }

  await createXClient({
    consumerKey,
    consumerSecret,
    accessToken,
    accessTokenSecret,
  }).verifyIdentity();
  const { xConsumerKey, xConsumerSecret, xAccessToken, xAccessTokenSecret } = PARAMETER_KEYS;
  const parameters = [
    [parameterName(SSM_PREFIX, xConsumerKey), consumerKey],
    [parameterName(SSM_PREFIX, xConsumerSecret), consumerSecret],
    [parameterName(SSM_PREFIX, xAccessToken), accessToken],
    [parameterName(SSM_PREFIX, xAccessTokenSecret), accessTokenSecret],
  ] as const;
  const store = new SsmParameterStore(new SSMClient({ region: REGION }));
  const current = await store.getMany(parameters.map(([name]) => name));
  for (const [name, value] of parameters) {
    if (current.get(name) !== value) await store.put(name, value);
  }
  console.log('X credentials verified for @daywave365 and synchronized');
}

try {
  await syncXSecrets();
} catch {
  console.error(
    'X credential synchronization failed. Check the four credentials, account identity and SSM permissions.',
  );
  process.exitCode = 1;
}
