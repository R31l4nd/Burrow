import { z } from 'zod';

// Saved tunnels (3.2): a port of a host, or of a machine the host reaches,
// on a phone's own 127.0.0.1. Kept in Burrow per person; the Android app
// runs them over its own SSH key (the direct route's, for the hosts that
// phone may reach directly) and holds them in the background while they run.

/** What a tunnel reaches from the host: a name or an address, as the app's direct route takes it. */
export const TUNNEL_TARGET = /^[A-Za-z0-9.:[\]-]{1,253}$/;

/** A port on the phone: above the ones only the system may open. */
export const MIN_LOCAL_PORT = 1024;

export const tunnelInput = z.object({
  hostId: z.number().int().positive(),
  name: z.string().trim().min(1).max(80),
  targetHost: z.string().trim().regex(TUNNEL_TARGET).default('127.0.0.1'),
  targetPort: z.number().int().min(1).max(65535),
  localPort: z.number().int().min(MIN_LOCAL_PORT).max(65535),
  /** Opened as https in the phone's browser. */
  https: z.boolean().default(false),
});
export type TunnelInput = z.input<typeof tunnelInput>;

export interface Tunnel {
  id: number;
  hostId: number;
  name: string;
  targetHost: string;
  targetPort: number;
  localPort: number;
  https: boolean;
}

/** Ports that speak https as a rule: the standard one, its usual stand-in, Synology's, Proxmox's and Portainer's. */
const HTTPS_PORTS = new Set([443, 5001, 8006, 8443, 9443, 10443]);
export const opensWithHttps = (targetPort: number): boolean => HTTPS_PORTS.has(targetPort);

/** A free port on the phone for a new tunnel: the target's own when free and allowed, else the next free one from 8000. */
export function suggestLocalPort(targetPort: number, taken: number[]): number {
  const used = new Set(taken);
  if (targetPort >= MIN_LOCAL_PORT && !used.has(targetPort)) return targetPort;
  for (let p = 8000; p <= 65535; p++) if (!used.has(p)) return p;
  return MIN_LOCAL_PORT;
}
