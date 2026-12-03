importScripts('n5_wasm.js');
// // The worker can be directly initialized like this, but prefer to
// // use the WebAssembly.Module already loaded in CATMAID and passed
// // in the initialization method.
// let promiseReady = wasm_bindgen({module_or_path: 'n5_wasm_bg.wasm'}).then(() => wasm_bindgen);

// // Cannot do this yet because browsers do not support `{type: 'module'}`
// // workers.
// let promiseReady = import('n5_wasm.js')
//   .then(n5wasm => n5wasm
//     .default('n5_wasm_bg.wasm')
//     .then(() => n5wasm));

let promiseReady;
let promiseReader;

// Abort controllers of block requests that are currently running, by message ID.
let runningRequests = new Map();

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

  if (message.length == 3) {
    // Initialization, with the fetch options of the mirror (e.g. credentials).
    let [wasmModule, rootPath, fetchOptions] = message;
    promiseReady = wasm_bindgen({module_or_path: wasmModule}).then(() => wasm_bindgen);
    promiseReader = promiseReady
      .then(n5wasm => n5wasm.N5HTTPFetch.open(rootPath, fetchOptions));
    promiseReader.then(() => postMessage([messageId, true]));
  } else {
    let [path, dataAttrsPtr, blockCoord, fetchPriority] = message;

    // This does not work because:
    // - This wasm instance does not share memory with the sender instance.
    // - Even when it does, this requires custom rustc parameters. See the
    //   wasm_bindgen parallel raytracer example for details.
    // let dataAttrs = wasm_bindgen.DatasetAttributes.__wrap(dataAttrsPtr.ptr);
    // Instead, use JSON serialization.
    let dataAttrs = wasm_bindgen.DatasetAttributes.from_json(dataAttrsPtr);

    let controller = new AbortController();
    runningRequests.set(messageId, controller);

    promiseReader
      .then(r => {
        let requestReader = r.with_request_init({
          signal: controller.signal,
          priority: fetchPriority || 'auto',
        });
        // The request doesn't reference the reader, so it can be freed now.
        let request = requestReader.read_block_with_etag(path, dataAttrs, blockCoord);
        requestReader.free();
        return request;
      })
      .then(block => {
        if (block) {
          // Must destructure the block here so that the data buffer is
          // transferrable and therefore zero-copy.
          let desBlock = {
            etag: block.get_etag(),
            size: block.get_size(),
            data: block.into_data(),
          };
          postMessage([messageId, desBlock], [desBlock.data.buffer]);
        } else {
          postMessage([messageId, block]);
        }
      })
      .catch(error => {
        // Errors are reported as a third element, so that the sender can
        // reject the request.
        let name = controller.signal.aborted ? 'AbortError' : (error && error.name) || 'Error';
        postMessage([messageId, undefined, {name, message: String(error)}]);
      })
      .finally(() => {
        runningRequests.delete(messageId);
        dataAttrs.free();
      });
  }
};
