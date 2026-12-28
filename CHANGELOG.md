## Under development

### Notes

- A database migration adds an index for unread messages, which keeps message
  checks of clients without WebSockets connection cheap.

- Clients keep their WebSockets connection alive with a ping every 25 seconds,
  which is below Nginx's default `proxy_read_timeout` (60s). Proxies with a
  shorter idle timeout for the `/channels/` location need a longer one.

- Painting layers don't need the optional pyn5 dependency anymore. It is only
  needed to export cropped image data as N5.

### Features and enhancements

- WebSockets: lost connections are re-opened with growing, randomized delays
  (to about 5 minutes) for as long as the page is open, and right away when a
  hidden browser tab becomes visible again. Asking the server every minute
  for new messages (long polling) is only a fallback while there is no
  connection. Its interval is randomized and grows after failed requests,
  hidden browser tabs don't ask, and clients without login use neither, so
  that many clients don't put load on the server.

- Painting tool: copy-match (`Y`) copies the label under the cursor from a
  nearby section, preferably the one painted last, into the current section
  and fits it to the image there. It learns the intensity of the label from
  the image of the section it was copied from: the shape shrinks to the voxels
  that match it and grows into matching voxels nearby, up to boundaries like
  membranes. The result is shown until `Enter` paints it (with its label, which
  becomes the active label) or `Esc` cancels it. The mouse wheel changes the
  intensity tolerance, `Shift` + mouse wheel how far the shape can grow. `Y`
  again copies from the next section with a label at this location. Without a
  label right under the cursor, the closest one within 10 screen pixels is
  copied. If nothing matches the image, the copy is shown unchanged. Voxels of
  the label next to the shape that don't match anymore are erased. The image
  is read from the first visible image layer of the stack (tiles or image
  blocks), and copy-match works in orthogonal views as well. It is also
  available while painting in the Tracing Tool.

- Painting tool: a new interpolation mode (`C` or its button in the tool bar)
  fills the sections between the last two sections painted with the active
  label, based on distance transforms like in TrakEM2. While it is on, each
  stroke updates the result. Only unlabeled voxels are filled. A faint overlay
  shows the area that is interpolated to, which can be disabled in the painting
  tool section of the Settings widget. The mode is also available while painting
  in the Tracing Tool.

- Painting tool: saving is faster, especially with big blocks (e.g.
  128x128x128 voxels). Only the region of a block that contains the changed
  voxels is sent, and the back-end reads and compresses the changed blocks of
  all scale levels in parallel (new setting `WRITABLE_STACK_BLOCK_THREADS`, 4
  by default). With Celery, coarser scale levels are updated in the background
  after a save. This can be disabled with the new setting
  `WRITABLE_STACK_BACKGROUND_SCALE_LEVELS`. Blocks of other scale levels aren't
  loaded again after a save anymore, if the browser already has the same data.

- The memory used to cache image blocks (N5, Neuroglancer Precomputed, painting
  layers) can be changed in the Settings widget ("Image block cache size (MB)",
  default 512). It applies to each source and replaces the fixed limit of 256
  blocks. The blocks of the current view are always kept.

- 3D Viewer: large scenes are faster and need less memory. Skeleton nodes,
  node radii and connector links are stored in typed arrays instead of an
  object per node or link, and all radii of a skeleton are drawn with at most
  two draw calls. While dragging or zooming, the view is rendered at most once
  per frame and without native resolution on HiDPI displays. The native
  resolution is used again right afterwards.

- 3D Viewer: antialiasing and the logarithmic depth buffer of the perspective
  camera can now be disabled in the "View settings" tab, which can speed up
  rendering. Without logarithmic depth buffer, close surfaces might flicker and
  objects very close to the camera are cut off. Both are enabled by default.

- 3D Viewer: some details of node radii changed. Transparent radius volumes of
  the same skeleton don't hide each other anymore, cylinders follow smoothed
  skeletons, and the radii of root and soma nodes stay visible if radii are
  hidden. The skeleton CSV export includes radii also if they are hidden.

### Bug fixes

- Image blocks (N5, Neuroglancer Precomputed, painting layers): after a short
  pause, changing the section could take up to three seconds to show in views of
  many small blocks (e.g. 64x64x64 voxels), because prefetched blocks replaced
  the shown ones in the cache. Shown blocks now stay cached and only as many
  blocks are prefetched as there is room for.

- Painting tool: blocks that were changed by a save while they were loading
  stayed outdated in the browser. Painting on them could cause a conflict, which
  reset the new changes.

- Painting tool: painting in orthogonal views (XZ, ZY) changed the wrong
  voxels, because view coordinates were used as data coordinates. The closest
  painted location and the last painting location of painting layers are now
  found and shown correctly in orthogonal views, too.

- WebSockets: idle connections were closed after 60 seconds behind Nginx with
  default settings, and after three failed attempts to re-open them, clients
  used long polling for the rest of the session.

- Messages from treenode exports and NRRD exports are now announced to the
  recipient's open clients over WebSockets. Before, these clients showed them
  only after a reload.

- Starting the back-end doesn't show Django's warning about database access
  during app initialization anymore. Whether there is a superuser and a valid
  `SYSTEM_USER_ID` is now tested as part of Django's system checks, e.g. by
  `manage.py runserver` and `manage.py check`.

- 3D Viewer: volumetric lines are now also drawn if both smoothing and
  resampling are enabled. In this case, skeletons are only smoothed.

- 3D Viewer: the visibility of mitochondrion links is now independent of
  desmosome links and is restored after catalog exports and animations. Gap
  junction links are now hidden together with their skeleton and respect the
  connector filter.

- 3D Viewer: connector lines could have the wrong color if a node had more than
  one connector link, and the SVG export could fail in this case. Connector
  spheres can now also be selected if a connector filter is used.

- Selection Table: the checkbox to show or hide a skeleton now also changes its
  desmosome and mitochondrion links. This checkbox and the one for all skeletons
  don't turn on text labels anymore.



## 2026.12.18

Contributors: Tom Kazimiers, Samia Mohinta, Greg Wilson

### Notes

- The minimum supported Python Version is now 3.11. Additionally, version 3.12
  is supported. Python 3.10 isn't supported anymore, because it reached its end
  of life and current versions of dependencies like Pillow require Python 3.11.

- The PostgreSQL driver psycopg2 has been replaced by psycopg 3. Make sure to
  update the Python environment (`pip install -r django/requirements.txt`). The
  `psycopg2`, `psycopg2-binary` and `psycopg2cffi` packages aren't needed
  anymore and can be uninstalled. The database `ENGINE` setting
  (`custom_postgresql_psycopg2`) doesn't need to be changed.

- A database migration makes WebGL stack layers the default again for users
  who never changed this setting: a setting copied from user profiles in 2015,
  when WebGL layers weren't the default yet, had turned them off for most
  users. Image block stacks (N5, Neuroglancer Precomputed) can only be shown
  with WebGL layers. Users who switched WebGL layers off themselves keep their
  setting.

- Painting layers (writable stacks) are now served by CATMAID itself, with
  permission checks, from `/<project-id>/writable-stacks/<id>/n5/`. Web servers
  don't need to serve the `writable_stacks` folder in `MEDIA_ROOT` anymore and
  shouldn't, so that painting layers that aren't shared stay private. Writing
  painting layers needs the optional pyn5 dependency
  (`django/requirements-optional.txt`).

- Each block of a painting layer is a request to CATMAID. To keep block loading
  from delaying other requests, block requests can be handled by a separate
  uWSGI instance, see "Separate uWSGI workers for painting layers" in the Nginx
  documentation.

- Read access to painting layer blocks is cached for
  `WRITABLE_STACK_READ_ACCESS_CACHE_TIMEOUT` seconds (default 60, 0 disables
  it), so that loading blocks doesn't check permissions for every block. With
  the default per-process cache, removed shares and permissions can take that
  long to take effect in other processes.

### Features and enhancements

Graph Widget 2:

- A new widget, Graph Widget 2, is meant to replace the Graph widget, which
  remains available. It builds the graph from the individual links of
  treenodes to connectors, instead of edges summarized by the server. All link
  types are supported (synapses, gap junctions, attachments, etc.), with one
  edge per link type and pair of nodes. It uses Cytoscape.js 3 instead of 2. A
  help page describes all tabs and lists the old names of renamed controls.

- What stays the same: for whole neurons it shows the same nodes and edges as
  the Graph widget (compared on graphs with up to 938 neurons and 11,904
  edges). Splits (axon/dendrite, axon/backbone/terminals, synapse clusters,
  tags), groups, Grow (circles and paths), selection and alignment tools, named
  selections, node filters, the exports (adjacency matrix, GML, SVG, Quantify,
  Connectivity Matrix) and the Delete, j and Shift shortcuts give the same
  results as in the Graph widget. Outbound relative edge labels are unchanged.
  Graph widget files can be opened, including splits, which are computed
  again. Tag splits aren't stored in these files, so those neurons are shown
  unsplit with a warning.

- Splits and groups: neurons are split at the treenode level, and a neuron can
  also be split at the active node. Splitting works with active node filters.
  Synapse cluster splits don't add unlabeled branch point nodes anymore. Groups
  can contain parts of split neurons. Neurons passed on to other widgets keep
  their own color and name instead of the group's.

- Edges: inbound relative edge labels only count presynaptic partners (the
  Graph widget also counted other postsynaptic links on the same connectors).
  Relative labels of parts and groups use their own links. The edge filters are
  named "Min. links", "Min. confidence" and "Synapse type", and "Show hidden"
  doesn't bring back filtered edges. Hiding self edges is a persistent option.
  Toggling link types doesn't reload data. Edge labels have a visible white
  outline by default, also in the SVG export.

- Analysis: Grow follows the link types selected in the Edges tab (the Graph
  widget only used synapses). I/O, betweenness centrality, circles of hell,
  unconnected nodes and the adjacency matrix only use shown edges and ignore
  edges between parts of the same neuron. The Graph widget also included
  hidden edges.

- Layout and interface: the Spread layout computes its force-directed step in
  the background and no longer blocks the page. Graphs with more than 2000
  edges are laid out without animation, drawn only once the layout is done and
  drawn faster while panning and zooming. Display settings moved from the
  Properties dialog to a View tab, grid snapping to a new Align tab, and
  grouping to a Groups tab. Browser prompts and alerts are replaced by dialogs
  and messages in the widget.

- Saving: the widget saves its own JSON format with settings, neurons, splits,
  groups, positions and selections. Connectivity isn't saved and is loaded
  again when a file is opened.

- Loading: the widget transfers more data than the Graph widget (e.g. about 7
  MB instead of 0.5 MB for 938 neurons), but such a graph is loaded and laid
  out in about 5 s (drawn after about 9 s) instead of about 58 s.

- Node filters: the neuron arbors loaded for node filters are kept until the
  neurons are loaded again (e.g. with Refresh). Changing filter rules doesn't
  load them again, unless a rule needs data that wasn't loaded yet.


Painting tool:

- Painting layers are label volumes (default, e.g. for segmentations, data
  type uint32 or uint64) or raw volumes (e.g. for sensor data, data type
  uint8, uint16 or float32), chosen when they are created.

- Label volumes paint labels of the label space of their stack, which all
  label volumes of the stack share, so that labels are unique across users.
  Labels are class instances (class "volumelabel") whose ID is the painted
  value, without name by default. Painting without active label creates a new
  label and paints with it right away ("New" in the tool bar does the same).
  The label space of a stack is created when painting into one of its label
  volumes starts.

- The new Label space widget lists the labels of the label space of the stack
  in the focused stack viewer. Labels can be added, renamed, removed and
  selected for painting.

- The active label of a label painting layer is also the active label of label
  stacks shown in the same stack viewer (labels up to 32 bit). Painting layers
  on label stacks don't get the label stack's color filter anymore, they color
  their labels themselves.

- Raw volumes have predefined labels with names and colors (Labels… in the
  tool bar). Without active label, nothing is painted. In both volume types,
  any other label value can be entered. A right click or `A` picks the label
  under the cursor, keys `1` to `8` select the first eight labels and `D`
  selects none. The crosshair button next to the painting layer in the tool
  bar moves the view to the closest painted location of this layer.

- Brushes can be circles or squares of a configurable size (in voxels of the
  shown scale level, up to 400, `[` and `]` change it in steps of 10). The fill
  brush (bucket button in the tool bar or `F`) replaces the connected area of
  the clicked label in the visible part of a section. Only areas enclosed by
  visible labels are filled: areas
  that reach the edge of the visible part of the section (e.g. after a click
  into empty space or if their boundary isn't fully visible) aren't filled, and
  neither are areas of hidden painting layers. Erase mode (O) paints the
  background. Paint, erase and fill are exclusive modes; in fill mode,
  `Alt`+click erases the clicked area of the active label and `Ctrl`+`Alt`+click
  that of any label.
  If "Overwrite" is unchecked (`I` toggles it), only unlabeled voxels are
  painted.

- In painting mode, modifier keys change what a stroke does while they are
  held: `Ctrl` paints over other labels also if "Overwrite" is unchecked, `Alt`
  erases only the active label and `Ctrl` + `Alt` erases any label.
  `Shift`+click merges the active label into the clicked label in the whole
  painting layer (after a confirmation), on all scale levels.

- The last used brush, brush size and label are stored as defaults for the
  next time the painting tool is used. The Settings widget has a new "Painting
  tool" section to change these defaults, also for whole projects, and to turn
  off storing the last used values.

- Painting works on the scale level that is shown. Painted blocks are encoded
  by n5-wasm and saved shortly after painting. The back-end writes them with
  rust-n5 (pyn5) and updates all other scale levels: finer levels get the label
  in the whole area of a painted voxel, coarser levels use the most frequent
  label of the voxels they cover. The front-end shows these changes right away.

- Each block has a state identifier (a hash of its data, sent as ETag). Writes
  fail if a block was changed elsewhere in the meantime (e.g. in another
  browser tab), and the local changes of this block are reset.

- The new Painting layers widget lists your painting layers and the ones others
  shared with you. Painting layers can be shown in stack viewers of their stack,
  shared with other users (who can display, but not change them), renamed and
  deleted. A double click on a painting layer moves the view to its painted
  location closest to the current one. Painting layers remember where they
  were last painted (saved with the painted blocks), "Last location" moves the
  view there, with the zoom level of that time. "Export N5" downloads the N5
  data of a painting layer (all scale levels) as zip file.

- The Tracing Tool can paint as well: a brush button after the distance
  measurement button turns painting on and off and opens a menu for the
  painting layer, label, brush type and size, erase and overwrite mode. Its
  entry "Closest location" moves the view to the closest painted location of
  the painting layer. A right click only opens the menu. While painting is on,
  the left mouse button paints and `P`, `O`, `I`, `N`, `A`, `D`, `[`, `]` and
  `1` to `8` are painting shortcuts. "Paint" in the Painting layers widget
  paints in the Tracing Tool if it is active.

- Volume Manager: "Export to Painting layer / N5" in the Main tab rasterizes
  the selected volumes into a new painting layer (or one per volume, with a
  chosen N5 block size) of a stack: voxels whose
  center is inside a volume get its label, on all scale levels. Each volume
  gets its own label, named after it: a new label of the label space for label
  volumes, labels 1, 2, ... for raw volumes. Big exports (more than
  `WRITABLE_STACK_SYNC_EXPORT_VOXELS`, default 2^26, voxels of scale level
  zero in the bounding box of the volumes) are rasterized by a Celery task.
  Until it is done, the painting layer is marked as "rasterizing volumes" and
  can't be painted into, and a message tells when it is done. At most
  `WRITABLE_STACK_MAX_EXPORT_VOXELS` (default 2^33) voxels can be exported.

- Volume Manager: the coordinates of box volumes can be edited again (Edit or
  double click). Other volumes are still shown with their bounding box and
  only their name and comment can be changed.

- Volume Manager: "Fix holes/etc." in the Main tab repairs the selected volumes
  that aren't watertight, so that inside/outside tests work for them, e.g.
  imported meshes. First, the mesh is repaired where it is broken: duplicate
  vertices are merged, degenerate and duplicate triangles removed, the
  orientation of triangles fixed and holes with a simple boundary closed. If
  that isn't enough (e.g. edges shared by more than two triangles), the volume
  is rebuilt from voxels (automatic or chosen voxel size, optionally smoothed
  and simplified), which approximates its shape. The repaired meshes replace
  the volumes (this needs permission to edit them) or are saved as copies
  "<name> (fixed)". A report lists what was done for each volume.

- Volume Manager: the new volume type "Painting layer / N5" creates a volume
  from the voxels of a painting layer: from all labels or one, on a chosen or
  automatically selected scale level, as closed surface (marching cubes,
  always watertight, optionally smoothed, triangles in flat regions merged by
  default) or as convex hull. Options keep only
  the largest object or objects of a minimum size, fill holes (enclosed in 3D
  or in each section) and close gaps. At most `WRITABLE_STACK_MAX_MESH_VOXELS`
  (default 2^27) voxels of a scale level are used. "Create in background"
  creates and saves the volume with a Celery task instead, from up to
  `WRITABLE_STACK_MAX_BACKGROUND_MESH_VOXELS` (default 2^28) voxels and
  without scale level from the finest one with a mesh of at most 2,000,000
  triangles. A message tells when the volume is created.

Selection widget:

- Skeletons in the table can be gone through one by one, e.g. to proofread a
  long list of single-node skeletons: Next and Previous (`J` and `Shift` + `J`
  in the Tracing Tool, for the last used Selection widget) go to the nearest
  node of the next or previous skeleton in the table order, respecting
  filters. They continue from the active skeleton if it is listed. Skeletons
  reached this way or by clicking their name are marked as seen with a check
  mark, which is kept by Save JSON and Open JSON. Reset seen removes all
  marks.

3D Viewer:

- Skeleton edges that cross broken sections of the focused stack can be
  marked with a dark blue sphere on their child node (Stack tab > Gap-crossing
  edges), so that such gaps are easy to find. `Shift` + click on a marker
  selects its node, like for tag spheres.

Miscellaneous:

- Volume Manager: the edges in the 3D Viewer preview of new volumes are a
  darker shade of the preview color instead of black, so that meshes with many
  small triangles don't look black.

- Annotation dialog (e.g. `F3`): the four most recently used annotations are
  listed as quick annotations, which are added with a click right away.
  `Alt` + `1`-`4` does the same, so `F3`, `Alt` + `2` adds the second one. The
  list keeps its order: a new annotation replaces the least recently used
  one in its place. Current annotations can be removed from the dialog with
  their remove icon, after a confirmation.

- Neuron Dendrogram: the root node is drawn larger and filled light red.

- The front-end uses @msgpack/msgpack 3.1.3 instead of the unmaintained
  msgpack-lite to read msgpack data, e.g. from the tracing layer. Tracing data
  is decoded about 2.5 to 3 times faster, the decoded data is the same.

- Streaming file exports (setting "Use streams for file export") use
  StreamSaver.js 2.0.6. It needs no streams polyfill and no separate ping
  worker anymore, which have been removed.

- Graph widget and Circuit Graph Plot: betweenness centrality is computed by
  CATMAID itself instead of the unmaintained jsnetworkx library, with the same
  results and about 10 to 20 times faster for large graphs. In the Graph
  widget, edges without synapses above the confidence threshold are ignored
  now, instead of being treated as zero-length shortcuts.

- Graph widget: "Grow" and "Find paths" follow all link types selected in the
  graph properties, e.g. gap junctions or desmosomes. Before, they only
  followed synapses.

- Connectivity Matrix: the header row and column with the neuron names (and
  the order fields, if shown) stay visible when the matrix is scrolled. If the
  headers would cover more than half of the widget, e.g. with long rotated
  column names, they scroll along as before.

- The API documentation at `/apis/` is now based on an OpenAPI 3 schema,
  generated by drf-spectacular. The schema itself is available from
  `/apis/schema/` and can be used to generate API clients. It replaces
  django-rest-swagger, which isn't maintained anymore and doesn't work with
  current versions of Django REST framework. Endpoint documentation is still
  read from the YAML in doc strings. Form parameters of GET requests are now
  listed as query parameters.

- The Docker image now uses RabbitMQ 4 from the RabbitMQ team's repositories.
  With current Erlang versions, RabbitMQ 3.12 from Ubuntu didn't start anymore,
  which made the container hang at startup unless Celery and ASGI were disabled.

- Docker: the ASGI channel layer can connect to RabbitMQ again. Its URL wasn't
  accepted by channels_rabbitmq, which made WebSocket messages hang.

- WebSocket messages sent from outside of Celery tasks, e.g. by the grid cache
  update worker, now work with the RabbitMQ channel layer. Messages sent from
  Celery tasks now also work with other channel layers, like Redis, and use the
  channel layer's RabbitMQ host instead of Celery's broker.

- uWSGI workers stop again on SIGINT after they handled requests. If R was
  available, a worker's first request replaced its SIGINT handler, so stopping
  or restarting uWSGI waited until the workers were killed.

- Docker: stopping the container runs the shutdown only once and stops RabbitMQ
  cleanly. Should uWSGI ever need to be killed, its workers are killed too.

- Node filters in all widgets load up to four neuron arbors at a time instead
  of one after another. With 200 neurons and four server processes, this took
  about 55% of the time. Widgets that reuse filter input (e.g. the Volume
  widget) now only load neurons that aren't loaded yet or lack data a filter
  needs, instead of all neurons.

- The compact-skeleton APIs now support a boolean with_edition_times parameter
  (default: false). If true, treenodes, connectors and tags are returned with
  their edition time.

- The skeleton reroot API now also returns the new root node's edition time.

- Grid cache worker: send broadcast message after updates using WebSockets. This
  can be disabled by settin `SPATIAL_UPDATE_CLIENT_NOTIFICATIONS = False` in
  `settings.py`.

- A convenience API was added to delete a neuron using its skeleton ID only.

- The Docker image now uses Postgres 17 and PostGIS 3.5.

- Reviews can now be exported from the catmaid_exportdata management command.

- Adding and removing tags is now synchronized across all open tracing layers.

- Admin: add project actions to clone a project with all its stack relations and
  with/without volumes.

- Volume Manager: alpha shapes are created much faster, e.g. in less than a
  second instead of 30 s for 1500 points, and in a few seconds for 20000
  points. Changing alpha takes a fraction of a second. The Delaunay
  triangulation now uses Qhull, compiled to WebAssembly (`libs/qhull-wasm`). If
  it can't be loaded, the previous triangulation is used, which is now also
  more than ten times faster. The previous triangulation could contain a few
  overlapping tetrahedra, Qhull's is exact. Tetrahedron radii are now exact
  enough, and flat tetrahedra aren't part of alpha shapes anymore.

- Image block layers: N5 and Neuroglancer Precomputed mirrors on other servers
  that need authentication (e.g. cookies or HTTP authentication) now work.
  Credentials are only sent if a mirror can't be accessed without them.

- The Graph widget, the Annotation Graph and the Skeleton History Graph now use
  Cytoscape.js 3, like Graph Widget 2. Cytoscape.js 2 has been removed. The
  Arbor and Springy layouts, which were based on old, unmaintained libraries,
  are replaced by the new "Euler (force-directed)" layout. Like them, it shows
  the simulation while it runs. The Graph widget's default mouse wheel
  sensitivity is now 1, which zooms about half as much per mouse wheel step as
  before (same as Graph Widget 2).

- d3 has been updated from v3.4.11 to v7.9.0. Plots look as before, except
  that axes with a given number of ticks (e.g. scatter plots in Analyze Arbor,
  Circuit Graph Plot) can show more tick labels, negative tick labels use a
  proper minus sign, and the "Cardinal spline" and "Monotone" interpolations of
  the Morphology Plot are drawn slightly differently. The category color
  schemes (category10, category20, category20b, category20c) are unchanged.
  The Venn Diagram uses @upsetjs/venn.js 2.0.0, the maintained fork of
  venn.js, which is built for current d3 versions.

### Bug fixes

- Volumes: replacing the mesh of an existing volume on the server failed with
  an "invalid geometry" error.

- Image block stacks (e.g. N5): blocks that don't exist, i.e. have no data, are
  no longer requested again whenever the view is redrawn.

- Clicking or dragging in a stack viewer takes the focus away from input fields
  again, e.g. the X or Z field in the tool bar. Before, the field kept the
  focus and received key presses, so that e.g. `+` and `-` didn't zoom.

- Settings changed at the same time, e.g. by a tool that changes several
  settings at once, are now all stored. Before, only the last one was kept if
  no setting of the same group had been stored in that scope yet.

- Neuron Dendrogram: the SVG export shows the dendrogram again. In current
  browsers, all nodes and links were drawn on top of each other. Each node and
  link now keeps its own colors in the file, also for highlighted and
  connector nodes. The file name contains the skeleton ID instead of
  "undefined".

- Morphology Plot: resizing the widget while neurons are loading no longer
  causes an error.

- Graph widget, Annotation Graph, Skeleton History Graph: the "Concentric (in
  degree)" layout uses the in-degree. Before, the Graph widget used the degree
  and the other two widgets didn't lay out the graph at all. The latter was
  also the case for "Concentric (out degree)".

- Graph widget: synapses between two split neurons are now assigned to the
  right parts. Before, they could turn into self loops, and synapses onto
  neurons that couldn't be split were dropped.

- Graph widget: with a tag split, neurons without the tag stay in the graph
  unsplit. Before, they disappeared together with their edges.

- Graph widget: relative edge labels work with split neurons and use each
  part's own links. Before, they raised an error and the graph wasn't updated.

- Volume Manager: alpha shape volumes are watertight. Before, parts of a shape
  could touch along a single edge, which made it impossible to tell reliably
  whether a point is inside. With the "Filter triangles" option, triangles on
  the boundary were dropped, which left holes. The gaps between touching parts
  are now filled and triangles that don't enclose any volume are removed. This
  can be turned off with the new "Close holes" option. Alpha shape faces now
  point outwards; before, they pointed inwards. After a convex hull or alpha
  shape mesh is created, a check warns if it isn't watertight (#2336).

- Volumes: convex hull and alpha shape volumes respect a `respectRadius: false`
  option, e.g. in volumes imported from a file. Before, node radii were always
  used. `CATMAID.ConvexHullVolume.showCompartments()` passed on its arguments in
  the wrong order and failed.

- Image block layers (N5 mirrors): blocks of the current view are now loaded
  before prefetched blocks. Block requests that aren't needed anymore (e.g.
  after moving to another location or closing a stack) get the lowest priority
  and are canceled if they aren't needed again within 500 ms.

- Image block layers: a failed N5 block request doesn't block one of the
  loading workers anymore.

- Image block layers (N5 and Neuroglancer Precomputed mirrors): blocks of the
  current view are now loaded before prefetched blocks. Block requests that
  aren't needed anymore (e.g. after moving to another location or closing a
  stack) get the lowest priority and are canceled if they aren't needed again
  within 500 ms. Prefetching is canceled right away when the view changes, so
  that the blocks of the new view get all the bandwidth.

- Image block layers: optionally, while the blocks of a view load, the zoom
  level two levels coarser (or the coarsest available one) is shown scaled up
  below them and is replaced block by block. The default for new layers is set
  in the Settings Widget ("Show coarser zoom level while image blocks load",
  below "Prefer WebGL Layers"). It can be changed per layer in the layer
  settings ("Show coarser zoom level while loading") and saved as default for
  a source there.

- Image block layers: blocks are loaded from the center of the view outwards,
  also when prefetching. If loading a view takes longer than three seconds,
  blocks are shown as soon as they are loaded rather than all at once at the
  end.

- Image block layers: a failed N5 or Neuroglancer Precomputed block request
  doesn't block one of the loading workers anymore.

- Image block layers: zooming to a non-integral zoom level (e.g. 2.1) doesn't
  cause an error anymore for N5 mirrors.

- Image block layers: requests of blocks outside of sharded Neuroglancer
  Precomputed datasets, missing chunks and failed or canceled downloads don't
  break block loading anymore.

- Tracing data caches: msgpack caches work again with JSON, PNG and GIF
  requests. Before, converting their data failed with msgpack 1.0 and newer.

- Annotations: after switching to another project, annotation
  auto-completion and annotation name look-ups use the annotations of the new
  project. Before, the annotations of the previous project were kept until the
  page was reloaded (#2312).

## 2026.05.06

Contributors: Chris Barnes, Dan Bumbarger, Albert Cardona, Andrew Champion, Rob Court, Stephan Gerhard, Pat Gunn, Tom Kazimiers, Mohinta2892
### Notes

- This version requires Python 3.9+. Python 3.10 is recommended.

- Postgres 14+ is now supported.

- The version requires PostgreSQL 13+ and PostGIS 3.1+. If you need or want to
  upgrade Postgres, update PostGIS first and run ``ALTER EXTENSION postgis
  UPDATE;`` in every existing database in the cluster that should be upgraded.
  For ``docker-compose`` setups this database update is performed automatically if
  `DB_UPDATE=true` is set for the `db` container (watch the Docker output) in
  the configuration file.  CATMAID's documentation Docker has more information.
  If a replication setup is in use, the database configuration changes for
  Postgres 13. CATMAID's replication documentation explains what needs to be
  done. To benefit from Postgres 13's new index deduplication, run REINDEX in
  the CATMAID database. This might take up to an hour, but can reduce the space
  and memory needs of CATMAID's database indexes by 30-50%.

- Should you have ``supervisor`` configured to run ``Celery``, newer Celery
  versions might show a DatabaseError about threads. To fix this, add the
  ``numprocs = 1`` option to you supervisor config for Celery.

- CATMAID's version is now reported slightly differently, in line with PEP440.
  If you are using a release version, nothing will have changed.
  Development versions are now reported as ``{release}.dev{commits}+g{hash}``,
  where previously they were ``{release}-{commits}-g{hash}``.

- CATMAID's dependencies (including extras associated with optional features)
  can now be installed using pip: use ``pip install path/to/CATMAID/django[production,async,optional]``

- virtualenvwrapper is no longer recommended, preferring the standard ``python -m venv``

### Features and enhancements

Data sources:

- A new tile source has been added: Neuroglancer Precomputed data, with ID 14.
  This image block source works very similar to the N5 tile source. At the
  moment only GZip and JPEG compression is supported. [Sharded](Sharded) datasets can be
  loaded. In order for the voxel space coordinates to match between CATMAID and
  Neuroglancer, if the Neuroglancer dataset defines a voxel offset, the
  respective CATMAID stack needs to have its zoom-level zero voxel offset
  defined in the stack meta data in the admin view, e.g. `{"voxelOffset":
  [-3072, -3072, 0]}`.

- Neuroglancer Precomputed URLs that start with `gs://` are rewritten on the fly
  to use Google Cloud storage get API requess, improving CORS support.

Painting tool:

- A new tool allows to create per-user N5 files by painting on the dataset. This
  tool needs to be enabled for users that should have it available (admin
  interface).

Cropping tool:

- Neuroglancer Precomputed datasets (sharded and unsharded) are now supported
  and can be used extract sub-volumes.

Connector types:

- A new connector has been added to link mitochondria to cells. It can be used
  through the connector type selection menu with <Alt> + Click.

- The mitochondria connector can currently be used in the Connectivity Widget,
  the 3D Viewer and the Morphology plot.

Neuron similarity widget:

- The 'Create built-in matrix' button in the Configurations tab allows to create
  a new configuration based on the one suggested for the adult fly brain in the
  original NBLAST publication. The UI allows to adjust dot and distance breaks
  as well as an easy way to add an optional scale factor.

Tracing data cache:

- The management command `catmaid_update_cache_tables` can now remove existing
  caching data when updating the cache from the `settings.py` configuration. To
  do so, pass both the `--from-cache` and the `--clean` parameter in.

Landmark widget:

- The list of transformed skeletons in the landmark widget is now shown in a
  short form that only shows how many skeletons are in the transformed set.
  Clicking the skeleton set entry will open a Selection Table with all skeletons
  in the set.

- Each transformation in the list of active display transformation comes now
  with a "Re-use" button in the last column. This pre-populates the controls for
  a new transformation according to the transformation of the respective table
  row. The following fields are updated: source remote, source project, source
  group, target group, transform model.

- It is now possible to edit the list of transformed skeletons with the help of
  the new edit button right next to the skeleton set entry. A dialog will ask
  for a skeleton source to pull neurons from.

- If the source is a project other than the current one, and no target group has
  been selected yet, selecting a source group will auto-select any target group
  with the same name.

- The input field for remote neuron annotations now supports autocompletion with
  all available annotations from the remote project.

- The new column "Matches" in the table of active display transformations shows
  for each mapping the set of matching (by name) landmarks.

- The view to crate new display transformations (Display tab) now shows
  information on matches between the selected source and target group(s) during
  transformation creation. Both the matches by name and the point matches are
  shown as a line above the "Add transformation" button.

- The transform table now also has an optional "Point Matches" column, which
  shows the coordinates of all used point matches. It can be shown by enabling
  the "Detailed match info" check box in the Display tab controls. This column
  shows all used point matches in the form of "Source point - Target point"
  entries. When clicking on a target location in the point matches column, the
  view will now jump to the respective location. This is currently only
  implemented for the target location, not the source.

- Each created transform can now be exported as a JavaScript function by
  clicking the "Export JS" button. This will create a transform() function that
  takes a [x, y, z] array and returns a transformed point [x', y', z']. The
  function is provided as a JavaScript file, is printed to console and copied to
  clipboard. This is useful for debugging transformations.

- The list of actually used landmarks of the set of matching landmarks in a
  transform can be edited. By clicking the "edit" button next to the list of
  name matches of a transform, a dialog allows to select the landmarks that ere
  used. The transform table reflects changes made here and so do the 3D Viewer
  and the Landmark Layer. This makes indentifying problematic landmarks much
  quicker.

- A "Normalize names" button is added to the Landmarks tab. This button will
  instruct the back-end to ensure all landmark names and landmark group names
  don't have any leading or trailing whitespace.

Stack viewer:

- WebGL layers can now define a so called blending window through the layer
  settings. It allows to define a window in terms of layers around the current
  section for which a blending operation can be selected. This makes it possible
  to have e.g. minimum intensity projection of the next 10 layers.

- Initial loading should now be faster, because repeated redraws are now
  prevented. This is especially noticable with block data.

- Custom mirrors can now be edited and support image block sources like N5 or
  Neuroglancer Precomputed.

3D viewer:

- Spatial select now visualizes the currently set selection radius by placing a
  transparent sphere at the active node location. It is update when the value is
  changed.

- The View tab now contains an input field for the focal length of the camera.
  It can be used to estimate the field of view, assuming a film gauge of 35mm
  (currently not adjustable).

- Picking (Shift + Click) of volumes/meshes works again.

Graph widget:

- A new view tab contains now settings related to the graph display and
  interaction with it. It contains settings like mouse wheel sensitivity.

Data views:

- Back-end rendered data views like "Project table with images" can now render
  preview images for stacks with tile source type 5.

- For the "Spaces and resources" view, the stack used for the sample image can
  now be configured using the "sample_stack_index" parameter.

- Stacks are now explicitly returned and rendered in order they are linked to
  projects (projects/ API).

Measurement widget:

- A new column is added, which shows the estimated volume based on the available
  radius information. The volume is computed by simply adding all volumes of the
  cylinders and cones formed around each edge. To make interpretation of that
  number easier, a percentage is shown as well for each entry that reflects how
  many nodes of the respective skeleton have a radius assigned.

Review widget:

- Deleting a treenode when the skeleton is under review in the Review Widget
  will cause the Review Widget to refresh its segment representation and move to
  the next possible node.

3D Viwer:

- Displayed landmark groups are now reloaded if they change (e.g. in the
  Landmark Widget).

Log/history widget:

- Each entry in the list of transactions in the History tab has now a button to
  show all (historic) skeleton IDs involved with this transaction. Depending on
  the transaction label this can be different things (e.g. all linked skeletons
  in a connector removal.

Treenode table:

- Node filters can now be added. Node filters can be managed like in other
  widgets: by blicking the funnel icon in the widget's title bar. Node filters
  allow to constrain further what nodes are shown in the treenode table.

Import/Export widget:

- The treenode archive creation dialog allows now also to specify the Z radius.
  This allows to export an image block for each treenode.

- The ZIP files generated by the treenode archive export contain now two
  metadata files: nodes.csv and metadata.json. The first one was called
  metadata.csv before. The second one is new and contains information on the
  project, stacks and exporting user.

- Importing skeletons from a remote CATMAID server using annotations doesn't
  raise an error about a missing function anymore.

Miscellaneous:

- The built-in API docs (/apis endpoint) now supports deep links, which allows
  linking to individual APIs.

- Deep links can now optionally be created by users/groups without
  Annotate/Write permissions. In order to allow this give this user/group the
  new CreateDeepLinks permission. This can be used to e.g. give anonymous users
  the ability to create deep links.

- Pasting a list with more than three entries into the quick find text box in
  the upper right corner of the Tracing Tool will now open a Selection Table and
  attempt to load all entries as skeleton IDs.

- When executing a UI command that can be handled in multiple ways (e.g. as a
  coordinate or a list of skeleton IDs), a small dialog is now shown that allows
  users to select which option to use.

- The management command `catmaid_update_cache_tables` can now recompute grid
  cache configurations as well that are defined in the `NODE_PROVIDERS`
  setting.

- The dialog to add new annotations now shows the names of all target neurons.
  This will usually be a single neuron, but sometimes can be multiple as well.

- The API authentication token for anonymous access can now be displayed from
  the UI through the new user menu, accessible through the text left to the
  login text fields.

- For remote logins the API token is shown without password confirmation,
  because users usually don't know the local user's password.

- Loading of skeleton morphology, e.g. when appending data to the 3D Viewer, can
  now be canceled.

- The warning shown when closing the browser tab is now only shown if a project
  is loaded. It won't be displayed anymore when simply the front page is opened
  without a project being loaded.

- The import/export widget now can export treenode archives and connector
  archives as multipage TIFF files.

- Admin: the tool "Import annotations and tracing data" has been renamed to
  "Import/copy/transform tracing data". It now uses the same logic as the managmenet
  commands catmaid_export_data and catmaid_import_data, which are well tested.
  With this tool is possible to clone existing projects, including tracing data,
  and transform all location data in the process using a CSV file.

### Bug fixes

- Neuron Search: neurons that don't have any annotations are now returned as
  well, when neurons NOT having an annotation are queried.

- Neuron Search: the CSV export respects now the neuron display names
  (NeuronNameManager) and export them instead of the fixed neuron name.

- Deep links: creating links to layouts with a loaded stack group (e.g. ortho
  views or multi-channel images) won't raise an error anymore.

- Volume manager: exported volumes now uses the volume name as default file
  name, not showing "undefined" anymore.

- Node cache updated work now also for node deletions and is now only queued for
  the cache objects in the referenced project (rather than all). Various other
  problems where fixed as well with the worker classes.

- Connectivity widget: fix error when changing page length

- Venn diagram widget: all selections are cleared when clicking on the
  background.

- NBLAST computation: avoid crash when set of not cached target DPS objects is
  None.

- The navigate-with-project setting of a stack viewer is now respected in
  stored layouts.

- Clicking the Home link in the upper left corner with a project open, will now
  also ask for confirmation (like clicking any data view entry in the menu).

- Cropping tool: in some exported sub volumes a black border of one or two
  pixels could appear on the right side and the bottom. This is fixed now and
  the entire space of the exported image is used correctly.

- Cropping: tool: exported TIFF files now also include the project ID and title
  in their metadata entries.

- Review widget: fast reviewing using the W key sometimes raised an error
  regarding a missing intersection. This is fixed now (#2296)

- The scripts/data/serve-directory.py script has been fixed to work with more
  recent Python versions.

- Block image datasets like N5 or Neuroglancer now don't lead to errors anymore
  when their size isn't anymore a multiple of the block size.

- Restoring saved stack layer settings: a UI hang-up with fixed, caused by
  endlessly switching mirrors to a non-existent mirror ID.

- Treenode/connector export: the X, Y and Z radius now properly limit the width
  and height of the image. Before, the maximum X, Y and Z was short one pixel.

- Export/import management commands: reviews are now exported/imported as well.

## Maintenance updates

- Node distance measurements: computation of straight line distance has been
  fixed. (#2193)

- 3D confirmation dialog: focusing on single nodes works again. Previously the
  wrong node location was used.

- API docs: API parameters and descriptions are now visible again in the /apis
  docs endpoint.

- A key event error about the missing function getModifierState is fixed.

- Fix error on link creation with key shortcut help open.

- Landmark widget: the remote annotation preview is fixed.

- Landmark widget: remote transformations can be added again.

- Landmark widget: landmark edit buttons are now easier to read and single
  clicks on a landmark name take the view now to their location.

- WebSockets: fix websocket message sending from Celery tasks

- Image cropping: using rotations for cropped images works now as expected again

- User registration: fix URL matching error

- Project management widget: include all visible users in permission list

- Connectivity widget: fix repeated 'syn count' header label in partner tables
  if 1000+ query skeletons are added to the widget.

- Morphology plot: fix radial density of output synapses.

## 2021.12.21

Contributors: Chris Barnes, Albert Cardona, Andrew Champion, Stephan Gerhard, Sanja Jasek, Tom Kazimiers

### Notes

- The version requires PostgreSQL 12. If you also want to upgrade PostGIS,
  update PostGIS first and run ``ALTER EXTENSION postgis UPDATE;`` in every
  existing database in the cluster that should be upgraded. For docker-compose
  setups this database update is performed automatically if `DB_UPDATE=true` is
  set for the `db` container (watch the Docker output). CATMAID's documentation
  Docker has more information. If a replication setup is in use, the database
  configuration changes for Postgres 12. CATMAID's replication documentation
  explains what needs to be done.

  In Postgres 12, JIT compilation is available to the planner by default. We
  found that being more conservative with the use of it helped a few common
  queries (like the tracing data field of view). We set the required minimum
  cost of JIT use to 1,000,000 in ``postgresql.conf``::

    jit_above_cost = 1000000

- If R extensions are used, make sure to use R 3.6. On Ubuntu this can be made
  available by first installing the official R PPA repository:

  sudo gpg --keyserver hkp://keyserver.ubuntu.com:80 --recv-key E084DAB9
  sudo gpg -a --export E084DAB9 | sudo apt-key add -
  echo "deb https://cloud.r-project.org/bin/linux/ubuntu xenial-cran35/" | sudo tee -a /etc/apt/sources.list

  And second update the package index and update the local R setup:

  sudo apt-get update
  sudo apt-get install r-base r-base-dev mesa-common-dev libglu1-mesa-dev \
                     libssl-dev libssh2-1-dev libcurl4-openssl-dev cmtk

  This also requires updating all installed R packages. In all likelihood this
  requires executing "manage.py catmaid_setup_nblast_environment".

- The default downsample factors for a stack without explicit factors defined,
  changed slightly: if you relied on the automatic creation of downsample
  factors for image stacks, make sure the changed behavior still works for you
  or enforce the previous configuration with an explicit specification of
  downsample factors. Previously as many zoom levels as needed were created to
  map the image size in a quadratic fashion per level onto a 1024x1024px tile.
  Instead of hard-coding the 1024px, the minimum tile size defined in the mirror
  set is used. Without any mirrors, no extra zoom levels will be assumed.

- The recommended python version is now 3.8, although support for 3.6 is maintained.

- A virtualenv update is required.

### Features and enhancements

Notes widget:

- This new and simple widget can be used to take notes either only for the
  current project, shared across all projects or globally visible for all users.
  The last option is only available to admin users for writing. Use the "Open
  Widget" dialog to open it using the "Notes" keyword.

Publication widget:

- This new widget makes management of publication related annotations easier. It
  lists all annotations that annotated with one of the publication annotations
  defined in the Settings Widget in the Publication section. Each of them
  represents a publication for the widget. The export options for each one of
  them can now be configured through the table.

Project management widget:

- This new widget allows superusers and users with can_administer role in a
  project to edit user and group permissions for this project. This interface is
  easier to find and manage then the admin view and allows for more granular
  admin permissions. It is also useful to share own spaces (own copies of
  projects) with other users.

- The widget allows to define for both user and groups the following
  permissions: can browse (read), can annotate (write), can administer, can
  import, can queue, compute taks, can write through API, can fork

- Clicking any checkbox will store the value right away.

- If a user has "can_administer" permissions in a project, they can edit the
  project title and project description (comment) in the second tab.

- If a user has "can_administer" and "delete_project" permissions in a project,
  the project management widget allows to delete the current project. This is
  mainly useful for personal spaces, in which users typically have
  delete_project permissions.

- The "User data permissions" tab allows to configure user level edit
  permissions (who is allowed to edit who's data).

- The "Project token" tab allows project admins to view existing project tokens
  ("invitation codes") available for a project. For each generated token, the
  table allows to copy both the token itself as well as an invitation link using
  this token to the clipboard. If a user opens an invitation link, they will
  automatically apply the token. Anonymous users are asked to log in first.

- As admin user in a project, it is also possible from to manually change
  skeleton IDs from the "ID updates" tab. This is only allowed if the new ID
  isn't used already. Also, if the new ID is a new maximum ID number, all new
  IDs will be automatically be larger than this ID. This functionality is also
  available as the back-end managment command catmaid_change_skeleton_id.

Skeleton ID change management command:

- Just like the Project Management functionality explained in the last
  paragraph, the management command catmaid_change_skeleton_id can be used to
  change skeleton IDs (and optionally neuron IDs) from the command line.

Link widget and deep links:

- This new widget allows users to create persistent deep links into the
  dataset using an alias, allowing for friendlier URLs of the form
  `<catmaid-url>/<project-id>/links/<alias>`. The stored parameters are the same
  as for regular deep links, with most of them being optional.

- Like with fully parameterized URLs, features like layout, widget settings and
  loaded skeletons can be used.

- Links can be marked private, making them only accessible (and listable) by the
  creator of the link.

- An optional message can be stored with the link and is shown to the user when
  the links is opened.

- The context menu for creating different types of links moved from entries
  in the Layouts menu to its own menu that is shown when hovering the mouse
  cursor over the "URL to this view" link. The first menu entry is new and opens
  a link creation dialog, similar to the Link Widget's 'Add link' dialog.

Neuron renaming:

- There is now a new neuron renaming dialog, which allows a search/replace
  renaming workflow for many neurons at the same time. This can be launched
  through the "Rename" button in both the Neuron Search widget and the neuron
  lists of the Neuron Navigator (e.g. neurons with a particular annotation).

- The dialog supports simple find/replace, but also regular expressions
  including capture groups and presents live previews.

Neuron search:

- Neuron search: add option to show meta data columns (cable length, number of
  nodes, creation time and last edition time) for neurons.

- Removal tools for annotations are now opt-in, i.e. not shown by default. To
  enable them during annotation display, click the "Show removal tools"
  checkbox.

- The optional annotation column has now the option to only show annotations
  with a particular meta-annotation. This meta-annotation can be configured in
  the input field in the table column header.

- The CSV export comes now with a header row to make clear the first column is a
  neuron ID.

- The CSV export includes now the skeleton ID as well and will export metadata
  like cable length, if metadata display is enabled in the UI.

- Expanded elements (e.g. annotations) are now sorted correctly within their
  expansion group. This also fixes the out-of-order expansion display.

- Escape underscore and percent sign properly. They were treated as wildcards
  before.

Connectivity Matrix:

- The new buttons "Save JSON" and "Open JSON" can be used to save the row and
  column skeletons, including groups and widget settings.

- The loading speed has been improved significantly.

- With the new "Link type" selector in the Main tab it is now possible to show
  the connectivity matrix for other link types (like desmosomes or gap
  junctions). The selected link type is also respected by the CSV export.

Layouts:

- New layout menu item: "Copy URL to view with layout". This will create a URL
  to the current view like the link button on the right hand side of the second
  toolbar, but with a layout spec included. It will open all widgets in the new
  CATMAID like in the current one. This includes skeletons, their colors and
  widget configurations by default. A second menu entry with the "(no
  skeletons)" suffix allows to create link with only the layout and no
  skeletons. And a third menu entry with the suffix ("no widget settings)"
  allows to copy only the layout plus skeletons, without any widget
  configuration.

- New layout menu item: "Copy current layout spec". This will copy the layout
  specification of the current view to the clipboard. This can be useful when
  constructing URLs to specific views.

- Widgets in layouts can now optionally specify a list of skeletons to load.
  This is done by adding the `skeletons` parameter:

  "skeletons": [16035815, {"id": 16035701, "color": "rgb(0.5,1,0.2)"}]

  The list of skeletons can consist of skeleton IDs and/or optionally objects
  that can also specify a color in terms of common CSS definitions.

- The Selection Table can now receive an options parameter from the layout
  initialization. If it contains a list of skeleton IDs like this, then
  selection table will load this automatically:

  options: {"skeleton-ids": [16035815, 16035701]}

  This has to be added to the URL manually at the moment, by adding it to the
  selection table config part in the layout spec.

Volume manager:

- The table of filters applied to input neurons for volume creation has now a
  new "Actions" column. At the moment this includes a "Remove" link for each
  filter. This makes it easier to try different filters without removing all
  other filters

- Annotations can now also be removed from volumes if "Show removal tools" is
  enabled.

- For new node filters during volume creation, the merge mode can now be
  selected, i.e. whether additional filters will be combined using OR or AND.

- The new "Import from CATMAID" tab allows users with import permission to
  search and import volumes/meshes from other CATMAID projects, both local and
  remote. Volumes can be searched by name and annotation.

- Don't show removal options by default. It happens generally rarely that one
  wants to remove volumes, especially in the skeleton innervation tab. To reduce
  the risk of accidental removals (even though a confirmation dialog is shown),
  removal buttons are now only shown if the "Show removal options" checkbox is
  enabled in the Main tab.

- The connector listing for a volume will now include unlinked nodes.

- The checkbox to show the removal tools is now colored red, to make it easier
  to see how to remove volumes.

Graph widget:

- Add options to configure the edge text outline size and opacity. The options
  area available from the properties dialog.

- Grouping with undirected edges like desmosomes won't lead to multiple edges
  between the same groups anymore.

- Ungrouping groups with members having non-synaptic links (e.g.  desmosomes)
  doesn't lead to an error anymore.

- Remember selected link types in local widget state storage.

- Applying node filters works now correctly and only removes an edge if both
  source and target node are not allowed according to the filter configuration.
  It is now also possible to use additional subgraphs (e.g.  axon/dendrite
  split) with filters applied.

Connectivity widget:

- Larger input and partner sets can now be displayed.

- Make node filter test consistent with filter application in the Graph Widget.
  A connection is now valid according to the selected filters if it uses a
  connector node that is linked to a node allowed by the node filters. The node
  filters are still only applied to the query skeletons.  This makes the
  filtering numbers consistent with the Graph Widget.

3D viewer:

- The new tab "Volumes & Geometry" contains now all settings related to volumes,
  landmarks and point clouds. This makes the "Volume settings" tab a little
  less overloaded.

- The View tab has two new controls to control the sensitivity of both camera
  zoom and position change when using the scroll wheel without an with the Alt
  key, respectively.

- Connector restrictions (View tab) now offer a new option: show only connectors
  with a specific tag. If selected, a dialog will ask for the desired tag and
  will hide all connectors that aren't tagged with it.

- For both in-widget and exported animations a duration time in seconds can now
  be specified. When enabled and an animation is played in the 3D Viewer, the
  duration will just stop rotation and any other ongoing animation after the
  specified time in seconds. If enabled for an animation export, it determines
  the total length of the video, regardless of history or rotation settings.

- The history export in the animation export doesn't use a frame number input
  field anymore and the "Complete history" checkbox has been removed, too.
  Instead, the duration input can be used. If the duration input isn't enabled,
  the complete history is exported.

- Both in-widget and exported animations don't need to have rotation anymore. A
  new checkbox can be used to disabled rotation. Without rotation the camera
  will just keep its position at the moment.

- Zoom behavior of the camera can be animated both for in-widget and export
  animations. When enabled, a speed of nm/sec can be defined for the camera with
  which it will move towards its target. This setting is both available in the
  animation tab and the export dialog.

- A scaled version of the Strahler analysis shading mode has been added. The
  scaling factor can be adjusted in the Shading parameters tab. This is mainly
  useful for visualization.

- The PNG export dialog allows now to select whether the background should be
  transparent.

- The "Focus skeleton(s)" button in the Main tab will now focus the center of
  mass of all skeletons loaded in 3D, if no skeleton is active or the active
  skeleton is not loaded in the 3D Viewer.

- The current view is now part of the saved state/settings. This is used as
  initial view when used in a URL or when saved through the 'Save settings'
  button in the panel opened by the window icon in the widget title bar.

- The "Shading" tab features now an input text field that allows to change the
  location of the hemispheric light source. The checkbox "Lock light to camera"
  next the location input allows to automatically set the light location to the
  camera location, causing the light to come always from the viewing direction.

- The export "Connectors as CSV" 3D Viewer button now also exports the spatial
  coordinates of each connector. The coordinates are represented with three
  additional columns.

Skeleton history widget:

- Skeletons to query can now also be appened through the common skeleton source
  controls.

- Now past skeletons with different skeleton IDs than the query IDs are
  displayed as well as part of the graph.

- Edges show now more information in their labels: the number of nodes added as
  well as the number of nodes deleted from the transition of nodes from skeleton
  A to skeleton B.

- By default skeleton refreshs keep all nodes in-place. To try a different
  version of the current layout, use the "Relayout" button.

Neuron navigator:

- Neuron widget nodes (like the active neuron display) show now also the initial
  creator of the neuron and the initial creation time.

- The textual representation of neurons now follows the global settings.

- The neuron list filter input now remains focused when typing. The neuron
  table should also update quicker initially.

- The pagination in neuron lists is fixed and does work on the
  first attempt now. Previously it took a second click to actually jump to a
  page.

- Sorting annotation lists works again for all columns.

- The annotation filter/search term survives now refreshes of the currently
  displayed data (e.g. by clicking on the name in the navigator path).

- The select-all checkboxes in neuron lists now actually select all neurons
  across all pages. This allows for bulk annotation, deannotation and deletion.

Morphology plot:

- Radial density can now be shown also for desmosomes and gap junctions.

Treenode table:

- The new node type "Adjacent to gap" will show all nodes that are in a Z slice
  marked as broken or adjacent to it. Such nodes are marked with an additional
  "G" in the node type flags.

Docker:

- The new environment variable CM_SERVER_SETTINGS can be used to define any
  settings.py based setting. A valid Python code sting is expected, \n can be
  used for newlines.

- Asynchronous tasks can now also be run inside the Docker container. Celery and
  RabbitMQ are run by default, but can also be run in separate containers (see
  CM_CELERY_BROKER_URL, CM_CELERY_WORKER_CONCURRENCY and CM_RUN_CELERY
  Docker environment variables).

- Maintenance tasks are now automatically executed inside the Docker container
  if Celery is enabled. This happens around midnight UTC by default, but the
  time zone can be adjusted using the CM_CELERY_TIMEZONE environment variable.
  For instance, use "America/New_York' for US east coast time. This way,
  maintenance tasks can be moved to whenever local midnight is.

- CORS header are now enabled by default and allow also authentication. This is
  useful to allow other web services to access a Docker back-end directly. This
  can be disabled by setting "-e CORS_OPEN=false" with e.g. "docker run".

Vagrant:

- We now support a Vagrant configuration for setting up a full replicable development environment with minimal effort.

- This is distinct from the Docker image, which is for creating an ephemeral production environment.

- See the relevant developer documentation page for more details.

Data sources:

- A new tile source is available: CloudVolume based tiles, generated by
  the back-end. While slow for many users, it is a convenient way of make
  neuroglancer volumes available to CATMAID if they aren't supported by the
  Neuroglancer Precomputed source. It works better for a small set of users and
  smaller block sizes. The new tile source has ID 13.

Administration:

- User profiles can now include a "home view", which is a reference to the
  preferred data view for a particular user. When a user signs-in, this data
  view is displayed. If none is set, the default data view is used.

- External accounts can now be used to sign-in to a CATMAID instance (if
  enabled) using OAuth2. The documentation has details on how to configure this.
  This can allow users with e.g. an existing Orcid ID or GitHub account to
  sign-in to a CATMAID instance. If enabled, there is now a menu displayed when
  hovering the mouse over the "Login" button in the upper right corner.

- Like every other new user, users created this way can be in default user
  groups (`NEW_USER_DEFAULT_GROUPS` setting) and the default tool visibility
  settings apply as well.

- If new users are created, there is now also a user group created with the same
  name as the new user's username. This group can be used to manage edit permissions
  the user's data. If groups shouldn't be created automatically, set the
  `NEW_USER_CREATE_USER_GROUP` to `False` in the settings.

- Project importer: YAML data can now also be pasted into a text box for
  project import, just like JSON data.

- The basic scripts/tiles/tile Bash 2D tiling script now by default creates as
  many zoom levels until the whole image fits on one tile (rather than two like
  before). It also accepts now an additional optional argument with which the
  number of zoom levels to generate can be specified. Moreover it also provides
  an option to specify an output directory and knows the common default value
  for the overview size (192px).

- System check widget: more information regarding a potential transaction ID
  wraparound has been added to the database section.

- User account creation now supports confirmation emails and welcome emails. The
  User Accounts section of the manual has more details on this.

- Superusers will now see an extra menu item in their user menu (upper right
  corner user name): Instance configuration. It opens a dialog which currently
  presents two options: whether to show local and external login controls.

Tracing data export:

- The management command catmaid_export_data supports now the specification of
  export options for tags, annotations and connectors per publication. To tell
  the exporter which annotations/publications are allowed to carry these
  settings, the "--settings-meta-annotation <annotation>" can be provided to the
  exporter. For instance, assuming the provided <annotation> is "Published",
  then all annotations that are annotated with "Published" are checked for
  additional annotations that specify explicitly whether to export tags,
  annotations and connectivity. The following annotations are respected:
  "export: no-connectors", "export: no-tags", "export: annotations",
  "export: no-annotations", "export: no-connectors",
  "export: intra-connectors-only", "export: intra-connectors-and-placeholders",
  and "export: intra-connectors-and-original-placeholders".

- The --conector-placeholders and the --original-placeholder-context options
  have been removed. Instead the --connector option can now have four different
  options: false, intra_connectors_only, intra_connectors_and_placeholders,
  intra_connectors_and_original_placeholders. This provides the default
  configuration if no publication specific options are provided.

- With the help of the new --allowed-tags-only parameter it is possible to limit
  the kinds of tags that are exported. Without this parameter, all tags are
  exported. If --allowed-tags-only is provided without arguments, a standard set
  of known tags is included (uncertain end, posterior end, ends, anterior end,
  not a branch, really ends, uncertain continuation, soma, microtubules end, out
  to nerve). Alternatively, such a list can be provided as argument to this
  parameter.

- In case all (minus exclusions) skeletons should be exported, now also all
  annotations are exported if requested by the user. This wasn't the case so far
  and in this mode no annotations were exported before.

Tracing data import:

- The catmaid_import_data management command will now truly update only project
  wide data if --update-project-materializations is provided (as opposed to
  selective updates for the imported data). Before, the summary information was
  still computed instance wide.

- The new option --update-instance-materializations can now be used to update
  the summary table information instance wide.

Import/export widget:

- A new 'Import log' tab will show users with import permission a list of their
  imports. Double clicking entries moves the few to a representative location.

- So far, if no name was provided in the UI, the imported neuron would just have
  no name. Now the user is asked whether the import should be canceled or if the
  file name should be used as default name, if no name was provided by the user.

- If multiple SWC files are imported and a name is provided, an incrementing
  numeric suffic will be added to each name.

- After one or more SWC files have been imported, there is now a list of links
  displayed at the bottom of the widget. Each link is a successful import and,
  when clicked, selects and moves to the respective skeleton.

- The NetowrkX JSON graph export is now in networkx 2.x format, rather than in
  v1.x format like before. The main difference is that start and target nodes of
  an edge are now defined explicitly by ID rather than an index.

Project statistics widget:

- Subsections will now show more clearly when they are still fetching data.

- A new data overview section has been added to the bottom of the content. It
  shows currently the total cable length of skeletons in the project along with
  the total number of treenodes and connectors.

Selection table:

- A minim review percentage can now be used as a filter using the new numeric
  input in the name column header table cell.

- Duplicate skeleton IDs are now ignored in a CSV file import.

TrakEM2 import managmenet command:

- The new catmaid_import_from_trakem2 management command can be used to import
  data from a TrakEM2 XML file in a similar fashion as the
  scripts/export/export_from_trakem2.py script. It can however import in
  addition TrakEM2 AreaList objects and connectivity.

- It generates meshes and skeletons by first generating a marching cubes based
  mesh from the AreaList (using TrakEM2 functionality), then using Blender to
  remesh that mesh to get a watertight manifold. This mesh is then first
  imported as a triangle volume into CATMAID and then it is skeletonized. The
  skeletonization can be done in different ways, by using skeletor or stl2swc.
  The latter seems to generate better skeletons at the moment, but might require
  a bit more setup time.

TrakEM2 based node transformation management command:

- The new catmaid_update_tracing_data_using_trakem2_xml management command can
  be used to transform all spatial data in a project based on the
  transformations defined in a TrakEM2 XML file. This includes

- This command uses Java and Fiji directly using pyjnius, which needs to be set
  up separately. The management command will expect the PYJNIUS_JAR environment
  variable to point to it (or provided using the --pyjnius parameter).

Data views:

- Add the options sample_image, sample_mirror and sanmple_slice to the front-end
  based "Simple project list" data view. These options behave like in the other
  data views.

- If more than one data view is available, users can now select a home view by
  clicking the home icon in the 'Home' menu in the upper left corner. Upon next
  reload of the page, this makes the respective data view the default one the
  users sees.

- The icon to create a link to a data view changed to a more common chain icon.

- A click on the Home button in the upper left corner will now bring the user to
  their home view (if defined), otherwise the global default data view.

- The data view menu (Home button) will now highlight the currently active data
  view.

- A new front-end based data view type is available: resources and spaces. It
  organizes projects in resources (read-only) and spaces (write) and indicates
  this with different colors.

- The front-end data views now support the option "with_controls" (false by
  default). If enabled favorite projects are indicated with a little star, which
  also allows to toggle the favorite state by clicking on it. Only for admins
  visible, right next to it, there is a pencil button to open a dialog to edit
  the project title and description. If a project token was used to make a
  project visible, the controls will also show an option to revoke a previously
  used token. This will undo all permissions added by the token.

Cropping tool:

- A new radio button in front of both the top and the bottom Z index sliders
  allows users now to choose whether the link the displayed Z slice to either
  the top or the bottom of the copping box. This makes it easier to visually
  confirm top and bottom of the bounding box.

- The ARTIST TIFF tag is now used to store meta information about the cropping
  task: the min and max coordinates of the bounding box as well as the
  resolution. ImageJ/Fiji read this particular tag.

Landmark widget:

- Landmarks can now be exported from the widget as CSVs

- Skeletons in the list of displayed transformations are now shown using their
  Neuron Name Service based name, rather than only a skeleton ID. This works for
  local and remote skeletons.

Tracing layer:

- Shift + Delete will now attempt to delete a node even if it is not in view.
  This is mainly useful for deleting nodes in previously visible broken
  sections.

- It's now possible to add the personal tag set to newly created nodes. Both the
  personal tag set and the new option can be configured in the Tracing section
  of the Settings Widget.

- Fallback to WebGL 1, if WebGL 2 is not available or can't be initialized
  properly. In these cases image block rendering (e.g. N5) will be unavailable.
  (Applies to image layer as well)

Tracing tool:

- Node distance measurements (icon in tracing tool bar) are now allowed also
  between nodes of different skeletons. In this case only the straight line
  distance will be displayed. Both the straight line distance and the path
  distance will be displayed for nodes of the same skeleton.

- Centering on the active node reads now the active node only once all present
  tasks (like node creation) are done, which makes centering on newly created
  nodes using 'A' center reliably on the new node rather than the parent.

- The position and ID input box on the right side of the second tool bar accepts
  now also location triplets that are delimited by space or tabs.

Miscellaneous:

- The dialog to add new annotations (F3 key) accepts now multiple annotations as
  input, separated by commas. To include a literal coma, use baslash to escape
  it: \,

- Regular view links (URL to this view): virtual nodes can now be referenced.
  Only the parent and child ID are looked at when selecting a virtual node,
  which means URLs keep working if parent or child location of a virtual node
  change.

- The initial loading of client settings is now faster, because it performs
  fewer requests.

- Each stack viewer will now show the project name by default along with the
  stack and mirror name in its title bar. This can be adjusted in the "Stack
  view" settings of the Settings Manager.

- Layer settings like opacity, blending more or filters can now be stored as
  part of the regular settings and can be defined for the regular scopes like in
  the Settings Widget (e.g. session or project). These settings are stored per
  layer type and source reference (e.g. stack ID). In order to save, restore and
  clear those settings, there are now three new buttons at the bottom of each
  layer that supports settings storage.

- The minimum zoom level can now be configured in the Settings Widget using the
  "Min zoom level" control of the "Stack view" section.

- Stack viewers can now have an optional layer offset configured. Accessible
  through the Layer Controls, it allows users to configure one or more Z steps
  from a stack space Z coordinate z1 to z2, that will cause an offset of the
  current location in XY if the move from z1 to z2 is performed by the user
  (e.g. by pressing comma or period). This can optionally be constrained by a
  location and a radius. Generally, this helps working with registration
  problems e.g. at TEM gaps.

- Client-side widget settings aren't stored by default anymore, if the widget is
  closed. The former default caused a lot of confusion, especially with the 3D
  Viewer. If widget settings should be stored, they have to be stored explicitly
  using the "Store settings" button in the widget settings panel, available by
  clicking the window icon right next to the widget title.

- Client-side widget state can now optionally store UI interaction information
  like the camera location / details in the 3D Viewer. In the widget settings
  panel (window icon in widget title bar), this can be done through the "Save
  settings & UI state" if a widget supports this. Deep links will include the UI
  state by default.

- Auto-completion should now be faster by displaying only 15 filtering results
  by default. Clicking on the "..." entry will expand the auto-completion list
  to its full length.

- Volume widget: box volumes can now be created also based on the active
  skeleton's bounding box.

- Connector table: a search filter is now available for the table that allows
  filtering across all columns.

- Global Search (looking glass icon): Neuron names are now properly displayed
  using the general naming service. This makes the naming respect global naming
  patterns.

- Connector selection: a search filter is now available for the table that allows
  filtering across all columns.

- Settings widget: adding a remote CATMAID instance without supplying an API key
  will now make CATMAID try and get the API key of the remote anonymous user.
  This makes it easy to add publicly accessible CATMAID instances, because it is
  now enough to provide the URL of the remote CATMAID instance. Additionally,
  hash characters (#) at the end of passed in URLs are now removed
  automatically.

- The user registration form fits now the overall layout better and include first
  and last name as well as the email address. Also, a link to the user
  registration form is now displayed right next to the login link in the top
  right corner, if user registration is enabled. It also allows to optionally
  require users to accept a certain set of terms and conditions, which can be
  configured through the settings variables USER_REGISTRATION_CONFIRM_TERMS and
  USER_REGISTRATION_CONFIRM_TERMS_TEXT (disabled by default).

- The overview image in the lower right corner of the stack viewer is now
  displayed by default. This behavior can be adjusted for users, projects and
  the whole instance in the Settings Widget.

- Open window: a new button "Open with active skeleton" makes it quicker to open
  a new widget with the active skeleton loaded.

- Log/history tables: the relevant data is now fetched in parallel and doesn't
  block the rest of CATMAID anymore.

- Layer settings: the color transform filter matrix input elements use now
  background colors to better indicate the meaning of rows and columns.

- Key shortcut widget: the content is now refreshed when the selected tool
  changes.

- If Caps-Lock is enabled, users now see a warning by default if they press down
  any key. This can be disabled in the Settings Widget.

- Client settings that are stored in the browser's local storage are now
  properly namespaced so that they work with multiple instances on the same
  server.

- The new settings.py setting `PROJECT_TOKEN_USER_VISIBILITY` allows to
  constrain the users that are visible to non-superuser users. If enabled, only
  users that share knowledge about the same project tokens can be seen.

- Export management command: the new option --public-deep-links allows to export
  public deep links of the selected projects.

### Bug fixes

- Cropping tool: if a single pixel past the start of a new image tile
  represented part of the outer boundary of a cropping area, this part was
  rendered only as black pixels. This is fixed now.

- Cropping tool: fix error on tool destruction when clicking on Home link

- Graph widget: fraction edge labels work again. They produced an error before.

- Graph widget: edge color updates of non-synaptic links works now properly.

- Graph widget: fix node width/height setting.

- 3D viewer: PNG exports can now be transparent again.

- 3D viewer: the default settings for orthographic mode and control lock are no
  correct (i.e. in accordance with what has been saved as default).

- 3D viewer: the scale bar is now properly initialized if orthographic mode is
  stored as default view.

- 3D viewer: fix camera movement using the mouse wheel.

- 3D viewer: the volume list is now also updated if a volume is deleted.

- 3D viewer: the landmark group list is now updated when landmark groups are
  added or deleted.

- 3D viewer: the volume visibility controls are now correctly enabled if a
  volume is made visible from another widget.

- 3D viewer: prevent accidental double loading of volumes, if the first attempt
  didn't finish before the second.

- 3D viewer: fix saving a loaded volume twice in a saved state or URL.

- 3D viewer: mesh transparency is now handled in a more robust fashion.

- 3D viewer: landmark group event handlers are now correctly unregistered,
  fixing an error in the Landmark Widget showing if a 3D Viewer was closed.

- 3D viewer: history animations can be created again.

- Volume lists (drop down menus) are now automatically refreshed if a volume is
  added, updated or removed.

- Volume manager: the "Invert" checkbox for new filter rules for input skeletons
  during volume creation is now position properly.

- Volume manager: the colors used for showing result volumes from an innervation
  query in a new 3D Viewer are now computed correctly so that they match the
  listing colors.

- Node filters: default values for extra options like merge operation,
  skeleton/name filters or invert, are now correct on repeated filter creation
  if these options were changed for the first filter.

- CSVs imported into the skeleton selection widget may contain nonexistent
  skeleton IDs, as intended.
- Skeleton bulk updates like splits or joins should now be faster on setups with
  spatial change events disabled (default).

- Connectivity widget: the rendering of large sets of input skeletons is now
  much faster.

- Connectivity widget: showing a list of displayed links ("List links" button)
  is working again.

- Connector list: shows now neuron names rather than skeleton IDs and can
  optionally include them in exported CSVs as well.

- Neuron search: row highlighting for the active skeleton works now again for
  the whole row and registers deselection properly.

- Neuron search: the active skeleton is now highlighted as soon as it part of
  the result shown in the table. Before, the row of the active skeleton wouldn't
  be highlighted after a search and only upon new selection of a skeleton.

- Tracing data importer: The catmaid_import_data management command was not
  update edge data for project-wide materialization updates if there were no
  connectors imported. This if fixed now.

- Tracing tool: a tracing data mirror server can now also be used with
  authentication.

- Tracing tool: the "More tools" menu is now properly closed when a remote data
  source is selected.

- Tracing tool: the mouse cursor icon is now initialized correctly.

- Remote tracing layers: mouse bindings are now correctly updated when a remote
  layer is added. Before this could sometimes lead to mouse clicks not been
  caught in the remote tracing layer.

- Skeleton import API: new annotations are now added to existing annotations by
  default, rather than overriding them. This can be changed by setting the
  replace_annotations parameter to true.

- Stack viewer: fix inconsistent state when removing copies of stack layers.

- Docker: when the container is stopped, all processes are now gracefully
  stopped as well. I.e. the database will be notified about an imminent
  shutdown, etc.

- Layouts: subscriptions, skeletons and options are now now properly loaded from
  tab nodes in layout specs.

- Tracing data export: management command: connector tags are now exported
  properly. Before in some cases inconsistent data was exported where either
  connectors or tags where wrongly referenced even though they were not included
  in the export.

- Split/merge dialog: both annotation lists (one for each partner) maintain now
  a height of 50% in the dialog and don't cause enlarging the dialog with long
  lists.

- Neuron navigator: require less neuron name updates when updating the active
  skeleton display.

- Node filters: the "Pruned arbor" filter works again.

- Neuron search: row highlighting for the active skeleton works now again for
  the whole row and registers deselection properly.

- Connector list: can now display connectors without links.

- Measurements table: "N presynaptic sites" column includes now by default also
  presynaptic connectors that don't have any postsynaptic link. To restore the
  previous behavior, the "Include half links/synapses" checkbox can be
  unchecked.

- Navigator tool and sub-tools like Tracing tool: the Z slider is now properly
  hidden if the image data set has only one section.

## 2020.02.15

Contributors: Chris Barnes, Andrew Champion, Stephan Gerhard, Pat Gunn, Tom Kazimiers

### Notes

- Python 3.5 is not supported anymore. Use Python 3.6, 3.7 or 3.8.

- Postgres 11 and PostGIS 2.5 is required, Postgres 12 and PostGIS 3 is
  recommended. If Postgres needs to be updated, update directly to Postgres 12.
  If both needs to be updated, update PostGIS first and run ``ALTER EXTENSION
  postgis UPDATE;`` in every database. For docker-compose setups this database
  update is performed automatically. If a replication setup is in use, the
  database configuration changes for Postgres 12. CATMAID's replication
  documentation explains what needs to be done.

- A virtualenv update is required. Before you start it, please remove some
  packages that are not needed anymore first:

  pip uninstall asgi-ipc asgi-rabbitmq

- If ASGI was set up before, make sure to install channels_rabbitmq or
  channels_redis (depending on what yous use). The older asgi_rabbitmq and
  asgi_redis packages aren't supported anymore. This also requires an update of
  the CHANNELS_LAYERS in settings.py. The channels_rabbitmq documentation for an
  example: https://github.com/CJWorkbench/channels_rabbitmq/. This variable
  isn't defined by default anymore. Therefore you likely have to replace any
  `CHANNELS_LAYERS[…] = …` with something like `CHANNELS_LAYERS = { … }`. The
  new format is (use custom credentials on any production system!):

  ```
  CHANNEL_LAYERS = {
    "default": {
        "BACKEND": "channels_rabbitmq.core.RabbitmqChannelLayer",
        "CONFIG": {
            "host": "amqp://guest:guest@127.0.0.1/asgi",
        },
    },
  }
  ```

  Also, if supervisord is in use to manage CATMAID process groups, the main
  Daphne process needs an adjustment: instead of calling `daphne` with the
  `mysite.asgi:channel_layer` parameter, use `mysite.asgi:application`. A
  complete supervisord entry would then look something like this:

  ```
  [program:catmaid-daphne]
  directory = /home/catmaid/catmaid/django/projects/
  command = /home/catmaid/catmaid/django/env/bin/daphne --unix-socket=/var/run/daphne/catmaid.sock --access-log - --proxy-headers mysite.asgi:application
  user = www-data
  stdout_logfile = /var/log/daphne/catmaid-server.log
  redirect_stderr = true
  ```

  As last step, the supervisor entry for the `daphne worker` process has to be
  removed. New types of workers can be added, but are not needed in most cases.
  The channels documentation has more information on this.

  Note, it seems to be also required to upgrade RabbitMQ to the latest version.
  Using v3.8 worked, while 3.5 didn't.

- GDAL v2 or newer is now needed. If your Ubuntu version doesn't support this
  yet, there is an official PPA:

  sudo add-apt-repository ppa:ubuntugis/ppa
  sudo apt-get update

- The next version of CATMAID will require Postgres 12 and PostGIS 3.

- The management command catmaid_populate_summary_tables is now known as
  catmaid_refresh_node_statistics.

- When enabling and disabling both history tracking and spatial update events on
  startup, advisory locks are now used. This should make the startup of parallel
  CATMAID workers more robust.

- The application of migrations 88-91 and 98-99 might take a while to complete,
  because they rewrite potentially big database table (treenode_edge, treenode,
  class_instance, and more). Therefore, make also sure that there is enough
  space available at the database storage location (25% of database data
  directory should be plenty). If no replication is used, setting the following
  Postgres options can speed up the process: `wal_level = minimal`,
  `archive_mode = off` and `max_wal_senders = 0`.

  Due to this database update data consistency and correctness was improved,
  because additional foreign key relationships have been added that were missing
  before.

- Both `configuration.py.example` and `create_configuration.py` support now the
  option `catmaid_default_enabled_tools`, which defines the list of front-end
  tools that are enabled by default for new users. The following options are
  supported: cropping, tagging, textlabel, tracing, ontology and roi. By default
  the tracing tool is now enabled for new users, because it seems in many setups
  users want to have this enabled by default.

- Back-end errors result now in actual HTTP error status codes. Third-party
  clients need possibly some adjustments to handle API errors. In case of an
  error, status 400 is returned if an input data or parameter problem, 401 for
  permission problems and 500 otherwise.

- On startup, CATMAID will now test if the output directory is accessible as
  well as if its expected folder layout is present. If expected subfolders are
  missing, they will now be created.

- Python code is now linted by flake8. The config is fairly relaxed
  (see .travis.flake8), but contributions which do not conform with the selected
  rules will fail CI checks.

- If R based tools like NBLAST or NRRD export are used, the R environment has to
  be updated, too. This can be done by calling the following management command:

  manage.py catmaid_setup_nblast_environment

### Features and enhancements

Permissions:

- If data is imported by a user, e.g. from a remote CATMAID instance, this user
  has all permissions over the imported data. If data was imported or created by
  someone else, the regular rules apply: permissions are granted if the user is
  creator, superuser or has permission over the data's creator. If user A has
  permissions over user B's data, user A will also have permission to edit user
  B's imported skeletons. This is done in order to be able to maintain the
  original creator and editor data of the imported data, should it be available.

Node filters:

- Binary split: a new toggle labeled "inclusive" allows to decide whether to
  include the split not in an upstream sub-arbor (default: true).

CLI importer:

- Performance improvement: only the skeleton summary entries of the imported
  skeletons are now created.

- Only update treenode edges and skeleton summary if treenodes were actually
  imported (rather than e.g. only volumes).

- Add --auto-name-unknown-users option, to automatically generate names for
  users that are not available from an import, but referenced in it (by ID).

CLI exporter:

- The new --annotation-annotation option allows to specify a meta-annotation
  that all exported annotations need to share transitively. If for instance all
  all top-level annotations that should be exported are annotated with
  "exportable" and "--annotation-annotation exportable" is used, only
  annotations from those annotation hierarchies marked as "exportable" will be
  exported. Without this option, all annotations are exported.

- If users should be exported, also export users of volumes.

Project statistics:

- Requests to the back-end our now performed in parallel, resulting in faster
  loading times.

- It is now possible to configure how many largest neurons should be displayed
  as well as an optional name pattern.

- The user/time action table will now also list imported nodes and imported
  cable length. These values are subtracted from the corresponding regular
  counters. If "Include imports" is unchecked, the same information that was
  displayed before this commit is shown, i.e. the regular node count and cable
  length field include the imported data.

Tracing tool:

- The tool bar button to refresh caches has been replaced with a button to open
  a context menu titled "More tools". The context menu has an entry to refresh
  cashes and a list of tracing data in other projects.

- Tracing data from other CATMAID instances (or other local projects) can now be
  added to the active stack viewer by selecting the respective remote project
  from the "More tools" menu item "Remote data". Without any remote server added
  through the Settings Widget, the current CATMAID instance will be available
  from this menu as "This server".

- To open a remote CATMAID instance at the same location as the current view,
  find the remote project in the "Remote data" section of the "More tools" menu,
  and click on "Open remote view".

- The marker type used fore remote tracing data can be configured through the
  Settings Widget in the Tracing Overlay section, option "Remote node marker". A
  ring is used by default.

- Merges will now by default respect the special annotation "stable". If a
  neuron is marked as such it will always win a merge and if both merge partners
  are marked "stable", the merge is canceled. This can be disabled by setting
  the project or instance setting "Stable join annotation" in the Tracing
  section of the Settings Widget to an empty string. The merge dialog will show
  a warning if stable merge annotations have any bearing on the merge direction.

- Fast merge mode can now optionally be applied only to neurons/fragments with
  a particular name pattern (regular expression). This can be configured in the
  Fast Merge section of the Tracing section in the Settings Widget.

- Alt + G will now select the closest node in the active skeleton. If no
  skeleton is selected, the globally closest node is select. Regular G works as
  before in the current section.

- Skeleton splitting: if a skeleton sampler was in use, a split could so far
  only be successfully executed if the split node is within a sampler domain.
  This is fixed now and sampled skeletons can now be split upstream or
  downstream of a domain as well. If split upstream, the domain will be deleted,
  because it is part of the split-off fragment.

- The default interaction mode (skeleton tracing, synapse dropping, select,
  move, import) can now be configured in the Tracing section of the Settings
  Widget. This interaction mode will be enabled when opening the Tracing tool.

Tracing overlay:

- The remote mirror CATMAID instance configuration is now taken from the central
  configuration, which can be edited in the "Other CATMAID instances" section in
  the Settings Widget. The "Read-only mirror index" settings is kept but refers
  to list elements in the central configuration list.

- Joining two skeletons without confirmation ("fast mode"), will now attach an
  annotation to the resulting skeleton that references the merged in skeleton by
  name. The name of this annotation as well as the suggested reference visible
  in the confirmation dialog have the form "Merged: <neuron-name>".

- It is now possible order loaded tracing data by skeleton size, both in
  ascending and descending order. This is useful with other node count limiting
  filters. The layer settings accessible through the blue/white box in the lower
  left corner of a stack viewer provides the "Data ordering" select box to
  change this setting. By default no ordering is applied.

- When merging a fragment that contains a sampler, it can now be merged if the
  respective skeleton doesn't need to be rerooted.

- Visibility groups can now use a generic node creator test that references
  the current user (logged in our anonymous). It is called "(self)" in the list
  of creators for all three visibility groups. This is useful to define
  visibility groups on the project or instance level that include a hiding
  pattern while guaranteeing that users see their own nodes.

- Shift + Click on a remote node from a local node (or vice versa) will now
  bring up an import preview dialog which is used as a merge preview at the same
  time. Confirming the change will import the remote skeleton and merge it at
  the selected location, works with virtual nodes.

Navigator:

- Two new buttons and a text input field on the right side of the toolbar allow
  easier handling of locations: the first icon (the map marker) is a button to
  copy the current location of the center of the view in project (physical)
  coordinates. If clicked while the Alt key is pressed, stack (pixel)
  coordinates will be copied. Both modes will copy the coordinates in the form
  "X, Y, Z" to the clipboard.

- The text input box allows to enter coordinates and other information. Pressing
  enter or clicking the angle brackets on its right side will make CATMAID try
  to interpret the text and act accordingly. The following interpretations are
  attempted: 1. `Project coordinates` of the form "X, Y, Z" and "X, Y".
  Parentheses and brackets are removed, 2. `Skeleton ID`, 3. `Location ID`
  (treenode, connector, etc.), 4. `Neuron ID`, 5. `Bookmark letter` from the
  bookmark system accessible through `;` and 6. Project coordinates from
  `CATMAID URL`. These are tested in order and whatever matches first, wins.

- Additionally, particular interpretations can be enforced by using any of the
  following prefixes "stack:", "px:", "neuron:", "skeleton:", "node:",
  "connector:", "url:" and "bookmark:". It is possible to use only the beginning
  of a prefix, i.e. "stack: 1,2,3" is the same as "st 1,2,3". This will only try
  the referenced parser. It also makes stack-coordinate parsing available, which
  is otherwise not checked for.

- Annotation lists show now also annotation IDs.

Administration:

- The catmaid_update_cache_tables management command accepts now a `--jobs=n`
  parameter, which allows it to run in parallel when set to values `n` larger one.
  By default a single process is used. This can speed up cache generation
  significantly. With the help of the option `--chunk-size=n` it is possible to
  define how many cells should be processed per CPU task. For large dataset it
  might be useful to raise the default of 10.

- The catmaid_update_cache_tables management command accepts now a
  `--depth-step=n` parameter, which makes the update process reevaluate the
  number of grid cells to look at `n` times during a single run. For instance,
  if set to 2, the upper bound of cells to look at is reevaluated when the
  process is through with half the depth dimension. In larger datasets, this can
  speed up cache generation significantly.

- The catmaid_update_cache_tables management command accepts now an optional
  ``--order`` parameter, which can be set to either "cable-asc" or "cable-desc".
  By default no order is applied.

- The group list will now also show a sortable column containing the number of
  group members. It also provides a more useful filtering option on the right.
  Clicking "Only non-user groups" will now only show groups with a name that
  isn't a username. Additionally, it is possible to filter by a minimum and
  maximum number of group members.

- Settings: add CLIENT_SETTINGS and FORCE_CLIENT_SETTINGS options so that
  an initial instance-wide client configuration can be specified.

- Setup: the create_configuration.py script will now create backups of existing
  settings.py and django.wsgi files.

Volumes:

- Volumes have now their surface area and volume associated with them as well as
  whether they are watertight. This information is visible in the Volume Manager
  widget and can be recomputed on demand if needed, using the respective button
  in the action column.

- The base unit used for the ara and volume columns can be adjusted using the
  "Reference unit" select box in the widget controls.

Neuron Search:

- Name queries can now be marked as exact, which prevents matching against parts
  of other names. This is ignored for regular expressions.

- Name queries can now be marked as case sensitive using the respective checkbox
  next to the name field. By default name queries are case insensitive.

- The search can now be further constrained to only skeletons that include at
  least partially imported fragments or to skeletons that are fully imported.

Graph widget:

- Node filters are now supported. Like in many widgets, they available through
  the funnel icon in the title bar. Only nodes that are allowed by the selected
  filters, can contribute connections and the graph. At the moment, this comes
  with a few caveats: if filters are in use, no subgraphs (e.g. axon/dendrite,
  synapse clusters) can be used. Grouping isn't available either and in
  addition, skeletons are removed from the widget if they don't comply with the
  filters. All this is likely going to chagne in future versions.

- The "Nodes" tab has now three new buttons to hide, show and remove unconnected
  nodes. Show will nodes visible that have been hidden before. Removing nodes
  will remove the skeletons/nodes completely from the widget.

- The node size specified in an imported .graphml file is now respected. This is
  useful if graph fine tuning (layout and node size) is done in other tools,
  like Gephi.

Review widget:

- The new tab "Synapse completeness" can list synaptic connector nodes don't
  have a presynaptic node associated with them as well the ones without a
  postsynaptic node.

- The Skeleton analytics tab now also lists low confidence nodes/edges with a
  confidence lower than 4. The label of each entry shows the respective
  confidence value.

Import/Export widget:

- It is now possible to import neurons from other CATMAID instances. The "Import
  from CATMAID" tab provides tools to search remote skeletons by name or
  annotation. Imported neurons can automatically be annotated with a set of
  annotations. If no annotation are provided, CATMAID will add the annotation
  "Import" to imported skeletons.

- A custom set of default annotations that will be added to imported skeletons
  can be defined through the "Default skeleton import annotations" option in the
  Settings Widget. At the moment, this is set to "Import" as well as "{source}
  upload {group}". The second annotation uses two optional placeholders, which
  are replaced by the skeleton import source reference and the user's primary
  group, respectively. Should no primary group be set, the username name is
  used.

- The original ID and source URL of all imported skeletons is tracked. This
  allows the widget to display local skeleton IDs, if the remote ID has already
  been imported from the current source URL.

- If the active skeleton is a remote skeleton (in a remote data tracing layer),
  it can now be imported by clicking the "Import active skeleton" button in the
  "Import from CATMAID" tab of the widget. Like the other import, this iwll
  first ask for confirmation with a 3D dialog.

- The NRRD export can now use the JRC2018U (unisex) target template brain space
  as target.

- The NRRD export can now export more than one skeleton at a time. All skeleton
  sources are now displayed.

- The NRRD export will now by default create a Zip file if multiple skeletons
  are exported both in a synchronous and asynchronous export.

- SWC imports can now have a user defined initial name.

Neuron navigator:

- The new button "Imported nodes" will list all imported treenodes for the
  displayed skeleton.

- The detail view of an annotation will now list the time a neuron was annotated
  next to the listed neuron name. The last time this link was edited is shown as
  well. Both columns can be used for sorting as well.

3D viewer:

- The new shading mode named "Imported fragments" will make only imported edges
  visible. The new coloring mode "Imported (green)" will highlight all imported
  fragments in green.

- Stored views (View tab > Save view) are now shared between all CATMAID
  instances, not only between all 3D Viewers like it is done now. This means
  they are also persisted on the back-end and can be retrieved at a later point.

- 3D viewer: the line width has now an upper limit of 25px to prevent crashes of
  the 3D viewer with larger values and many skeletons.

- Desmosome links can now be displayed. The color assigned in the Settings
  Widget section for desmosomes in the Tracing Overlay is used here as well.

Neuroglancer widget:

- CATMAID now includes a copy of Neuroglancer that can be accessed at
  <catmaid_base_url>/neuroglancer

- The Neurglancer widget allows to open an instance of Neuroglancer in a new
  window and its navigation (center location, zoom level) is synchronized with
  the navigation happening in CATMAID. An URL to a Neuroglancer instance containing
  the same dataset as shown in the CATMAID stack viewer needs to be provided.

- The widget's info page has a step-by-step guide on how to use it for the
  FAFB dataset

Treenode table:

- The UI elements to select active filter options like node type, confidence or
  confidence operator now havea a colored background if an active filter is
  selected. This is useful to draw more attention to the fact that leaf nodes
  are selected by default.

- Remote skeletons are now supported. They can be mixed with local skeletons.

- A new column "i" represents whether or not a particular treenode was imported.
  This information is loaded separately, parallel to the regular information.
  Which, is why initially "…" is shown. If a node wasn't imported, the field is
  empty. If it was imported, "Y" is shown.

Morphology plot:

- Two new center computation modes have been added: Tagged node closest to root,
  Tagged node most distant from root. Both use the tag input field to the right
  of the center mode selector. Either pressing enter or Redraw after a tag
  change will recompute the plot. If no node is found with the respective tag,
  the root is used and a warning is displayed.

- It is now possible to select the interpolation mode of the plot. So far the
  plotted data was always interpolated with a basis spline. This isn't
  necessarily what is required for a particular plot, e.g. if the sample values
  have to be intersected. To allow this, a drop-down menu with the following
  interpolation options has been added: basis spline, linear, cardinal spline,
  monotone, step before and step after.

Spaces:

- Users with the new "can_fork" permission have a new user menu entry in the
  upper right corner: "Create own space". This allows to create a personal copy
  of a project, without any tracing data. By default, all meshes/volumes are
  copied to the new space, which can be disabled in the creation dialog.

Miscellaneous:

- The active project title is now shown in the window title.

- There is a new menu item named "User info" in the menu displayed when hovering
  the mouse cursor over the user's name in the upper right corner. When clicked,
  it will show the basic information on a user: name, username, user id, primary
  group and color.

- Projects can now be kept open if all last stack-viewers are closed. To not
  automatically close the open project with the last stack-viewer, uncheck the
  "Project closes with last stack viewer" option in the Settings Widget.

- Neuron similarity widget: besides a regular arithmetic mean, the geometric
  mean is now an additional option for how to combine (normalized) forward and
  reverse scores.

- Neuron similarity detail widget: make CSV export of object IDs and names
  configurable.

- Retrieving review information is now faster for bigger skeletons.

- Name search: the speed of search queries is now improved.

- Selection table: the summary info button now shows also the number of imported
  nodes within the selected skeletons.

- Neuron search: search fields will now expand if their content is bigger than
  the default size. Also copied fields don't contain the content of the source
  field anymore.

- A CATMAID deep-link URL can now include the layout that should be displayed
  using the `layout` parameter. It takes a layout specification as it is used in
  the Settings Widget and the Layout menu.

- The speed of bulk operations on skeletons has changed (e.g. splitting, joins,
  reroot).

- Settings widget: it is now possible to clear both front-end and back-end
  settings through the "Clear settings" button. It will ask for confirmation and
  whether both front-end and back-end settings should be cleared.

- The top toolbar of the web UI won't add line breaks anymore if only little
  horizontal space is available. The part of the toolbar that contains the
  widget buttons for the selected tool will shrink instead. Only elements that
  fit the available width are displayed there now. Invisible items are not a
  problem, because all widgets can be reached through the "Open Widget" dialog
  or Ctrl + Space.

- Potential WebGL performance problems are now detected when stacks and stack
  groups are loaded. If problems are expected by the browser, a warning is
  shown.

- Spatial update worker: cache cells are not queued for updates anymore if the
  source project of a spatial event doesn't have any caches.

- Data views: add option "show_empty_projects" to simple project list data view.
  It is false by default and can be turned on to show empty projects, including
  the classification dummy project.

- Project statistics: clicking the "User analytics" button with user selected
  will open the respective user analytics views for all of them (max. the first
  three).

### Bug fixes

- Connector list: dates are now display correctly.

- Tracing tool: don't allow moving nodes in select-only mode.

- Tracing layer: merged-in single nodes will now also have their name remembered
  as a new annotation in a join if their name doesn't follow the default pattern
  "neuron <number>".

- Project importer: the UNIX "glob" filter pattern that can be used to filter
  imported projects is now also applied to imports from URLs and files.

- Nblast widget: store tangent neighbor count specified in UI for scoring matrix
  imported from CSV.

- Celery can now be restarted again without restarting all of CATMAID.

- Connectivity widget: fix error showing when doing many subsequent Refresh
  button clicks.

- 3D viewer: the handling of intersecting transparent objects has improved and
  works like expected in most situations.

- Synapse plot: a missing skeleton source interface method was added, making it
  now possible to also remove skeletons from the widget.

- Synapse plot: skeletons can now be added to the widget again. This was
  temporarily broken for CATMAID instances using a sub-folder in their URL.

- Management command "catmaid_find_node_provider_config" to generate
  NODE_PROVIDERS configurations for the `settings.py` file:The default value for
  the "--orientation" parameter is now "xy". It was accidentally "xz" before.

- Graph widget: pressing the Delete key with a node selected in an active Graph
  Widget will now ask for the removal of the node from the graph, not anymore
  whether the active node should be deleted completely.

- Graph widget: showing fractions of inbound/outbound fractions of connections
  as edge labels works again.

- Graph widget: refreshing a graph with undirected edges (e.g. sub-graphs like
  axon/dendrite split, desmosomes, etc.) doesn't lead to suddenly appearing
  arrow heads.

- Graph widget: undirected links like desmosomes will now only appear once
  between two nodes. They would be shown twice before, once for each of the
  partners being the "source" or "target".

- Graph widget: apply currently selected layout after graph update. This fixes
  occasional fall-backs to the force-directed layout.

- SWC skeleton import: if `force = true`, treenodes of a replaced skeleton are
  now correctly removed on a successful import.

- CLI Importer: creating unknown users manually works now as expected.

- Node filters: the application of node filters with rules applied in an
  intersected fashion is fixed now and the filtered result of all skeletons is
  shown.

- Spatial update notifications: only try to update the database configuration if
  the database isn't running as a database replica.

- Synapse plot: fix read-out of settings input fields.

- Connectivity matrix: don't raise an error in "fraction" display mode on a
  widget refresh (e.g. caused by a neuron name update).

- Connectivity matrix: don't show error when enabling "fractions" display
  without neurons being loaded.

- Connectivity widget: fix error caused by quickly refreshing the table
  successively.

- Graph widget: fix error caused by quickly refreshing the graph successively.

- Neuron navigator: fix name display after rename of neuron.

- Neuron search: the tab key focus order within one widget is now maintained if
  multiple search windows are open.

- Neuron search: sort results ascending by name by default and keep the sort
  order through table redraws.

- Settings widget: the width of multiline select elements (e.g. annotation based
  neuron naming) is now adjusted automatically to fit the content.

- 3D Viewer: fix skeleton vs. name CSV in "Synapses as CSV" export.

- 3D Viewer: fix accidental hiding of soma node sphere when hiding radius
  meshes. This happened if the node tagged 'soma' wasn't the root node. Now the
  test for whether to hide radius meshes for a node now requires that the node
  isn't tagged with 'soma', which is more robust than root node alone.

- Measurement table: fix CSV export for aggregated multi-fragment results.
