import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from './Button';

const meta = { component: Button, args: { children: 'Save changes' } } satisfies Meta<
  typeof Button
>;
export default meta;
type S = StoryObj<typeof meta>;

export const Primary: S = { args: { variant: 'primary' } };
export const Secondary: S = { args: { variant: 'secondary' } };
export const Ghost: S = { args: { variant: 'ghost' } };
export const Danger: S = { args: { variant: 'danger', children: 'Remove from room' } };
export const Small: S = { args: { size: 'sm' } };
export const Loading: S = { args: { variant: 'primary', loading: true } };
export const Disabled: S = { args: { disabled: true } };
