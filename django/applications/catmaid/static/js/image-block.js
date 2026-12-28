(function (CATMAID) {

  "use strict";

  var ImageBlock = {};

  ImageBlock.CacheManager = class CacheManager {
    constructor() {
      this.caches = new Map();
    }

    get(source, capacity) {
      let cache = this.caches.get(source.id);

      if (!cache) {
        cache = new ImageBlock.Cache(source, capacity);
        this.caches.set(source.id, cache);
      }

      return cache;
    }

    /**
     * Apply a changed default capacity to all caches right away, rather than
     * the next time their layers are drawn.
     */
    updateCapacities() {
      for (let cache of this.caches.values()) cache.updateCapacity();
    }
  };

  ImageBlock.GlobalCacheManager = new ImageBlock.CacheManager();

  ImageBlock.Cache = class Cache {
    /**
     * @param {Object} source   The image block source to cache blocks of.
     * @param {Number} capacity (optional) How many bytes of blocks to cache.
     *                          By default, this follows the user's settings.
     */
    constructor(source, capacity = undefined) {
      this.source = source;
      this.capacity = capacity;
      // Keys of the blocks each layer currently shows, by layer.
      this._shownBlocks = new Map();
      this._cache = new CATMAID.LRUCache(this.regularCapacity());
      this._cache.isProtected = blockKey => this._isShown(blockKey);
      this._cache.entrySize = ImageBlock.Cache.sizeOfBlock;
      this._stateIDs = new Map();
      this._dirty = new Set();
      // Blocks that must not be evicted, e.g. because they contain changes
      // that haven't been stored yet, by block key.
      this._pinned = new Map();

      // Running block requests (`BlockRequest`), by block key. A combined
      // request for multiple blocks is listed under each of its blocks.
      this._requests = new Map();

      this._cache.on(CATMAID.LRUCache.EVENT_EVICTED, this._onBlockEviction, this);
      CATMAID.asEventSource(this);

      // Queued coordinates are [zoomLevel, x, y, z, options], see readBlock().
      this.queue = new CATMAID.MultiQueueDispatcher(
        this.source.prefersCombinedRequests() ?
            // Assume same zoom level and options, all coordinates of a queue
            // share them.
            coords => this.readBlocks(coords[0][0], coords, coords[0][4]).catch(ignoreAbortError) :
            coord => this.readBlock(...coord).catch(ignoreAbortError),
        4,
        () => this._requests.size,
        this.source.prefersCombinedRequests(),
        // Filter function that will only allow set requests of same zoom level
        // as last coord in queue.
        (coord, i, coords) => coord[0] === coords[coords.length - 1][0]
      );
    }

    /**
     * Read multiple blocks of one zoom level with a single source request,
     * e.g. to populate the cache. Cached blocks are skipped and blocks that
     * are already requested use their running request.
     *
     * @param {Object} options (optional) The `priority` and `signal` of the
     *                         reads, see `readBlock()`. The source request is
     *                         only canceled once no read of any of its blocks
     *                         is left.
     * @returns {Promise} Resolves once all blocks are loaded. Rejects with an
     *                    `AbortError` if aborted.
     */
    readBlocks(zoomLevel, blockCoords, {priority = ImageBlock.Cache.PRIORITY_VIEW, signal} = {}) {
      if (!CATMAID.tools.isFn(this.source.readBlocks)) {
        return Promise.resolve();
      }

      if (signal && signal.aborted) {
        return Promise.reject(CATMAID.PromiseWorker.abortReason(signal));
      }

      // Uncached blocks that aren't requested yet, by block key.
      let toRequest = new Map();
      let readers = [];
      for (let coord of blockCoords) {
        let blockKey = [coord[0], coord[1], coord[2], coord[3]].join('/');
        if (this._cache.has(blockKey) || this._pinned.has(blockKey)) continue;
        let request = this._requests.get(blockKey);
        if (request) {
          request.priority = Math.max(request.priority, priority);
          readers.push(request.addReader(blockKey, signal));
        } else {
          toRequest.set(blockKey, coord);
        }
      }

      if (toRequest.size > 0) {
        let request = new BlockRequest(priority, () => this._removeRequest(request));
        // The request is passed on as options, so that sources can use its
        // current priority and its signal.
        let promise = this.source.readBlocks(zoomLevel, Array.from(toRequest.values()), request)
          .then(blockData => {
            let blocks = new Map();
            for (let blockEntry of blockData) {
              if (!blockEntry) continue;
              let {block, etag, gridPosition} = blockEntry;
              if (!block || !etag || !gridPosition) continue;
              let blockKey = [zoomLevel, ...gridPosition].join('/');
              this._stateIDs.set(blockKey, etag);
              this._cache.set(blockKey, block);
              blocks.set(blockKey, block);
            }
            return blocks;
          })
          .finally(() => this._settleRequest(request));

        for (let blockKey of toRequest.keys()) {
          request.blocks.set(blockKey, promise.then(blocks => blocks.get(blockKey)));
          this._requests.set(blockKey, request);
          readers.push(request.addReader(blockKey, signal));
        }
      }

      return Promise.all(readers);
    }

    /**
     * Read a block from the cache or, if it isn't cached, from the source.
     * Concurrent reads of the same block share one source request.
     *
     * @param {Object} options (optional) The `priority` of the read (default:
     *                         `Cache.PRIORITY_VIEW`) and an `AbortSignal`
     *                         (`signal`) to cancel it. The source request is
     *                         only canceled once all reads that share it are
     *                         aborted, and its priority is the highest of
     *                         theirs. Reads without signal can't be canceled.
     * @returns {Promise} Resolves with the block. Rejects with an
     *                    `AbortError` if aborted.
     */
    readBlock(zoomLevel, x, y, z, {priority = ImageBlock.Cache.PRIORITY_VIEW, signal} = {}) {
      let blockKey = [zoomLevel, x, y, z].join('/');
      let block = this._pinned.get(blockKey) || this._cache.get(blockKey);

      if (block) {
        return Promise.resolve(block);
      }

      // Blocks that don't exist in the source are cached as undefined, so that
      // they aren't requested again.
      if (this._cache.has(blockKey)) {
        return Promise.resolve(block);
      }

      if (signal && signal.aborted) {
        return Promise.reject(CATMAID.PromiseWorker.abortReason(signal));
      }

      // The block can also be part of a running combined request.
      let request = this._requests.get(blockKey);
      if (request) {
        request.priority = Math.max(request.priority, priority);
      } else {
        // Aborted requests can't be shared anymore.
        request = new BlockRequest(priority, () => this._removeRequest(request));
        this._requests.set(blockKey, request);
        // The request is passed on as options, so that sources can use its
        // current priority and its signal.
        request.blocks.set(blockKey, this.source.readBlock(zoomLevel, x, y, z, request)
            .then(block_data => {
              if (!block_data) return undefined;
              const {block, etag} = block_data;
              this._stateIDs.set(blockKey, etag);
              this._cache.set(blockKey, block);
              return block;
            })
            .finally(() => this._settleRequest(request)));
      }

      return request.addReader(blockKey, signal);
    }

    _removeRequest(request) {
      for (let blockKey of request.blocks.keys()) {
        if (this._requests.get(blockKey) === request) {
          this._requests.delete(blockKey);
        }
      }
    }

    _settleRequest(request) {
      request.settle();
      this._removeRequest(request);
      this.queue.dispatch();
    }

    /**
     * Abort all block requests that have no readers anymore right away rather
     * than after `UNUSED_REQUEST_ABORT_DELAY`, e.g. when a layer is closed.
     */
    abortUnused() {
      for (let request of new Set(this._requests.values())) {
        request.abortIfUnused();
      }
    }

    /**
     * Set the blocks a layer currently shows. They stay in the cache until the
     * layer shows other blocks, so that e.g. prefetched blocks can't replace
     * them. If they need much memory, the cache grows to have room for as much
     * again (at most its regular capacity), e.g. for a neighboring view.
     *
     * @param {Object}   layer       The layer that shows the blocks.
     * @param {Number[]} blockCoords A list of [zoomLevel, x, y, z] coordinates,
     *                               empty if the layer shows no blocks anymore.
     */
    setShownBlocks(layer, blockCoords) {
      if (blockCoords.length > 0) {
        this._shownBlocks.set(layer, new Set(blockCoords.map(c => c.join('/'))));
      } else {
        this._shownBlocks.delete(layer);
      }
      this.updateCapacity();
    }

    /**
     * The memory for cached blocks in bytes, regardless of the shown blocks.
     */
    regularCapacity() {
      return this.capacity === undefined ?
          ImageBlock.Cache.defaultCapacity() : this.capacity;
    }

    /**
     * Adjust the cache to its regular capacity and the size of the shown
     * blocks, and evict blocks that don't fit in anymore.
     *
     * @returns {Number} How many bytes there are for blocks that aren't shown.
     */
    updateCapacity() {
      let capacity = this.regularCapacity();
      let shownSize = 0;
      for (let blockKey of new Set([...this._shownBlocks.values()].flatMap(keys => [...keys]))) {
        shownSize += this._expectedSize(blockKey);
      }
      this._cache.capacity = Math.max(capacity, shownSize + Math.min(shownSize, capacity));
      this._cache.removeExcessItems();
      return this._cache.capacity - shownSize;
    }

    /**
     * Get the first blocks of a list that fit into the cache together, in
     * addition to the shown ones.
     *
     * @param {Number[]} blockCoords A list of [zoomLevel, x, y, z] coordinates,
     *                               the most important ones first.
     */
    selectFitting(blockCoords) {
      // Sizes are known better now than when the shown blocks were set.
      let available = this.updateCapacity();
      let counted = new Set();
      let end = blockCoords.findIndex(coord => {
        let blockKey = coord.join('/');
        if (counted.has(blockKey) || this._isShown(blockKey)) return false;
        counted.add(blockKey);
        available -= this._expectedSize(blockKey);
        return available < 0;
      });
      return end === -1 ? blockCoords : blockCoords.slice(0, end);
    }

    /**
     * The size of a block in bytes. Blocks that aren't cached are expected to
     * exist and to be complete, which is the most they can need.
     */
    _expectedSize(blockKey) {
      let size = this._cache.sizeOf(blockKey);
      if (size !== undefined) return size;
      let zoomLevel = Number(blockKey.split('/', 1)[0]);
      // The data type is unknown until the source is ready.
      let [bits] = (this.source.dataType() || 'uint8').match(/\d+$/);
      let nVoxels = this.source.blockSize(zoomLevel).reduce((n, s) => n * Number(s), 1);
      return ImageBlock.Cache.ENTRY_SIZE + nVoxels * Number(bits) / 8;
    }

    _isShown(blockKey) {
      for (let blockKeys of this._shownBlocks.values()) {
        if (blockKeys.has(blockKey)) return true;
      }
      return false;
    }

    /**
     * Whether a block is cached.
     */
    has(zoomLevel, x, y, z) {
      let blockKey = [zoomLevel, x, y, z].join('/');
      return this._pinned.has(blockKey) || this._cache.has(blockKey);
    }

    /**
     * Get a block if it is cached, without loading it.
     */
    getCached(zoomLevel, x, y, z) {
      let blockKey = [zoomLevel, x, y, z].join('/');
      return this._pinned.get(blockKey) || this._cache.get(blockKey);
    }

    /**
     * The state identifier (e.g. ETag) of the cached version of a block.
     * Undefined if the block isn't cached or doesn't exist in the source.
     */
    getStateID(zoomLevel, x, y, z) {
      return this._stateIDs.get([zoomLevel, x, y, z].join('/'));
    }

    setStateID(zoomLevel, x, y, z, stateID) {
      this._stateIDs.set([zoomLevel, x, y, z].join('/'), stateID);
    }

    /**
     * Whether a block is currently requested from the source.
     */
    isLoading(zoomLevel, x, y, z) {
      let blockKey = [zoomLevel, x, y, z].join('/');
      return this._requests.has(blockKey);
    }

    /**
     * Wait for a running request of a block without keeping it alive.
     *
     * @returns {Promise} Resolves once the request is done, also if it failed
     *                    or was aborted, or right away if there is none.
     */
    whenLoaded(zoomLevel, x, y, z) {
      let blockKey = [zoomLevel, x, y, z].join('/');
      let request = this._requests.get(blockKey);
      if (!request) return Promise.resolve();
      return request.blocks.get(blockKey).then(() => {}, () => {});
    }

    /**
     * Replace a block in the cache and redraw it in all layers that show it.
     *
     * @param {Object} options (optional) If `pin` is true (default), the block
     *                         isn't evicted until it is unpinned.
     */
    setBlock(zoomLevel, x, y, z, block, {pin = true} = {}) {
      let blockKey = [zoomLevel, x, y, z].join('/');

      if (pin) {
        this._dirty.add(blockKey);
        this._pinned.set(blockKey, block);
      }
      this._cache.set(blockKey, block);

      this.blockChanged(zoomLevel, x, y, z);
    }

    /**
     * Let layers know that a cached block changed, e.g. after it was edited
     * in place.
     */
    blockChanged(zoomLevel, x, y, z) {
      let block = this.getCached(zoomLevel, x, y, z);
      this.trigger(
          ImageBlock.Cache.EVENT_BLOCK_CHANGED,
          {zoomLevel, x, y, z, block});
    }

    /**
     * Keys ("zoomLevel/x/y/z") of all cached blocks.
     */
    cachedBlockKeys() {
      let keys = new Set(this._pinned.keys());
      this._cache.forEachEntry(entry => keys.add(entry.key));
      return keys;
    }

    /**
     * Allow a pinned block to be evicted again.
     */
    unpin(zoomLevel, x, y, z) {
      let blockKey = [zoomLevel, x, y, z].join('/');
      this._dirty.delete(blockKey);
      this._pinned.delete(blockKey);
    }

    /**
     * Remove a block from the cache, so that it is loaded again from the
     * source next time it is needed. Layers showing it are updated.
     */
    evict(zoomLevel, x, y, z) {
      let blockKey = [zoomLevel, x, y, z].join('/');
      this._dirty.delete(blockKey);
      this._pinned.delete(blockKey);
      this._stateIDs.delete(blockKey);
      this._cache.delete(blockKey);
      this.trigger(
          ImageBlock.Cache.EVENT_BLOCK_CHANGED,
          {zoomLevel, x, y, z, block: undefined});
    }

    evictAll() {
      this._cache.evictAll();
    }

    _onBlockEviction(key, block) {
      // Pinned blocks stay available, and so does their state.
      if (this._pinned.has(key)) return;

      let stateID = this._stateIDs.get(key);
      this._stateIDs.delete(key);

      if (this._dirty.delete(key)) {
        let [zoomLevel, x, y, z] = key.split('/');
        this.trigger(
            ImageBlock.Cache.EVENT_DIRTY_BLOCK_EVICTED,
            {zoomLevel, x, y, z, stateID, block});
      }
    }
  };

  // In MB, like the setting
  ImageBlock.Cache.DEFAULT_CAPACITY = 512;

  // A rough estimate of what an entry in the cache needs in addition to the data
  // of its block, in bytes. This limits how many missing blocks are remembered.
  ImageBlock.Cache.ENTRY_SIZE = 1024;

  /**
   * The memory a cached block needs in bytes.
   *
   * @param {nj.NdArray} block The block, undefined if it is missing.
   */
  ImageBlock.Cache.sizeOfBlock = function (block) {
    if (!block) return ImageBlock.Cache.ENTRY_SIZE;
    let data = block.selection.data;
    // NumJs uses regular arrays if no data type is given.
    let size = ArrayBuffer.isView(data) ? data.byteLength : 8 * data.length;
    return ImageBlock.Cache.ENTRY_SIZE + size;
  };

  /**
   * The capacity in bytes of caches without explicit capacity: the user's
   * setting, if it is valid.
   */
  ImageBlock.Cache.defaultCapacity = function () {
    let settings = CATMAID.StackLayer.Settings.session;
    let capacity = settings ? Math.floor(settings.image_block_cache_memory) : NaN;
    return 1024 * 1024 * (capacity >= 1 && Number.isFinite(capacity) ?
        capacity : ImageBlock.Cache.DEFAULT_CAPACITY);
  };

  // Blocks that are needed for the current view are loaded before blocks that
  // are only prefetched. Requests that nobody needs anymore have the lowest
  // priority until they are aborted.
  ImageBlock.Cache.PRIORITY_UNUSED = -1;
  ImageBlock.Cache.PRIORITY_PREFETCH = 0;
  ImageBlock.Cache.PRIORITY_VIEW = 1;
  // Coarse blocks shown while a view loads are needed before its blocks.
  ImageBlock.Cache.PRIORITY_PREVIEW = 2;

  // Time in ms a block request for a view without readers is kept before it is
  // aborted. Such requests are often needed again soon (e.g. when browsing
  // quickly) or are almost done. Aborting them right away would waste them, and
  // idle workers can still use the time to fill the cache. Prefetch requests
  // without readers are aborted right away.
  ImageBlock.Cache.UNUSED_REQUEST_ABORT_DELAY = 500;

  /**
   * A source request for one or more blocks, shared by all reads of these
   * blocks. It is aborted once all its abortable readers are aborted, unless
   * it also has a reader that can't be aborted. Until then, the request has
   * the lowest priority and new readers can still use it.
   */
  class BlockRequest {
    constructor(priority, onAbort) {
      this.priority = priority;
      this._controller = new AbortController();
      this.signal = this._controller.signal;
      this._onAbort = onAbort;
      this._abortableReaders = 0;
      this._pinned = false;
      this._abortTimeout = null;
      // Promises for the requested blocks, by block key.
      this.blocks = new Map();
    }

    _abort() {
      this._abortTimeout = null;
      this._onAbort();
      this._controller.abort();
    }

    _scheduleAbort() {
      // Requests that only prefetch blocks are aborted right away, so that
      // they don't take bandwidth from blocks that are needed for a view.
      if (this.priority < ImageBlock.Cache.PRIORITY_VIEW) {
        this._abort();
        return;
      }
      this.priority = ImageBlock.Cache.PRIORITY_UNUSED;
      this._abortTimeout = window.setTimeout(() => this._abort(),
          ImageBlock.Cache.UNUSED_REQUEST_ABORT_DELAY);
    }

    abortIfUnused() {
      if (this._abortTimeout !== null) {
        window.clearTimeout(this._abortTimeout);
        this._abort();
      }
    }

    /**
     * Called once the request is done.
     */
    settle() {
      window.clearTimeout(this._abortTimeout);
      this._abortTimeout = null;
    }

    addReader(blockKey, signal) {
      // A new reader keeps a request alive that is about to be aborted.
      this.settle();

      let promise = this.blocks.get(blockKey);
      if (!signal) {
        this._pinned = true;
        return promise;
      }

      this._abortableReaders++;
      return new Promise((resolve, reject) => {
        let abort = () => {
          reject(CATMAID.PromiseWorker.abortReason(signal));
          this._abortableReaders--;
          if (this._abortableReaders === 0 && !this._pinned) {
            this._scheduleAbort();
          }
        };
        signal.addEventListener('abort', abort, {once: true});
        promise
          .then(resolve, reject)
          .finally(() => signal.removeEventListener('abort', abort));
      });
    }
  }

  function ignoreAbortError(error) {
    if (!CATMAID.PromiseWorker.isAbortError(error)) {
      throw error;
    }
  }

  ImageBlock.Cache.EVENT_BLOCK_CHANGED = 'imageblock_cache_event_block_changed';
  ImageBlock.Cache.EVENT_DIRTY_BLOCK_EVICTED = 'imageblock_cache_event_dirty_block_evicted';

  CATMAID.BlockCoordBounds = class BlockCoordBounds {
    constructor(min, max) {
      // Inclusive.
      this.min = min;
      // Inclusive.
      this.max = max;
    }

    list() {
      let current = this.min.slice();
      let coords = [];

      if (this.min.some((m, i) => m > this.max[i])) return coords;

      while (!CATMAID.tools.arraysEqual(current, this.max)) {
        coords.push(current.slice());
        for (var ind = 0; ind < current.length; ind++) {
          current[ind] += 1;
          if (current[ind] > this.max[ind]) {
            current[ind] = this.min[ind];
          } else {
            break;
          }
        }
      }

      coords.push(current);

      return coords;
    }

    contains(coord) {
      return coord.every((c, i) => this.min[i] <= c && c <= this.max[i]);
    }

    intersect(other) {
      this.min = this.min.map((m, i) => Math.max(m, other.min[i]));
      this.max = this.max.map((m, i) => Math.min(m, other.max[i]));
    }

    clampToSource(source) {
      let zoomLevel = this.min[0];
      let sourceBounds = source.blockCoordBounds(zoomLevel);
      if (!sourceBounds) {
        // Make this an empty interval.
        this.max = this.min.map(i => i - 1);
        return;
      }
      sourceBounds.min.unshift(zoomLevel);
      sourceBounds.max.unshift(zoomLevel);
      this.intersect(sourceBounds);
    }
  };

  ImageBlock.Prefetch = {Policies: {}};

  ImageBlock.Prefetch.PrefetchPolicy = class PrefetchPolicy {
    static coordinatesFor(imageBlockLayer, scaledStackPosition) {
      throw new CATMAID.NotImplementedError();
    }

    static description() {
      throw new CATMAID.NotImplementedError();
    }
  };

  /**
   * Prefetch slabs neighboring the current slab along the viewer's z-axis.
   */
  ImageBlock.Prefetch.Policies.NormalNeighboringSlabs = class NormalNeighboringSlabs {
    static coordinatesFor(imageBlockLayer, scaledStackPosition) {
      let prefetchBounds = [];
      [imageBlockLayer.blockCoordsForLocation(scaledStackPosition)]
        .map(bounds => [bounds.min, bounds.max]
          .map(([s, ...c]) => [s, ...CATMAID.tools.permute(c, imageBlockLayer.dimPerm)]))
        .forEach(([[mins, minx, miny, minz], [maxs, maxx, maxy, maxz]]) => {
          prefetchBounds.push([[mins, minx, miny, minz + 1], [maxs, maxx, maxy, maxz + 1]]);
          prefetchBounds.push([[mins, minx, miny, minz - 1], [maxs, maxx, maxy, maxz - 1]]);
        });
      let prefetch = prefetchBounds
        .map(bounds => bounds
          .map(([s, ...c]) => [s, ...CATMAID.tools.permute(c, imageBlockLayer.recipDimPerm)]))
        .map(([min, max]) => {
          let bounds = new CATMAID.BlockCoordBounds(min, max);
          bounds.clampToSource(imageBlockLayer.tileSource);
          return bounds;
        })
        .reduce((prefetch, bounds) => {prefetch.push(...bounds.list()); return prefetch;}, []);

      return prefetch;
    }

    static description() {
      return 'Prefetch blocks along the orthogonal axis';
    }
  };

  /**
   * Prefetch the current view zoomed in to the next level.
   */
  ImageBlock.Prefetch.Policies.ZoomIn = class ZoomIn {
    static coordinatesFor(imageBlockLayer, scaledStackPosition) {
      let nextZoom = scaledStackPosition.s - 1;
      if (nextZoom < 0) return [];

      let sv = imageBlockLayer.stackViewer;
      let pc = sv.projectCoordinates();
      let stack = imageBlockLayer.stack;
      let ps = stack.stackToProjectSMP(nextZoom);
      let ssp = {
        xc: Math.floor(stack.projectToUnclampedStackX(pc.z, pc.y, pc.x)
          / Math.pow(2, stack.projectToStackSX(ps)) - sv.viewWidth / 2),
        yc: Math.floor(stack.projectToUnclampedStackY(pc.z, pc.y, pc.x)
          / Math.pow(2, stack.projectToStackSY(ps)) - sv.viewHeight / 2),
        z: stack.projectToUnclampedStackZ(pc.z, pc.y, pc.x),
        s: stack.projectToStackSMP(ps)
      };
      let viewBounds = imageBlockLayer.blockCoordsForLocation(ssp);
      viewBounds.clampToSource(imageBlockLayer.tileSource);

      let prefetch = viewBounds.list();
      return prefetch;
    }

    static description() {
      return 'Prefetch the current view zoomed in to the next level';
    }
  };

  /**
   * Prefetch blocks on the plane neighboring the view.
   */
  ImageBlock.Prefetch.Policies.PlanarNeighboringBorder = class PlanarNeighboringBorder {
    static coordinatesFor(imageBlockLayer, scaledStackPosition) {
      let prefetch = [];
      let bounds = imageBlockLayer.blockCoordsForLocation(scaledStackPosition);
      let [min, max] = [bounds.min, bounds.max]
        .map(([s, ...c]) => [s, ...CATMAID.tools.permute(c, imageBlockLayer.dimPerm)]);

      for (var x = min[1] - 1; x <= max[1] + 1; x++) {
        prefetch.push([min[0], x, min[2] - 1, min[3]]);
        prefetch.push([max[0], x, max[2] + 1, max[3]]);
      }
      for (var y = min[2] - 1; y <= max[2] + 1; y++) {
        prefetch.push([min[0], min[1] - 1, y, min[3]]);
        prefetch.push([max[0], max[1] + 1, y, max[3]]);
      }

      let zoomLevel = bounds.min[0];
      let sourceBounds = imageBlockLayer.tileSource.blockCoordBounds(zoomLevel);
      if (!sourceBounds) return [];
      sourceBounds.min.unshift(zoomLevel);
      sourceBounds.max.unshift(zoomLevel);

      prefetch = prefetch
        .map(([s, ...c]) => [s, ...CATMAID.tools.permute(c, imageBlockLayer.recipDimPerm)])
        .filter(coord => sourceBounds.contains(coord));

      return prefetch;
    }

    static description() {
      return 'Prefetch blocks on the plane neighboring the view';
    }
  };

  CATMAID.ImageBlock = ImageBlock;

})(CATMAID);
