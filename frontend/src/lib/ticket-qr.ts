const ticketId = /^[0-9a-f-]{37,48}$/i;

export function ticketIdFromScan(value: string) {
  const trimmed = value.trim();
  try {
    const url = new URL(trimmed);
    const match = url.pathname.match(/^\/ticket\/([0-9a-f-]{37,48})$/i);
    if (match) return match[1];
  } catch { /* The scanner may return a bare ticket id. */ }
  return ticketId.test(trimmed) ? trimmed : null;
}
