import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';

export interface TracingConfig {
  enabled: boolean;
  serviceName: string;
  /** OTLP/HTTP endpoint, e.g. http://otel-collector:4318. Defaults to the SDK's default. */
  endpoint?: string | undefined;
}

export interface Tracing {
  readonly enabled: boolean;
  shutdown(): Promise<void>;
}

/**
 * Starts OpenTelemetry tracing when enabled; otherwise returns a no-op handle so callers
 * never need to branch. Call once, as early as possible in `main.ts`.
 */
export function startTracing(config: TracingConfig): Tracing {
  if (!config.enabled) {
    return { enabled: false, shutdown: () => Promise.resolve() };
  }
  const exporter = new OTLPTraceExporter(
    config.endpoint ? { url: `${config.endpoint.replace(/\/$/, '')}/v1/traces` } : {},
  );
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: config.serviceName }),
    traceExporter: exporter,
  });
  sdk.start();
  return { enabled: true, shutdown: () => sdk.shutdown() };
}
