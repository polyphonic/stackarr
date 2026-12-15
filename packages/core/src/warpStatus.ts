import type { StackarrEnv } from './env';

/** Dashboard-safe retained-device configuration summary; never inspect or return the host file. */
export function warpConfigurationStatus(env: StackarrEnv) {
  return {
    enabled: env.ENABLE_WARP === 'true' ? true : env.ENABLE_WARP === 'false' ? false : null,
    privateMdmFileConfigured: Boolean(env.WARP_MDM_FILE?.trim()),
    retainedDeviceState: 'operator-managed' as const,
    routedClients: false as const
  };
}

/** These inputs are host-side only, never accepted from the generic dashboard config editor. */
export function isHostManagedWarpKey(key: string) {
  return key === 'ENABLE_WARP' || key.startsWith('WARP_');
}

export function omitHostManagedWarpConfig(env: StackarrEnv): StackarrEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !isHostManagedWarpKey(key))) as StackarrEnv;
}
