import { describe, expect, it } from 'vitest';
import {
  flowDefinitionSchema,
  resolveResumeState,
  validateFlowDefinition,
  type FlowDefinition,
} from './flows.js';

describe('flow validator (doc/15, ADR-018)', () => {
  it('accepts a valid hybrid flow with declared vars and idempotent tool', () => {
    const def: FlowDefinition = flowDefinitionSchema.parse({
      nodes: [
        { id: 'start', type: 'start', label: 'Start', config: {} },
        {
          id: 'ask_email',
          type: 'collect',
          label: 'Collect email',
          config: { variable: 'email' },
        },
        {
          id: 'lookup',
          type: 'http_tool',
          label: 'Lookup customer',
          config: { idempotencyKey: 'lookup-{{email}}' },
        },
        { id: 'done', type: 'end', label: 'Done', config: {} },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'ask_email' },
        { id: 'e2', source: 'ask_email', target: 'lookup' },
        { id: 'e3', source: 'lookup', target: 'done' },
      ],
    });
    expect(validateFlowDefinition(def)).toEqual([]);
  });

  it('flags missing start, unreachable nodes, undeclared vars, and non-idempotent tools', () => {
    const def: FlowDefinition = flowDefinitionSchema.parse({
      nodes: [
        { id: 'a', type: 'say', label: 'Hello {{ghost}}', config: { text: 'Hi {{ghost}}' } },
        { id: 'tool', type: 'http_tool', label: 'Charge card', config: {} },
      ],
      edges: [],
    });
    const codes = validateFlowDefinition(def).map((i) => i.code);
    expect(codes).toContain('missing_start');
    expect(codes).toContain('undeclared_variable');
    expect(codes).toContain('missing_idempotency_key');
  });
});

describe('crash recovery (resolveResumeState)', () => {
  it('resumes from exact node, keeps collected vars, and skips already-completed tools', () => {
    const def: FlowDefinition = flowDefinitionSchema.parse({
      nodes: [
        { id: 'start', type: 'start', label: 'Start' },
        { id: 'collect_name', type: 'collect', label: 'Name', config: { variable: 'name' } },
        {
          id: 'book',
          type: 'http_tool',
          label: 'Create ticket',
          config: { idempotencyKey: 'ticket-{{name}}' },
        },
        { id: 'confirm', type: 'say', label: 'Confirm', config: { text: 'Booked for {{name}}' } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'collect_name' },
        { id: 'e2', source: 'collect_name', target: 'book' },
        { id: 'e3', source: 'book', target: 'confirm' },
      ],
    });

    const plan = resolveResumeState(
      def,
      {
        flowVersion: 3,
        status: 'resuming',
        currentNodeId: 'confirm',
        attempt: 2,
        stateJson: { name: 'Taha' },
        completedTools: {
          'ticket-Taha': {
            idempotencyKey: 'ticket-Taha',
            nodeId: 'book',
            resultSummary: { ticketId: 'TK-9' },
            at: '2026-12-21T01:00:00.000Z',
          },
        },
      },
      [
        { seq: 1, event: 'node_completed', nodeId: 'start' },
        { seq: 2, event: 'node_completed', nodeId: 'collect_name' },
        { seq: 3, event: 'tool_completed', nodeId: 'book' },
        { seq: 4, event: 'node_failed', nodeId: 'confirm' },
        { seq: 5, event: 'resumed', nodeId: 'confirm' },
      ],
    );

    expect(plan.pinnedVersion).toBe(3);
    expect(plan.nextNodeId).toBe('confirm');
    expect(plan.variables).toEqual({ name: 'Taha' });
    expect(plan.skipToolNodeIds).toEqual(['book']);
    expect(plan.nodeStates).toEqual({
      start: 'done',
      collect_name: 'done',
      book: 'done',
      confirm: 'resumed',
    });
  });
});
