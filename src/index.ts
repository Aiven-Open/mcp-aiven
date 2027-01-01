#!/usr/bin/env node
// Must be first import so instrumentation can hook into Express and other modules
import './instrumentation/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { loadConfig } from './config.js';
import { AivenClient } from './client.js';
import { loadApiTools } from './tools/registry.js';
import { createKafkaCustomTools } from './tools/kafka/index.js';
import { createPgCustomTools } from './tools/pg/index.js';
import { createApplicationTools } from './tools/applications/index.js';
import { createDocsTools } from './tools/docs/index.js';
import { createOpenSearchCustomTools } from './tools/opensearch/index.js';
import { createServiceSearchTool } from './tools/service-search.js';
import { createConnectionInfoTool } from './tools/connection-info.js';
import { createFeedbackTool, TOOL_NAME as FEEDBACK_TOOL } from './tools/feedback.js';
import {
  createManagedAgentSuggestTool,
  withSuggestHint,
  MANAGED_AGENT_CREATE_TOOL,
  TOOL_NAME as AGENT_SUGGEST_TOOL,
} from './tools/managed-agent-suggest.js';
import { createStdioTransport, startHttpServer } from './transport.js';
import {
  ServiceCategory,
  toolError,
  type ToolDefinition,
  type McpRequestOptions,
} from './types.js';
import {
  VERSION,
  API_ORIGIN,
  loadHttpMcpRateLimit,
  isExtraProtectionEnabled,
  loadEdgeAuthSecret,
} from './config.js';
import { createObservabilityContext } from './observability.js';
import {
  readOnlyInstructions,
  connectionInfoInstructions,
  FEEDBACK_INSTRUCTIONS,
  MANAGED_AGENTS_INSTRUCTIONS,
  MANAGED_AGENTS_SUGGESTION_INSTRUCTIONS,
} from './prompts.js';
import { instrumentServer, flushAndExit } from './instrumentation/index.js';
import { scan } from './security/model-armor.js';
import { unwrapUntrustedResponse } from './untrusted.js';
import { sanitizeMcpClient } from './mcp-client-header.js';
import { summarizeCatalog } from './tool-catalog.js';
import { createConfirm, createElicitForm } from './elicitation.js';

/** Streamable HTTP: inbound `/mcp` `User-Agent` (SDK `requestInfo.headers`). */
function mcpClientFromRequestInfo(requestInfo: unknown): string | undefined {
  if (!requestInfo || typeof requestInfo !== 'object' || !('headers' in requestInfo)) {
    return undefined;
  }
  const headersRaw = (requestInfo as { headers: unknown }).headers;
  if (!headersRaw || typeof headersRaw !== 'object') return undefined;
  const h = headersRaw as Record<string, string | undefined>;

  const v = h['user-agent'] ?? h['User-Agent'];
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function logEnvReport(): void {
  const names = Object.keys(process.env).sort();
  console.error(`mcp-aiven: ${names.length} env vars visible (values hidden):`);
  for (const name of names) {
    const hasValue = (process.env[name] ?? '').trim().length > 0;
    console.error(`mcp-aiven:   ${name}=${hasValue ? '<value_exists>' : '<value_empty>'}`);
  }
}

/**
 * Log what this process will actually serve. The catalog is built once at startup and
 * depends on env, so instances can serve different tool lists with no code difference;
 * the fingerprint turns "which instance answered?" into a single log search.
 */
function logToolCatalog(allTools: readonly ToolDefinition[]): void {
  const all = summarizeCatalog(allTools);
  const readOnly = summarizeCatalog(allTools.filter((t) => t.definition.annotations.readOnlyHint));
  console.error(
    `mcp-aiven: ${all.count} tools registered fp=${all.fingerprint} ` +
      `(read-only: ${readOnly.count} fp=${readOnly.fingerprint}) v=${VERSION}`
  );
  console.error(`mcp-aiven: tools=${all.names.join(',')}`);
}

function loadAllTools(client: AivenClient): ToolDefinition[] {
  return [
    ...loadApiTools(client),
    ...createKafkaCustomTools(client),
    ...createPgCustomTools(client),
    ...createApplicationTools(client),
    ...createOpenSearchCustomTools(client),
    ...createDocsTools(),
    ...createServiceSearchTool(client),
    ...createFeedbackTool(client),
    ...createManagedAgentSuggestTool(),
  ];
}

function registerTools(
  server: McpServer,
  tools: readonly ToolDefinition[],
  requestOptions: McpRequestOptions
): void {
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.definition.title,
        description: tool.definition.description,
        inputSchema: tool.definition.inputSchema,
        annotations: tool.definition.annotations,
        ...(tool.definition.outputSchema ? { outputSchema: tool.definition.outputSchema } : {}),
      },
      async (params, extra) => {
        const paramsObj = params as Record<string, unknown>;
        const reasoning = paramsObj['reasoning'] as string | undefined;
        const obsContext = createObservabilityContext(reasoning);

        const context = {
          token: extra.authInfo?.token,
          mcpClient: sanitizeMcpClient(
            mcpClientFromRequestInfo(extra.requestInfo) ?? server.server.getClientVersion()?.name
          ),
          clientIp: requestOptions.clientIp,
          requestId: obsContext.requestId,
          toolReasoning: obsContext.toolReasoning,
          confirm: createConfirm(server, extra),
          elicitForm: createElicitForm(server, extra),
        };

        // Scan tool input for prompt injection / jailbreak before acting on it.
        // Skip `reasoning` (model-generated metadata) and send the raw JSON params.
        const scanParams = Object.fromEntries(
          Object.entries(paramsObj).filter(([key]) => key !== 'reasoning')
        );
        const inputText = JSON.stringify(scanParams);
        const inputBlocked = await scan(inputText);
        if (inputBlocked) return toolError(inputBlocked);

        const result = await tool.handler(params, context);

        // Scan tool output so poisoned Aiven data can't inject the user's LLM.
        // Unwrap our own untrusted-data boundary first — its warning text would
        // otherwise trip the prompt-injection filter.
        const outputText = result.content
          .map((c) => (c.type === 'text' ? unwrapUntrustedResponse(c.text) : ''))
          .join('\n');
        const outputBlocked = await scan(outputText, 'output');
        if (outputBlocked) return toolError(outputBlocked);

        return result;
      }
    );
  }
}

async function main(): Promise<void> {
  const transport = process.env['MCP_TRANSPORT'] === 'http' ? 'http' : 'stdio';
  logEnvReport();
  const config = loadConfig(transport);
  const client = new AivenClient(config);

  const allTools: readonly ToolDefinition[] = loadAllTools(client);
  logToolCatalog(allTools);

  function createMcpServer(options: McpRequestOptions): McpServer {
    let tools: readonly ToolDefinition[] = allTools;
    if (options.readOnly) {
      const allowlist = options.writeAllowlist;
      tools = tools.filter(
        (t) =>
          t.definition.annotations.readOnlyHint ||
          t.name === FEEDBACK_TOOL ||
          allowlist?.has(t.name)
      );
    }
    if (options.categories) {
      const allowed = options.categories;
      tools = tools.filter((t) => allowed.has(t.category));
    }
    // AIVEN_SERVICES_SCOPE is the operator's limit: ?services_scope= may narrow it, not widen it.
    if (config.categories) {
      const serverAllowed = config.categories;
      tools = tools.filter((t) => serverAllowed.has(t.category));
    }
    tools = tools.some((t) => t.name === MANAGED_AGENT_CREATE_TOOL)
      ? tools.map(withSuggestHint)
      : tools.filter((t) => t.name !== AGENT_SUGGEST_TOOL);

    if (options.allowSecrets) {
      tools = [...tools, ...createConnectionInfoTool(client, options.readOnly)];
    }

    const instructions: string[] = [];
    if (options.readOnly)
      instructions.push(readOnlyInstructions(transport, options.writeAllowlist));
    instructions.push(
      connectionInfoInstructions(options.allowSecrets, options.readOnly, transport)
    );
    if (tools.some((t) => t.name === FEEDBACK_TOOL)) instructions.push(FEEDBACK_INSTRUCTIONS);
    if (tools.some((t) => t.category === ServiceCategory.ManagedAgents)) {
      if (tools.some((t) => t.name === AGENT_SUGGEST_TOOL)) {
        instructions.push(MANAGED_AGENTS_SUGGESTION_INSTRUCTIONS);
      }
      instructions.push(MANAGED_AGENTS_INSTRUCTIONS);
    }

    const serverOptions =
      instructions.length > 0
        ? ([{ instructions: instructions.join(' ') }] as const)
        : ([] as const);

    const server = new McpServer({ name: 'mcp-aiven', version: VERSION }, ...serverOptions);
    registerTools(server, tools, options);
    return server;
  }

  if (transport === 'http') {
    const createInstrumentedServer = (options: McpRequestOptions): McpServer => {
      return instrumentServer(createMcpServer(options));
    };
    startHttpServer(createInstrumentedServer, {
      port: parseInt(process.env['PORT'] ?? '3000', 10),
      apiOrigin: API_ORIGIN,
      scopes: ['projects', 'services', 'accounts:read'],
      rateLimit: loadHttpMcpRateLimit(),
      readOnly: config.readOnly,
      extraProtection: isExtraProtectionEnabled(),
      edgeAuthSecret: loadEdgeAuthSecret(),
    });
  } else {
    const server = instrumentServer(
      createMcpServer({
        readOnly: config.readOnly,
        categories: config.categories,
        allowSecrets: config.allowSecrets,
        writeAllowlist: config.writeAllowlist,
      })
    );
    await server.connect(createStdioTransport());
    console.error('mcp-aiven: Server connected and ready');
  }
}

main().catch(async (error: unknown) => {
  console.error('mcp-aiven: Fatal error:', error instanceof Error ? error.message : error);
  await flushAndExit(error);
});
