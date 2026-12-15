// Classic module Web Worker entry for the stronger chess search.
//
// Incoming message:  { id, fen | position, options }
// Outgoing message:  { id, type: 'result', result }
//                 or { id, type: 'error', error }
//
// The worker listener is only installed when running inside a Worker-like
// global scope (has postMessage and no document), so importing this module in
// Node tests or on the main thread does not crash or hijack window messaging.

import { parseFen, startingPosition } from './chessRules.js';
import { searchPosition } from './chessSearch.js';

export function processWorkerMessage(data) {
  const id = data && data.id !== undefined ? data.id : null;
  try {
    if (!data || typeof data !== 'object') {
      throw new Error('Invalid worker message: expected an object');
    }
    let position;
    if (data.position && typeof data.position === 'object' && data.position.board) {
      position = data.position;
    } else if (typeof data.position === 'string') {
      position = parseFen(data.position);
    } else if (typeof data.fen === 'string') {
      position = parseFen(data.fen);
    } else {
      throw new Error('Invalid worker message: expected fen or position');
    }
    const options =
      data.options && typeof data.options === 'object' ? data.options : {};
    const result = searchPosition(position, options);
    return { id, type: 'result', result };
  } catch (error) {
    return {
      id,
      type: 'error',
      error: error && error.message ? error.message : String(error)
    };
  }
}

const workerScope = typeof self !== 'undefined' ? self : null;
if (
  workerScope &&
  typeof workerScope.postMessage === 'function' &&
  typeof workerScope.document === 'undefined'
) {
  workerScope.onmessage = function onMessage(event) {
    const data = event && Object.prototype.hasOwnProperty.call(event, 'data') ? event.data : event;
    const response = processWorkerMessage(data);
    workerScope.postMessage(response);
  };
}

// Re-exported so a non-worker caller can still use a default position helper
// without reaching into chessRules.js directly.
export { startingPosition };
