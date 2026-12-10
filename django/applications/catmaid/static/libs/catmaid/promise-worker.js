(function (CATMAID) {

'use strict';

/**
 * Wrap a worker so that messages to it return a promise for the worker's
 * response. Workers respond with `[messageId, result]` or, to reject the
 * request, with `[messageId, undefined, error]`.
 *
 * If `abortable` is true, the worker also accepts `{abort: messageId}`
 * messages, which cancel a running request. Its promise is rejected right
 * away and a later response to it is ignored.
 */
CATMAID.PromiseWorker = class PromiseWorker {
  constructor(worker, {abortable = false} = {}) {
    this._worker = worker;
    this._nextMessageId = 0;
    this._callbacks = {};
    this.abortable = abortable;

    if (this._worker instanceof SharedWorker) {
      this._worker.port.onmessage = (e) => this.onMessage(e);
    } else {
      this._worker.onmessage = (e) => this.onMessage(e);
    }
    // this._worker.onerror = (error) => this.onError(error);
  }

  /**
   * Send a message to the worker. An optional `AbortSignal` cancels the
   * request in the worker, but only if the worker is abortable.
   */
  postMessage(message, {signal} = {}) {
    let messageId = this._nextMessageId++;

    return new Promise((resolve, reject) => {
      this._callbacks[messageId] = [resolve, reject];

      if (signal && this.abortable) {
        if (signal.aborted) {
          delete this._callbacks[messageId];
          reject(CATMAID.PromiseWorker.abortReason(signal));
          return;
        }
        let onAbort = () => {
          let callback = this._callbacks[messageId];
          if (!callback) return;
          delete this._callbacks[messageId];
          this._post({abort: messageId});
          callback[1](CATMAID.PromiseWorker.abortReason(signal));
        };
        signal.addEventListener('abort', onAbort, {once: true});
        this._callbacks[messageId].push(() => signal.removeEventListener('abort', onAbort));
      }

      this._post([messageId, message]);
    });
  }

  _post(data) {
    if (this._worker instanceof SharedWorker) {
      this._worker.port.postMessage(data);
    } else {
      this._worker.postMessage(data);
    }
  }

  onMessage(e) {
    let [messageId, message, error] = e.data;
    let callback = this._callbacks[messageId];
    // Responses to aborted requests are ignored.
    if (!callback) return;
    delete this._callbacks[messageId];
    let [resolve, reject, cleanup] = callback;
    if (cleanup) cleanup();
    if (error) {
      reject(error.name === 'AbortError' ?
          new DOMException(error.message, 'AbortError') :
          new CATMAID.Error(error.message));
    } else {
      resolve(message);
    }
  }

  terminate() {
    this._worker.terminate();
    for (let [, callback] of Object.entries(this._callbacks)) {
      if (callback[2]) callback[2]();
      callback[1]();
    }
    this._callbacks = {};
  }

  /**
   * Get the error an aborted signal should reject a request with.
   */
  static abortReason(signal) {
    return signal.reason !== undefined ? signal.reason :
        new DOMException('The request was aborted', 'AbortError');
  }

  /**
   * Whether an error is the result of an aborted request.
   */
  static isAbortError(error) {
    return !!error && error.name === 'AbortError';
  }
};

})(CATMAID);
