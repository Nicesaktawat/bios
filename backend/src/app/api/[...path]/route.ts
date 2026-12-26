import { NextRequest, NextResponse } from 'next/server';
import { applyNetwork, demoEnabled, identity, session, updateNetwork, view } from '@/lib/demo';
import { demoProfiles, type DemoProfile } from '@/lib/seed';
import { networkCommand, requestIdSchema } from '@/lib/network';
import { ConvexHttpClient } from 'convex/browser';
import { current } from '../../../../convex/client';
import { registryProof, registryTarget } from '@/lib/registry-model';
import { registryConfiguration, registryPayload, storeRegistry, verifyRegistry } from '@/lib/registry';
import { signTicket } from '@/lib/ticket';
import { networkReview, reviewInput } from '@/lib/networkAgent';
import type { Snapshot } from '@/lib/model';
import { agentConfigured, agentMessage, cloudAgent } from '@/lib/agent';

export const runtime = 'nodejs';
const cookie = 'bios-session';
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const error = (message: string, status: number) => json({ error: message }, status);
const pathOf = (request: NextRequest) => request.nextUrl.pathname.split('/').at(-1);

function setSession(req: NextRequest, profile: DemoProfile) {
  const token = session(profile, req.cookies.get(cookie)?.value);
  const account = identity(token)!;
  const response = json(view(account));
  response.cookies.set(cookie, token, {
    httpOnly: true, sameSite: 'strict', path: '/', maxAge: 86400,
    secure: process.env.BIOS_PUBLIC_ORIGIN?.startsWith('https://') ?? false,
  });
  return response;
}

async function authorizedView(request: NextRequest, demoAccount: string | null): Promise<Snapshot | null> {
  if (demoAccount) return view(demoAccount);
  const header = request.headers.get('authorization');
  const deployment = process.env.BIOS_CONVEX_URL || process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!header?.startsWith('Bearer ') || !deployment) return null;
  try {
    const convex = new ConvexHttpClient(deployment, { logger: false });
    convex.setAuth(header.slice(7));
    return await convex.query(current, {});
  } catch { return null; }
}

const reviewLimit = new Map<string, number>();
function throttle(account: string) {
  const now = Date.now();
  if ((reviewLimit.get(account) ?? 0) > now) return false;
  if (reviewLimit.size > 512) for (const [id, deadline] of reviewLimit) if (deadline <= now) reviewLimit.delete(id);
  reviewLimit.set(account, now + 1800);
  return true;
}

export async function GET(request: NextRequest) {
  const path = pathOf(request);
  if (path === 'health') return json({ status: 'ok', demo: demoEnabled() });
  if (path === 'agent') return json({ external: agentConfigured() });
  if (path === 'registry-config') return json({ registry: registryConfiguration() });
  if (!demoEnabled()) return error('Demo mode is disabled.', 404);

  const token = request.cookies.get(cookie)?.value;
  const account = identity(token);
  if (!account) return error('Start a demo session first.', 401);
  if (path === 'state') return json(view(account));
  if (path !== 'events') return error('Unknown endpoint.', 404);

  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval>;
  const stream = new ReadableStream({
    start(controller) {
      let prior = '';
      let ticks = 0;
      const update = () => {
        try {
          if (identity(token) !== account) {
            clearInterval(timer);
            controller.close();
            return;
          }
          const next = JSON.stringify(view(account));
          if (prior !== next) controller.enqueue(encoder.encode('data: ' + next + '\n\n'));
          else if (++ticks % 12 === 0) controller.enqueue(encoder.encode(': keepalive\n\n'));
          prior = next;
        } catch {
          clearInterval(timer);
          controller.error(new Error('Connection interrupted.'));
        }
      };
      timer = setInterval(update, 700);
      update();
    },
    cancel() { clearInterval(timer); },
  });
  return new Response(stream, { headers: {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no',
  } });
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get('origin');
  const publicHost = request.headers.get('x-forwarded-host') || request.headers.get('host');
  const isSameOrigin = process.env.BIOS_PUBLIC_ORIGIN
    ? origin === process.env.BIOS_PUBLIC_ORIGIN
    : origin?.split('/')[2] === publicHost;
  if (origin && (!/^https?:\/\//i.test(origin) || !isSameOrigin)) return error('Origin is not allowed.', 403);
  if (!request.headers.get('content-type')?.startsWith('application/json')) return error('JSON required.', 415);
  if (Number(request.headers.get('content-length') ?? 0) > 16000) return error('Request is too large.', 413);
  const raw = await request.text();
  if (raw.length > 16000) return error('Request is too large.', 413);
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return error('Invalid JSON body.', 400); }

  const path = pathOf(request);
  const account = demoEnabled() ? identity(request.cookies.get(cookie)?.value) : null;
  if (['agent', 'network-agent', 'ticket', 'registry-prepare', 'registry-confirm'].includes(path ?? '')) {
    const authenticated = await authorizedView(request, account);
    const network = authenticated?.network;
    if (!authenticated || !network) return error('Sign in to continue.', 401);
    if (path === 'agent') {
      if (authenticated.account.role !== 'member') return error('Member session required.', 403);
      const selected = agentMessage.safeParse(body);
      if (!selected.success) return error('Enter a message or review the vault summary.', 400);
      if (!throttle(authenticated.account.id)) return error('Try again in a moment.', 429);
      try { return json({ answer: await cloudAgent(selected.data) }); }
      catch (failure) { return error(failure instanceof Error ? failure.message : 'OpenAI is unavailable.', 503); }
    }
    if (path === 'network-agent') {
      const selected = reviewInput.safeParse(body);
      if (!selected.success) return error('Review the requested context.', 400);
      if (!throttle(authenticated.account.id)) return error('Try again in a moment.', 429);
      try { return json(await networkReview(network, selected.data)); }
      catch (err) { return error(err instanceof Error ? err.message : 'Agent unavailable.', 409); }
    }
    if (path === 'ticket') {
      const id = (body as { id?: unknown } | null)?.id;
      const ticket = network.tickets.find(item => item.id === id);
      if (!ticket) return error('Booking unavailable.', 404);
      try { return json({ ticket: signTicket(ticket, Boolean(account)) }); }
      catch { return error('Ticket signing is not configured.', 503); }
    }
    const registry = registryConfiguration();
    if (!registry) return error('Testnet registry is not configured.', 503);
    if (path === 'registry-prepare') {
      const target = registryTarget.safeParse(body);
      if (!target.success) return error('Invalid registry record.', 400);
      try { return json(registryPayload(target.data, network, registry)); }
      catch { return error('Registry record unavailable.', 404); }
    }
    const proof = registryProof.safeParse(body);
    if (!account || !proof.success) return error('Registry verification unavailable.', 403);
    try {
      const payload = registryPayload(proof.data, network, registry);
      const receipt = await verifyRegistry(payload, proof.data);
      return json(updateNetwork(account, state => storeRegistry(state, account, proof.data, receipt)));
    } catch (err) {
      return error(err instanceof Error ? err.message : 'Registry verification failed.', 409);
    }
  }
  if (!demoEnabled()) return error('Demo mode is disabled.', 404);
  if (path === 'bootstrap' && account) return json(view(account));
  if (path === 'session' || path === 'bootstrap') {
    const profile = (body as { profile?: unknown } | null)?.profile;
    if (!demoProfiles.some(item => item.id === profile)) return error('Choose a demo profile.', 400);
    return setSession(request, profile as DemoProfile);
  }
  if (!account) return error('Start a demo session first.', 401);
  if (path === 'network') {
    const incoming = body as { command?: unknown; requestId?: unknown } | null;
    const command = networkCommand.safeParse(incoming?.command);
    const id = requestIdSchema.safeParse(incoming?.requestId);
    if (!command.success || !id.success) return error('Check the supplied fields.', 400);
    try { return json(applyNetwork(account, command.data, id.data)); }
    catch (failure) { return error(failure instanceof Error ? failure.message : 'Request rejected.', 409); }
  }
  if (path === 'command') return error('This legacy flow is retired. Open Campaigns.', 410);
  return error('Unknown endpoint.', 404);
}
