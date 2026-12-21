import { z } from 'zod';

export const seriesQuerySchema = z.object({
  range: z.enum(['1h', '24h', '7d', '30d']).default('24h'),
});
export type SeriesRange = z.infer<typeof seriesQuerySchema>['range'];

export type OverviewMetrics24h = {
  connectionsTotal: number;
  connectionsAborted: number;
  /** 0..100 percentage, rounded to 1 decimal place. */
  abortRate: number;
  connectionMinutes: number;
  medianDurationSec: number | null;
  p95DurationSec: number | null;
  egressSucceeded: number;
  egressFailed: number;
  sipCallsTotal: number;
  sipCallsFailed: number;
  participantMix: Record<'standard' | 'agent' | 'sip' | 'ingress' | 'egress', number>;
  disconnectReasons: Array<{ reason: string; count: number }>;
};

export type OverviewDto = {
  kpis: {
    liveRooms: number;
    participants: number;
    recording: number;
    /** Live rooms that currently have a SIP participant / an agent (from room history flags). */
    roomsWithSip: number;
    roomsWithAgent: number;
  };
  health: {
    livekit: 'ok' | 'down';
    /** Cluster-wide, platform admins only; null otherwise, or when Prometheus is not configured/unreachable. */
    nodes: number | null;
    lastWebhookAt: string | null;
  };
  recent: Array<{
    at: string;
    event: string;
    room: string | null;
    identity: string | null;
  }>;
  /** Project-scoped 24h Tier A analytics computed from Postgres history tables (no Prometheus). */
  metrics24h?: OverviewMetrics24h;
};

export type SeriesDto = { range: SeriesRange; points: Array<{ at: string; participants: number }> };
