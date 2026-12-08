import { createServer, type Server } from 'http';
import { EventEmitter } from 'events';
import { WebSocketServer, WebSocket } from 'ws';
import type { BridgeStatus } from '../types/index.js';
import { ScriptExecutor } from './ScriptExecutor.js';
import { acceptedTypesDescription, parseBridgeMessage } from './protocol.js';
import { logger } from '../utils/logger.js';

const DEFAULT_HEALTH_CHECK_INTERVAL = 30000;  // 30s
const DEFAULT_STALE_TIMEOUT = 120000;          // 2min without any message = stale
export interface BridgeServerOptions {
  port: number;
  host: string;
  maxPayload: number;
  timeout: number;
  healthCheckIntervalMs?: number;
  staleTimeoutMs?: number;
}

/**
 * Turns a listen failure into an error that says what to do. EADDRINUSE is the
 * common case: a second copy of the server (e.g. one Claude Desktop starts next
 * to Claude Code) already holds the port.
 */
export function describeListenError(err: NodeJS.ErrnoException, port: number): Error {
  if (err.code === 'EADDRINUSE') {
    return new Error(
      `Bridge port ${port} is already in use. Another copy of the server may be holding it. ` +
        'Set BRIDGE_PORT to a free port, or stop the other copy.',
    );
  }
  return err;
}

export class BridgeServer {
  private wss: WebSocketServer | null = null;
  private httpServer: Server | null = null;
  /** Set when start() failed, so requests can say why the bridge is down */
  private listenError: Error | null = null;
  private executor: ScriptExecutor;
  private options: BridgeServerOptions;
  private connections: Set<WebSocket> = new Set();
  private healthCheckTimer: ReturnType<typeof setInterval> | null = null;
  private lastActivity: Map<WebSocket, number> = new Map();
  private _connected: boolean = false;
  /** Unsolicited plugin-pushed events, e.g. 'document_changed' */
  readonly events: EventEmitter = new EventEmitter();

  constructor(options: BridgeServerOptions, executor: ScriptExecutor) {
    this.options = options;
    this.executor = executor;

    this.executor.on('request', (request) => {
      // Fast-fail: with no plugin connected, a request could never be answered,
      // so reject immediately instead of letting it hang until the timeout.
      if (!this._connected) {
        this.executor.handleResponse({
          id: request.id,
          type: 'error',
          error: this.listenError
            ? `Bridge did not start: ${this.listenError.message}`
            : 'Bridge is not connected — the InDesign plugin is not reachable. ' +
              'Open InDesign and make sure the MCP bridge panel is running.',
        });
        return;
      }
      this.broadcast(JSON.stringify(request));
    });
  }

  /** Whether at least one WebSocket connection is open */
  get connected(): boolean {
    return this._connected;
  }

  async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.httpServer = createServer();
      this.wss = new WebSocketServer({
        server: this.httpServer,
        maxPayload: this.options.maxPayload,
      });

      // Without an 'error' listener a failed listen (EADDRINUSE) is thrown as an
      // unhandled event and kills the whole MCP process. ws re-emits the HTTP
      // server's errors on the WebSocketServer, so both need a listener.
      let listening = false;
      const onError = (err: NodeJS.ErrnoException) => {
        if (listening) {
          logger.error('Bridge server error', { error: err.message });
          return;
        }
        this.wss = null;
        this.httpServer = null;
        this.listenError = describeListenError(err, this.options.port);
        logger.error('Bridge server did not start', { error: this.listenError.message });
        reject(this.listenError);
      };
      this.httpServer.on('error', onError);
      this.wss.on('error', onError);

      this.wss.on('connection', (ws) => {
        this.connections.add(ws);
        this.lastActivity.set(ws, Date.now());
        this._connected = true;
        this.executor.setConnected(true);
        logger.info('Bridge client connected');

        ws.on('message', (raw) => {
          this.lastActivity.set(ws, Date.now());
          try {
            const parsed = JSON.parse(raw.toString());
            if (parsed && parsed.type === 'event' && typeof parsed.name === 'string') {
              // Unsolicited plugin event — not a response to any pending request.
              this.events.emit(parsed.name, parsed.payload ?? {});
              return;
            }
            // Normalize at the boundary: accept legacy success spellings
            // ('success', 'response') from older plugins, route unknown types
            // as loud errors, and drop only what cannot be routed at all.
            const parsedMessage = parseBridgeMessage(parsed);
            if (parsedMessage.kind === 'unroutable') {
              logger.warn(
                'Dropping invalid bridge message: not a recognized response shape',
                { reason: parsedMessage.reason, protocol: acceptedTypesDescription() },
              );
              return;
            }
            this.executor.handleResponse(parsedMessage.response);
          } catch (err) {
            logger.error('Invalid bridge message', { error: err instanceof Error ? err.message : String(err) });
          }
        });

        ws.on('close', () => {
          this.connections.delete(ws);
          this.lastActivity.delete(ws);
          if (this.connections.size === 0) {
            this._connected = false;
            this.executor.setConnected(false);
          }
          logger.info('Bridge client disconnected');
        });

        ws.on('error', (err) => {
          logger.error('Bridge WebSocket error', { error: err.message });
          this.connections.delete(ws);
          this.lastActivity.delete(ws);
          if (this.connections.size === 0) {
            this._connected = false;
            this.executor.setConnected(false);
          }
        });

        ws.send(JSON.stringify({ type: 'connected', version: '1.0.0' }));
      });

      this.httpServer.listen(this.options.port, this.options.host, () => {
        listening = true;
        logger.info(`Bridge server listening on ${this.options.host}:${this.options.port}`);
        this.startHealthChecks();
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    this.stopHealthChecks();
    for (const ws of this.connections) {
      ws.close();
    }
    this.connections.clear();
    this.lastActivity.clear();
    this._connected = false;
    this.executor.setConnected(false);

    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }

    if (this.httpServer) {
      return new Promise((resolve) => {
        this.httpServer!.close(() => resolve());
        this.httpServer = null;
      });
    }
  }

  getStatus(): BridgeStatus {
    const execStatus = this.executor.getStatus();
    return {
      connected: this._connected,
      queueDepth: execStatus.queueDepth,
    };
  }

  /** Number of active WebSocket connections */
  get connectionCount(): number {
    return this.connections.size;
  }

  // ── Health checks ──

  private startHealthChecks(): void {
    const interval = this.options.healthCheckIntervalMs ?? DEFAULT_HEALTH_CHECK_INTERVAL;
    this.healthCheckTimer = setInterval(() => this.runHealthCheck(), interval);
  }

  private stopHealthChecks(): void {
    if (this.healthCheckTimer) {
      clearInterval(this.healthCheckTimer);
      this.healthCheckTimer = null;
    }
  }

  private runHealthCheck(): void {
    const now = Date.now();
    const staleTimeout = this.options.staleTimeoutMs ?? DEFAULT_STALE_TIMEOUT;

    for (const ws of this.connections) {
      // Close stale connections
      const lastActive = this.lastActivity.get(ws) ?? 0;
      if (now - lastActive > staleTimeout) {
        logger.warn('Closing stale bridge connection (no activity)', {
          idleMs: now - lastActive,
          staleTimeout,
        });
        ws.close(4001, 'Connection stale - no activity detected');
        this.connections.delete(ws);
        this.lastActivity.delete(ws);
        continue;
      }

      // Ping active connections
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }

    // Update connected flag
    this._connected = this.connections.size > 0;
  }

  // ── Messaging ──

  private broadcast(data: string): void {
    for (const ws of this.connections) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(data);
      }
    }
  }
}
