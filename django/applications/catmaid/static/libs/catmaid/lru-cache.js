(function (CATMAID) {

  "use strict";

  /**
   * A least-recently used, limited lifetime cache of key-value pairs. The time
   * to access an entry doesn't depend on the size of the cache.
   *
   * @param {number}  capacity Size of the cache, by default the number of
   *                           entries. See `entrySize` for other units.
   * @param {number=} lifetime Lifetime for cache entries in ms (optional).
   */
  function LRUCache(capacity, lifetime) {
    this.capacity = capacity;
    this.lifetime = lifetime ? lifetime : Infinity;
    this.resetLifetimeOnHit = false;
    // An optional function that returns whether the entry of a key has to stay
    // in the cache, even if there are more entries than the capacity allows.
    this.isProtected = null;
    // An optional function that returns the size of a value in the unit of the
    // capacity, e.g. bytes. Without it, each entry has a size of one. It has to
    // be set before entries are added.
    this.entrySize = null;
    // The total size of all entries.
    this.size = 0;
    // Entries by key. Maps iterate in insertion order and used entries are
    // inserted again, so the least recently used entry comes first.
    this._store = new Map();

    CATMAID.asEventSource(this);
  }

  LRUCache.EVENT_EVICTED = 'lrucache_event_evicted';

  /**
   * Get a cached value from the cache by its key.
   *
   * @param  {Object} key
   * @return {Object}     Value if a valid hit was in the cache, else undefined.
   */
  LRUCache.prototype.get = function (key) {
    let entry = this._store.get(key);
    if (!entry) return;

    this._store.delete(key);

    let now = Date.now();
    if (now - entry.timestamp > this.lifetime) {
      // Value is expired. Leave it out of the cache and return undefined.
      this.size -= entry.size;
      this.trigger(LRUCache.EVENT_EVICTED, key, entry.value);
      return;
    }

    // Value is valid. Mark it as most recently used.
    if (this.resetLifetimeOnHit) entry.timestamp = now;
    this._store.set(key, entry);
    return entry.value;
  };

  /**
   * Check whether the cache contains a key without updating its usage.
   *
   * @param  {Object}  key
   * @return {boolean}     Whether the query key is a hit.
   */
  LRUCache.prototype.has = function (key) {
    let entry = this._store.get(key);
    return !!entry && Date.now() - entry.timestamp <= this.lifetime;
  };

  /**
   * Get the size of an entry without updating its usage.
   *
   * @param  {Object} key
   * @return {number}     The size, undefined if there is no such entry.
   */
  LRUCache.prototype.sizeOf = function (key) {
    let entry = this._store.get(key);
    return entry && entry.size;
  };

  /**
   * Set a cached value in the cache by its key.
   *
   * @param {Object} key
   * @param {Object} value
   */
  LRUCache.prototype.set = function (key, value) {
    // Replacing an entry wouldn't change its position.
    this.delete(key);
    let size = this.entrySize ? this.entrySize(value) : 1;
    this._store.set(key, {
      key: key,
      value: value,
      size: size,
      timestamp: Date.now()
    });
    this.size += size;
    this.removeExcessItems();
  };

  /**
   * Remove all items that don't fit in anymore, except protected ones.
   */
  LRUCache.prototype.removeExcessItems = function() {
    if (this.size <= this.capacity) return;

    let removed = [];
    for (let entry of this._store.values()) {
      if (this.isProtected && this.isProtected(entry.key)) continue;
      this.delete(entry.key);
      removed.push(entry);
      if (this.size <= this.capacity) break;
    }
    this._announceEvictions(removed);
  };

  /**
   * Delete a cache entry. If it does not exist, do nothing.
   *
   * @param  {Object} key
   */
  LRUCache.prototype.delete = function (key) {
    // Note that eviction events *must not* be fired on explicit deletion.
    let entry = this._store.get(key);
    if (!entry) return;
    this._store.delete(key);
    this.size -= entry.size;
  };

  /**
   * Evict all entries from the cache.
   */
  LRUCache.prototype.evictAll = function () {
    let removed = this._store.values();
    this._store = new Map();
    this.size = 0;
    this._announceEvictions(removed);
  };

  LRUCache.prototype._announceEvictions = function (entries) {
    if (!this.hasListeners()) return;
    for (let {key, value} of entries) {
      this.trigger(LRUCache.EVENT_EVICTED, key, value);
    }
  };

  /**
   * Execute <fn> for each entry without marking it as accessed, beginning with
   * the most recently used one.
   */
  LRUCache.prototype.forEachEntry = function(fn) {
    let now = Date.now();
    for (let entry of Array.from(this._store.values()).reverse()) {
      if (now - entry.timestamp <= this.lifetime) {
        fn(entry);
      }
    }
  };

  /**
   * A memory aware variant of the LRU cache. It allows a maximum memory fill
   * rate to be set. If a new item is added to the cache it is checked if adding
   * this items would result in a higher memory fill rate than allowed. If this
   * is the case, older items are removed until there is enough memory.
   *
   * @param {number}  capacity           Size of the cache.
   * @param {number}  lifetime           Lifetime for cache entries in ms (optional).
   * @param {number}  maxMemoryFillRatee Maximum allowed ratio of used memory
   *                                     after a new items is added. If new
   *                                     value would supass this, old values are
   *                                     removed, even if the capacity setting
   *                                     would allow them.
   */
  function MemoryAwareLRUCache(capacity, lifetime, maxMemoryFillRate) {
    if (!window.performance.memory) {
      throw new CATMAID.PreConditionError("Need window.performance.memory " +
          "extension, available e.g. in Chrome/Chromium");
    }
    LRUCache.call(this, capacity, lifetime);
    this.maxMemoryFillRate = CATMAID.tools.getDefined(maxMemoryFillRate, 1.0);
  }

  MemoryAwareLRUCache.prototype = Object.create(LRUCache.prototype);
  MemoryAwareLRUCache.prototype.constructor = MemoryAwareLRUCache;

  /**
   * Override prototype implementation with a memory test, performed before the
   * orginal set() is called. If the test suggests nothing should be allocated
   * because of too little memory, skip adding this item. If <valueSize> is
   * provided, this value is taken into consideration whether or not to cache
   * this data.
   */
  MemoryAwareLRUCache.prototype.set = function(key, value, valueSize) {
    let memory = window.performance.memory;
    let heapFillRate = memory.usedJSHeapSize / memory.totalJSHeapSize;
    // If the free space in the heap is too small, adding a new item to the
    // cache is prevented to reduce the risk of running out of memory, which is
    // otherwise hard to catch in JavaScript.
    var dontCache = heapFillRate > this.maxMemoryFillRate;

    // And don't cache if a size estimate for the data is given that is larger
    // than 25% of the available heap memory. The passed in data is of course
    // alrady available in memory, but we check the effects of an additional
    // object of that kind.
    if (valueSize) {
      var availableSpaceInHeap = memory.totalJSHeapSize - memory.usedJSHeapSize;
      dontCache = dontCache || (valueSize / availableSpaceInHeap > 0.25);
    }

    if (!dontCache) {
      LRUCache.prototype.set.call(this, key, value);
    }
  };

  /**
   * Create cache instances with fallback options.
   */
  CATMAID.CacheBuilder = {
    makeMemoryAwareLRUCache: function(capacity, lifetime, maxMemoryFillRate, fallback) {
      try {
        return new MemoryAwareLRUCache(capacity, lifetime, maxMemoryFillRate);
      } catch(error) {
        if (fallback && error instanceof CATMAID.PreConditionError) {
          return new LRUCache(capacity, lifetime);
        }
        throw error;
      }
    }
  };


  CATMAID.LRUCache = LRUCache;
  CATMAID.MemoryAwareLRUCache = MemoryAwareLRUCache;

})(CATMAID);
