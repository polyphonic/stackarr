import { PageBody, Toolbar } from '../../components/AppFrame';
import { InstanceDashboard } from '../../components/InstanceDashboard';
import { requireDashboardAuth } from '../../lib/serverAuth';

export const dynamic = 'force-dynamic';

export default async function InstancesPage() {
  await requireDashboardAuth('/instances');
  return (
    <>
      <Toolbar title="Draft Instances" description="Plan named app records without changing your running stack" />
      <PageBody>
        <InstanceDashboard />
      </PageBody>
    </>
  );
}
