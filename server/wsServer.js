'use strict';

const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const WS_OPEN = 1;
const WS_CLOSING = 2;
const WS_CLOSED = 3;

const OPCODE_CONTINUATION = 0x0;
const OPCODE_TEXT = 0x1;
const OPCODE_BINARY = 0x2;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;

const DEFAULT_MAX_PAYLOAD_BYTES = 1024 * 1024; // 1 MiB
const DEFAULT_HEARTBEAT_MS = 30000;

function encodeFrame(opcode, payloadBuffer) {
  const payload = Buffer.isBuffer(payloadBuffer)
    ? payloadBuffer
    : Buffer.from(payloadBuffer || '');
  const len = payload.length;

  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeUInt32BE(Math.floor(len / 4294967296), 2);
    header.writeUInt32BE(len >>> 0, 6);
  }

  return len === 0 ? header : Buffer.concat([header, payload], header.length + len);
}

function buildClosePayload(code, reason) {
  if (typeof code !== 'number' || !Number.isInteger(code)) {
    return Buffer.alloc(0);
  }
  const reasonBuf = reason ? Buffer.from(String(reason), 'utf8').subarray(0, 123) : Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(2 + reasonBuf.length);
  buf.writeUInt16BE(code & 0xffff, 0);
  if (reasonBuf.length > 0) {
    reasonBuf.copy(buf, 2);
  }
  return buf;
}

class WsClient extends EventEmitter {
  constructor(socket, req, options = {}) {
    super();
    this.socket = socket;
    this.req = req;
    this.id = crypto.randomBytes(8).toString('hex');
    this.readyState = WS_OPEN;
    this.isAlive = true;
    this.maxPayloadBytes = options.maxPayloadBytes || DEFAULT_MAX_PAYLOAD_BYTES;

    this._buffer = Buffer.alloc(0);
    this._fragOpcode = null;
    this._fragChunks = [];
    this._fragLength = 0;
    this._closeSent = false;
    this._closedEmitted = false;
    this._closeCode = 1006;
    this._closeReason = '';
    this._destroyTimer = null;

    socket.setNoDelay(true);

    socket.on('data', (chunk) => {
      this._onData(chunk);
    });

    socket.on('error', (err) => {
      if (this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
    });

    socket.on('end', () => {
      this._finalizeClose(this._closeCode, this._closeReason);
    });

    socket.on('close', () => {
      this._finalizeClose(this._closeCode, this._closeReason);
    });
  }

  _feedInitialHead(head) {
    if (head && head.length > 0) {
      this._onData(head);
    }
  }

  send(data) {
    if (this.readyState !== WS_OPEN || !this.socket || !this.socket.writable) {
      return false;
    }
    let opcode = OPCODE_TEXT;
    let payload;
    if (typeof data === 'string') {
      payload = Buffer.from(data, 'utf8');
    } else if (Buffer.isBuffer(data)) {
      opcode = OPCODE_BINARY;
      payload = data;
    } else {
      payload = Buffer.from(JSON.stringify(data), 'utf8');
    }
    return this._writeFrame(opcode, payload);
  }

  sendJson(obj) {
    return this.send(JSON.stringify(obj));
  }

  ping(data = '') {
    if (this.readyState !== WS_OPEN || !this.socket || !this.socket.writable) {
      return false;
    }
    const payload = Buffer.isBuffer(data)
      ? data.subarray(0, 125)
      : Buffer.from(String(data), 'utf8').subarray(0, 125);
    return this._writeFrame(OPCODE_PING, payload);
  }

  pong(data = '') {
    if (this.readyState !== WS_OPEN || !this.socket || !this.socket.writable) {
      return false;
    }
    const payload = Buffer.isBuffer(data)
      ? data.subarray(0, 125)
      : Buffer.from(String(data), 'utf8').subarray(0, 125);
    return this._writeFrame(OPCODE_PONG, payload);
  }

  close(code = 1000, reason = '') {
    if (this.readyState === WS_CLOSED || this.readyState === WS_CLOSING) {
      return;
    }
    this.readyState = WS_CLOSING;
    this._closeCode = code;
    this._closeReason = reason;

    if (!this._closeSent && this.socket && this.socket.writable) {
      this._closeSent = true;
      this._writeFrame(OPCODE_CLOSE, buildClosePayload(code, reason));
    }

    if (this.socket && !this.socket.destroyed) {
      try {
        this.socket.end();
      } catch (_) {
        // ignore write-after-end
      }
      this._destroyTimer = setTimeout(() => {
        if (this.socket && !this.socket.destroyed) {
          this.socket.destroy();
        }
      }, 1000);
      this._destroyTimer.unref();
    } else {
      this._finalizeClose(code, reason);
    }
  }

  terminate() {
    if (this.readyState === WS_CLOSED) {
      return;
    }
    this.readyState = WS_CLOSING;
    if (this.socket && !this.socket.destroyed) {
      this.socket.destroy();
    }
    this._finalizeClose(1006, 'Terminated');
  }

  _writeFrame(opcode, payload) {
    try {
      const frame = encodeFrame(opcode, payload);
      this.socket.write(frame);
      return true;
    } catch (err) {
      if (this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
      return false;
    }
  }

  _onData(chunk) {
    if (this.readyState === WS_CLOSED || !chunk || chunk.length === 0) {
      return;
    }
    this.isAlive = true;
    this._buffer = this._buffer.length === 0
      ? Buffer.from(chunk)
      : Buffer.concat([this._buffer, chunk], this._buffer.length + chunk.length);

    while (this.readyState === WS_OPEN && this._buffer.length >= 2) {
      const b0 = this._buffer[0];
      const b1 = this._buffer[1];

      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;

      if (rsv !== 0) {
        this.close(1002, 'Unsupported RSV bits');
        return;
      }

      if (!masked) {
        this.close(1002, 'Client frames must be masked');
        return;
      }

      let offset = 2;
      if (payloadLen === 126) {
        if (this._buffer.length < 4) {
          return;
        }
        payloadLen = this._buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this._buffer.length < 10) {
          return;
        }
        const high = this._buffer.readUInt32BE(2);
        const low = this._buffer.readUInt32BE(6);
        if ((high & 0x80000000) !== 0) {
          this.close(1002, 'Invalid 64-bit length');
          return;
        }
        payloadLen = high * 4294967296 + low;
        offset = 10;
      }

      const isControl = (opcode & 0x08) !== 0;
      if (isControl && (!fin || payloadLen > 125)) {
        this.close(1002, 'Invalid control frame');
        return;
      }

      if (payloadLen > this.maxPayloadBytes) {
        this.close(1009, 'Message too large');
        return;
      }

      const dataStart = offset + 4;
      const frameEnd = dataStart + payloadLen;
      if (this._buffer.length < frameEnd) {
        return;
      }

      const mask0 = this._buffer[offset];
      const mask1 = this._buffer[offset + 1];
      const mask2 = this._buffer[offset + 2];
      const mask3 = this._buffer[offset + 3];

      const payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i += 1) {
        const m = (i & 3) === 0 ? mask0 : (i & 3) === 1 ? mask1 : (i & 3) === 2 ? mask2 : mask3;
        payload[i] = this._buffer[dataStart + i] ^ m;
      }

      this._buffer = frameEnd === this._buffer.length
        ? Buffer.alloc(0)
        : Buffer.from(this._buffer.subarray(frameEnd));

      if (!this._handleFrame(fin, opcode, payload)) {
        return;
      }
    }
  }

  _handleFrame(fin, opcode, payload) {
    if (opcode === OPCODE_CLOSE) {
      let code = 1005;
      let reason = '';
      if (payload.length === 1) {
        this.close(1002, 'Invalid close frame');
        return false;
      }
      if (payload.length >= 2) {
        code = payload.readUInt16BE(0);
        if (payload.length > 2) {
          reason = payload.subarray(2).toString('utf8');
        }
      }
      this._closeCode = code;
      this._closeReason = reason;
      if (!this._closeSent && this.socket && this.socket.writable) {
        this._closeSent = true;
        this._writeFrame(OPCODE_CLOSE, buildClosePayload(code === 1005 ? 1000 : code, reason));
      }
      this.readyState = WS_CLOSING;
      if (this.socket && !this.socket.destroyed) {
        this.socket.end();
      }
      this._finalizeClose(code, reason);
      return false;
    }

    if (opcode === OPCODE_PING) {
      this.pong(payload);
      this.emit('ping', payload);
      return true;
    }

    if (opcode === OPCODE_PONG) {
      this.isAlive = true;
      this.emit('pong', payload);
      return true;
    }

    if (opcode === OPCODE_TEXT || opcode === OPCODE_BINARY) {
      if (this._fragOpcode !== null) {
        this.close(1002, 'Unexpected new data frame during fragmentation');
        return false;
      }
      if (fin) {
        this._emitDataMessage(opcode, payload);
      } else {
        this._fragOpcode = opcode;
        this._fragChunks = [payload];
        this._fragLength = payload.length;
      }
      return true;
    }

    if (opcode === OPCODE_CONTINUATION) {
      if (this._fragOpcode === null) {
        this.close(1002, 'Unexpected continuation frame');
        return false;
      }
      if (this._fragLength + payload.length > this.maxPayloadBytes) {
        this.close(1009, 'Fragmented message too large');
        return false;
      }
      this._fragChunks.push(payload);
      this._fragLength += payload.length;
      if (fin) {
        const fullPayload = Buffer.concat(this._fragChunks, this._fragLength);
        const origOpcode = this._fragOpcode;
        this._fragOpcode = null;
        this._fragChunks = [];
        this._fragLength = 0;
        this._emitDataMessage(origOpcode, fullPayload);
      }
      return true;
    }

    this.close(1002, 'Unsupported opcode');
    return false;
  }

  _emitDataMessage(opcode, payload) {
    if (opcode === OPCODE_TEXT) {
      this.emit('message', payload.toString('utf8'));
    } else {
      this.emit('message', payload);
    }
  }

  _finalizeClose(code, reason) {
    if (this._destroyTimer) {
      clearTimeout(this._destroyTimer);
      this._destroyTimer = null;
    }
    if (this._closedEmitted) {
      return;
    }
    this._closedEmitted = true;
    this.readyState = WS_CLOSED;
    this._buffer = Buffer.alloc(0);
    this._fragChunks = [];
    this._fragLength = 0;
    this._fragOpcode = null;
    this.emit('close', code, reason);
  }
}

class WsServer extends EventEmitter {
  constructor(options = {}) {
    super();
    this.path = options.path || '/ws';
    this.maxPayloadBytes = options.maxPayloadBytes || DEFAULT_MAX_PAYLOAD_BYTES;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs !== undefined
      ? options.heartbeatIntervalMs
      : DEFAULT_HEARTBEAT_MS;
    this.clients = new Set();
    this._httpServer = null;
    this._heartbeatTimer = null;
    this._onUpgradeBound = (req, socket, head) => this.handleUpgrade(req, socket, head);

    if (options.server) {
      this.attach(options.server);
    }
    this._startHeartbeat();
  }

  attach(httpServer) {
    if (this._httpServer) {
      this._httpServer.removeListener('upgrade', this._onUpgradeBound);
    }
    this._httpServer = httpServer;
    httpServer.on('upgrade', this._onUpgradeBound);
  }

  handleUpgrade(req, socket, head) {
    const pathname = (req.url || '/').split('?')[0];
    if (this.path && pathname !== this.path) {
      this._rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    const upgradeHeader = String(req.headers.upgrade || '').toLowerCase();
    const wsKey = req.headers['sec-websocket-key'];
    const wsVersion = req.headers['sec-websocket-version'];

    if (upgradeHeader !== 'websocket' || typeof wsKey !== 'string' || !wsKey.trim()) {
      this._rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }

    if (wsVersion && wsVersion !== '13') {
      this._rejectUpgrade(socket, 426, 'Upgrade Required', 'Sec-WebSocket-Version: 13\r\n');
      return;
    }

    const accept = crypto
      .createHash('sha1')
      .update(wsKey.trim() + WS_GUID)
      .digest('base64');

    const responseHeaders = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`
    ].join('\r\n') + '\r\n\r\n';

    try {
      socket.write(responseHeaders);
    } catch (_) {
      socket.destroy();
      return;
    }

    const client = new WsClient(socket, req, { maxPayloadBytes: this.maxPayloadBytes });
    this.clients.add(client);

    client.on('close', () => {
      this.clients.delete(client);
    });

    this.emit('connection', client, req);

    if (head && head.length > 0) {
      client._feedInitialHead(head);
    }
  }

  _rejectUpgrade(socket, statusCode, statusText, extraHeaders = '') {
    try {
      socket.write(
        `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
        'Connection: close\r\n' +
        extraHeaders +
        '\r\n'
      );
    } catch (_) {
      // ignore
    }
    socket.destroy();
  }

  _startHeartbeat() {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
    if (!this.heartbeatIntervalMs || this.heartbeatIntervalMs <= 0) {
      return;
    }
    this._heartbeatTimer = setInterval(() => {
      for (const client of this.clients) {
        if (!client.isAlive) {
          client.terminate();
          continue;
        }
        client.isAlive = false;
        client.ping();
      }
    }, this.heartbeatIntervalMs);
    this._heartbeatTimer.unref();
  }

  close() {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
    if (this._httpServer) {
      this._httpServer.removeListener('upgrade', this._onUpgradeBound);
      this._httpServer = null;
    }
    for (const client of Array.from(this.clients)) {
      client.close(1001, 'Server shutting down');
      client.terminate();
    }
    this.clients.clear();
    this.emit('close');
  }
}

function createWsServer(options = {}) {
  return new WsServer(options);
}

module.exports = {
  WsServer,
  WsClient,
  createWsServer,
  encodeFrame,
  WS_OPEN,
  WS_CLOSING,
  WS_CLOSED
};
