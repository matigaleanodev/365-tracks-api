import { GetCommand, UpdateCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { XPostRecord, XPostStore } from './publish.ts';

export const X_POST_PARTITION = 'xpost';

export function createDynamoXPostStore(
  client: DynamoDBDocumentClient,
  tableName: string,
): XPostStore {
  const key = (date: string) => ({ pk: X_POST_PARTITION, date });

  async function conditionalUpdate(input: UpdateCommand['input']): Promise<boolean> {
    try {
      await client.send(new UpdateCommand(input));
      return true;
    } catch (error) {
      if (error instanceof Error && error.name === 'ConditionalCheckFailedException') return false;
      throw error;
    }
  }

  return {
    async read(date) {
      const { Item } = await client.send(
        new GetCommand({ TableName: tableName, Key: key(date), ConsistentRead: true }),
      );
      if (!Item) return undefined;
      return {
        status: Item.status,
        attemptId: Item.attemptId,
        updatedAt: Item.updatedAt,
        attempts: Item.attempts,
        createdAt: Item.createdAt,
        postId: Item.postId,
        reason: Item.reason,
        httpStatus: Item.httpStatus,
        rateLimitReset: Item.rateLimitReset,
      } as XPostRecord;
    },

    reserve(date, attemptId, at, corrected) {
      return conditionalUpdate({
        TableName: tableName,
        Key: key(date),
        ConditionExpression: corrected
          ? '#status = :blocked AND attemptId = :previousAttempt AND updatedAt = :previousAt AND attribute_not_exists(httpStatus)'
          : 'attribute_not_exists(pk) OR (#status = :retryable AND (attribute_not_exists(rateLimitReset) OR rateLimitReset <= :now))',
        UpdateExpression:
          'SET #status = :posting, attemptId = :attemptId, updatedAt = :at, createdAt = if_not_exists(createdAt, :at) REMOVE reason, httpStatus, rateLimitReset ADD attempts :one',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ...(corrected
            ? {
                ':blocked': 'BLOCKED',
                ':previousAttempt': corrected.attemptId,
                ':previousAt': corrected.updatedAt,
              }
            : { ':retryable': 'RETRYABLE', ':now': Math.floor(Date.parse(at) / 1000) }),
          ':posting': 'POSTING',
          ':attemptId': attemptId,
          ':at': at,
          ':one': 1,
        },
      });
    },

    finish(date, expected, next) {
      const set = ['#status = :nextStatus', 'updatedAt = :at'];
      const remove: string[] = [];
      const values: Record<string, unknown> = {
        ':expectedStatus': expected.status,
        ':attemptId': expected.attemptId,
        ':expectedAt': expected.updatedAt,
        ':nextStatus': next.status,
        ':at': next.updatedAt,
      };
      for (const field of ['postId', 'reason', 'httpStatus', 'rateLimitReset'] as const) {
        if (next[field] === undefined) {
          remove.push(field);
        } else {
          set.push(`${field} = :${field}`);
          values[`:${field}`] = next[field];
        }
      }
      return conditionalUpdate({
        TableName: tableName,
        Key: key(date),
        ConditionExpression:
          '#status = :expectedStatus AND attemptId = :attemptId AND updatedAt = :expectedAt',
        UpdateExpression: `SET ${set.join(', ')}${remove.length ? ` REMOVE ${remove.join(', ')}` : ''}`,
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: values,
      });
    },
  };
}
