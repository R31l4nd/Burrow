import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { tunnelInput, type Tunnel } from '@burrow/shared';
import { audit } from '../audit.js';
import type { Ctx } from '../context.js';
import { hosts, tunnels } from '../db/schema.js';
import { getHost } from '../hosts/service.js';
import { actor, HttpError, idParam, parse, requireAuth } from '../http.js';

// Saved tunnels (3.2, shared/src/tunnels.ts): kept here per person, run by
// the Android app on the phone over its own SSH key. Nothing here connects:
// the app reads them with the direct route's data (/api/android/cache) and
// opens them itself, for the hosts that phone may reach directly. As the
// direct route, for admins (the routes' default access).

const toTunnel = (r: typeof tunnels.$inferSelect): Tunnel => ({
  id: r.id,
  hostId: r.hostId,
  name: r.name,
  targetHost: r.targetHost,
  targetPort: r.targetPort,
  localPort: r.localPort,
  https: r.https,
});

/** A person's tunnels, to hosts that are still there (a host's id is given again after it is deleted). */
export function listTunnels(ctx: Ctx, userId: number): Tunnel[] {
  const live = new Set(ctx.db.select({ id: hosts.id }).from(hosts).all().map((h) => h.id));
  return ctx.db
    .select()
    .from(tunnels)
    .where(eq(tunnels.userId, userId))
    .all()
    .filter((t) => live.has(t.hostId))
    .map(toTunnel)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

export function registerTunnelRoutes(app: FastifyInstance, ctx: Ctx): void {
  const own = (userId: number, id: number) => {
    const r = ctx.db.select().from(tunnels).where(and(eq(tunnels.id, id), eq(tunnels.userId, userId))).get();
    if (!r) throw new HttpError(404, 'tunnel_not_found', 'No such tunnel.');
    return r;
  };
  // One phone port per tunnel: two on one port could not both run.
  const portFree = (userId: number, port: number, except: number | null) => {
    const r = ctx.db.select({ id: tunnels.id, name: tunnels.name }).from(tunnels).where(and(eq(tunnels.userId, userId), eq(tunnels.localPort, port))).get();
    if (r && r.id !== except) throw new HttpError(409, 'tunnel_port_taken', `Port ${port} on the phone is taken by ${r.name}.`);
  };

  app.get('/api/tunnels', async (req): Promise<Tunnel[]> => listTunnels(ctx, requireAuth(req).user.id));

  app.post('/api/tunnels', async (req): Promise<Tunnel> => {
    const userId = requireAuth(req).user.id;
    const b = parse(tunnelInput, req.body);
    const host = getHost(ctx, b.hostId);
    portFree(userId, b.localPort, null);
    const r = ctx.db.insert(tunnels).values({ userId, ...b, createdAt: ctx.now() }).returning().get();
    audit(ctx, actor(req), 'tunnel.create', `${host.name}: ${b.targetHost}:${b.targetPort} on ${b.localPort}`);
    return toTunnel(r);
  });

  app.put('/api/tunnels/:id', async (req): Promise<Tunnel> => {
    const userId = requireAuth(req).user.id;
    const id = idParam(req, 'id');
    own(userId, id);
    const b = parse(tunnelInput, req.body);
    const host = getHost(ctx, b.hostId);
    portFree(userId, b.localPort, id);
    const r = ctx.db.update(tunnels).set(b).where(eq(tunnels.id, id)).returning().get()!;
    audit(ctx, actor(req), 'tunnel.update', `${host.name}: ${b.targetHost}:${b.targetPort} on ${b.localPort}`);
    return toTunnel(r);
  });

  app.delete('/api/tunnels/:id', async (req) => {
    const userId = requireAuth(req).user.id;
    const id = idParam(req, 'id');
    const r = own(userId, id);
    ctx.db.delete(tunnels).where(eq(tunnels.id, id)).run();
    audit(ctx, actor(req), 'tunnel.delete', r.name);
    return { ok: true };
  });
}
