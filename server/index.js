'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');

const { WsServer } = require('./wsServer.js');
const { RoomManager } = require('./roomManager.js');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

const IMAGE_EXTS = new Set(['.png', '.webp', '.gif', '.jpg', '.jpeg', '.svg', '.ico']);

function getLanIpv4Addresses() {
  const result = [];
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    if (!Array.isArray(entries)) {
      continue;
    }
    for (const entry of entries) {
      if (entry && entry.family === 'IPv4' && !entry.internal && entry.address) {
        result.push(entry.address);
      }
    }
  }
  return result;
}

function sendFileResponse(res, method, filePath) {
  fs.stat(filePath, (statErr, stats) => {
    if (statErr || !stats.isFile()) {
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const cacheControl = IMAGE_EXTS.has(ext) ? 'public, max-age=3600' : 'no-cache';
    const headers = {
      'Content-Type': contentType,
      'Content-Length': stats.size,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff'
    };

    if (method === 'HEAD') {
      res.writeHead(200, headers);
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath);
    stream.on('open', () => {
      res.writeHead(200, headers);
    });
    stream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      res.end('Internal Server Error');
    });
    stream.pipe(res);
  });
}

function createAppServer(options = {}) {
  const rootDir = path.resolve(__dirname, '..');
  const publicDir = path.resolve(options.publicDir || path.join(rootDir, 'public'));
  const sharedRulesPath = path.resolve(options.sharedRulesPath || path.join(rootDir, 'shared', 'rules.js'));

  const port = options.port !== undefined
    ? Number(options.port)
    : (process.env.PORT !== undefined ? Number(process.env.PORT) : 3000);
  const host = options.host !== undefined
    ? options.host
    : (process.env.HOST || '0.0.0.0');

  const startedAt = Date.now();

  const roomManager = new RoomManager({
    rules: options.rules,
    placeTimeoutMs: options.placeTimeoutMs,
    turnTimeoutMs: options.turnTimeoutMs,
    reconnectGraceMs: options.reconnectGraceMs,
    roomIdleTtlMs: options.roomIdleTtlMs,
    chatCooldownMs: options.chatCooldownMs
  });

  const httpServer = http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Allow': 'GET, HEAD'
      });
      res.end('Method Not Allowed');
      return;
    }

    let pathname = '/';
    try {
      const parsedUrl = new URL(req.url || '/', 'http://localhost');
      pathname = decodeURIComponent(parsedUrl.pathname);
    } catch (_) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    if (pathname === '/health') {
      const body = JSON.stringify({
        ok: true,
        uptimeMs: Date.now() - startedAt,
        rooms: roomManager.getRoomCount(),
        clients: wsServer.clients.size,
        serverNow: Date.now()
      });
      const headers = {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body, 'utf8'),
        'Cache-Control': 'no-cache'
      };
      res.writeHead(200, headers);
      res.end(method === 'HEAD' ? undefined : body);
      return;
    }

    if (pathname === '/shared/rules.js') {
      sendFileResponse(res, method, sharedRulesPath);
      return;
    }

    const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const candidatePath = path.resolve(publicDir, relativePath);
    const normalizedPublicPrefix = publicDir.endsWith(path.sep) ? publicDir : publicDir + path.sep;

    if (candidatePath !== publicDir && !candidatePath.startsWith(normalizedPublicPrefix)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    sendFileResponse(res, method, candidatePath);
  });

  const wsServer = new WsServer({
    server: httpServer,
    path: '/ws',
    heartbeatIntervalMs: options.heartbeatIntervalMs
  });

  wsServer.on('connection', (client) => {
    client.on('message', (msg) => {
      roomManager.handleMessage(client, msg);
    });
    client.on('close', () => {
      roomManager.handleDisconnect(client);
    });
    client.on('error', () => {
      // Prevent unhandled socket errors from crashing the server.
    });
  });

  let listeningInfo = null;

  function start() {
    return new Promise((resolve, reject) => {
      const onError = (err) => {
        httpServer.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        httpServer.removeListener('error', onError);
        const addr = httpServer.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : port;
        const actualHost = typeof addr === 'object' && addr ? addr.address : host;
        const localHost = (actualHost === '0.0.0.0' || actualHost === '::') ? '127.0.0.1' : actualHost;
        const lanUrls = getLanIpv4Addresses().map((ip) => `http://${ip}:${actualPort}`);
        listeningInfo = {
          host: actualHost,
          port: actualPort,
          url: `http://${localHost}:${actualPort}`,
          wsUrl: `ws://${localHost}:${actualPort}/ws`,
          lanUrls
        };
        resolve(listeningInfo);
      };
      httpServer.once('error', onError);
      httpServer.once('listening', onListening);
      httpServer.listen(port, host);
    });
  }

  function stop() {
    return new Promise((resolve) => {
      roomManager.dispose();
      wsServer.close();
      if (!httpServer.listening) {
        resolve();
        return;
      }
      if (typeof httpServer.closeAllConnections === 'function') {
        httpServer.closeAllConnections();
      }
      httpServer.close(() => resolve());
    });
  }

  return {
    httpServer,
    wsServer,
    roomManager,
    start,
    stop,
    getAddressInfo: () => listeningInfo
  };
}

if (require.main === module) {
  const app = createAppServer();
  app.start().then((info) => {
    console.log('');
    console.log('===========================================');
    console.log('  找飞机头 · 双人同步联机版 已启动');
    console.log('===========================================');
    console.log(`  本机访问: http://localhost:${info.port}`);
    for (const lanUrl of info.lanUrls) {
      console.log(`  局域网联机: ${lanUrl}`);
    }
    console.log(`  健康检查: http://localhost:${info.port}/health`);
    console.log('===========================================');
    console.log('');
  }).catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });

  const shutdown = () => {
    app.stop().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  createAppServer,
  MIME_TYPES
};
