import { getHomelabPerformanceAction } from '@stackarr/core';
import { withDashboardSettings } from '@stackarr/core/database';
import { PageBody, Toolbar } from '../../components/AppFrame';
import { PerformanceOverview } from '../../components/PerformanceOverview';
import { requireDashboardAuth } from '../../lib/serverAuth';

export const dynamic = 'force-dynamic';

export default async function PerformancePage() {
  await requireDashboardAuth('/performance');
  const performance = await withDashboardSettings(getHomelabPerformanceAction);
  return (
    <>
      <Toolbar title="Performance" description="CPU and memory history for your homelab" />
      <PageBody>
        <PerformanceOverview initial={performance} />
      </PageBody>
    </>
  );
}
