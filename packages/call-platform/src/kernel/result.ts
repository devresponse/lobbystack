/**
 * Expected outcomes as values, unexpected ones as exceptions.
 *
 * A method returns a {@link Result} when its caller has to branch on the
 * outcome to do its own job. Call setup, for example, hands a call to OpenAI
 * Realtime when GPT-Live answers `at-limit`, so `answer` returns that as a
 * value. A method throws only for faults its caller can do nothing about but
 * retry or report: a bug, a lost database connection, an aborted signal.
 *
 * Every failure is an object tagged by `reason`, so a `switch` over it is
 * checked for exhaustiveness and a new reason breaks the build where it isn't
 * handled.
 *
 * @module
 */

/** The outcome of an operation that can fail in ways its caller must handle. */
export type Result<T, E extends Failure = Failure> = Ok<T> | Err<E>;

/** A success, carrying the operation's value. */
export interface Ok<T> {
  readonly ok: true;
  readonly value: T;
}

/** An expected failure, carrying why. */
export interface Err<E extends Failure> {
  readonly ok: false;
  readonly error: E;
}

/**
 * The shape every failure shares. `reason` is a stable tag to branch on;
 * `detail`, when present, is for logs and never shown to callers or businesses.
 * Neither ever holds a secret, a call token, a phone number or a transcript.
 */
export interface Failure {
  readonly reason: string;
  readonly detail?: string;
}
