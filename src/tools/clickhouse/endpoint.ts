import { EndpointFailure, type AivenConfig } from '../../types.js';
import type { ClickHouseTarget } from './client.js';

export interface ClickHouseService {
  service_type: string;
  state: string;
  project_vpc_id?: string | null;
  components?: ServiceComponent[];
  service_uri_params?: { user?: string; password?: string };
}

interface ServiceComponent {
  component: string;
  host: string;
  port: number;
  route: string;
  usage: string;
}

type EndpointResolution =
  | { ok: true; target: ClickHouseTarget }
  | { ok: false; outcome: EndpointFailure; message: string };

const PRIVATE_NETWORK_MESSAGE =
  'This ClickHouse service is only reachable on a private network (it is in a VPC without public access). ' +
  'The hosted Aiven MCP server cannot reach it yet. ' +
  'Running the MCP server locally, on a machine inside that network, works.';

// The API returns a placeholder instead of the password when the caller may not read it.
const REDACTED_PASSWORD = /^\[?redacted\]?$/i;

export function resolveClickHouseEndpoint(
  service: ClickHouseService,
  transport: AivenConfig['transport']
): EndpointResolution {
  if (service.service_type !== 'clickhouse') {
    return unresolved(
      EndpointFailure.NotClickHouse,
      `This is not a ClickHouse service (service type: ${service.service_type}).`
    );
  }
  if (service.state !== 'RUNNING') {
    return unresolved(
      EndpointFailure.NotRunning,
      `The service is not running (state: ${service.state}).`
    );
  }

  const publicComponent = primaryHttpsComponent(service, 'public');
  // From stdio the user may be inside the VPC, so the dynamic (private) address is worth a try.
  if (!publicComponent && transport === 'http' && service.project_vpc_id) {
    return unresolved(EndpointFailure.PrivateNetwork, PRIVATE_NETWORK_MESSAGE);
  }
  const component = publicComponent ?? primaryHttpsComponent(service, 'dynamic');
  if (!component?.host || !isValidPort(component.port)) {
    return unresolved(
      EndpointFailure.NoEndpoint,
      'The service has no usable ClickHouse HTTPS endpoint.'
    );
  }

  const credentials = readableCredentials(service);
  if (!credentials) {
    return unresolved(
      EndpointFailure.NoCredentials,
      'Your role cannot read service credentials, so the query cannot be run.'
    );
  }

  return { ok: true, target: { host: component.host, port: component.port, ...credentials } };
}

function readableCredentials(
  service: ClickHouseService
): Pick<ClickHouseTarget, 'user' | 'password'> | undefined {
  const { user, password } = service.service_uri_params ?? {};
  if (!user || !password || REDACTED_PASSWORD.test(password)) return undefined;
  return { user, password };
}

function primaryHttpsComponent(
  service: ClickHouseService,
  route: 'public' | 'dynamic'
): ServiceComponent | undefined {
  return service.components?.find(
    (component) =>
      component.component === 'clickhouse_https' &&
      component.usage === 'primary' &&
      component.route === route
  );
}

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function unresolved(outcome: EndpointFailure, message: string): EndpointResolution {
  return { ok: false, outcome, message };
}
