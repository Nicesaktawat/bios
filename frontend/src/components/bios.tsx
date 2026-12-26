'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Activity, ArrowDownUp, ArrowUpRight, Bell, ChevronsUpDown, ChevronDown, ChevronRight, CircleHelp, FileCheck2, FlaskConical, HeartPulse, LayoutGrid, Menu, Scale, ShieldCheck, Sparkles, Users, X } from 'lucide-react';
import { ClerkProvider, SignInButton, SignOutButton, useAuth, useUser } from '@clerk/nextjs';
import { ConvexProviderWithClerk } from 'convex/react-clerk';
import { ConvexReactClient, useMutation, useQuery, useConvexAuth } from 'convex/react';
import { current, ensureMember, loginLab, logoutLab, submitNetwork } from '@bios/backend/convex';
import type { Snapshot } from '@bios/backend/model';
import { seedVault } from '@/lib/seed-vault';
import { Overview } from './overview';
import { Health, PersonalAgent } from './health';
import { Bookings, Campaigns, Catalog, ProviderHome, type RunNetwork } from './network';
import { AgentRunner } from './agent-ui';
import { demoProfiles, type DemoProfile } from '@bios/backend/seed';
import { requestError } from '@/lib/errors';
import { Modal, Toast, useUI } from './ui';
import { DemoDeal } from './demo-deal';
import { canRunDemoDeal } from '@/lib/demo-accounts';

const memberNav = [
  { name: 'Overview', path: '/overview', icon: LayoutGrid },
  { name: 'Health Vault', path: '/health', icon: HeartPulse },
  { name: 'Personal Agent', path: '/agent', icon: Sparkles },
  { name: 'Campaigns', path: '/campaigns', icon: Users },
  { name: 'Bookings', path: '/agreements', icon: FileCheck2 },
  { name: 'Service issues', path: '/disputes', icon: Scale },
];
const providerNav = [
  { name: 'Dashboard', path: '/provider/dashboard', icon: LayoutGrid },
  { name: 'Service Catalog', path: '/provider/services', icon: FlaskConical },
  { name: 'Quote requests', path: '/provider/negotiations', icon: Sparkles },
  { name: 'Fulfillment', path: '/provider/fulfillment', icon: FlaskConical },
  { name: 'Bookings', path: '/provider/agreements', icon: FileCheck2 },
  { name: 'Service issues', path: '/provider/disputes', icon: Scale },
];

type Profile = DemoProfile;

async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/bios/${path}`, {
    cache: 'no-store',
    ...(body !== undefined ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not reach the coordination service.');
  return result as T;
}

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
const clerkKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
const convex = convexUrl && clerkKey ? new ConvexReactClient(convexUrl) : null;

const labSessionKey = 'bios-lab-session';

export function Bios({ route }: { route: string }) {
  if (convex && clerkKey) return <ClerkProvider publishableKey={clerkKey}>
    <ConvexProviderWithClerk client={convex} useAuth={useAuth}><Connected route={route} /></ConvexProviderWithClerk>
  </ClerkProvider>;
  if (Boolean(convexUrl) !== Boolean(clerkKey)) return <div className="center-screen"><Brand /><h1>Configuration incomplete</h1><p>Set both Convex and Clerk public configuration values.</p></div>;
  return <Demo route={route} />;
}

function LoginScreen({ onLabSession }: { onLabSession: (token: string) => void }) {
  const login = useMutation(loginLab);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setIssue('');
    try {
      const result = await login({ username, password });
      onLabSession(result.token);
    } catch (error) {
      setIssue('Check the lab username and password.');
    } finally { setBusy(false); }
  }

  return <div className="center-screen login-screen">
    <Brand />
    <h1>Sign in to BIOS</h1>
    <SignInButton mode="modal"><button className="button primary">Sign in <ArrowUpRight size={16} /></button></SignInButton>
    <button className="button secondary lab-toggle" type="button" aria-expanded={open} aria-controls="lab-login" onClick={() => setOpen(value => !value)}>
      Longivity Lab <ChevronDown size={16} className={open ? 'lab-toggle-open' : undefined} />
    </button>
    {open && <form id="lab-login" className="lab-login" onSubmit={event => void submit(event)}>
      <label>Username<input name="username" autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} /></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} /></label>
      {issue && <p role="alert">{issue}</p>}
      <button className="button secondary" disabled={busy || !username || !password}>Open lab portal</button>
    </form>}
  </div>;
}

function Demo({ route }: { route: string }) {
  const [data, setData] = useState<Snapshot>();
  const [issue, setIssue] = useState('');
  const [lost, setLost] = useState(false);
  const [busy, setBusy] = useState(false);
  const notify = useUI(state => state.notify);
  const router = useRouter();
  const accountId = data?.account.id;

  const initialProfile = useRef(route.startsWith('provider/') ? 'provider' : 'member');
  useEffect(() => {
    let active = true;
    const workspace = new URLSearchParams(window.location.search).get('workspace');
    const profile = demoProfiles.some(item => item.id === workspace) ? workspace : initialProfile.current;
    request<Snapshot>('bootstrap', { profile }).then(result => {
      if (active) setData(result);
    }).catch(failure => {
      if (active) setIssue(failure instanceof Error ? failure.message : 'Demo connection failed.');
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!accountId) return;
    const stream = new EventSource('/api/bios/events');
    stream.onmessage = event => {
      const result = JSON.parse(event.data) as Snapshot;
      if (result.account.id === accountId) { setData(result); setLost(false); }
    };
    stream.onerror = () => setLost(true);
    return () => stream.close();
  }, [accountId]);

  async function change(profile: Profile) {
    setBusy(true);
    try {
      const result = await request<Snapshot>('session', { profile });
      setData(result);
      router.push(profile.startsWith('provider') ? '/provider/dashboard' : '/overview');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to switch workspace.', true);
    } finally { setBusy(false); }
  }

  const run: RunNetwork = async (command, message = 'Saved.') => {
    setBusy(true);
    try {
      setData(await request<Snapshot>('network', { command, requestId: crypto.randomUUID() }));
      notify(message);
      return true;
    } catch (error) {
      notify(requestError(error), true);
      return false;
    } finally { setBusy(false); }
  }

  return <Workspace route={route} data={data} run={run} busy={busy} change={change}
    demo issue={issue} connectionLost={lost} />;
}

function Connected({ route }: { route: string }) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const { getToken, userId } = useAuth();
  const { user } = useUser();
  const email = user?.primaryEmailAddress?.emailAddress ?? user?.emailAddresses[0]?.emailAddress;
  const [labSession, setLabSession] = useState<string | null>(null);
  const [labReady, setLabReady] = useState(false);
  const data = useQuery(current, labSession ? { labSession } : isAuthenticated ? {} : 'skip');
  const mutate = useMutation(submitNetwork);
  const leaveLab = useMutation(logoutLab);
  const getNetworkToken = useCallback(() => labSession ? Promise.resolve(labSession) : getToken({ template: 'convex' }), [getToken, labSession]);
  const [busy, setBusy] = useState(false);
  const notify = useUI(state => state.notify);
  const router = useRouter();

  useEffect(() => {
    setLabSession(localStorage.getItem(labSessionKey));
    setLabReady(true);
  }, []);

  function saveLabSession(token: string) {
    localStorage.setItem(labSessionKey, token);
    setLabSession(token);
    router.push('/provider/dashboard');
  }

  async function clearLabSession() {
    const token = labSession;
    localStorage.removeItem(labSessionKey);
    setLabSession(null);
    if (token) await leaveLab({ labSession: token }).catch(() => {});
    router.push('/overview');
  }

  const run: RunNetwork = async (command, message = 'Saved.') => {
    setBusy(true);
    try {
      await mutate({ command, requestId: crypto.randomUUID(), ...(labSession ? { labSession } : {}) });
      notify(message);
      return true;
    } catch (error) {
      notify(requestError(error), true);
      return false;
    } finally { setBusy(false); }
  }
  if (!labReady) return <div className="center-screen" role="status">Connecting to BIOS…</div>;
  if (!labSession && !isLoading && !isAuthenticated) return <LoginScreen onLabSession={saveLabSession} />;
  if (!labSession && data === null && isAuthenticated) return <AccountSetup key={userId} />;
  if (!data) return <div className="center-screen" role="status">Connecting to BIOS…</div>;
  return <Workspace route={route} data={data} run={run} busy={busy} getToken={getNetworkToken} signOutLab={labSession ? clearLabSession : undefined} email={email} />;
}

function AccountSetup() {
  const createAccount = useMutation(ensureMember);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void createAccount({}).catch(() => {
      if (active) setError(true);
    });
    return () => { active = false; };
  }, [createAccount, attempt]);

  if (!error) return <div className="center-screen" role="status">Setting up your BIOS account…</div>;

  return <div className="center-screen">
    <p role="alert">Account setup couldn’t finish.</p>
    <button className="button primary" onClick={() => { setError(false); setAttempt(value => value + 1); }}>Try again</button>
  </div>;
}

function Brand({ href = "/" }: { href?: string }) {
  return <Link href={href} className="wordmark" aria-label="BIOS home"><span className="brand-symbol"><Activity size={23} strokeWidth={2.3} /></span><span>BIOS</span></Link>;
}

type WorkspaceProps = {
  route: string; data?: Snapshot; run: RunNetwork; busy: boolean; demo?: boolean; issue?: string; connectionLost?: boolean;
  change?: (p: Profile) => void; getToken?: () => Promise<string | null>;
  signOutLab?: () => Promise<void>; email?: string;
};

function Workspace({ route, data, run, busy, change, getToken, signOutLab, demo = false, issue, connectionLost, email }: WorkspaceProps) {
  const [modal, setModal] = useState<'workspace' | 'notifications' | 'privacy' | null>(null);
  const [menu, setMenu] = useState(false);
  const provider = data?.account.role === 'provider' || (!data && route.startsWith('provider/'));
  const nav = provider ? providerNav : memberNav;
  const dockNav = provider ? providerNav.slice(0, 4) : memberNav.slice(0, 3);
  const moreActive = !dockNav.some(item => item.path === `/${route}`);
  const moreButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const account = data?.account;

  useEffect(() => {
    if (!account || provider) return;
    void seedVault(account.id);
  }, [account, provider]);

  useEffect(() => {
    if (!menu) return;
    closeButton.current?.focus();
    function handleEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setMenu(false);
      moreButton.current?.focus();
    }
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [menu]);

  function closeNavigation() {
    setMenu(false);
    moreButton.current?.focus();
  }
  const ticketRoute = route.startsWith('ticket/');
  const mismatch = Boolean(data && !ticketRoute && provider !== route.startsWith('provider/'));
  const initials = account?.name.split(' ').slice(0, 2).map(part => part[0]).join('') ?? 'AM';
  const updates = data?.network?.pending ?? 0;
  const network = data?.network ? { data: data.network, run, busy, provider, account: data.account.id, demo, getToken } : null;
  const linkList = (items: typeof memberNav) => items.map(({ name, path, icon: Icon }) =>
    <Link href={path} key={path} onClick={() => setMenu(false)} className={`nav-link ${`/${route}` === path ? 'active' : ''}`}
      aria-current={`/${route}` === path ? 'page' : undefined}><Icon size={18} strokeWidth={1.65} /><span>{name}</span></Link>);

  let content: ReactNode;
  if (issue) content = <div className="panel empty" role="alert"><h2>Service unavailable</h2><p>{issue}</p><button className="button primary" onClick={() => window.location.reload()}>Retry connection</button></div>;
  else if (mismatch) content = <div className="panel empty"><h2>{provider ? 'Provider workspace' : 'Member workspace'}</h2>
    <p>Open a page available to this account.</p><Link className="button primary" href={provider ? '/provider/dashboard' : '/overview'}>Open workspace <ChevronRight size={16} /></Link></div>;
  else if (!data && route !== 'overview') content = <div className="panel empty" role="status">Connecting to BIOS…</div>;
  else if (ticketRoute) content = network && <Bookings {...network} only={route.slice('ticket/'.length)} />;
  else {
    switch (route) {
      case 'overview': content = <Overview key={data?.account.id ?? 'loading'} data={data} demo={demo} busy={busy} run={run} />; break;
      case 'health': content = <Health key={account!.id} account={account!.id} data={data} />; break;
      case 'agent': content = <PersonalAgent key={account!.id} account={account!.id} data={data!} run={run} getToken={getToken} />; break;
      case 'campaigns': case 'collective': case 'marketplace': case 'wallet': case 'provider/negotiations':
        content = network && <Campaigns key={account?.id} {...network} />; break;
      case 'agreements': case 'provider/agreements': case 'provider/fulfillment': case 'disputes': case 'provider/disputes':
        content = network && <Bookings key={route + account?.id} {...network} issuesOnly={route.endsWith('disputes')} fulfillment={route.endsWith('fulfillment')} />; break;
      case 'provider/dashboard': content = network && <ProviderHome {...network} />; break;
      case 'provider/services': content = network && <Catalog key={account?.id} {...network} />; break;
    }
  }

  return <div className="shell">
    <a href="#main-content" className="skip">Skip to content</a>
    <aside id="workspace-navigation" className={`sidebar ${menu ? 'sidebar-open' : ''}`}>
      <div className="sidebar-head"><Brand href={provider ? "/provider/dashboard" : "/overview"} /><button ref={closeButton} className="icon-button close-menu" aria-label="Close navigation" onClick={closeNavigation}><X size={20} /></button></div>
      <div className="workspace-identity">
        <span>{provider ? 'Provider workspace' : 'Member workspace'}</span>
        <span className={`mode ${connectionLost ? 'mode-offline' : ''}`} role="status"><i />{connectionLost ? 'Reconnecting' : demo ? 'Demo Mode' : 'Connected'}</span>
      </div>
      <nav className="sidebar-nav" aria-label="Main navigation">{linkList(nav)}</nav>
      <div className="sidebar-foot">
        <div className="sidebar-tools">
          <button className="sidebar-tool" aria-label="Notifications" onClick={() => { setMenu(false); setModal('notifications'); }}><Bell size={17} /><span>Notifications</span>
            {updates > 0 && <span className="notification-count" aria-label={`${updates} unread`}>{updates}</span>}</button>
          <button className="sidebar-tool" onClick={() => { setMenu(false); setModal('privacy'); }}><ShieldCheck size={17} /><span>Privacy controls</span></button>
        </div>
        <button className="profile" aria-label="Switch workspace" onClick={() => { setMenu(false); setModal('workspace'); }}>
          <span className="avatar">{initials}</span><span><b>{account?.name ?? (provider ? 'Longivity Lab' : 'Alex Morgan')}</b><small>{provider ? 'Service provider' : 'BIOS member'}</small></span>
          <ChevronsUpDown size={16} />
        </button>
      </div>
    </aside>
    {menu && <div className="menu-scrim" aria-hidden="true" onClick={closeNavigation} />}
    <div className={`workspace ${route === 'overview' && !provider ? 'workspace-overview' : ''}`}>
      <main id="main-content" className="main">{content}</main>
      {data && !demo && canRunDemoDeal(email) && <DemoDeal email={email} data={data} run={run} />}
    </div>
    <nav className="mobile-nav" aria-label="Mobile navigation">
      {linkList(dockNav)}
      <button ref={moreButton} className={`nav-link ${moreActive ? 'active' : ''}`} type="button" aria-expanded={menu} aria-controls="workspace-navigation"
        onClick={() => setMenu(true)}><Menu size={19} /><span>More</span></button>
    </nav>
    {modal === 'workspace' && <Modal title="Switch workspace" description={demo ? 'Choose a seeded demo profile. Each member has a separate health vault on this device.' : 'Manage your authenticated BIOS session.'} onClose={() => setModal(null)}>
      {change ? <div className="choice-list">
        {demoProfiles.map(item =>
          <button key={item.id} className="choice" disabled={busy} onClick={() => { change(item.id); setModal(null); }}><ArrowDownUp size={17} /><span>{item.name}<small>{item.role === 'provider' ? 'Provider' : 'Member'}</small></span><ChevronRight size={16} /></button>)}
      </div> : signOutLab ? <button className="button secondary" onClick={() => void signOutLab()}>Sign out</button>
        : <SignOutButton><button className="button secondary">Sign out</button></SignOutButton>}
    </Modal>}
    {modal === 'notifications' && <Modal title="Notifications" description="Updates from your coordination workspace." onClose={() => setModal(null)}>
      {updates ? <Link className="choice" onClick={() => setModal(null)} href={provider ? '/provider/negotiations' : '/agreements'}><Bell size={16} />{updates} {provider ? 'quote requests' : 'deliveries to review'}<ChevronRight size={16} /></Link> : <p className="muted">You’re all caught up.</p>}
    </Modal>}
    {modal === 'privacy' && <Modal title="Privacy controls" description="Biomarkers, lab imports and agent history are stored in this browser’s IndexedDB. Browser storage is unencrypted." onClose={() => setModal(null)}>
      <p className="muted">Campaigns share approved service requests. External agent summaries require your approval.</p>
      {!provider && <Link className="button secondary" href="/health" onClick={() => setModal(null)}><CircleHelp size={16} /> Manage local data</Link>}
    </Modal>}
    {network && <AgentRunner key={network.account} data={network.data} run={run} provider={provider} account={network.account} />}
    <Toast />
  </div>;
}
