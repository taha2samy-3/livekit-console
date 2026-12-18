import pg from 'pg';
import type { Logger } from 'pino';

export const CHANNEL = 'lkc_events';

/** One live event for browsers (doc/09 §3). `data` is a short DTO without the room prefix. */
export type LiveEvent = {
  id: string;
  projectId: string;
  type: string; // room.started, participant.joined, …
  at: string;
  data: Record<string, unknown>;
};

type Listener = (e: LiveEvent) => void;

/**
 * SSE fan-out across replicas with Postgres LISTEN/NOTIFY (doc/01 §3.3): any replica that stores
 * a webhook NOTIFYs; every replica LISTENs and pushes to the browsers connected to it.
 */
export class EventBus {
  private client: pg.Client | null = null;
  private readonly listeners = new Map<string, Set<Listener>>();
  private stopped = false;

  constructor(
    private readonly connectionString: string,
    private readonly log: Logger,
  ) {}

  async start(): Promise<void> {
    this.stopped = false;
    const client = new pg.Client({ connectionString: this.connectionString });
    client.on('notification', (msg) => {
      if (msg.channel !== CHANNEL || !msg.payload) return;
      try {
        this.dispatch(JSON.parse(msg.payload) as LiveEvent);
      } catch (err) {
        this.log.warn({ err }, 'bad bus payload');
      }
    });
    client.on('error', (err) => {
      this.log.error({ err }, 'event bus connection lost; reconnecting');
      this.client = null;
      if (!this.stopped) setTimeout(() => void this.start().catch(() => {}), 2000);
    });
    await client.connect();
    await client.query(`LISTEN ${CHANNEL}`);
    this.client = client;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.client?.end().catch(() => {});
    this.client = null;
  }

  /** Publishes through Postgres so every replica (including this one) receives it. */
  static async publish(db: pg.Pool | pg.PoolClient, e: LiveEvent): Promise<void> {
    const payload = JSON.stringify(e);
    // NOTIFY payloads are limited to 8000 bytes; drop bulky data rather than fail.
    const safe =
      payload.length < 7900 ? payload : JSON.stringify({ ...e, data: { truncated: true } });
    await db.query('SELECT pg_notify($1, $2)', [CHANNEL, safe]);
  }

  subscribe(projectId: string, fn: Listener): () => void {
    let set = this.listeners.get(projectId);
    if (!set) this.listeners.set(projectId, (set = new Set()));
    set.add(fn);
    return () => {
      set.delete(fn);
      if (set.size === 0) this.listeners.delete(projectId);
    };
  }

  get connections(): number {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    return n;
  }

  private dispatch(e: LiveEvent) {
    for (const fn of this.listeners.get(e.projectId) ?? []) {
      try {
        fn(e);
      } catch (err) {
        this.log.warn({ err }, 'listener failed');
      }
    }
  }
}
