import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { SSMClient } from '@aws-sdk/client-ssm';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import {
  MissingParameterError,
  PARAMETER_KEYS,
  readParameters,
  SsmParameterStore,
} from '../config/parameters.ts';
import { DynamoTrackRepository } from '../tracks/dynamo-repository.ts';
import { createDynamoXPostStore } from '../x-posts/dynamo-store.ts';
import { createXClient, XRequestError } from '../x-posts/x-client.ts';

export function createXPostDependencies(env: NodeJS.ProcessEnv) {
  const tableName = env.TRACKS_TABLE_NAME;
  const prefix = env.SSM_PARAMETER_PREFIX;
  if (!tableName || !prefix) throw new Error('Missing X job configuration');

  const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({ region: env.AWS_REGION }));
  const loadClient = async () => {
    const { xConsumerKey, xConsumerSecret, xAccessToken, xAccessTokenSecret } = PARAMETER_KEYS;
    const parameters = await readParameters(
      new SsmParameterStore(new SSMClient({ region: env.AWS_REGION })),
      prefix,
      [xConsumerKey, xConsumerSecret, xAccessToken, xAccessTokenSecret],
    );
    return createXClient({
      consumerKey: parameters.require(xConsumerKey),
      consumerSecret: parameters.require(xConsumerSecret),
      accessToken: parameters.require(xAccessToken),
      accessTokenSecret: parameters.require(xAccessTokenSecret),
    });
  };
  let client: ReturnType<typeof loadClient> | undefined;
  const getClient = () => (client ??= loadClient());
  return {
    now: () => new Date(),
    repository: new DynamoTrackRepository(dynamo, tableName),
    store: createDynamoXPostStore(dynamo, tableName),
    client: {
      publish: async (text: string, deadline: number) => {
        const x = await getClient().catch((error: unknown) => {
          throw new XRequestError(
            error instanceof MissingParameterError ? 'AUTH' : 'AMBIGUOUS',
            undefined,
            undefined,
            true,
          );
        });
        return x.publish(text, deadline);
      },
      verifyIdentity: async () => (await getClient()).verifyIdentity(),
      delete: async (id: string) => (await getClient()).delete(id),
      ownPosts: async (start: string, end: string, token?: string) =>
        (await getClient()).ownPosts(start, end, token),
    },
  };
}
