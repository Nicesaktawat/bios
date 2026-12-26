'use client';

import { Dialog, DialogContent, DialogDescription, DialogTitle } from './primitives/dialog';
import { ArrowRight, CircleAlert, X } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { create } from 'zustand';

export const money = (value: number) => '฿' + value.toLocaleString('en-US');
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
