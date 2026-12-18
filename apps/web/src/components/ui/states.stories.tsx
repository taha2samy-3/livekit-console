import type { Meta, StoryObj } from '@storybook/react-vite';
import { EmptyState, ErrorState, Skeleton } from './states';

const meta = { title: 'ui/states', component: EmptyState } satisfies Meta<typeof EmptyState>;
export default meta;

export const Empty: StoryObj<typeof meta> = {
  args: { title: 'No rooms yet', body: 'Rooms appear here as soon as someone joins.' },
};
export const Loading: StoryObj<typeof Skeleton> = { render: () => <Skeleton rows={3} /> };
export const Failed: StoryObj<typeof ErrorState> = {
  render: () => <ErrorState error={new Error('Network unreachable')} onRetry={() => undefined} />,
};
