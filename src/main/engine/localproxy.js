'use strict';

const http = require('node:http');
const net = require('node:net');
const { EventEmitter } = require('node:events');
const { URL } = require('node:url');

const SEED_BLOCKLIST = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'google-analytics.com',
  'adservice.google.com',
  'adnxs.com',
  'criteo.com',
  'taboola.com',
  'outbrain.com',
  'scorecardresearch.com',
  'quantserve.com',
  'hotjar.com',
  'facebook.net',
  'connect.facebook.net',
  'analytics.twitter.com',
  'adsrvr.org',
  'pubmatic.com',
  'rubiconproject.com',
  'moatads.com',
  'amazon-adsystem.com',
];

function hostMatches(hostname, patterns) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return patterns.some((pattern) => {
    const rule = String(pattern || '').trim().toLowerCase();
    if (!rule) return false;
    return host === rule || host.endsWith(`.${rule}`);
  });
}

function connectSocks5({ host, port, username, password, targetHost, targetPort, timeout = 10000 }) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    socket.setTimeout(timeout);
    let stage = 'greeting';
    let buffer = Buffer.alloc(0);
    const fail = (error) => {
      socket.destroy();
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    socket.once('error', fail);
    socket.once('timeout', () => fail(new Error('انتهت مهلة الوكيل')));
    socket.once('connect', () => {
      const methods = username ? [0x00, 0x02] : [0x00];
      socket.write(Buffer.from([0x05, methods.length, ...methods]));
    });
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === 'greeting') {
        if (buffer.length < 2) return;
        const method = buffer[1];
        buffer = buffer.subarray(2);
        if (method === 0xff) return fail(new Error('رفض الوكيل طرق المصادقة'));
        if (method === 0x02) {
          const user = Buffer.from(username || '', 'utf8');
          const pass = Buffer.from(password || '', 'utf8');
          socket.write(Buffer.concat([Buffer.from([0x01, user.length]), user, Buffer.from([pass.length]), pass]));
          stage = 'auth';
          return;
        }
        stage = 'connect';
        return sendConnect();
      }
      if (stage === 'auth') {
        if (buffer.length < 2) return;
        if (buffer[1] !== 0x00) return fail(new Error('فشلت مصادقة الوكيل'));
        buffer = buffer.subarray(2);
        stage = 'connect';
        return sendConnect();
      }
      if (stage === 'connect') {
        if (buffer.length < 4) return;
        const reply = buffer[1];
        if (reply !== 0x00) return fail(new Error(`رفض الوكيل الاتصال (رمز ${reply})`));
        const atyp = buffer[3];
        let offset = 4;
        if (atyp === 0x01) offset += 4;
        else if (atyp === 0x04) offset += 16;
        else if (atyp === 0x03) {
          if (buffer.length < offset + 1) return;
          offset += 1 + buffer[offset];
        }
        if (buffer.length < offset + 2) return;
        const rest = buffer.subarray(offset + 2);
        cleanup();
        if (rest.length) socket.unshift(rest);
        resolve(socket);
      }
    };
    const sendConnect = () => {
      const hostBuffer = Buffer.from(targetHost, 'utf8');
      const portBuffer = Buffer.from([(targetPort >> 8) & 0xff, targetPort & 0xff]);
      socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuffer.length]), hostBuffer, portBuffer]));
    };
    const cleanup = () => {
      socket.off('data', onData);
      socket.off('error', fail);
      socket.off('timeout', () => {});
      socket.setTimeout(0);
    };
    socket.on('data', onData);
  });
}

/**
 * A real forward proxy (HTTP + CONNECT) that runs inside the app.
 * In "direct" mode it forwards traffic itself (used by the local test tunnel);
 * with an upstream it relays through an HTTP or SOCKS5 proxy.
 * When failClosed is on, it refuses every request while the upstream is down,
 * which is what makes the proxy-mode kill switch genuinely fail closed.
 */
class LocalProxy extends EventEmitter {
  constructor(logger) {
    super();
    this.logger = logger;
    this.server = null;
    this.port = 0;
    this.upstream = null;
    this.failClosed = false;
    this.blockedPatterns = [];
    this.blockingEnabled = false;
    this.stats = { requests: 0, blocked: 0, bytesIn: 0, bytesOut: 0, active: 0 };
    this.sockets = new Set();
    this.startedAt = null;
  }

  async start({ port = 0, upstream = null, failClosed = false, blocking = false, extraBlocked = [] } = {}) {
    await this.stop();
    this.upstream = upstream;
    this.failClosed = failClosed;
    this.blockingEnabled = Boolean(blocking);
    this.blockedPatterns = [...SEED_BLOCKLIST, ...(extraBlocked || [])];
    this.stats = { requests: 0, blocked: 0, bytesIn: 0, bytesOut: 0, active: 0 };
    this.server = http.createServer((req, res) => this.handleHttp(req, res));
    this.server.on('connect', (req, socket, head) => this.handleConnect(req, socket, head));
    this.server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    this.server.on('clientError', (_error, socket) => {
      try {
        socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      } catch {
        /* ignore */
      }
    });
    await new Promise((resolve, reject) => {
      const onError = (error) => {
        this.server?.off('error', onError);
        reject(error);
      };
      this.server.once('error', onError);
      this.server.listen(port, '127.0.0.1', () => {
        this.server?.off('error', onError);
        resolve();
      });
    });
    this.port = this.server.address().port;
    this.startedAt = new Date().toISOString();
    this.logger.info('proxy', 'بدأ الوكيل المحلي', { port: this.port, upstream: this.upstream?.host || null });
    this.emit('started', { port: this.port });
    return this.port;
  }

  isBlocked(hostname) {
    return this.blockingEnabled && hostMatches(hostname, this.blockedPatterns);
  }

  noteBlocked(host) {
    this.stats.blocked += 1;
    this.emit('blocked', { host, at: new Date().toISOString() });
  }

  track(socket) {
    this.stats.active += 1;
    socket.once('close', () => {
      this.stats.active = Math.max(0, this.stats.active - 1);
    });
    socket.on('data', (chunk) => {
      this.stats.bytesOut += chunk.length;
    });
  }

  upstreamConnect(targetHost, targetPort) {
    if (!this.upstream) return Promise.resolve(null);
    if (String(this.upstream.protocol).startsWith('socks')) {
      return connectSocks5({
        host: this.upstream.host,
        port: this.upstream.port,
        username: this.upstream.username,
        password: this.upstream.password,
        targetHost,
        targetPort,
      });
    }
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host: this.upstream.host, port: this.upstream.port });
      socket.setTimeout(10000);
      let settled = false;
      const fail = (error) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(error);
      };
      socket.once('error', fail);
      socket.once('timeout', () => fail(new Error('انتهت مهلة الوكيل')));
      socket.once('connect', () => {
        const auth = this.upstream.username
          ? `Proxy-Authorization: Basic ${Buffer.from(
              `${this.upstream.username}:${this.upstream.password}`
            ).toString('base64')}\r\n`
          : '';
        socket.write(`CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\n${auth}\r\n`);
        let buffer = '';
        const onData = (chunk) => {
          buffer += chunk.toString('latin1');
          const end = buffer.indexOf('\r\n\r\n');
          if (end === -1) {
            if (buffer.length > 8192) fail(new Error('استجابة وكيل غير صالحة'));
            return;
          }
          const statusLine = buffer.split('\r\n')[0] || '';
          const status = Number(statusLine.split(' ')[1] || 0);
          socket.off('data', onData);
          if (status < 200 || status >= 300) {
            fail(new Error(`رفض الوكيل الاتصال (${status || 'بدون رمز'})`));
            return;
          }
          settled = true;
          socket.setTimeout(0);
          const rest = buffer.slice(end + 4);
          if (rest) socket.unshift(Buffer.from(rest, 'latin1'));
          resolve(socket);
        };
        socket.on('data', onData);
      });
    });
  }

  async handleConnect(req, socket, head) {
    this.stats.requests += 1;
    const [host, portText] = String(req.url || '').split(':');
    const port = Number(portText || 443);
    if (!host) {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    if (this.isBlocked(host)) {
      this.noteBlocked(host);
      socket.end('HTTP/1.1 403 Forbidden\r\nX-Sitr-Blocked: 1\r\n\r\n');
      return;
    }
    let remote;
    try {
      remote = await this.upstreamConnect(host, port);
    } catch (error) {
      this.emit('upstream-error', { host, error: error.message });
      if (this.failClosed) {
        socket.end('HTTP/1.1 502 Bad Gateway\r\nX-Sitr-Killswitch: 1\r\n\r\n');
        return;
      }
      remote = null;
    }
    if (!remote) {
      remote = net.connect({ host, port });
      remote.once('error', () => {
        try {
          socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        } catch {
          /* ignore */
        }
      });
    }
    socket.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: Sitr\r\n\r\n');
    if (head?.length) remote.write(head);
    this.track(socket);
    remote.on('data', (chunk) => {
      this.stats.bytesIn += chunk.length;
    });
    socket.on('error', () => remote.destroy());
    remote.on('error', () => socket.destroy());
    socket.pipe(remote);
    remote.pipe(socket);
  }

  async handleHttp(req, res) {
    this.stats.requests += 1;
    let target;
    try {
      target = new URL(req.url);
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('طلب غير صالح');
      return;
    }
    if (this.isBlocked(target.hostname)) {
      this.noteBlocked(target.hostname);
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'x-sitr-blocked': '1' });
      res.end('محجوب بواسطة سِتر');
      return;
    }
    const port = Number(target.port || (target.protocol === 'https:' ? 443 : 80));
    let remote;
    try {
      remote = await this.upstreamConnect(target.hostname, port);
    } catch (error) {
      this.emit('upstream-error', { host: target.hostname, error: error.message });
      if (this.failClosed) {
        res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'x-sitr-killswitch': '1' });
        res.end('الاتصال محجوب: النفق غير متاح');
        return;
      }
      remote = null;
    }
    const headers = { ...req.headers };
    delete headers['proxy-connection'];
    if (remote) {
      // Relay the absolute request through an HTTP upstream.
      const relay = http.request(
        {
          host: this.upstream.host,
          port: this.upstream.port,
          method: req.method,
          path: target.href,
          headers,
        },
        (upstreamResponse) => {
          res.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
          upstreamResponse.pipe(res);
          upstreamResponse.on('data', (chunk) => {
            this.stats.bytesIn += chunk.length;
          });
        }
      );
      relay.on('error', () => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      req.pipe(relay);
      req.on('data', (chunk) => {
        this.stats.bytesOut += chunk.length;
      });
      return;
    }
    const forward = http.request(
      {
        host: target.hostname,
        port,
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers: { ...headers, host: target.host },
      },
      (upstreamResponse) => {
        res.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
        upstreamResponse.pipe(res);
        upstreamResponse.on('data', (chunk) => {
          this.stats.bytesIn += chunk.length;
        });
      }
    );
    forward.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('تعذّر الوصول إلى الهدف');
    });
    req.pipe(forward);
    req.on('data', (chunk) => {
      this.stats.bytesOut += chunk.length;
    });
  }

  async stop() {
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    for (const socket of this.sockets) {
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    }
    this.sockets.clear();
    await new Promise((resolve) => server.close(() => resolve()));
    this.port = 0;
    this.emit('stopped');
  }
}

module.exports = { LocalProxy, SEED_BLOCKLIST, hostMatches, connectSocks5 };
