import { useEffect } from 'react';
import type { Decorator, Preview } from '@storybook/react-vite';
import { Tooltip } from 'radix-ui';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '../src/styles/app.css';
import { setLang, type Lang } from '../src/i18n';
import { Toaster } from '../src/components/ui/Toaster';

/** doc/07: every component is shown in the three themes and both directions (System = light/dark). */
const withApp: Decorator = (Story, ctx) => {
  const theme = String(ctx.globals['theme']);
  const lang = ctx.globals['lang'] as Lang;
  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
    setLang(lang);
  }, [theme, lang]);
  return (
    <Tooltip.Provider>
      <Toaster>
        <div className="min-h-24 bg-bg p-4 text-text">
          <Story />
        </div>
      </Toaster>
    </Tooltip.Provider>
  );
};

const preview: Preview = {
  decorators: [withApp],
  initialGlobals: { theme: 'light', lang: 'en' },
  globalTypes: {
    theme: {
      description: 'Theme',
      toolbar: {
        icon: 'paintbrush',
        items: [
          { value: 'light', title: 'Light' },
          { value: 'dark', title: 'Dark' },
          { value: 'contrast', title: 'High contrast' },
        ],
        dynamicTitle: true,
      },
    },
    lang: {
      description: 'Language (sets direction)',
      toolbar: {
        icon: 'globe',
        items: [
          { value: 'en', title: 'English (LTR)' },
          { value: 'ar', title: 'العربية (RTL)' },
        ],
        dynamicTitle: true,
      },
    },
  },
  parameters: {
    layout: 'fullscreen',
    // A violation fails the story in the test runner and shows in the panel.
    a11y: { test: 'error' },
  },
};
export default preview;
