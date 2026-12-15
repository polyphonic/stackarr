import { listServiceFavoritesAction, readEnv, readSettings, servicesFromEnv } from '@stackarr/core';
import { databaseExists, withDashboardSettings } from '@stackarr/core/database';
import { cache } from 'react';

// React scopes this to the current server render. Never send the environment to a client component.
export const dashboardContext = cache(() =>
  withDashboardSettings(() => {
    const env = readEnv();
    const settings = readSettings();
    const services = servicesFromEnv(env, settings);
    const favorites = listServiceFavoritesAction(services, settings.ui.serviceFavorites);
    return { env, settings, services, favorites, configured: databaseExists() };
  })
);
