/**
 * Named Prometheus queries (R13: no free PromQL from the UI). Metric names were read from a real
 * LiveKit `/metrics` (R9), not guessed. All of them are cluster-wide: LiveKit labels metrics by
 * node, never by room, so nothing here may be shown as a per-project number (IMP-016).
 */
export const NAMED_QUERIES = {
  /** Nodes currently reporting. */
  nodes: 'count(livekit_room_total)',
  /** Packets dropped per second across the cluster, 5 minute average. */
  packetsDropped: 'sum(rate(livekit_node_packet_total{type="dropped"}[5m]))',
} as const;
export type NamedQuery = keyof typeof NAMED_QUERIES;
