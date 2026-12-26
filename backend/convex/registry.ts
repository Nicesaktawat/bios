'use node';

import { action } from './_generated/server';
import { makeFunctionReference } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import { registryProof } from '../src/lib/registry-model';
import { registryConfiguration, registryPayload, verifyRegistry } from '../src/lib/registry';
import { current } from './client';

export const confirm = action({
  args: { proof: v.any(), labSession: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const configuration = registryConfiguration();
    const proof = registryProof.safeParse(args.proof);
    if (!configuration || !proof.success) throw new ConvexError('Testnet registry unavailable.');
    const data = await ctx.runQuery(current, args.labSession ? { labSession: args.labSession } : {});
    if (!data?.network) throw new ConvexError('Network unavailable.');
    try {
      const payload = registryPayload(proof.data, data.network, configuration);
      const receipt = await verifyRegistry(payload, proof.data);
      await ctx.runMutation(makeFunctionReference<'mutation'>('coordination:recordRegistry'), {
        owner: data.account.id, target: { kind: proof.data.kind, id: proof.data.id }, receipt,
      });
    } catch (error) {
      throw new ConvexError(error instanceof Error ? error.message : 'Registry verification failed.');
    }
  },
});
