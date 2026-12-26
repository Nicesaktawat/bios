/**
 * Text for a failed BIOS request. A production Convex deployment replaces the message with "Server Error"
 * and sends the reason we wrote in `data`. Other server failures carry only a request ID, for the Convex logs.
 */
export function requestError(error: unknown, fallback = 'Request failed.') {
  if (!(error instanceof Error)) return fallback;
  const { data } = error as { data?: unknown };
  if (typeof data === 'string' && data) return data;
  if (!error.message.startsWith('[CONVEX')) return error.message || fallback;
  const id = error.message.match(/\[Request ID: (\w+)\]/)?.[1];
  return `Something went wrong on the server. Try again.${id ? ` (Request ${id})` : ''}`;
}
