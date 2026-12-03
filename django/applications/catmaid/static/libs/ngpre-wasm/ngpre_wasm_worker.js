importScripts('ngpre_wasm.js');
// // The worker can be directly initialized like this, but prefer to
// // use the WebAssembly.Module already loaded in CATMAID and passed
// // in the initialization method.
// let promiseReady = wasm_bindgen({module_or_path: 'ngpre_wasm_bg.wasm'}).then(() => wasm_bindgen);

// // Cannot do this yet because browsers do not support `{type: 'module'}`
// // workers.
// let promiseReady = import('ngpre_wasm.js')
//   .then(ngprewasm => ngprewasm
//     .default('ngpre_wasm_bg.wasm')
//     .then(() => ngprewasm));

let promiseReady;
let promiseReader;

// Abort controllers of block requests that are currently running, by message ID.
let runningRequests = new Map();

/**
 * Must destructure blocks here so that their data buffers are transferable
 * and therefore zero-copy.
 */
function desBlock(block, withGridPosition) {
  let des = {
    etag: block.get_etag(),
    // We receive [x, y, z, ch] as size and expect only a single
    // channel at the moment.
    size: block.get_size().slice(0, 3),
  };
  if (withGridPosition) {
    des.gridPosition = block.get_grid_position();
  }
  // Needs to be last, due to the block being consumed (into)
  des.data = block.into_data();
  return des;
}

/**
 * Bundles are returned in a flattened version of a nested array, so we must
 * recreate the nested array manually.
 */
function unflattenBundles(raw_bundles) {
  return raw_bundles.reduce((o, c) => {
    if (o.count === 0) {
      // Add new bundle
      o.count = Number(c);
      o.target.push([]);
    } else if (o.coord) {
      // Add BigInt dimension to current coordinate
      o.coord.push(c);
      if (o.coord.length == 3) {
        // Is already added to bundle below
        o.coord = null;
        o.count -= 1;
      }
    } else {
      // Add new coordinate array to current bundle and add first BigInt
      // dimension.
      o.coord = [c];
      o.target[o.target.length - 1].push(o.coord);
    }
    return o;
  }, {
    target: [],
    coord: null,
    count: 0,
  }).target;
}

/**
 * Run a read with a copy of the reader that uses the passed in abort signal
 * and fetch priority. Aborted reads return no blocks, so they are rejected.
 */
function read(signal, fetchPriority, readFn) {
  return promiseReader.then(r => {
    let requestReader = r.with_request_init({
      signal,
      priority: fetchPriority || 'auto',
    });
    // The request references the reader, so it can only be freed afterwards.
    return readFn(requestReader)
      .finally(() => requestReader.free())
      .then(result => {
        if (signal.aborted) {
          for (let block of [].concat(result)) {
            if (block && block.free) block.free();
          }
          throw new DOMException('Block request aborted', 'AbortError');
        }
        return result;
      });
  });
}

onmessage = function(e) {
  // Abort requests don't use the regular [messageId, message] format.
  if (!Array.isArray(e.data)) {
    let controller = runningRequests.get(e.data.abort);
    if (controller) {
      controller.abort();
    }
    return;
  }

  let [messageId, message] = e.data;

  if (message.type === 'init') {
    promiseReady = wasm_bindgen({module_or_path: message.wasmModule}).then(() => wasm_bindgen);
    promiseReader = promiseReady
      .then(ngprewasm => ngprewasm.NgPreHTTPFetch.open(message.rootURL, message.fetchOptions));
    promiseReader.then(() => postMessage([messageId, true]));
    return;
  }

  // This does not work because:
  // - This wasm instance does not share memory with the sender instance.
  // - Even when it does, this requires custom rustc parameters. See the
  //   wasm_bindgen parallel raytracer example for details.
  // let dataAttrs = wasm_bindgen.DatasetAttributes.__wrap(dataAttrsPtr.ptr);
  // Instead, use JSON serialization.
  let dataAttrs = wasm_bindgen.DatasetAttributes.from_json(message.dataAttrs);

  let controller = new AbortController();
  runningRequests.set(messageId, controller);

  let request;
  if (message.type === 'readBlocks') {
    request = read(controller.signal, message.fetchPriority, r =>
        r.read_blocks_with_etag(message.path, dataAttrs, message.gridCoords))
      .then(blocks => {
        const loadedBlocks = [];
        for (let block of blocks) {
          if (block) {
            loadedBlocks.push(desBlock(block, true));
          }
        }
        postMessage([messageId, loadedBlocks], loadedBlocks.map(b => b.data.buffer));
      });
  } else if (message.type === 'bundles') {
    request = read(controller.signal, message.fetchPriority, r =>
        r.get_optimized_request_bundles(message.path, dataAttrs, message.gridCoords))
      .then(raw_bundles => postMessage([messageId, unflattenBundles(raw_bundles)]));
  } else {
    request = read(controller.signal, message.fetchPriority, r =>
        r.read_block_with_etag(message.path, dataAttrs, message.blockCoord))
      .then(block => {
        if (block) {
          let des = desBlock(block, false);
          postMessage([messageId, des], [des.data.buffer]);
        } else {
          postMessage([messageId, block]);
        }
      });
  }

  request
    .catch(error => {
      // Errors are reported as a third element, so that the sender can
      // reject the request.
      let name = controller.signal.aborted ? 'AbortError' : (error && error.name) || 'Error';
      postMessage([messageId, undefined, {name, message: String(error)}]);
    })
    .finally(() => {
      runningRequests.delete(messageId);
      // The request references the dataset attributes too.
      dataAttrs.free();
    });
};
