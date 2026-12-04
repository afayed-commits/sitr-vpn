'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const LEVEL_WEIGHT = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * Application log: an in-memory ring buffer for the UI plus a size-capped
 * file on disk. Emits 'entry' so the renderer can tail it live.
 */
class Logger extends EventEmitter {
  constructor({ dir, maxEntries = 800, maxFileBytes = 2 * 1024 * 1024 }) {
    super();
    this.dir = dir;
    this.file = path.join(dir, 'sitr.log');
    this.entries = [];
    this.maxEntries = maxEntries;
    this.maxFileBytes = maxFileBytes;
    this.seq = 0;
    fs.mkdirSync(dir, { recursive: true });
    this.rotateIfNeeded();
  }

  rotateIfNeeded() {
    try {
      const stat = fs.statSync(this.file);
      if (stat.size > this.maxFileBytes) {
        fs.renameSync(this.file, `${this.file}.1`);
      }
    } catch {
      /* no file yet */
    }
  }

  write(level, scope, message, meta) {
    const entry = {
      id: ++this.seq,
      at: new Date().toISOString(),
      level: LEVEL_WEIGHT[level] ? level : 'info',
      scope,
      message: String(message),
      meta: meta === undefined ? undefined : meta,
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) this.entries.splice(0, this.entries.length - this.maxEntries);
    const metaText = entry.meta ? ` ${safeJson(entry.meta)}` : '';
    const line = `${entry.at} [${entry.level.toUpperCase()}] [${scope}] ${entry.message}${metaText}\n`;
    try {
      fs.appendFileSync(this.file, line, 'utf8');
    } catch {
      /* logging must never crash the app */
    }
    this.emit('entry', entry);
    if (process.env.SITR_VERBOSE === '1') process.stdout.write(line);
    return entry;
  }

  debug(scope, message, meta) {
    return this.write('debug', scope, message, meta);
  }

  info(scope, message, meta) {
    return this.write('info', scope, message, meta);
  }

  warn(scope, message, meta) {
    return this.write('warn', scope, message, meta);
  }

  error(scope, message, meta) {
    return this.write('error', scope, message, meta);
  }

  list({ level = 'debug', search = '', limit = 400 } = {}) {
    const min = LEVEL_WEIGHT[level] ?? 0;
    const needle = String(search || '').trim().toLowerCase();
    return this.entries
      .filter((entry) => LEVEL_WEIGHT[entry.level] >= min)
      .filter((entry) => {
        if (!needle) return true;
        return `${entry.scope} ${entry.message} ${entry.meta ? safeJson(entry.meta) : ''}`
          .toLowerCase()
          .includes(needle);
      })
      .slice(-limit)
      .reverse();
  }

  clear() {
    this.entries = [];
    try {
      fs.writeFileSync(this.file, '', 'utf8');
    } catch {
      /* ignore */
    }
  }
}

function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

module.exports = { Logger };
