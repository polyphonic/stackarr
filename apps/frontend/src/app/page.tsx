import { readHomeTasks } from '@stackarr/core';
import { PageBody, Toolbar } from '../components/AppFrame';
import { CommandButton } from '../components/CommandButton';
import { DashboardClient } from '../components/DashboardClient';
import { dashboardContext } from '../lib/dashboardContext';
import { requireDashboardAuth } from '../lib/serverAuth';

export const dynamic = 'force-dynamic';

export default async function DashboardPage() {
  await requireDashboardAuth('/');

  const { configured, settings, services, favorites } = await dashboardContext();
  const tasks = await readHomeTasks();
  const apps = services
    .filter((service) => service.mode !== 'disabled' && service.experience === 'app')
    .map(({ name, displayName, category, status, browserUrl, localUrl }) => ({
      name,
      displayName,
      category,
      status,
      browserUrl,
      localUrl
    }));

  return (
    <>
      <Toolbar
        title="Home"
        description="Health, active work, and the apps you use every day"
        actions={!configured ? <CommandButton name="StackConfigure" label="Finish setup" disruptive /> : null}
      />
      <PageBody>
        <DashboardClient
          favoriteNames={favorites.map((favorite) => favorite.name)}
          diskWarningThresholdPercent={settings.ui.diskWarningThresholdPercent}
          configured={configured}
          services={apps}
          missingCount={
            services.filter((service) => service.mode !== 'disabled' && service.status === 'missing').length
          }
          tasks={tasks}
        />
      </PageBody>
    </>
  );
}
