export const longivityLabs = [
  { username: 'L001', password: '0001', name: 'Longivity Lab' },
  { username: 'L002', password: '0002', name: 'Longivity Lab' },
  { username: 'L003', password: '0003', name: 'Longivity Lab' },
  { username: 'L004', password: '0004', name: 'Longivity Lab' },
] as const;

export type LongivityLab = typeof longivityLabs[number];

export function labAccountKey(username: string) {
  return `lab:${username.trim().toUpperCase()}`;
}

export function findLongivityLab(username: string, password: string) {
  const id = username.trim().toUpperCase();
  return longivityLabs.find(lab => lab.username === id && lab.password === password) ?? null;
}
