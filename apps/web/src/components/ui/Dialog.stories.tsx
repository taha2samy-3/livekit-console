import type { Meta, StoryObj } from '@storybook/react-vite';
import { Dialog, SideSheet } from './Dialog';

const BODY = 'Body text';
const meta = { title: 'ui/Dialog', component: Dialog } satisfies Meta<typeof Dialog>;
export default meta;

export const Modal: StoryObj<typeof Dialog> = {
  render: () => (
    <Dialog open onOpenChange={() => undefined} title="New room" description="Pick a name.">
      <p>{BODY}</p>
    </Dialog>
  ),
};

export const Drawer: StoryObj<typeof SideSheet> = {
  render: () => (
    <SideSheet open onOpenChange={() => undefined} title="Participant">
      <p>{BODY}</p>
    </SideSheet>
  ),
};
