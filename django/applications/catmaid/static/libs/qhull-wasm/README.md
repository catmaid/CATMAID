## qhull-wasm

[Qhull](http://www.qhull.org) (the reentrant `libqhull_r`, v8.1-alpha6)
compiled to WebAssembly, taken from the npm package
[qhull-wasm](https://github.com/magland/qhull-wasm) 0.0.1. CATMAID uses it for
the Delaunay triangulation of alpha shapes (`CATMAID.Qhull` in
`libs/catmaid/volumes.js`). If it can't be loaded, the slower triangulation in
`libs/geometry` is used.

Only the Emscripten output is used: `dist/qhull.mjs`, renamed to `qhull.js`
(an ES module, loaded with a dynamic `import()`), and `dist/qhull.wasm`. The
package's JavaScript API in `src/qhull.mjs` isn't used, `CATMAID.Qhull` calls
the exported `qhw_run` function itself. `LICENSE` (MIT) is the license of
qhull-wasm, `LICENSE-QHULL.txt` the one of Qhull.

## Update

```sh
npm pack qhull-wasm@<version>
tar xzf qhull-wasm-<version>.tgz
cp package/dist/qhull.mjs $CATMAID_PATH/django/applications/catmaid/static/libs/qhull-wasm/qhull.js
cp package/dist/qhull.wasm package/LICENSE package/LICENSE-QHULL.txt \
   $CATMAID_PATH/django/applications/catmaid/static/libs/qhull-wasm/
```

Check that `qhw_run` and its result layout in `package/src/qhull_wasm.c` haven't
changed.
