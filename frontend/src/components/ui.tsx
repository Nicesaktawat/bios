'use client';

import { Dialog, DialogContent, DialogDescription, DialogTitle } from './primitives/dialog';
import { ArrowRight, CircleAlert, X } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { create } from 'zustand';
import type { NetworkView } from '@bios/backend/network';

/** Prices are stored as whole numbers, 100,000 to one USDC. */
export const PRICE_UNITS = 100_000;
export const MAX_PRICE = 10;
export const money = (price: number) => `${(price / PRICE_UNITS).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 5 })} USDC`;
export const toPrice = (usdc: FormDataEntryValue | string | number | null) => Math.round(Number(usdc) * PRICE_UNITS);
/** The budget saved in the member's profile, or the demo list price. Older profiles hold a baht amount, which is ignored. */
/** A hosted backend that is one version behind does not send `available`. Then the clinic counts as available, as before. */
export const isAvailable = (clinic: { available?: boolean }) => clinic.available !== false;
/** The highest list price of the connected labs, in USDC. A smaller default could not buy anything. */
export const listPrice = (clinics: NetworkView['clinics']) => (Math.max(0, ...clinics.filter(isAvailable).map(clinic => clinic.standard)) || 1.5 * PRICE_UNITS) / PRICE_UNITS;
export const budgetOf = (saved?: string, otherwise = 1.5) => Number(saved) > 0 && Number(saved) <= MAX_PRICE ? Number(saved) : otherwise;
export const formatDate = (value: string | number) => new Intl.DateTimeFormat('en-US', {
  day: 'numeric', month: 'short', timeZone: 'UTC',
}).format(new Date(value));

type UI = { notice: string; problem: boolean; notify: (notice: string, problem?: boolean) => void };
export const useUI = create<UI>(set => ({
  notice: '', problem: false, notify: (notice, problem = false) => set({ notice, problem }),
}));

export function Toast() {
  const { notice, problem, notify } = useUI();
  if (!notice) return null;
  return <div className={`toast ${problem ? 'toast-error' : ''}`} role={problem ? 'alert' : 'status'}>
    <span>{notice}</span><button className="icon-button" aria-label="Dismiss message" onClick={() => notify('')}><X size={16} /></button>
  </div>;
}

export function Modal({ title, description, onClose, children }: {
  title: string; description: string; onClose: () => void; children: ReactNode;
}) {
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent>
      <DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription>
      {children}
    </DialogContent>
  </Dialog>;
}

export function Empty({ title, detail, href, action }: { title: string; detail: string; href?: string; action?: string }) {
  return <div className="panel empty"><CircleAlert size={21} /><h3>{title}</h3><p>{detail}</p>
    {href && <Link className="button secondary" href={href}>{action}<ArrowRight size={15} /></Link>}
  </div>;
}

export function SectionTitle({ title, detail, children }: { title: string; detail?: string; children?: ReactNode }) {
  return <div className="page-intro"><div><h1>{title}</h1>{detail && <p>{detail}</p>}</div>{children}</div>;
}

/** False when no connected lab works at this place and time, so waiting for more members cannot help. */
export const hasLab = (data: Pick<NetworkView, 'clinics'>, at: { region: string; window: string }) =>
  data.clinics.some(clinic => isAvailable(clinic) && clinic.region === at.region && (clinic.windows as readonly string[]).includes(at.window));
