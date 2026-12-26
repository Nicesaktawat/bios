import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';

const partyTable = () => defineTable({ key: v.string(), memberId: v.string(), providerId: v.string(), body: v.any() })
  .index('by_key', ['key']).index('by_member', ['memberId']).index('by_provider', ['providerId']);
const providerTable = () => defineTable({ key: v.string(), providerId: v.string(), body: v.any() })
  .index('by_key', ['key']).index('by_provider', ['providerId']);

export default defineSchema({
  users: defineTable({
    key: v.string(), name: v.string(), role: v.union(v.literal('member'), v.literal('provider')),
    opening: v.number(), connected: v.boolean(), email: v.optional(v.string()),
  }).index('by_key', ['key']),
  demoRuns: defineTable({
    key: v.string(), startedBy: v.string(), startedAt: v.number(),
    status: v.union(v.literal('running'), v.literal('done')),
    region: v.optional(v.string()), window: v.optional(v.string()), clinic: v.optional(v.string()),
  }).index('by_key', ['key']),
  labSessions: defineTable({
    token: v.string(), username: v.string(), expires: v.number(),
  }).index('by_token', ['token']),
  providers: providerTable(),
  services: providerTable(),
  pricingRules: providerTable(),
  negotiationSessions: partyTable(),
  negotiationMessages: partyTable(),
  bookings: partyTable(),
  agreements: partyTable(),
  milestones: partyTable(),
  fulfillmentReferences: partyTable(),
  transactionReferences: defineTable({ key: v.string(), memberId: v.string(), body: v.any() })
    .index('by_key', ['key']).index('by_member', ['memberId']),
  disputes: partyTable(),
  agents: defineTable({ key: v.string(), owner: v.string(), body: v.any() }).index('by_key', ['key']).index('by_owner', ['owner']),
  campaigns: defineTable({ key: v.string(), body: v.any() }).index('by_key', ['key']),
  demands: defineTable({ key: v.string(), owner: v.string(), body: v.any() }).index('by_key', ['key']).index('by_owner', ['owner']),
  offers: defineTable({ key: v.string(), provider: v.string(), body: v.any() }).index('by_key', ['key']).index('by_provider', ['provider']),
  messages: defineTable({ key: v.string(), campaign: v.string(), body: v.any() }).index('by_key', ['key']).index('by_campaign', ['campaign']),
  networkPolicies: defineTable({ key: v.string(), body: v.any() }).index('by_key', ['key']),
  networkTickets: partyTable(),
  networkRequests: defineTable({ key: v.string(), body: v.any() }).index('by_key', ['key']),
  agentTasks: partyTable(),
  notifications: partyTable(),
});
