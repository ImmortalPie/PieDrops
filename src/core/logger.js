'use strict';

const { EventEmitter } = require('events');

const MAX_LOG_ENTRIES = 250;

class Logger extends EventEmitter {
  constructor() {
    super();
    this.entries = [];
  }

  log(level, source, message, meta = null) {
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      level,
      source,
      message,
      meta,
    };

    this.entries.push(entry);
    if (this.entries.length > MAX_LOG_ENTRIES) {
      this.entries.shift();
    }

    const time = entry.timestamp.slice(11, 19);
    const prefix = `[${time}] [${level.toUpperCase()}] [${source}]`;
    if (level === 'error') {
      console.error(prefix, message);
    } else if (level === 'warn') {
      console.warn(prefix, message);
    } else {
      console.log(prefix, message);
    }

    this.emit('log', entry);
    return entry;
  }

  info(source, message, meta) {
    return this.log('info', source, message, meta);
  }

  success(source, message, meta) {
    return this.log('success', source, message, meta);
  }

  warn(source, message, meta) {
    return this.log('warn', source, message, meta);
  }

  error(source, message, meta) {
    return this.log('error', source, message, meta);
  }

  getRecent(limit = 120) {
    return this.entries.slice(-limit);
  }
}

module.exports = { Logger };
