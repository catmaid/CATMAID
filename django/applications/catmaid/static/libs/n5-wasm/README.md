## Build instructions

n5-wasm can be built simply with [wasm-pack](https://github.com/rustwasm/wasm-pack).

```sh
git clone https://github.com/aschampion/n5-wasm.git
cd n5-wasm
wasm-pack build --target no-modules --release
echo "self.n5_wasm = wasm_bindgen;" >> pkg/n5_wasm.js
cp pkg/n5_wasm_bg.wasm $CATMAID_PATH/django/applications/catmaid/static/libs/n5-wasm
cp pkg/n5_wasm.js $CATMAID_PATH/django/applications/catmaid/static/libs/n5-wasm
```

CATMAID needs `N5HTTPFetch.with_request_init()` to cancel block requests and to
give them a fetch priority, and fetch options for `N5HTTPFetch.open()` to send
credentials to mirrors that need them (n5-wasm commit 4a36880 or newer).
