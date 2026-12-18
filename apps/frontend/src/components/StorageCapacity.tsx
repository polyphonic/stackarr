'use client';

import type { DiskUsage } from '@stackarr/core';
import { useEffect, useState } from 'react';
import { StorageVolumes } from './StorageVolumes';

export function StorageCapacity({ initialDisks, browserAuth }: { initialDisks: DiskUsage[]; browserAuth: boolean }) {
  const [disks, setDisks] = useState(initialDisks);
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (refreshing) return;
    const controller = new AbortController();
    let polling = false;
    const interval = window.setInterval(async () => {
      if (polling || document.visibilityState === 'hidden') return;
      polling = true;
      try {
        const response = await fetch('/api/v1/storage/capacity', { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) return;
        const { disks } = await response.json();
        if (!controller.signal.aborted && Array.isArray(disks)) setDisks(disks);
      } catch {
        // Retain the most recent displayed snapshot until a request succeeds.
      } finally {
        polling = false;
      }
    }, 10_000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, [refreshing]);

  async function refresh() {
    setRefreshing(true);
    setMessage('');
    try {
      const response = await fetch('/api/v1/storage/capacity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const result = await response.json();
      if (Array.isArray(result.disks)) setDisks(result.disks);
      setMessage(response.ok ? 'Capacity cache refreshed.' : result.message || 'Could not refresh capacity.');
    } catch {
      setMessage('Could not refresh capacity.');
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <>
      <p>Capacity is cached. Refreshing asks the host to measure storage and may wake sleeping drives.</p>
      {browserAuth ? (
        <button type="button" onClick={refresh} disabled={refreshing}>
          {refreshing ? 'Refreshing…' : 'Refresh capacity'}
        </button>
      ) : (
        <p>Enable dashboard sign-in to refresh capacity here.</p>
      )}
      <p role="status">{message}</p>
      <StorageVolumes disks={disks} />
    </>
  );
}
