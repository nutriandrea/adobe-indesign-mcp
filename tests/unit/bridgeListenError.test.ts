import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import { BridgeServer, describeListenError } from '../../src/bridge/BridgeServer.js';
import { ExpressBridgeServer } from '../../src/bridge/ExpressBridgeServer.js';
import { ScriptExecutor } from '../../src/bridge/ScriptExecutor.js';

// A fake HTTP server that behaves like Node's: it emits 'error' asynchronously
// when listen() fails, and calls the callback when it succeeds.
const { listenFailure } = vi.hoisted(() => ({
  listenFailure: { error: null as NodeJS.ErrnoException | null },
}));

vi.mock('http', async () => {
  const { EventEmitter: Emitter } = await import('events');
  return {
    createServer: () => {
      const server = new Emitter() as EventEmitter & {
        listen: (port: number, host: string, cb: () => void) => void;
        close: (cb?: () => void) => void;
      };
      server.listen = (_port, _host, cb) => {
        if (listenFailure.error) {
          queueMicrotask(() => server.emit('error', listenFailure.error));
          return;
        }
        cb();
      };
      server.close = (cb) => cb?.();
      return server;
    },
  };
});

vi.mock('../../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

function addrInUse(): NodeJS.ErrnoException {
  const err: NodeJS.ErrnoException = new Error('listen EADDRINUSE: address already in use 127.0.0.1:8120');
  err.code = 'EADDRINUSE';
  return err;
}

function fakeExecutor() {
  const executor = new ScriptExecutor(1000);
  const handleResponse = vi.spyOn(executor, 'handleResponse').mockImplementation(() => {});
  return { executor, handleResponse };
}

const bridgeOptions = { port: 8120, host: '127.0.0.1', maxPayload: 1024, timeout: 1000 };

describe('describeListenError', () => {
  it('explains an occupied port and names the setting to change', () => {
    const msg = describeListenError(addrInUse(), 8120).message;
    expect(msg).toContain('Bridge port 8120 is already in use');
    expect(msg).toContain('BRIDGE_PORT');
  });

  it('passes other listen errors through unchanged', () => {
    const err: NodeJS.ErrnoException = new Error('permission denied');
    err.code = 'EACCES';
    expect(describeListenError(err, 80)).toBe(err);
  });
});

describe('BridgeServer.start when the port is taken', () => {
  it('rejects with an actionable error instead of crashing the process', async () => {
    listenFailure.error = addrInUse();
    try {
      const { executor } = fakeExecutor();
      const bridge = new BridgeServer(bridgeOptions, executor);
      await expect(bridge.start()).rejects.toThrow(/already in use/);
    } finally {
      listenFailure.error = null;
    }
  });

  it('answers InDesign requests with the reason the bridge is down', async () => {
    listenFailure.error = addrInUse();
    try {
      const { executor, handleResponse } = fakeExecutor();
      const bridge = new BridgeServer(bridgeOptions, executor);
      await expect(bridge.start()).rejects.toThrow();

      executor.emit('request', { id: 'req-1', type: 'execute', code: '1' });

      expect(handleResponse).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'req-1',
          type: 'error',
          error: expect.stringContaining('Bridge did not start: Bridge port 8120 is already in use'),
        }),
      );
    } finally {
      listenFailure.error = null;
    }
  });
});

describe('ExpressBridgeServer.start when the port is taken', () => {
  it('rejects with an actionable error instead of crashing the process', async () => {
    listenFailure.error = addrInUse();
    try {
      const { executor } = fakeExecutor();
      const bridge = new ExpressBridgeServer({ port: 8120, host: '127.0.0.1', token: 't' }, executor);
      await expect(bridge.start()).rejects.toThrow(/already in use/);
    } finally {
      listenFailure.error = null;
    }
  });
});
