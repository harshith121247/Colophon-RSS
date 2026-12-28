import { Registry, collectDefaultMetrics } from '@prometheus-io/client';

export { Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';

/**
 * Creates a Prometheus registry with process/runtime metrics and a `service` label on
 * every series. Each process owns exactly one registry.
 */
export function createMetricsRegistry(service: string): Registry {
  const registry = new Registry();
  registry.setDefaultLabels({ service });
  collectDefaultMetrics({ register: registry });
  return registry;
}
