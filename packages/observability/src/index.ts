/**
 * @colophon/observability — structured logging (pino), Prometheus metrics, OpenTelemetry
 * tracing, and the internal ops server used by background processes.
 */
export { createLogger, REDACT_PATHS, type Logger, type LoggerConfig } from './logger';
export { Counter, Gauge, Histogram, Registry, createMetricsRegistry } from './metrics';
export { startTracing, type Tracing, type TracingConfig } from './tracing';
export { startOpsServer, type OpsServer, type OpsServerOptions } from './ops-server';
