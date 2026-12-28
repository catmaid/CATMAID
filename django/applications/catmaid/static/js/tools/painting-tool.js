(function(CATMAID) {

  "use strict";

  /**
   * The painting tool paints labels into writable stacks (painting layers) of
   * the current user. A writable stack is an N5 dataset with the dimensions
   * and scale levels of a reference stack. Painted blocks are sent to the
   * back-end, which updates all other scale levels. Painting itself is done
   * by a PaintingController, this tool adds a tool bar for it.
   */
  function PaintingTool() {
    this.prototype = new CATMAID.Navigator();
    this.toolname = "paintingtool";

    const controller = new CATMAID.PaintingController({
      navigator: this.prototype,
      buttonName: "edit_button_paint",
      resetBindings: stackViewer => {
        this.prototype.resetMouseCatcher();
        this.prototype.register(stackViewer, "edit_button_paint");
      },
    });

    this.getPaintingController = function() {
      return controller;
    };

    // Painting is done by the controller.
    for (let name of ['setInteractionMode', 'isPainting', 'getBrush',
        'setBrushType', 'setBrushSize', 'isFilling', 'toggleFill',
        'isInterpolating', 'toggleInterpolation', 'reloadDefaults', 'getEditor',
        'getActiveWritableStackId', 'getActiveWritableStack', 'getActiveLabel',
        'setActiveLabel', 'getPaintValue', 'getPaintOptions', 'getCursorColor',
        'activateWritableStack', 'closeEditor', 'addWritableStack',
        'editLabels', 'whenPainted', 'inactivateBindings']) {
      this[name] = controller[name].bind(controller);
    }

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

    // Paint, erase, new painting layer and brush size
    controller.getActions().forEach(this.addAction);

    this.addAction(new CATMAID.Action({
      helpText: "Show all painting layers and share them",
      buttonName: "writable_stacks",
      buttonID: "paint_button_writable_stacks",
      run: e => {
        CATMAID.WindowMaker.show('painting-layers');
        return true;
      }
    }));

    const keyToAction = CATMAID.getKeyToActionMap(actions);

    this.handleKeyPress = function(e) {
      // Painting keys, including Enter and Escape of copy-match
      if (controller.handleKeyPress(e)) {
        return true;
      }
      let keyAction = CATMAID.UI.getMappedKeyAction(keyToAction, e);
      if (keyAction) {
        return keyAction.run(e);
      }
      return this.prototype.handleKeyPress(e);
    };

    this.resize = function(width, height) {
      this.prototype.resize( width, height );
      return;
    };

    this.redraw = function() {
      this.prototype.redraw();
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

      // Controls are grouped in boxes, so that the toolbar can wrap between them.
      const container = document.createElement('div');
      container.classList.add('toolbar_group');
      container.id = 'paintingbuttons_extra';
      let addBox = () => {
        let box = container.appendChild(document.createElement('div'));
        box.classList.add('box', 'toolbar_item', 'painting-tool-controls');
        return box.appendChild(document.createElement('p'));
      };
      let p = addBox();

      // Writable stack selection
      let activeWritableStackId = controller.getActiveWritableStackId();
      let stackOptions = [{title: '(none)', value: -1}].concat(
          controller.getWritableStacks().map(ws => ({title: ws.name, value: ws.id})));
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
        let goTo = document.createElement('a');
        goTo.href = '#';
        goTo.title = 'Go to the painted location of this painting layer closest to the current one';
        goTo.appendChild(document.createElement('i')).classList.add('fa', 'fa-crosshairs');
        goTo.onclick = event => {
          event.preventDefault();
          CATMAID.PaintingController.goToNearestLabel(ws, controller.getStackViewer())
            .catch(CATMAID.handleError);
        };
        p.appendChild(goTo);

        // Label selection
        p = addBox();
        let activeLabel = this.getActiveLabel();
        let labels = controller.getLabels();
        let isLabelVolume = CATMAID.WritableStack.isLabelVolume(ws);
        let labelOptions = [{title: isLabelVolume ? '(none, click creates new label)' : '(none)', value: ''}]
            .concat(labels.map(l => ({title: l.title, value: l.value})));
        if (activeLabel !== null && !labels.some(l => l.value === activeLabel)) {
          labelOptions.push({title: `Label ${activeLabel}`, value: activeLabel});
        }
        let swatch = document.createElement('span');
        swatch.classList.add('painting-label-swatch');
        if (activeLabel !== null) {
          swatch.style.backgroundColor = controller.getLabelColor(activeLabel);
        }
        swatch.title = 'Color of the active label';
        p.appendChild(swatch);
        p.appendChild(CATMAID.DOM.createSelectElement('Label', labelOptions,
            "The label to paint with. Right click or A on a painted voxel selects its label, D selects none." +
            (isLabelVolume ? " Without active label, painting creates a new label in the label space of the stack." :
                " Without active label, nothing is painted."),
            activeLabel === null ? '' : activeLabel,
            event => this.setActiveLabel(event.target.value === '' ? null : event.target.value)));

        let labelValueInput = document.createElement('input');
        labelValueInput.size = 6;
        labelValueInput.placeholder = 'Value';
        labelValueInput.title = 'Paint with any label value: enter it and press Enter';
        labelValueInput.onkeydown = event => {
          if (event.key === 'Enter') {
            let dtype = controller.getDtype();
            let value = labelValueInput.value.trim();
            if (!CATMAID.WritableStack.isValidLabelValue(value, dtype)) {
              CATMAID.warn(CATMAID.WritableStack.isFloatDtype(dtype) ?
                  'Values need to be non-zero numbers' :
                  'Label values need to be between 1 and ' + CATMAID.WritableStack.maxLabelValue(dtype));
              return;
            }
            this.setActiveLabel(CATMAID.WritableStack.parseLabelValue(value, dtype));
          }
        };
        p.appendChild(labelValueInput);

        if (isLabelVolume) {
          let newLabel = document.createElement('button');
          newLabel.appendChild(document.createTextNode('New'));
          newLabel.title = 'Create a new label in the label space of the stack and paint with it';
          newLabel.onclick = () => controller.newLabel().catch(CATMAID.handleError);
          p.appendChild(newLabel);

          let labelSpace = document.createElement('button');
          labelSpace.appendChild(document.createTextNode('Labels…'));
          labelSpace.title = 'Show the labels of the label space of the stack, to rename or remove them';
          labelSpace.onclick = () => this.editLabels();
          p.appendChild(labelSpace);
        } else if (CATMAID.WritableStack.isOwner(ws)) {
          let editLabels = document.createElement('button');
          editLabels.appendChild(document.createTextNode('Labels…'));
          editLabels.title = 'Edit the predefined labels of this painting layer';
          editLabels.onclick = () => this.editLabels();
          p.appendChild(editLabels);
        }

        // Brush shape, the fill brush is toggled with its own button.
        p = addBox();
        let currentBrush = this.getBrush();
        p.appendChild(CATMAID.DOM.createSelectElement('Brush', [
            {title: 'Circle', value: CATMAID.PaintingLayer.BRUSH_CIRCLE},
            {title: 'Square', value: CATMAID.PaintingLayer.BRUSH_SQUARE},
          ], "Brush shape. Choosing one turns the fill brush off.",
          currentBrush.shape, event => this.setBrushType(event.target.value)));

        let sizeField = CATMAID.DOM.createNumericField('paint-brush-size', 'Size',
            'Brush diameter in voxels of the shown scale level ([ and ] change it by 10)',
            currentBrush.size, undefined, event => this.setBrushSize(Number(event.target.value)),
            4, undefined, false, 1, 1, PaintingTool.MAX_BRUSH_SIZE);
        p.appendChild(sizeField);

        CATMAID.DOM.appendCheckbox(p, 'Overwrite',
            'If unchecked, only unlabeled (background) voxels are painted (I toggles it)',
            controller.getOverwrite(), event => controller.setOverwrite(event.target.checked));
      }

      buttonContainer.insertAdjacentElement('afterend', container);

      this.updateInteractionModeSelection();
    };

    var updateBrushSizeField = function(size) {
      let field = document.getElementById('paint-brush-size');
      if (field) field.value = size;
    };

    /**
     * install this tool in a stack viewer.
     * register all GUI control elements and event handlers
     */
    this.register = function( parentStackViewer ) {
      this.setupSubTools();

      // General UI updates
      var button = document.getElementById("edit_button_paint");
      if (button) button.className = "button_active";

      var toolbar = document.getElementById( "toolbar_nav" );
      if (toolbar) {
        toolbar.style.display = "";
      }

      // The controller registers the navigator with the mouse catcher to use.
      return controller.attach(parentStackViewer);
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
      controller.destroy();

      this.prototype.destroy( "edit_button_paint" );
      $( "#paintingbuttons" ).remove();
      $( "#paintingbuttons_extra" ).remove();

      controller.off(CATMAID.PaintingController.EVENT_INTERACTION_MODE_CHANGED,
          this.updateInteractionModeSelection, this);
      controller.off(CATMAID.PaintingController.EVENT_CHANGED,
          this.refreshToolbar, this);
      controller.off(CATMAID.PaintingController.EVENT_BRUSH_SIZE_CHANGED,
          updateBrushSizeField, this);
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
      let currentMode = controller.getInteractionMode();
      // Paint, erase and fill are exclusive: fill paints with the fill brush.
      let filling = currentMode === PaintingTool.MODES.PAINT && this.isFilling();
      for (let mode in buttons) {
        let button = document.getElementById(buttons[mode]);
        if (button) {
          let active = Number(mode) === currentMode && !filling;
          button.className = active ? 'button_active' : 'button';
        }
      }
      let fillButton = document.getElementById('paint_button_fill');
      if (fillButton) {
        fillButton.className = filling ? 'button_active' : 'button';
      }
      // Interpolation can be combined with all modes.
      let interpolateButton = document.getElementById('paint_button_interpolate');
      if (interpolateButton) {
        interpolateButton.className = this.isInterpolating() ? 'button_active' : 'button';
      }
    };

    // Update the UI if the controller changes
    controller.on(CATMAID.PaintingController.EVENT_INTERACTION_MODE_CHANGED,
        this.updateInteractionModeSelection, this);
    controller.on(CATMAID.PaintingController.EVENT_CHANGED,
        this.refreshToolbar, this);
    controller.on(CATMAID.PaintingController.EVENT_BRUSH_SIZE_CHANGED,
        updateBrushSizeField, this);
  }

  PaintingTool.MODES = CATMAID.PaintingController.MODES;
  PaintingTool.MAX_BRUSH_SIZE = CATMAID.PaintingController.MAX_BRUSH_SIZE;
  PaintingTool.clampBrushSize = CATMAID.PaintingController.clampBrushSize;
  PaintingTool.isValidDefaultLabel = CATMAID.PaintingController.isValidDefaultLabel;
  PaintingTool.Settings = CATMAID.PaintingController.Settings;

  CATMAID.PaintingTool = PaintingTool;

})(CATMAID);
