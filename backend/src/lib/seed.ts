export const demoProfiles = [
  { id: 'member', name: 'Alex Morgan', role: 'member' },
  { id: 'guest', name: 'Jamie Rivera', role: 'member' },
  { id: 'member-c', name: 'Sam Patel', role: 'member' },
  { id: 'provider', name: 'Mitra Diagnostics', role: 'provider' },
  { id: 'provider-b', name: 'Northline Lab', role: 'provider' },
  { id: 'provider-c', name: 'Pine Lab', role: 'provider' },
] as const;
export type DemoProfile = typeof demoProfiles[number]['id'];
