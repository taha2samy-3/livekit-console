import { z } from 'zod';

export const seriesQuerySchema = z.object({
  range: z.enum(['1h', '24h', '7d', '30d']).default('24h'),
});
export type SeriesRange = z.infer<typeof seriesQuerySchema>['range'];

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
};

export type SeriesDto = { range: SeriesRange; points: Array<{ at: string; participants: number }> };
