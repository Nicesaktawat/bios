import { Bios } from '@/components/bios';
import { notFound } from 'next/navigation';

const routes = ['overview', 'health', 'agent', 'campaigns', 'collective', 'marketplace', 'wallet', 'agreements', 'provider/dashboard', 'provider/services', 'provider/negotiations', 'provider/fulfillment', 'provider/agreements', 'provider/disputes', 'disputes'];
export default async function Page({ params }: { params: Promise<{ section?: string[] }> }) {
  const route = (await params).section?.join('/') ?? 'overview';
  if (!routes.includes(route) && !/^ticket\/[0-9a-f-]{37,48}$/i.test(route)) notFound();
  return <Bios route={route} />;
}
