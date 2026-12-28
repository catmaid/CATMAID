(function(CATMAID) {

  "use strict";

  /**
   * Convert a CSS hex color into a packed little endian RGBA value (opaque).
   */
  function packColor(hex) {
    let c = new THREE.Color(hex);
    return ((Math.round(c.r * 255)) |
        (Math.round(c.g * 255) << 8) |
        (Math.round(c.b * 255) << 16) |
        (255 << 24)) >>> 0;
  }

  const UINT32_MASK = BigInt(0xffffffff);
  const BIGINT_32 = BigInt(32);

  // Hash colors are computed with integer math only, so that the CPU and the
  // GPU (LabelColorShaderStep) give exactly the same colors. Hues are in
  // [0, 49152): the corners of the HSL color ramp (1/6, 1/2 and 2/3 of the
  // color wheel) are integers then.

  /**
   * One color channel (0-255) of a hue, like for an HSL color with a
   * saturation of 0.8 and a lightness of 0.55.
   */
  function hueChannel(h) {
    if (h < 8192) return Math.floor((238141440 + 110160 * h) / 4915200);
    if (h < 24576) return 232;
    if (h < 32768) return Math.floor((238141440 + 110160 * (32768 - h)) / 4915200);
    return 48;
  }

  /**
   * The 32 bit number hash colors are computed from: the label itself or, for
   * 64 bit labels, both halves combined.
   */
  function hashColorInput(value) {
    if (typeof value !== 'number') {
      return (Number(value & UINT32_MASK) ^ Number((value >> BIGINT_32) & UINT32_MASK)) >>> 0;
    }
    return Number(value) >>> 0;
  }

  /**
   * A deterministic color for labels without a defined color, as packed
   * little endian RGBA value (opaque). It is computed for many labels while
   * coloring blocks, so it avoids allocations.
   */
  function hashColorPacked(value) {
    // Fibonacci hashing spreads neighboring labels around the color wheel.
    let h = (Math.imul(hashColorInput(value), 0x9E3779B9) >>> 18) * 3;
    let r = hueChannel((h + 16384) % 49152);
    let g = hueChannel(h);
    let b = hueChannel((h + 32768) % 49152);
    return (r | (g << 8) | (b << 16) | (255 << 24)) >>> 0;
  }

  // The same as hueChannel() and hashColorPacked() in GLSL.
  const HASH_COLOR_GLSL = `
uint labelHueChannel(uint h) {
  if (h < 8192u) return (238141440u + 110160u * h) / 4915200u;
  if (h < 24576u) return 232u;
  if (h < 32768u) return (238141440u + 110160u * (32768u - h)) / 4915200u;
  return 48u;
}

vec4 labelHashColor(uint n) {
  uint h = ((n * 0x9E3779B9u) >> 18u) * 3u;
  return vec4(float(labelHueChannel((h + 16384u) % 49152u)),
      float(labelHueChannel(h)),
      float(labelHueChannel((h + 32768u) % 49152u)), 255.0) / 255.0;
}`;

  // Float values are hashed by their float32 bit pattern.
  const floatValue = new Float32Array(1);
  const floatBits = new Uint32Array(floatValue.buffer);

  function float32Bits(value) {
    floatValue[0] = value;
    return floatBits[0];
  }

  /**
   * A deterministic color for labels without a defined color, as CSS hex
   * string. Values of float data types (dtype) are colored by their float32
   * bit pattern.
   */
  CATMAID.WritableStack.hashColor = function(value, dtype = undefined) {
    if (dtype && CATMAID.WritableStack.isFloatDtype(dtype)) {
      value = float32Bits(Number(value));
    }
    let c = hashColorPacked(value);
    let rgb = ((c & 0xff) << 16) | (c & 0xff00) | ((c >>> 16) & 0xff);
    return '#' + rgb.toString(16).padStart(6, '0');
  };

  // Colors of recently shown labels are cached in a table with this many
  // slots (bits).
  const COLOR_CACHE_BITS = 12;

  // The GPU finds defined label colors in a hash table with linear probing,
  // stored in an RGBA32UI texture with the entries (low 32 bits, high 32
  // bits, packed color, 1). Its slots are used by at most half and lookups
  // take at most this many probes.
  const MAX_LABEL_TABLE_PROBES = 64;
  const MAX_LABEL_TABLE_WIDTH = 2048;

  function labelTableSlot(lo, hi, shift) {
    return ((Math.imul(lo, 0x9E3779B1) ^ Math.imul(hi, 0x85EBCA77)) >>> 0) >>> shift;
  }

  /**
   * Build the GPU hash table of the passed in label colors (Map of label
   * value to packed color).
   */
  function makeLabelTable(labelColors) {
    let bits = Math.max(4, Math.ceil(Math.log2(Math.max(1, labelColors.size) * 2)));
    while (true) {
      let size = 1 << bits, mask = size - 1, shift = 32 - bits;
      let data = new Uint32Array(size * 4);
      let probes = 1;
      for (let [value, color] of labelColors) {
        let lo, hi;
        if (typeof value === 'number') {
          lo = value >>> 0;
          hi = 0;
        } else {
          lo = Number(value & UINT32_MASK);
          hi = Number((value >> BIGINT_32) & UINT32_MASK);
        }
        let slot = labelTableSlot(lo, hi, shift);
        let n = 1;
        while (data[slot * 4 + 3] !== 0) {
          slot = (slot + 1) & mask;
          ++n;
        }
        data.set([lo, hi, color, 1], slot * 4);
        probes = Math.max(probes, n);
      }
      if (probes <= MAX_LABEL_TABLE_PROBES) {
        let width = Math.min(size, MAX_LABEL_TABLE_WIDTH);
        return {data, width, height: size / width, mask, shift, probes};
      }
      ++bits;
    }
  }

  /**
   * A shader step of typed sprites (see CATMAID.Pixi.TypedSpriteRenderer) that
   * turns labels into colors: defined labels get their color from the label
   * table of the layer, others a hash color and the background (0) is
   * transparent. Unsigned labels up to 32 bits are expected in the red channel
   * of integer textures, 64 bit labels in all four channels (16 bits each,
   * least significant first).
   */
  class LabelColorShaderStep {
    constructor(layer) {
      this.layer = layer;
    }

    glslHeaders(baseDataType) {
      let bigLabels = baseDataType.dataType.endsWith('64');
      return `
uniform highp usampler2D uLabelTable;
uniform uint uLabelTableMask;
uniform uint uLabelTableShift;
uniform uint uLabelTableWidth;
uniform uint uLabelTableProbes;
${HASH_COLOR_GLSL}

vec4 labelColor(uvec4 s) {
  uvec2 label = ${bigLabels ? 'uvec2(s.r | (s.g << 16u), s.b | (s.a << 16u))' : 'uvec2(s.r, 0u)'};
  if (label.x == 0u && label.y == 0u) return vec4(0.0);
  uint slot = ((label.x * 0x9E3779B1u) ^ (label.y * 0x85EBCA77u)) >> uLabelTableShift;
  for (uint i = 0u; i < ${MAX_LABEL_TABLE_PROBES}u; ++i) {
    if (i >= uLabelTableProbes) break;
    uvec4 e = texelFetch(uLabelTable, ivec2(slot % uLabelTableWidth, slot / uLabelTableWidth), 0);
    if (e.a == 0u) break;
    if (e.r == label.x && e.g == label.y) {
      return vec4(float(e.b & 255u), float((e.b >> 8u) & 255u),
          float((e.b >> 16u) & 255u), 255.0) / 255.0;
    }
    slot = (slot + 1u) & uLabelTableMask;
  }
  return labelHashColor(label.x ^ label.y);
}`;
    }

    glsl(baseDataType, stepN) {
      return `vec4 step${stepN + 1} = labelColor(step${stepN});`;
    }

    setAttrs(attrs, baseDataType, context) {
      this.textureUnit = context.firstReservedTextureUnit;
      attrs.uLabelTable = this.textureUnit;
      this.layer._setLabelTableUniforms(attrs);
    }
  }

  // Mirrors of painting data layers in use, to remove them from their stack
  // when the last layer using them is closed.
  const mirrorUsage = new Map();

  /**
   * A layer that shows the labels of a writable stack: defined labels use
   * their color, other labels a hash color and the background (0) is
   * transparent. Labels are colored on the CPU by default, which works the
   * same for all integer data types (including uint64) and costs nothing
   * while views are drawn. Optionally, labels are colored on the GPU instead
   * (labelColoring 'gpu', needs WebGL 2): blocks are uploaded as integer
   * textures and a shader step (LabelColorShaderStep) colors them while they
   * are drawn. Both give the same colors. Float values (raw float32
   * volumes) are always colored on the CPU, values without defined color
   * get the hash color of their float32 bit pattern.
   *
   * The Object Label Color Map filter of PixiLayer isn't used for this:
   *
   * - Filters only see the rendered RGBA8 output of a layer. Data types other
   *   than uint8 and uint32 are uploaded as integer textures and rendered as
   *   grayscale, clamped and normalized to the value range of the layer. The
   *   label values are lost before the filter runs: different labels end up
   *   with the same color, and uint64 labels are hard to tell apart from the
   *   background. Only uint32 labels (packed into RGBA8) keep their value.
   * - The filter only knows hash colors, it can't show the colors defined for
   *   the labels of a writable stack.
   *
   * Coloring on the CPU costs a loop over each slice before its texture is
   * uploaded (see _sliceToTexture()). To keep this fast for views with many
   * labels, hash colors are computed without allocations and the colors of
   * 32 bit labels are cached in a small fixed size table. Coloring on the GPU
   * costs uploading the labels instead of colors (the same size for 32 bit
   * labels) and a table lookup per drawn pixel.
   */
  class PaintingDataLayer extends CATMAID.PixiImageBlockLayer {
    constructor(stackViewer, writableStack, opacity = PaintingDataLayer.DEFAULT_OPACITY) {
      let stack = stackViewer.primaryStack;
      let mirror = CATMAID.WritableStack.getMirrorData(project.id, writableStack);
      stack.setMirror(mirror);
      mirrorUsage.set(mirror.id, (mirrorUsage.get(mirror.id) || 0) + 1);

      super(stackViewer, `Painting: ${writableStack.name}`, stack, mirror.id,
          true, opacity, false, CATMAID.StackLayer.INTERPOLATION_MODES.NEAREST,
          false, false);

      this.isOrderable = true;
      this.isHideable = true;
      // Labels are colored here, label stack annotations don't add a filter.
      this.colorsLabels = true;
      this.writableStack = writableStack;
      this._mirrorId = mirror.id;
      this._colorCacheKeys = new Uint32Array(1 << COLOR_CACHE_BITS);
      this._colorCacheColors = new Uint32Array(1 << COLOR_CACHE_BITS);
      // Coloring on the GPU: an own typed sprite renderer and the label
      // table texture, created when needed.
      this._labelRenderer = null;
      this._labelTable = null;
      this._labelTableTexture = null;
      this.labelColoring = 'cpu';
      let settings = CATMAID.PaintingController && CATMAID.PaintingController.Settings.session;
      if (settings && settings.label_coloring === 'gpu') {
        this.setLabelColoring('gpu');
      }
      this.setLabels(CATMAID.WritableStack.coloredLabels(writableStack));
    }

    unregister() {
      this._destroyLabelRenderer();
      super.unregister();
      let usage = (mirrorUsage.get(this._mirrorId) || 1) - 1;
      if (usage > 0) {
        mirrorUsage.set(this._mirrorId, usage);
      } else {
        mirrorUsage.delete(this._mirrorId);
        this.stack.removeMirror(this._mirrorId);
      }
    }

    /**
     * Use the colors of the passed in labels ({value, color}) and redraw.
     */
    setLabels(labels) {
      let dtype = this.writableStack.metadata.dtype || 'uint32';
      this.labelColors = new Map();
      for (let label of labels) {
        try {
          let value = CATMAID.WritableStack.parseLabelValue(label.value, dtype);
          this.labelColors.set(value, packColor(label.color));
        } catch (error) {
          CATMAID.warn(`Ignoring label "${label.name}": ${error.message}`);
        }
      }
      // Key 0 marks empty slots, the background is never looked up.
      this._colorCacheKeys.fill(0);
      this._labelTable = makeLabelTable(this.labelColors);
      this._labelTableChanged = true;
      this.refreshTiles();
    }

    /**
     * Color labels on the CPU ('cpu') or on the GPU ('gpu'). The GPU needs
     * WebGL 2, without it labels stay colored on the CPU.
     */
    setLabelColoring(mode) {
      if (mode !== 'cpu' && mode !== 'gpu') {
        throw new CATMAID.ValueError(`Unknown label coloring: ${mode}`);
      }
      if (mode === 'gpu' && !(this._context.renderer.gl instanceof WebGL2RenderingContext)) {
        CATMAID.warn('Coloring labels on the GPU needs WebGL 2, coloring them on the CPU');
        mode = 'cpu';
      }
      if (mode === 'gpu' && this._floatValues) {
        // The GPU shader colors integer labels only.
        mode = 'cpu';
      }
      if (mode === this.labelColoring) return;
      this.labelColoring = mode;
      this.integerTextures = mode === 'gpu';
      // New tiles with the sprites and textures of the new mode. Tiles that
      // aren't initialized yet use the mode when they are.
      if (this._tiles && this._tiles.length) {
        this.reinitTiles();
      }
      if (mode === 'cpu') {
        this._destroyLabelRenderer();
      }
    }

    _destroyLabelRenderer() {
      if (this._labelRenderer) {
        this._labelRenderer.destroy(this._context.renderer);
        this._labelRenderer = null;
      }
      if (this._labelTableTexture) {
        let renderer = this._context.renderer;
        if (renderer) {
          renderer.unbindTexture(this._labelTableTexture);
        }
        // The GL texture was created here, Pixi doesn't manage it.
        for (let glTex of Object.values(this._labelTableTexture._glTextures)) {
          glTex.destroy();
        }
        this._labelTableTexture._glTextures = {};
        this._labelTableTexture.destroy();
        this._labelTableTexture = null;
      }
    }

    _setLabelTableUniforms(uniforms) {
      let table = this._labelTable;
      uniforms.uLabelTableMask = table.mask;
      uniforms.uLabelTableShift = table.shift;
      uniforms.uLabelTableWidth = table.width;
      uniforms.uLabelTableProbes = table.probes;
    }

    /**
     * Bind the label table to the texture unit the shader reads it from,
     * after uploading it if it changed. Called before label sprites are drawn.
     */
    _bindLabelTable(plugin) {
      let renderer = plugin.renderer;
      let gl = renderer.gl;
      let table = this._labelTable;
      let changed = this._labelTableChanged;
      if (!this._labelTableTexture) {
        this._labelTableTexture = new PIXI.BaseTexture();
        changed = true;
      }
      let glTex = this._labelTableTexture._glTextures[renderer.CONTEXT_UID];
      if (!glTex) {
        glTex = new PIXI.glCore.GLTexture(gl, table.width, table.height, gl.RGBA32UI, gl.UNSIGNED_INT);
        this._labelTableTexture._glTextures[renderer.CONTEXT_UID] = glTex;
        changed = true;
      }
      let unit = plugin.MAX_TEXTURES;
      renderer.bindTexture(this._labelTableTexture, unit, true);
      if (changed) {
        glTex.width = table.width;
        glTex.height = table.height;
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, table.width, table.height, 0,
            gl.RGBA_INTEGER, gl.UNSIGNED_INT, table.data);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        renderer.bindShader(plugin.shader);
        this._setLabelTableUniforms(plugin.shader.uniforms);
        this._labelTableChanged = false;
      }
    }

    getLayerSettings() {
      let settings = super.getLayerSettings();
      // The min/max of the grayscale shader doesn't apply to labels.
      settings.delete('Preprocessing');
      settings.set('Labels', [{
        name: 'labelColoring',
        displayName: 'Label coloring',
        type: 'select',
        value: this.labelColoring,
        options: [['cpu', 'CPU'], ['gpu', 'GPU (WebGL 2)']],
        help: 'Color labels on the CPU before blocks are shown or on the ' +
            'GPU while they are drawn. Both give the same colors.',
      }]);
      return settings;
    }

    setLayerSetting(name, value) {
      if (name === 'labelColoring') {
        this.setLabelColoring(value);
      } else {
        super.setLayerSetting(name, value);
      }
    }

    /**
     * Mark all tiles as outdated and redraw.
     */
    refreshTiles() {
      if (!this._tiles) return;
      for (let row of this._tiles) {
        for (let tile of row) {
          tile.coord = [-1, -1, -1, -1, -1];
        }
      }
      if (this._tiles.length) {
        this.redraw();
      }
    }

    _colorFor(value) {
      if (typeof value === 'number') {
        let slot = Math.imul(value, 0x9E3779B1) >>> (32 - COLOR_CACHE_BITS);
        if (this._colorCacheKeys[slot] === value) {
          return this._colorCacheColors[slot];
        }
        let color = this.labelColors.get(value);
        if (color === undefined) color = hashColorPacked(value);
        this._colorCacheKeys[slot] = value;
        this._colorCacheColors[slot] = color;
        return color;
      }
      let color = this.labelColors.get(value);
      return color === undefined ? hashColorPacked(value) : color;
    }

    /**
     * The color of a float value, cached by its bit pattern.
     */
    _colorForFloat(value) {
      let bits = float32Bits(value);
      let slot = Math.imul(bits, 0x9E3779B1) >>> (32 - COLOR_CACHE_BITS);
      if (this._colorCacheKeys[slot] === bits) {
        return this._colorCacheColors[slot];
      }
      let color = this.labelColors.get(value);
      if (color === undefined) color = hashColorPacked(bits);
      this._colorCacheKeys[slot] = bits;
      this._colorCacheColors[slot] = color;
      return color;
    }

    _sliceToTexture(slice, pixiTex) {
      if (this.labelColoring === 'gpu') {
        // Labels are uploaded as integer textures and colored by the shader.
        return super._sliceToTexture(slice, pixiTex);
      }
      let [w, h] = slice.shape;
      // The colors are copied when they are uploaded, the buffer can be
      // reused.
      let colors = this._colorBuffer;
      if (!colors || colors.length !== w * h) {
        colors = this._colorBuffer = new Uint32Array(w * h);
      } else {
        colors.fill(0);
      }
      let {data, offset, stride} = slice.selection;
      let bigLabels = this._bigLabels;
      let floatValues = this._floatValues;
      // Look up colors only once per run of equal labels.
      let lastValue = 0, lastColor = 0;
      for (let j = 0; j < h; ++j) {
        let rowOffset = offset + j * stride[1];
        for (let i = 0; i < w; ++i) {
          let v = data[rowOffset + i * stride[0]];
          if (v == 0) continue;
          if (v !== lastValue) {
            lastValue = v;
            lastColor = floatValues ? this._colorForFloat(v) :
                this._colorFor(typeof v === 'number' && bigLabels ? BigInt(v) : v);
          }
          colors[i + w * j] = lastColor;
        }
      }
      // Upload as 8 bit RGBA texture, the format of uint32 data.
      let rgba = new nj.NdArray(nj.ndarray(colors, [w, h], [1, w]));
      return super._sliceToTexture(rgba, pixiTex);
    }

    get _bigLabels() {
      return (this.writableStack.metadata.dtype || '').endsWith('64');
    }

    get _floatValues() {
      return CATMAID.WritableStack.isFloatDtype(this.writableStack.metadata.dtype || '');
    }

    /**
     * Painting changes many blocks in quick succession. Changed blocks that
     * are cached are updated in place. For other blocks (e.g. evicted ones),
     * only one redraw is made for all changes of a frame, because a redraw
     * aborts the block reads of the previous one.
     */
    _onBlockChanged({zoomLevel, x, y, z}) {
      let block = this._blockCache.getCached(zoomLevel, x, y, z);
      [x, y, z] = CATMAID.tools.permute([x, y, z], this.dimPerm);
      if (block) block = block.transpose(...this.dimPerm);
      let updated = false, outdated = false;
      for (let tiles of [this._tiles, this._tilesBuffer]) {
        if (!tiles) continue;
        for (let row of tiles) {
          for (let tile of row) {
            let c = tile.coord;
            if (!c || c[0] !== zoomLevel || c[1] !== x || c[2] !== y || c[3] !== z) continue;
            if (block && tile.loaded !== false) {
              this._sliceToTexture(this._sliceBlock(block, c[4] % this.blockSizeZ), tile.texture);
              updated = true;
            } else {
              tile.coord = [-1, -1, -1, -1, -1];
              outdated = true;
            }
          }
        }
      }
      if (updated) {
        this._renderIfReady();
      }
      if (outdated && !this._redrawScheduled) {
        this._redrawScheduled = true;
        window.requestAnimationFrame(() => {
          this._redrawScheduled = false;
          this.redraw();
        });
      }
    }

    _dtypeTileConstructor(dtype) {
      // Until the data type is known, tiles are placeholders. They are
      // initialized again once the tile source is ready.
      if (this.labelColoring !== 'gpu' || !dtype) {
        return PIXI.Sprite;
      }
      if (this._labelRenderer && this._labelRenderer.dataType !== dtype) {
        this._destroyLabelRenderer();
      }
      if (!this._labelRenderer) {
        this._labelRenderer = new CATMAID.Pixi.OwnedRendererTypedSprites(
            dtype, this._context.renderer, {
              steps: [new LabelColorShaderStep(this)],
              integerTextures: true,
              reservedTextureUnits: 1,
              beforeFlush: plugin => this._bindLabelTable(plugin),
            });
      }
      return this._labelRenderer.spriteConstructor;
    }

    _checkDataType(dtype) {
      // Labels of all integer types are colored before they are shown.
    }

    _setPermissibleInterpolationMode(dtype) {
      // Labels are never interpolated.
      if (this.getEffectiveInterpolationMode() !== CATMAID.StackLayer.INTERPOLATION_MODES.NEAREST) {
        this.setInterpolationMode(CATMAID.StackLayer.INTERPOLATION_MODES.NEAREST);
      }
    }

    /**
     * Get the painting data layer of a writable stack in a stack viewer.
     */
    static get(stackViewer, writableStackId) {
      return stackViewer.getLayer(PaintingDataLayer.layerKey(writableStackId));
    }

    static layerKey(writableStackId) {
      return `painting-data-${writableStackId}`;
    }

    /**
     * Show a writable stack in a stack viewer, if it isn't shown already.
     */
    static show(stackViewer, writableStack) {
      if (stackViewer.primaryStack.id !== writableStack.stack_id) {
        throw new CATMAID.ValueError(`The painting layer "${writableStack.name}" ` +
            `belongs to stack ${writableStack.stack_id}, not to the stack of this viewer`);
      }
      let key = PaintingDataLayer.layerKey(writableStack.id);
      let layer = stackViewer.getLayer(key);
      if (!layer) {
        layer = new PaintingDataLayer(stackViewer, writableStack);
        stackViewer.addLayer(key, layer);
        stackViewer.redraw();
        if (stackViewer.layercontrol) {
          stackViewer.layercontrol.refresh();
        }
      }
      return layer;
    }

    static hide(stackViewer, writableStackId) {
      let key = PaintingDataLayer.layerKey(writableStackId);
      if (stackViewer.getLayer(key)) {
        stackViewer.removeLayer(key);
        stackViewer.redraw();
      }
    }

    /**
     * Reload all blocks of a writable stack, e.g. to see changes others made.
     */
    static reload(writableStack) {
      let mirror = CATMAID.WritableStack.getMirrorData(project.id, writableStack);
      let source = CATMAID.TileSources.getCached(mirror.id, mirror.tile_source_type,
          mirror.image_base, mirror.file_extension, mirror.tile_width, mirror.tile_height);
      let cache = CATMAID.ImageBlock.GlobalCacheManager.get(source);
      for (let key of cache.cachedBlockKeys()) {
        let [l, x, y, z] = key.split('/').map(Number);
        // Keep blocks with unsaved changes.
        if (!cache._pinned.has(key)) {
          cache.evict(l, x, y, z);
        }
      }
    }
  }

  PaintingDataLayer.DEFAULT_OPACITY = 0.6;


  /**
   * The painting layer is a transparent canvas on top of the stack viewer
   * that catches pointer events of the painting tool and shows the brush. It
   * converts brush strokes into voxels of the writable stack's scale level
   * that is shown, and paints them with the tool's editor.
   *
   * Voxel coordinates of the view ("view coordinates") are in the orientation
   * of the stack viewer, the editor uses the orientation of the stored data
   * ("data coordinates"). Both are the same, except in orthogonal views.
   */
  function PaintingLayer (stackViewer, tool, dataLayer) {
    this.stackViewer = stackViewer;
    this.dataLayer = dataLayer;
    this.paintingTool = tool;
    this.stack = stackViewer.primaryStack;

    this.view = document.createElement('canvas');
    this.view.classList.add('paintinglayer');
    this.context = this.view.getContext('2d');

    this.opacity = 1;
    this.visible = true;
    this.isHideable = true;
    this.name = "Data Painting";

    // The last known pointer position on the view, for drawing the brush.
    this.cursor = null;

    if (this.visible) {
      this.stackViewer.getView().appendChild(this.view);
    }
  }

  PaintingLayer.prototype.getLayerName = function () {
    return "Painting layer";
  };

  PaintingLayer.prototype.setOpacity = function (val) {
    this.view.style.opacity = val;
    this.opacity = val;
  };

  PaintingLayer.prototype.getOpacity = function () {
    return this.opacity;
  };

  PaintingLayer.prototype.redraw = function (completionCallback) {
    this.drawCursor();
    if (completionCallback) {
      completionCallback();
    }
  };

  PaintingLayer.prototype.resize = function (width, height) {
    this.view.width = width;
    this.view.height = height;
    this.redraw();
  };

  PaintingLayer.prototype.show = function () {
    this.view.style.display = "block";
  };

  PaintingLayer.prototype.hide = function () {
    this.view.style.display = "none";
  };

  PaintingLayer.prototype.getView = function () {
    return this.view;
  };

  PaintingLayer.prototype.unregister = function () {
    if (this.stackViewer && this.view.parentNode == this.stackViewer.getView()) {
      this.stackViewer.getView().removeChild(this.view);
    }
  };

  PaintingLayer.prototype.setActive = function (active) {
    this.is_active = active;
  };

  /**
   * Convert voxel coordinates [x, y, z] in the orientation of a stack (e.g. of
   * an orthogonal view) into the orientation of its data and back.
   */
  PaintingLayer.viewToData = function(stack, coords) {
    return stack instanceof CATMAID.ReorientedStack ?
        CATMAID.tools.permute(coords, stack.selfToBasePerm) : coords;
  };

  PaintingLayer.dataToView = function(stack, coords) {
    return stack instanceof CATMAID.ReorientedStack ?
        CATMAID.tools.permute(coords, stack.baseToSelfPerm) : coords;
  };

  /**
   * The downsampling factors of the scale levels of a stack ({x, y, z}), in
   * the orientation of its data.
   */
  PaintingLayer.dataDownsampleFactors = function(stack) {
    return stack instanceof CATMAID.ReorientedStack ?
        stack.downsample_factors.map(f => CATMAID.tools.permuteCoord(f, stack.selfToBasePerm)) :
        stack.downsample_factors;
  };

  PaintingLayer.prototype.toData = function(coords) {
    return PaintingLayer.viewToData(this.stack, coords);
  };

  PaintingLayer.prototype.toView = function(coords) {
    return PaintingLayer.dataToView(this.stack, coords);
  };

  /**
   * Dimensions of a scale level in view coordinates.
   */
  PaintingLayer.prototype.viewDims = function(level) {
    return this.toView(this.paintingTool.getEditor().levelInfo(level).dims);
  };

  /**
   * The scale level painting happens on: the one the data layer shows.
   */
  PaintingLayer.prototype.getPaintLevel = function() {
    let stack = this.stackViewer.primaryStack;
    let zoom = this.stackViewer.s;
    if (zoom < stack.minZoomLevel || zoom % 1 !== 0) {
      zoom = Math.min(stack.MAX_S, Math.max(stack.minZoomLevel, Math.ceil(zoom)));
    }
    let editor = this.paintingTool.getEditor();
    let numLevels = editor ? editor.numScaleLevels() : stack.downsample_factors.length;
    return Math.max(0, Math.min(numLevels - 1, zoom));
  };

  /**
   * Convert a position on the view into continuous voxel coordinates of a
   * scale level, in view coordinates.
   */
  PaintingLayer.prototype.viewToVoxel = function(x, y, level) {
    let stackViewer = this.stackViewer;
    let stack = stackViewer.primaryStack;
    let screenPosition = stackViewer.screenPosition();
    let factors = stack.downsample_factors[level];
    let stackX = screenPosition.left + x / stackViewer.scale / stack.anisotropy(0).x;
    let stackY = screenPosition.top + y / stackViewer.scale / stack.anisotropy(0).y;
    return [
      stackX / factors.x,
      stackY / factors.y,
      Math.floor(stackViewer.z / factors.z),
    ];
  };

  /**
   * Size of a voxel of a scale level on screen.
   */
  PaintingLayer.prototype.voxelScreenSize = function(level) {
    let stackViewer = this.stackViewer;
    let stack = stackViewer.primaryStack;
    let factors = stack.downsample_factors[level];
    return [
      factors.x * stackViewer.scale * stack.anisotropy(0).x,
      factors.y * stackViewer.scale * stack.anisotropy(0).y,
    ];
  };

  /**
   * The voxels a brush covers, centered at a continuous voxel position. A
   * voxel is covered if its center is within the brush. The voxel at the
   * position is always covered.
   */
  PaintingLayer.brushVoxels = function(px, py, z, size, type, target) {
    let half = size / 2;
    let minX = Math.floor(px - half), maxX = Math.floor(px + half);
    let minY = Math.floor(py - half), maxY = Math.floor(py + half);
    let sqHalf = half * half;
    for (let y = minY; y <= maxY; ++y) {
      let dy = y + 0.5 - py;
      for (let x = minX; x <= maxX; ++x) {
        let dx = x + 0.5 - px;
        let covered = type === PaintingLayer.BRUSH_SQUARE ?
            (Math.abs(dx) <= half && Math.abs(dy) <= half) :
            (dx * dx + dy * dy <= sqHalf);
        if (covered) {
          target.set(`${x},${y}`, [x, y, z]);
        }
      }
    }
    let cx = Math.floor(px), cy = Math.floor(py);
    target.set(`${cx},${cy}`, [cx, cy, z]);
    return target;
  };

  /**
   * The voxels of a stroke from one view position to another with the current
   * brush of the painting tool, on the scale level that is shown. The value
   * and options of the stroke can be passed in (`settings`), otherwise the
   * ones of the painting tool are used.
   */
  PaintingLayer.prototype.strokeVoxels = function(x0, y0, x1, y1, settings = undefined) {
    let level = this.getPaintLevel();
    let brush = this.paintingTool.getBrush();
    let [ax, ay, z] = this.viewToVoxel(x0, y0, level);
    let [bx, by] = this.viewToVoxel(x1, y1, level);

    // Stamp the brush along the stroke, at least every half voxel.
    let voxels = new Map();
    let length = Math.hypot(bx - ax, by - ay);
    let step = Math.max(0.5, Math.min(brush.size / 4, 2));
    let n = Math.max(1, Math.ceil(length / step));
    for (let i = 0; i <= n; ++i) {
      let t = i / n;
      PaintingLayer.brushVoxels(ax + t * (bx - ax), ay + t * (by - ay), z,
          brush.size, brush.type, voxels);
    }
    return {
      level,
      coords: Array.from(voxels.values(), c => this.toData(c)),
      // Use the settings of the time of the stroke, painting can be delayed.
      value: settings ? settings.value : this.paintingTool.getPaintValue(),
      options: Object.assign({location: this.locationAt(x1, y1)},
          settings ? settings.options : this.paintingTool.getPaintOptions()),
    };
  };

  /**
   * The location of a view position to remember as last painting location:
   * voxel coordinates of the reference stack ({x, y, z}, data orientation)
   * and the zoom level of the stack viewer (s).
   */
  PaintingLayer.prototype.locationAt = function(x, y) {
    let [vx, vy, vz] = this.viewToVoxel(x, y, 0);
    let [dx, dy, dz] = this.toData([Math.floor(vx), Math.floor(vy), vz]);
    return {x: dx, y: dy, z: dz, s: this.stackViewer.s};
  };

  /**
   * Paint voxels (see strokeVoxels()) with the current label of the painting
   * tool.
   */
  PaintingLayer.prototype.paintVoxels = function({level, coords, value, options}) {
    let editor = this.paintingTool.getEditor();
    if (!editor) {
      CATMAID.warn('No painting layer selected');
      return Promise.resolve(0);
    }
    return editor.paint(level, coords, value, options);
  };

  /**
   * Paint a stroke from one view position to another.
   */
  PaintingLayer.prototype.paintStroke = function(x0, y0, x1, y1) {
    return this.paintVoxels(this.strokeVoxels(x0, y0, x1, y1));
  };

  /**
   * The seed voxel and the bounds of a fill at a view position: the visible
   * part of the current section, in view coordinates. The fill value can be
   * passed in, otherwise the one of the painting tool is used.
   */
  PaintingLayer.prototype.fillArea = function(x, y, value = undefined) {
    let level = this.getPaintLevel();
    let [px, py, z] = this.viewToVoxel(x, y, level);
    // Only voxels that are at least partly visible: the view ends before the
    // voxel at its right and bottom edge if the edge is on a voxel border.
    let [minX, minY] = this.viewToVoxel(0, 0, level).map(Math.floor);
    let [maxX, maxY] = this.viewToVoxel(this.view.width, this.view.height, level)
        .map(v => Math.ceil(v) - 1);
    return {level, seed: [Math.floor(px), Math.floor(py), z], min: [minX, minY],
        max: [maxX, maxY],
        value: value === undefined ? this.paintingTool.getPaintValue() : value,
        location: this.locationAt(x, y)};
  };

  /**
   * Fill the connected area (4-neighborhood) of the label at the seed of a
   * fill area (see fillArea()) with the current label, within its bounds. If
   * the fill area has a `requiredLabel`, only an area of this label is
   * filled. Areas that aren't enclosed by other labels, i.e. that reach the
   * bounds (e.g. after a click into empty space), aren't filled. The bounds
   * are the visible part of the section (see fillArea()), so boundaries
   * have to be visible. Nothing is filled if the painting data layer is
   * hidden.
   */
  PaintingLayer.prototype.fill = function({level, seed, min, max, value, requiredLabel, location}) {
    let editor = this.paintingTool.getEditor();
    if (!editor) {
      CATMAID.warn('No painting layer selected');
      return Promise.resolve(0);
    }
    // Boundaries have to be visible.
    if (this.dataLayer && (!this.dataLayer.visible || this.dataLayer.getOpacity() === 0)) {
      CATMAID.warn('The painting layer is hidden, only areas enclosed by visible ' +
          'labels can be filled');
      return Promise.resolve(0);
    }
    let z = seed[2];
    let dims = this.viewDims(level);
    let minX = Math.max(0, min[0]), minY = Math.max(0, min[1]);
    let maxX = Math.min(dims[0] - 1, max[0]), maxY = Math.min(dims[1] - 1, max[1]);
    if (seed[0] < minX || seed[0] > maxX || seed[1] < minY || seed[1] > maxY ||
        z < 0 || z >= dims[2]) {
      return Promise.resolve(0);
    }

    return editor.loadBlocks(level, this.toData([minX, minY, z]), this.toData([maxX, maxY, z]))
      .then(() => {
        let target = editor.getCachedVoxel(level, this.toData(seed));
        if (target === undefined || target === value) return 0;
        if (requiredLabel !== undefined && target !== requiredLabel) {
          CATMAID.status('Only areas of the active label can be erased with Alt');
          return 0;
        }
        let width = maxX - minX + 1;
        let visited = new Uint8Array(width * (maxY - minY + 1));
        let coords = [];
        let stack = [seed];
        let enclosed = true;
        visited[(seed[0] - minX) + width * (seed[1] - minY)] = 1;
        while (stack.length > 0) {
          let c = stack.pop();
          coords.push(c);
          if (c[0] === minX || c[0] === maxX || c[1] === minY || c[1] === maxY) {
            enclosed = false;
          }
          for (let [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            let nx = c[0] + dx, ny = c[1] + dy;
            if (nx < minX || nx > maxX || ny < minY || ny > maxY) continue;
            let i = (nx - minX) + width * (ny - minY);
            if (visited[i]) continue;
            visited[i] = 1;
            let n = [nx, ny, z];
            if (editor.getCachedVoxel(level, this.toData(n)) === target) {
              stack.push(n);
            }
          }
        }
        if (!enclosed) {
          CATMAID.warn('Only areas enclosed by other labels can be filled, this one ' +
              'reaches the edge of the visible part of the section');
          return 0;
        }
        return editor.paint(level, coords.map(c => this.toData(c)), value,
            {overwrite: true, onlyLabel: target, location});
      });
  };

  /**
   * Fill at a view position, see fill().
   */
  PaintingLayer.prototype.fillAt = function(x, y) {
    return this.fill(this.fillArea(x, y));
  };

  /**
   * The voxel at a view position on the scale level that is shown, in data
   * coordinates.
   */
  PaintingLayer.prototype.voxelAt = function(x, y) {
    let level = this.getPaintLevel();
    let [px, py, z] = this.viewToVoxel(x, y, level);
    return {level, coords: this.toData([Math.floor(px), Math.floor(py), z])};
  };

  /**
   * Get the label of a voxel (see voxelAt()), undefined outside the data.
   */
  PaintingLayer.prototype.labelAtVoxel = function({level, coords}) {
    let editor = this.paintingTool.getEditor();
    if (!editor) return Promise.resolve(undefined);
    let {dims} = editor.levelInfo(level);
    if (coords.some((v, d) => v < 0 || v >= dims[d])) return Promise.resolve(undefined);
    return editor.getVoxel(level, coords);
  };

  /**
   * Get the label at a view position.
   */
  PaintingLayer.prototype.labelAt = function(x, y) {
    return this.labelAtVoxel(this.voxelAt(x, y));
  };

  /**
   * Read the labels of a rectangle of a section in view coordinates (see
   * viewDims()) into a typed array of the data type, row by row. Voxels
   * without data are background.
   */
  PaintingLayer.prototype.readLabels = function(level, x0, y0, width, height, z) {
    let editor = this.paintingTool.getEditor();
    let dtype = editor.dataType();
    let labels = new (CATMAID.WritableStack.typedArrayForDtype(dtype))(width * height);
    let bigLabels = dtype.endsWith('64');
    let [bw, bh, bd] = this.toView(editor.levelInfo(level).blockSize);
    let x1 = x0 + width - 1, y1 = y0 + height - 1;
    let reoriented = this.stack instanceof CATMAID.ReorientedStack;
    return editor.loadBlocks(level, this.toData([x0, y0, z]), this.toData([x1, y1, z]))
      .then(() => {
        let bz = Math.floor(z / bd), lz = z - bz * bd;
        for (let by = Math.floor(y0 / bh); by * bh <= y1; ++by) {
          for (let bx = Math.floor(x0 / bw); bx * bw <= x1; ++bx) {
            let block = editor.cache.getCached(level, ...this.toData([bx, by, bz]));
            if (!block) continue;
            if (reoriented) block = block.transpose(...this.stack.baseToSelfPerm);
            let [sx, sy, sz] = block.shape;
            if (lz >= sz) continue;
            let ox = bx * bw, oy = by * bh;
            let fromX = Math.max(x0, ox), toX = Math.min(x1, ox + sx - 1);
            let fromY = Math.max(y0, oy), toY = Math.min(y1, oy + sy - 1);
            for (let y = fromY; y <= toY; ++y) {
              let row = width * (y - y0) - x0;
              for (let x = fromX; x <= toX; ++x) {
                let v = block.get(x - ox, y - oy, lz);
                // Empty slices of 64 bit data can contain Numbers.
                labels[row + x] = bigLabels && typeof v === 'number' ? BigInt(v) : v;
              }
            }
          }
        }
        return labels;
      });
  };

  PaintingLayer.prototype.setCursor = function(x, y) {
    this.cursor = (x === undefined || x === null) ? null : [x, y];
    this.drawCursor();
  };

  /**
   * Show the outline of the brush at the pointer position, on top of a shown
   * copy-match and, while interpolating, the previous area of the label.
   */
  PaintingLayer.prototype.drawCursor = function() {
    let ctx = this.context;
    ctx.clearRect(0, 0, this.view.width, this.view.height);
    let previousLabel = this.paintingTool.getInterpolationOverlay ?
        this.paintingTool.getInterpolationOverlay() : null;
    if (previousLabel) {
      previousLabel.draw(ctx, this);
    }
    let copyMatch = this.paintingTool.getCopyMatch ? this.paintingTool.getCopyMatch() : null;
    if (copyMatch) {
      copyMatch.draw(ctx);
    }
    // While painting, the brush outline is the only cursor.
    let painting = this.paintingTool.isPainting();
    this.view.classList.toggle('painting', painting);
    if (!this.cursor || !painting) return;

    let brush = this.paintingTool.getBrush();
    let [x, y] = this.cursor;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = this.paintingTool.getCursorColor();
    if (brush.type === PaintingLayer.BRUSH_FILL) {
      // A small cross hair
      ctx.beginPath();
      ctx.moveTo(x - 6, y);
      ctx.lineTo(x + 6, y);
      ctx.moveTo(x, y - 6);
      ctx.lineTo(x, y + 6);
      ctx.stroke();
    } else {
      let [sx, sy] = this.voxelScreenSize(this.getPaintLevel());
      let w = Math.max(2, brush.size * sx), h = Math.max(2, brush.size * sy);
      ctx.beginPath();
      if (brush.type === PaintingLayer.BRUSH_SQUARE) {
        ctx.rect(x - w / 2, y - h / 2, w, h);
      } else {
        ctx.ellipse(x, y, w / 2, h / 2, 0, 0, 2 * Math.PI);
      }
      ctx.stroke();
    }
    ctx.restore();
  };

  PaintingLayer.BRUSH_CIRCLE = 'circle';
  PaintingLayer.BRUSH_SQUARE = 'square';
  PaintingLayer.BRUSH_FILL = 'fill';

  // Export layer into CATMAID namespace
  CATMAID.PaintingLayer = PaintingLayer;
  CATMAID.PaintingDataLayer = PaintingDataLayer;

})(CATMAID);
