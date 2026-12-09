import isNetworkError from 'is-network-error';
import type { TimeoutOutcome } from './timeoutPolicy.js';

const statusPattern = /HTTP status (\d+)/;

const transientStatuses = new Set<number>([408, 429, 502, 503, 504]);

/** The HTTP status `fetch-sparql-endpoint` put in an error’s message. */
export function statusOf(error: Error): number | undefined {
  const match = error.message.match(statusPattern);
  return match ? Number(match[1]) : undefined;
}

/** Whether the endpoint is down, struggling or throttling: HTTP 408, 429,
 *  502, 503 or 504, or a network error. */
export function isTransientError(error: unknown): boolean {
  if (isNetworkError(error)) return true;
  if (!(error instanceof Error)) return false;
  const status = statusOf(error);
  return status !== undefined && transientStatuses.has(status);
}

/**
 * Classify a fetch error for {@link TimeoutPolicy} reporting.
 *
 * - HTTP 504 → `'timeout'`: the upstream reported it ran out of time. This
 *   is the exact failure mode adaptive timeouts exist to react to.
 * - HTTP 502 after at least {@link slowGatewayMs} → `'timeout'`: a gateway
 *   that waited this long on its upstream gave up on a slow query (Apache’s
 *   `ProxyTimeout` answers 502, not 504). A quick 502 means the upstream is
 *   down or restarting, and stays neutral.
 * - `AbortError` / `TimeoutError`: our own `AbortSignal.timeout()` fired.
 * - Anything else → `'error'`: neutral with respect to tightening.
 *
 * @param durationMs How long the request took; leave it out when unknown.
 */
export function classifyOutcome(
  error: unknown,
  durationMs?: number,
): TimeoutOutcome {
  if (error instanceof Error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') {
      return 'timeout';
    }
    if (error.cause instanceof Error) {
      if (
        error.cause.name === 'AbortError' ||
        error.cause.name === 'TimeoutError'
      ) {
        return 'timeout';
      }
    }
    const status = statusOf(error);
    if (status === 504) {
      return 'timeout';
    }
    if (
      status === 502 &&
      durationMs !== undefined &&
      durationMs >= slowGatewayMs
    ) {
      return 'timeout';
    }
  }
  return 'error';
}

/**
 * How long a request must have taken for its HTTP 502 to count as a gateway
 * timeout. A backend that is down or restarting makes the gateway answer
 * within seconds; one that gave up on a running query took its own proxy
 * timeout, typically a minute or more.
 */
const slowGatewayMs = 30_000;
