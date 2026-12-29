import type { DirectServiceEngine } from '../../shared/direct-service/endpoint.js';

export const OPENSEARCH_ENGINE: DirectServiceEngine = {
  serviceType: 'opensearch',
  displayName: 'OpenSearch',
  httpsComponent: 'opensearch',
};
