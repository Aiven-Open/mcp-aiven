import { z } from 'zod';
import type { AivenClient } from '../../client.js';
import type { ToolDefinition, ToolResult, HandlerContext } from '../../types.js';
import {
  PgToolName,
  PgQueryMode,
  READ_ONLY_ANNOTATIONS,
  WRITE_DML_ANNOTATIONS,
  ServiceCategory,
  toolSuccess,
  toolError,
} from '../../types.js';
import { errorMessage } from '../../errors.js';
import { redactSensitiveData } from '../../security.js';
import { wrapUntrustedResponse } from '../../untrusted.js';
import { executePgQuery } from './query.js';
import { validateWriteQuery } from './validation.js';
import { optimizeQueryInput, pgQueryInput, pgExecuteQueryInput } from './schemas.js';
import {
  OPTIMIZE_QUERY_DESCRIPTION,
  PG_READ_DESCRIPTION,
  PG_WRITE_DESCRIPTION,
} from './descriptions.js';

export function createPgCustomTools(client: AivenClient): ToolDefinition[] {
  return [
    {
      name: PgToolName.OptimizeQuery,
      category: ServiceCategory.Pg,
      definition: {
        title: 'AI Query Optimization (EverSQL)',
        description: OPTIMIZE_QUERY_DESCRIPTION,
        inputSchema: optimizeQueryInput,
        annotations: READ_ONLY_ANNOTATIONS,
      },
      handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
        try {
          const typedParams = params as z.infer<typeof optimizeQueryInput>;
          const encodedQuery = Buffer.from(typedParams.query).toString('base64');

          const opts = {
            token: context?.token,
            mcpClient: context?.mcpClient,
            toolName: PgToolName.OptimizeQuery,
            requestId: context?.requestId,
            toolReasoning: context?.toolReasoning,
          };
          const data = await client.post<Record<string, unknown>>(
            `/account/${typedParams.account_id}/pg/query/optimize`,
            {
              query: encodedQuery,
              pg_version: typedParams.pg_version,
              flags: [],
            },
            opts
          );

          return toolSuccess(
            wrapUntrustedResponse(redactSensitiveData(data)),
            PgToolName.OptimizeQuery
          );
        } catch (err) {
          return toolError(errorMessage(err));
        }
      },
    },

    {
      name: PgToolName.Read,
      category: ServiceCategory.Pg,
      definition: {
        title: 'Run Read-Only SQL Query',
        description: PG_READ_DESCRIPTION,
        inputSchema: pgQueryInput,
        annotations: READ_ONLY_ANNOTATIONS,
      },
      handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
        const { project, service_name, query, database, schema, limit, offset } = params as z.infer<
          typeof pgQueryInput
        >;
        return executePgQuery(client, {
          project,
          service_name,
          query,
          database,
          schema,
          mode: PgQueryMode.ReadOnly,
          limit,
          offset,
          token: context?.token,
          mcpClient: context?.mcpClient,
          clientIp: context?.clientIp,
          toolName: PgToolName.Read,
          requestId: context?.requestId,
          toolReasoning: context?.toolReasoning,
        });
      },
    },

    {
      name: PgToolName.Write,
      category: ServiceCategory.Pg,
      definition: {
        title: 'Execute SQL Write Statement',
        description: PG_WRITE_DESCRIPTION,
        inputSchema: pgExecuteQueryInput,
        annotations: WRITE_DML_ANNOTATIONS,
      },
      handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
        const { project, service_name, query, database, schema, limit, offset } = params as z.infer<
          typeof pgExecuteQueryInput
        >;

        // a refused statement is refused below, without asking first
        if (context?.confirm && (await validateWriteQuery(query)).valid) {
          const confirmed = await context
            .confirm(
              `Run this on ${project}/${service_name}, database ${database ?? 'defaultdb'}?\n${query}`
            )
            .catch(() => false);
          if (!confirmed)
            return toolSuccess(
              'The statement was not run: the user did not confirm. Do not retry.'
            );
        }

        return executePgQuery(client, {
          project,
          service_name,
          query,
          database,
          schema,
          mode: PgQueryMode.ReadWrite,
          limit,
          offset,
          token: context?.token,
          mcpClient: context?.mcpClient,
          clientIp: context?.clientIp,
          toolName: PgToolName.Write,
          requestId: context?.requestId,
          toolReasoning: context?.toolReasoning,
        });
      },
    },
  ];
}
