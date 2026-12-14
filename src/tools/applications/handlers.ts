import { z } from 'zod';
import type { AivenClient } from '../../client.js';
import type { ToolDefinition, ToolResult, HandlerContext, RequestOptions } from '../../types.js';
import {
  ServiceCategory,
  ApplicationToolName,
  CREATE_ANNOTATIONS,
  UPDATE_ANNOTATIONS,
  READ_ONLY_ANNOTATIONS,
  toolSuccess,
  toolError,
  toolErrorWithRequestId,
} from '../../types.js';
import { errorMessage } from '../../errors.js';
import { redactSensitiveData } from '../../security.js';
import { wrapUntrustedResponse, wrapUntrustedResponseWithGuidance } from '../../untrusted.js';
import { getProjectCaCert } from '../../shared/service-info.js';
import {
  deployApplicationInput,
  redeployApplicationInput,
  verifyCustomDomainInput,
  vcsIntegrationInitializeInput,
  vcsIntegrationListInput,
  vcsIntegrationRepositoryBranchListInput,
  vcsIntegrationRepositoryContainerManifestFilesListInput,
  vcsIntegrationRepositoryListInput,
  vcsIntegrationRepositoryScanContainerManifestInput,
} from './schemas.js';

/** Max repositories returned in one call — stops pagination early (avoids huge payloads). */
const MAX_VCS_REPOSITORY_LIST_ITEMS = 1000;
/** Safety cap on HTTP pages if the API keeps returning data. */
const MAX_VCS_REPOSITORY_LIST_PAGES = 100;
/** Max branches returned in one call. */
const MAX_VCS_BRANCH_LIST_ITEMS = 1000;
/** Safety cap on branch-list HTTP pages. */
const MAX_VCS_BRANCH_LIST_PAGES = 100;

const CUSTOM_DOMAIN_VERIFY_NEXT_STEP =
  'The check runs asynchronously. The new status appears in `aiven_service_get` under ' +
  '`metadata.application_port_custom_domains[].fqdns[]` as `pending`, `verified` or `failed`. ' +
  'Tell the user the check was started and ask when they want to see the result; do not poll in a loop.';

const VCS_CONNECTION_DOCS_URL =
  'https://aiven.io/docs/products/runtime/connect-github-account';

const VCS_INTEGRATION_LIST_NEXT_STEP =
  `Match the GitHub repository owner to \`vcs_account_name\` case-insensitively. ` +
  `If one matches, list repositories only for that integration. ` +
  `If none matches, offer \`${ApplicationToolName.VcsIntegrationInitialize}\` if available. ` +
  `If \`${ApplicationToolName.VcsIntegrationInitialize}\` is unavailable, direct the user to ${VCS_CONNECTION_DOCS_URL}. ` +
  `An Aiven organization admin must connect the account or configure repository access, and connecting a GitHub organization also requires a GitHub organization owner.`;

const VCS_REPOSITORY_LIST_NO_MATCH_NEXT_STEP =
  `If the result is truncated, do not treat the repository as unavailable. ` +
  `If the complete result has no match and the matching integration has a \`remote_configure_url\`, show it and advise the user to open it to update repository access on GitHub. ` +
  `If \`remote_configure_url\` is null, offer \`${ApplicationToolName.VcsIntegrationInitialize}\` instead.`;

const ASYNC_DEPLOYMENT_NEXT_STEP =
  'The service state may not reflect the deployment immediately. Build progress appears in `metadata.application_latest_build` in `aiven_service_get`. Tell the user the operation is continuing asynchronously and ask when they want to check its status; do not poll in a loop.';

const VCS_INTEGRATION_INITIALIZE_GUIDANCE = {
  message: 'Show `redirect_url` verbatim so the user can connect a GitHub account to Aiven.',
  user_instructions: [
    'Ask the user to complete the GitHub setup. After they are redirected to Aiven Console, they must select the Aiven organization named by `organization_name`, click "Confirm connection", then return to the conversation and confirm completion.',
  ],
  next_tool: ApplicationToolName.VcsIntegrationList,
  next_step:
    'Wait for the user to confirm they completed the browser flow. Then list VCS integrations and repositories again to verify access.',
};

const COMPOSE_SCAN_DEPLOYMENT_GUIDANCE = {
  workflow: 'review_service_suggestions',
  message:
    'The repository scanner produced candidate Aiven service configurations from this Compose file. The suggestions may omit services or settings the scanner cannot map. Review them before creating services, and do not pass the Compose file itself to aiven_application_create.',
  next_tool: 'aiven_service_create',
  limitations: [
    'Suggestions cover only Compose services recognized by the repository scanner.',
    'Image-only services that do not map to a supported Aiven service may be omitted.',
  ],
  tls_guidance: {
    applies_to_integrations: ['pg', 'valkey', 'mysql'],
    ca_certificate_file_mounts: 'planned_not_yet_available',
    temporary_workaround:
      'Keep TLS enabled but disable server-certificate validation in the application client. Explain the reduced protection and get the user’s approval before changing their application.',
    warning:
      'Disabling certificate validation preserves encryption but does not authenticate the server. Remove the workaround when platform-provided CA certificate file mounts become available.',
  },
  steps: [
    'Present the returned suggestions and these limitations to the user.',
    'Confirm which suggested services to create, including their plan and cloud.',
    'For PostgreSQL, MySQL, or Valkey integrations, present the temporary TLS workaround and get the user’s approval before changing certificate validation.',
    'Create referenced services before applications that use them. Whether to wait for them to reach RUNNING depends on how the application handles unavailable services during startup.',
    'Preserve each suggestion’s user_config and service_integrations when creating it.',
  ],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function ensureGitHubSuffix(repositoryUrl: string): string {
  if (repositoryUrl.startsWith('https://github.com/') && !repositoryUrl.endsWith('.git')) {
    return `${repositoryUrl}.git`;
  }
  return repositoryUrl;
}

function asyncDeploymentGuidance(message: string): Record<string, unknown> {
  return {
    message,
    next_tool: 'aiven_service_get',
    next_step: ASYNC_DEPLOYMENT_NEXT_STEP,
  };
}

function prepareManifestScanResult(result: Record<string, unknown>): Record<string, unknown> {
  const summarizedResult = { ...result };
  const fileScan = summarizedResult['file_scan'];
  if (!isRecord(fileScan)) {
    return summarizedResult;
  }

  // Source contents can be large. The detected attributes and service
  // suggestions are the actionable scan output.
  const summarizedFileScan = { ...fileScan };
  delete summarizedFileScan['raw_contents'];

  summarizedResult['file_scan'] = summarizedFileScan;
  return summarizedResult;
}

interface ServiceResponse {
  service: {
    service_uri?: string;
    components?: Array<{
      component: string;
      host: string;
      path: string;
      port: number;
    }>;
  };
}

async function fetchServiceDetails(
  client: AivenClient,
  project: string,
  serviceName: string,
  token?: string
): Promise<ServiceResponse['service']> {
  const opts = token ? { token } : undefined;
  const result = await client.get<ServiceResponse>(
    `/project/${encodeURIComponent(project)}/service/${encodeURIComponent(serviceName)}`,
    opts
  );
  return result.service;
}

async function fetchAppUrl(
  client: AivenClient,
  project: string,
  serviceName: string,
  token?: string
): Promise<string> {
  const service = await fetchServiceDetails(client, project, serviceName, token);
  const component = service.components?.[0];
  if (!component?.path) {
    throw new Error(`No public URL available for application service ${serviceName}. Ensure the service is running.`);
  }
  return component.path;
}

export function createApplicationTools(client: AivenClient): ToolDefinition[] {
  const createTool: ToolDefinition = {
    name: ApplicationToolName.Create,
    category: ServiceCategory.Application,
    definition: {
      title: 'Create Application on Aiven',
      description: `Create and initially deploy one Dockerized application to Aiven from a repository Containerfile or Dockerfile, or from a public container image. The application service must not already exist, and the API returns 409 if it does. A successful response means the application was created and its initial deployment is continuing asynchronously, not that deployment completed. The service state may not reflect the deployment immediately. Tell the user the operation is continuing and ask when they want to check its status with \`aiven_service_get\`; do not poll in a loop. For an existing application, use \`aiven_service_update\` to deploy a new commit or image by setting \`user_config.application.source.commit_sha\` or \`user_config.application.source.digest\`, or to change plan, cloud, or \`user_config.application.environment_variables\`, or \`aiven_service_integration_create\`, \`aiven_service_integration_update\`, and \`aiven_service_integration_delete\` to manage service integrations.

This tool does not accept a Compose file directly. Repository scanning requires a connected VCS account and repository. To derive candidate Aiven service configurations from a Compose file, use \`aiven_vcs_integration_repository_container_manifest_files_list\`, then \`aiven_vcs_integration_repository_scan_container_manifest\`. The scanner recognizes application services with a build configuration and selected Aiven-compatible data services; it may omit services or settings it cannot map. Review its \`service_suggestions\` before creating accepted services with \`aiven_service_create\`.

## Pre-deploy verification (read-only checks — do NOT create, push, or modify anything)

Inspect the local project files and confirm each applicable item. Repository items do not apply to the \`image\` source type. Report findings to the user. Block deployment when a problem would make the build or application fail, expose credentials, or weaken transport security. Treat ecosystem and source-layout guidance as recommendations. If a fix is needed, explain it and get the user's approval before editing or pushing code.

- \`repository_url\` visibility → fetch repository metadata and check the \`private\` field. Do not infer from file access — being able to read files tells you nothing about visibility. If you cannot determine it, ask the user.
- \`VCS integration\` → required for private repository access and repository scanning. Use \`aiven_vcs_integration_list\` to find the matching account before listing its repositories, and follow the returned guidance. If the repository is found, use its \`vcs_integration_id\` and \`remote_repository_id\` without asking the user. Do not create from a private repository until access is connected; a public repository can proceed without integration IDs if the user declines.
- \`build_path\` and \`containerfile_path\` → verify the build context and Containerfile/Dockerfile paths are correct. If the file uses \`EXPOSE\`, verify it matches \`port\`. Confirm the image starts the application through \`CMD\`, \`ENTRYPOINT\`, or an equivalent project-specific mechanism.
- \`port\` → verify app source binds to \`0.0.0.0\`, not \`localhost\`/\`127.0.0.1\`
- \`service_integrations\` → for each entry, verify the source service exists in the same project (\`aiven_service_get\`) and inspect the application source to find every environment-variable name it reads. If it accepts multiple fallback names, choose one explicitly for each mapping. Provide every mapping; do not infer names from platform conventions or documentation. Whether to wait for the service to reach RUNNING depends on how the app handles unavailable services during startup.
- PostgreSQL/MySQL/Valkey SSL → the deploy tool injects \`PROJECT_CA_CERT\` (base64-encoded Aiven CA cert). Verify that the application's client library uses it to validate TLS. For Node.js \`pg\` v8, \`sslmode\` in the connection URL overrides the \`ssl\` option, so one suitable pattern is:
  \`\`\`js
  const url = new URL(process.env.DATABASE_URL);
  url.searchParams.delete('sslmode');
  const pool = new pg.Pool({
    connectionString: url.toString(),
    ssl: { ca: Buffer.from(process.env.PROJECT_CA_CERT, 'base64').toString() },
  });
  \`\`\`
  Equivalent library-appropriate implementations are valid. If certificate validation is missing, report the issue and ask before editing or pushing code.
- OpenSearch SSL → Aiven OpenSearch uses a publicly-trusted TLS certificate. No \`PROJECT_CA_CERT\` is injected and none is needed. App code should connect using the environment variable configured by the OpenSearch service integration without any custom CA cert (the default system trust store is sufficient).
- ClickHouse SSL → No \`PROJECT_CA_CERT\` is injected. Keep TLS enabled by using the \`secure\` value exposed by the ClickHouse service integration, and connect with the default system trust store.
- \`app_service_name\` → verify target app is RUNNING (\`aiven_service_get\`); source reads \`app_env_key\` env var
- \`repository_url\` → ask the user to provide the repo URL and confirm code is pushed to \`branch\`
- Node.js repositories → verify \`node_modules/\` is ignored. Ignore generated output such as \`dist/\` or \`.next/\` when the project does not intentionally commit it.
- npm repositories with \`package-lock.json\` → copy both \`package.json\` and \`package-lock.json\`, then use \`npm ci\` for reproducible dependency installation. For pnpm, Yarn, Ruby, and other ecosystems, preserve the project's lockfile and use its corresponding frozen or reproducible install command instead.
- \`project_vpc_id\` → only when the user explicitly asks to deploy into a VPC. Call \`aiven_project_vpc_list\`, show options, and pass the chosen ID. Do NOT set this unless the user requested VPC — default deploys omit it and the tool sends \`project_vpc_id: null\` to avoid auto-VPC placement

Bare example for an npm-based TypeScript Node.js application; adapt the build and start commands to the repository's language, framework, package manager, and existing scripts:
\`\`\`dockerfile
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npx tsc
RUN npm prune --production
EXPOSE 3000
CMD ["node", "dist/index.js"]
\`\`\``,
      inputSchema: deployApplicationInput,
      annotations: { ...CREATE_ANNOTATIONS, destructiveHint: true },
    },
    handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
      const {
          project,
          service_name: serviceName,
          source_type: sourceType,
          repository_url: repositoryUrl,
          vcs_integration_id: vcsIntegrationId,
          remote_repository_id: remoteRepositoryId,
          branch,
          build_path: buildPath,
          containerfile_path: containerfilePath,
          image_source: imageSource,
          port,
          port_name: portName,
          plan,
          cloud,
          environment_variables: envVars,
          service_integrations: serviceIntegrationsInput,
          app_service_name: appServiceName,
          app_env_key: appEnvKey,
          project_vpc_id: projectVpcId,
      } = params as z.infer<typeof deployApplicationInput>;

        if (sourceType === 'git' && (!repositoryUrl || !branch || imageSource)) {
          return toolError('source_type git requires repository_url and branch, and no image_source');
        }
        if (sourceType === 'image' && (!imageSource || repositoryUrl)) {
          return toolError('source_type image requires image_source, and no repository_url');
        }
        if (Boolean(vcsIntegrationId) !== Boolean(remoteRepositoryId)) {
          return toolError('vcs_integration_id and remote_repository_id must be provided together');
        }

        // Build environment variables list (user-provided only)
        const allEnvVars: { key: string; kind: string; value: string }[] = [];

        if (envVars && envVars.length > 0) {
          for (const v of envVars) {
            allEnvVars.push({ key: v.key, kind: v.kind, value: v.value });
          }
        }

        const serviceIntegrations = serviceIntegrationsInput ?? [];

        // Inject PROJECT_CA_CERT when connecting to services that use TLS with Aiven's self-signed CA.
        // Matches App Builder behaviour: fetch from /project/{project}/kms/ca and base64-encode.
        // Kafka credentials are injected as raw PEM files by the platform itself — no CA cert needed here.
        const needsCaCert = serviceIntegrations.some(
          (integration) =>
            integration.user_config.service_type === 'pg' ||
            integration.user_config.service_type === 'valkey' ||
            integration.user_config.service_type === 'mysql'
        );
        if (needsCaCert) {
          try {
            const caCert = await getProjectCaCert(client, project, context?.token);
            if (caCert) {
              allEnvVars.push({
                key: 'PROJECT_CA_CERT',
                kind: 'secret',
                value: Buffer.from(caCert).toString('base64'),
              });
            }
          } catch (err) {
            return toolError(
              `Failed to fetch project CA certificate required for TLS with pg/valkey/mysql: ${errorMessage(err)}`
            );
          }
        }

        // Resolve application service URL if requested (app-to-app, not a credential integration)
        if (appServiceName) {
          try {
            const url = await fetchAppUrl(client, project, appServiceName, context?.token);
            allEnvVars.push({ key: appEnvKey, kind: 'variable', value: url });
          } catch (err) {
            return toolError(errorMessage(err));
          }
        }

        let sourceConfig: Record<string, unknown> = { type: 'image', ...imageSource };
        if (repositoryUrl) {
          // Match the API's canonicalization: only GitHub HTTPS URLs gain a .git suffix.
          const repoUrl = ensureGitHubSuffix(repositoryUrl);

          // Ensure build_path has ./ prefix
          const normalizedBuildPath = buildPath.startsWith('./')
            ? buildPath
            : `./${buildPath}`;

          // Build source config - include VCS integration IDs for connected repository access
          sourceConfig = {
            type: 'git',
            repository_url: repoUrl,
            branch,
            build_path: normalizedBuildPath,
          };

          if (containerfilePath) {
            sourceConfig['containerfile_path'] = containerfilePath.startsWith('./')
              ? containerfilePath
              : `./${containerfilePath}`;
          }

          // Add VCS integration IDs when deploying through a connected repository
          if (vcsIntegrationId) {
            sourceConfig['vcs_integration_id'] = vcsIntegrationId;
          }
          if (remoteRepositoryId) {
            sourceConfig['remote_repository_id'] = remoteRepositoryId;
          }
        }

        const applicationConfig: Record<string, unknown> = {
          source: sourceConfig,
          ports: [{ name: portName, port, protocol: 'HTTP' }],
          environment_variables: allEnvVars,
        };

        const data = {
          service_name: serviceName,
          service_type: 'application',
          plan,
          cloud,
          project_vpc_id: projectVpcId ?? null,
          service_integrations: serviceIntegrations.length > 0 ? serviceIntegrations : undefined,
          user_config: {
            application: applicationConfig,
          },
        };

        try {
          const opts: RequestOptions = {
            token: context?.token,
            requestId: context?.requestId,
            toolReasoning: context?.toolReasoning,
          };
          const result = await client.post<Record<string, unknown>>(
            `/project/${encodeURIComponent(project)}/service`,
            data,
            opts
          );

          const service = result['service'] as Record<string, unknown> | undefined;
          if (service) {
            const summary = {
              service_name: service['service_name'],
              service_type: service['service_type'],
              state: service['state'],
              plan: service['plan'],
              cloud_name: service['cloud_name'],
            };
            return toolSuccess(
              wrapUntrustedResponseWithGuidance(
                asyncDeploymentGuidance(
                  'Application created. The initial deployment is continuing asynchronously.'
                ),
                redactSensitiveData(summary)
              ),
              ApplicationToolName.Create
            );
          }

          return toolSuccess(
            wrapUntrustedResponseWithGuidance(
              asyncDeploymentGuidance(
                'Application created. The initial deployment is continuing asynchronously.'
              ),
              redactSensitiveData(result)
            ),
            ApplicationToolName.Create
          );
        } catch (err) {
          return toolErrorWithRequestId(errorMessage(err), context?.requestId);
        }
    },
  };

  const deprecatedDeployAlias: ToolDefinition = {
    ...createTool,
    name: ApplicationToolName.Deploy,
    definition: {
      ...createTool.definition,
      title: 'Deprecated: Deploy Application to Aiven',
      description:
        `DEPRECATED: Use \`${ApplicationToolName.Create}\` instead. ` +
        `This compatibility alias is create-only and may be removed in a future major release.\n\n` +
        createTool.definition.description,
    },
  };

  return [
    createTool,
    deprecatedDeployAlias,
    {
      name: ApplicationToolName.Redeploy,
      category: ServiceCategory.Application,
      definition: {
        title: 'Redeploy Application',
        description: `Fallback for rebuilding and redeploying an existing Aiven application service. This is the same action as the Redeploy application button in Aiven Console.

For applications connected through a VCS integration, deploy new code with \`aiven_service_update\` instead: set \`user_config.application.source.commit_sha\` to the commit to deploy. To deploy the latest changes, get the newest \`commit_sha\` of the branch with \`aiven_vcs_integration_repository_branch_list\`.

Use this ONLY when:
- The application service already exists and was previously created successfully with \`aiven_application_create\`
- The application is not connected through a VCS integration (for example, it deploys from a public repository URL), or the user explicitly asks to redeploy
- Everything else stays the same: same repo, same port, same service configuration

Do NOT use this tool:
- To deploy a commit of an application connected through a VCS integration, or a new image — use \`aiven_service_update\` with \`commit_sha\` or \`digest\`.
- When the Aiven service itself was never created (e.g. \`aiven_application_create\` returned an API error and no service exists) — call \`aiven_application_create\` again instead.
- To change plan, cloud, or \`user_config.application.environment_variables\` — use \`aiven_service_update\`.
- To add, update, or remove service integrations — use \`aiven_service_integration_create\`, \`aiven_service_integration_update\`, or \`aiven_service_integration_delete\`.
- To update an existing application via \`aiven_application_create\` — it is create-only and returns 409 when the service already exists.

Runtime errors in the app (500s, crashes, SSL errors) are NOT deploy failures — the service exists and is running. Deploy the commit with the code fix in those cases.

The rebuild uses the latest commit of the configured branch. If \`user_config.application.source.commit_sha\` is set, the rebuild uses that commit instead. To change the branch, use \`aiven_service_update\`.

A successful response means the redeploy was triggered, not that it completed. The service state may not reflect the redeploy immediately. Tell the user it was triggered and ask when they want to check its status with \`aiven_service_get\`; do not poll in a loop. A newly created application may return 409 until its initial deployment has created the underlying application resource.`,
        inputSchema: redeployApplicationInput,
        annotations: { ...UPDATE_ANNOTATIONS, destructiveHint: true },
      },
      handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
        const { project, service_name: serviceName } = params as z.infer<
          typeof redeployApplicationInput
        >;

        try {
          const opts: RequestOptions = {
            token: context?.token,
            requestId: context?.requestId,
            toolReasoning: context?.toolReasoning,
          };

          // Triggers the actual pull + rebuild + deploy. Returns 204 No Content.
          await client.post<Record<string, unknown>>(
            `/project/${encodeURIComponent(project)}/service/${encodeURIComponent(serviceName)}/application/redeploy`,
            {},
            opts
          );

          return toolSuccess(
            wrapUntrustedResponseWithGuidance(
              asyncDeploymentGuidance(
                'Redeploy triggered. The deployment is continuing asynchronously.'
              ),
              {
                service_name: serviceName,
              }
            ),
            ApplicationToolName.Redeploy
          );
        } catch (err) {
          return toolErrorWithRequestId(errorMessage(err), context?.requestId);
        }
      },
    },
    {
      name: ApplicationToolName.CustomDomainVerify,
      category: ServiceCategory.Application,
      definition: {
        title: 'Verify Application Custom Domain',
        description: `Ask Aiven to check the DNS record of one custom domain of an existing application service.

Use this ONLY when:
- The domain is configured on a port of the service in \`user_config.application.ports[].custom_domains\`
- The user has created the CNAME record, and the status of the domain is \`pending\` or \`failed\`

Do NOT use this tool to add or remove a custom domain — use \`aiven_service_update\` with \`user_config.application.ports[].custom_domains\`.

The CNAME record must point the domain to the platform hostname of its port: \`<hostname> CNAME <host>.\`, where \`<host>\` is the \`host\` of the \`components\` entry whose \`component\` is the port name in \`aiven_service_get\`. Root domains such as \`example.com\` are not supported, because a root domain cannot have a CNAME record.

A successful response means the check was queued, not that the domain is verified. The new status appears later in \`aiven_service_get\` under \`metadata.application_port_custom_domains[].fqdns[]\` as \`pending\`, \`verified\` or \`failed\`. Tell the user the check was started and ask when they want to see the result; do not poll in a loop.

A \`failed\` domain is not checked again automatically: only this tool checks it again. If this tool ran before the CNAME record existed, DNS resolvers may cache the missing record for up to an hour, and the domain fails again until then. Tell the user to wait before verifying again.

Errors: 404 means the hostname is not configured on the service. 400 means the service cannot verify custom domains. 429 means the domain was verified less than 10 seconds ago.`,
        inputSchema: verifyCustomDomainInput,
        annotations: UPDATE_ANNOTATIONS,
      },
      handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
        const {
          project,
          service_name: serviceName,
          hostname,
        } = params as z.infer<typeof verifyCustomDomainInput>;

        try {
          const opts: RequestOptions = {
            token: context?.token,
            requestId: context?.requestId,
            toolReasoning: context?.toolReasoning,
          };

          // Only queues the check. Returns 202 Accepted with an empty body.
          await client.post<Record<string, unknown>>(
            `/project/${encodeURIComponent(project)}/service/${encodeURIComponent(serviceName)}/application/custom-domains/${encodeURIComponent(hostname)}/verify`,
            {},
            opts
          );

          return toolSuccess(
            wrapUntrustedResponseWithGuidance(
              {
                message: 'Custom domain check queued. The result is not available yet.',
                next_tool: 'aiven_service_get',
                next_step: CUSTOM_DOMAIN_VERIFY_NEXT_STEP,
              },
              { service_name: serviceName, hostname }
            ),
            ApplicationToolName.CustomDomainVerify
          );
        } catch (err) {
          return toolErrorWithRequestId(errorMessage(err), context?.requestId);
        }
      },
    },
    {
      name: ApplicationToolName.VcsIntegrationInitialize,
      category: ServiceCategory.Application,
      definition: {
        title: 'Connect a GitHub Account',
        description: `Start the browser-based GitHub connection flow for an Aiven organization.

Use this to connect a GitHub account that is not connected to this Aiven organization. If an integration exists but lacks repository access, use its \`remote_configure_url\` instead.

Before starting, briefly explain that the user must be an admin of the Aiven organization and, when connecting a GitHub organization, an owner of that GitHub organization. Alternatively, they can connect their personal GitHub account.

After calling, follow the trusted server guidance returned before the untrusted API data.`,
        inputSchema: vcsIntegrationInitializeInput,
        annotations: CREATE_ANNOTATIONS,
      },
      handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
        const { organization_id: organizationId } =
          params as z.infer<typeof vcsIntegrationInitializeInput>;
        const opts: RequestOptions = {
          token: context?.token,
          requestId: context?.requestId,
          toolReasoning: context?.toolReasoning,
        };

        try {
          const organization = await client.get<{ organization_name?: string }>(
            `/organization/${encodeURIComponent(organizationId)}`,
            opts
          );
          if (!organization.organization_name) {
            return toolErrorWithRequestId(
              'The organization response did not include an organization name.',
              context?.requestId
            );
          }
          const organizationName = organization.organization_name;

          const result = await client.post<{ redirect_url: string }>(
            `/organization/${encodeURIComponent(organizationId)}/application/vcs-integration-initialize`,
            { vcs_type: 'github' },
            opts
          );
          if (!result.redirect_url) {
            return toolErrorWithRequestId(
              'The VCS integration initialization response did not include a redirect URL.',
              context?.requestId
            );
          }

          return toolSuccess(
            wrapUntrustedResponseWithGuidance(VCS_INTEGRATION_INITIALIZE_GUIDANCE, {
              organization_id: organizationId,
              organization_name: organizationName,
              vcs_type: 'github',
              redirect_url: result.redirect_url,
            }),
            ApplicationToolName.VcsIntegrationInitialize
          );
        } catch (err) {
          return toolErrorWithRequestId(errorMessage(err), context?.requestId);
        }
      },
    },
    {
      name: ApplicationToolName.VcsIntegrationList,
      category: ServiceCategory.Application,
      definition: {
        title: 'List VCS Integrations',
        description: `List connected VCS (GitHub) accounts for an Aiven organization.

Use this before creating an application service from a repository or scanning a repository. Returns each integration's \`vcs_integration_id\`, GitHub \`vcs_account_name\`, and nullable \`remote_configure_url\`. Follow the trusted server guidance returned before the untrusted API data to select an integration or connect an account.`,
        inputSchema: vcsIntegrationListInput,
        annotations: READ_ONLY_ANNOTATIONS,
      },
      handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
        const { organization_id: organizationId } =
          params as z.infer<typeof vcsIntegrationListInput>;
        const opts = { token: context?.token, requestId: context?.requestId, toolReasoning: context?.toolReasoning };

        try {
          const result = await client.get<{
            vcs_integrations: Array<{
              vcs_integration_id: string;
              vcs_account_name: string;
              vcs_type: string;
              remote_configure_url: string | null;
            }>;
          }>(`/organization/${encodeURIComponent(organizationId)}/application/vcs-integrations`, opts);

          return toolSuccess(
            wrapUntrustedResponseWithGuidance(
              { next_step: VCS_INTEGRATION_LIST_NEXT_STEP },
              {
                organization_id: organizationId,
                vcs_integrations: result.vcs_integrations,
              }
            ),
            ApplicationToolName.VcsIntegrationList
          );
        } catch (err) {
          return toolError(errorMessage(err));
        }
      },
    },
    {
      name: ApplicationToolName.VcsIntegrationRepositoryList,
      category: ServiceCategory.Application,
      definition: {
        title: 'List VCS Integration Repositories',
        description: `List repositories accessible via a VCS integration (connected GitHub account).

Use this only for integrations whose \`vcs_account_name\` matches the GitHub repository owner. Compare each repository's \`source_url\` with the requested URL after stripping a trailing \`.git\` and lowercasing both.

The tool follows pagination until there are no more pages, or until ${MAX_VCS_REPOSITORY_LIST_ITEMS} repositories have been collected (whichever comes first). If truncated, \`truncated\` is true and \`next\` may still be set when more pages exist.

Returns \`remote_repository_id\`, \`full_name\`, \`source_url\`, and \`default_branch_name\` for each repository. If no repository matches, follow the trusted no-match guidance returned before the untrusted API data.`,
        inputSchema: vcsIntegrationRepositoryListInput,
        annotations: READ_ONLY_ANNOTATIONS,
      },
      handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
        const { organization_id: organizationId, vcs_integration_id: vcsIntegrationId } =
          params as z.infer<typeof vcsIntegrationRepositoryListInput>;
        const opts = { token: context?.token, requestId: context?.requestId, toolReasoning: context?.toolReasoning };

        try {
          type RepoRow = {
            remote_repository_id: string;
            vcs_integration_id: string;
            vcs_type: string;
            full_name: string;
            name: string;
            source_url: string;
            default_branch_name: string | null;
          };
          type Page = { repositories: RepoRow[]; next: string | null };

          const path = `/organization/${encodeURIComponent(organizationId)}/application/vcs-integrations/${encodeURIComponent(vcsIntegrationId)}/repositories`;
          const repositories: RepoRow[] = [];
          let cursor: string | undefined;

          for (let page = 0; page < MAX_VCS_REPOSITORY_LIST_PAGES; page++) {
            const result = await client.get<Page>(path, {
              ...opts,
              query: cursor ? { cursor } : undefined,
            });
            const batch = result.repositories;
            const next = result.next ?? null;
            const room = MAX_VCS_REPOSITORY_LIST_ITEMS - repositories.length;
            if (room > 0) {
              repositories.push(...batch.slice(0, room));
            }

            const hitItemCap = repositories.length >= MAX_VCS_REPOSITORY_LIST_ITEMS;
            const hitEnd = !next;

            if (hitEnd) {
              return toolSuccess(
                wrapUntrustedResponseWithGuidance(
                  { no_match_next_step: VCS_REPOSITORY_LIST_NO_MATCH_NEXT_STEP },
                  {
                    repositories,
                    next: null,
                    truncated: false,
                  }
                ),
                ApplicationToolName.VcsIntegrationRepositoryList
              );
            }
            if (hitItemCap) {
              return toolSuccess(
                wrapUntrustedResponseWithGuidance(
                  { no_match_next_step: VCS_REPOSITORY_LIST_NO_MATCH_NEXT_STEP },
                  {
                    repositories,
                    next,
                    truncated: true,
                  }
                ),
                ApplicationToolName.VcsIntegrationRepositoryList
              );
            }
            cursor = next;
          }

          return toolSuccess(
            wrapUntrustedResponseWithGuidance(
              {
                note: `Pagination stopped after ${MAX_VCS_REPOSITORY_LIST_PAGES} pages (safety limit).`,
                no_match_next_step: VCS_REPOSITORY_LIST_NO_MATCH_NEXT_STEP,
              },
              {
                repositories,
                next: cursor ?? null,
                truncated: true,
              }
            ),
            ApplicationToolName.VcsIntegrationRepositoryList
          );
        } catch (err) {
          return toolError(errorMessage(err));
        }
      },
    },
    {
      name: ApplicationToolName.VcsIntegrationRepositoryBranchList,
      category: ServiceCategory.Application,
      definition: {
        title: 'List VCS Repository Branches',
        description: `List branches in a repository accessible through a VCS integration.

Use this after \`aiven_vcs_integration_repository_list\` to select a branch and obtain its current \`commit_sha\`. Pass the commit SHA to the repository manifest tools to inspect that revision, and pass the branch name when scanning so it is included in the resulting service suggestions. Scanning is pinned to the commit SHA, but service creation follows the branch's current HEAD. Before creating a service from a suggestion, list branches again and verify that the branch still points to the inspected commit SHA; if it changed, scan the new commit and use the refreshed suggestions.

To deploy the latest changes of an existing application, pass the branch's \`commit_sha\` to \`aiven_service_update\` as \`user_config.application.source.commit_sha\`.

The tool follows pagination until there are no more pages, or until ${MAX_VCS_BRANCH_LIST_ITEMS} branches have been collected. If \`truncated\` is true, the repository has more than ${MAX_VCS_BRANCH_LIST_ITEMS} branches and the requested branch may exist outside the returned set. Do not conclude that the branch does not exist; ask the user for its current head commit SHA or use another trusted source to resolve it.`,
        inputSchema: vcsIntegrationRepositoryBranchListInput,
        annotations: READ_ONLY_ANNOTATIONS,
      },
      handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
        const {
          organization_id: organizationId,
          vcs_integration_id: vcsIntegrationId,
          remote_repository_id: remoteRepositoryId,
        } = params as z.infer<typeof vcsIntegrationRepositoryBranchListInput>;
        const opts = {
          token: context?.token,
          requestId: context?.requestId,
          toolReasoning: context?.toolReasoning,
        };
        const path = `/organization/${encodeURIComponent(organizationId)}/application/vcs-integrations/${encodeURIComponent(vcsIntegrationId)}/repositories/${encodeURIComponent(remoteRepositoryId)}/branches`;

        try {
          type BranchRow = { name: string; commit_sha: string };
          type Page = { branches: BranchRow[]; next: string | null };
          const branches: BranchRow[] = [];
          let cursor: string | undefined;

          for (let page = 0; page < MAX_VCS_BRANCH_LIST_PAGES; page++) {
            const result = await client.get<Page>(path, {
              ...opts,
              query: cursor ? { cursor } : { limit: 100 },
            });
            const next = result.next ?? null;
            const room = MAX_VCS_BRANCH_LIST_ITEMS - branches.length;
            branches.push(...result.branches.slice(0, Math.max(0, room)));

            if (!next) {
              return toolSuccess(
                wrapUntrustedResponse({ branches, next: null, truncated: false }),
                ApplicationToolName.VcsIntegrationRepositoryBranchList
              );
            }
            if (branches.length >= MAX_VCS_BRANCH_LIST_ITEMS) {
              return toolSuccess(
                wrapUntrustedResponse({ branches, next, truncated: true }),
                ApplicationToolName.VcsIntegrationRepositoryBranchList
              );
            }
            cursor = next;
          }

          return toolSuccess(
            wrapUntrustedResponseWithGuidance(
              {
                note: `Pagination stopped after ${MAX_VCS_BRANCH_LIST_PAGES} pages (safety limit).`,
              },
              {
                branches,
                next: cursor ?? null,
                truncated: true,
              }
            ),
            ApplicationToolName.VcsIntegrationRepositoryBranchList
          );
        } catch (err) {
          return toolErrorWithRequestId(errorMessage(err), context?.requestId);
        }
      },
    },
    {
      name: ApplicationToolName.VcsIntegrationRepositoryContainerManifestFilesList,
      category: ServiceCategory.Application,
      definition: {
        title: 'List Repository Container Manifest Candidates',
        description: `Find repository files whose names match recognized Containerfile, Dockerfile, or Compose naming patterns at a specific commit. Discovery does not validate file contents.

Use \`aiven_vcs_integration_repository_branch_list\` first and pass the selected branch's current \`commit_sha\`. The result contains each candidate's \`file_path\`, \`file_sha\`, and filename-derived \`container_manifest_type\`.

Files larger than 1 MiB are omitted by the repository scanner. If an expected manifest is missing, do not conclude that it does not exist until its filename and size have been checked.

Pass a selected \`file_path\` to \`aiven_vcs_integration_repository_scan_container_manifest\` to validate and inspect its suggested service configuration.`,
        inputSchema: vcsIntegrationRepositoryContainerManifestFilesListInput,
        annotations: READ_ONLY_ANNOTATIONS,
      },
      handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
        const {
          organization_id: organizationId,
          vcs_integration_id: vcsIntegrationId,
          remote_repository_id: remoteRepositoryId,
          commit_sha: commitSha,
        } = params as z.infer<typeof vcsIntegrationRepositoryContainerManifestFilesListInput>;
        const opts: RequestOptions = {
          token: context?.token,
          requestId: context?.requestId,
          toolReasoning: context?.toolReasoning,
        };

        try {
          const result = await client.get<Record<string, unknown>>(
            `/organization/${encodeURIComponent(organizationId)}/application/vcs-integrations/${encodeURIComponent(vcsIntegrationId)}/repositories/${encodeURIComponent(remoteRepositoryId)}/refs/${encodeURIComponent(commitSha)}/container-manifest-files`,
            opts
          );

          return toolSuccess(
            wrapUntrustedResponse(redactSensitiveData(result)),
            ApplicationToolName.VcsIntegrationRepositoryContainerManifestFilesList
          );
        } catch (err) {
          return toolErrorWithRequestId(errorMessage(err), context?.requestId);
        }
      },
    },
    {
      name: ApplicationToolName.VcsIntegrationRepositoryScanContainerManifest,
      category: ServiceCategory.Application,
      definition: {
        title: 'Scan Repository Container Manifest',
        description: `Analyze a selected container manifest at a specific repository commit.

Use \`aiven_vcs_integration_repository_container_manifest_files_list\` first and pass one of its \`file_path\` values. The scanner accepts Containerfile/Dockerfile and Compose manifests.

The result includes the manifest type, detected ports and environment variables, and candidate \`service_suggestions\`. For Compose, the scanner recognizes application services with a \`build\` configuration and image-based PostgreSQL, Valkey, MySQL, ClickHouse, OpenSearch, and Kafka services. It may omit image-only services it cannot map and does not implement general Compose deployment. Do not pass a Compose file to \`aiven_application_create\`.

Compose scans fail rather than returning partial suggestions when a referenced Dockerfile cannot be read. A 404 usually means a referenced Dockerfile is missing at the selected commit. A 422 means a Compose build path is invalid, such as resolving outside the repository. Report the error and ask the user to correct the repository; do not retry the same scan unchanged.

To use scan results, present the returned suggestions and scanner limitations to the user. The scan inspected the supplied commit SHA, but each application suggestion deploys from the branch name and is not pinned to that commit. Before creating services, call \`aiven_vcs_integration_repository_branch_list\` again and verify that the branch still points to the inspected commit SHA; if it changed, scan the new commit and use the refreshed suggestions. After the user confirms which services to create, resolve and confirm the required plan and cloud for each accepted suggestion, then call \`aiven_service_create\`. Preserve its \`service_type\`, \`service_name\`, \`user_config\`, and \`service_integrations\`; add \`project\`, \`plan\`, and \`cloud\`. Create referenced services before applications that use them. Whether to wait for them to reach RUNNING depends on how the application handles unavailable services during startup.

For application suggestions integrated with PostgreSQL, MySQL, or Valkey, platform-provided CA certificate file mounts are planned but not yet available through this workflow. In the meantime, the application client can keep TLS enabled while disabling server-certificate validation. Explain that this preserves encryption but does not authenticate the server, and get the user's approval before making that temporary change. Do not disable TLS itself. Remove the workaround once CA certificate file mounts are available. This scan operation itself does not deploy or modify services.`,
        inputSchema: vcsIntegrationRepositoryScanContainerManifestInput,
        annotations: READ_ONLY_ANNOTATIONS,
      },
      handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
        const {
          organization_id: organizationId,
          vcs_integration_id: vcsIntegrationId,
          remote_repository_id: remoteRepositoryId,
          commit_sha: commitSha,
          repository_url: repositoryUrl,
          branch,
          file_path: filePath,
        } = params as z.infer<typeof vcsIntegrationRepositoryScanContainerManifestInput>;
        const opts: RequestOptions = {
          token: context?.token,
          requestId: context?.requestId,
          toolReasoning: context?.toolReasoning,
        };

        try {
          const result = await client.post<Record<string, unknown>>(
            `/organization/${encodeURIComponent(organizationId)}/application/vcs-integrations/${encodeURIComponent(vcsIntegrationId)}/repositories/${encodeURIComponent(remoteRepositoryId)}/refs/${encodeURIComponent(commitSha)}/scan-container-manifest`,
            {
              repository_url: repositoryUrl,
              branch,
              file_path: filePath,
            },
            opts
          );

          const preparedResult = prepareManifestScanResult(result);
          const fileScan = preparedResult['file_scan'];
          const response =
            isRecord(fileScan) && fileScan['container_manifest_type'] === 'compose'
              ? wrapUntrustedResponseWithGuidance(
                  { deployment_guidance: COMPOSE_SCAN_DEPLOYMENT_GUIDANCE },
                  preparedResult
                )
              : wrapUntrustedResponse(preparedResult);

          return toolSuccess(
            response,
            ApplicationToolName.VcsIntegrationRepositoryScanContainerManifest
          );
        } catch (err) {
          return toolErrorWithRequestId(errorMessage(err), context?.requestId);
        }
      },
    },
  ];
}
