import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { FlowDefinition, FlowValidationIssue, NodeRuntimeState } from '@lkc/shared';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { layoutFlowTB, type FlowCanvasNodeData } from './layout';

const RUNTIME_BADGE: Record<NodeRuntimeState, 'info' | 'live' | 'ok' | 'error' | 'warn'> = {
  pending: 'info',
  active: 'live',
  done: 'ok',
  failed: 'error',
  resumed: 'warn',
};

function FlowNodeCard({ data }: NodeProps & { data: FlowCanvasNodeData }) {
  const { t } = useTranslation();
  return (
    <div
      dir="auto"
      className={`min-w-52 max-w-56 rounded-[var(--radius-card)] border bg-surface-1 px-3 py-2 text-text shadow-sm ${
        data.hasError
          ? 'border-error'
          : data.runtimeState === 'failed'
            ? 'border-error'
            : data.runtimeState === 'resumed'
              ? 'border-warn'
              : data.runtimeState === 'done'
                ? 'border-ok'
                : data.runtimeState === 'active'
                  ? 'border-accent'
                  : 'border-border-strong'
      }`}
    >
      <Handle type="target" position={Position.Top} className="!bg-accent" />
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-mono text-[11px] text-muted" dir="ltr">
          {data.nodeType}
        </span>
        {data.runtimeState && data.runtimeState !== 'pending' ? (
          <StatusBadge status={RUNTIME_BADGE[data.runtimeState]}>
            {t(`flows.runState.${data.runtimeState}`)}
          </StatusBadge>
        ) : data.hasError ? (
          <StatusBadge status="error">{t('flows.issueBadge')}</StatusBadge>
        ) : null}
      </div>
      <p className="mt-1 truncate font-medium text-text">{data.label}</p>
      <p className="truncate font-mono text-[11px] text-muted" dir="ltr">
        {data.id}
      </p>
      <Handle type="source" position={Position.Bottom} className="!bg-accent" />
    </div>
  );
}

const NODE_TYPES = { flowNode: FlowNodeCard };

/**
 * Lazy-loaded React Flow Top-to-Bottom diagram canvas (ADR-018).
 * Theme variables (--xy-*) are overridden in app.css to map strictly to semantic design tokens (R7).
 */
export function FlowCanvas({
  definition,
  issues,
  nodeStates,
  onSelectNode,
}: {
  definition: FlowDefinition;
  issues: FlowValidationIssue[];
  nodeStates?: Record<string, NodeRuntimeState>;
  onSelectNode?: (id: string) => void;
}) {
  const { t } = useTranslation();
  const { nodes, edges } = useMemo(
    () => layoutFlowTB(definition, issues, nodeStates),
    [definition, issues, nodeStates],
  );

  return (
    <div
      dir="ltr"
      role="region"
      aria-label={t('flows.canvasLabel')}
      className="lkc-flow h-[32rem] w-full overflow-hidden rounded-[var(--radius-card)] border border-border bg-surface-2"
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        fitView
        fitViewOptions={{ padding: 0.2 }}
        nodesDraggable={false}
        onNodeClick={(_ev, node) => onSelectNode?.(node.id)}
      >
        <Background gap={24} size={1} />
        <Controls showInteractive={false} />
        <MiniMap pannable zoomable />
      </ReactFlow>
    </div>
  );
}
