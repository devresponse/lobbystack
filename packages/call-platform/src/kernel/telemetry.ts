/**
 * Logs, metrics and traces, behind one small port.
 *
 * Every part takes a {@link Telemetry} and never a logging or tracing library
 * directly, so the same code reports to OpenTelemetry in a Node service and
 * to Workers logs on the edge.
 *
 * @module
 */

/** How serious a log line is. */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/**
 * Fields on a log line, metric or span.
 *
 * Use stable internal IDs to correlate: call, business, engine, replica.
 * Never transcripts, phone numbers, email addresses, call tokens, keys or
 * webhook bodies. The adapter drops any field it doesn't recognise as safe,
 * as a second line of defence.
 */
export type TelemetryFields = Readonly<Record<string, string | number | boolean>>;

/** Where every part reports what it did. */
export interface Telemetry {
  /** Writes one structured log line. `event` is a stable dotted name, such as `call.setup.refused`. */
  log(level: LogLevel, event: string, fields?: TelemetryFields): void;
  /** Adds to a counter, such as `tool.calls`. */
  count(metric: string, by?: number, fields?: TelemetryFields): void;
  /** Records one measurement in a histogram, such as `tool.duration_ms`. */
  measure(metric: string, value: number, fields?: TelemetryFields): void;
  /**
   * Runs `work` inside a trace span, recording its time and whether it threw.
   * Spans nest, so one call's webhook, plan and answer form one trace.
   */
  span<T>(name: string, fields: TelemetryFields, work: () => Promise<T>): Promise<T>;
}
