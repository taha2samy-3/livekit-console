import { describe, expect, it } from 'vitest';
import { flowDefinitionSchema, validateFlowDefinition } from '@lkc/shared';
import { layoutFlowTB } from './layout';

describe('layoutFlowTB', () => {
  it('assigns monotonic top-to-bottom coordinates and attaches runtime state', () => {
    const def = flowDefinitionSchema.parse({
      nodes: [
        { id: 'start', type: 'start', label: 'Start' },
        { id: 'say', type: 'say', label: 'Greet' },
        { id: 'end', type: 'end', label: 'Done' },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'say' },
        { id: 'e2', source: 'say', target: 'end' },
      ],
    });
    const issues = validateFlowDefinition(def);
    const { nodes, edges } = layoutFlowTB(def, issues, {
      start: 'done',
      say: 'resumed',
      end: 'pending',
    });
    const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
    expect(byId['start']!.position.y).toBeLessThan(byId['say']!.position.y);
    expect(byId['say']!.position.y).toBeLessThan(byId['end']!.position.y);
    expect(byId['say']!.data.runtimeState).toBe('resumed');
    expect(edges).toHaveLength(2);
    expect(edges[0]!.animated).toBe(true);
  });
});
