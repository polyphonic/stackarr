'use client';

import { useEffect, useState } from 'react';
import { stackarrFetch } from './clientApi';
import styles from './PrivacyControls.module.css';

export type PrivacyProvider = 'off' | 'warp' | 'gluetun';
export type PrivacyStatus = {
  provider: PrivacyProvider;
  cloudflareTokenSaved: boolean;
  cloudflareAccountId: string;
  wireguardSaved: boolean;
  permissions: string[];
  apps: { name: string; state: 'off' | 'pending' | 'attached' | 'stopped' | 'unavailable' }[];
};

export function privacyConfig(provider: PrivacyProvider, wireguard: string, accountId: string, token: string) {
  return {
    PRIVACY_PROVIDER: provider,
    ...(provider === 'gluetun' && wireguard ? { GLUETUN_WIREGUARD_CONFIG: wireguard } : {}),
    ...(provider === 'warp' && accountId.trim() ? { CLOUDFLARE_ACCOUNT_ID: accountId.trim() } : {}),
    ...(provider === 'warp' && token.trim() ? { CLOUDFLARE_API_TOKEN: token.trim() } : {})
  };
}

export function PrivacyControls({
  provider,
  onProviderChange,
  wireguard,
  onWireguardChange,
  accountId,
  onAccountIdChange,
  token,
  onTokenChange,
  credentialsInConnector = false,
  showStatus = false
}: {
  provider: PrivacyProvider;
  onProviderChange: (value: PrivacyProvider) => void;
  wireguard: string;
  onWireguardChange: (value: string) => void;
  accountId?: string;
  onAccountIdChange?: (value: string) => void;
  token?: string;
  onTokenChange?: (value: string) => void;
  credentialsInConnector?: boolean;
  showStatus?: boolean;
}) {
  const [status, setStatus] = useState<PrivacyStatus | null>(null);
  const [statusError, setStatusError] = useState('');
  const [validation, setValidation] = useState('');
  const [validating, setValidating] = useState(false);

  async function refresh() {
    try {
      const response = await stackarrFetch('/api/v1/privacy');
      if (!response.ok) throw new Error('Privacy status is unavailable.');
      setStatus((await response.json()) as PrivacyStatus);
      setStatusError('');
    } catch {
      setStatusError('Privacy status is unavailable. Check again after applying.');
    }
  }

  useEffect(() => {
    if (showStatus) void refresh();
  }, [showStatus]);

  async function validateSavedCredentials() {
    setValidating(true);
    setValidation('');
    try {
      const response = await stackarrFetch('/api/v1/privacy', { method: 'POST' });
      const body = (await response.json()) as { ok?: boolean; message?: string };
      setValidation(body.message || (response.ok && body.ok ? 'Credentials validated.' : 'Validation failed.'));
      await refresh();
    } catch {
      setValidation('Could not validate saved credentials.');
    } finally {
      setValidating(false);
    }
  }

  return (
    <div className={styles.privacy}>
      <p>
        Route only the selected torrent client (Transmission or qBittorrent), Prowlarr, and enabled FlareSolverr through
        the selected VPN. Plex and other apps stay on their usual network. Saving a choice does not confirm a working
        connection.
      </p>
      <fieldset className={styles.choices}>
        <legend>Download and indexer privacy</legend>
        {(
          [
            ['off', 'Off', 'Default. Torrent peers and indexers may see your home IP address.'],
            [
              'warp',
              'Cloudflare WARP',
              'No paid VPN needed. Set up a Cloudflare One organization on the free plan or use an existing one.'
            ],
            [
              'gluetun',
              'Bring your own VPN via Gluetun',
              'Paste a custom WireGuard configuration for your VPN provider.'
            ]
          ] as const
        ).map(([value, label, description]) => (
          <label className={styles.choice} key={value}>
            <input
              type="radio"
              name="privacy-provider"
              value={value}
              checked={provider === value}
              onChange={() => onProviderChange(value)}
            />
            <span>
              <strong>{label}</strong>
              <small>{description}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {provider === 'warp' && (
        <div className={styles.details}>
          <p>
            Use an API token scoped to your Cloudflare account, not the Global API Key. Stackarr checks the account
            first. Applying setup creates a device credential and adds it to your WARP enrollment rules.
          </p>
          <ul>
            <li>Zero Trust — Read: check your organization and device settings.</li>
            <li>Access: Apps and Policies — Edit: allow only this enrollment identity.</li>
            <li>Access: Service Tokens — Edit: create a separate device credential.</li>
          </ul>
          <p>
            DNS and Tunnel permissions are not needed for VPN alone. Add them only if you also publish tunnels or
            routes.
          </p>
          {credentialsInConnector ? (
            <p>
              {status?.cloudflareTokenSaved
                ? 'Using your saved Cloudflare token. Only enter a new one below if you need to replace it.'
                : 'Enter the account ID and API token once in the Cloudflare connector below.'}
            </p>
          ) : (
            <>
              <label>
                Cloudflare Account ID
                <input
                  autoComplete="off"
                  value={accountId || status?.cloudflareAccountId || ''}
                  onChange={(event) => onAccountIdChange?.(event.target.value)}
                />
              </label>
              {status?.cloudflareTokenSaved && !token ? (
                <p>Using the Cloudflare API token already saved for this account.</p>
              ) : (
                <label>
                  Cloudflare API token
                  <input
                    autoComplete="off"
                    type="password"
                    value={token ?? ''}
                    onChange={(event) => onTokenChange?.(event.target.value)}
                    placeholder="Account-scoped API token"
                  />
                </label>
              )}
              <p>
                These credentials are shared with Cloudflare tunnels. You can save without validating the token first.
              </p>
            </>
          )}
        </div>
      )}
      {provider === 'gluetun' && (
        <div className={styles.details}>
          <label>
            Custom WireGuard configuration
            <textarea
              autoComplete="off"
              spellCheck={false}
              value={wireguard}
              onChange={(event) => onWireguardChange(event.target.value)}
              placeholder="Paste a WireGuard configuration; leave blank to keep the saved one"
              rows={7}
            />
          </label>
          <p>
            This contains a private key. It is never displayed again after saving. Blank leaves the saved configuration
            unchanged.
          </p>
          <p>
            Use a literal IPv4 endpoint, valid PrivateKey and PublicKey, Address, and AllowedIPs = 0.0.0.0/0 (optional
            ::/0). Scripts are not accepted.
          </p>
        </div>
      )}
      {showStatus && (
        <div className={styles.details}>
          <h4>Observed privacy status</h4>
          <p>Saved provider: {status?.provider ?? 'Not available'}. A saved choice is not proof of a connected VPN.</p>
          {status && (
            <p>
              Cloudflare token: {status.cloudflareTokenSaved ? 'Saved' : 'Not saved'} · WireGuard config:{' '}
              {status.wireguardSaved ? 'Saved' : 'Not saved'}
            </p>
          )}

          {status?.apps?.length ? (
            <ul aria-label="Privacy attachment by app" className={styles.statusList}>
              {status.apps.map((app) => (
                <li key={app.name}>
                  <span>{app.name}</span>
                  <strong>{app.state}</strong>
                </li>
              ))}
            </ul>
          ) : (
            <p>No app attachment status reported.</p>
          )}
          {statusError && <p role="status">{statusError}</p>}
          <div className={styles.actions}>
            <button type="button" onClick={() => void refresh()}>
              Refresh status
            </button>
            {provider === 'warp' && (
              <button
                type="button"
                disabled={validating || !status?.cloudflareTokenSaved}
                onClick={() => void validateSavedCredentials()}
              >
                {validating ? 'Validating…' : 'Validate saved Cloudflare credentials'}
              </button>
            )}
          </div>
          {validation && <p role="status">{validation}</p>}
          <p>
            {credentialsInConnector ? (
              <>
                Pause downloads, save settings and run <code>stackarr up</code> on the Docker host. Refresh status
                before resuming.
              </>
            ) : (
              'Finish setup, then check Settings → Connect before downloading.'
            )}{' '}
            “Attached” means the app is connected to the VPN container. It does not verify the IP others see.
          </p>
        </div>
      )}
    </div>
  );
}
