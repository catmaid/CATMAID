(function(CATMAID) {

  'use strict';

  /**
   * Writable stacks are N5 datasets of a user, linked to a reference stack.
   * Users paint labels into them with the painting tool and can share them
   * with other users, who can display them.
   */
  let WritableStack = {};

  /**
   * List the writable stacks of the current user and the ones shared with
   * them, optionally only for one reference stack.
   */
  WritableStack.list = function(projectId, stackId = undefined) {
    return CATMAID.fetch(`${projectId}/writable-stacks/`, 'GET',
        stackId === undefined ? undefined : {stack_id: stackId});
  };

  WritableStack.get = function(projectId, writableStackId) {
    return CATMAID.fetch(`${projectId}/writable-stacks/${writableStackId}/`);
  };

  /**
   * Create a new writable stack for a reference stack in the specified
   * project. The optional metadata can contain the `type` ('label' by
   * default or 'raw', see VOLUME_TYPES), the `dtype` (the first one of the
   * volume type by default), the `block_size` and the initial `labels`.
   */
  WritableStack.create = function(projectId, stackId, name, metadata = {}) {
    return CATMAID.fetch(`${projectId}/writable-stacks/`, 'POST', {
        stack_id: stackId,
        name: name,
        metadata: JSON.stringify(metadata),
      })
      .then(writableStack => {
        WritableStack.trigger(WritableStack.EVENT_WRITABLE_STACK_ADDED, writableStack);
        return writableStack;
      });
  };

  /**
   * Change the name and/or the labels of a writable stack. Labels are objects
   * with a `value` (as string), `name` and `color`.
   */
  WritableStack.update = function(projectId, writableStackId, {name, labels} = {}) {
    let params = {};
    if (name !== undefined) params.name = name;
    if (labels !== undefined) params.labels = JSON.stringify(labels.map(l => ({
      value: String(l.value),
      name: l.name,
      color: l.color,
    })));
    return CATMAID.fetch(`${projectId}/writable-stacks/${writableStackId}/`, 'POST', params)
      .then(writableStack => {
        WritableStack.trigger(WritableStack.EVENT_WRITABLE_STACK_CHANGED, writableStack);
        return writableStack;
      });
  };

  WritableStack.delete = function(projectId, writableStackId) {
    return CATMAID.fetch(`${projectId}/writable-stacks/${writableStackId}/`, 'DELETE')
      .then(result => {
        WritableStack.trigger(WritableStack.EVENT_WRITABLE_STACK_DELETED, writableStackId);
        return result;
      });
  };

  /**
   * Set the users a writable stack is shared with.
   */
  WritableStack.share = function(projectId, writableStackId, userIds) {
    return CATMAID.fetch(`${projectId}/writable-stacks/${writableStackId}/shares`, 'POST', {
        user_ids: userIds,
      })
      .then(writableStack => {
        WritableStack.trigger(WritableStack.EVENT_WRITABLE_STACK_CHANGED, writableStack);
        return writableStack;
      });
  };

  /**
   * Find the labeled voxel of a writable stack closest to a location in voxel
   * coordinates of its reference stack (scale level zero). Resolves with an
   * object with "found" and, if found, "x", "y", "z" and "label" (a string).
   */
  WritableStack.nearestLabel = function(projectId, writableStackId, x, y, z) {
    return CATMAID.fetch(`${projectId}/writable-stacks/${writableStackId}/nearest-label`,
        'GET', {x: x, y: y, z: z});
  };

  /**
   * The URL of the zip file with the N5 container of a writable stack (see
   * the export API), e.g. for a download link.
   */
  WritableStack.exportURL = function(projectId, writableStackId) {
    return CATMAID.makeURL(`${projectId}/writable-stacks/${writableStackId}/export`);
  };

  /**
   * Merge a label into another one in the whole writable stack: all voxels
   * with the source label get the target label. Resolves with the number of
   * changed voxels ("n_changed_voxels") and blocks ("n_changed_blocks").
   */
  WritableStack.mergeLabels = function(projectId, writableStackId, source, target) {
    return CATMAID.fetch(`${projectId}/writable-stacks/${writableStackId}/merge-labels`,
        'POST', {source: String(source), target: String(target)});
  };

  /**
   * Rasterize volumes into new writable stacks of a reference stack, each
   * volume with its own label: a new label of the label space of the stack
   * for label volumes (`type` 'label', default), labels 1, 2, ... for raw
   * volumes. With `separate`, each volume gets its own writable stack. The
   * optional `blockSize` ([x, y, z]) is the N5 block size of the new writable
   * stacks.
   * Resolves with the new "writable_stacks", whether they are rasterized in
   * the "background" (big volumes, the user gets a message when done) and,
   * for each volume, its "label", "writable_stack_id" and number of voxels
   * ("n_voxels", null in the background).
   */
  WritableStack.fromVolumes = function(projectId, stackId, volumeIds, name,
      {type = 'label', separate = false, blockSize} = {}) {
    let params = {
      volume_ids: volumeIds,
      stack_id: stackId,
      name: name,
      type: type,
      separate: separate,
    };
    if (blockSize) params.block_size = blockSize;
    return CATMAID.fetch(`${projectId}/writable-stacks/from-volumes`, 'POST', params)
      .then(result => {
        for (let writableStack of result.writable_stacks) {
          WritableStack.trigger(WritableStack.EVENT_WRITABLE_STACK_ADDED, writableStack);
        }
        return result;
      });
  };

  /**
   * Create a triangle mesh (in project coordinates) from the voxels of a
   * label of a writable stack. Options: `label` (any label if empty),
   * `scaleLevel` (automatic if undefined), `method` ('surface' or
   * 'convexhull'), `closing` (iterations), `fillHoles` ('none', '3d' or
   * 'section'), `largestOnly`, `minSize` (voxels), `smoothing` (iterations)
   * and `simplify` (merge triangles in flat regions, default true). Resolves with the "mesh" ([vertices, faces]), the used
   * "scale_level", "n_voxels", "n_objects", "n_kept_objects" and
   * "watertight".
   */
  WritableStack.mesh = function(projectId, writableStackId, options = {}) {
    return CATMAID.fetch(`${projectId}/writable-stacks/${writableStackId}/mesh`,
        'GET', meshParams(options));
  };

  /**
   * Create a volume from the voxels of a writable stack in the background
   * (a Celery task on the server), with the options of mesh(). Without scale
   * level, the finest one with a mesh of at most 2,000,000 triangles is used.
   * The user gets a message when the volume is created.
   */
  WritableStack.createMeshVolume = function(projectId, writableStackId, name,
      comment, options = {}) {
    let params = meshParams(options);
    params.name = name;
    if (comment) params.comment = comment;
    return CATMAID.fetch(`${projectId}/writable-stacks/${writableStackId}/mesh-volume`,
        'POST', params);
  };

  function meshParams({label, scaleLevel, method, closing, fillHoles, largestOnly,
      minSize, smoothing, simplify}) {
    let params = {};
    if (label !== undefined && label !== null && label !== '') params.label = String(label);
    if (scaleLevel !== undefined && scaleLevel !== null && scaleLevel !== 'auto') {
      params.scale_level = scaleLevel;
    }
    if (method) params.method = method;
    if (closing) params.closing = closing;
    if (fillHoles) params.fill_holes = fillHoles;
    if (largestOnly) params.largest_only = true;
    if (minSize) params.min_size = minSize;
    if (smoothing) params.smoothing = smoothing;
    // The back-end simplifies by default.
    if (simplify === false) params.simplify = false;
    return params;
  }

  /**
   * Whether a writable stack is still being created from volumes in the
   * background. Its data can't be changed until then.
   */
  WritableStack.isBusy = function(writableStack) {
    return !!(writableStack.metadata && writableStack.metadata.status === 'rasterizing');
  };

  /**
   * The downsampling factors of all scale levels of a writable stack, from
   * the attributes of its N5 container.
   */
  WritableStack.getScaleLevels = function(projectId, writableStack) {
    return CATMAID.fetch(`${projectId}/writable-stacks/${writableStack.id}/n5/attributes.json`)
      .then(attributes => attributes.downsamplingFactors || [[1, 1, 1]]);
  };

  /**
   * The mirror definition to display a writable stack on its reference stack.
   * All layers that show the same writable stack share its block cache.
   */
  WritableStack.getMirrorData = function(projectId, writableStack) {
    let dataset = writableStack.metadata.dataset || 'volumes/main';
    let blockSize = writableStack.metadata.block_size || [256, 256, 1];
    return {
      id: `writable-stack-${writableStack.id}`,
      title: `Painting: ${writableStack.name}`,
      position: -1,
      image_base: CATMAID.makeURL(
          `${projectId}/writable-stacks/${writableStack.id}/n5/${dataset}/%SCALE_DATASET%/0_1_2`),
      file_extension: 'n5',
      tile_width: blockSize[0],
      tile_height: blockSize[1],
      tile_source_type: 'writable-n5',
    };
  };

  WritableStack.isOwner = function(writableStack) {
    return writableStack.user_id === CATMAID.session.userid;
  };

  /**
   * Volume types and the data types they allow, the first one is the
   * default. Label volumes (e.g. segmentations) paint labels of the label
   * space of their stack (see CATMAID.LabelSpace), which are created as
   * needed. Raw volumes (e.g. sensor data) paint values from their own list
   * of labels.
   */
  WritableStack.VOLUME_TYPES = Object.freeze({
    label: Object.freeze(['uint32', 'uint64']),
    raw: Object.freeze(['uint8', 'uint16', 'float32']),
  });

  /**
   * The volume type of a writable stack: 'label' or 'raw'.
   */
  WritableStack.volumeType = function(writableStack) {
    let type = writableStack.metadata.type;
    if (WritableStack.VOLUME_TYPES.hasOwnProperty(type)) {
      return type;
    }
    let dtype = writableStack.metadata.dtype || 'uint32';
    return WritableStack.VOLUME_TYPES.label.includes(dtype) ? 'label' : 'raw';
  };

  WritableStack.isLabelVolume = function(writableStack) {
    return WritableStack.volumeType(writableStack) === 'label';
  };

  /**
   * The labels with defined colors of a writable stack. Label volumes show
   * all labels in hash colors, raw volumes use the colors of their labels.
   */
  WritableStack.coloredLabels = function(writableStack) {
    return WritableStack.isLabelVolume(writableStack) ? [] :
        (writableStack.metadata.labels || []);
  };

  WritableStack.isFloatDtype = function(dtype) {
    return dtype.startsWith('float');
  };

  /**
   * Convert a label value (e.g. a string) into the type the block data of a
   * writable stack uses: BigInt for 64 bit data, Number otherwise. Float32
   * values are rounded to float32, so that they compare equal to stored
   * values.
   */
  WritableStack.parseLabelValue = function(value, dtype) {
    if (WritableStack.isFloatDtype(dtype)) {
      let number = Number(value);
      if (String(value).trim() === '' || !Number.isFinite(number)) {
        throw new CATMAID.ValueError(`Invalid value: ${value}`);
      }
      return dtype === 'float32' ? Math.fround(number) : number;
    }
    if (dtype.endsWith('64')) {
      return BigInt(String(value));
    }
    let number = Number(value);
    if (!Number.isInteger(number) || number < 0) {
      throw new CATMAID.ValueError(`Invalid label value: ${value}`);
    }
    return number;
  };

  /**
   * A label value as string. Float32 values get the shortest representation
   * that is read back as the same float32 value, e.g. '0.1'.
   */
  WritableStack.formatLabelValue = function(value, dtype) {
    if (dtype === 'float32' && typeof value === 'number') {
      for (let precision = 1; precision <= 9; ++precision) {
        let text = String(Number(value.toPrecision(precision)));
        if (Math.fround(Number(text)) === value) return text;
      }
    }
    return String(value);
  };

  /**
   * Whether a value can be painted as label into a writable stack: a
   * positive integer that fits into integer data types or a finite non-zero
   * number for float data types.
   */
  WritableStack.isValidLabelValue = function(value, dtype) {
    try {
      let parsed = WritableStack.parseLabelValue(value, dtype);
      if (WritableStack.isFloatDtype(dtype)) {
        return parsed !== 0 && Number.isFinite(parsed);
      }
      return BigInt(parsed) > BigInt(0) && BigInt(parsed) <= WritableStack.maxLabelValue(dtype);
    } catch (error) {
      return false;
    }
  };

  /**
   * The largest label value an integer data type can represent, as BigInt.
   */
  WritableStack.maxLabelValue = function(dtype) {
    if (WritableStack.isFloatDtype(dtype)) {
      throw new CATMAID.ValueError(`No maximum label value for ${dtype}`);
    }
    let bits = parseInt(dtype.replace(/\D/g, ''), 10);
    return (BigInt(1) << BigInt(bits)) - BigInt(1);
  };

  WritableStack.typedArrayForDtype = function(dtype) {
    switch (dtype) {
      case 'uint8': return Uint8Array;
      case 'uint16': return Uint16Array;
      case 'uint32': return Uint32Array;
      case 'uint64': return BigUint64Array;
      case 'int8': return Int8Array;
      case 'int16': return Int16Array;
      case 'int32': return Int32Array;
      case 'int64': return BigInt64Array;
      case 'float32': return Float32Array;
      case 'float64': return Float64Array;
      default: throw new CATMAID.ValueError(`Unsupported data type: ${dtype}`);
    }
  };

  /**
   * For each group of values, return the most frequent valid value. Ties are
   * broken in favor of non-zero (non-background) labels and then the smaller
   * label. This is the downsampling of label data, the back-end
   * (catmaid.n5.label_mode) uses the same rules.
   *
   * @param {Array} values Values of a group (Numbers or BigInts)
   * @param {Array} valid  Whether each value is valid (inside the dataset)
   */
  WritableStack.labelMode = function(values, valid) {
    let best, bestCount = -1;
    for (let j = 0; j < values.length; ++j) {
      if (!valid[j]) continue;
      let v = values[j];
      let count = 0;
      for (let i = 0; i < values.length; ++i) {
        if (valid[i] && values[i] === v) ++count;
      }
      let better = bestCount === -1 || count > bestCount || (count === bestCount && (
          (v != 0 && best == 0) || ((v != 0) === (best != 0) && v < best)));
      if (better) {
        best = v;
        bestCount = count;
      }
    }
    return best;
  };

  // CRC32 lookup tables, for the last and the three bytes before it.
  const CRC_TABLES = [0, 1, 2, 3].map(() => new Uint32Array(256));
  for (let i = 0; i < 256; ++i) {
    let c = i;
    for (let k = 0; k < 8; ++k) {
      c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1;
    }
    CRC_TABLES[0][i] = c;
  }
  for (let i = 0; i < 256; ++i) {
    for (let t = 1; t < 4; ++t) {
      let c = CRC_TABLES[t - 1][i];
      CRC_TABLES[t][i] = (c >>> 8) ^ CRC_TABLES[0][c & 255];
    }
  }

  /**
   * The CRC32 checksum of the data of a block, as it is stored in N5: big
   * endian and with the first dimension fastest. The back-end
   * (catmaid.n5.block_checksum) sends the same checksum for written blocks.
   *
   * @param {nj.NdArray} block The block, with the axes x, y, z
   * @param {Array}      size  The part of the block to use, blocks at the end
   *                           of a dataset can be larger in memory
   * @returns {Number} The checksum or undefined, if the block is smaller or
   *                   has another memory layout.
   */
  WritableStack.blockChecksum = function(block, size) {
    let {data, offset, stride, shape} = block.selection;
    if (!ArrayBuffer.isView(data) || stride[0] !== 1 || size.some((s, d) => shape[d] < s)) {
      return undefined;
    }
    let nBytes = data.BYTES_PER_ELEMENT;
    // Checksums need the bits of float values. 64 bit values are two 32 bit
    // words, the lower one first (all supported platforms are little endian).
    let WordType = nBytes === 1 ? Uint8Array : (nBytes === 2 ? Uint16Array : Uint32Array);
    let words = new WordType(data.buffer, data.byteOffset, data.byteLength / WordType.BYTES_PER_ELEMENT);
    let [t0, t1, t2, t3] = CRC_TABLES;
    let crc = -1;
    for (let z = 0; z < size[2]; ++z) {
      for (let y = 0; y < size[1]; ++y) {
        let start = offset + y * stride[1] + z * stride[2];
        let end = start + size[0];
        if (nBytes === 1) {
          for (let i = start; i < end; ++i) {
            crc = t0[(crc ^ words[i]) & 255] ^ (crc >>> 8);
          }
        } else if (nBytes === 2) {
          for (let i = start; i < end; ++i) {
            let v = words[i];
            crc ^= (v >>> 8) | ((v & 255) << 8);
            crc = t1[crc & 255] ^ t0[(crc >>> 8) & 255] ^ (crc >>> 16);
          }
        } else {
          let swap = nBytes === 8 ? 1 : 0;
          for (let i = start << swap, n = end << swap; i < n; ++i) {
            let v = words[i ^ swap];
            crc ^= (v >>> 24) | ((v >>> 8) & 0xff00) | ((v << 8) & 0xff0000) | (v << 24);
            crc = t3[crc & 255] ^ t2[(crc >>> 8) & 255] ^ t1[(crc >>> 16) & 255] ^ t0[crc >>> 24];
          }
        }
      }
    }
    return ~crc >>> 0;
  };

  WritableStack.EVENT_WRITABLE_STACK_ADDED = 'writable_stack_added';
  WritableStack.EVENT_WRITABLE_STACK_CHANGED = 'writable_stack_changed';
  WritableStack.EVENT_WRITABLE_STACK_DELETED = 'writable_stack_deleted';
  // The back-end updated blocks from finer scale levels in the background:
  // writable stack ID, list of blocks ({scale_level, grid_position, etag,
  // checksum}) and whether no more updates are pending.
  WritableStack.EVENT_BLOCKS_UPDATED = 'writable_stack_blocks_updated';
  CATMAID.asEventSource(WritableStack);


  /**
   * Edit the label data of a writable stack. Changed voxels are written into
   * the shared block cache of the writable stack's block source right away,
   * so that all layers showing it update, also on other scale levels. Edited
   * blocks are pinned in the cache and are sent to the back-end with their
   * state identifier (ETag) and a mask of the changed voxels. Only the region
   * of a block that contains its changed voxels is sent. The back-end updates
   * all other scale levels. If a block changed on the server in the meantime,
   * the local changes of this block are discarded.
   *
   * Sync requests are sent one after the other, each with the blocks of one
   * scale level.
   *
   * The back-end can update coarser scale levels in the background after a
   * save. It sends a message for updated blocks (EVENT_BLOCKS_UPDATED).
   * Without message (e.g. without WebSockets connection), they are reloaded
   * after some time.
   *
   * Cached blocks of other scale levels usually contain the changes already
   * (see _propagateDisplay()). They are only reloaded after an update if their
   * data doesn't have the checksum that the back-end sent along.
   */
  class WritableStackEditor {
    constructor(projectId, writableStack, tileSource, downsampleFactors) {
      this.projectId = projectId;
      this.writableStack = writableStack;
      this.tileSource = tileSource;
      // Absolute downsampling factors of each scale level ({x, y, z}), the
      // ones of the reference stack.
      this.downsampleFactors = downsampleFactors;
      this.cache = CATMAID.ImageBlock.GlobalCacheManager.get(tileSource);
      this.syncDelay = WritableStackEditor.SYNC_DELAY;

      // Blocks with changes, by block key: {level, position, data (N5 order,
      // first dimension fastest), mask, box, etag, version, savedVersion}. The
      // box is the bounding box of the mask, {min, max} (both inclusive).
      this._edits = new Map();
      // Promises for edit entries that are being created, by block key.
      this._loading = new Map();
      this._syncTimeout = null;
      this._sync = null;
      this._failedSyncs = 0;
      // The last painting location that hasn't been saved yet.
      this._location = null;
      this.state = WritableStackEditor.STATE_SAVED;
      this.destroyed = false;
      // Saved regions whose coarser scale levels are updated in the
      // background: {level, min, max} (both inclusive) in voxels of the level.
      this._outdatedRegions = [];
      this._outdatedTimeout = null;
      // Cached blocks that were updated on the server and still have to be
      // compared to it, by block key: {level, position, etag, checksum,
      // waiting}. Waiting blocks differ, but also contain unsaved changes.
      this._updatedBlocks = new Map();
      this._checkTimeout = null;
      // The last update ({scale_level, grid_position, etag, checksum}) of
      // blocks that were still loading at that time, by block key.
      this._loadingUpdates = new Map();

      CATMAID.asEventSource(this);
      WritableStack.on(WritableStack.EVENT_BLOCKS_UPDATED, this._handleUpdatedBlocks, this);
    }

    ready() {
      return this.tileSource.promiseReady;
    }

    dataType() {
      return this.tileSource.dataType();
    }

    numScaleLevels() {
      return Math.min(this.tileSource.numScaleLevels(), this.downsampleFactors.length);
    }

    /**
     * Dimensions and block size of a scale level, in N5 order (x, y, z).
     */
    levelInfo(level) {
      let attrs = this.tileSource.datasetAttributes[level];
      return {
        dims: Array.from(attrs.get_dimensions(), Number),
        blockSize: Array.from(attrs.get_block_size(), Number),
      };
    }

    /**
     * Integer factors between a coarse and a fine scale level.
     */
    ratio(coarse, fine) {
      let a = this.downsampleFactors[coarse], b = this.downsampleFactors[fine];
      return [Math.round(a.x / b.x), Math.round(a.y / b.y), Math.round(a.z / b.z)];
    }

    zero() {
      return this.dataType().endsWith('64') ? BigInt(0) : 0;
    }

    hasUnsavedChanges() {
      for (let entry of this._edits.values()) {
        if (entry.version !== entry.savedVersion) return true;
      }
      return false;
    }

    numUnsavedBlocks() {
      let n = 0;
      for (let entry of this._edits.values()) {
        if (entry.version !== entry.savedVersion) ++n;
      }
      return n;
    }

    _setState(state) {
      this.state = state;
      this.trigger(WritableStackEditor.EVENT_STATE_CHANGED, state, this.numUnsavedBlocks());
    }

    static blockKey(level, position) {
      return `${level}/${position[0]}/${position[1]}/${position[2]}`;
    }

    /**
     * Copy a cached block (an nj.NdArray, possibly smaller at dataset edges)
     * into a full size typed array in N5 order.
     */
    _toFullBlock(block, blockSize) {
      let [bx, by, bz] = blockSize;
      let ArrayType = WritableStack.typedArrayForDtype(this.dataType());
      let data = new ArrayType(bx * by * bz);
      if (!block) return data;
      let [sx, sy, sz] = block.shape;
      sx = Math.min(sx, bx);
      sy = Math.min(sy, by);
      sz = Math.min(sz, bz);
      let zero = this.zero();
      for (let z = 0; z < sz; ++z) {
        for (let y = 0; y < sy; ++y) {
          let offset = bx * (y + by * z);
          for (let x = 0; x < sx; ++x) {
            let v = block.get(x, y, z);
            // Empty slices of 64 bit data can contain Numbers.
            data[offset + x] = typeof v === typeof zero ? v : (zero === 0 ? Number(v) : BigInt(v));
          }
        }
      }
      return data;
    }

    _wrapBlock(data, blockSize) {
      let [bx, by, bz] = blockSize;
      return new nj.NdArray(nj.ndarray(data, [bx, by, bz], [1, bx, bx * by]));
    }

    /**
     * Get the edit entry of a block, creating it from the cached or loaded
     * block if needed.
     */
    _getEditableBlock(level, position) {
      let key = WritableStackEditor.blockKey(level, position);
      let entry = this._edits.get(key);
      if (entry) return Promise.resolve(entry);
      let loading = this._loading.get(key);
      if (loading) return loading;

      // Changes need to be based on a known server version of the block.
      if (this._updatedBlocks.has(key)) {
        this._checkUpdatedBlock(key, false);
      }

      let {blockSize} = this.levelInfo(level);
      loading = this.cache.readBlock(level, ...position)
        .then(block => {
          let etag = this.cache.getStateID(level, ...position);
          entry = {
            level,
            position: position.slice(),
            data: this._toFullBlock(block, blockSize),
            mask: new Uint8Array(blockSize[0] * blockSize[1] * blockSize[2]),
            box: {min: blockSize.slice(), max: [-1, -1, -1]},
            // A block without state doesn't exist on the server yet.
            etag: (block && etag) ? etag : null,
            version: 0,
            savedVersion: 0,
            sending: null,
            // Whether the block was updated on the server while it was sent.
            outdated: false,
          };
          entry.block = this._wrapBlock(entry.data, blockSize);
          this._edits.set(key, entry);
          this.cache.setBlock(level, ...position, entry.block);
          return entry;
        })
        .finally(() => this._loading.delete(key));
      this._loading.set(key, loading);
      return loading;
    }

    /**
     * Set voxels of one scale level to a label value.
     *
     * @param {number}  level  The scale level of the voxel coordinates
     * @param {Array}   coords Voxel coordinates [x, y, z] of the scale level
     * @param {*}       value  The label (Number or BigInt, see dataType())
     * @param {Object}  options If `overwrite` is false, only background voxels
     *                          (and voxels of `value`) are painted. If
     *                          `onlyLabel` is set, only voxels with this label
     *                          are changed. If voxels change, `location`
     *                          ({x, y, z} in voxels of the reference stack,
     *                          and the zoom level s) is sent along with the
     *                          next save as last painting location.
     * @returns {Promise} Resolves with the number of changed voxels.
     */
    paint(level, coords, value, {overwrite = true, onlyLabel, location} = {}) {
      if (this.destroyed) return Promise.resolve(0);
      let {dims, blockSize} = this.levelInfo(level);
      let zero = this.zero();

      // Group voxels by block
      let byBlock = new Map();
      for (let c of coords) {
        if (c[0] < 0 || c[1] < 0 || c[2] < 0 ||
            c[0] >= dims[0] || c[1] >= dims[1] || c[2] >= dims[2]) {
          continue;
        }
        let position = [
          Math.floor(c[0] / blockSize[0]),
          Math.floor(c[1] / blockSize[1]),
          Math.floor(c[2] / blockSize[2]),
        ];
        let key = WritableStackEditor.blockKey(level, position);
        let group = byBlock.get(key);
        if (!group) {
          group = {position, coords: []};
          byBlock.set(key, group);
        }
        group.coords.push(c);
      }

      let changedCoords = [];
      let changedValues = [];
      let edits = Array.from(byBlock.values()).map(group =>
        this._getEditableBlock(level, group.position).then(entry => {
          let [bx, by] = blockSize;
          let ox = group.position[0] * blockSize[0];
          let oy = group.position[1] * blockSize[1];
          let oz = group.position[2] * blockSize[2];
          let changed = false;
          for (let c of group.coords) {
            let x = c[0] - ox, y = c[1] - oy, z = c[2] - oz;
            let i = x + bx * (y + by * z);
            let current = entry.data[i];
            if (current === value) continue;
            if (onlyLabel !== undefined && current !== onlyLabel) continue;
            if (!overwrite && current !== zero) continue;
            entry.data[i] = value;
            entry.mask[i] = 1;
            WritableStackEditor.extendBox(entry.box, x, y, z);
            changed = true;
            changedCoords.push(c);
            changedValues.push(value);
          }
          if (changed) {
            ++entry.version;
            this.cache.blockChanged(level, ...group.position);
          } else if (entry.version === entry.savedVersion && entry.sending === null) {
            // Don't keep blocks without changes: they would stay pinned and
            // wouldn't be reloaded anymore.
            this._edits.delete(WritableStackEditor.blockKey(level, group.position));
            this.cache.unpin(level, ...group.position);
          }
        }));

      return Promise.all(edits)
        .then(() => {
          if (changedCoords.length > 0) {
            if (location) {
              this._location = location;
            }
            this._propagateDisplay(level, changedCoords, changedValues);
            this._setState(WritableStackEditor.STATE_UNSAVED);
            this.scheduleSync();
          }
          return changedCoords.length;
        });
    }

    /**
     * Get the value of a voxel from the cache, undefined if the block isn't
     * cached. Blocks that don't exist yet are background.
     */
    getCachedVoxel(level, c) {
      let {blockSize} = this.levelInfo(level);
      let position = [0, 1, 2].map(d => Math.floor(c[d] / blockSize[d]));
      let block = this.cache.getCached(level, ...position);
      if (!block) {
        return this.cache.has(level, ...position) ? this.zero() : undefined;
      }
      let local = [0, 1, 2].map(d => c[d] - position[d] * blockSize[d]);
      if (local[0] >= block.shape[0] || local[1] >= block.shape[1] || local[2] >= block.shape[2]) {
        return this.zero();
      }
      return block.get(...local);
    }

    /**
     * Get the value of a voxel, loading its block if needed.
     */
    getVoxel(level, c) {
      let {blockSize} = this.levelInfo(level);
      let position = [0, 1, 2].map(d => Math.floor(c[d] / blockSize[d]));
      return this.cache.readBlock(level, ...position)
        .then(() => {
          let value = this.getCachedVoxel(level, c);
          return value === undefined ? this.zero() : value;
        });
    }

    /**
     * Load all blocks of a scale level in a voxel bounding box.
     */
    loadBlocks(level, min, max) {
      let {dims, blockSize} = this.levelInfo(level);
      let reads = [];
      let from = [0, 1, 2].map(d => Math.floor(Math.max(0, min[d]) / blockSize[d]));
      let to = [0, 1, 2].map(d => Math.floor(Math.min(dims[d] - 1, max[d]) / blockSize[d]));
      for (let z = from[2]; z <= to[2]; ++z) {
        for (let y = from[1]; y <= to[1]; ++y) {
          for (let x = from[0]; x <= to[0]; ++x) {
            reads.push(this.cache.readBlock(level, x, y, z));
          }
        }
      }
      return Promise.all(reads);
    }

    /**
     * Show changes on other scale levels right away, using cached blocks
     * only. The back-end computes the stored data the same way. After a sync,
     * affected blocks are only reloaded if they differ from it.
     */
    _propagateDisplay(level, coords, values) {
      let changedBlocks = new Set();
      let setCached = (l, c, v) => {
        let {blockSize} = this.levelInfo(l);
        let position = [0, 1, 2].map(d => Math.floor(c[d] / blockSize[d]));
        let block = this.cache.getCached(l, ...position);
        if (!block) return;
        let local = [0, 1, 2].map(d => c[d] - position[d] * blockSize[d]);
        if (local[0] >= block.shape[0] || local[1] >= block.shape[1] || local[2] >= block.shape[2]) {
          return;
        }
        block.set(...local, v);
        changedBlocks.add(WritableStackEditor.blockKey(l, position));
      };

      // Finer levels get the new value in the whole region of a voxel. To
      // keep this fast, only nearby levels are updated.
      for (let fine = level - 1; fine >= Math.max(0, level - WritableStackEditor.MAX_DISPLAY_LEVELS); --fine) {
        let ratio = this.ratio(level, fine);
        let {dims} = this.levelInfo(fine);
        for (let i = 0; i < coords.length; ++i) {
          let c = coords[i];
          for (let dz = 0; dz < ratio[2]; ++dz) {
            for (let dy = 0; dy < ratio[1]; ++dy) {
              for (let dx = 0; dx < ratio[0]; ++dx) {
                let f = [c[0] * ratio[0] + dx, c[1] * ratio[1] + dy, c[2] * ratio[2] + dz];
                if (f[0] < dims[0] && f[1] < dims[1] && f[2] < dims[2]) {
                  setCached(fine, f, values[i]);
                }
              }
            }
          }
        }
      }

      // Coarser levels are computed from the next finer level, if all needed
      // blocks are cached.
      let changed = coords;
      for (let coarse = level + 1; coarse < this.numScaleLevels() && changed.length > 0; ++coarse) {
        let ratio = this.ratio(coarse, coarse - 1);
        let {dims} = this.levelInfo(coarse);
        let fineDims = this.levelInfo(coarse - 1).dims;
        let seen = new Set();
        let next = [];
        for (let c of changed) {
          let q = [Math.floor(c[0] / ratio[0]), Math.floor(c[1] / ratio[1]), Math.floor(c[2] / ratio[2])];
          let key = q.join('/');
          if (seen.has(key)) continue;
          seen.add(key);
          if (q[0] >= dims[0] || q[1] >= dims[1] || q[2] >= dims[2]) continue;
          let groupValues = [], valid = [], complete = true;
          for (let dz = 0; dz < ratio[2] && complete; ++dz) {
            for (let dy = 0; dy < ratio[1] && complete; ++dy) {
              for (let dx = 0; dx < ratio[0]; ++dx) {
                let f = [q[0] * ratio[0] + dx, q[1] * ratio[1] + dy, q[2] * ratio[2] + dz];
                let inside = f[0] < fineDims[0] && f[1] < fineDims[1] && f[2] < fineDims[2];
                let v = inside ? this.getCachedVoxel(coarse - 1, f) : this.zero();
                if (v === undefined) {
                  complete = false;
                  break;
                }
                groupValues.push(v);
                valid.push(inside);
              }
            }
          }
          if (!complete) continue;
          let mode = WritableStack.labelMode(groupValues, valid);
          let old = this.getCachedVoxel(coarse, q);
          if (old === undefined || old === mode) continue;
          setCached(coarse, q, mode);
          next.push(q);
        }
        changed = next;
      }

      for (let key of changedBlocks) {
        let [l, x, y, z] = key.split('/').map(Number);
        this.cache.blockChanged(l, x, y, z);
      }
    }

    scheduleSync(delay = this.syncDelay) {
      if (this.destroyed) return;
      if (this._syncTimeout) {
        window.clearTimeout(this._syncTimeout);
      }
      this._syncTimeout = window.setTimeout(() => {
        this._syncTimeout = null;
        this.sync().catch(CATMAID.handleError);
      }, delay);
    }

    /**
     * Send all unsaved changes to the back-end, one scale level per request.
     *
     * @returns {Promise} Resolves once all changes are saved, or rejects with
     *                    the first error.
     */
    sync() {
      if (this._syncTimeout) {
        window.clearTimeout(this._syncTimeout);
        this._syncTimeout = null;
      }
      if (this._sync) {
        // Sync again after the running request.
        return this._sync.then(() => this.sync());
      }

      let unsaved = Array.from(this._edits.values())
          .filter(e => e.version !== e.savedVersion);
      if (unsaved.length === 0) {
        this._setState(WritableStackEditor.STATE_SAVED);
        this._checkWaitingBlocks();
        return Promise.resolve();
      }

      let level = unsaved[0].level;
      let batch = unsaved.filter(e => e.level === level)
          .slice(0, WritableStackEditor.MAX_BLOCKS_PER_REQUEST);

      this._setState(WritableStackEditor.STATE_SAVING);
      this._sync = this._sendBlocks(level, batch)
        .then(() => {
          this._failedSyncs = 0;
          this._sync = null;
          return this.sync();
        }, error => {
          this._sync = null;
          if (error instanceof CATMAID.BlockStateMatchingError) {
            this._handleConflict(level, batch, error);
            // Continue with the blocks that weren't stale.
            return this.sync();
          }
          // Keep the changes and try again later.
          ++this._failedSyncs;
          this._setState(WritableStackEditor.STATE_ERROR);
          this.scheduleSync(Math.min(60000, 2000 * Math.pow(2, this._failedSyncs)));
          throw error;
        });
      return this._sync;
    }

    /**
     * Extend a bounding box {min, max} (both inclusive) to include a voxel.
     */
    static extendBox(box, x, y, z) {
      let {min, max} = box;
      if (x < min[0]) min[0] = x;
      if (y < min[1]) min[1] = y;
      if (z < min[2]) min[2] = z;
      if (x > max[0]) max[0] = x;
      if (y > max[1]) max[1] = y;
      if (z > max[2]) max[2] = z;
    }

    /**
     * Copy the region of a block (N5 order) in a bounding box, along with the
     * same region of its mask. Data outside of the mask isn't used by the
     * back-end and is set to zero, because this compresses better.
     *
     * @returns {Object} {size, data, mask} of the region.
     */
    static cropBlock(data, mask, blockSize, {min, max}) {
      let [bx, by] = blockSize;
      let size = [0, 1, 2].map(d => max[d] - min[d] + 1);
      let croppedData = new data.constructor(size[0] * size[1] * size[2]);
      let croppedMask = new Uint8Array(croppedData.length);
      let target = 0;
      for (let z = min[2]; z <= max[2]; ++z) {
        for (let y = min[1]; y <= max[1]; ++y) {
          let source = min[0] + bx * (y + by * z);
          for (let x = 0; x < size[0]; ++x, ++source, ++target) {
            if (mask[source]) {
              croppedData[target] = data[source];
              croppedMask[target] = 1;
            }
          }
        }
      }
      return {size, data: croppedData, mask: croppedMask};
    }

    _sendBlocks(level, batch) {
      return CATMAID.N5ImageBlockSource.loadN5()
        .then(n5wasm => {
          let dtype = this.dataType();
          let attrs = this.tileSource.datasetAttributes[level];
          let maskAttrs = n5wasm.DatasetAttributes.from_json(
              Object.assign(attrs.to_json(), {dataType: 'uint8'}));
          let {blockSize} = this.levelInfo(level);
          let BlockType = n5wasm['VecDataBlock' + dtype.toUpperCase()];

          let form = new FormData();
          form.append('scale_level', level);
          let blocks = [];
          try {
            batch.forEach((entry, i) => {
              let gridPosition = entry.position.map(BigInt);
              let region = WritableStackEditor.cropBlock(entry.data, entry.mask, blockSize, entry.box);
              let size = Uint32Array.from(region.size);
              let block = new BlockType(size, gridPosition, region.data);
              let mask = new n5wasm.VecDataBlockUINT8(size, gridPosition, region.mask);
              try {
                form.append(`block${i}`, new Blob([block.encode(attrs)]), `block${i}`);
                form.append(`mask${i}`, new Blob([mask.encode(maskAttrs)]), `mask${i}`);
              } finally {
                block.free();
                mask.free();
              }
              blocks.push({
                grid_position: entry.position,
                etag: entry.etag,
                offset: entry.box.min.slice(),
              });
              entry.sending = entry.version;
            });
          } finally {
            maskAttrs.free();
          }
          form.append('blocks', JSON.stringify(blocks));
          let location = this._location;
          if (location) {
            form.append('location', JSON.stringify(location));
          }

          return CATMAID.fetch({
            url: `${this.projectId}/writable-stacks/${this.writableStack.id}/blocks`,
            method: 'POST',
            data: form,
            // Let the browser set the multipart content type.
            headers: {'Content-type': null},
            parallel: true,
          })
          .then(result => {
            // Keep a location of painting since the request was sent.
            if (this._location === location) {
              this._location = null;
            }
            return result;
          });
        })
        .then(result => this._handleWritten(level, batch, result));
    }

    _handleWritten(level, batch, {blocks, background}) {
      let sent = new Set(batch);
      let rebases = [];
      if (background) {
        this._expectBlockUpdates(batch);
      }
      for (let written of blocks) {
        let position = written.grid_position;
        let key = WritableStackEditor.blockKey(written.scale_level, position);
        let entry = this._edits.get(key);
        if (entry && sent.has(entry)) {
          entry.etag = written.etag;
          entry.savedVersion = entry.sending;
          entry.sending = null;
          // If the block was updated from finer scale levels, it has changes
          // that aren't known here.
          let outdated = written.rebased || entry.outdated;
          entry.outdated = false;
          if (outdated && entry.version === entry.savedVersion) {
            this._edits.delete(key);
            this.cache.unpin(written.scale_level, ...position);
            this._blockUpdated(written);
          } else if (outdated) {
            rebases.push(this._rebase(entry));
          } else if (entry.version === entry.savedVersion) {
            // No changes since the request was sent: the cached block matches
            // the server.
            this._edits.delete(key);
            this.cache.unpin(written.scale_level, ...position);
            this.cache.setStateID(written.scale_level, ...position, written.etag);
          }
        } else if (entry) {
          // This block also has unsaved changes on another scale level.
          rebases.push(this._rebase(entry));
        } else if (this._loading.has(key)) {
          // Painting on this block just started, maybe on a version from
          // before this save. The next save needs the current one.
          rebases.push(this._loading.get(key).then(
              loaded => loaded.etag === written.etag ? undefined : this._rebase(loaded),
              () => {}));
        } else {
          // Derived blocks of other scale levels
          this._blockUpdated(written);
        }
      }
      return Promise.all(rebases);
    }

    /**
     * Apply the unsaved changes of a block onto its current server version.
     */
    _rebase(entry) {
      let {blockSize} = this.levelInfo(entry.level);
      let key = WritableStackEditor.blockKey(entry.level, entry.position);
      let savedVersion = entry.savedVersion;
      return this.tileSource.readBlock(entry.level, ...entry.position)
        .then(({block, etag}) => {
          if (this._edits.get(key) !== entry) return;
          if (entry.sending !== null) {
            // This version might be from before the running save.
            entry.outdated = true;
            return;
          }
          if (entry.savedVersion !== savedVersion) return this._rebase(entry);
          let server = this._toFullBlock(block, blockSize);
          for (let i = 0; i < server.length; ++i) {
            if (entry.mask[i]) server[i] = entry.data[i];
          }
          entry.data.set(server);
          entry.etag = block ? (etag || null) : null;
          this.cache.blockChanged(entry.level, ...entry.position);
        });
    }

    /**
     * Remember that the coarser scale levels of saved blocks are updated in
     * the background, to reload them if no message arrives.
     */
    _expectBlockUpdates(batch) {
      this._outdatedRegions.push(...this._editedRegions(batch));
      this._restartOutdatedTimeout();
    }

    _restartOutdatedTimeout() {
      window.clearTimeout(this._outdatedTimeout);
      this._outdatedTimeout = window.setTimeout(() => this._reloadOutdatedRegions(),
          WritableStackEditor.BLOCK_UPDATE_TIMEOUT);
    }

    _finishBlockUpdates() {
      window.clearTimeout(this._outdatedTimeout);
      this._outdatedTimeout = null;
      this._outdatedRegions = [];
      if (this.destroyed) {
        WritableStack.off(WritableStack.EVENT_BLOCKS_UPDATED, this._handleUpdatedBlocks, this);
      }
      this._checkWaitingBlocks();
    }

    /**
     * Handle a new server version of a cached block without own edits. It is
     * reloaded, unless its data is the same already. This is checked soon, but
     * not right away, because it takes some milliseconds for big blocks. If
     * the block is still loading, this is done afterwards.
     */
    _blockUpdated(update) {
      let {scale_level: level, grid_position: position, etag, checksum} = update;
      let key = WritableStackEditor.blockKey(level, position);
      this._updatedBlocks.delete(key);
      if (this.cache.isLoading(level, ...position)) {
        this._handleOnceLoaded(key, update);
        return;
      }
      if (typeof checksum !== 'number' || !this.cache.getCached(level, ...position)) {
        this.cache.evict(level, ...position);
        return;
      }
      this._updatedBlocks.set(key, {level, position, etag, checksum, waiting: false});
      this._scheduleBlockChecks();
    }

    /**
     * Handle the update of a block once its running request is done, because
     * this request might still return the version from before the update.
     */
    _handleOnceLoaded(key, update) {
      let isWaiting = this._loadingUpdates.has(key);
      this._loadingUpdates.set(key, update);
      if (isWaiting) return;
      this.cache.whenLoaded(update.scale_level, ...update.grid_position).then(() => {
        // Layers that wait for the block should handle it first.
        window.setTimeout(() => {
          let lastUpdate = this._loadingUpdates.get(key);
          this._loadingUpdates.delete(key);
          this._handleUpdatedBlock(lastUpdate);
        }, 0);
      });
    }

    _scheduleBlockChecks() {
      if (this._checkTimeout !== null) return;
      this._checkTimeout = window.setTimeout(() => {
        this._checkTimeout = null;
        let start = performance.now();
        for (let [key, {waiting}] of this._updatedBlocks) {
          if (waiting) continue;
          if (performance.now() - start > WritableStackEditor.MAX_CHECK_TIME) {
            // Let the browser handle input and draw in between.
            this._scheduleBlockChecks();
            return;
          }
          this._checkUpdatedBlock(key);
        }
      }, 0);
    }

    /**
     * Check blocks again that contained unsaved changes.
     */
    _checkWaitingBlocks() {
      if (this._updatedBlocks.size === 0) return;
      for (let updated of this._updatedBlocks.values()) {
        updated.waiting = false;
      }
      this._scheduleBlockChecks();
    }

    /**
     * Compare a cached block to its new server version. If it has the same
     * data, only its state identifier is updated. Otherwise it is reloaded.
     * If it can differ because it already shows changes that aren't part of
     * this server version, it is checked again later, unless `wait` is false.
     */
    _checkUpdatedBlock(key, wait = true) {
      let updated = this._updatedBlocks.get(key);
      let {level, position, etag, checksum} = updated;
      this._updatedBlocks.delete(key);
      let block = this.cache.getCached(level, ...position);
      if (!block || this.cache.getStateID(level, ...position) === etag) return;

      if (this._edits.has(key) || this._loading.has(key)) {
        this._reloadBlock(level, position);
        return;
      }
      let {dims, blockSize} = this.levelInfo(level);
      let size = blockSize.map((b, d) => Math.min(b, dims[d] - position[d] * b));
      if (WritableStack.blockChecksum(block, size) === checksum) {
        this.cache.setStateID(level, ...position, etag);
      } else if (wait && this._hasPendingChanges(level, position)) {
        updated.waiting = true;
        this._updatedBlocks.set(key, updated);
      } else {
        this.cache.evict(level, ...position);
      }
    }

    /**
     * The regions of edited blocks that contain their changed voxels: {level,
     * min, max} (both inclusive) in voxels of the level.
     */
    _editedRegions(entries) {
      return entries.map(({level, position, box}) => {
        let {blockSize} = this.levelInfo(level);
        return {
          level,
          min: box.min.map((c, d) => c + position[d] * blockSize[d]),
          max: box.max.map((c, d) => c + position[d] * blockSize[d]),
        };
      });
    }

    /**
     * Whether a block contains voxels of a region that can be on another scale
     * level.
     */
    _overlapsRegion(level, position, region) {
      let {blockSize} = this.levelInfo(level);
      let coarse = Math.max(level, region.level);
      // Compare both in voxels of the finer scale level.
      let blockRatio = level === coarse ? this.ratio(level, region.level) : [1, 1, 1];
      let regionRatio = level === coarse ? [1, 1, 1] : this.ratio(region.level, level);
      return position.every((p, d) => {
        let size = blockSize[d] * blockRatio[d];
        return (region.max[d] + 1) * regionRatio[d] > p * size &&
            region.min[d] * regionRatio[d] < (p + 1) * size;
      });
    }

    /**
     * Whether a block can show changes that aren't saved yet or that aren't
     * part of this scale level on the server yet.
     */
    _hasPendingChanges(level, position) {
      let unsaved = Array.from(this._edits.values()).filter(e => e.version !== e.savedVersion);
      return this._editedRegions(unsaved)
          .concat(this._outdatedRegions.filter(r => r.level < level))
          .some(region => this._overlapsRegion(level, position, region));
    }

    /**
     * Load the server version of a block next time it is needed. Unsaved
     * changes are kept.
     */
    _reloadBlock(level, position) {
      let key = WritableStackEditor.blockKey(level, position);
      this._updatedBlocks.delete(key);
      let entry = this._edits.get(key);
      if (entry && entry.sending !== null) {
        entry.outdated = true;
      } else if (entry) {
        this._rebase(entry).catch(CATMAID.handleError);
      } else if (this._loading.has(key)) {
        this._loading.get(key)
          .then(() => this._reloadBlock(level, position))
          .catch(CATMAID.handleError);
      } else if (this.cache.has(level, ...position)) {
        this.cache.evict(level, ...position);
      }
    }

    _handleUpdatedBlock(update) {
      let {scale_level: level, grid_position: position, etag} = update;
      let key = WritableStackEditor.blockKey(level, position);
      let entry = this._edits.get(key);
      let current = entry ? entry.etag : this.cache.getStateID(level, ...position);
      if (current === etag) {
        this._updatedBlocks.delete(key);
      } else if (entry || this._loading.has(key)) {
        this._reloadBlock(level, position);
      } else if (this.cache.has(level, ...position) ||
          this.cache.isLoading(level, ...position)) {
        this._blockUpdated(update);
      }
    }

    _handleUpdatedBlocks(writableStackId, blocks, done) {
      if (writableStackId !== this.writableStack.id) return;
      for (let block of blocks) {
        this._handleUpdatedBlock(block);
      }
      if (done) {
        this._finishBlockUpdates();
      } else if (this._outdatedTimeout !== null) {
        this._restartOutdatedTimeout();
      }
    }

    /**
     * Reload all cached blocks of coarser scale levels that contain saved
     * regions, because there was no message about their update.
     */
    _reloadOutdatedRegions() {
      let regions = this._outdatedRegions;
      this._finishBlockUpdates();
      for (let key of this.cache.cachedBlockKeys()) {
        let [level, ...position] = key.split('/').map(Number);
        let isOutdated = regions.some(region => {
          return level > region.level && this._overlapsRegion(level, position, region);
        });
        if (isOutdated) this._reloadBlock(level, position);
      }
    }

    _handleConflict(level, batch, error) {
      let stale = new Set(error.staleBlocks.map(b =>
          WritableStackEditor.blockKey(b.scale_level, b.grid_position)));
      for (let entry of batch) {
        let key = WritableStackEditor.blockKey(entry.level, entry.position);
        if (stale.has(key)) {
          this._edits.delete(key);
          this.cache.evict(entry.level, ...entry.position);
        } else {
          entry.sending = null;
        }
      }
      // Other scale levels might show changes that were discarded.
      this.reloadUnchanged();
      this._setState(WritableStackEditor.STATE_CONFLICT);
      CATMAID.warn(`${stale.size} block(s) of "${this.writableStack.name}" ` +
          'were changed elsewhere in the meantime, your changes in them were reset');
      this.trigger(WritableStackEditor.EVENT_CONFLICT, error.staleBlocks);
    }

    /**
     * Reload all cached blocks without unsaved changes from the server.
     */
    reloadUnchanged() {
      this._updatedBlocks.clear();
      for (let key of this.cache.cachedBlockKeys()) {
        if (this._edits.has(key) || this._loading.has(key)) continue;
        let [l, x, y, z] = key.split('/').map(Number);
        this.cache.evict(l, x, y, z);
      }
    }

    /**
     * Save remaining changes and stop editing.
     */
    destroy() {
      let done = this.hasUnsavedChanges() ? this.sync() : Promise.resolve();
      this.destroyed = true;
      // Running updates are still handled, because the cache is shared.
      let finish = () => {
        if (this._outdatedTimeout === null) this._finishBlockUpdates();
      };
      done.then(finish, finish);
      return done;
    }
  }

  // Time in ms after the last change before changes are sent to the server.
  WritableStackEditor.SYNC_DELAY = 1000;
  WritableStackEditor.MAX_BLOCKS_PER_REQUEST = 64;
  // Time in ms after which coarser scale levels are reloaded after a save, if
  // there was no message about their background update.
  WritableStackEditor.BLOCK_UPDATE_TIMEOUT = 15000;
  // Time in ms after which comparing updated blocks to their server version is
  // interrupted, so that the browser stays responsive.
  WritableStackEditor.MAX_CHECK_TIME = 10;
  // Number of finer scale levels that are updated right away while painting.
  WritableStackEditor.MAX_DISPLAY_LEVELS = 3;

  WritableStackEditor.STATE_SAVED = 'saved';
  WritableStackEditor.STATE_UNSAVED = 'unsaved';
  WritableStackEditor.STATE_SAVING = 'saving';
  WritableStackEditor.STATE_ERROR = 'error';
  WritableStackEditor.STATE_CONFLICT = 'conflict';

  WritableStackEditor.EVENT_STATE_CHANGED = 'writable_stack_editor_state_changed';
  WritableStackEditor.EVENT_CONFLICT = 'writable_stack_editor_conflict';

  CATMAID.WritableStack = WritableStack;
  CATMAID.WritableStackEditor = WritableStackEditor;

})(CATMAID);
