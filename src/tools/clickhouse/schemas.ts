import { z } from 'zod';
import { reasoningField, SQL_QUERY_MAX_LENGTH } from '../shared-schemas.js';

export const MAX_ROWS = 1000;
export const DEFAULT_LIMIT = 100;

const project = z
  .string()
  .describe('Aiven project name — use aiven_project_list to get valid names');
const serviceName = z.string().describe('Aiven for ClickHouse service name');
const database = z
  .string()
  .regex(/^[A-Za-z0-9_]{1,64}$/)
  .optional()
  .describe('Database to run the query in (default: the service default, "default")');

export const clickHouseReadInput = z
  .object({
    project,
    service_name: serviceName,
    query: z
      .string()
      .max(SQL_QUERY_MAX_LENGTH)
      .describe(
        'One read-only ClickHouse SQL statement: SELECT, WITH, SHOW, DESCRIBE, EXPLAIN or EXISTS. No FORMAT clause.'
      ),
    database,
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_ROWS)
      .default(DEFAULT_LIMIT)
      .describe(
        `Maximum number of rows to return (default: ${DEFAULT_LIMIT}, max: ${MAX_ROWS}). Use with offset for pagination.`
      ),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe('Number of rows to skip (default: 0). Use with limit for pagination.'),
    reasoning: reasoningField,
  })
  .strict();

export type ClickHouseReadInput = z.infer<typeof clickHouseReadInput>;

export const clickHouseWriteInput = z
  .object({
    project,
    service_name: serviceName,
    query: z
      .string()
      .max(SQL_QUERY_MAX_LENGTH)
      .describe(
        'One ClickHouse write statement: INSERT INTO, ALTER TABLE, DELETE FROM, UPDATE, OPTIMIZE TABLE, RENAME TABLE, EXCHANGE TABLES, or CREATE TABLE / VIEW / MATERIALIZED VIEW.'
      ),
    database,
    reasoning: reasoningField,
  })
  .strict();

export type ClickHouseWriteInput = z.infer<typeof clickHouseWriteInput>;
