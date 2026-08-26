(function(CATMAID) {

  "use strict";

  /**
    * Return a unique name for the painting layer of a given stack viewer.
    */
  var getPaintingLayerName = function(stackViewer) {
    return "PaintingLayer" + stackViewer.getId();
  };

  /**
   * The painting tool paints labels into writable stacks (painting layers) of
   * the current user. A writable stack is an N5 dataset with the dimensions
   * and scale levels of a reference stack. Painted blocks are sent to the
   * back-end, which updates all other scale levels.
   */
  function PaintingTool() {
    this.prototype = new CATMAID.Navigator();
    this.toolname = "paintingtool";

    // Currently selected mode;
    let currentMode = PaintingTool.MODES.MOVE;
    // Painting canvas layer of the active stack viewer
    let activePaintingLayer = null;
    // Layer that shows the active writable stack
    let activeDataLayer = null;
    // The writable stack whose data layer the tool added (rather than e.g. the
    // painting layers widget), to remove it when another one is activated.
    let addedDataLayerId = null;
    // Currently focused stack viewer
    let activeStackViewer = null;
    // ID of the currently active writable stack
    let activeWritableStackId = null;
    // Editor of the active writable stack
    let editor = null;
    // Map stacks to its mouse handlers
    let bindings = new Map();
    // Information whether  drawing is currently happening
    let isDrawing = false;
    // The writable stacks of the current user for the active stack viewer's
    // primary stack.
    let writableStacks = new Map();
    // The active label value (string), per writable stack.
    let activeLabels = new Map();
    // The brush type and size picked since the tool was activated. Until
    // then, the defaults from the settings are used.
    let brush = null;
    // Painting requests run one after the other.
    let paintQueue = Promise.resolve();

    const actions = [];

    this.getActions = function () {
      return actions;
    };

    this.addAction = function (action) {
      actions.push( action );
    };

    this.addAction(new CATMAID.Action({
      helpText: "Switch to navigation mode",
      buttonName: "move",
      buttonID: 'paint_button_move',
      run: () => {
        this.setInteractionMode(PaintingTool.MODES.MOVE);
        return true;
      }
    }));

    this.addAction(new CATMAID.Action({
      helpText: "Switch to painting mode (<kbd>Ctrl</kbd>+click picks the label under the cursor)",
      keyShortcuts: { "P": [ "p" ] },
      buttonName: "paint",
      buttonID: 'paint_button_paint',
      run: () => {
        this.setInteractionMode(PaintingTool.MODES.PAINT);
        return true;
      }
    }));

    this.addAction(new CATMAID.Action({
      helpText: "Switch to erase mode: paint the background label",
      keyShortcuts: { "E": [ "e" ] },
      buttonName: "erase",
      buttonID: 'paint_button_erase',
      run: () => {
        this.setInteractionMode(PaintingTool.MODES.ERASE);
        return true;
      }
    }));

    this.addAction(new CATMAID.Action({
      helpText: "Add a new painting layer to the current stack",
      keyShortcuts: { "N": [ "n" ] },
      buttonName: "new_writable_stack",
      buttonID: "paint_button_new_writable_stack",
      run: e => {
        if (!CATMAID.mayEdit()) {
          CATMAID.warn('You need edit permissions to create painting layers');
          return false;
        }
        this.addWritableStack();
        return true;
      }
    }));

    this.addAction(new CATMAID.Action({
      helpText: "Show all painting layers and share them",
      buttonName: "writable_stacks",
      buttonID: "paint_button_writable_stacks",
      run: e => {
        CATMAID.WindowMaker.show('painting-layers');
        return true;
      }
    }));

    this.addAction(new CATMAID.Action({
      helpText: "Decrease the brush size",
      keyShortcuts: { "[": [ "[" ] },
      run: e => {
        this.setBrushSize(this.getBrush().size - 1);
        return true;
      }
    }));

    this.addAction(new CATMAID.Action({
      helpText: "Increase the brush size",
      keyShortcuts: { "]": [ "]" ] },
      run: e => {
        this.setBrushSize(this.getBrush().size + 1);
        return true;
      }
    }));

    const keyToAction = CATMAID.getKeyToActionMap(actions);

    this.handleKeyPress = function(e) {
      let keyAction = CATMAID.UI.getMappedKeyAction(keyToAction, e);
      if (keyAction) {
        return keyAction.run(e);
      }
      return this.prototype.handleKeyPress(e);
    };

    /**
     * Set current interaction mode in tool: move, paint or erase.
     */
    this.setInteractionMode = function(mode) {
      let oldMode = currentMode;
      currentMode = mode;
      if (oldMode !== currentMode) {
        this.trigger(
            PaintingTool.EVENT_INTERACTION_MODE_CHANGED, currentMode, oldMode);
      }
      if (activePaintingLayer) {
        activePaintingLayer.drawCursor();
      }
    };

    /**
     * Whether pointer drags paint (or erase), rather than pan.
     */
    this.isPainting = function() {
      return currentMode === PaintingTool.MODES.PAINT ||
          currentMode === PaintingTool.MODES.ERASE;
    };

    this.getBrush = function() {
      if (!brush) {
        brush = {
          type: PaintingTool.Settings.session.brush_type,
          size: PaintingTool.Settings.session.brush_size,
        };
      }
      return Object.assign({}, brush);
    };

    /**
     * Store the last used value of a setting as default for this user and
     * project, if enabled.
     */
    let rememberLastUsed = function(key, value) {
      if (PaintingTool.Settings.session.remember_last_used) {
        PaintingTool.Settings.set(key, value, 'session')
          .catch(CATMAID.handleError);
      }
    };

    this.setBrushType = function(type) {
      brush = Object.assign(this.getBrush(), {type: type});
      rememberLastUsed('brush_type', type);
      this.refreshToolbar();
    };

    this.setBrushSize = function(size) {
      size = PaintingTool.clampBrushSize(size);
      brush = Object.assign(this.getBrush(), {size: size});
      rememberLastUsed('brush_size', size);
      let field = document.getElementById('paint-brush-size');
      if (field) field.value = size;
      if (activePaintingLayer) activePaintingLayer.drawCursor();
    };

    /**
     * Forget the brush and labels picked since the tool was activated and use
     * the defaults from the settings again.
     */
    this.reloadDefaults = function() {
      brush = null;
      activeLabels.clear();
      this.refreshToolbar();
      if (activePaintingLayer) activePaintingLayer.drawCursor();
    };

    this.getEditor = function() {
      return editor;
    };

    /**
     * Return the ID of the presently active writable stack (if any).
     */
    this.getActiveWritableStackId = function() {
      return activeWritableStackId;
    };

    /**
     * Return the presently active writable stack (if any).
     */
    this.getActiveWritableStack = function() {
      return activeWritableStackId ? writableStacks.get(activeWritableStackId) : null;
    };

    let getLabels = function() {
      let ws = writableStacks.get(activeWritableStackId);
      return (ws && ws.metadata.labels) || [];
    };

    let getDtype = function() {
      let ws = writableStacks.get(activeWritableStackId);
      return (ws && ws.metadata.dtype) || 'uint32';
    };

    /**
     * The active label value as string.
     */
    this.getActiveLabel = function() {
      let value = activeLabels.get(activeWritableStackId);
      if (value === undefined) {
        value = getDefaultLabel();
      }
      return value;
    };

    /**
     * The default label from the settings, if it is valid for the active
     * writable stack. Otherwise its first predefined label or 1.
     */
    let getDefaultLabel = function() {
      let value = PaintingTool.Settings.session.label;
      if (value !== '' && value !== null && value !== undefined) {
        let dtype = getDtype();
        try {
          let parsed = BigInt(CATMAID.WritableStack.parseLabelValue(value, dtype));
          if (parsed > BigInt(0) && parsed <= CATMAID.WritableStack.maxLabelValue(dtype)) {
            return String(value);
          }
        } catch (error) {
          // Ignore invalid defaults
        }
      }
      let labels = getLabels();
      return labels.length > 0 ? labels[0].value : '1';
    };

    this.setActiveLabel = function(value) {
      value = String(value);
      activeLabels.set(activeWritableStackId, value);
      rememberLastUsed('label', value);
      this.refreshToolbar();
    };

    /**
     * The value painted in the current mode, in the data type of the active
     * writable stack.
     */
    this.getPaintValue = function() {
      let dtype = getDtype();
      if (currentMode === PaintingTool.MODES.ERASE) {
        return CATMAID.WritableStack.parseLabelValue(0, dtype);
      }
      return CATMAID.WritableStack.parseLabelValue(this.getActiveLabel(), dtype);
    };

    this.getPaintOptions = function() {
      return {
        overwrite: currentMode === PaintingTool.MODES.ERASE ||
            PaintingTool.Settings.session.overwrite,
      };
    };

    let colorOfLabel = function(value) {
      let label = getLabels().find(l => l.value === String(value));
      if (label) return label.color;
      let dtype = getDtype();
      return CATMAID.WritableStack.hashColor(CATMAID.WritableStack.parseLabelValue(value, dtype));
    };

    this.getCursorColor = function() {
      if (currentMode === PaintingTool.MODES.ERASE) {
        return '#ffffff';
      }
      return colorOfLabel(this.getActiveLabel());
    };

    /**
     * Replaces any existing display of a writable stack with the one passed in.
     */
    this.activateWritableStack = function(writableStackId) {
      if (activeWritableStackId === writableStackId) {
        return Promise.resolve();
      }

      // Writable stacks can also be created elsewhere, e.g. in another tab.
      let load = (writableStackId === null || writableStacks.has(writableStackId)) ?
          Promise.resolve() :
          CATMAID.WritableStack.get(project.id, writableStackId)
            .then(writableStack => {
              if (!CATMAID.WritableStack.isOwner(writableStack)) {
                throw new CATMAID.Warning('Only your own painting layers can be painted into');
              }
              if (!activeStackViewer || writableStack.stack_id !== activeStackViewer.primaryStack.id) {
                throw new CATMAID.Warning('This painting layer belongs to another stack');
              }
              writableStacks.set(writableStack.id, writableStack);
            });

      return load
        .then(() => this.closeEditor())
        .then(() => {
          activeWritableStackId = writableStackId;
          this.refreshPaintingLayer();
          this.refreshToolbar();
        });
    };

    /**
     * Save open changes and stop editing the active writable stack.
     */
    this.closeEditor = function() {
      if (!editor) return Promise.resolve();
      let oldEditor = editor;
      editor = null;
      // Keep reporting the save state until the last changes are saved.
      return oldEditor.destroy()
        .catch(CATMAID.handleError)
        .finally(() => oldEditor.off(CATMAID.WritableStackEditor.EVENT_STATE_CHANGED,
            updateSaveState));
    };

    /**
     * Add a new writable stack to the current primary stack.
     */
    this.addWritableStack = function() {
      if (!activeStackViewer) {
        CATMAID.warn('Please open a stack first');
        return;
      }
      const stack = activeStackViewer.primaryStack;
      const dialog = new CATMAID.OptionsDialog("New painting layer");
      dialog.appendMessage(`Create a new painting layer for stack "${stack.title}". ` +
          "Painted labels are stored in an N5 dataset on the server, with the " +
          "dimensions and scale levels of the stack.");
      const nameField = dialog.appendField('Name', 'new-writable-stack-name',
          `Painting layer #${writableStacks.size + 1}`, true);
      const dtypeSelect = dialog.appendChoice('Label data type', 'new-writable-stack-dtype',
          ['uint32 (labels up to 4294967295)', 'uint64 (labels up to 18446744073709551615)', 'uint16', 'uint8'],
          ['uint32', 'uint64', 'uint16', 'uint8'], PaintingTool.Settings.session.default_dtype);
      const blockSizeField = dialog.appendField('Block size (x, y, z)', 'new-writable-stack-block-size',
          PaintingTool.Settings.session.default_block_size.join(', '), true);
      dialog.onOK = () => {
        let blockSize = blockSizeField.value.split(',').map(v => parseInt(v.trim(), 10));
        if (blockSize.length !== 3 || blockSize.some(v => Number.isNaN(v) || v < 1)) {
          CATMAID.warn('The block size needs three positive numbers');
          return;
        }
        CATMAID.WritableStack.create(project.id, stack.id, nameField.value, {
            dtype: dtypeSelect.value,
            block_size: blockSize,
          })
          .then(writableStack => {
            writableStacks.set(writableStack.id, writableStack);
            return this.activateWritableStack(writableStack.id);
          })
          .then(() => {
            if (currentMode === PaintingTool.MODES.MOVE) {
              this.setInteractionMode(PaintingTool.MODES.PAINT);
            }
            CATMAID.msg('Success', 'Created new painting layer');
          })
          .catch(CATMAID.handleError);
      };

      dialog.show(500, 'auto');
    };

    /**
     * Edit the labels of the active writable stack: their value, name and
     * color.
     */
    this.editLabels = function() {
      let ws = this.getActiveWritableStack();
      if (!ws) {
        CATMAID.warn('Please select a painting layer first');
        return;
      }
      let dtype = getDtype();
      let maxValue = CATMAID.WritableStack.maxLabelValue(dtype);
      let labels = getLabels().map(l => Object.assign({}, l));

      const dialog = new CATMAID.OptionsDialog(`Labels of "${ws.name}"`);
      dialog.appendMessage(`Label values are numbers between 1 and ${maxValue}. ` +
          'The background (unpainted voxels) is 0.');
      let table = document.createElement('table');
      table.classList.add('painting-labels');
      dialog.appendChild(table);

      let render = () => {
        while (table.lastChild) table.removeChild(table.lastChild);
        let header = table.appendChild(document.createElement('tr'));
        for (let title of ['Value', 'Name', 'Color', '']) {
          header.appendChild(document.createElement('th')).appendChild(document.createTextNode(title));
        }
        labels.forEach((label, i) => {
          let row = table.appendChild(document.createElement('tr'));
          let valueInput = document.createElement('input');
          valueInput.size = 12;
          valueInput.value = label.value;
          valueInput.onchange = () => label.value = valueInput.value.trim();
          row.appendChild(document.createElement('td')).appendChild(valueInput);
          let nameInput = document.createElement('input');
          nameInput.value = label.name;
          nameInput.onchange = () => label.name = nameInput.value;
          row.appendChild(document.createElement('td')).appendChild(nameInput);
          let colorInput = document.createElement('input');
          colorInput.type = 'color';
          colorInput.value = label.color;
          colorInput.onchange = () => label.color = colorInput.value;
          row.appendChild(document.createElement('td')).appendChild(colorInput);
          let remove = document.createElement('button');
          remove.appendChild(document.createTextNode('Remove'));
          remove.onclick = () => {
            labels.splice(i, 1);
            render();
          };
          row.appendChild(document.createElement('td')).appendChild(remove);
        });
      };
      render();

      let add = document.createElement('button');
      add.appendChild(document.createTextNode('Add label'));
      add.onclick = () => {
        let used = new Set(labels.map(l => String(l.value)));
        let value = 1;
        while (used.has(String(value))) ++value;
        labels.push({
          value: String(value),
          name: `Label ${value}`,
          color: CATMAID.WritableStack.hashColor(
              CATMAID.WritableStack.parseLabelValue(value, dtype)),
        });
        render();
      };
      dialog.appendChild(add);

      dialog.onOK = () => {
        CATMAID.WritableStack.update(project.id, ws.id, {labels})
          .then(updated => {
            writableStacks.set(updated.id, updated);
            this.refreshToolbar();
            if (activeDataLayer) {
              activeDataLayer.setLabels(updated.metadata.labels);
            }
          })
          .catch(CATMAID.handleError);
      };
      dialog.show(500, 'auto');
    };

    /**
     * Add the painting data layer and the painting layer to the active stack
     * viewer for the active writable stack.
     */
    this.refreshPaintingLayer = function() {
      if (!activeStackViewer) return;
      removePaintingLayer(activeStackViewer);
      activeDataLayer = null;
      if (addedDataLayerId !== null && addedDataLayerId !== activeWritableStackId) {
        CATMAID.PaintingDataLayer.hide(activeStackViewer, addedDataLayerId);
        addedDataLayerId = null;
      }

      const ws = writableStacks.get(activeWritableStackId);
      if (!ws) {
        updateBindings();
        return;
      }

      try {
        if (!CATMAID.PaintingDataLayer.get(activeStackViewer, ws.id)) {
          addedDataLayerId = ws.id;
        }
        activeDataLayer = CATMAID.PaintingDataLayer.show(activeStackViewer, ws);
      } catch (error) {
        CATMAID.handleError(error);
        return;
      }

      let stack = activeStackViewer.primaryStack;
      editor = new CATMAID.WritableStackEditor(project.id, ws,
          activeDataLayer.tileSource, stack.downsample_factors);
      editor.on(CATMAID.WritableStackEditor.EVENT_STATE_CHANGED, updateSaveState);

      activePaintingLayer = new CATMAID.PaintingLayer(activeStackViewer, this, activeDataLayer);
      activeStackViewer.addLayer(getPaintingLayerName(activeStackViewer), activePaintingLayer);
      // The painting layer catches pointer events and has to be on top.
      activeStackViewer.moveLayer(getPaintingLayerName(activeStackViewer), null);
      updateBindings();
    };

    /**
      * Display both project and stack space center coordinates in the status
      * bar. In case no active stack is available, only project coordinates are
      * visible.
      */
    var updateStatusBar = function(e) {
      CATMAID.statusBar.replaceLast("Project: " +
          project.coordinates.x.toFixed(3) + ", " +
          project.coordinates.y.toFixed(3) + ", " +
          project.coordinates.z.toFixed(3) +
          (activeStackViewer ? (" Stack: " +
            activeStackViewer.x.toFixed(3) + ", " +
            activeStackViewer.y.toFixed(3) + ", " +
            activeStackViewer.z.toFixed(3)) : ''));
      return true;
    };

    this.resize = function(width, height) {
      this.prototype.resize( width, height );
      return;
    };

    this.redraw = function() {
      this.prototype.redraw();
    };

    /**
     * Remove the pointer bindings of the given stack viewer.
     */
    this.inactivateBindings = function(stackViewer) {
      var handlers = bindings.get(stackViewer);
      if (!handlers) return;
      for (var fn in handlers.handlers) {
        handlers.view.removeEventListener(fn, handlers.handlers[fn]);
      }
      bindings.delete(stackViewer);
    };

    function removePaintingLayer(stackViewer) {
      var layerName = getPaintingLayerName(stackViewer);
      if (stackViewer.getLayer(layerName)) {
        stackViewer.removeLayer(layerName);
      }
      activePaintingLayer = null;
    }

    /**
     * Let the painting layer catch pointer events of the active stack viewer
     * if a writable stack is active, otherwise use the navigator's defaults.
     */
    var updateBindings = () => {
      if (!activeStackViewer) return;
      this.inactivateBindings(activeStackViewer);
      if (activePaintingLayer) {
        this.prototype.setMouseCatcher(activePaintingLayer.view);
      } else {
        this.prototype.resetMouseCatcher();
      }
      // The navigator adds its handlers to the mouse catcher, the painting
      // layer replaces its pointerdown handler.
      this.prototype.register(activeStackViewer, "edit_button_paint");
      if (activePaintingLayer) {
        this.createPointerBindings(activeStackViewer, activePaintingLayer);
      }
    };

    var queuePaint = function(fn) {
      paintQueue = paintQueue.then(fn).catch(CATMAID.handleError);
      return paintQueue;
    };

    /**
     * Resolves once all painting so far is applied (not necessarily saved).
     */
    this.whenPainted = function() {
      return paintQueue;
    };

    /**
      * Create pointer bindings for the painting layer's view.
      */
    this.createPointerBindings = function (stackViewer, layer) {
      var proto_onpointerdown = this.prototype._onpointerdown;
      var view = layer.view;
      view.removeEventListener('pointerdown', proto_onpointerdown);

      var lastPosition = null;
      var viewPosition = function(e) {
        let bounds = view.getBoundingClientRect();
        return [e.clientX - bounds.left, e.clientY - bounds.top];
      };

      var handlers = {
        pointerdown: e => {
          // Painting prevents the default action, so the focus has to be taken
          // away from e.g. the brush size field explicitly. Otherwise, it would
          // receive keys like + and - (zoom).
          CATMAID.ui.catchFocus();
          var mouseButton = CATMAID.ui.getMouseButton(e);
          if (mouseButton === 1 && this.isPainting()) {
            let [x, y] = viewPosition(e);
            if (e.ctrlKey) {
              // Pick the label under the cursor.
              let voxel = layer.voxelAt(x, y);
              queuePaint(() => layer.labelAtVoxel(voxel).then(value => {
                if (value === undefined) return;
                if (value == 0) {
                  CATMAID.status('No label at this location');
                  return;
                }
                this.setActiveLabel(value);
                if (currentMode === PaintingTool.MODES.ERASE) {
                  this.setInteractionMode(PaintingTool.MODES.PAINT);
                }
              }));
            } else if (this.getBrush().type === CATMAID.PaintingLayer.BRUSH_FILL) {
              let fill = layer.fillArea(x, y);
              queuePaint(() => layer.fill(fill));
            } else {
              isDrawing = true;
              lastPosition = [x, y];
              view.setPointerCapture(e.pointerId);
              let stroke = layer.strokeVoxels(x, y, x, y);
              queuePaint(() => layer.paintVoxels(stroke));
            }
            e.preventDefault();
            return;
          }

          // Other buttons pan the view, and so does the left button in
          // navigation mode.
          proto_onpointerdown(e);
          CATMAID.ui.registerEvent("onpointermove", updateStatusBar);
          CATMAID.ui.registerEvent("onpointerup",
            function onpointerup (e) {
              CATMAID.ui.removeEvent("onpointermove", updateStatusBar);
              CATMAID.ui.removeEvent("onpointerup", onpointerup);
            });
        },
        pointermove: e => {
          let [x, y] = viewPosition(e);
          layer.setCursor(x, y);
          if (isDrawing && lastPosition) {
            let [x0, y0] = lastPosition;
            lastPosition = [x, y];
            // Voxels are computed right away, the view might change before
            // queued painting runs.
            let stroke = layer.strokeVoxels(x0, y0, x, y);
            queuePaint(() => layer.paintVoxels(stroke));
          }
        },
        pointerup: e => {
          if (isDrawing) {
            isDrawing = false;
            lastPosition = null;
            if (view.hasPointerCapture(e.pointerId)) {
              view.releasePointerCapture(e.pointerId);
            }
          }
        },
        pointerleave: e => {
          layer.setCursor(null);
        },
      };

      for (var fn in handlers) {
        view.addEventListener(fn, handlers[fn]);
      }

      bindings.set(stackViewer, {view, handlers});
    };

    /**
     * Show the save state of a writable stack editor in the status bar. This
     * is called in the context of the editor.
     */
    var updateSaveState = function(state, numUnsavedBlocks) {
      let text, color;
      switch (state) {
        case CATMAID.WritableStackEditor.STATE_SAVED:
          text = 'saved';
          break;
        case CATMAID.WritableStackEditor.STATE_UNSAVED:
          text = `${numUnsavedBlocks} unsaved block(s)`;
          break;
        case CATMAID.WritableStackEditor.STATE_SAVING:
          text = 'saving…';
          break;
        case CATMAID.WritableStackEditor.STATE_ERROR:
          text = 'saving failed, will retry';
          color = '#c00';
          break;
        case CATMAID.WritableStackEditor.STATE_CONFLICT:
          text = 'conflict, some changes reset';
          color = '#c00';
          break;
        default:
          return;
      }
      CATMAID.status(`Painting layer "${this.writableStack.name}": ${text}`, color);
    };

    /**
     * Create quick-access buttons for tools associated with painting.
     */
    this.setupSubTools = function() {
      if (!document.getElementById('paintingbuttons')) {
        const box = CATMAID.createButtonsFromActions(
          actions,
          "paintingbuttons",
          "paint_", 'toolbar_item');
        $( "#toolbar_nav" ).prepend( box );
      }
      this.refreshToolbar();
    };

    this.refreshToolbar = function() {
      let buttonContainer = document.getElementById('paintingbuttons');
      if (!buttonContainer) return;

      let existingContainer = document.getElementById('paintingbuttons_extra');
      if (existingContainer) {
        existingContainer.parentElement.removeChild(existingContainer);
      }

      const container = document.createElement('div');
      container.classList.add('box', 'painting-tool-controls');
      container.id = 'paintingbuttons_extra';
      const p = container.appendChild(document.createElement('p'));

      // Writable stack selection
      let stackOptions = [{title: '(none)', value: -1}].concat(
          Array.from(writableStacks.values()).map(ws => ({title: ws.name, value: ws.id})));
      p.appendChild(CATMAID.DOM.createSelectElement('Layer', stackOptions,
          "Select the painting layer of the current stack to paint into",
          activeWritableStackId === null ? -1 : activeWritableStackId, event => {
            let num = Number(event.target.value);
            if (!Number.isNaN(num)) {
              this.activateWritableStack(num < 0 ? null : num)
                .catch(CATMAID.handleError);
            }
          }));

      let ws = this.getActiveWritableStack();
      if (ws) {
        // Label selection
        let activeLabel = this.getActiveLabel();
        let labels = getLabels();
        let labelOptions = labels.map(l => ({title: `${l.name} (${l.value})`, value: l.value}));
        if (!labels.some(l => l.value === activeLabel)) {
          labelOptions.push({title: `Label ${activeLabel}`, value: activeLabel});
        }
        let swatch = document.createElement('span');
        swatch.classList.add('painting-label-swatch');
        swatch.style.backgroundColor = colorOfLabel(activeLabel);
        swatch.title = 'Color of the active label';
        p.appendChild(swatch);
        p.appendChild(CATMAID.DOM.createSelectElement('Label', labelOptions,
            "The label to paint with. Ctrl+click on a painted voxel selects its label.",
            activeLabel, event => this.setActiveLabel(event.target.value)));

        let labelValueInput = document.createElement('input');
        labelValueInput.size = 6;
        labelValueInput.placeholder = 'Value';
        labelValueInput.title = 'Paint with any label value: enter it and press Enter';
        labelValueInput.onkeydown = event => {
          if (event.key === 'Enter') {
            try {
              let value = CATMAID.WritableStack.parseLabelValue(labelValueInput.value.trim(), getDtype());
              if (value == 0 || BigInt(value) > CATMAID.WritableStack.maxLabelValue(getDtype())) {
                throw new CATMAID.ValueError('Label values need to be between 1 and ' +
                    CATMAID.WritableStack.maxLabelValue(getDtype()));
              }
              this.setActiveLabel(value);
            } catch (error) {
              CATMAID.handleError(error);
            }
          }
        };
        p.appendChild(labelValueInput);

        if (CATMAID.WritableStack.isOwner(ws)) {
          let editLabels = document.createElement('button');
          editLabels.appendChild(document.createTextNode('Labels…'));
          editLabels.title = 'Edit the predefined labels of this painting layer';
          editLabels.onclick = () => this.editLabels();
          p.appendChild(editLabels);
        }

        // Brush
        let currentBrush = this.getBrush();
        p.appendChild(CATMAID.DOM.createSelectElement('Brush', [
            {title: 'Circle', value: CATMAID.PaintingLayer.BRUSH_CIRCLE},
            {title: 'Square', value: CATMAID.PaintingLayer.BRUSH_SQUARE},
            {title: 'Fill', value: CATMAID.PaintingLayer.BRUSH_FILL},
          ], "Brush type. Fill replaces the connected area of the clicked label in the visible part of the section.",
          currentBrush.type, event => this.setBrushType(event.target.value)));

        let sizeField = CATMAID.DOM.createNumericField('paint-brush-size', 'Size',
            'Brush diameter in voxels of the shown scale level ([ and ] change it)',
            currentBrush.size, undefined, event => this.setBrushSize(Number(event.target.value)),
            4, undefined, false, 1, 1, PaintingTool.MAX_BRUSH_SIZE);
        p.appendChild(sizeField);

        CATMAID.DOM.appendCheckbox(p, 'Overwrite',
            'If unchecked, only unlabeled (background) voxels are painted',
            PaintingTool.Settings.session.overwrite, event => {
              PaintingTool.Settings.set('overwrite', event.target.checked, 'session')
                .catch(CATMAID.handleError);
            });
      }

      buttonContainer.insertAdjacentElement('afterend', container);

      this.updateInteractionModeSelection();
    };

    /**
     * install this tool in a stack viewer.
     * register all GUI control elements and event handlers
     */
    this.register = function( parentStackViewer ) {
      let stackChanged = activeStackViewer !== parentStackViewer;
      if (stackChanged && activeStackViewer) {
        this.inactivateBindings(activeStackViewer);
        removePaintingLayer(activeStackViewer);
      }
      activeStackViewer = parentStackViewer;

      this.setupSubTools();

      // General UI updates
      var button = document.getElementById("edit_button_paint");
      if (button) button.className = "button_active";

      var toolbar = document.getElementById( "toolbar_nav" );
      if (toolbar) {
        toolbar.style.display = "";
      }

      this.prototype.register(parentStackViewer, "edit_button_paint");

      if (!stackChanged && activePaintingLayer) {
        return Promise.resolve();
      }

      // Get list of writable stacks of the current user for this stack
      return CATMAID.WritableStack.list(project.id, parentStackViewer.primaryStack.id)
        .then(result => {
          writableStacks = new Map(result
              .filter(ws => CATMAID.WritableStack.isOwner(ws))
              .map(ws => [ws.id, ws]));
          if (!writableStacks.has(activeWritableStackId)) {
            return this.closeEditor().then(() => {
              activeWritableStackId = writableStacks.size > 0 ?
                  writableStacks.keys().next().value : null;
            });
          }
        })
        .then(() => {
          this.refreshPaintingLayer();
          this.refreshToolbar();
        })
        .catch(CATMAID.handleError);
    };

    /**
     * Unregister all stack viewer related mouse and keyboard controls.
     */
    this.unregister = function() {
      if (this.prototype.stackViewer) {
        this.inactivateBindings(this.prototype.stackViewer);
      }
    };

    /**
     * unregister all project related GUI control connections and event
     * handlers, toggle off tool activity signals (like buttons). Note that a
     * call of this function doesn't imply the destruction of the current
     * project.
     */
    this.destroy = function() {
      this.closeEditor();

      project.getStackViewers().forEach(stackViewer => {
        this.inactivateBindings(stackViewer);
        removePaintingLayer(stackViewer);
      });

      this.prototype.destroy( "edit_button_paint" );
      $( "#paintingbuttons" ).remove();
      $( "#paintingbuttons_extra" ).remove();

      bindings.clear();

      // Forget the current stack viewer
      activeStackViewer = null;
      activeDataLayer = null;

      CATMAID.WritableStack.off(CATMAID.WritableStack.EVENT_WRITABLE_STACK_ADDED,
          onWritableStackAdded, this);
      CATMAID.WritableStack.off(CATMAID.WritableStack.EVENT_WRITABLE_STACK_CHANGED,
          onWritableStackChanged, this);
      CATMAID.WritableStack.off(CATMAID.WritableStack.EVENT_WRITABLE_STACK_DELETED,
          onWritableStackDeleted, this);
      this.off(PaintingTool.EVENT_INTERACTION_MODE_CHANGED,
          this.updateInteractionModeSelection, this);
    };

    /**
    * Update painting tool mode button selection state.
    */
    this.updateInteractionModeSelection = function() {
      let buttons = {
        [PaintingTool.MODES.MOVE]: 'paint_button_move',
        [PaintingTool.MODES.PAINT]: 'paint_button_paint',
        [PaintingTool.MODES.ERASE]: 'paint_button_erase',
      };
      for (let mode in buttons) {
        let button = document.getElementById(buttons[mode]);
        if (button) {
          button.className = Number(mode) === currentMode ? 'button_active' : 'button';
        }
      }
    };

    var onWritableStackChanged = function(writableStack) {
      if (writableStacks.has(writableStack.id)) {
        writableStacks.set(writableStack.id, writableStack);
        if (writableStack.id === activeWritableStackId && activeDataLayer) {
          activeDataLayer.setLabels(writableStack.metadata.labels || []);
        }
        this.refreshToolbar();
      }
    };

    var onWritableStackAdded = function(writableStack) {
      if (activeStackViewer && CATMAID.WritableStack.isOwner(writableStack) &&
          writableStack.stack_id === activeStackViewer.primaryStack.id) {
        writableStacks.set(writableStack.id, writableStack);
        this.refreshToolbar();
      }
    };

    var onWritableStackDeleted = function(writableStackId) {
      writableStackId = Number(writableStackId);
      if (!writableStacks.has(writableStackId)) return;
      writableStacks.delete(writableStackId);
      if (activeWritableStackId === writableStackId) {
        // The data is gone, unsaved changes can't be saved anymore.
        editor = null;
        activeWritableStackId = null;
        this.refreshPaintingLayer();
      }
      this.refreshToolbar();
    };

    CATMAID.WritableStack.on(CATMAID.WritableStack.EVENT_WRITABLE_STACK_ADDED,
        onWritableStackAdded, this);
    CATMAID.WritableStack.on(CATMAID.WritableStack.EVENT_WRITABLE_STACK_CHANGED,
        onWritableStackChanged, this);
    CATMAID.WritableStack.on(CATMAID.WritableStack.EVENT_WRITABLE_STACK_DELETED,
        onWritableStackDeleted, this);

    // If the interation mode changes, update the UI
    this.on(PaintingTool.EVENT_INTERACTION_MODE_CHANGED,
        this.updateInteractionModeSelection, this);
  }

  PaintingTool.MODES = Object.freeze({
    MOVE: 1,
    PAINT: 2,
    ERASE: 3,
  });

  PaintingTool.MAX_BRUSH_SIZE = 200;

  PaintingTool.clampBrushSize = function(size) {
    return Math.max(1, Math.min(PaintingTool.MAX_BRUSH_SIZE, Math.round(size)));
  };

  /**
   * Whether the passed in string is a valid default label: empty or a
   * positive integer that fits into uint64.
   */
  PaintingTool.isValidDefaultLabel = function(value) {
    return value === '' || (/^[1-9][0-9]*$/.test(value) &&
        BigInt(value) <= CATMAID.WritableStack.maxLabelValue('uint64'));
  };

  PaintingTool.Settings = new CATMAID.Settings(
      'painting-tool',
      {
        version: 1,
        entries: {
          brush_type: {
            default: 'circle'
          },
          brush_size: {
            default: 5
          },
          // Empty: the first predefined label of a painting layer.
          label: {
            default: ''
          },
          // Store the last used brush, size and label as defaults.
          remember_last_used: {
            default: true
          },
          overwrite: {
            default: true
          },
          default_dtype: {
            default: 'uint32'
          },
          default_block_size: {
            default: [256, 256, 1]
          },
        },
        migrations: {
          0: function(settings) {
            // The prototype's data type, value and color settings are now
            // properties of painting layers.
            if (settings.entries) {
              delete settings.entries.dtype;
              delete settings.entries.value;
              delete settings.entries.color;
            }
            settings.version = 1;
            return settings;
          },
        }
      });

  PaintingTool.EVENT_INTERACTION_MODE_CHANGED = "painting_tool_interaction_mode_changed";
  CATMAID.asEventSource(PaintingTool.prototype);

  CATMAID.PaintingTool = PaintingTool;

})(CATMAID);
