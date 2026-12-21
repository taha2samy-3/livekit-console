import dagre from '@dagrejs/dagre';
import type { Edge, Node } from '@xyflow/react';
import type { FlowDefinition, FlowValidationIssue, NodeRuntimeState } from '@lkc/shared';

export type FlowCanvasNodeData = {
  id: string;
  nodeType: string;
  label: string;
  hasError: boolean;
  runtimeState?: NodeRuntimeState;
};

const NODE_W = 220;
const NODE_H = 74;

/**
 * Deterministic Top-to-Bottom (`TB`) layout via @dagrejs/dagre (ADR-018).
 * Vertical flow keeps Arabic RTL and English LTR arrow direction identical and legible.
 */
export function layoutFlowTB(
  def: FlowDefinition,
  issues: FlowValidationIssue[],
  nodeStates?: Record<string, NodeRuntimeState>,
): { nodes: Node<FlowCanvasNodeData>[]; edges: Edge[] } {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: 'TB', nodesep: 48, ranksep: 64, marginx: 24, marginy: 24 });

  const errorIds = new Set(issues.map((i) => i.nodeId).filter((x): x is string => !!x));
  const known = new Set(def.nodes.map((n) => n.id));

  for (const n of def.nodes) {
    g.setNode(n.id, { width: NODE_W, height: NODE_H });
  }
  for (const e of def.edges) {
    if (known.has(e.source) && known.has(e.target)) {
      g.setEdge(e.source, e.target);
    }
  }
  dagre.layout(g);

  const nodes: Node<FlowCanvasNodeData>[] = def.nodes.map((n) => {
    const pos = g.node(n.id) as { x: number; y: number } | undefined;
    const rt = nodeStates?.[n.id];
    return {
      id: n.id,
      type: 'flowNode',
      position: {
        x: (pos?.x ?? NODE_W / 2) - NODE_W / 2,
        y: (pos?.y ?? NODE_H / 2) - NODE_H / 2,
      },
      data: {
        id: n.id,
        nodeType: n.type,
        label: n.label,
        hasError: errorIds.has(n.id),
        ...(rt ? { runtimeState: rt } : {}),
      },
    };
  });

  const edges: Edge[] = def.edges
    .filter((e) => known.has(e.source) && known.has(e.target))
    .map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.label ? { label: e.label } : {}),
      animated: nodeStates?.[e.source] === 'active' || nodeStates?.[e.target] === 'resumed',
    }));

  return { nodes, edges };
}
