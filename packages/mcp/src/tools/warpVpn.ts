import { statSync } from 'node:fs';

// WARP is host-managed, not an editable Stackarr runtime setting. Inspect
// only the two explicit inputs visible to this MCP process. Never read the
// private MDM content, return its path, or infer enrollment from its presence.
export function getWarpVpnSetupStatus() {
  const enableFlag = process.env.ENABLE_WARP?.trim().toLowerCase();
  const mdmPath = process.env.WARP_MDM_FILE?.trim();
  let mdmFilePresent: boolean | null = null;
  if (mdmPath) {
    try {
      mdmFilePresent = statSync(mdmPath).isFile();
    } catch {
      mdmFilePresent = false;
    }
  }
  return {
    feature: 'retained-warp-vpn',
    configuration: {
      enabled: enableFlag === 'true' ? true : enableFlag === 'false' ? false : null,
      mdmFileConfigured: Boolean(mdmPath),
      mdmFilePresent,
      source: 'mcp-process-environment',
      scope:
        'Only host settings passed to this MCP process; unavailable values are not evidence of disabled host setup.'
    },
    enrollment: 'unknown',
    connection: 'unknown',
    p2pProtection: 'not-provided',
    capabilities: {
      retainedEnrollment: true,
      newMeshNodeOnboarding: false,
      protectedApps: false
    },
    note: 'Configuration and MDM file presence do not prove enrollment or connectivity. Check the WARP client separately; no connection or peer-to-peer protection is asserted.'
  };
}
