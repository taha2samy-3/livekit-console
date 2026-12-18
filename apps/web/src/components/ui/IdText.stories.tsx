import type { Meta, StoryObj } from '@storybook/react-vite';
import { IdText } from './IdText';

const meta = {
  component: IdText,
  args: { label: 'Identity', value: '0193f001-0000-7000-8000-000000000002' },
} satisfies Meta<typeof IdText>;
export default meta;
type S = StoryObj<typeof meta>;

export const Truncated: S = {};
export const Short: S = { args: { value: 'alice' } };
