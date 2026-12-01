// Project-owner configuration, shared by the desktop and phone bundles.
// Replace this array with the ICE servers from your TURN provider's dashboard.
// Keep its UDP, TCP, and TLS entries. Only use credentials intended for browser
// clients: this file is public. Never paste an account-wide API secret here.
// See README.md: Configure a relay for this deployment.
export const iceServers = [
  { urls: 'stun:stun.relay.metered.ca:80' },
  {
    urls: 'turn:global.relay.metered.ca:80',
    username: 'df071e0a6b8f74cc52b95ce7',
    credential: '9WUrEWktcFuwefJi',
  },
  {
    urls: 'turn:global.relay.metered.ca:80?transport=tcp',
    username: 'df071e0a6b8f74cc52b95ce7',
    credential: '9WUrEWktcFuwefJi',
  },
  {
    urls: 'turn:global.relay.metered.ca:443',
    username: 'df071e0a6b8f74cc52b95ce7',
    credential: '9WUrEWktcFuwefJi',
  },
  {
    urls: 'turns:global.relay.metered.ca:443?transport=tcp',
    username: 'df071e0a6b8f74cc52b95ce7',
    credential: '9WUrEWktcFuwefJi',
  },
];

for (const server of iceServers) {
  if (Array.isArray(server.urls)) Object.freeze(server.urls);
  Object.freeze(server);
}
Object.freeze(iceServers);

export const relayConfigured = iceServers.some(server =>
  (Array.isArray(server.urls) ? server.urls : [server.urls]).some(url => /^turns?:/i.test(url)));
export const relayStatus = relayConfigured
  ? 'Relay configured; availability checked during pairing'
  : 'Relay not configured — direct connection only';

export function getPeerOptions() {
  // Explicit configuration avoids the retired TURN servers in PeerJS defaults.
  // Each peer gets its own copy so library changes cannot affect another peer.
  return {
    debug: 0,
    config: {
      iceServers: iceServers.map(server => ({
        ...server,
        urls: Array.isArray(server.urls) ? [...server.urls] : server.urls,
      })),
    },
  };
}
