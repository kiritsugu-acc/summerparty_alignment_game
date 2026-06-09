'use strict';

const os = require('os');

/**
 * Detect the laptop's primary local IPv4 address (e.g. 192.168.x.x) so the
 * join URL works for other devices on the same Wi-Fi. Falls back to localhost.
 *
 * @returns {string}
 */
function getLanIp() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      candidates.push({ name, address: iface.address });
    }
  }
  // Prefer common private LAN ranges; prefer en0/Wi-Fi-ish interfaces.
  const isPrivate = (a) =>
    a.startsWith('192.168.') ||
    a.startsWith('10.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(a);
  const priv = candidates.filter((c) => isPrivate(c.address));
  const pick = priv[0] || candidates[0];
  return pick ? pick.address : '127.0.0.1';
}

const WORDS = [
  'FROG', 'BEAR', 'WOLF', 'LION', 'DUCK', 'CRAB', 'OWL', 'FOX',
  'MOTH', 'SEAL', 'HAWK', 'DEER', 'GOAT', 'SWAN', 'TUNA', 'NEWT',
];

/**
 * Generate a short, human-readable room code like "FROG7".
 * @returns {string}
 */
function makeRoomCode() {
  const word = WORDS[Math.floor(Math.random() * WORDS.length)];
  const digit = Math.floor(Math.random() * 10);
  return word + digit;
}

/**
 * Resolve the public-facing base URL for join links / QR codes.
 *
 * Priority:
 *  1. PUBLIC_URL env var (manual tunnel paste) — always wins.
 *  2. ngrok tunnel, when useNgrok is true (or USE_NGROK=1 / --tunnel).
 *  3. LAN IP (default).
 *
 * @param {Object} opts
 * @param {number} opts.port
 * @param {boolean} opts.useNgrok
 * @returns {Promise<{ baseUrl: string, mode: string, listener?: any }>}
 */
async function resolveBaseUrl({ port, useNgrok }) {
  if (process.env.PUBLIC_URL) {
    return {
      baseUrl: process.env.PUBLIC_URL.replace(/\/$/, ''),
      mode: 'manual (PUBLIC_URL)',
    };
  }

  if (useNgrok) {
    try {
      const ngrok = require('@ngrok/ngrok');
      const listener = await ngrok.forward({
        addr: port,
        authtoken: process.env.NGROK_AUTHTOKEN || undefined,
        authtoken_from_env: !process.env.NGROK_AUTHTOKEN,
      });
      const url = listener.url();
      return { baseUrl: url.replace(/\/$/, ''), mode: 'ngrok', listener };
    } catch (err) {
      console.error('\n[ngrok] Failed to start tunnel:', err.message);
      console.error(
        '[ngrok] Set NGROK_AUTHTOKEN (https://dashboard.ngrok.com) or paste a URL via PUBLIC_URL.'
      );
      console.error('[ngrok] Falling back to LAN mode.\n');
    }
  }

  // HOST_IP lets the operator advertise the host's real LAN IP — needed inside
  // a container, where auto-detection would return the container's bridge IP.
  const ip = process.env.HOST_IP || getLanIp();
  return {
    baseUrl: `http://${ip}:${port}`,
    mode: process.env.HOST_IP ? 'lan (HOST_IP)' : 'lan',
  };
}

module.exports = { getLanIp, makeRoomCode, resolveBaseUrl };
