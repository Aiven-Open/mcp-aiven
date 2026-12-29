import type { DirectServiceEngine } from '../../shared/direct-service/endpoint.js';
import {
  ClickHouseError,
  runClickHouseQuery,
  type ClickHouseRequest,
  type ClickHouseResult,
} from './client.js';

export const CLICKHOUSE_ENGINE: DirectServiceEngine = {
  serviceType: 'clickhouse',
  displayName: 'ClickHouse',
  httpsComponent: 'clickhouse_https',
};

export async function tryQuery(
  request: ClickHouseRequest
): Promise<ClickHouseResult | ClickHouseError> {
  try {
    return await runClickHouseQuery(request);
  } catch (err) {
    if (err instanceof ClickHouseError) return err;
    throw err;
  }
}
