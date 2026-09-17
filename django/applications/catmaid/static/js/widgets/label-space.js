(function(CATMAID) {

  "use strict";

  function escapeHTML(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Show the labels of the label space of the stack of the focused stack
   * viewer. Label painting layers of this stack paint these labels. Labels can
   * be added, renamed, removed and selected for painting.
   */
  var LabelSpaceWidget = function() {
    this.widgetID = this.registerInstance();
    this.stackId = null;
    this.stackTitle = '';
    this.labelSpace = null;
    this.onlyOwn = false;

    project.on(CATMAID.Project.EVENT_STACKVIEW_FOCUS_CHANGED, this.onFocusChanged, this);
    CATMAID.LabelSpace.on(CATMAID.LabelSpace.EVENT_LABEL_SPACE_LOADED, this.onLabelSpaceLoaded, this);
    CATMAID.LabelSpace.on(CATMAID.LabelSpace.EVENT_LABEL_ADDED, this.onLabelAdded, this);
    CATMAID.LabelSpace.on(CATMAID.LabelSpace.EVENT_LABEL_CHANGED, this.onLabelChanged, this);
    CATMAID.LabelSpace.on(CATMAID.LabelSpace.EVENT_LABEL_DELETED, this.onLabelDeleted, this);
  };

  LabelSpaceWidget.prototype = {};
  $.extend(LabelSpaceWidget.prototype, new InstanceRegistry());

  LabelSpaceWidget.prototype.getName = function() {
    return "Label space " + this.widgetID;
  };

  LabelSpaceWidget.prototype.destroy = function() {
    project.off(CATMAID.Project.EVENT_STACKVIEW_FOCUS_CHANGED, this.onFocusChanged, this);
    CATMAID.LabelSpace.off(CATMAID.LabelSpace.EVENT_LABEL_SPACE_LOADED, this.onLabelSpaceLoaded, this);
    CATMAID.LabelSpace.off(CATMAID.LabelSpace.EVENT_LABEL_ADDED, this.onLabelAdded, this);
    CATMAID.LabelSpace.off(CATMAID.LabelSpace.EVENT_LABEL_CHANGED, this.onLabelChanged, this);
    CATMAID.LabelSpace.off(CATMAID.LabelSpace.EVENT_LABEL_DELETED, this.onLabelDeleted, this);
    this.unregisterInstance();
  };

  LabelSpaceWidget.prototype.getWidgetConfiguration = function() {
    return {
      helpPath: 'label-space.html',
      createControls: function(controls) {
        CATMAID.DOM.appendButton(controls, 'Refresh',
            'Reload the labels of the label space', () => this.refresh());
        CATMAID.DOM.appendButton(controls, 'Add label',
            'Create a new label in the label space of the stack', () => this.addLabel());
        CATMAID.DOM.appendCheckbox(controls, 'Only my labels',
            'Only list the labels you created', this.onlyOwn, e => {
              this.onlyOwn = e.target.checked;
              this.redraw();
            });
        this.info = document.createElement('span');
        this.info.classList.add('label-space-info');
        this.info.style.marginLeft = '1em';
        controls.appendChild(this.info);
      },
      createContent: function(content) {
        this.content = content;
        let table = document.createElement('table');
        table.classList.add('label-space');
        table.style.width = '100%';
        content.appendChild(table);
        let self = this;

        this.datatable = $(table).DataTable({
          dom: 'lfrtip',
          paging: true,
          lengthMenu: [CATMAID.pageLengthOptions, CATMAID.pageLengthLabels],
          autoWidth: false,
          order: [[0, 'desc']],
          data: [],
          columns: [{
            title: 'Label',
            data: 'id',
            render: (data, type) => {
              if (type !== 'display') return data;
              let color = CATMAID.WritableStack.hashColor(data);
              return `<span class="painting-label-swatch" style="background-color: ${color}"></span>${data}`;
            },
          }, {
            title: 'Name',
            data: 'name',
            render: (data, type) => type === 'display' ? escapeHTML(data) : data,
          }, {
            title: 'Created by',
            data: 'user_id',
            render: (data, type) => {
              let user = CATMAID.User.all()[data];
              let name = user ? user.login : `User ${data}`;
              return type === 'display' ? escapeHTML(name) : name;
            },
          }, {
            title: 'Created',
            data: 'creation_time',
            render: (data, type) => {
              let date = new Date(data);
              return type === 'display' ? date.toLocaleString() : date.getTime();
            },
          }, {
            title: 'Actions',
            data: null,
            orderable: false,
            render: (data, type, row) => {
              if (type !== 'display') return '';
              return [
                '<a href="#" data-action="paint" title="Paint with this label">Paint</a>',
                '<a href="#" data-action="rename">Rename</a>',
                '<a href="#" data-action="remove" title="Remove from the label space, painted voxels keep the value">Remove</a>',
              ].join(' | ');
            },
          }],
          language: {
            emptyTable: 'No labels. Painting into a label painting layer of this ' +
                'stack without active label creates one.',
          },
          createdRow: row => {
            row.title = 'Double click to paint with this label';
          },
        });

        $(table).on('click', 'a[data-action]', function(event) {
          event.preventDefault();
          let row = self.datatable.row($(this).closest('tr')).data();
          if (!row) return;
          self.handleAction(this.dataset.action, row);
        });

        $(table).on('dblclick', 'tbody tr', function(event) {
          if ($(event.target).closest('a[data-action]').length > 0) return;
          let row = self.datatable.row(this).data();
          if (!row) return;
          self.handleAction('paint', row);
        });
      },
      init: function() {
        this.onFocusChanged(project.focusedStackViewer);
      },
    };
  };

  LabelSpaceWidget.prototype.onFocusChanged = function(stackViewer) {
    let stack = stackViewer ? stackViewer.primaryStack : null;
    let stackId = stack ? stack.id : null;
    if (stackId === this.stackId && this.labelSpace) return;
    this.stackId = stackId;
    this.stackTitle = stack ? stack.title : '';
    this.labelSpace = null;
    this.refresh();
  };

  LabelSpaceWidget.prototype.refresh = function() {
    if (this.stackId === null) {
      this.redraw();
      return Promise.resolve();
    }
    let stackId = this.stackId;
    return CATMAID.LabelSpace.get(project.id, stackId)
      .then(labelSpace => {
        if (stackId !== this.stackId) return;
        this.labelSpace = labelSpace;
        this.redraw();
      })
      .catch(CATMAID.handleError);
  };

  LabelSpaceWidget.prototype.onLabelSpaceLoaded = function(labelSpace) {
    if (labelSpace.stack_id !== this.stackId) return;
    this.labelSpace = labelSpace;
    this.redraw();
  };

  LabelSpaceWidget.prototype.onLabelAdded = function(label, stackId) {
    if (!this.labelSpace) return;
    let isCurrent = this.labelSpace.id === null ? stackId === this.stackId :
        this.labelSpace.id === label.label_space_id;
    if (!isCurrent) return;
    this.labelSpace.id = label.label_space_id;
    if (!this.labelSpace.labels.some(l => l.id === label.id)) {
      this.labelSpace.labels.push(label);
    }
    this.redraw();
  };

  LabelSpaceWidget.prototype.onLabelChanged = function(label) {
    if (!this.labelSpace || this.labelSpace.id !== label.label_space_id) return;
    this.labelSpace.labels = this.labelSpace.labels.map(l => l.id === label.id ? label : l);
    this.redraw();
  };

  LabelSpaceWidget.prototype.onLabelDeleted = function(labelId, labelSpaceId) {
    if (!this.labelSpace || this.labelSpace.id !== labelSpaceId) return;
    this.labelSpace.labels = this.labelSpace.labels.filter(l => l.id !== labelId);
    this.redraw();
  };

  LabelSpaceWidget.prototype.redraw = function() {
    if (this.info) {
      let text;
      if (this.stackId === null) {
        text = 'Open a stack to see its label space';
      } else if (!this.labelSpace) {
        text = `Stack "${this.stackTitle}": loading…`;
      } else if (this.labelSpace.id === null) {
        text = `Stack "${this.stackTitle}" has no label space yet, it is created ` +
            'with its first label';
      } else {
        text = `${this.labelSpace.name} (${this.labelSpace.labels.length} labels)`;
      }
      this.info.textContent = text;
    }
    if (!this.datatable) return;
    let labels = this.labelSpace ? this.labelSpace.labels : [];
    if (this.onlyOwn) {
      labels = labels.filter(l => l.user_id === CATMAID.session.userid);
    }
    this.datatable.clear();
    this.datatable.rows.add(labels);
    this.datatable.draw(false);
  };

  /**
   * The painting controller of the active tool, if it paints into a label
   * painting layer of the stack of this widget.
   */
  LabelSpaceWidget.prototype.getPaintingController = function() {
    let tool = project.getTool();
    let controller = tool && CATMAID.tools.isFn(tool.getPaintingController) ?
        tool.getPaintingController() : null;
    if (!controller || !controller.getStackViewer() ||
        controller.getStackViewer().primaryStack.id !== this.stackId) {
      return null;
    }
    let ws = controller.getActiveWritableStack();
    return ws && CATMAID.WritableStack.isLabelVolume(ws) ? controller : null;
  };

  LabelSpaceWidget.prototype.handleAction = function(action, label) {
    switch (action) {
      case 'paint': {
        let controller = this.getPaintingController();
        if (!controller) {
          CATMAID.warn('Please start painting into a label painting layer of ' +
              `stack "${this.stackTitle}" first`);
          return;
        }
        controller.setActiveLabel(String(label.id));
        if (controller.getInteractionMode() !== CATMAID.PaintingController.MODES.PAINT) {
          controller.setInteractionMode(CATMAID.PaintingController.MODES.PAINT);
        }
        CATMAID.status(`Active label: ${CATMAID.LabelSpace.labelTitle(label)}`);
        break;
      }
      case 'rename':
        this.rename(label);
        break;
      case 'remove':
        this.remove(label);
        break;
    }
  };

  LabelSpaceWidget.prototype.addLabel = function() {
    if (this.stackId === null) {
      CATMAID.warn('Please open a stack first');
      return;
    }
    let stackId = this.stackId;
    let dialog = new CATMAID.OptionsDialog('Add label');
    dialog.appendMessage(`Create a new label in the label space of stack "${this.stackTitle}". ` +
        'Its ID is the value painted into label painting layers.');
    let name = dialog.appendField('Name (optional)', 'label-space-new-label-name', '', true);
    dialog.onOK = () => {
      CATMAID.LabelSpace.createLabel(project.id, stackId, {name: name.value.trim()})
        .then(label => CATMAID.msg('Success', `Created label ${CATMAID.LabelSpace.labelTitle(label)}`))
        .catch(CATMAID.handleError);
    };
    dialog.show(400, 'auto');
  };

  LabelSpaceWidget.prototype.rename = function(label) {
    let dialog = new CATMAID.OptionsDialog(`Rename label ${label.id}`);
    dialog.appendMessage('Labels without name are shown with their ID.');
    let name = dialog.appendField('Name', 'label-space-label-name', label.name, true);
    dialog.onOK = () => {
      CATMAID.LabelSpace.renameLabel(project.id, label.id, name.value.trim())
        .catch(CATMAID.handleError);
    };
    dialog.show(350, 'auto');
  };

  LabelSpaceWidget.prototype.remove = function(label) {
    let dialog = new CATMAID.OptionsDialog('Remove label');
    dialog.appendMessage(`Remove label ${CATMAID.LabelSpace.labelTitle(label)} from ` +
        'the label space? Voxels painted with it keep their value, but the ' +
        'value isn\'t listed anymore and isn\'t used for new labels.');
    dialog.onOK = () => {
      CATMAID.LabelSpace.deleteLabel(project.id, label.id)
        .then(() => CATMAID.msg('Success', `Removed label ${label.id}`))
        .catch(CATMAID.handleError);
    };
    dialog.show(400, 'auto');
  };

  CATMAID.LabelSpaceWidget = LabelSpaceWidget;

  CATMAID.registerWidget({
    name: "Label space",
    description: "List, add and remove the labels label painting layers of a stack paint",
    key: 'label-space',
    creator: LabelSpaceWidget,
  });

})(CATMAID);
