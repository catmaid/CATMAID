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
   * List the painting layers (writable stacks) of the current user and the
   * ones other users shared with them. They can be shown in stack viewers of
   * their reference stack. Owners can share, rename and delete them, and open
   * them in the painting tool.
   */
  var PaintingLayersWidget = function() {
    this.widgetID = this.registerInstance();
    this.writableStacks = [];
    this.stackTitles = new Map();
    this.showShared = true;

    CATMAID.WritableStack.on(CATMAID.WritableStack.EVENT_WRITABLE_STACK_ADDED,
        this.refresh, this);
    CATMAID.WritableStack.on(CATMAID.WritableStack.EVENT_WRITABLE_STACK_CHANGED,
        this.refresh, this);
    CATMAID.WritableStack.on(CATMAID.WritableStack.EVENT_WRITABLE_STACK_DELETED,
        this.refresh, this);
  };

  PaintingLayersWidget.prototype = {};
  $.extend(PaintingLayersWidget.prototype, new InstanceRegistry());

  PaintingLayersWidget.prototype.getName = function() {
    return "Painting layers " + this.widgetID;
  };

  PaintingLayersWidget.prototype.destroy = function() {
    CATMAID.WritableStack.off(CATMAID.WritableStack.EVENT_WRITABLE_STACK_ADDED,
        this.refresh, this);
    CATMAID.WritableStack.off(CATMAID.WritableStack.EVENT_WRITABLE_STACK_CHANGED,
        this.refresh, this);
    CATMAID.WritableStack.off(CATMAID.WritableStack.EVENT_WRITABLE_STACK_DELETED,
        this.refresh, this);
    this.unregisterInstance();
  };

  PaintingLayersWidget.prototype.getWidgetConfiguration = function() {
    return {
      helpPath: 'painting-layers.html',
      createControls: function(controls) {
        CATMAID.DOM.appendButton(controls, 'Refresh',
            'Reload the list of painting layers', () => this.refresh());
        CATMAID.DOM.appendCheckbox(controls, 'Show shared layers',
            'Also list the painting layers other users shared with you',
            this.showShared, e => {
              this.showShared = e.target.checked;
              this.redraw();
            });
        CATMAID.DOM.appendButton(controls, 'New painting layer',
            'Create a new painting layer for the stack of the active stack viewer', () => {
              let tool = project.getTool();
              let paint = tool instanceof CATMAID.TracingTool ?
                  tool.enablePainting().then(() => tool.getPaintingController()) :
                  this.getPaintingTool();
              paint.then(p => p.addWritableStack()).catch(CATMAID.handleError);
            });
      },
      createContent: function(content) {
        this.content = content;
        let table = document.createElement('table');
        table.classList.add('painting-layers');
        table.style.width = '100%';
        content.appendChild(table);
        let self = this;

        this.datatable = $(table).DataTable({
          dom: 'lfrtip',
          paging: true,
          lengthMenu: [CATMAID.pageLengthOptions, CATMAID.pageLengthLabels],
          autoWidth: false,
          order: [[0, 'asc']],
          data: [],
          columns: [{
            title: 'Name',
            data: 'name',
            render: (data, type) => type === 'display' ? escapeHTML(data) : data,
          }, {
            title: 'Owner',
            data: 'owner',
            render: (data, type, row) => row.is_owner ? 'You' : escapeHTML(data),
          }, {
            title: 'Stack',
            data: 'stack_id',
            render: (data, type) => {
              let title = this.stackTitles.get(data) || `Stack ${data}`;
              return type === 'display' ? escapeHTML(title) : title;
            },
          }, {
            title: 'Type',
            data: 'metadata',
            orderable: false,
            render: (data, type, row) => {
              let volumeType = CATMAID.WritableStack.volumeType(row);
              let text = `${volumeType === 'label' ? 'Label' : 'Raw'}, ${data.dtype || ''}`;
              if (CATMAID.WritableStack.isBusy(row)) {
                text += ' (rasterizing volumes…)';
              }
              // Label volumes use the labels of the label space of their stack.
              let labels = volumeType === 'raw' ? (data.labels || []) : [];
              if (type !== 'display') return `${text} ${labels.map(l => l.name).join(' ')}`;
              let swatches = labels.slice(0, 8).map(l =>
                  `<span class="painting-label-swatch" style="background-color: ${escapeHTML(l.color)}" ` +
                  `title="${escapeHTML(l.name)} (${escapeHTML(l.value)})"></span>`);
              let more = labels.length > 8 ? ` +${labels.length - 8}` : '';
              return `${escapeHTML(text)} ${swatches.join('')}${more}`;
            },
          }, {
            title: 'Last change',
            data: 'metadata.last_update_time',
            defaultContent: '',
            render: (data, type) => {
              if (!data) return '';
              let date = new Date(data);
              return type === 'display' ? date.toLocaleString() : date.getTime();
            },
          }, {
            title: 'Shared with',
            data: 'shared_with',
            defaultContent: '',
            orderable: false,
            render: (data, type, row) => {
              if (!row.is_owner) return '';
              let users = CATMAID.User.all();
              let names = (data || []).map(id => users[id] ? users[id].login : `User ${id}`);
              let text = names.length ? names.join(', ') : '(nobody)';
              return type === 'display' ? escapeHTML(text) : text;
            },
          }, {
            title: 'Actions',
            data: null,
            orderable: false,
            render: (data, type, row) => {
              if (type !== 'display') return '';
              let shown = this.isShown(row);
              let actions = [
                `<a href="#" data-action="toggle" title="Show or hide in the stack viewers of its stack">${shown ? 'Hide' : 'Show'}</a>`,
                '<a href="#" data-action="reload" title="Reload to see the latest changes">Reload</a>',
              ];
              let location = row.metadata && row.metadata.last_location;
              if (location) {
                actions.push(`<a href="#" data-action="last-location" title="Go to where this ` +
                    `layer was last painted (${location.x}, ${location.y}, ${location.z})">Last location</a>`);
              }
              actions.push('<a href="#" data-action="export" title="Download the N5 data of this ' +
                  'painting layer as zip file">Export N5</a>');
              if (row.is_owner) {
                actions.push('<a href="#" data-action="paint" title="Paint into this layer, in the tracing tool or with the painting tool">Paint</a>');
                actions.push('<a href="#" data-action="share" title="Share with other users, who can display it">Share</a>');
                actions.push('<a href="#" data-action="rename">Rename</a>');
                actions.push('<a href="#" data-action="delete">Delete</a>');
              }
              return actions.join(' | ');
            },
          }],
          language: {
            emptyTable: 'No painting layers found. Create one with the painting tool.',
          },
          createdRow: row => {
            row.title = 'Double click to go to the closest painted location';
          },
        });

        $(table).on('click', 'a[data-action]', function(event) {
          event.preventDefault();
          let row = self.datatable.row($(this).closest('tr')).data();
          if (!row) return;
          self.handleAction(this.dataset.action, row);
        });

        $(table).on('dblclick', 'tbody tr', function(event) {
          // Double clicks on actions are handled as two clicks.
          if ($(event.target).closest('a[data-action]').length > 0) return;
          let row = self.datatable.row(this).data();
          if (!row) return;
          self.handleAction('goto', row);
        });
      },
      init: function() {
        this.refresh();
      },
    };
  };

  /**
   * Get the painting tool, activating it if needed.
   */
  PaintingLayersWidget.prototype.getPaintingTool = function() {
    let tool = project.getTool();
    if (tool instanceof CATMAID.PaintingTool) {
      return Promise.resolve(tool);
    }
    if (!CATMAID.userprofile.show_painting_tool) {
      return Promise.reject(new CATMAID.Warning('The painting tool is disabled in your ' +
          'user profile, please ask an administrator to enable it'));
    }
    tool = new CATMAID.PaintingTool();
    project.setTool(tool);
    return Promise.resolve(tool);
  };

  /**
   * Paint into a writable stack: the tracing tool paints in place, other
   * tools are replaced by the painting tool.
   */
  PaintingLayersWidget.prototype.paint = function(writableStackId) {
    let tool = project.getTool();
    if (tool instanceof CATMAID.TracingTool) {
      return tool.enablePainting(writableStackId);
    }
    return this.getPaintingTool()
      .then(tool => tool.activateWritableStack(writableStackId));
  };

  /**
   * All open stack viewers that can show a writable stack.
   */
  PaintingLayersWidget.prototype.getStackViewers = function(writableStack) {
    return project.getStackViewers().filter(sv => sv.primaryStack.id === writableStack.stack_id);
  };

  PaintingLayersWidget.prototype.isShown = function(writableStack) {
    return this.getStackViewers(writableStack).some(sv =>
        CATMAID.PaintingDataLayer.get(sv, writableStack.id));
  };

  PaintingLayersWidget.prototype.handleAction = function(action, writableStack) {
    let stackViewers = this.getStackViewers(writableStack);
    let needsStackViewer = () => {
      if (stackViewers.length === 0) {
        let title = this.stackTitles.get(writableStack.stack_id) || writableStack.stack_id;
        throw new CATMAID.Warning(`Please open the stack "${title}" first`);
      }
    };
    try {
      switch (action) {
        case 'toggle': {
          needsStackViewer();
          let shown = this.isShown(writableStack);
          for (let sv of stackViewers) {
            if (shown) {
              CATMAID.PaintingDataLayer.hide(sv, writableStack.id);
            } else {
              CATMAID.PaintingDataLayer.show(sv, writableStack);
            }
          }
          this.redraw();
          break;
        }
        case 'reload':
          CATMAID.PaintingDataLayer.reload(writableStack);
          CATMAID.msg('Reloaded', `Reloaded painting layer "${writableStack.name}"`);
          break;
        case 'goto': {
          needsStackViewer();
          let stackViewer = stackViewers.includes(project.focusedStackViewer) ?
              project.focusedStackViewer : stackViewers[0];
          if (stackViewer !== project.focusedStackViewer) {
            stackViewer.getWindow().focus();
          }
          this.goToNearestLabel(writableStack, stackViewer)
            .catch(CATMAID.handleError);
          break;
        }
        case 'last-location': {
          needsStackViewer();
          let stackViewer = stackViewers.includes(project.focusedStackViewer) ?
              project.focusedStackViewer : stackViewers[0];
          if (stackViewer !== project.focusedStackViewer) {
            stackViewer.getWindow().focus();
          }
          this.goToLastLocation(writableStack, stackViewer)
            .catch(CATMAID.handleError);
          break;
        }
        case 'paint':
          needsStackViewer();
          if (project.focusedStackViewer && !stackViewers.includes(project.focusedStackViewer)) {
            stackViewers[0].getWindow().focus();
          }
          this.paint(writableStack.id)
            .catch(CATMAID.handleError);
          break;
        case 'export':
          this.export(writableStack)
            .catch(CATMAID.handleError);
          break;
        case 'share':
          this.share(writableStack);
          break;
        case 'rename':
          this.rename(writableStack);
          break;
        case 'delete':
          this.delete(writableStack);
          break;
      }
    } catch (error) {
      CATMAID.handleError(error);
    }
  };

  /**
   * Move the stack viewer to the painted voxel of a writable stack that is
   * closest to its current location. The writable stack is shown if it isn't
   * yet.
   */
  PaintingLayersWidget.prototype.goToNearestLabel = function(writableStack, stackViewer) {
    if (!CATMAID.PaintingDataLayer.get(stackViewer, writableStack.id)) {
      CATMAID.PaintingDataLayer.show(stackViewer, writableStack);
      this.redraw();
    }
    return CATMAID.PaintingController.goToNearestLabel(writableStack, stackViewer);
  };

  /**
   * Move the stack viewer to where a writable stack was last painted, with the
   * zoom level of that time. The writable stack is shown if it isn't yet.
   */
  PaintingLayersWidget.prototype.goToLastLocation = function(writableStack, stackViewer) {
    if (!CATMAID.PaintingDataLayer.get(stackViewer, writableStack.id)) {
      CATMAID.PaintingDataLayer.show(stackViewer, writableStack);
      this.redraw();
    }
    // The list can be older than the last save.
    return CATMAID.WritableStack.get(project.id, writableStack.id)
      .then(current => {
        let location = current.metadata.last_location;
        if (!location) {
          CATMAID.warn(`Painting layer "${current.name}" has no last painting location yet`);
          return;
        }
        // The location is in the orientation of the data.
        let [x, y, z] = CATMAID.PaintingLayer.dataToView(stackViewer.primaryStack,
            [location.x, location.y, location.z]);
        return stackViewer.moveToPixel(z, y, x, location.s)
          .then(() => CATMAID.status(`Painting layer "${current.name}": last painted at ` +
              `${location.x}, ${location.y}, ${location.z}`));
      });
  };

  /**
   * Download the N5 data of a writable stack as zip file. The server streams
   * it, the browser saves it to disk. Unsaved changes of the layer that is
   * painted into are saved first.
   */
  PaintingLayersWidget.prototype.export = function(writableStack) {
    let tool = project.getTool();
    let controller = tool && tool.getPaintingController ? tool.getPaintingController() : null;
    let editor = controller ? controller.getEditor() : null;
    let saved = editor && editor.writableStack.id === writableStack.id &&
        editor.hasUnsavedChanges() ? editor.sync() : Promise.resolve();
    return saved.then(() => {
      let link = document.createElement('a');
      link.href = CATMAID.WritableStack.exportURL(project.id, writableStack.id);
      link.download = '';
      document.body.appendChild(link);
      link.click();
      link.remove();
      CATMAID.msg('Export', `Downloading painting layer "${writableStack.name}"`);
    });
  };

  /**
   * Choose the users a writable stack is shared with.
   */
  PaintingLayersWidget.prototype.share = function(writableStack) {
    let dialog = new CATMAID.OptionsDialog(`Share "${writableStack.name}"`);
    dialog.appendMessage('Users you share this painting layer with can display it, ' +
        'but not change it.');
    let filter = dialog.appendField('Filter users', 'painting-layer-share-filter', '');
    let list = document.createElement('div');
    list.classList.add('painting-layer-share-users');
    list.style.maxHeight = '20em';
    list.style.overflowY = 'auto';
    dialog.appendChild(list);

    let selected = new Set(writableStack.shared_with || []);
    let users = CATMAID.User.list('objects')
        .filter(u => u && u.id !== CATMAID.session.userid && !u.isAanonymous);
    let checkboxes = users.map(u => {
      let label = CATMAID.DOM.appendCheckbox(list, `${u.login} (${u.fullName})`,
          undefined, selected.has(u.id), e => {
            if (e.target.checked) selected.add(u.id);
            else selected.delete(u.id);
          });
      label.style.display = 'block';
      return [u, label];
    });
    filter.oninput = () => {
      let text = filter.value.toLowerCase();
      for (let [u, label] of checkboxes) {
        let matches = !text || u.login.toLowerCase().includes(text) ||
            (u.fullName || '').toLowerCase().includes(text);
        label.style.display = matches ? 'block' : 'none';
      }
    };

    dialog.onOK = () => {
      CATMAID.WritableStack.share(project.id, writableStack.id, Array.from(selected))
        .then(() => CATMAID.msg('Success', `Updated sharing of "${writableStack.name}"`))
        .catch(CATMAID.handleError);
    };
    dialog.show(400, 'auto');
  };

  PaintingLayersWidget.prototype.rename = function(writableStack) {
    let dialog = new CATMAID.OptionsDialog('Rename painting layer');
    let name = dialog.appendField('Name', 'painting-layer-name', writableStack.name, true);
    dialog.onOK = () => {
      CATMAID.WritableStack.update(project.id, writableStack.id, {name: name.value})
        .catch(CATMAID.handleError);
    };
    dialog.show(350, 'auto');
  };

  PaintingLayersWidget.prototype.delete = function(writableStack) {
    let dialog = new CATMAID.OptionsDialog('Delete painting layer');
    dialog.appendMessage(`Do you really want to delete the painting layer ` +
        `"${writableStack.name}" and all its painted data? This can't be undone.`);
    dialog.onOK = () => {
      for (let sv of this.getStackViewers(writableStack)) {
        CATMAID.PaintingDataLayer.hide(sv, writableStack.id);
      }
      CATMAID.WritableStack.delete(project.id, writableStack.id)
        .then(() => CATMAID.msg('Success', `Deleted painting layer "${writableStack.name}"`))
        .catch(CATMAID.handleError);
    };
    dialog.show(350, 'auto');
  };

  PaintingLayersWidget.prototype.refresh = function() {
    return Promise.all([
        CATMAID.WritableStack.list(project.id),
        CATMAID.Stack.list(project.id, true),
      ])
      .then(([writableStacks, stacks]) => {
        this.writableStacks = writableStacks;
        this.stackTitles = new Map(stacks.map(s => [s.id, s.title]));
        this.redraw();
      })
      .catch(CATMAID.handleError);
  };

  PaintingLayersWidget.prototype.redraw = function() {
    if (!this.datatable) return;
    let rows = this.showShared ? this.writableStacks :
        this.writableStacks.filter(ws => ws.is_owner);
    this.datatable.clear();
    this.datatable.rows.add(rows);
    this.datatable.draw();
  };

  CATMAID.PaintingLayersWidget = PaintingLayersWidget;

  CATMAID.registerWidget({
    name: "Painting layers",
    description: "List, show and share painting layers (writable stacks)",
    key: 'painting-layers',
    creator: PaintingLayersWidget,
  });

})(CATMAID);
