import type { Meta, StoryObj } from '@storybook/react-vite';
import { StatusBadge } from './StatusBadge';

const meta = { component: StatusBadge, args: { children: 'Healthy' } } satisfies Meta<
  typeof StatusBadge
>;
export default meta;
type S = StoryObj<typeof meta>;

export const Live: S = { args: { status: 'live', children: 'Live' } };
export const Recording: S = { args: { status: 'recording', children: 'Recording' } };
export const Ok: S = { args: { status: 'ok' } };
export const Warn: S = { args: { status: 'warn', children: 'Migrations pending' } };
export const Error: S = { args: { status: 'error', children: 'Database down' } };
export const Info: S = { args: { status: 'info', children: 'Simulcast' } };
export const Stale: S = { args: { status: 'stale', children: 'Not running' } };
