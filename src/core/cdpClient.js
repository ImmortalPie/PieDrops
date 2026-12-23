'use strict';

const { EventEmitter } = require('events');

class CDPClient extends EventEmitter {
  constructor(wsUrl) {
    super();
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.connected = false;
  }

  connect(timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Timed out connecting to browser DevTools WebSocket.'));
        }
      }, timeoutMs);

      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;

      ws.addEventListener('open', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.connected = true;
          resolve();
        }
      });

      ws.addEventListener('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`CDP WebSocket error: ${err?.message || 'connection failed'}`));
        }
      });

      ws.addEventListener('close', () => {
        this.connected = false;
        for (const [, pending] of this.pending) {
          clearTimeout(pending.timer);
          pending.reject(new Error('CDP connection closed.'));
        }
        this.pending.clear();
        this.emit('close');
      });

      ws.addEventListener('message', (event) => {
        let msg;
        try {
          msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
        } catch {
          return;
        }

        if (msg.id !== undefined) {
          const pending = this.pending.get(msg.id);
          if (!pending) return;
          this.pending.delete(msg.id);
          clearTimeout(pending.timer);

          if (msg.error) {
            pending.reject(
              new Error(`CDP ${pending.method} failed: ${msg.error.message || JSON.stringify(msg.error)}`)
            );
          } else {
            pending.resolve(msg.result || {});
          }
          return;
        }

        if (msg.method) {
          this.emit('event', msg);
          if (msg.sessionId) {
            this.emit(`session:${msg.sessionId}:${msg.method}`, msg.params || {});
            this.emit(`session:${msg.sessionId}:*`, msg.method, msg.params || {});
          } else {
            this.emit(msg.method, msg.params || {});
          }
        }
      });
    });
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = 20000) {
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`Cannot send ${method}: CDP is not connected.`));
    }

    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command timed out after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  close() {
    this.connected = false;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}

module.exports = { CDPClient };
