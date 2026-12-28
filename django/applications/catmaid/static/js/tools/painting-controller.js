(function(CATMAID) {

  "use strict";

  /**
    * Return a unique name for the painting layer of a given stack viewer.
    */
  var getPaintingLayerName = function(stackViewer) {
    return "PaintingLayer" + stackViewer.getId();
  };

  /**
   * Paints labels into writable stacks (painting layers) of the current user.
   * It manages the painting layer of one stack viewer at a time, its pointer
   * bindings, the editor of the active writable stack and the brush and labels
   * used. Tools use it to offer painting, e.g. the painting tool and the
   * tracing tool.
   *
   * @param {Object} options
   *   navigator:     Navigator whose mouse catcher is used while a painting
   *                  layer is active. Pointer buttons that don't paint pan
   *                  with it.
   *   buttonName:    ID of the tool's button, for navigator.register().
   *   resetBindings: Function, called with the active stack viewer if no
   *                  painting layer is active, to restore the tool's own
   *                  pointer bindings.
   *   mode:          (optional) Initial interaction mode, default: MOVE.
   */
  function PaintingController(options) {
    const navigator = options.navigator;
    const buttonName = options.buttonName;
    const resetBindings = options.resetBindings;

    // Currently selected mode;
    let currentMode = options.mode || PaintingController.MODES.MOVE;
    // Painting canvas layer of the active stack viewer
    let activePaintingLayer = null;
    // Layer that shows the active writable stack
    let activeDataLayer = null;
    // The writable stack whose data layer the controller added (rather than
    // e.g. the painting layers widget), to remove it when another one is
    // activated.
    let addedDataLayerId = null;
    // Stack viewer that is painted in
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
    // The brush type, shape and size picked since the controller was created.
    // Until then, the defaults from the settings are used. The shape is the
    // last circle or square brush type, used again when fill is turned off.
    let brush = null;
    // Whether painting replaces other labels, null until changed. Then the
    // setting is used.
    let overwrite = null;
    // The paint value and options of the current stroke, see strokeSettings().
    let strokeSettings = null;
    // Whether Alt is held, according to the last pointer event.
    let altKey = false;
    // Whether labels are being merged, painting waits for it.
    let merging = false;
    // Painting requests run one after the other.
    let paintQueue = Promise.resolve();
    // The label space of the active stack viewer's primary stack, if loaded.
    // Label volumes paint its labels.
    let labelSpace = null;
    // A label that is being created, to create only one for clicks in quick
    // succession.
    let pendingNewLabel = null;
    // The shown copy-match (see CATMAID.PaintingCopyMatch), until it is
    // painted or canceled.
    let copyMatch = null;
    // Increased for each new copy-match, to drop results of older ones.
    let copyMatchRequest = 0;
    // The stack viewer and its section (z) that was painted in last.
    // Copy-match prefers to copy from there.
    let lastPaintedSection = null;
    // Whether the active label is interpolated between painted sections.
    let interpolating = false;
    // The painted sections and the last interpolation (see
    // CATMAID.PaintingInterpolation) of a painting layer in a stack viewer:
    // {stackViewer, writableStackId, history, interpolation}.
    let interpolationContext = null;
    // Increased for each interpolation, only the last one is needed.
    let interpolationRequest = 0;
    // The overlay of the previous label: {layer, label, entry, version,
    // color, overlay}. The overlay is null until it is loaded.
    let previousLabel = null;

    const actions = [];

    /**
     * Actions with key shortcuts for painting. Those with buttons can be
     * shown in a tool bar.
     */
    this.getActions = function () {
      return actions;
    };

    actions.push(new CATMAID.Action({
      helpText: "Switch to painting mode (right click or <kbd>A</kbd>: pick the label under the cursor, " +
          "<kbd>Ctrl</kbd>: overwrite, <kbd>Alt</kbd>: erase the active label, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>: " +
          "erase any label, <kbd>Shift</kbd>+click: merge the active label into the clicked one)",
      keyShortcuts: { "P": [ "p" ] },
      buttonName: "paint",
      buttonID: 'paint_button_paint',
      run: () => {
        // Painting turns the fill brush off.
        if (this.isFilling()) {
          this.setBrushType(this.getBrush().shape);
        }
        this.setInteractionMode(PaintingController.MODES.PAINT);
        return true;
      }
    }));

    actions.push(new CATMAID.Action({
      helpText: "Switch to erase mode: paint the background label",
      keyShortcuts: { "O": [ "o" ] },
      buttonName: "erase",
      buttonID: 'paint_button_erase',
      run: () => {
        this.setInteractionMode(PaintingController.MODES.ERASE);
        return true;
      }
    }));

    actions.push(new CATMAID.Action({
      helpText: "Toggle the fill brush: replace the connected area of the clicked label " +
          "in the visible part of the section",
      keyShortcuts: { "F": [ "f" ] },
      buttonName: "fill",
      buttonID: 'paint_button_fill',
      run: () => {
        this.toggleFill();
        return true;
      }
    }));

    actions.push(new CATMAID.Action({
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

    actions.push(new CATMAID.Action({
      helpText: "Decrease the brush size by 10",
      keyShortcuts: { "[": [ "[" ] },
      run: e => {
        this.setBrushSize(PaintingController.nextBrushSize(this.getBrush().size, -1));
        return true;
      }
    }));

    actions.push(new CATMAID.Action({
      helpText: "Increase the brush size by 10",
      keyShortcuts: { "]": [ "]" ] },
      run: e => {
        this.setBrushSize(PaintingController.nextBrushSize(this.getBrush().size, 1));
        return true;
      }
    }));

    actions.push(new CATMAID.Action({
      helpText: "Toggle overwrite mode: paint over other labels or only unlabeled voxels",
      keyShortcuts: { "I": [ "i" ] },
      run: e => {
        this.toggleOverwrite();
        return true;
      }
    }));

    actions.push(new CATMAID.Action({
      helpText: "Pick the label under the cursor as active label",
      keyShortcuts: { "A": [ "a" ] },
      run: e => {
        let layer = activePaintingLayer;
        if (!layer || !layer.cursor) {
          CATMAID.status('Move the pointer over the painting layer to pick its label');
          return true;
        }
        pickLabel(layer, layer.voxelAt(...layer.cursor));
        return true;
      }
    }));

    actions.push(new CATMAID.Action({
      helpText: "Deselect the active label",
      keyShortcuts: { "D": [ "d" ] },
      run: e => {
        this.setActiveLabel(null);
        CATMAID.status('Active label deselected');
        return true;
      }
    }));

    actions.push(new CATMAID.Action({
      helpText: "Copy-match: copy the label under the cursor from a nearby section (preferably " +
          "the one painted last) and fit it to the image of this section. <kbd>Mouse wheel</kbd>: " +
          "tolerance, <kbd>Shift</kbd>+<kbd>Mouse wheel</kbd>: growth, <kbd>Enter</kbd>: paint, " +
          "<kbd>Esc</kbd>: cancel, <kbd>Y</kbd> again: copy from the next section with a label",
      keyShortcuts: { "Y": [ "y" ] },
      run: e => {
        this.startCopyMatch();
        return true;
      }
    }));

    actions.push(new CATMAID.Action({
      helpText: "Toggle interpolation (continue a label): sections between the last two sections " +
          "painted with the active label are filled with interpolated shapes, and updated with " +
          "each stroke",
      keyShortcuts: { "C": [ "c" ] },
      buttonName: "interpolate",
      buttonID: 'paint_button_interpolate',
      run: e => {
        this.toggleInterpolation();
        return true;
      }
    }));

    // Keys 1-8 select the predefined labels of the active writable stack.
    for (let n = 1; n <= 8; ++n) {
      actions.push(new CATMAID.Action({
        helpText: `Paint with predefined label #${n}`,
        keyShortcuts: { [String(n)]: [ String(n) ] },
        run: e => {
          let label = this.getLabels()[n - 1];
          if (!label) {
            CATMAID.status(`No predefined label #${n}`);
            return true;
          }
          this.setActiveLabel(label.value);
          if (currentMode === PaintingController.MODES.ERASE) {
            this.setInteractionMode(PaintingController.MODES.PAINT);
          }
          return true;
        }
      }));
    }

    const keyToAction = CATMAID.getKeyToActionMap(actions);

    /**
     * Run the painting action for a key press, if any. Return whether the key
     * press was handled.
     */
    this.handleKeyPress = function(e) {
      if (copyMatch && (e.key === 'Enter' || e.key === 'Escape')) {
        if (e.key === 'Enter') {
          this.applyCopyMatch();
        } else {
          this.cancelCopyMatch();
          CATMAID.status('Copy-match canceled');
        }
        return true;
      }
      let keyAction = CATMAID.UI.getMappedKeyAction(keyToAction, e);
      if (keyAction) {
        return keyAction.run(e);
      }
      return false;
    };

    /**
     * Set current interaction mode: move, paint or erase. Erasing turns the
     * fill brush off.
     */
    this.setInteractionMode = function(mode) {
      if (mode === PaintingController.MODES.ERASE && this.isFilling()) {
        this.setBrushType(this.getBrush().shape);
      }
      let oldMode = currentMode;
      currentMode = mode;
      if (oldMode !== currentMode) {
        this.trigger(
            PaintingController.EVENT_INTERACTION_MODE_CHANGED, currentMode, oldMode);
      }
      if (activePaintingLayer) {
        activePaintingLayer.drawCursor();
      }
    };

    this.getInteractionMode = function() {
      return currentMode;
    };

    /**
     * Whether pointer drags paint (or erase), rather than pan.
     */
    this.isPainting = function() {
      return currentMode === PaintingController.MODES.PAINT ||
          currentMode === PaintingController.MODES.ERASE;
    };

    this.getBrush = function() {
      if (!brush) {
        let type = PaintingController.Settings.session.brush_type;
        brush = {
          type: type,
          shape: type === CATMAID.PaintingLayer.BRUSH_FILL ?
              CATMAID.PaintingLayer.BRUSH_CIRCLE : type,
          size: PaintingController.Settings.session.brush_size,
        };
      }
      return Object.assign({}, brush);
    };

    /**
     * Store the last used value of a setting as default for this user and
     * project, if enabled.
     */
    let rememberLastUsed = function(key, value) {
      if (PaintingController.Settings.session.remember_last_used) {
        PaintingController.Settings.set(key, value, 'session')
          .catch(CATMAID.handleError);
      }
    };

    this.setBrushType = function(type) {
      brush = Object.assign(this.getBrush(), {type: type});
      if (type !== CATMAID.PaintingLayer.BRUSH_FILL) {
        brush.shape = type;
      }
      rememberLastUsed('brush_type', type);
      this.trigger(PaintingController.EVENT_CHANGED);
      // Fill paints, it can't be combined with erasing or navigation.
      if (type === CATMAID.PaintingLayer.BRUSH_FILL &&
          currentMode !== PaintingController.MODES.PAINT) {
        this.setInteractionMode(PaintingController.MODES.PAINT);
      } else if (activePaintingLayer) {
        activePaintingLayer.drawCursor();
      }
    };

    this.isFilling = function() {
      return this.getBrush().type === CATMAID.PaintingLayer.BRUSH_FILL;
    };

    /**
     * Switch between the fill brush and the last circle or square brush.
     */
    this.toggleFill = function() {
      this.setBrushType(this.isFilling() ? this.getBrush().shape :
          CATMAID.PaintingLayer.BRUSH_FILL);
      CATMAID.status(this.isFilling() ? 'Fill brush' : 'Fill brush off');
    };

    this.setBrushSize = function(size) {
      size = PaintingController.clampBrushSize(size);
      brush = Object.assign(this.getBrush(), {size: size});
      rememberLastUsed('brush_size', size);
      this.trigger(PaintingController.EVENT_BRUSH_SIZE_CHANGED, size);
      if (activePaintingLayer) activePaintingLayer.drawCursor();
    };

    /**
     * Forget the brush and labels picked so far and use the defaults from the
     * settings again.
     */
    this.reloadDefaults = function() {
      brush = null;
      overwrite = null;
      activeLabels.clear();
      this.trigger(PaintingController.EVENT_CHANGED);
      if (activePaintingLayer) activePaintingLayer.drawCursor();
    };

    /**
     * Whether painting replaces other labels. If not, only unlabeled
     * (background) voxels are painted. Erasing always overwrites.
     */
    this.getOverwrite = function() {
      if (overwrite === null) {
        overwrite = !!PaintingController.Settings.session.overwrite;
      }
      return overwrite;
    };

    this.setOverwrite = function(value) {
      overwrite = !!value;
      PaintingController.Settings.set('overwrite', overwrite, 'session')
        .catch(CATMAID.handleError);
      this.trigger(PaintingController.EVENT_CHANGED);
    };

    /**
     * Turn overwrite mode on or off and show the new mode in the status bar.
     */
    this.toggleOverwrite = function() {
      this.setOverwrite(!this.getOverwrite());
      CATMAID.status(this.getOverwrite() ?
          'Overwrite mode on: painting replaces other labels' :
          'Overwrite mode off: only unlabeled voxels are painted');
    };

    this.getEditor = function() {
      return editor;
    };

    this.getStackViewer = function() {
      return activeStackViewer;
    };

    /**
     * The writable stacks of the current user for the primary stack of the
     * stack viewer.
     */
    this.getWritableStacks = function() {
      return Array.from(writableStacks.values());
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

    /**
     * Whether the active writable stack is a label volume, which paints
     * labels of the label space of its stack.
     */
    this.isLabelVolume = function() {
      let ws = writableStacks.get(activeWritableStackId);
      return !!ws && CATMAID.WritableStack.isLabelVolume(ws);
    };

    /**
     * The label space of the stack that is painted on, null until loaded.
     */
    this.getLabelSpace = function() {
      return labelSpace;
    };

    /**
     * The labels to choose from: for label volumes the labels of the label
     * space of their stack, for raw volumes their own predefined labels.
     * Labels have a `value` (string), `name`, `color` and `title`.
     */
    this.getLabels = function() {
      let ws = writableStacks.get(activeWritableStackId);
      if (!ws) return [];
      if (CATMAID.WritableStack.isLabelVolume(ws)) {
        if (!labelSpace) return [];
        let dtype = this.getDtype();
        return labelSpace.labels.map(l => ({
          value: String(l.id),
          name: l.name,
          color: CATMAID.WritableStack.hashColor(CATMAID.WritableStack.parseLabelValue(l.id, dtype)),
          title: CATMAID.LabelSpace.labelTitle(l),
        }));
      }
      return (ws.metadata.labels || []).map(l => Object.assign({
        title: `${l.name} (${l.value})`,
      }, l));
    };

    /**
     * Load the label space of the active stack viewer's primary stack. With
     * `create`, it is created if the stack has none yet.
     */
    let loadLabelSpace = (create) => {
      if (!activeStackViewer) return Promise.resolve();
      let stackId = activeStackViewer.primaryStack.id;
      return CATMAID.LabelSpace.get(project.id, stackId, create)
        .then(space => {
          if (activeStackViewer && activeStackViewer.primaryStack.id === stackId) {
            labelSpace = space;
            this.trigger(PaintingController.EVENT_CHANGED);
          }
        });
    };

    /**
     * Create a new label in the label space of the stack and make it the
     * active label. Resolves with its value (string). While a label is
     * created, the same promise is returned.
     */
    this.newLabel = function() {
      if (pendingNewLabel) return pendingNewLabel;
      let ws = this.getActiveWritableStack();
      if (!ws || !activeStackViewer) {
        return Promise.reject(new CATMAID.Warning('Please select a painting layer first'));
      }
      if (!CATMAID.WritableStack.isLabelVolume(ws)) {
        return Promise.reject(new CATMAID.Warning('Only label volumes use labels of label spaces'));
      }
      let maxValue = CATMAID.WritableStack.maxLabelValue(this.getDtype());
      pendingNewLabel = CATMAID.LabelSpace.createLabel(project.id,
          activeStackViewer.primaryStack.id, {maxValue: maxValue})
        .then(label => {
          let value = String(label.id);
          // The label is only active for the writable stack it was created
          // for.
          if (activeWritableStackId === ws.id) {
            this.setActiveLabel(value);
          }
          CATMAID.status(`New label ${value}`);
          return value;
        })
        .finally(() => {
          pendingNewLabel = null;
        });
      return pendingNewLabel;
    };

    /**
     * The label data type of the active writable stack.
     */
    this.getDtype = function() {
      let ws = writableStacks.get(activeWritableStackId);
      return (ws && ws.metadata.dtype) || 'uint32';
    };

    /**
     * The active label value as string, null if no label is active.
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
     * writable stack. Otherwise the first predefined label of raw volumes or
     * 1. Label volumes use the default label only if it is in their label
     * space, otherwise no label is active and painting creates a new one.
     */
    let getDefaultLabel = () => {
      let value = PaintingController.Settings.session.label;
      let labels = this.getLabels();
      let hasDefault = value !== '' && value !== null && value !== undefined;
      if (this.isLabelVolume()) {
        return hasDefault && labels.some(l => l.value === String(value)) ?
            String(value) : null;
      }
      if (hasDefault && CATMAID.WritableStack.isValidLabelValue(value, this.getDtype())) {
        return String(value);
      }
      return labels.length > 0 ? labels[0].value : '1';
    };

    /**
     * Set the active label value. With null, no label is active.
     */
    this.setActiveLabel = function(value) {
      if (value === null) {
        activeLabels.set(activeWritableStackId, null);
      } else {
        value = CATMAID.WritableStack.formatLabelValue(value, this.getDtype());
        activeLabels.set(activeWritableStackId, value);
        rememberLastUsed('label', value);
      }
      shareActiveLabel();
      this.trigger(PaintingController.EVENT_CHANGED);
      // Show the color and, while interpolating, the previous area of the label.
      this.redraw();
    };

    /**
     * Make the active label of a label painting layer the active label of
     * the label stacks shown in the stack viewer that is painted in (see
     * CATMAID.LabelAnnotations), so that their layers show it like other
     * active labels of label stacks. Their filters know only 32 bit labels,
     * larger labels make no label active there.
     */
    let shareActiveLabel = () => {
      if (!activeStackViewer || !this.isLabelVolume()) return;
      let value = this.getActiveLabel();
      let label = value === null || BigInt(value) > BigInt(0xffffffff) ? undefined : Number(value);
      let stacks = new Map();
      for (let layer of activeStackViewer.getLayersOfType(CATMAID.StackLayer)) {
        if (layer.stack && layer.stack.labelMetadata && layer.stack.labelMetadata()) {
          stacks.set(layer.stack.id, layer.stack);
        }
      }
      for (let stack of stacks.values()) {
        CATMAID.LabelAnnotations.get(stack)
          .then(manager => {
            if (manager.activeLabelID !== label) {
              manager.activateLabel(label);
            }
          })
          .catch(CATMAID.handleError);
      }
    };

    /**
     * The name of a label value of the active writable stack.
     */
    this.getLabelName = function(value) {
      let label = this.getLabels().find(l => l.value === String(value));
      return label ? `label ${label.title}` : `label ${value}`;
    };

    /**
     * The value painted in the current mode, in the data type of the active
     * writable stack.
     */
    this.getPaintValue = function() {
      let dtype = this.getDtype();
      if (currentMode === PaintingController.MODES.ERASE) {
        return CATMAID.WritableStack.parseLabelValue(0, dtype);
      }
      let active = this.getActiveLabel();
      return active === null ? null : CATMAID.WritableStack.parseLabelValue(active, dtype);
    };

    /**
     * The value and options of a stroke started with the modifiers of a
     * pointer event. In paint mode, Ctrl overwrites other labels, Alt erases
     * only the active label and Ctrl+Alt erases any label. Returns null if
     * nothing can be painted.
     */
    let getStrokeSettings = e => {
      let dtype = this.getDtype();
      let zero = CATMAID.WritableStack.parseLabelValue(0, dtype);
      if (currentMode === PaintingController.MODES.ERASE || (e.altKey && e.ctrlKey)) {
        return {value: zero, options: {overwrite: true}};
      }
      let active = this.getActiveLabel();
      if (active === null) {
        if (this.isLabelVolume() && !e.altKey) {
          // Paint with a new label, once it is created.
          return {value: null, newLabel: true, options: {overwrite: e.ctrlKey || this.getOverwrite()}};
        }
        CATMAID.status(PaintingController.NO_ACTIVE_LABEL_HINT);
        return null;
      }
      if (!CATMAID.WritableStack.isValidLabelValue(active, dtype)) {
        // E.g. a label space label that is too large for uint32 data
        CATMAID.warn(`Label ${active} can't be stored in this ${dtype} painting layer`);
        return null;
      }
      let activeValue = CATMAID.WritableStack.parseLabelValue(active, dtype);
      if (e.altKey) {
        return {value: zero, options: {overwrite: true, onlyLabel: activeValue}};
      }
      return {value: activeValue, options: {overwrite: e.ctrlKey || this.getOverwrite()}};
    };

    /**
     * Make the label of a voxel (see PaintingLayer.voxelAt()) the active
     * label.
     */
    let pickLabel = (layer, voxel) => {
      return queuePaint(() => layer.labelAtVoxel(voxel).then(value => {
        if (value === undefined) return;
        if (value == 0) {
          CATMAID.status('No label at this location');
          return;
        }
        this.setActiveLabel(value);
        CATMAID.status(`Active label: ${this.getLabelName(this.getActiveLabel())}`);
        if (currentMode === PaintingController.MODES.ERASE) {
          this.setInteractionMode(PaintingController.MODES.PAINT);
        }
      }));
    };

    /**
     * Merge the active label into the label of a voxel, after confirmation.
     */
    let mergeIntoLabelAt = (layer, voxel) => {
      let source = this.getActiveLabel();
      if (source === null) {
        CATMAID.status(PaintingController.NO_ACTIVE_LABEL_HINT);
        return;
      }
      layer.labelAtVoxel(voxel)
        .then(value => {
          if (value === undefined) return;
          let target = CATMAID.WritableStack.formatLabelValue(value, this.getDtype());
          if (value == 0) {
            CATMAID.status('Shift+click on a label to merge the active label into it');
            return;
          }
          if (target === source) {
            CATMAID.status('This is the active label');
            return;
          }
          let ws = this.getActiveWritableStack();
          let dialog = new CATMAID.OptionsDialog('Merge labels');
          dialog.appendMessage(`Merge ${this.getLabelName(source)} into ` +
              `${this.getLabelName(target)} in the whole painting layer "${ws.name}"? ` +
              'This can\'t be undone.');
          dialog.onOK = () => this.mergeLabels(source, target).catch(CATMAID.handleError);
          dialog.show(400, 'auto');
        })
        .catch(CATMAID.handleError);
    };

    /**
     * Merge a label into another one in the whole active writable stack: all
     * its voxels get the target label, which becomes the active label. Open
     * changes are saved first.
     */
    this.mergeLabels = function(source, target) {
      let ws = this.getActiveWritableStack();
      if (!ws) return Promise.resolve();
      merging = true;
      CATMAID.status(`Painting layer "${ws.name}": merging label ${source} into ${target}…`);
      return this.whenPainted()
        .then(() => editor ? editor.sync() : null)
        .then(() => CATMAID.WritableStack.mergeLabels(project.id, ws.id, source, target))
        .then(result => {
          CATMAID.PaintingDataLayer.reload(ws);
          forgetPaintedSections();
          this.setActiveLabel(target);
          CATMAID.status(`Painting layer "${ws.name}": merged label ${source} into ` +
              `${target} (${result.n_changed_voxels} voxels)`);
        })
        .finally(() => {
          merging = false;
        });
    };

    this.getPaintOptions = function() {
      return {
        overwrite: currentMode === PaintingController.MODES.ERASE ||
            this.getOverwrite(),
      };
    };

    /**
     * The color of a label value in the active writable stack.
     */
    this.getLabelColor = function(value) {
      let label = this.getLabels().find(l => l.value === String(value));
      if (label) return label.color;
      let dtype = this.getDtype();
      return CATMAID.WritableStack.hashColor(CATMAID.WritableStack.parseLabelValue(value, dtype), dtype);
    };

    this.getCursorColor = function() {
      // Erasing, also while Alt is held
      if (currentMode === PaintingController.MODES.ERASE || altKey) {
        return '#ffffff';
      }
      let active = this.getActiveLabel();
      return active === null ? '#888888' : this.getLabelColor(active);
    };

    /**
     * The shown copy-match, if any. It is canceled if its section or the
     * painting layer isn't shown anymore.
     */
    this.getCopyMatch = function() {
      if (copyMatch && (copyMatch.layer !== activePaintingLayer || copyMatch.editor !== editor)) {
        copyMatch = null;
        CATMAID.status('Copy-match canceled: the painting layer changed');
      } else if (copyMatch && activeStackViewer.z !== copyMatch.stackZ) {
        copyMatch = null;
        CATMAID.status('Copy-match canceled: the section changed');
      }
      return copyMatch;
    };

    /**
     * Section offsets to copy labels from, in order of preference: the
     * section painted last, then the nearest ones.
     */
    let copyMatchSections = (layer, level) => {
      let sections = [];
      let factorZ = layer.stack.downsample_factors[level].z;
      let z = Math.floor(activeStackViewer.z / factorZ);
      if (lastPaintedSection && lastPaintedSection.stackViewer === activeStackViewer) {
        let dz = Math.floor(lastPaintedSection.z / factorZ) - z;
        if (dz !== 0 && Math.abs(dz) <= CATMAID.PaintingCopyMatch.MAX_SECTION_DISTANCE) {
          sections.push(dz);
        }
      }
      for (let d = 1; d <= CATMAID.PaintingCopyMatch.MAX_SECTION_DISTANCE; ++d) {
        for (let dz of [-d, d]) {
          if (!sections.includes(dz)) sections.push(dz);
        }
      }
      return sections;
    };

    /**
     * Copy the label under the cursor from a nearby section into the current
     * section, fitted to its image, and show it. It is painted with
     * applyCopyMatch(). If a copy-match for the same voxel is shown already,
     * the next section with a label is used.
     */
    this.startCopyMatch = function() {
      let layer = activePaintingLayer;
      if (!layer || !editor) {
        CATMAID.warn('Please select a painting layer first');
        return Promise.resolve();
      }
      if (!layer.cursor) {
        CATMAID.warn('Copy-match: move the pointer to where a nearby section has a label');
        return Promise.resolve();
      }
      if (!CATMAID.PaintingCopyMatch.imageLayer(activeStackViewer)) {
        CATMAID.warn('No image layer of this stack is shown, copy-match copies labels unchanged');
      }
      let level = layer.getPaintLevel();
      let sections = copyMatchSections(layer, level);
      let previous = this.getCopyMatch();
      let repeated = false;
      if (previous) {
        let [x, y, z] = layer.viewToVoxel(...layer.cursor, previous.level);
        let voxel = [Math.floor(x), Math.floor(y), z];
        let previousVoxel = previous.cursorVoxel;
        if (previous.level === level && voxel.every((v, i) => v === previousVoxel[i])) {
          // Y again: the next section with a label
          let dz = previous.sourceZ - previous.z;
          sections = sections.slice(sections.indexOf(dz) + 1);
          repeated = true;
        }
      }
      let request = ++copyMatchRequest;
      let [viewX, viewY] = layer.cursor;
      CATMAID.status('Copy-match: loading…');
      return queuePaint(() => CATMAID.PaintingCopyMatch.create(layer, viewX, viewY, {
          sections,
          color: label => this.getLabelColor(CATMAID.WritableStack.formatLabelValue(label, this.getDtype())),
        })
        .then(result => {
          if (request !== copyMatchRequest || layer !== activePaintingLayer) return;
          if (!result) {
            copyMatch = null;
            layer.drawCursor();
            CATMAID.warn(repeated ? 'Copy-match: no other nearby section has a label here' :
                'Copy-match: no label at this location in the nearby sections');
            return;
          }
          let [x, y, z] = layer.viewToVoxel(viewX, viewY, result.level);
          result.cursorVoxel = [Math.floor(x), Math.floor(y), z];
          copyMatch = result;
          layer.drawCursor();
          CATMAID.status(copyMatch.describe());
          if (copyMatch.unmatched) {
            CATMAID.warn('Copy-match: the image doesn\'t match the copied label, it is shown unchanged');
          }
        }));
    };

    /**
     * Change the tolerance (or with `growth`, the growth) of the shown
     * copy-match by a number of steps.
     */
    this.adjustCopyMatch = function(steps, growth = false) {
      let match = this.getCopyMatch();
      if (!match) return;
      if (growth) {
        match.changeGrowth(steps);
      } else {
        match.changeTolerance(steps);
      }
      if (activePaintingLayer) activePaintingLayer.drawCursor();
      CATMAID.status(match.describe());
    };

    /**
     * Paint the shown copy-match. Its label becomes the active label.
     */
    this.applyCopyMatch = function() {
      let match = this.getCopyMatch();
      if (!match) return Promise.resolve();
      copyMatch = null;
      ++copyMatchRequest;
      if (activePaintingLayer) activePaintingLayer.drawCursor();
      let value = CATMAID.WritableStack.formatLabelValue(match.label, this.getDtype());
      lastPaintedSection = {stackViewer: match.layer.stackViewer, z: match.stackZ};
      let painted = queuePaint(() => match.apply(this.getOverwrite())
        .then(changed => {
          let voxels = [];
          for (let y = 0, i = 0; y < match.height; ++y) {
            for (let x = 0; x < match.width; ++x, ++i) {
              if (match.shape[i]) voxels.push([match.x0 + x, match.y0 + y]);
            }
          }
          notePainted(match.layer, match.level, match.z, voxels, match.label);
          if (activeWritableStackId === match.editor.writableStack.id) {
            this.setActiveLabel(value);
          }
          CATMAID.status(`Copy-match: painted ${this.getLabelName(value)} (${changed} voxels changed)`);
        }));
      updateInterpolation();
      return painted;
    };

    this.cancelCopyMatch = function() {
      ++copyMatchRequest;
      if (!copyMatch) return;
      copyMatch = null;
      if (activePaintingLayer) activePaintingLayer.drawCursor();
    };

    /**
     * Whether the active label is interpolated between painted sections.
     */
    this.isInterpolating = function() {
      return interpolating;
    };

    /**
     * Turn interpolation on or off. Turning it on interpolates between the
     * last two sections painted with the active label right away.
     */
    this.toggleInterpolation = function() {
      if (!interpolating && !activePaintingLayer) {
        CATMAID.warn('Please select a painting layer first');
        return Promise.resolve();
      }
      interpolating = !interpolating;
      this.trigger(PaintingController.EVENT_CHANGED);
      this.redraw();
      if (!interpolating) {
        CATMAID.status('Interpolation off');
        return Promise.resolve();
      }
      return this.interpolate(true);
    };

    /**
     * Interpolate the active label between the last two sections painted with
     * it, once all painting so far is applied. Problems are shown as warning
     * if the user asked for it (`explicit`). Otherwise, e.g. after the first
     * of multiple strokes, the status bar is enough.
     */
    this.interpolate = function(explicit = false) {
      let request = ++interpolationRequest;
      let layer = activePaintingLayer;
      // Painting goes first, it updates the interpolation again.
      let aborted = () => request !== interpolationRequest || isDrawing ||
          layer !== activePaintingLayer || !interpolating;
      return queuePaint(() => {
        if (!layer || !editor || merging || aborted()) return;
        let label = this.getActiveLabel();
        if (label === null) {
          if (explicit) {
            CATMAID.status('Interpolation on: paint a label in two sections');
          }
          return;
        }
        let name = this.getLabelName(label);
        let value = CATMAID.WritableStack.parseLabelValue(label, this.getDtype());
        return getInterpolationContext(layer).interpolation.update(layer, value, aborted)
          .then(({state, from, to, changed}) => {
            const STATES = CATMAID.PaintingInterpolation.STATES;
            let sections = `sections ${from} and ${to}`;
            let problem = null;
            switch (state) {
              case STATES.DONE:
                CATMAID.status(`Interpolated ${name} between ${sections} (${changed} voxels changed)`);
                break;
              case STATES.NOTHING_PAINTED:
              case STATES.ONE_SECTION:
              case STATES.ADJACENT:
                if (explicit) {
                  CATMAID.status(`Interpolation on: ` + (state === STATES.ADJACENT ?
                      `there is no section between ${sections}` :
                      `paint ${name} in ${state === STATES.ONE_SECTION ? 'another section' : 'two sections'}`));
                }
                break;
              case STATES.TOO_FAR:
                problem = `${sections} are more than ` +
                    `${CATMAID.PaintingInterpolation.MAX_SECTION_DISTANCE} sections apart`;
                break;
              case STATES.NO_OVERLAP:
                problem = `the areas of ${name} in ${sections} don't overlap`;
                break;
            }
            if (problem) {
              let text = `Can't interpolate: ${problem}`;
              if (explicit) {
                CATMAID.warn(text);
              } else {
                CATMAID.status(text);
              }
            }
            this.redraw();
          });
      });
    };

    let updateInterpolation = () => {
      if (interpolating) this.interpolate();
    };

    /**
     * The painted sections of the active painting layer in its stack viewer.
     */
    let getInterpolationContext = layer => {
      let context = interpolationContext;
      if (!context || context.stackViewer !== layer.stackViewer ||
          context.stack !== layer.stack || context.writableStackId !== activeWritableStackId) {
        let history = new CATMAID.PaintingInterpolation.PaintedSections(
            layer.stack.downsample_factors);
        context = interpolationContext = {
          stackViewer: layer.stackViewer,
          stack: layer.stack,
          writableStackId: activeWritableStackId,
          history,
          interpolation: new CATMAID.PaintingInterpolation.Interpolation(history),
        };
      }
      return context;
    };

    let forgetPaintedSections = () => {
      interpolationContext = null;
      previousLabel = null;
    };

    /**
     * Remember voxels ([x, y], view coordinates) of a section that were
     * painted with a value, for interpolation. Erasing (0) only marks the
     * section as changed.
     */
    let notePainted = (layer, level, z, voxels, value) => {
      if (layer !== activePaintingLayer) return;
      let {history} = getInterpolationContext(layer);
      if (value == 0) {
        history.sectionChanged(level, z);
      } else {
        let dims = layer.viewDims(level);
        history.add(value, level, z, voxels.filter(([x, y]) =>
            x >= 0 && y >= 0 && x < dims[0] && y < dims[1]));
      }
    };

    /**
     * Paint the voxels of a stroke (see PaintingLayer.strokeVoxels()) and
     * remember them.
     */
    let paintStroke = (layer, stroke, value) => {
      return layer.paintVoxels(Object.assign(stroke, {value})).then(changed => {
        let voxels = stroke.coords.map(c => layer.toView(c));
        if (voxels.length > 0) {
          notePainted(layer, stroke.level, voxels[0][2], voxels, value);
        }
        return changed;
      });
    };

    let paintFill = (layer, fill, value) => {
      return layer.fill(Object.assign(fill, {value})).then(changed => {
        if (changed > 0) {
          notePainted(layer, fill.level, fill.seed[2], [fill.seed], value);
        }
        return changed;
      });
    };

    /**
     * While interpolating, the painted area of the active label in the
     * section painted last, other than the shown one: painting here
     * interpolates to it. Returns null if there is none, if it isn't loaded
     * yet (the painting layer is redrawn then) or if the overlay is disabled
     * in the settings.
     */
    this.getInterpolationOverlay = function() {
      let layer = activePaintingLayer;
      if (!interpolating || !layer || !editor ||
          !PaintingController.Settings.session.show_interpolation_overlay) {
        return null;
      }
      let active = this.getActiveLabel();
      if (active === null || !CATMAID.WritableStack.isValidLabelValue(active, this.getDtype())) {
        return null;
      }
      let label = CATMAID.WritableStack.parseLabelValue(active, this.getDtype());
      let {history} = getInterpolationContext(layer);
      let level = layer.getPaintLevel();
      let z = Math.floor(activeStackViewer.z / layer.stack.downsample_factors[level].z);
      let entry = history.lastOther(label, level, z);
      if (!entry) return null;

      let color = this.getLabelColor(active);
      let last = previousLabel;
      let sameEntry = last && last.layer === layer && last.label === label && last.entry === entry;
      if (sameEntry && last.version === entry.version && last.color === color) {
        return last.overlay;
      }
      // Until a changed area is loaded, the last one is shown.
      let next = {layer, label, entry, color, version: entry.version,
          overlay: sameEntry ? last.overlay : null};
      previousLabel = next;
      CATMAID.PaintingInterpolation.paintedArea(layer, entry, label)
        .then(shape => {
          if (next !== previousLabel) return;
          next.overlay = shape ?
              new CATMAID.PaintingInterpolation.ShapeOverlay(shape, color) : null;
          if (!shape && next.version === entry.version) {
            // Everything painted there was erased.
            history.remove(label, entry);
          }
          this.redraw();
        })
        .catch(error => {
          if (next !== previousLabel) return;
          next.overlay = null;
          CATMAID.handleError(error);
        });
      return next.overlay;
    };

    /**
     * Redraw the painting layer: the brush and shapes shown on top of the
     * labels.
     */
    this.redraw = function() {
      if (activePaintingLayer) activePaintingLayer.drawCursor();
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
        .then(() => {
          let writableStack = writableStackId === null ? null : writableStacks.get(writableStackId);
          if (!writableStack || !CATMAID.WritableStack.isBusy(writableStack)) {
            return;
          }
          // The cached state can be outdated.
          return CATMAID.WritableStack.get(project.id, writableStackId)
            .then(current => {
              writableStacks.set(current.id, current);
              if (CATMAID.WritableStack.isBusy(current)) {
                throw new CATMAID.Warning('This painting layer is still being ' +
                    'created from volumes, it can be painted into when this is done');
              }
            });
        })
        .then(() => this.closeEditor())
        .then(() => {
          activeWritableStackId = writableStackId;
          this.refreshPaintingLayer();
          this.trigger(PaintingController.EVENT_CHANGED);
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
      const settings = PaintingController.Settings.session;
      const dialog = new CATMAID.OptionsDialog("New painting layer");
      dialog.appendMessage(`Create a new painting layer for stack "${stack.title}". ` +
          "Painted values are stored in an N5 dataset on the server, with the " +
          "dimensions and scale levels of the stack.");
      const nameField = dialog.appendField('Name', 'new-writable-stack-name',
          `Painting layer #${writableStacks.size + 1}`, true);
      const volumeTypes = CATMAID.WritableStack.VOLUME_TYPES;
      const typeSelect = dialog.appendChoice('Volume type', 'new-writable-stack-volume-type',
          ['Label (e.g. segmentation)', 'Raw (e.g. sensor data)'], ['label', 'raw'],
          volumeTypes.hasOwnProperty(settings.default_volume_type) ?
              settings.default_volume_type : 'label');
      const typeHelp = dialog.appendMessage('');
      const dtypeSelect = dialog.appendChoice('Data type', 'new-writable-stack-dtype', [], []);
      const dtypeNames = {
        uint32: 'uint32 (labels up to 4294967295)',
        uint64: 'uint64 (labels up to 18446744073709551615)',
      };
      const updateTypeOptions = () => {
        let type = typeSelect.value;
        typeHelp.textContent = type === 'label' ?
            'Label volumes paint labels of the label space of the stack, which all ' +
            'its label volumes share. Clicking without active label creates a new label.' :
            'Raw volumes paint values from their own list of labels. Without active ' +
            'label, nothing is painted.';
        let dtypes = volumeTypes[type];
        let selected = dtypes.includes(dtypeSelect.value) ? dtypeSelect.value :
            (dtypes.includes(settings.default_dtype) ? settings.default_dtype : dtypes[0]);
        while (dtypeSelect.options.length) dtypeSelect.remove(0);
        for (let dtype of dtypes) {
          let option = new Option(dtypeNames[dtype] || dtype, dtype);
          option.selected = dtype === selected;
          dtypeSelect.add(option);
        }
      };
      typeSelect.onchange = updateTypeOptions;
      updateTypeOptions();
      const blockSizeField = dialog.appendField('Block size (x, y, z)', 'new-writable-stack-block-size',
          PaintingController.Settings.session.default_block_size.join(', '), true);
      dialog.onOK = () => {
        let blockSize = blockSizeField.value.split(',').map(v => parseInt(v.trim(), 10));
        if (blockSize.length !== 3 || blockSize.some(v => Number.isNaN(v) || v < 1)) {
          CATMAID.warn('The block size needs three positive numbers');
          return;
        }
        CATMAID.WritableStack.create(project.id, stack.id, nameField.value, {
            type: typeSelect.value,
            dtype: dtypeSelect.value,
            block_size: blockSize,
          })
          .then(writableStack => {
            writableStacks.set(writableStack.id, writableStack);
            return this.activateWritableStack(writableStack.id);
          })
          .then(() => {
            if (currentMode === PaintingController.MODES.MOVE) {
              this.setInteractionMode(PaintingController.MODES.PAINT);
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
      if (CATMAID.WritableStack.isLabelVolume(ws)) {
        // Labels of label volumes belong to the label space of the stack.
        WindowMaker.show('label-space');
        return;
      }
      let dtype = this.getDtype();
      let labels = (ws.metadata.labels || []).map(l => Object.assign({}, l));

      const dialog = new CATMAID.OptionsDialog(`Labels of "${ws.name}"`);
      dialog.appendMessage(CATMAID.WritableStack.isFloatDtype(dtype) ?
          'Label values are non-zero numbers. The background (unpainted voxels) is 0.' :
          `Label values are numbers between 1 and ${CATMAID.WritableStack.maxLabelValue(dtype)}. ` +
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
              CATMAID.WritableStack.parseLabelValue(value, dtype), dtype),
        });
        render();
      };
      dialog.appendChild(add);

      dialog.onOK = () => {
        CATMAID.WritableStack.update(project.id, ws.id, {labels})
          .then(updated => {
            writableStacks.set(updated.id, updated);
            this.trigger(PaintingController.EVENT_CHANGED);
            if (activeDataLayer) {
              activeDataLayer.setLabels(CATMAID.WritableStack.coloredLabels(updated));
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
      this.cancelCopyMatch();
      previousLabel = null;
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

      // Label volumes paint labels of the label space of the stack, which is
      // created when painting starts.
      if (CATMAID.WritableStack.isLabelVolume(ws)) {
        loadLabelSpace(true)
          .then(() => shareActiveLabel())
          .catch(CATMAID.handleError);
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

      // The editor works in the orientation of the data, also in orthogonal
      // views.
      let stack = activeStackViewer.primaryStack;
      editor = new CATMAID.WritableStackEditor(project.id, ws,
          activeDataLayer.tileSource, CATMAID.PaintingLayer.dataDownsampleFactors(stack));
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

    /**
     * Remove the pointer bindings of the given stack viewer.
     */
    this.inactivateBindings = function(stackViewer) {
      var handlers = bindings.get(stackViewer);
      if (!handlers) return;
      for (var fn in handlers.handlers) {
        handlers.view.removeEventListener(fn, handlers.handlers[fn]);
      }
      for (let fn in handlers.captureHandlers) {
        handlers.view.removeEventListener(fn, handlers.captureHandlers[fn], true);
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
     * if a writable stack is active, otherwise let the tool restore its own
     * bindings.
     */
    var updateBindings = () => {
      if (!activeStackViewer) return;
      this.inactivateBindings(activeStackViewer);
      if (activePaintingLayer) {
        navigator.setMouseCatcher(activePaintingLayer.view);
        // The navigator adds its handlers to the mouse catcher, the painting
        // layer replaces its pointerdown handler.
        navigator.register(activeStackViewer, buttonName);
        createPointerBindings(activeStackViewer, activePaintingLayer);
      } else {
        resetBindings(activeStackViewer);
      }
    };

    var queuePaint = function(fn) {
      paintQueue = paintQueue.then(fn).catch(CATMAID.handleError);
      return paintQueue;
    };

    /**
     * A queued painting function that paints with the value of stroke
     * settings at the time it runs, which is only known then for new labels.
     * Nothing is painted if there is no value, e.g. because creating a new
     * label failed.
     */
    var withValue = function(settings, paint) {
      return () => settings.value === null ? undefined : paint(settings.value);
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
    var createPointerBindings = (stackViewer, layer) => {
      var proto_onpointerdown = navigator._onpointerdown;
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
          if (mouseButton === 3 && this.isPainting()) {
            // Pick the label under the cursor.
            pickLabel(layer, layer.voxelAt(...viewPosition(e)));
            e.preventDefault();
            return;
          }
          if (mouseButton === 1 && this.isPainting()) {
            e.preventDefault();
            let [x, y] = viewPosition(e);
            if (merging) {
              CATMAID.status('Please wait until the labels are merged');
              return;
            }
            if (e.shiftKey) {
              mergeIntoLabelAt(layer, layer.voxelAt(x, y));
              return;
            }
            let settings = getStrokeSettings(e);
            if (!settings) return;
            lastPaintedSection = {stackViewer, z: stackViewer.z};
            if (settings.newLabel) {
              // Label volumes create a new label if none is active. Painting
              // is queued and waits for it.
              let dtype = this.getDtype();
              queuePaint(() => this.newLabel().then(value => {
                settings.value = CATMAID.WritableStack.parseLabelValue(value, dtype);
              }));
            }
            if (this.getBrush().type === CATMAID.PaintingLayer.BRUSH_FILL) {
              let fill = layer.fillArea(x, y, settings.value);
              if (settings.options.onlyLabel !== undefined) {
                // Alt+click only erases areas of the active label.
                fill.requiredLabel = settings.options.onlyLabel;
              }
              queuePaint(withValue(settings, value => paintFill(layer, fill, value)));
              updateInterpolation();
            } else {
              strokeSettings = settings;
              isDrawing = true;
              lastPosition = [x, y];
              view.setPointerCapture(e.pointerId);
              let stroke = layer.strokeVoxels(x, y, x, y, strokeSettings);
              queuePaint(withValue(settings, value => paintStroke(layer, stroke, value)));
            }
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
          altKey = e.altKey;
          layer.setCursor(x, y);
          if (isDrawing && lastPosition) {
            let [x0, y0] = lastPosition;
            lastPosition = [x, y];
            // Voxels are computed right away, the view might change before
            // queued painting runs.
            let settings = strokeSettings;
            let stroke = layer.strokeVoxels(x0, y0, x, y, settings);
            queuePaint(withValue(settings, value => paintStroke(layer, stroke, value)));
          }
        },
        pointerup: e => {
          if (isDrawing) {
            isDrawing = false;
            lastPosition = null;
            strokeSettings = null;
            if (view.hasPointerCapture(e.pointerId)) {
              view.releasePointerCapture(e.pointerId);
            }
            updateInterpolation();
          }
        },
        pointerleave: e => {
          layer.setCursor(null);
        },
        // The right mouse button picks labels.
        contextmenu: e => {
          e.preventDefault();
        },
      };

      // While a copy-match is shown, the mouse wheel changes it rather than
      // the view. These handlers run before the navigator's.
      let captureHandlers = {
        wheel: e => {
          if (!this.getCopyMatch()) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          // Shift + wheel can scroll horizontally.
          let delta = e.deltaY || e.deltaX;
          if (delta) {
            this.adjustCopyMatch(delta < 0 ? 1 : -1, e.shiftKey);
          }
        },
      };

      for (var fn in handlers) {
        view.addEventListener(fn, handlers[fn]);
      }
      for (let fn in captureHandlers) {
        view.addEventListener(fn, captureHandlers[fn], true);
      }

      bindings.set(stackViewer, {view, handlers, captureHandlers});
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
     * Paint in the passed in stack viewer: load the writable stacks of the
     * current user for its primary stack and show the painting layer of the
     * active one. If the stack viewer is the active one already, only its
     * pointer bindings are updated.
     *
     * @param {StackViewer} stackViewer The stack viewer to paint in.
     * @param {Number} writableStackId  (optional) The writable stack to
     *                                  activate, if the stack viewer changed.
     * @return {Promise} Resolves once the painting layer is shown.
     */
    this.attach = function(stackViewer, writableStackId = undefined) {
      let stackChanged = activeStackViewer !== stackViewer;
      if (stackChanged && activeStackViewer) {
        this.inactivateBindings(activeStackViewer);
        removePaintingLayer(activeStackViewer);
      }
      if (stackChanged && labelSpace && labelSpace.stack_id !== stackViewer.primaryStack.id) {
        labelSpace = null;
      }
      activeStackViewer = stackViewer;

      if (!stackChanged && activePaintingLayer) {
        // E.g. after a new stack layer, stack viewers register their tool
        // again, which resets the mouse catcher.
        updateBindings();
        return Promise.resolve();
      }

      // Until a painting layer is shown, the tool's own bindings are used.
      resetBindings(stackViewer);

      // Get list of writable stacks of the current user for this stack
      return CATMAID.WritableStack.list(project.id, stackViewer.primaryStack.id)
        .then(result => {
          writableStacks = new Map(result
              .filter(ws => CATMAID.WritableStack.isOwner(ws))
              .map(ws => [ws.id, ws]));
          if (writableStackId !== undefined && writableStacks.has(writableStackId) &&
              writableStackId !== activeWritableStackId) {
            return this.closeEditor().then(() => {
              activeWritableStackId = writableStackId;
            });
          }
          if (!writableStacks.has(activeWritableStackId)) {
            return this.closeEditor().then(() => {
              activeWritableStackId = writableStacks.size > 0 ?
                  writableStacks.keys().next().value : null;
            });
          }
        })
        .then(() => {
          this.refreshPaintingLayer();
          this.trigger(PaintingController.EVENT_CHANGED);
        })
        .catch(CATMAID.handleError);
    };

    /**
     * Stop painting: save open changes, remove the painting layers and their
     * pointer bindings. Shown painting data layers stay.
     *
     * @param {Boolean} restoreBindings Whether to let the tool restore its own
     *                                  pointer bindings in the active stack
     *                                  viewer.
     * @return {Promise} Resolves once open changes are saved.
     */
    this.detach = function(restoreBindings = true) {
      this.cancelCopyMatch();
      previousLabel = null;
      let saved = this.closeEditor();

      project.getStackViewers().forEach(stackViewer => {
        this.inactivateBindings(stackViewer);
        removePaintingLayer(stackViewer);
      });
      bindings.clear();

      if (restoreBindings && activeStackViewer) {
        resetBindings(activeStackViewer);
      }

      // Forget the current stack viewer
      activeStackViewer = null;
      activeDataLayer = null;
      addedDataLayerId = null;

      return saved;
    };

    /**
     * Stop painting and remove all event handlers.
     */
    this.destroy = function() {
      let saved = this.detach(false);

      CATMAID.WritableStack.off(CATMAID.WritableStack.EVENT_WRITABLE_STACK_ADDED,
          onWritableStackAdded, this);
      CATMAID.WritableStack.off(CATMAID.WritableStack.EVENT_WRITABLE_STACK_CHANGED,
          onWritableStackChanged, this);
      CATMAID.WritableStack.off(CATMAID.WritableStack.EVENT_WRITABLE_STACK_DELETED,
          onWritableStackDeleted, this);
      CATMAID.LabelSpace.off(CATMAID.LabelSpace.EVENT_LABEL_SPACE_LOADED,
          onLabelSpaceLoaded, this);
      CATMAID.LabelSpace.off(CATMAID.LabelSpace.EVENT_LABEL_ADDED,
          onLabelAdded, this);
      CATMAID.LabelSpace.off(CATMAID.LabelSpace.EVENT_LABEL_CHANGED,
          onLabelChanged, this);
      CATMAID.LabelSpace.off(CATMAID.LabelSpace.EVENT_LABEL_DELETED,
          onLabelDeleted, this);

      return saved;
    };

    /**
     * Whether a label space is the one of the stack that is painted on.
     */
    var isCurrentLabelSpace = function(labelSpaceId, stackId) {
      if (labelSpace && labelSpace.id !== null) {
        return labelSpace.id === labelSpaceId;
      }
      return !!activeStackViewer && activeStackViewer.primaryStack.id === stackId;
    };

    var onLabelSpaceLoaded = function(space) {
      if (activeStackViewer && activeStackViewer.primaryStack.id === space.stack_id) {
        labelSpace = space;
        this.trigger(PaintingController.EVENT_CHANGED);
      }
    };

    var onLabelAdded = function(label, stackId) {
      if (!isCurrentLabelSpace(label.label_space_id, stackId)) return;
      if (!labelSpace || labelSpace.id === null) {
        // The new label created the label space.
        labelSpace = {id: label.label_space_id, stack_id: stackId, labels: []};
      }
      if (!labelSpace.labels.some(l => l.id === label.id)) {
        labelSpace.labels.push(label);
      }
      this.trigger(PaintingController.EVENT_CHANGED);
    };

    var onLabelChanged = function(label) {
      if (!labelSpace || labelSpace.id !== label.label_space_id) return;
      labelSpace.labels = labelSpace.labels.map(l => l.id === label.id ? label : l);
      this.trigger(PaintingController.EVENT_CHANGED);
    };

    var onLabelDeleted = function(labelId, labelSpaceId) {
      if (!labelSpace || labelSpace.id !== labelSpaceId) return;
      labelSpace.labels = labelSpace.labels.filter(l => l.id !== labelId);
      // Painting without active label creates a new label, rather than
      // continuing with the removed one.
      for (let [wsId, value] of activeLabels) {
        let ws = writableStacks.get(wsId);
        if (value === String(labelId) && ws && CATMAID.WritableStack.isLabelVolume(ws)) {
          activeLabels.set(wsId, null);
        }
      }
      shareActiveLabel();
      this.trigger(PaintingController.EVENT_CHANGED);
      if (activePaintingLayer) activePaintingLayer.drawCursor();
    };

    var onWritableStackChanged = function(writableStack) {
      if (writableStacks.has(writableStack.id)) {
        writableStacks.set(writableStack.id, writableStack);
        if (writableStack.id === activeWritableStackId && activeDataLayer) {
          activeDataLayer.setLabels(CATMAID.WritableStack.coloredLabels(writableStack));
        }
        this.trigger(PaintingController.EVENT_CHANGED);
      }
    };

    var onWritableStackAdded = function(writableStack) {
      if (activeStackViewer && CATMAID.WritableStack.isOwner(writableStack) &&
          writableStack.stack_id === activeStackViewer.primaryStack.id) {
        writableStacks.set(writableStack.id, writableStack);
        this.trigger(PaintingController.EVENT_CHANGED);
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
      this.trigger(PaintingController.EVENT_CHANGED);
    };

    CATMAID.WritableStack.on(CATMAID.WritableStack.EVENT_WRITABLE_STACK_ADDED,
        onWritableStackAdded, this);
    CATMAID.WritableStack.on(CATMAID.WritableStack.EVENT_WRITABLE_STACK_CHANGED,
        onWritableStackChanged, this);
    CATMAID.WritableStack.on(CATMAID.WritableStack.EVENT_WRITABLE_STACK_DELETED,
        onWritableStackDeleted, this);
    CATMAID.LabelSpace.on(CATMAID.LabelSpace.EVENT_LABEL_SPACE_LOADED,
        onLabelSpaceLoaded, this);
    CATMAID.LabelSpace.on(CATMAID.LabelSpace.EVENT_LABEL_ADDED,
        onLabelAdded, this);
    CATMAID.LabelSpace.on(CATMAID.LabelSpace.EVENT_LABEL_CHANGED,
        onLabelChanged, this);
    CATMAID.LabelSpace.on(CATMAID.LabelSpace.EVENT_LABEL_DELETED,
        onLabelDeleted, this);
  }

  PaintingController.MODES = Object.freeze({
    MOVE: 1,
    PAINT: 2,
    ERASE: 3,
  });

  // A limit to not accidentally paint into many blocks at once.
  PaintingController.MAX_BRUSH_SIZE = 400;

  PaintingController.NO_ACTIVE_LABEL_HINT =
      'No active label: select one, or right click or A selects the label under the cursor';

  PaintingController.clampBrushSize = function(size) {
    return Math.max(1, Math.min(PaintingController.MAX_BRUSH_SIZE, Math.round(size)));
  };

  /**
   * The next brush size in steps of 10: the next larger (direction 1) or
   * smaller (direction -1) multiple of 10, but at least 1.
   */
  PaintingController.nextBrushSize = function(size, direction) {
    if (direction > 0) {
      return (Math.floor(size / 10) + 1) * 10;
    }
    return Math.max(1, (Math.ceil(size / 10) - 1) * 10);
  };

  /**
   * Move a stack viewer to the painted voxel of a writable stack that is
   * closest to its current location, keeping the zoom level.
   */
  PaintingController.goToNearestLabel = function(writableStack, stackViewer) {
    // The back-end uses the orientation of the data, stack viewers of
    // orthogonal views their own.
    let stack = stackViewer.primaryStack;
    let [x, y, z] = CATMAID.PaintingLayer.viewToData(stack,
        [stackViewer.x, stackViewer.y, stackViewer.z]);
    return CATMAID.WritableStack.nearestLabel(project.id, writableStack.id, x, y, z)
      .then(nearest => {
        if (!nearest.found) {
          CATMAID.warn(`Painting layer "${writableStack.name}" has nothing painted yet`);
          return;
        }
        let [vx, vy, vz] = CATMAID.PaintingLayer.dataToView(stack, [nearest.x, nearest.y, nearest.z]);
        return stackViewer.moveToPixel(vz, vy, vx, stackViewer.s)
          .then(() => CATMAID.status(`Painting layer "${writableStack.name}": label ` +
              `${nearest.label} at ${nearest.x}, ${nearest.y}, ${nearest.z}`));
      });
  };

  /**
   * Whether the passed in string is a valid default label: empty, a positive
   * integer that fits into uint64 or a non-zero number (for float32 data).
   */
  PaintingController.isValidDefaultLabel = function(value) {
    return value === '' || (/^[1-9][0-9]*$/.test(value) &&
        BigInt(value) <= CATMAID.WritableStack.maxLabelValue('uint64')) ||
        CATMAID.WritableStack.isValidLabelValue(value, 'float32');
  };

  PaintingController.Settings = new CATMAID.Settings(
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
          // Empty: the first predefined label of raw painting layers, none
          // for label painting layers.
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
          // The volume type of new painting layers: 'label' or 'raw'.
          default_volume_type: {
            default: 'label'
          },
          default_dtype: {
            default: 'uint32'
          },
          default_block_size: {
            default: [256, 256, 1]
          },
          // Show the area interpolation continues from in other sections.
          show_interpolation_overlay: {
            default: true
          },
          // Where painting layers color labels: 'cpu' or 'gpu'.
          label_coloring: {
            default: 'cpu'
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

  PaintingController.EVENT_INTERACTION_MODE_CHANGED = "painting_controller_interaction_mode_changed";
  // Something shown in a tool bar changed: writable stacks, labels or brush.
  PaintingController.EVENT_CHANGED = "painting_controller_changed";
  PaintingController.EVENT_BRUSH_SIZE_CHANGED = "painting_controller_brush_size_changed";
  CATMAID.asEventSource(PaintingController.prototype);

  CATMAID.PaintingController = PaintingController;

})(CATMAID);
