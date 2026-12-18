import { useTranslation } from 'react-i18next';
import { Link } from '@tanstack/react-router';
import { LogIn, ShieldOff, SearchX } from 'lucide-react';
import type { ReactNode } from 'react';
import { loginUrl } from '../../lib/api';
import { IdText } from '../../components/ui/IdText';

function Page({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <main
      id="main"
      className="mx-auto flex min-h-[60vh] max-w-lg flex-col items-center justify-center gap-3 p-6 text-center"
    >
      {icon}
      <h1 className="text-[24px] font-semibold">{title}</h1>
      {children}
    </main>
  );
}

/** doc/06 §2.14: 401 / session expired, with a way back to the same place. */
export function SessionExpired() {
  const { t } = useTranslation();
  return (
    <Page
      icon={<LogIn aria-hidden className="size-10 text-muted" />}
      title={t('system.sessionExpiredTitle')}
    >
      <p className="text-muted">{t('system.sessionExpiredBody')}</p>
      <a
        href={loginUrl()}
        className="inline-flex h-9 items-center rounded-[var(--radius-control)] bg-accent px-4 font-medium text-on-accent hover:bg-accent-hover"
      >
        {t('system.loginAgain')}
      </a>
    </Page>
  );
}

/** 403 / no projects: shows the user's sub so they can send it to an admin. */
export function NoProjects({ sub }: { sub: string }) {
  const { t } = useTranslation();
  return (
    <Page
      icon={<ShieldOff aria-hidden className="size-10 text-muted" />}
      title={t('system.noProjectsTitle')}
    >
      <p className="text-muted">{t('system.noProjectsBody')}</p>
      <IdText value={sub} label="sub" max={48} />
    </Page>
  );
}

export function NotFound() {
  const { t } = useTranslation();
  return (
    <Page
      icon={<SearchX aria-hidden className="size-10 text-muted" />}
      title={t('system.notFoundTitle')}
    >
      <p className="text-muted">{t('system.notFoundBody')}</p>
      <Link to="/" className="text-accent underline underline-offset-4">
        {t('system.goHome')}
      </Link>
    </Page>
  );
}
