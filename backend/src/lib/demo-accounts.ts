const demoDealEmails = new Set([
  'nicesaktawat@gmail.com',
  'alpha2303.k@gmail.com',
]);

export function canRunDemoDeal(email?: string | null) {
  return Boolean(email && demoDealEmails.has(email.trim().toLowerCase()));
}

export function normalizedEmail(email?: string | null) {
  return email?.trim().toLowerCase() || undefined;
}
