let wasm_bindgen = (function(exports) {
    let script_src;
    if (typeof document !== 'undefined' && document.currentScript !== null) {
        script_src = new URL(document.currentScript.src, location.href).toString();
    }

    class DatasetAttributes {
        static __wrap(ptr) {
            const obj = Object.create(DatasetAttributes.prototype);
            obj.__wbg_ptr = ptr;
            DatasetAttributesFinalization.register(obj, obj.__wbg_ptr, obj);
            return obj;
        }
        __destroy_into_raw() {
            const ptr = this.__wbg_ptr;
            this.__wbg_ptr = 0;
            DatasetAttributesFinalization.unregister(this);
            return ptr;
        }
        free() {
            const ptr = this.__destroy_into_raw();
            wasm.__wbg_datasetattributes_free(ptr, 0);
        }
        /**
         * @param {any} js
         * @returns {DatasetAttributes}
         */
        static from_json(js) {
            const ret = wasm.datasetattributes_from_json(js);
            return DatasetAttributes.__wrap(ret);
        }
        /**
         * Get the total number of elements possible in a block.
         * @returns {number}
         */
        get_block_num_elements() {
            const ret = wasm.datasetattributes_get_block_num_elements(this.__wbg_ptr);
            return ret >>> 0;
        }
        /**
         * @returns {Uint32Array}
         */
        get_block_size() {
            const ret = wasm.datasetattributes_get_block_size(this.__wbg_ptr);
            var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * @returns {string}
         */
        get_compression() {
            let deferred1_0;
            let deferred1_1;
            try {
                const ret = wasm.datasetattributes_get_compression(this.__wbg_ptr);
                deferred1_0 = ret[0];
                deferred1_1 = ret[1];
                return getStringFromWasm0(ret[0], ret[1]);
            } finally {
                wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
            }
        }
        /**
         * @returns {string}
         */
        get_data_type() {
            let deferred1_0;
            let deferred1_1;
            try {
                const ret = wasm.datasetattributes_get_data_type(this.__wbg_ptr);
                deferred1_0 = ret[0];
                deferred1_1 = ret[1];
                return getStringFromWasm0(ret[0], ret[1]);
            } finally {
                wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
            }
        }
        /**
         * @returns {BigUint64Array}
         */
        get_dimensions() {
            const ret = wasm.datasetattributes_get_dimensions(this.__wbg_ptr);
            var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * @returns {number}
         */
        get_ndim() {
            const ret = wasm.datasetattributes_get_ndim(this.__wbg_ptr);
            return ret >>> 0;
        }
        /**
         * Get the total number of elements possible given the dimensions.
         * @returns {number}
         */
        get_num_elements() {
            const ret = wasm.datasetattributes_get_num_elements(this.__wbg_ptr);
            return ret >>> 0;
        }
        /**
         * @returns {any}
         */
        to_json() {
            const ret = wasm.datasetattributes_to_json(this.__wbg_ptr);
            return ret;
        }
    }
    if (Symbol.dispose) DatasetAttributes.prototype[Symbol.dispose] = DatasetAttributes.prototype.free;
    exports.DatasetAttributes = DatasetAttributes;

    class N5HTTPFetch {
        static __wrap(ptr) {
            const obj = Object.create(N5HTTPFetch.prototype);
            obj.__wbg_ptr = ptr;
            N5HTTPFetchFinalization.register(obj, obj.__wbg_ptr, obj);
            return obj;
        }
        __destroy_into_raw() {
            const ptr = this.__wbg_ptr;
            this.__wbg_ptr = 0;
            N5HTTPFetchFinalization.unregister(this);
            return ptr;
        }
        free() {
            const ptr = this.__destroy_into_raw();
            wasm.__wbg_n5httpfetch_free(ptr, 0);
        }
        /**
         * @param {string} path_name
         * @param {DatasetAttributes} data_attrs
         * @param {BigUint64Array | bigint[]} grid_position
         * @returns {Promise<any>}
         */
        block_etag(path_name, data_attrs, grid_position) {
            _assertClass(data_attrs, DatasetAttributes);
            let ptr0, len0, ptr1, len1;
            try {
                ptr0 = passStringToWasm0(path_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray64ToWasm0(grid_position, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
                throw e;
            }
            const ret = wasm.n5httpfetch_block_etag(this.__wbg_ptr, ptr0, len0, data_attrs.__wbg_ptr, ptr1, len1);
            return ret;
        }
        /**
         * @param {string} path_name
         * @returns {Promise<any>}
         */
        dataset_exists(path_name) {
            const ptr0 = passStringToWasm0(path_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.n5httpfetch_dataset_exists(this.__wbg_ptr, ptr0, len0);
            return ret;
        }
        /**
         * @param {string} path_name
         * @returns {Promise<any>}
         */
        exists(path_name) {
            const ptr0 = passStringToWasm0(path_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.n5httpfetch_exists(this.__wbg_ptr, ptr0, len0);
            return ret;
        }
        /**
         * @param {string} path_name
         * @returns {Promise<any>}
         */
        get_dataset_attributes(path_name) {
            const ptr0 = passStringToWasm0(path_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.n5httpfetch_get_dataset_attributes(this.__wbg_ptr, ptr0, len0);
            return ret;
        }
        /**
         * @returns {Promise<any>}
         */
        get_version() {
            const ret = wasm.n5httpfetch_get_version(this.__wbg_ptr);
            return ret;
        }
        /**
         * @param {string} path_name
         * @returns {Promise<any>}
         */
        list_attributes(path_name) {
            const ptr0 = passStringToWasm0(path_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.n5httpfetch_list_attributes(this.__wbg_ptr, ptr0, len0);
            return ret;
        }
        /**
         * Open the N5 container at the passed in URL. The optional fetch
         * options are used for all requests of this reader, including the
         * version check. For instance `{credentials: 'include'}` sends cookies
         * and HTTP authentication to servers that need them.
         * @param {string} base_path
         * @param {any | null} [request_init]
         * @returns {Promise<any>}
         */
        static open(base_path, request_init) {
            const ptr0 = passStringToWasm0(base_path, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.n5httpfetch_open(ptr0, len0, isLikeNone(request_init) ? 0 : addToExternrefTable0(request_init));
            return ret;
        }
        /**
         * @param {string} path_name
         * @param {DatasetAttributes} data_attrs
         * @param {BigUint64Array | bigint[]} grid_position
         * @returns {Promise<any>}
         */
        read_block(path_name, data_attrs, grid_position) {
            _assertClass(data_attrs, DatasetAttributes);
            let ptr0, len0, ptr1, len1;
            try {
                ptr0 = passStringToWasm0(path_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray64ToWasm0(grid_position, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
                throw e;
            }
            const ret = wasm.n5httpfetch_read_block(this.__wbg_ptr, ptr0, len0, data_attrs.__wbg_ptr, ptr1, len1);
            return ret;
        }
        /**
         * @param {string} path_name
         * @param {DatasetAttributes} data_attrs
         * @param {BigUint64Array | bigint[]} grid_position
         * @returns {Promise<any>}
         */
        read_block_with_etag(path_name, data_attrs, grid_position) {
            _assertClass(data_attrs, DatasetAttributes);
            let ptr0, len0, ptr1, len1;
            try {
                ptr0 = passStringToWasm0(path_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray64ToWasm0(grid_position, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
                throw e;
            }
            const ret = wasm.n5httpfetch_read_block_with_etag(this.__wbg_ptr, ptr0, len0, data_attrs.__wbg_ptr, ptr1, len1);
            return ret;
        }
        /**
         * Get a copy of this reader whose requests use the passed in fetch
         * options in addition to the reader's options. This allows for instance
         * to cancel block requests with an `AbortSignal` (`{signal}`) or to give
         * the browser a priority hint (`{priority: 'low'}`). Request futures
         * don't reference the reader, so the copy can be freed right after use.
         * @param {any} request_init
         * @returns {N5HTTPFetch}
         */
        with_request_init(request_init) {
            const ret = wasm.n5httpfetch_with_request_init(this.__wbg_ptr, request_init);
            return N5HTTPFetch.__wrap(ret);
        }
    }
    if (Symbol.dispose) N5HTTPFetch.prototype[Symbol.dispose] = N5HTTPFetch.prototype.free;
    exports.N5HTTPFetch = N5HTTPFetch;

    class VecDataBlockFLOAT32 {
        static __wrap(ptr) {
            const obj = Object.create(VecDataBlockFLOAT32.prototype);
            obj.__wbg_ptr = ptr;
            VecDataBlockFLOAT32Finalization.register(obj, obj.__wbg_ptr, obj);
            return obj;
        }
        __destroy_into_raw() {
            const ptr = this.__wbg_ptr;
            this.__wbg_ptr = 0;
            VecDataBlockFLOAT32Finalization.unregister(this);
            return ptr;
        }
        free() {
            const ptr = this.__destroy_into_raw();
            wasm.__wbg_vecdatablockfloat32_free(ptr, 0);
        }
        /**
         * Serialize this block in the N5 block format (header and
         * compressed data), using the compression of the dataset.
         * @param {DatasetAttributes} data_attrs
         * @returns {Uint8Array}
         */
        encode(data_attrs) {
            _assertClass(data_attrs, DatasetAttributes);
            const ret = wasm.vecdatablockfloat32_encode(this.__wbg_ptr, data_attrs.__wbg_ptr);
            if (ret[3]) {
                throw takeFromExternrefTable0(ret[2]);
            }
            var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            return v1;
        }
        /**
         * @returns {Float32Array}
         */
        get_data() {
            const ret = wasm.vecdatablockfloat32_get_data(this.__wbg_ptr);
            var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * @returns {string | undefined}
         */
        get_etag() {
            const ret = wasm.vecdatablockfloat32_get_etag(this.__wbg_ptr);
            let v1;
            if (ret[0] !== 0) {
                v1 = getStringFromWasm0(ret[0], ret[1]);
                wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            }
            return v1;
        }
        /**
         * @returns {BigUint64Array}
         */
        get_grid_position() {
            const ret = wasm.vecdatablockfloat32_get_grid_position(this.__wbg_ptr);
            var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * @returns {number}
         */
        get_num_elements() {
            const ret = wasm.vecdatablockfloat32_get_num_elements(this.__wbg_ptr);
            return ret >>> 0;
        }
        /**
         * @returns {Uint32Array}
         */
        get_size() {
            const ret = wasm.vecdatablockfloat32_get_size(this.__wbg_ptr);
            var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * @returns {Float32Array}
         */
        into_data() {
            const ptr = this.__destroy_into_raw();
            const ret = wasm.vecdatablockfloat32_into_data(ptr);
            var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * Create a block from data in N5 order (first dimension varies
         * fastest), e.g. to encode it with `encode()`.
         * @param {Uint32Array | number[]} size
         * @param {BigUint64Array | bigint[]} grid_position
         * @param {Float32Array | number[]} data
         */
        constructor(size, grid_position, data) {
            let ptr0, len0, ptr1, len1, ptr2, len2;
            try {
                ptr0 = passArray32ToWasm0(size, wasm.__wbindgen_malloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray64ToWasm0(grid_position, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
                ptr2 = passArrayF32ToWasm0(data, wasm.__wbindgen_malloc);
                len2 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
                throw e;
            }
            const ret = wasm.vecdatablockfloat32_new(ptr0, len0, ptr1, len1, ptr2, len2);
            if (ret[2]) {
                throw takeFromExternrefTable0(ret[1]);
            }
            this.__wbg_ptr = ret[0];
            VecDataBlockFLOAT32Finalization.register(this, this.__wbg_ptr, this);
            return this;
        }
    }
    if (Symbol.dispose) VecDataBlockFLOAT32.prototype[Symbol.dispose] = VecDataBlockFLOAT32.prototype.free;
    exports.VecDataBlockFLOAT32 = VecDataBlockFLOAT32;

    class VecDataBlockFLOAT64 {
        static __wrap(ptr) {
            const obj = Object.create(VecDataBlockFLOAT64.prototype);
            obj.__wbg_ptr = ptr;
            VecDataBlockFLOAT64Finalization.register(obj, obj.__wbg_ptr, obj);
            return obj;
        }
        __destroy_into_raw() {
            const ptr = this.__wbg_ptr;
            this.__wbg_ptr = 0;
            VecDataBlockFLOAT64Finalization.unregister(this);
            return ptr;
        }
        free() {
            const ptr = this.__destroy_into_raw();
            wasm.__wbg_vecdatablockfloat64_free(ptr, 0);
        }
        /**
         * Serialize this block in the N5 block format (header and
         * compressed data), using the compression of the dataset.
         * @param {DatasetAttributes} data_attrs
         * @returns {Uint8Array}
         */
        encode(data_attrs) {
            _assertClass(data_attrs, DatasetAttributes);
            const ret = wasm.vecdatablockfloat64_encode(this.__wbg_ptr, data_attrs.__wbg_ptr);
            if (ret[3]) {
                throw takeFromExternrefTable0(ret[2]);
            }
            var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            return v1;
        }
        /**
         * @returns {Float64Array}
         */
        get_data() {
            const ret = wasm.vecdatablockfloat64_get_data(this.__wbg_ptr);
            var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * @returns {string | undefined}
         */
        get_etag() {
            const ret = wasm.vecdatablockfloat64_get_etag(this.__wbg_ptr);
            let v1;
            if (ret[0] !== 0) {
                v1 = getStringFromWasm0(ret[0], ret[1]);
                wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            }
            return v1;
        }
        /**
         * @returns {BigUint64Array}
         */
        get_grid_position() {
            const ret = wasm.vecdatablockfloat64_get_grid_position(this.__wbg_ptr);
            var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * @returns {number}
         */
        get_num_elements() {
            const ret = wasm.vecdatablockfloat64_get_num_elements(this.__wbg_ptr);
            return ret >>> 0;
        }
        /**
         * @returns {Uint32Array}
         */
        get_size() {
            const ret = wasm.vecdatablockfloat64_get_size(this.__wbg_ptr);
            var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * @returns {Float64Array}
         */
        into_data() {
            const ptr = this.__destroy_into_raw();
            const ret = wasm.vecdatablockfloat64_into_data(ptr);
            var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * Create a block from data in N5 order (first dimension varies
         * fastest), e.g. to encode it with `encode()`.
         * @param {Uint32Array | number[]} size
         * @param {BigUint64Array | bigint[]} grid_position
         * @param {Float64Array | number[]} data
         */
        constructor(size, grid_position, data) {
            let ptr0, len0, ptr1, len1, ptr2, len2;
            try {
                ptr0 = passArray32ToWasm0(size, wasm.__wbindgen_malloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray64ToWasm0(grid_position, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
                ptr2 = passArrayF64ToWasm0(data, wasm.__wbindgen_malloc);
                len2 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
                throw e;
            }
            const ret = wasm.vecdatablockfloat64_new(ptr0, len0, ptr1, len1, ptr2, len2);
            if (ret[2]) {
                throw takeFromExternrefTable0(ret[1]);
            }
            this.__wbg_ptr = ret[0];
            VecDataBlockFLOAT64Finalization.register(this, this.__wbg_ptr, this);
            return this;
        }
    }
    if (Symbol.dispose) VecDataBlockFLOAT64.prototype[Symbol.dispose] = VecDataBlockFLOAT64.prototype.free;
    exports.VecDataBlockFLOAT64 = VecDataBlockFLOAT64;

    class VecDataBlockINT16 {
        static __wrap(ptr) {
            const obj = Object.create(VecDataBlockINT16.prototype);
            obj.__wbg_ptr = ptr;
            VecDataBlockINT16Finalization.register(obj, obj.__wbg_ptr, obj);
            return obj;
        }
        __destroy_into_raw() {
            const ptr = this.__wbg_ptr;
            this.__wbg_ptr = 0;
            VecDataBlockINT16Finalization.unregister(this);
            return ptr;
        }
        free() {
            const ptr = this.__destroy_into_raw();
            wasm.__wbg_vecdatablockint16_free(ptr, 0);
        }
        /**
         * Serialize this block in the N5 block format (header and
         * compressed data), using the compression of the dataset.
         * @param {DatasetAttributes} data_attrs
         * @returns {Uint8Array}
         */
        encode(data_attrs) {
            _assertClass(data_attrs, DatasetAttributes);
            const ret = wasm.vecdatablockint16_encode(this.__wbg_ptr, data_attrs.__wbg_ptr);
            if (ret[3]) {
                throw takeFromExternrefTable0(ret[2]);
            }
            var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            return v1;
        }
        /**
         * @returns {Int16Array}
         */
        get_data() {
            const ret = wasm.vecdatablockint16_get_data(this.__wbg_ptr);
            var v1 = getArrayI16FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 2, 2);
            return v1;
        }
        /**
         * @returns {string | undefined}
         */
        get_etag() {
            const ret = wasm.vecdatablockint16_get_etag(this.__wbg_ptr);
            let v1;
            if (ret[0] !== 0) {
                v1 = getStringFromWasm0(ret[0], ret[1]);
                wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            }
            return v1;
        }
        /**
         * @returns {BigUint64Array}
         */
        get_grid_position() {
            const ret = wasm.vecdatablockint16_get_grid_position(this.__wbg_ptr);
            var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * @returns {number}
         */
        get_num_elements() {
            const ret = wasm.vecdatablockint16_get_num_elements(this.__wbg_ptr);
            return ret >>> 0;
        }
        /**
         * @returns {Uint32Array}
         */
        get_size() {
            const ret = wasm.vecdatablockint16_get_size(this.__wbg_ptr);
            var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * @returns {Int16Array}
         */
        into_data() {
            const ptr = this.__destroy_into_raw();
            const ret = wasm.vecdatablockint16_into_data(ptr);
            var v1 = getArrayI16FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 2, 2);
            return v1;
        }
        /**
         * Create a block from data in N5 order (first dimension varies
         * fastest), e.g. to encode it with `encode()`.
         * @param {Uint32Array | number[]} size
         * @param {BigUint64Array | bigint[]} grid_position
         * @param {Int16Array | number[]} data
         */
        constructor(size, grid_position, data) {
            let ptr0, len0, ptr1, len1, ptr2, len2;
            try {
                ptr0 = passArray32ToWasm0(size, wasm.__wbindgen_malloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray64ToWasm0(grid_position, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
                ptr2 = passArray16ToWasm0(data, wasm.__wbindgen_malloc);
                len2 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 2, 2); }
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
                throw e;
            }
            const ret = wasm.vecdatablockint16_new(ptr0, len0, ptr1, len1, ptr2, len2);
            if (ret[2]) {
                throw takeFromExternrefTable0(ret[1]);
            }
            this.__wbg_ptr = ret[0];
            VecDataBlockINT16Finalization.register(this, this.__wbg_ptr, this);
            return this;
        }
    }
    if (Symbol.dispose) VecDataBlockINT16.prototype[Symbol.dispose] = VecDataBlockINT16.prototype.free;
    exports.VecDataBlockINT16 = VecDataBlockINT16;

    class VecDataBlockINT32 {
        static __wrap(ptr) {
            const obj = Object.create(VecDataBlockINT32.prototype);
            obj.__wbg_ptr = ptr;
            VecDataBlockINT32Finalization.register(obj, obj.__wbg_ptr, obj);
            return obj;
        }
        __destroy_into_raw() {
            const ptr = this.__wbg_ptr;
            this.__wbg_ptr = 0;
            VecDataBlockINT32Finalization.unregister(this);
            return ptr;
        }
        free() {
            const ptr = this.__destroy_into_raw();
            wasm.__wbg_vecdatablockint32_free(ptr, 0);
        }
        /**
         * Serialize this block in the N5 block format (header and
         * compressed data), using the compression of the dataset.
         * @param {DatasetAttributes} data_attrs
         * @returns {Uint8Array}
         */
        encode(data_attrs) {
            _assertClass(data_attrs, DatasetAttributes);
            const ret = wasm.vecdatablockint32_encode(this.__wbg_ptr, data_attrs.__wbg_ptr);
            if (ret[3]) {
                throw takeFromExternrefTable0(ret[2]);
            }
            var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            return v1;
        }
        /**
         * @returns {Int32Array}
         */
        get_data() {
            const ret = wasm.vecdatablockint32_get_data(this.__wbg_ptr);
            var v1 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * @returns {string | undefined}
         */
        get_etag() {
            const ret = wasm.vecdatablockint32_get_etag(this.__wbg_ptr);
            let v1;
            if (ret[0] !== 0) {
                v1 = getStringFromWasm0(ret[0], ret[1]);
                wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            }
            return v1;
        }
        /**
         * @returns {BigUint64Array}
         */
        get_grid_position() {
            const ret = wasm.vecdatablockint32_get_grid_position(this.__wbg_ptr);
            var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * @returns {number}
         */
        get_num_elements() {
            const ret = wasm.vecdatablockint32_get_num_elements(this.__wbg_ptr);
            return ret >>> 0;
        }
        /**
         * @returns {Uint32Array}
         */
        get_size() {
            const ret = wasm.vecdatablockint32_get_size(this.__wbg_ptr);
            var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * @returns {Int32Array}
         */
        into_data() {
            const ptr = this.__destroy_into_raw();
            const ret = wasm.vecdatablockint32_into_data(ptr);
            var v1 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * Create a block from data in N5 order (first dimension varies
         * fastest), e.g. to encode it with `encode()`.
         * @param {Uint32Array | number[]} size
         * @param {BigUint64Array | bigint[]} grid_position
         * @param {Int32Array | number[]} data
         */
        constructor(size, grid_position, data) {
            let ptr0, len0, ptr1, len1, ptr2, len2;
            try {
                ptr0 = passArray32ToWasm0(size, wasm.__wbindgen_malloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray64ToWasm0(grid_position, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
                ptr2 = passArray32ToWasm0(data, wasm.__wbindgen_malloc);
                len2 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
                throw e;
            }
            const ret = wasm.vecdatablockint32_new(ptr0, len0, ptr1, len1, ptr2, len2);
            if (ret[2]) {
                throw takeFromExternrefTable0(ret[1]);
            }
            this.__wbg_ptr = ret[0];
            VecDataBlockINT32Finalization.register(this, this.__wbg_ptr, this);
            return this;
        }
    }
    if (Symbol.dispose) VecDataBlockINT32.prototype[Symbol.dispose] = VecDataBlockINT32.prototype.free;
    exports.VecDataBlockINT32 = VecDataBlockINT32;

    class VecDataBlockINT64 {
        static __wrap(ptr) {
            const obj = Object.create(VecDataBlockINT64.prototype);
            obj.__wbg_ptr = ptr;
            VecDataBlockINT64Finalization.register(obj, obj.__wbg_ptr, obj);
            return obj;
        }
        __destroy_into_raw() {
            const ptr = this.__wbg_ptr;
            this.__wbg_ptr = 0;
            VecDataBlockINT64Finalization.unregister(this);
            return ptr;
        }
        free() {
            const ptr = this.__destroy_into_raw();
            wasm.__wbg_vecdatablockint64_free(ptr, 0);
        }
        /**
         * Serialize this block in the N5 block format (header and
         * compressed data), using the compression of the dataset.
         * @param {DatasetAttributes} data_attrs
         * @returns {Uint8Array}
         */
        encode(data_attrs) {
            _assertClass(data_attrs, DatasetAttributes);
            const ret = wasm.vecdatablockint64_encode(this.__wbg_ptr, data_attrs.__wbg_ptr);
            if (ret[3]) {
                throw takeFromExternrefTable0(ret[2]);
            }
            var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            return v1;
        }
        /**
         * @returns {BigInt64Array}
         */
        get_data() {
            const ret = wasm.vecdatablockint64_get_data(this.__wbg_ptr);
            var v1 = getArrayI64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * @returns {string | undefined}
         */
        get_etag() {
            const ret = wasm.vecdatablockint64_get_etag(this.__wbg_ptr);
            let v1;
            if (ret[0] !== 0) {
                v1 = getStringFromWasm0(ret[0], ret[1]);
                wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            }
            return v1;
        }
        /**
         * @returns {BigUint64Array}
         */
        get_grid_position() {
            const ret = wasm.vecdatablockint64_get_grid_position(this.__wbg_ptr);
            var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * @returns {number}
         */
        get_num_elements() {
            const ret = wasm.vecdatablockint64_get_num_elements(this.__wbg_ptr);
            return ret >>> 0;
        }
        /**
         * @returns {Uint32Array}
         */
        get_size() {
            const ret = wasm.vecdatablockint64_get_size(this.__wbg_ptr);
            var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * @returns {BigInt64Array}
         */
        into_data() {
            const ptr = this.__destroy_into_raw();
            const ret = wasm.vecdatablockint64_into_data(ptr);
            var v1 = getArrayI64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * Create a block from data in N5 order (first dimension varies
         * fastest), e.g. to encode it with `encode()`.
         * @param {Uint32Array | number[]} size
         * @param {BigUint64Array | bigint[]} grid_position
         * @param {BigInt64Array | bigint[]} data
         */
        constructor(size, grid_position, data) {
            let ptr0, len0, ptr1, len1, ptr2, len2;
            try {
                ptr0 = passArray32ToWasm0(size, wasm.__wbindgen_malloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray64ToWasm0(grid_position, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
                ptr2 = passArray64ToWasm0(data, wasm.__wbindgen_malloc);
                len2 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
                throw e;
            }
            const ret = wasm.vecdatablockint64_new(ptr0, len0, ptr1, len1, ptr2, len2);
            if (ret[2]) {
                throw takeFromExternrefTable0(ret[1]);
            }
            this.__wbg_ptr = ret[0];
            VecDataBlockINT64Finalization.register(this, this.__wbg_ptr, this);
            return this;
        }
    }
    if (Symbol.dispose) VecDataBlockINT64.prototype[Symbol.dispose] = VecDataBlockINT64.prototype.free;
    exports.VecDataBlockINT64 = VecDataBlockINT64;

    class VecDataBlockINT8 {
        static __wrap(ptr) {
            const obj = Object.create(VecDataBlockINT8.prototype);
            obj.__wbg_ptr = ptr;
            VecDataBlockINT8Finalization.register(obj, obj.__wbg_ptr, obj);
            return obj;
        }
        __destroy_into_raw() {
            const ptr = this.__wbg_ptr;
            this.__wbg_ptr = 0;
            VecDataBlockINT8Finalization.unregister(this);
            return ptr;
        }
        free() {
            const ptr = this.__destroy_into_raw();
            wasm.__wbg_vecdatablockint8_free(ptr, 0);
        }
        /**
         * Serialize this block in the N5 block format (header and
         * compressed data), using the compression of the dataset.
         * @param {DatasetAttributes} data_attrs
         * @returns {Uint8Array}
         */
        encode(data_attrs) {
            _assertClass(data_attrs, DatasetAttributes);
            const ret = wasm.vecdatablockint8_encode(this.__wbg_ptr, data_attrs.__wbg_ptr);
            if (ret[3]) {
                throw takeFromExternrefTable0(ret[2]);
            }
            var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            return v1;
        }
        /**
         * @returns {Int8Array}
         */
        get_data() {
            const ret = wasm.vecdatablockint8_get_data(this.__wbg_ptr);
            var v1 = getArrayI8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            return v1;
        }
        /**
         * @returns {string | undefined}
         */
        get_etag() {
            const ret = wasm.vecdatablockint8_get_etag(this.__wbg_ptr);
            let v1;
            if (ret[0] !== 0) {
                v1 = getStringFromWasm0(ret[0], ret[1]);
                wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            }
            return v1;
        }
        /**
         * @returns {BigUint64Array}
         */
        get_grid_position() {
            const ret = wasm.vecdatablockint8_get_grid_position(this.__wbg_ptr);
            var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * @returns {number}
         */
        get_num_elements() {
            const ret = wasm.vecdatablockint8_get_num_elements(this.__wbg_ptr);
            return ret >>> 0;
        }
        /**
         * @returns {Uint32Array}
         */
        get_size() {
            const ret = wasm.vecdatablockint8_get_size(this.__wbg_ptr);
            var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * @returns {Int8Array}
         */
        into_data() {
            const ptr = this.__destroy_into_raw();
            const ret = wasm.vecdatablockint8_into_data(ptr);
            var v1 = getArrayI8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            return v1;
        }
        /**
         * Create a block from data in N5 order (first dimension varies
         * fastest), e.g. to encode it with `encode()`.
         * @param {Uint32Array | number[]} size
         * @param {BigUint64Array | bigint[]} grid_position
         * @param {Int8Array | number[]} data
         */
        constructor(size, grid_position, data) {
            let ptr0, len0, ptr1, len1, ptr2, len2;
            try {
                ptr0 = passArray32ToWasm0(size, wasm.__wbindgen_malloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray64ToWasm0(grid_position, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
                ptr2 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
                len2 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
                throw e;
            }
            const ret = wasm.vecdatablockint8_new(ptr0, len0, ptr1, len1, ptr2, len2);
            if (ret[2]) {
                throw takeFromExternrefTable0(ret[1]);
            }
            this.__wbg_ptr = ret[0];
            VecDataBlockINT8Finalization.register(this, this.__wbg_ptr, this);
            return this;
        }
    }
    if (Symbol.dispose) VecDataBlockINT8.prototype[Symbol.dispose] = VecDataBlockINT8.prototype.free;
    exports.VecDataBlockINT8 = VecDataBlockINT8;

    class VecDataBlockUINT16 {
        static __wrap(ptr) {
            const obj = Object.create(VecDataBlockUINT16.prototype);
            obj.__wbg_ptr = ptr;
            VecDataBlockUINT16Finalization.register(obj, obj.__wbg_ptr, obj);
            return obj;
        }
        __destroy_into_raw() {
            const ptr = this.__wbg_ptr;
            this.__wbg_ptr = 0;
            VecDataBlockUINT16Finalization.unregister(this);
            return ptr;
        }
        free() {
            const ptr = this.__destroy_into_raw();
            wasm.__wbg_vecdatablockuint16_free(ptr, 0);
        }
        /**
         * Serialize this block in the N5 block format (header and
         * compressed data), using the compression of the dataset.
         * @param {DatasetAttributes} data_attrs
         * @returns {Uint8Array}
         */
        encode(data_attrs) {
            _assertClass(data_attrs, DatasetAttributes);
            const ret = wasm.vecdatablockuint16_encode(this.__wbg_ptr, data_attrs.__wbg_ptr);
            if (ret[3]) {
                throw takeFromExternrefTable0(ret[2]);
            }
            var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            return v1;
        }
        /**
         * @returns {Uint16Array}
         */
        get_data() {
            const ret = wasm.vecdatablockuint16_get_data(this.__wbg_ptr);
            var v1 = getArrayU16FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 2, 2);
            return v1;
        }
        /**
         * @returns {string | undefined}
         */
        get_etag() {
            const ret = wasm.vecdatablockuint16_get_etag(this.__wbg_ptr);
            let v1;
            if (ret[0] !== 0) {
                v1 = getStringFromWasm0(ret[0], ret[1]);
                wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            }
            return v1;
        }
        /**
         * @returns {BigUint64Array}
         */
        get_grid_position() {
            const ret = wasm.vecdatablockuint16_get_grid_position(this.__wbg_ptr);
            var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * @returns {number}
         */
        get_num_elements() {
            const ret = wasm.vecdatablockuint16_get_num_elements(this.__wbg_ptr);
            return ret >>> 0;
        }
        /**
         * @returns {Uint32Array}
         */
        get_size() {
            const ret = wasm.vecdatablockuint16_get_size(this.__wbg_ptr);
            var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * @returns {Uint16Array}
         */
        into_data() {
            const ptr = this.__destroy_into_raw();
            const ret = wasm.vecdatablockuint16_into_data(ptr);
            var v1 = getArrayU16FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 2, 2);
            return v1;
        }
        /**
         * Create a block from data in N5 order (first dimension varies
         * fastest), e.g. to encode it with `encode()`.
         * @param {Uint32Array | number[]} size
         * @param {BigUint64Array | bigint[]} grid_position
         * @param {Uint16Array | number[]} data
         */
        constructor(size, grid_position, data) {
            let ptr0, len0, ptr1, len1, ptr2, len2;
            try {
                ptr0 = passArray32ToWasm0(size, wasm.__wbindgen_malloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray64ToWasm0(grid_position, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
                ptr2 = passArray16ToWasm0(data, wasm.__wbindgen_malloc);
                len2 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 2, 2); }
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
                throw e;
            }
            const ret = wasm.vecdatablockuint16_new(ptr0, len0, ptr1, len1, ptr2, len2);
            if (ret[2]) {
                throw takeFromExternrefTable0(ret[1]);
            }
            this.__wbg_ptr = ret[0];
            VecDataBlockUINT16Finalization.register(this, this.__wbg_ptr, this);
            return this;
        }
    }
    if (Symbol.dispose) VecDataBlockUINT16.prototype[Symbol.dispose] = VecDataBlockUINT16.prototype.free;
    exports.VecDataBlockUINT16 = VecDataBlockUINT16;

    class VecDataBlockUINT32 {
        static __wrap(ptr) {
            const obj = Object.create(VecDataBlockUINT32.prototype);
            obj.__wbg_ptr = ptr;
            VecDataBlockUINT32Finalization.register(obj, obj.__wbg_ptr, obj);
            return obj;
        }
        __destroy_into_raw() {
            const ptr = this.__wbg_ptr;
            this.__wbg_ptr = 0;
            VecDataBlockUINT32Finalization.unregister(this);
            return ptr;
        }
        free() {
            const ptr = this.__destroy_into_raw();
            wasm.__wbg_vecdatablockuint32_free(ptr, 0);
        }
        /**
         * Serialize this block in the N5 block format (header and
         * compressed data), using the compression of the dataset.
         * @param {DatasetAttributes} data_attrs
         * @returns {Uint8Array}
         */
        encode(data_attrs) {
            _assertClass(data_attrs, DatasetAttributes);
            const ret = wasm.vecdatablockuint32_encode(this.__wbg_ptr, data_attrs.__wbg_ptr);
            if (ret[3]) {
                throw takeFromExternrefTable0(ret[2]);
            }
            var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            return v1;
        }
        /**
         * @returns {Uint32Array}
         */
        get_data() {
            const ret = wasm.vecdatablockuint32_get_data(this.__wbg_ptr);
            var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * @returns {string | undefined}
         */
        get_etag() {
            const ret = wasm.vecdatablockuint32_get_etag(this.__wbg_ptr);
            let v1;
            if (ret[0] !== 0) {
                v1 = getStringFromWasm0(ret[0], ret[1]);
                wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            }
            return v1;
        }
        /**
         * @returns {BigUint64Array}
         */
        get_grid_position() {
            const ret = wasm.vecdatablockuint32_get_grid_position(this.__wbg_ptr);
            var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * @returns {number}
         */
        get_num_elements() {
            const ret = wasm.vecdatablockuint32_get_num_elements(this.__wbg_ptr);
            return ret >>> 0;
        }
        /**
         * @returns {Uint32Array}
         */
        get_size() {
            const ret = wasm.vecdatablockuint32_get_size(this.__wbg_ptr);
            var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * @returns {Uint32Array}
         */
        into_data() {
            const ptr = this.__destroy_into_raw();
            const ret = wasm.vecdatablockuint32_into_data(ptr);
            var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * Create a block from data in N5 order (first dimension varies
         * fastest), e.g. to encode it with `encode()`.
         * @param {Uint32Array | number[]} size
         * @param {BigUint64Array | bigint[]} grid_position
         * @param {Uint32Array | number[]} data
         */
        constructor(size, grid_position, data) {
            let ptr0, len0, ptr1, len1, ptr2, len2;
            try {
                ptr0 = passArray32ToWasm0(size, wasm.__wbindgen_malloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray64ToWasm0(grid_position, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
                ptr2 = passArray32ToWasm0(data, wasm.__wbindgen_malloc);
                len2 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
                throw e;
            }
            const ret = wasm.vecdatablockuint32_new(ptr0, len0, ptr1, len1, ptr2, len2);
            if (ret[2]) {
                throw takeFromExternrefTable0(ret[1]);
            }
            this.__wbg_ptr = ret[0];
            VecDataBlockUINT32Finalization.register(this, this.__wbg_ptr, this);
            return this;
        }
    }
    if (Symbol.dispose) VecDataBlockUINT32.prototype[Symbol.dispose] = VecDataBlockUINT32.prototype.free;
    exports.VecDataBlockUINT32 = VecDataBlockUINT32;

    class VecDataBlockUINT64 {
        static __wrap(ptr) {
            const obj = Object.create(VecDataBlockUINT64.prototype);
            obj.__wbg_ptr = ptr;
            VecDataBlockUINT64Finalization.register(obj, obj.__wbg_ptr, obj);
            return obj;
        }
        __destroy_into_raw() {
            const ptr = this.__wbg_ptr;
            this.__wbg_ptr = 0;
            VecDataBlockUINT64Finalization.unregister(this);
            return ptr;
        }
        free() {
            const ptr = this.__destroy_into_raw();
            wasm.__wbg_vecdatablockuint64_free(ptr, 0);
        }
        /**
         * Serialize this block in the N5 block format (header and
         * compressed data), using the compression of the dataset.
         * @param {DatasetAttributes} data_attrs
         * @returns {Uint8Array}
         */
        encode(data_attrs) {
            _assertClass(data_attrs, DatasetAttributes);
            const ret = wasm.vecdatablockuint64_encode(this.__wbg_ptr, data_attrs.__wbg_ptr);
            if (ret[3]) {
                throw takeFromExternrefTable0(ret[2]);
            }
            var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            return v1;
        }
        /**
         * @returns {BigUint64Array}
         */
        get_data() {
            const ret = wasm.vecdatablockuint64_get_data(this.__wbg_ptr);
            var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * @returns {string | undefined}
         */
        get_etag() {
            const ret = wasm.vecdatablockuint64_get_etag(this.__wbg_ptr);
            let v1;
            if (ret[0] !== 0) {
                v1 = getStringFromWasm0(ret[0], ret[1]);
                wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            }
            return v1;
        }
        /**
         * @returns {BigUint64Array}
         */
        get_grid_position() {
            const ret = wasm.vecdatablockuint64_get_grid_position(this.__wbg_ptr);
            var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * @returns {number}
         */
        get_num_elements() {
            const ret = wasm.vecdatablockuint64_get_num_elements(this.__wbg_ptr);
            return ret >>> 0;
        }
        /**
         * @returns {Uint32Array}
         */
        get_size() {
            const ret = wasm.vecdatablockuint64_get_size(this.__wbg_ptr);
            var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * @returns {BigUint64Array}
         */
        into_data() {
            const ptr = this.__destroy_into_raw();
            const ret = wasm.vecdatablockuint64_into_data(ptr);
            var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * Create a block from data in N5 order (first dimension varies
         * fastest), e.g. to encode it with `encode()`.
         * @param {Uint32Array | number[]} size
         * @param {BigUint64Array | bigint[]} grid_position
         * @param {BigUint64Array | bigint[]} data
         */
        constructor(size, grid_position, data) {
            let ptr0, len0, ptr1, len1, ptr2, len2;
            try {
                ptr0 = passArray32ToWasm0(size, wasm.__wbindgen_malloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray64ToWasm0(grid_position, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
                ptr2 = passArray64ToWasm0(data, wasm.__wbindgen_malloc);
                len2 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
                throw e;
            }
            const ret = wasm.vecdatablockuint64_new(ptr0, len0, ptr1, len1, ptr2, len2);
            if (ret[2]) {
                throw takeFromExternrefTable0(ret[1]);
            }
            this.__wbg_ptr = ret[0];
            VecDataBlockUINT64Finalization.register(this, this.__wbg_ptr, this);
            return this;
        }
    }
    if (Symbol.dispose) VecDataBlockUINT64.prototype[Symbol.dispose] = VecDataBlockUINT64.prototype.free;
    exports.VecDataBlockUINT64 = VecDataBlockUINT64;

    class VecDataBlockUINT8 {
        static __wrap(ptr) {
            const obj = Object.create(VecDataBlockUINT8.prototype);
            obj.__wbg_ptr = ptr;
            VecDataBlockUINT8Finalization.register(obj, obj.__wbg_ptr, obj);
            return obj;
        }
        __destroy_into_raw() {
            const ptr = this.__wbg_ptr;
            this.__wbg_ptr = 0;
            VecDataBlockUINT8Finalization.unregister(this);
            return ptr;
        }
        free() {
            const ptr = this.__destroy_into_raw();
            wasm.__wbg_vecdatablockuint8_free(ptr, 0);
        }
        /**
         * Serialize this block in the N5 block format (header and
         * compressed data), using the compression of the dataset.
         * @param {DatasetAttributes} data_attrs
         * @returns {Uint8Array}
         */
        encode(data_attrs) {
            _assertClass(data_attrs, DatasetAttributes);
            const ret = wasm.vecdatablockuint8_encode(this.__wbg_ptr, data_attrs.__wbg_ptr);
            if (ret[3]) {
                throw takeFromExternrefTable0(ret[2]);
            }
            var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            return v1;
        }
        /**
         * @returns {Uint8Array}
         */
        get_data() {
            const ret = wasm.vecdatablockuint8_get_data(this.__wbg_ptr);
            var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            return v1;
        }
        /**
         * @returns {string | undefined}
         */
        get_etag() {
            const ret = wasm.vecdatablockuint8_get_etag(this.__wbg_ptr);
            let v1;
            if (ret[0] !== 0) {
                v1 = getStringFromWasm0(ret[0], ret[1]);
                wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            }
            return v1;
        }
        /**
         * @returns {BigUint64Array}
         */
        get_grid_position() {
            const ret = wasm.vecdatablockuint8_get_grid_position(this.__wbg_ptr);
            var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
            return v1;
        }
        /**
         * @returns {number}
         */
        get_num_elements() {
            const ret = wasm.vecdatablockuint8_get_num_elements(this.__wbg_ptr);
            return ret >>> 0;
        }
        /**
         * @returns {Uint32Array}
         */
        get_size() {
            const ret = wasm.vecdatablockuint8_get_size(this.__wbg_ptr);
            var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
            return v1;
        }
        /**
         * @returns {Uint8Array}
         */
        into_data() {
            const ptr = this.__destroy_into_raw();
            const ret = wasm.vecdatablockuint8_into_data(ptr);
            var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
            return v1;
        }
        /**
         * Create a block from data in N5 order (first dimension varies
         * fastest), e.g. to encode it with `encode()`.
         * @param {Uint32Array | number[]} size
         * @param {BigUint64Array | bigint[]} grid_position
         * @param {Uint8Array | number[]} data
         */
        constructor(size, grid_position, data) {
            let ptr0, len0, ptr1, len1, ptr2, len2;
            try {
                ptr0 = passArray32ToWasm0(size, wasm.__wbindgen_malloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray64ToWasm0(grid_position, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
                ptr2 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
                len2 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
                throw e;
            }
            const ret = wasm.vecdatablockuint8_new(ptr0, len0, ptr1, len1, ptr2, len2);
            if (ret[2]) {
                throw takeFromExternrefTable0(ret[1]);
            }
            this.__wbg_ptr = ret[0];
            VecDataBlockUINT8Finalization.register(this, this.__wbg_ptr, this);
            return this;
        }
    }
    if (Symbol.dispose) VecDataBlockUINT8.prototype[Symbol.dispose] = VecDataBlockUINT8.prototype.free;
    exports.VecDataBlockUINT8 = VecDataBlockUINT8;

    class Version {
        static __wrap(ptr) {
            const obj = Object.create(Version.prototype);
            obj.__wbg_ptr = ptr;
            VersionFinalization.register(obj, obj.__wbg_ptr, obj);
            return obj;
        }
        __destroy_into_raw() {
            const ptr = this.__wbg_ptr;
            this.__wbg_ptr = 0;
            VersionFinalization.unregister(this);
            return ptr;
        }
        free() {
            const ptr = this.__destroy_into_raw();
            wasm.__wbg_version_free(ptr, 0);
        }
        /**
         * @returns {string}
         */
        to_string() {
            let deferred1_0;
            let deferred1_1;
            try {
                const ret = wasm.version_to_string(this.__wbg_ptr);
                deferred1_0 = ret[0];
                deferred1_1 = ret[1];
                return getStringFromWasm0(ret[0], ret[1]);
            } finally {
                wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
            }
        }
    }
    if (Symbol.dispose) Version.prototype[Symbol.dispose] = Version.prototype.free;
    exports.Version = Version;
    function __wbg_get_imports() {
        const import0 = {
            __proto__: null,
            __wbg_Error_208446807d0d1e30: function(arg0, arg1) {
                const ret = Error(getStringFromWasm0(arg0, arg1));
                return ret;
            },
            __wbg_Number_ff192a72a0dcdf6d: function(arg0) {
                const ret = Number(arg0);
                return ret;
            },
            __wbg_String_8564e559799eccda: function(arg0, arg1) {
                const ret = String(arg1);
                const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                const len1 = WASM_VECTOR_LEN;
                getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
                getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
            },
            __wbg___wbindgen_bigint_get_as_i64_11da4b52cd0aedef: function(arg0, arg1) {
                const v = arg1;
                const ret = typeof(v) === 'bigint' ? v : undefined;
                getDataViewMemory0().setBigInt64((arg0 >>> 0) + 8 * 1, isLikeNone(ret) ? BigInt(0) : ret, true);
                getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, !isLikeNone(ret), true);
            },
            __wbg___wbindgen_boolean_get_4f1baf9a00be3c74: function(arg0) {
                const v = arg0;
                const ret = typeof(v) === 'boolean' ? v : undefined;
                return isLikeNone(ret) ? 0xFFFFFF : ret ? 1 : 0;
            },
            __wbg___wbindgen_debug_string_f249a2a76caa9a55: function(arg0, arg1) {
                const ret = debugString(arg1);
                const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                const len1 = WASM_VECTOR_LEN;
                getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
                getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
            },
            __wbg___wbindgen_in_3f58a9d3b3a7eed2: function(arg0, arg1) {
                const ret = arg0 in arg1;
                return ret;
            },
            __wbg___wbindgen_is_bigint_5fa10641e039d3ef: function(arg0) {
                const ret = typeof(arg0) === 'bigint';
                return ret;
            },
            __wbg___wbindgen_is_function_741ff2bb612836f5: function(arg0) {
                const ret = typeof(arg0) === 'function';
                return ret;
            },
            __wbg___wbindgen_is_object_8b968c3ab8e96595: function(arg0) {
                const val = arg0;
                const ret = typeof(val) === 'object' && val !== null;
                return ret;
            },
            __wbg___wbindgen_is_string_fc456fee5d3317de: function(arg0) {
                const ret = typeof(arg0) === 'string';
                return ret;
            },
            __wbg___wbindgen_is_undefined_be5b34249ff1fc15: function(arg0) {
                const ret = arg0 === undefined;
                return ret;
            },
            __wbg___wbindgen_jsval_eq_38d7bfbe4cc84039: function(arg0, arg1) {
                const ret = arg0 === arg1;
                return ret;
            },
            __wbg___wbindgen_jsval_loose_eq_b2f214e2e4b30e36: function(arg0, arg1) {
                const ret = arg0 == arg1;
                return ret;
            },
            __wbg___wbindgen_number_get_934b640d0889af78: function(arg0, arg1) {
                const obj = arg1;
                const ret = typeof(obj) === 'number' ? obj : undefined;
                getDataViewMemory0().setFloat64((arg0 >>> 0) + 8 * 1, isLikeNone(ret) ? 0 : ret, true);
                getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, !isLikeNone(ret), true);
            },
            __wbg___wbindgen_string_get_7ce8eee7fd327545: function(arg0, arg1) {
                const obj = arg1;
                const ret = typeof(obj) === 'string' ? obj : undefined;
                var ptr1 = isLikeNone(ret) ? 0 : passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                var len1 = WASM_VECTOR_LEN;
                getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
                getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
            },
            __wbg___wbindgen_throw_4c88d8bf264fd984: function(arg0, arg1) {
                throw new Error(getStringFromWasm0(arg0, arg1));
            },
            __wbg__wbg_cb_unref_09736879a3f67559: function(arg0) {
                arg0._wbg_cb_unref();
            },
            __wbg_arrayBuffer_2c99a9ba14ba536c: function() { return handleError(function (arg0) {
                const ret = arg0.arrayBuffer();
                return ret;
            }, arguments); },
            __wbg_assign_6b6bb30388088072: function(arg0, arg1) {
                const ret = Object.assign(arg0, arg1);
                return ret;
            },
            __wbg_call_40b008ba32f73991: function() { return handleError(function (arg0, arg1) {
                const ret = arg0.call(arg1);
                return ret;
            }, arguments); },
            __wbg_call_a410eb4b59ed5965: function() { return handleError(function (arg0, arg1, arg2) {
                const ret = arg0.call(arg1, arg2);
                return ret;
            }, arguments); },
            __wbg_datasetattributes_new: function(arg0) {
                const ret = DatasetAttributes.__wrap(arg0);
                return ret;
            },
            __wbg_done_57e08d0be6e30c02: function(arg0) {
                const ret = arg0.done;
                return ret;
            },
            __wbg_entries_7bb1459bd9b5c2b9: function(arg0) {
                const ret = Object.entries(arg0);
                return ret;
            },
            __wbg_eval_4b86caa0c9fd0a9c: function() { return handleError(function (arg0, arg1) {
                const ret = eval(getStringFromWasm0(arg0, arg1));
                return ret;
            }, arguments); },
            __wbg_fetch_41d29a2b2428e0c7: function(arg0, arg1) {
                const ret = arg0.fetch(arg1);
                return ret;
            },
            __wbg_fetch_858ffa201963e190: function(arg0, arg1) {
                const ret = arg0.fetch(arg1);
                return ret;
            },
            __wbg_get_556f1c9a5c587e8c: function() { return handleError(function (arg0, arg1, arg2, arg3) {
                const ret = arg1.get(getStringFromWasm0(arg2, arg3));
                var ptr1 = isLikeNone(ret) ? 0 : passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                var len1 = WASM_VECTOR_LEN;
                getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
                getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
            }, arguments); },
            __wbg_get_635eea311fa1a291: function() { return handleError(function (arg0, arg1) {
                const ret = Reflect.get(arg0, arg1);
                return ret;
            }, arguments); },
            __wbg_get_d7176cfb76d71114: function(arg0, arg1) {
                const ret = arg0[arg1 >>> 0];
                return ret;
            },
            __wbg_get_unchecked_e6325ad374eff861: function(arg0, arg1) {
                const ret = arg0[arg1 >>> 0];
                return ret;
            },
            __wbg_get_with_ref_key_fc601247060b7204: function(arg0, arg1) {
                const ret = arg0[arg1];
                return ret;
            },
            __wbg_headers_5fc0106c076eb731: function(arg0) {
                const ret = arg0.headers;
                return ret;
            },
            __wbg_instanceof_ArrayBuffer_12cdaa4161423e6b: function(arg0) {
                let result;
                try {
                    result = arg0 instanceof ArrayBuffer;
                } catch (_) {
                    result = false;
                }
                const ret = result;
                return ret;
            },
            __wbg_instanceof_Map_0b4fc8b62e73f163: function(arg0) {
                let result;
                try {
                    result = arg0 instanceof Map;
                } catch (_) {
                    result = false;
                }
                const ret = result;
                return ret;
            },
            __wbg_instanceof_Response_5b0b4f7f1daeae51: function(arg0) {
                let result;
                try {
                    result = arg0 instanceof Response;
                } catch (_) {
                    result = false;
                }
                const ret = result;
                return ret;
            },
            __wbg_instanceof_Uint8Array_d7aeb0dcb3108fea: function(arg0) {
                let result;
                try {
                    result = arg0 instanceof Uint8Array;
                } catch (_) {
                    result = false;
                }
                const ret = result;
                return ret;
            },
            __wbg_instanceof_Window_5cf453f5639aa1a2: function(arg0) {
                let result;
                try {
                    result = arg0 instanceof Window;
                } catch (_) {
                    result = false;
                }
                const ret = result;
                return ret;
            },
            __wbg_instanceof_WorkerGlobalScope_a8f1cd8c19b6daec: function(arg0) {
                let result;
                try {
                    result = arg0 instanceof WorkerGlobalScope;
                } catch (_) {
                    result = false;
                }
                const ret = result;
                return ret;
            },
            __wbg_isArray_bcf1376d0d732d08: function(arg0) {
                const ret = Array.isArray(arg0);
                return ret;
            },
            __wbg_isSafeInteger_1a35ba4d31e71d38: function(arg0) {
                const ret = Number.isSafeInteger(arg0);
                return ret;
            },
            __wbg_iterator_e4c5e8f68ada7b58: function() {
                const ret = Symbol.iterator;
                return ret;
            },
            __wbg_json_8d1f3da8fcd11229: function() { return handleError(function (arg0) {
                const ret = arg0.json();
                return ret;
            }, arguments); },
            __wbg_length_186163212ffe79c3: function(arg0) {
                const ret = arg0.length;
                return ret;
            },
            __wbg_length_b03a0fabb109b1e9: function(arg0) {
                const ret = arg0.length;
                return ret;
            },
            __wbg_n5httpfetch_new: function(arg0) {
                const ret = N5HTTPFetch.__wrap(arg0);
                return ret;
            },
            __wbg_new_13de428334042d26: function(arg0) {
                const ret = new Uint8Array(arg0);
                return ret;
            },
            __wbg_new_37eb45aaf5eeb820: function() {
                const ret = new Array();
                return ret;
            },
            __wbg_new_7075786089b89c5e: function() {
                const ret = new Map();
                return ret;
            },
            __wbg_new_787b9fb330d55d78: function(arg0, arg1) {
                const ret = new Error(getStringFromWasm0(arg0, arg1));
                return ret;
            },
            __wbg_new_cd4348290afae586: function() {
                const ret = new Object();
                return ret;
            },
            __wbg_new_typed_e09da9dae6ee5935: function(arg0, arg1) {
                try {
                    var state0 = {a: arg0, b: arg1};
                    var cb0 = (arg0, arg1) => {
                        const a = state0.a;
                        state0.a = 0;
                        try {
                            return wasm_bindgen_65ff5b04df9805f0___convert__closures_____invoke___js_sys_24a147523e6c9f15___Function_fn_wasm_bindgen_65ff5b04df9805f0___JsValue_____wasm_bindgen_65ff5b04df9805f0___sys__Undefined___js_sys_24a147523e6c9f15___Function_fn_wasm_bindgen_65ff5b04df9805f0___JsValue_____wasm_bindgen_65ff5b04df9805f0___sys__Undefined_______true_(a, state0.b, arg0, arg1);
                        } finally {
                            state0.a = a;
                        }
                    };
                    const ret = new Promise(cb0);
                    return ret;
                } finally {
                    state0.a = 0;
                }
            },
            __wbg_new_with_str_and_init_d9f6b5611184e16b: function() { return handleError(function (arg0, arg1, arg2) {
                const ret = new Request(getStringFromWasm0(arg0, arg1), arg2);
                return ret;
            }, arguments); },
            __wbg_next_178c1651c11432b3: function(arg0) {
                const ret = arg0.next;
                return ret;
            },
            __wbg_next_af5ac6a08bb0a717: function() { return handleError(function (arg0) {
                const ret = arg0.next();
                return ret;
            }, arguments); },
            __wbg_ok_670a05555db5f713: function(arg0) {
                const ret = arg0.ok;
                return ret;
            },
            __wbg_prototypesetcall_13162965d1fe7aa3: function(arg0, arg1, arg2) {
                Uint8Array.prototype.set.call(getArrayU8FromWasm0(arg0, arg1), arg2);
            },
            __wbg_queueMicrotask_1e8503a8a690f0a3: function(arg0) {
                const ret = arg0.queueMicrotask;
                return ret;
            },
            __wbg_queueMicrotask_4a1a4d8dd332373b: function(arg0) {
                queueMicrotask(arg0);
            },
            __wbg_resolve_dbf78ab4942478b0: function(arg0) {
                const ret = Promise.resolve(arg0);
                return ret;
            },
            __wbg_set_8282f7e0d2d01336: function(arg0, arg1, arg2) {
                const ret = arg0.set(arg1, arg2);
                return ret;
            },
            __wbg_set_d2d33b52458e984a: function(arg0, arg1, arg2) {
                arg0[arg1 >>> 0] = arg2;
            },
            __wbg_set_e4b9a833d288759a: function(arg0, arg1, arg2) {
                arg0[arg1] = arg2;
            },
            __wbg_set_method_639e69af35614d36: function(arg0, arg1, arg2) {
                arg0.method = getStringFromWasm0(arg1, arg2);
            },
            __wbg_set_mode_07e051ad8b4e2126: function(arg0, arg1) {
                arg0.mode = __wbindgen_enum_RequestMode[arg1];
            },
            __wbg_static_accessor_GLOBAL_THIS_003ee833af9699fc: function() {
                const ret = typeof globalThis === 'undefined' ? undefined : globalThis;
                return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
            },
            __wbg_static_accessor_GLOBAL_e4293fb22cbe77da: function() {
                const ret = typeof global === 'undefined' ? undefined : global;
                return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
            },
            __wbg_static_accessor_SELF_53bb20457401453d: function() {
                const ret = typeof self === 'undefined' ? undefined : self;
                return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
            },
            __wbg_static_accessor_WINDOW_b5e0810bfecb7feb: function() {
                const ret = typeof window === 'undefined' ? undefined : window;
                return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
            },
            __wbg_then_656f253a5dd7d8ea: function(arg0, arg1, arg2) {
                const ret = arg0.then(arg1, arg2);
                return ret;
            },
            __wbg_then_e3f7f2d365708be8: function(arg0, arg1) {
                const ret = arg0.then(arg1);
                return ret;
            },
            __wbg_value_e0f328965e184931: function(arg0) {
                const ret = arg0.value;
                return ret;
            },
            __wbg_vecdatablockfloat32_new: function(arg0) {
                const ret = VecDataBlockFLOAT32.__wrap(arg0);
                return ret;
            },
            __wbg_vecdatablockfloat64_new: function(arg0) {
                const ret = VecDataBlockFLOAT64.__wrap(arg0);
                return ret;
            },
            __wbg_vecdatablockint16_new: function(arg0) {
                const ret = VecDataBlockINT16.__wrap(arg0);
                return ret;
            },
            __wbg_vecdatablockint32_new: function(arg0) {
                const ret = VecDataBlockINT32.__wrap(arg0);
                return ret;
            },
            __wbg_vecdatablockint64_new: function(arg0) {
                const ret = VecDataBlockINT64.__wrap(arg0);
                return ret;
            },
            __wbg_vecdatablockint8_new: function(arg0) {
                const ret = VecDataBlockINT8.__wrap(arg0);
                return ret;
            },
            __wbg_vecdatablockuint16_new: function(arg0) {
                const ret = VecDataBlockUINT16.__wrap(arg0);
                return ret;
            },
            __wbg_vecdatablockuint32_new: function(arg0) {
                const ret = VecDataBlockUINT32.__wrap(arg0);
                return ret;
            },
            __wbg_vecdatablockuint64_new: function(arg0) {
                const ret = VecDataBlockUINT64.__wrap(arg0);
                return ret;
            },
            __wbg_vecdatablockuint8_new: function(arg0) {
                const ret = VecDataBlockUINT8.__wrap(arg0);
                return ret;
            },
            __wbg_version_new: function(arg0) {
                const ret = Version.__wrap(arg0);
                return ret;
            },
            __wbindgen_generic_0000000000000001: function(arg0, arg1) {
                // Cast intrinsic for `Closure(Closure { owned: true, function: Function { arguments: [Externref], shim_idx: 46, ret: Result(Unit), inner_ret: Some(Result(Unit)) }, mutable: true }) -> Externref`.
                const ret = makeMutClosure(arg0, arg1, wasm_bindgen_65ff5b04df9805f0___convert__closures_____invoke___wasm_bindgen_65ff5b04df9805f0___JsValue__core_baca83fae015be32___result__Result_____wasm_bindgen_65ff5b04df9805f0___JsError___true_);
                return ret;
            },
            __wbindgen_generic_0000000000000002: function(arg0) {
                // Cast intrinsic for `F64 -> Externref`.
                const ret = arg0;
                return ret;
            },
            __wbindgen_generic_0000000000000003: function(arg0) {
                // Cast intrinsic for `I64 -> Externref`.
                const ret = arg0;
                return ret;
            },
            __wbindgen_generic_0000000000000004: function(arg0, arg1) {
                // Cast intrinsic for `Ref(String) -> Externref`.
                const ret = getStringFromWasm0(arg0, arg1);
                return ret;
            },
            __wbindgen_generic_0000000000000005: function(arg0) {
                // Cast intrinsic for `U64 -> Externref`.
                const ret = BigInt.asUintN(64, arg0);
                return ret;
            },
            __wbindgen_init_externref_table: function() {
                const table = wasm.__wbindgen_externrefs;
                table.set(0, undefined);
                table.set(1024, undefined);
                table.set(1025, null);
                table.set(1026, true);
                table.set(1027, false);
            },
        };
        return {
            __proto__: null,
            "./n5_wasm_bg.js": import0,
        };
    }

    function wasm_bindgen_65ff5b04df9805f0___convert__closures_____invoke___wasm_bindgen_65ff5b04df9805f0___JsValue__core_baca83fae015be32___result__Result_____wasm_bindgen_65ff5b04df9805f0___JsError___true_(arg0, arg1, arg2) {
        const ret = wasm.wasm_bindgen_65ff5b04df9805f0___convert__closures_____invoke___wasm_bindgen_65ff5b04df9805f0___JsValue__core_baca83fae015be32___result__Result_____wasm_bindgen_65ff5b04df9805f0___JsError___true_(arg0, arg1, arg2);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }

    function wasm_bindgen_65ff5b04df9805f0___convert__closures_____invoke___js_sys_24a147523e6c9f15___Function_fn_wasm_bindgen_65ff5b04df9805f0___JsValue_____wasm_bindgen_65ff5b04df9805f0___sys__Undefined___js_sys_24a147523e6c9f15___Function_fn_wasm_bindgen_65ff5b04df9805f0___JsValue_____wasm_bindgen_65ff5b04df9805f0___sys__Undefined_______true_(arg0, arg1, arg2, arg3) {
        wasm.wasm_bindgen_65ff5b04df9805f0___convert__closures_____invoke___js_sys_24a147523e6c9f15___Function_fn_wasm_bindgen_65ff5b04df9805f0___JsValue_____wasm_bindgen_65ff5b04df9805f0___sys__Undefined___js_sys_24a147523e6c9f15___Function_fn_wasm_bindgen_65ff5b04df9805f0___JsValue_____wasm_bindgen_65ff5b04df9805f0___sys__Undefined_______true_(arg0, arg1, arg2, arg3);
    }


    const __wbindgen_enum_RequestMode = ["same-origin", "no-cors", "cors", "navigate"];
    const DatasetAttributesFinalization = (typeof FinalizationRegistry === 'undefined')
        ? { register: () => {}, unregister: () => {} }
        : new FinalizationRegistry(ptr => wasm.__wbg_datasetattributes_free(ptr, 1));
    const N5HTTPFetchFinalization = (typeof FinalizationRegistry === 'undefined')
        ? { register: () => {}, unregister: () => {} }
        : new FinalizationRegistry(ptr => wasm.__wbg_n5httpfetch_free(ptr, 1));
    const VecDataBlockFLOAT32Finalization = (typeof FinalizationRegistry === 'undefined')
        ? { register: () => {}, unregister: () => {} }
        : new FinalizationRegistry(ptr => wasm.__wbg_vecdatablockfloat32_free(ptr, 1));
    const VecDataBlockFLOAT64Finalization = (typeof FinalizationRegistry === 'undefined')
        ? { register: () => {}, unregister: () => {} }
        : new FinalizationRegistry(ptr => wasm.__wbg_vecdatablockfloat64_free(ptr, 1));
    const VecDataBlockINT16Finalization = (typeof FinalizationRegistry === 'undefined')
        ? { register: () => {}, unregister: () => {} }
        : new FinalizationRegistry(ptr => wasm.__wbg_vecdatablockint16_free(ptr, 1));
    const VecDataBlockINT32Finalization = (typeof FinalizationRegistry === 'undefined')
        ? { register: () => {}, unregister: () => {} }
        : new FinalizationRegistry(ptr => wasm.__wbg_vecdatablockint32_free(ptr, 1));
    const VecDataBlockINT64Finalization = (typeof FinalizationRegistry === 'undefined')
        ? { register: () => {}, unregister: () => {} }
        : new FinalizationRegistry(ptr => wasm.__wbg_vecdatablockint64_free(ptr, 1));
    const VecDataBlockINT8Finalization = (typeof FinalizationRegistry === 'undefined')
        ? { register: () => {}, unregister: () => {} }
        : new FinalizationRegistry(ptr => wasm.__wbg_vecdatablockint8_free(ptr, 1));
    const VecDataBlockUINT16Finalization = (typeof FinalizationRegistry === 'undefined')
        ? { register: () => {}, unregister: () => {} }
        : new FinalizationRegistry(ptr => wasm.__wbg_vecdatablockuint16_free(ptr, 1));
    const VecDataBlockUINT32Finalization = (typeof FinalizationRegistry === 'undefined')
        ? { register: () => {}, unregister: () => {} }
        : new FinalizationRegistry(ptr => wasm.__wbg_vecdatablockuint32_free(ptr, 1));
    const VecDataBlockUINT64Finalization = (typeof FinalizationRegistry === 'undefined')
        ? { register: () => {}, unregister: () => {} }
        : new FinalizationRegistry(ptr => wasm.__wbg_vecdatablockuint64_free(ptr, 1));
    const VecDataBlockUINT8Finalization = (typeof FinalizationRegistry === 'undefined')
        ? { register: () => {}, unregister: () => {} }
        : new FinalizationRegistry(ptr => wasm.__wbg_vecdatablockuint8_free(ptr, 1));
    const VersionFinalization = (typeof FinalizationRegistry === 'undefined')
        ? { register: () => {}, unregister: () => {} }
        : new FinalizationRegistry(ptr => wasm.__wbg_version_free(ptr, 1));

    function addToExternrefTable0(obj) {
        const idx = wasm.__externref_table_alloc();
        wasm.__wbindgen_externrefs.set(idx, obj);
        return idx;
    }

    function _assertClass(instance, klass) {
        if (!(instance instanceof klass)) {
            throw new Error(`expected instance of ${klass.name}`);
        }
    }

    const CLOSURE_DTORS = (typeof FinalizationRegistry === 'undefined')
        ? { register: () => {}, unregister: () => {} }
        : new FinalizationRegistry(state => wasm.__wbindgen_destroy_closure(state.a, state.b));

    function debugString(val) {
        switch (typeof val) {
            // primitive types
            case 'number':
            case 'boolean':
            case 'undefined':
            return `${val}`;
            case 'string':
            return JSON.stringify(val);
            case 'bigint':
            return `${val}n`;
            case 'symbol':
            return val.description !== undefined
                ? `Symbol(${val.description})`
                : 'Symbol';
            case 'function':
            return typeof val.name === 'string' && val.name !== ''
                ? `Function(${val.name})`
                : 'Function';
            case 'object': {
                if (val === null) {
                    return 'null';
                }
                // objects
                if (Array.isArray(val)) {
                    return '[' + Array.from(val, debugString).join(', ') + ']';
                }
                // errors
                if (val instanceof Error) {
                    return `${val.name}: ${val.message}\n${val.stack}`;
                }

                const toStringOutput = toString.call(val);
                // Test for built-in
                const className = /\[object ([^\]]+)\]/.exec(toStringOutput)?.[1];

                // Failed to match the standard '[object ClassName]'
                if (className === undefined) {
                    return toStringOutput;
                }
                if (className === 'Object') {
                    // we're a user defined class or Object
                    // JSON.stringify avoids problems with cycles, and is generally much
                    // easier than looping through ownProperties of `val`.
                    try {
                        return 'Object(' + JSON.stringify(val) + ')';
                    } catch (_) {
                        return 'Object';
                    }
                }
                // TODO we could test for more things here, like `Set`s and `Map`s.
                return className;
            }
            // Per MDN: 'This list of values is exhaustive.'
            // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/typeof#description
        }
    }

    function getArrayF32FromWasm0(ptr, len) {
        ptr = ptr >>> 0;
        return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
    }

    function getArrayF64FromWasm0(ptr, len) {
        ptr = ptr >>> 0;
        return getFloat64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
    }

    function getArrayI16FromWasm0(ptr, len) {
        ptr = ptr >>> 0;
        return getInt16ArrayMemory0().subarray(ptr / 2, ptr / 2 + len);
    }

    function getArrayI32FromWasm0(ptr, len) {
        ptr = ptr >>> 0;
        return getInt32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
    }

    function getArrayI64FromWasm0(ptr, len) {
        ptr = ptr >>> 0;
        return getBigInt64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
    }

    function getArrayI8FromWasm0(ptr, len) {
        ptr = ptr >>> 0;
        return getInt8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
    }

    function getArrayU16FromWasm0(ptr, len) {
        ptr = ptr >>> 0;
        return getUint16ArrayMemory0().subarray(ptr / 2, ptr / 2 + len);
    }

    function getArrayU32FromWasm0(ptr, len) {
        ptr = ptr >>> 0;
        return getUint32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
    }

    function getArrayU64FromWasm0(ptr, len) {
        ptr = ptr >>> 0;
        return getBigUint64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
    }

    function getArrayU8FromWasm0(ptr, len) {
        ptr = ptr >>> 0;
        return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
    }

    let cachedBigInt64ArrayMemory0 = null;
    function getBigInt64ArrayMemory0() {
        if (cachedBigInt64ArrayMemory0 === null || cachedBigInt64ArrayMemory0.byteLength === 0) {
            cachedBigInt64ArrayMemory0 = new BigInt64Array(wasm.memory.buffer);
        }
        return cachedBigInt64ArrayMemory0;
    }

    let cachedBigUint64ArrayMemory0 = null;
    function getBigUint64ArrayMemory0() {
        if (cachedBigUint64ArrayMemory0 === null || cachedBigUint64ArrayMemory0.byteLength === 0) {
            cachedBigUint64ArrayMemory0 = new BigUint64Array(wasm.memory.buffer);
        }
        return cachedBigUint64ArrayMemory0;
    }

    let cachedDataViewMemory0 = null;
    function getDataViewMemory0() {
        if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
            cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
        }
        return cachedDataViewMemory0;
    }

    let cachedFloat32ArrayMemory0 = null;
    function getFloat32ArrayMemory0() {
        if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.byteLength === 0) {
            cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
        }
        return cachedFloat32ArrayMemory0;
    }

    let cachedFloat64ArrayMemory0 = null;
    function getFloat64ArrayMemory0() {
        if (cachedFloat64ArrayMemory0 === null || cachedFloat64ArrayMemory0.byteLength === 0) {
            cachedFloat64ArrayMemory0 = new Float64Array(wasm.memory.buffer);
        }
        return cachedFloat64ArrayMemory0;
    }

    let cachedInt16ArrayMemory0 = null;
    function getInt16ArrayMemory0() {
        if (cachedInt16ArrayMemory0 === null || cachedInt16ArrayMemory0.byteLength === 0) {
            cachedInt16ArrayMemory0 = new Int16Array(wasm.memory.buffer);
        }
        return cachedInt16ArrayMemory0;
    }

    let cachedInt32ArrayMemory0 = null;
    function getInt32ArrayMemory0() {
        if (cachedInt32ArrayMemory0 === null || cachedInt32ArrayMemory0.byteLength === 0) {
            cachedInt32ArrayMemory0 = new Int32Array(wasm.memory.buffer);
        }
        return cachedInt32ArrayMemory0;
    }

    let cachedInt8ArrayMemory0 = null;
    function getInt8ArrayMemory0() {
        if (cachedInt8ArrayMemory0 === null || cachedInt8ArrayMemory0.byteLength === 0) {
            cachedInt8ArrayMemory0 = new Int8Array(wasm.memory.buffer);
        }
        return cachedInt8ArrayMemory0;
    }

    function getStringFromWasm0(ptr, len) {
        ptr = ptr >>> 0;
        return decodeText(getUint8ArrayMemory0().subarray(ptr, ptr + len));
    }

    let cachedUint16ArrayMemory0 = null;
    function getUint16ArrayMemory0() {
        if (cachedUint16ArrayMemory0 === null || cachedUint16ArrayMemory0.byteLength === 0) {
            cachedUint16ArrayMemory0 = new Uint16Array(wasm.memory.buffer);
        }
        return cachedUint16ArrayMemory0;
    }

    let cachedUint32ArrayMemory0 = null;
    function getUint32ArrayMemory0() {
        if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.byteLength === 0) {
            cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
        }
        return cachedUint32ArrayMemory0;
    }

    let cachedUint8ArrayMemory0 = null;
    function getUint8ArrayMemory0() {
        if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
            cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
        }
        return cachedUint8ArrayMemory0;
    }

    function handleError(f, args) {
        try {
            return f.apply(this, args);
        } catch (e) {
            const idx = addToExternrefTable0(e);
            wasm.__wbindgen_exn_store(idx);
        }
    }

    function isLikeNone(x) {
        return x === undefined || x === null;
    }

    function makeMutClosure(arg0, arg1, f) {
        const state = { a: arg0, b: arg1, cnt: 1 };
        const real = (...args) => {

            // First up with a closure we increment the internal reference
            // count. This ensures that the Rust closure environment won't
            // be deallocated while we're invoking it.
            state.cnt++;
            const a = state.a;
            state.a = 0;
            try {
                return f(a, state.b, ...args);
            } finally {
                state.a = a;
                real._wbg_cb_unref();
            }
        };
        real._wbg_cb_unref = () => {
            if (--state.cnt === 0) {
                wasm.__wbindgen_destroy_closure(state.a, state.b);
                state.a = 0;
                CLOSURE_DTORS.unregister(state);
            }
        };
        CLOSURE_DTORS.register(real, state, state);
        return real;
    }

    function passArray16ToWasm0(arg, malloc) {
        const ptr = malloc(arg.length * 2, 2) >>> 0;
        getUint16ArrayMemory0().set(arg, ptr / 2);
        WASM_VECTOR_LEN = arg.length;
        return ptr;
    }

    function passArray32ToWasm0(arg, malloc) {
        const ptr = malloc(arg.length * 4, 4) >>> 0;
        getUint32ArrayMemory0().set(arg, ptr / 4);
        WASM_VECTOR_LEN = arg.length;
        return ptr;
    }

    function passArray64ToWasm0(arg, malloc) {
        const ptr = malloc(arg.length * 8, 8) >>> 0;
        getBigUint64ArrayMemory0().set(arg, ptr / 8);
        WASM_VECTOR_LEN = arg.length;
        return ptr;
    }

    function passArray8ToWasm0(arg, malloc) {
        const ptr = malloc(arg.length * 1, 1) >>> 0;
        getUint8ArrayMemory0().set(arg, ptr / 1);
        WASM_VECTOR_LEN = arg.length;
        return ptr;
    }

    function passArrayF32ToWasm0(arg, malloc) {
        const ptr = malloc(arg.length * 4, 4) >>> 0;
        getFloat32ArrayMemory0().set(arg, ptr / 4);
        WASM_VECTOR_LEN = arg.length;
        return ptr;
    }

    function passArrayF64ToWasm0(arg, malloc) {
        const ptr = malloc(arg.length * 8, 8) >>> 0;
        getFloat64ArrayMemory0().set(arg, ptr / 8);
        WASM_VECTOR_LEN = arg.length;
        return ptr;
    }

    function passStringToWasm0(arg, malloc, realloc) {
        if (realloc === undefined) {
            const buf = cachedTextEncoder.encode(arg);
            const ptr = malloc(buf.length, 1) >>> 0;
            getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
            WASM_VECTOR_LEN = buf.length;
            return ptr;
        }

        let len = arg.length;
        let ptr = malloc(len, 1) >>> 0;

        const mem = getUint8ArrayMemory0();

        let offset = 0;

        for (; offset < len; offset++) {
            const code = arg.charCodeAt(offset);
            if (code > 0x7F) break;
            mem[ptr + offset] = code;
        }
        if (offset !== len) {
            if (offset !== 0) {
                arg = arg.slice(offset);
            }
            ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
            const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
            const ret = cachedTextEncoder.encodeInto(arg, view);

            offset += ret.written;
            ptr = realloc(ptr, len, offset, 1) >>> 0;
        }

        WASM_VECTOR_LEN = offset;
        return ptr;
    }

    function takeFromExternrefTable0(idx) {
        const value = wasm.__wbindgen_externrefs.get(idx);
        wasm.__externref_table_dealloc(idx);
        return value;
    }

    let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
    cachedTextDecoder.decode();
    function decodeText(bytes) {
        return cachedTextDecoder.decode(bytes);
    }

    const cachedTextEncoder = new TextEncoder();

    if (!('encodeInto' in cachedTextEncoder)) {
        cachedTextEncoder.encodeInto = function (arg, view) {
            const buf = cachedTextEncoder.encode(arg);
            view.set(buf);
            return {
                read: arg.length,
                written: buf.length
            };
        };
    }

    let WASM_VECTOR_LEN = 0;

    let wasmModule, wasmInstance, wasm;
    function __wbg_finalize_init(instance, module) {
        wasmInstance = instance;
        wasm = instance.exports;
        wasmModule = module;
        cachedBigInt64ArrayMemory0 = null;
        cachedBigUint64ArrayMemory0 = null;
        cachedDataViewMemory0 = null;
        cachedFloat32ArrayMemory0 = null;
        cachedFloat64ArrayMemory0 = null;
        cachedInt16ArrayMemory0 = null;
        cachedInt32ArrayMemory0 = null;
        cachedInt8ArrayMemory0 = null;
        cachedUint16ArrayMemory0 = null;
        cachedUint32ArrayMemory0 = null;
        cachedUint8ArrayMemory0 = null;
        wasm.__wbindgen_start();
        return wasm;
    }

    async function __wbg_load(module, imports) {
        if (typeof Response === 'function' && module instanceof Response) {
            if (!module.ok) {
                throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
            }

            if (typeof WebAssembly.instantiateStreaming === 'function') {
                try {
                    return await WebAssembly.instantiateStreaming(module, imports);
                } catch (e) {
                    const validResponse = expectedResponseType(module.type);

                    if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                        console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                    } else { throw e; }
                }
            }

            const bytes = await module.arrayBuffer();
            return await WebAssembly.instantiate(bytes, imports);
        } else {
            const instance = await WebAssembly.instantiate(module, imports);

            if (instance instanceof WebAssembly.Instance) {
                return { instance, module };
            } else {
                return instance;
            }
        }

        function expectedResponseType(type) {
            switch (type) {
                case 'basic': case 'cors': case 'default': return true;
            }
            return false;
        }
    }

    function initSync(module) {
        if (wasm !== undefined) return wasm;


        if (module !== undefined) {
            if (Object.getPrototypeOf(module) === Object.prototype) {
                ({module} = module)
            } else {
                console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
            }
        }

        const imports = __wbg_get_imports();
        if (!(module instanceof WebAssembly.Module)) {
            module = new WebAssembly.Module(module);
        }
        const instance = new WebAssembly.Instance(module, imports);
        return __wbg_finalize_init(instance, module);
    }

    let __wbg_init_promise;
    async function __wbg_init(module_or_path) {
        if (wasm !== undefined) return wasm;
        if (__wbg_init_promise === undefined) {
            __wbg_init_promise = __wbg_init_once(module_or_path);
            __wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });
        }
        return __wbg_init_promise;
    }

    async function __wbg_init_once(module_or_path) {

        if (module_or_path !== undefined) {
            if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
                ({module_or_path} = module_or_path)
            } else {
                console.warn('using deprecated parameters for the initialization function; pass a single object instead')
            }
        }

        if (module_or_path === undefined && script_src !== undefined) {
            module_or_path = script_src.replace(/\.js$/, "_bg.wasm");
        }
        const imports = __wbg_get_imports();

        if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
            module_or_path = fetch(module_or_path);
        }

        const { instance, module } = await __wbg_load(await module_or_path, imports);

        return __wbg_finalize_init(instance, module);
    }

    return Object.assign(__wbg_init, { initSync }, exports);
})({ __proto__: null });
self.n5_wasm = wasm_bindgen;
