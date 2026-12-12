import type { HomeMetrics } from '@stackarr/core';
import { useEffect, useState } from 'react';
import { stackarrFetch } from './clientApi';

export function useHomeMetrics() {
  // Undefined is loading. A failed check must not appear as zero running containers.
  const [metrics, setMetrics] = useState<HomeMetrics | null>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void stackarrFetch('/api/v1/system/metrics?view=home', { signal, cache: 'no-store' })
      .then(async (response) => {
        const data = response.ok ? ((await response.json()) as HomeMetrics) : null;
        if (!signal.aborted) setMetrics(data?.serviceCounts && Array.isArray(data.disks) ? data : null);
      })
      .catch(() => {
        if (!signal.aborted) setMetrics(null);
      });
    return () => controller.abort();
  }, []);
  return metrics;
}
