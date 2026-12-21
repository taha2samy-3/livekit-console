import { z } from 'zod';

/**
 * AI Flow Builder schemas, validator, and crash-recovery resolver (doc/15, ADR-009, ADR-018).
 * One JSON definition powers both the keyboard-editable List/Tree view and the @xyflow/react canvas.
 */

export const FLOW_NODE_TYPES = [
  'start',
  'pipeline',
  'instructions',
  'say',
  'collect',
  'branch',
  'intent_router',
  'http_tool',
  'mcp_tool',
  'handoff',
  'sip_transfer',
  'escalate',
  'end',
] as const;
export type FlowNodeType = (typeof FLOW_NODE_TYPES)[number];

export const FLOW_ENVIRONMENTS = ['staging', 'production'] as const;
export type FlowEnvironment = (typeof FLOW_ENVIRONMENTS)[number];

export const FLOW_RUN_STATUSES = [
  'running',
  'waiting_input',
  'resuming',
  'completed',
  'failed',
] as const;
export type FlowRunStatus = (typeof FLOW_RUN_STATUSES)[number];

export const FLOW_CHECKPOINT_EVENTS = [
  'node_entered',
  'node_completed',
  'tool_completed',
  'node_failed',
  'resumed',
] as const;
export type FlowCheckpointEvent = (typeof FLOW_CHECKPOINT_EVENTS)[number];

export type NodeRuntimeState = 'pending' | 'active' | 'done' | 'failed' | 'resumed';

export const flowSlugSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/, '3–50 lowercase chars, digits, and dashes');

export const flowNodeSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Node id: letters, digits, _ or -'),
  type: z.enum(FLOW_NODE_TYPES),
  label: z.string().trim().min(1).max(120),
  /** Free-form per-node config (variable name, prompt text, tool secret ref, etc.). */
  config: z.record(z.string().max(64), z.unknown()).default({}),
});
export type FlowNode = z.infer<typeof flowNodeSchema>;

export const flowEdgeSchema = z.object({
  id: z.string().trim().min(1).max(128),
  source: z.string().trim().min(1).max(64),
  target: z.string().trim().min(1).max(64),
  label: z.string().trim().max(80).optional(),
});
export type FlowEdge = z.infer<typeof flowEdgeSchema>;

export const flowDefinitionSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  nodes: z.array(flowNodeSchema).min(1).max(200),
  edges: z.array(flowEdgeSchema).max(400).default([]),
});
export type FlowDefinition = z.infer<typeof flowDefinitionSchema>;
export type FlowDefinitionInput = z.input<typeof flowDefinitionSchema>;

export type FlowValidationIssue = {
  code:
    | 'duplicate_node_id'
    | 'missing_start'
    | 'multiple_starts'
    | 'broken_edge'
    | 'unreachable_node'
    | 'undeclared_variable'
    | 'missing_idempotency_key';
  nodeId?: string;
  edgeId?: string;
  message: string;
};

const VAR_PATTERN = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;

function extractVars(value: unknown, out: Set<string>) {
  if (typeof value === 'string') {
    for (const m of value.matchAll(VAR_PATTERN)) {
      if (m[1]) out.add(m[1]);
    }
  } else if (Array.isArray(value)) {
    for (const v of value) extractVars(v, out);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) extractVars(v, out);
  }
}

/**
 * Validates a flow before publishing (doc/15 §3.3 + ADR-018 crash-safety check).
 * Pure function shared by server publish gate and web editor inline warnings.
 */
export function validateFlowDefinition(def: FlowDefinition): FlowValidationIssue[] {
  const issues: FlowValidationIssue[] = [];
  const nodeMap = new Map<string, FlowNode>();

  for (const n of def.nodes) {
    if (nodeMap.has(n.id)) {
      issues.push({
        code: 'duplicate_node_id',
        nodeId: n.id,
        message: `Duplicate node id "${n.id}"`,
      });
    } else {
      nodeMap.set(n.id, n);
    }
  }

  const starts = def.nodes.filter((n) => n.type === 'start');
  if (starts.length === 0) {
    issues.push({ code: 'missing_start', message: 'Flow must have a start node' });
  } else if (starts.length > 1) {
    for (const s of starts.slice(1)) {
      issues.push({
        code: 'multiple_starts',
        nodeId: s.id,
        message: `Multiple start nodes found ("${s.id}")`,
      });
    }
  }

  const adj = new Map<string, string[]>();
  for (const e of def.edges) {
    if (!nodeMap.has(e.source) || !nodeMap.has(e.target)) {
      issues.push({
        code: 'broken_edge',
        edgeId: e.id,
        message: `Edge "${e.id}" references a missing node (${e.source} -> ${e.target})`,
      });
      continue;
    }
    const list = adj.get(e.source) ?? [];
    list.push(e.target);
    adj.set(e.source, list);
  }

  // BFS reachability from start node
  if (starts[0]) {
    const seen = new Set<string>([starts[0].id]);
    const queue = [starts[0].id];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const nxt of adj.get(cur) ?? []) {
        if (!seen.has(nxt)) {
          seen.add(nxt);
          queue.push(nxt);
        }
      }
    }
    for (const n of def.nodes) {
      if (!seen.has(n.id)) {
        issues.push({
          code: 'unreachable_node',
          nodeId: n.id,
          message: `Node "${n.id}" is unreachable from start`,
        });
      }
    }
  }

  // Variable declaration & reference check
  const declared = new Set<string>(['room', 'identity', 'caller']);
  for (const n of def.nodes) {
    if (n.type === 'start' && Array.isArray(n.config.inputs)) {
      for (const v of n.config.inputs) {
        if (typeof v === 'string' && v.trim()) declared.add(v.trim());
      }
    }
    if (n.type === 'collect' && typeof n.config.variable === 'string' && n.config.variable.trim()) {
      declared.add(n.config.variable.trim());
    }
  }
  for (const n of def.nodes) {
    const refs = new Set<string>();
    extractVars(n.config, refs);
    for (const ref of refs) {
      if (!declared.has(ref)) {
        issues.push({
          code: 'undeclared_variable',
          nodeId: n.id,
          message: `Node "${n.id}" references undeclared variable "{{${ref}}}"`,
        });
      }
    }
    // Crash recovery requirement: side-effecting tool nodes must declare an idempotency key.
    if (n.type === 'http_tool' || n.type === 'mcp_tool') {
      const key = n.config.idempotencyKey;
      if (typeof key !== 'string' || !key.trim()) {
        issues.push({
          code: 'missing_idempotency_key',
          nodeId: n.id,
          message: `Tool node "${n.id}" must specify config.idempotencyKey for safe crash resume`,
        });
      }
    }
  }

  return issues;
}

// ───────────── API DTOs & Checkpoint Recovery ─────────────

export const createFlowSchema = z.object({
  slug: flowSlugSchema,
  name: z.string().trim().min(1).max(120),
  definition: flowDefinitionSchema.optional(),
});
export type CreateFlowInput = z.input<typeof createFlowSchema>;

export const saveFlowDraftSchema = z.object({
  definition: flowDefinitionSchema,
});

export const publishFlowSchema = z.object({
  version: z.number().int().min(1),
  environment: z.enum(FLOW_ENVIRONMENTS),
});

export const startFlowRunSchema = z.object({
  roomSid: z.string().trim().min(1).max(128).optional(),
  roomName: z.string().trim().min(1).max(128).optional(),
  participantIdentity: z.string().trim().min(1).max(256).optional(),
  environment: z.enum(FLOW_ENVIRONMENTS).default('production'),
  workerId: z.string().trim().min(1).max(128).default('worker-default'),
  initialState: z.record(z.string(), z.unknown()).default({}),
});

export const recordCheckpointSchema = z.object({
  /** Monotonic optimistic-lock sequence expected from the current run row. */
  expectedSeq: z.number().int().min(0),
  workerId: z.string().trim().min(1).max(128),
  event: z.enum(FLOW_CHECKPOINT_EVENTS),
  nodeId: z.string().trim().min(1).max(64),
  nextNodeId: z.string().trim().min(1).max(64).nullable().optional(),
  status: z.enum(FLOW_RUN_STATUSES).optional(),
  /** Merged into `state_json` (e.g. newly collected slot values). */
  statePatch: z.record(z.string(), z.unknown()).optional(),
  /** When `event === 'tool_completed'`, records idempotency key so restarts skip re-running it. */
  toolResult: z
    .object({
      idempotencyKey: z.string().trim().min(1).max(256),
      resultSummary: z.unknown().optional(),
    })
    .optional(),
  error: z.string().max(1024).optional(),
  leaseSeconds: z.number().int().min(10).max(300).default(60),
});
export type RecordCheckpointInput = z.infer<typeof recordCheckpointSchema>;

export const resumeFlowRunSchema = z.object({
  workerId: z.string().trim().min(1).max(128),
  leaseSeconds: z.number().int().min(10).max(300).default(60),
  /** Force reclaim even if lease has not expired yet (operator override). */
  force: z.boolean().default(false),
});

export type FlowSummaryDto = {
  id: string;
  slug: string;
  name: string;
  latestVersion: number;
  stagingVersion: number | null;
  productionVersion: number | null;
  updatedAt: string;
};

export type FlowVersionDto = {
  version: number;
  status: 'draft' | 'published';
  definition: FlowDefinition;
  createdBy: string | null;
  publishedBy: string | null;
  createdAt: string;
};

export type CompletedToolRecord = {
  idempotencyKey: string;
  nodeId: string;
  resultSummary?: unknown;
  at: string;
};

export type FlowRunDto = {
  id: string;
  flowId: string;
  flowVersion: number;
  roomSid: string | null;
  roomName: string | null;
  participantIdentity: string | null;
  status: FlowRunStatus;
  currentNodeId: string | null;
  seq: number;
  attempt: number;
  stateJson: Record<string, unknown>;
  completedTools: Record<string, CompletedToolRecord>;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  lastError: string | null;
  startedAt: string;
  updatedAt: string;
  endedAt: string | null;
};

export type FlowCheckpointDto = {
  id: string;
  runId: string;
  seq: number;
  event: FlowCheckpointEvent;
  nodeId: string;
  detail: Record<string, unknown>;
  createdAt: string;
};

export type ResumePlan = {
  nextNodeId: string | null;
  variables: Record<string, unknown>;
  skipToolNodeIds: string[];
  nodeStates: Record<string, NodeRuntimeState>;
  attempt: number;
  pinnedVersion: number;
};

/**
 * Pure crash-recovery resolver (ADR-018): given a flow definition, the run row, and its
 * append-only checkpoints, computes the exact node to resume from, restored variables,
 * completed tool nodes that MUST be skipped, and per-node runtime states for the diagram UI.
 */
export function resolveResumeState(
  def: FlowDefinition,
  run: Pick<
    FlowRunDto,
    'flowVersion' | 'status' | 'currentNodeId' | 'stateJson' | 'completedTools' | 'attempt'
  >,
  checkpoints: Array<Pick<FlowCheckpointDto, 'seq' | 'event' | 'nodeId'>>,
): ResumePlan {
  const startNode = def.nodes.find((n) => n.type === 'start')?.id ?? null;
  const nodeStates: Record<string, NodeRuntimeState> = {};
  for (const n of def.nodes) nodeStates[n.id] = 'pending';

  const sorted = [...checkpoints].sort((a, b) => a.seq - b.seq);
  for (const cp of sorted) {
    if (!(cp.nodeId in nodeStates)) continue;
    if (cp.event === 'node_entered') nodeStates[cp.nodeId] = 'active';
    else if (cp.event === 'node_completed' || cp.event === 'tool_completed')
      nodeStates[cp.nodeId] = 'done';
    else if (cp.event === 'node_failed') nodeStates[cp.nodeId] = 'failed';
    else if (cp.event === 'resumed') nodeStates[cp.nodeId] = 'resumed';
  }

  const nextNodeId = run.status === 'completed' ? null : (run.currentNodeId ?? startNode);
  if (nextNodeId && nextNodeId in nodeStates && nodeStates[nextNodeId] === 'pending') {
    nodeStates[nextNodeId] = run.status === 'resuming' ? 'resumed' : 'active';
  }

  const skipToolNodeIds = Object.values(run.completedTools).map((t) => t.nodeId);

  return {
    nextNodeId,
    variables: { ...run.stateJson },
    skipToolNodeIds: [...new Set(skipToolNodeIds)],
    nodeStates,
    attempt: run.attempt,
    pinnedVersion: run.flowVersion,
  };
}
