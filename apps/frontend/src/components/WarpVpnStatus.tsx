import type { warpConfigurationStatus } from '@stackarr/core';

type Status = ReturnType<typeof warpConfigurationStatus>;

export function WarpVpnStatus({ status }: { status: Status }) {
  return (
    <section aria-labelledby="warp-vpn-heading">
      <h3 id="warp-vpn-heading">WARP VPN (retained device)</h3>
      <p>
        A VPN can keep your home IP address private from P2P peers. This standalone WARP worker does not route
        Transmission, qBittorrent, or any other client through it. Starting it does not hide P2P traffic.
      </p>
      <dl>
        <dt>Standalone worker</dt>
        <dd>{status.enabled === null ? 'Not reported to this dashboard' : status.enabled ? 'Requested' : 'Off'}</dd>
        <dt>Private host-side MDM file</dt>
        <dd>
          {status.privateMdmFileConfigured ? 'Path configured (file not checked here)' : 'Required before enablement'}
        </dd>
        <dt>Retained device state</dt>
        <dd>Required; prepare and verify on the host before enabling</dd>
        <dt>Client routing</dt>
        <dd>None configured by this feature</dd>
      </dl>
      <p>
        On the Docker host, prepare the retained state volume and private management file. Then run{' '}
        <code>stackarr warp start</code>. This panel cannot enroll a new device or start the VPN. A requested worker is
        not necessarily connected.
      </p>
    </section>
  );
}
