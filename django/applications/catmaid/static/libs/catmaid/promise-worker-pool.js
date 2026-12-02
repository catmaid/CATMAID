(function (CATMAID) {

'use strict';

/**
 * A pool of workers that are sent messages in order of priority.
 *
 * @param messagesPerWorker The number of messages a worker handles at the
 *                          same time. Workers that mostly wait for network
 *                          requests can handle more than one.
 */
CATMAID.PromiseWorkerPool = class PromiseWorkerPool {
  constructor(factory, minWorkers=2, maxWorkers=8, idleTime=300000, messagesPerWorker=1) {
    this._factory = factory;
    this._idle = new Set();
    this._busy = new Set();
    // Initialized workers and the number of messages they currently handle.
    this._load = new Map();
    this._messageQueue = [];
    this.minWorkers = minWorkers;
    this.maxWorkers = maxWorkers;
    this.idleTime = idleTime;
    this.messagesPerWorker = messagesPerWorker;
    this._idleTimeout = null;

    Array(this.minWorkers).fill().map(() => this.spawn());
  }

  size() {
    return this._busy.size + this._idle.size;
  }

  pruneIdle() {
    let skipped = this._busy.size;
    for (let worker of this._idle) {
      if (skipped < this.minWorkers) {
        skipped++;
        continue;
      }

      this._idle.delete(worker);
      this._load.delete(worker);
      worker.terminate();
    }
  }

  spawn() {
    let {worker, init} = this._factory();
    this._busy.add(worker);
    return init(worker).then(() => {
      this._load.set(worker, 0);
      return this._fill(worker);
    });
  }

  complete(worker) {
    this._load.set(worker, this._load.get(worker) - 1);
    return this._fill(worker);
  }

  /**
   * Send queued messages to a worker while it has capacity, or mark it as
   * idle if it has nothing to do.
   */
  _fill(worker) {
    while (this._messageQueue.length && this._load.get(worker) < this.messagesPerWorker) {
      this.dispatch(worker);
    }

    if (this._load.get(worker) === 0) {
      this._idle.add(worker);
      this._busy.delete(worker);
      window.clearTimeout(this._idleTimeout);
      this._idleTimeout = window.setTimeout(() => this.pruneIdle(), this.idleTime);
    }

    return worker;
  }

  /**
   * Get an initialized worker that can handle another message, preferring
   * idle workers.
   */
  _available() {
    if (this._idle.size) {
      return this._idle.values().next().value;
    }
    for (let worker of this._busy) {
      let load = this._load.get(worker);
      if (load !== undefined && load < this.messagesPerWorker) {
        return worker;
      }
    }
  }

  /**
   * Remove and return the queued message with the highest priority. Messages
   * with the same priority are dispatched in the order they were posted.
   */
  _takeNext() {
    let next = -1;
    let nextPriority = -Infinity;
    for (let i = 0; i < this._messageQueue.length; ++i) {
      let priority = this._messageQueue[i].options.priority || 0;
      if (priority > nextPriority) {
        next = i;
        nextPriority = priority;
      }
    }
    return next === -1 ? undefined : this._messageQueue.splice(next, 1)[0];
  }

  dispatch(worker) {
    let entry = this._takeNext();
    if (entry) {
      if (this._idle.has(worker)) {
        this._idle.delete(worker);
        this._busy.add(worker);
      }
      this._load.set(worker, this._load.get(worker) + 1);

      if (entry.cleanup) entry.cleanup();
      worker.postMessage(entry.message, {signal: entry.options.signal})
        .then(result => entry.resolve(result))
        .catch(error => entry.reject(error))
        .finally(() => this.complete(worker));
    }
  }

  /**
   * Send a message to the next available worker. Queued messages are
   * dispatched by priority (`options.priority`, higher first, default 0).
   * The priority is read when a message is dispatched, so it can still be
   * changed while the message is queued. If `options.signal` is aborted, a
   * queued message is removed from the queue and its promise is rejected. If
   * the message is already running and its worker is abortable, the worker is
   * asked to cancel it.
   */
  postMessage(message, options = {}) {
    let signal = options.signal;
    if (signal && signal.aborted) {
      return Promise.reject(CATMAID.PromiseWorker.abortReason(signal));
    }

    return new Promise((resolve, reject) => {
      let entry = {message, options, resolve, reject};

      if (signal) {
        let onAbort = () => {
          let index = this._messageQueue.indexOf(entry);
          if (index !== -1) {
            this._messageQueue.splice(index, 1);
            reject(CATMAID.PromiseWorker.abortReason(signal));
          }
        };
        signal.addEventListener('abort', onAbort, {once: true});
        entry.cleanup = () => signal.removeEventListener('abort', onAbort);
      }

      this._messageQueue.push(entry);

      let worker = this._available();
      if (worker) {
        this.dispatch(worker);
      } else if (this.size() < this.maxWorkers) {
        // The new worker takes the next message once it is initialized.
        this.spawn();
      }
    });
  }

  terminate() {
    window.clearTimeout(this._idleTimeout);
    for (let worker of this._busy) {
      worker.terminate();
    }
    for (let worker of this._idle) {
      worker.terminate();
    }
    for (let entry of this._messageQueue) {
      if (entry.cleanup) entry.cleanup();
      entry.reject();
    }
    this._idle.clear();
    this._busy.clear();
    this._load.clear();
    this._messageQueue = [];
  }
};

})(CATMAID);
